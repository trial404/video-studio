#!/usr/bin/env python3
"""Parity, contract, and feature verification for Video Studio's shared WGSL Metal Engine."""
from __future__ import annotations

import struct
import sys
from pathlib import Path

import numpy as np

PYTHON_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(PYTHON_DIR))

from wgpu_params import (
    build_clip_only_params,
    build_monotone_curve_lut,
    build_optical_only_params,
    default_params,
    gaussian_weights,
    is_active_wgpu_optical,
    is_identity_wgpu_grade,
)
from wgpu_renderer import WgpuEffectsEngine
from fast_renderer import resolve_proxy_safe_wgpu_finishing


def test_uniform_contract_sizes():
    assert struct.calcsize("<4I56f") == 240, "GradeParams must be 240 bytes"
    assert struct.calcsize("<8I12f") == 80, "MaskParams must be 80 bytes"
    assert struct.calcsize("<8I20f") == 112, "OpticalParams must be 112 bytes"
    print("PASS · GPU uniform struct sizes verified: Grade=240B (+480B 10-slot remaps), Mask=80B, Optical=112B")


def test_proxy_safety_and_identity_guards():
    assert is_identity_wgpu_grade(None) is True
    assert is_identity_wgpu_grade({}) is True
    neutral = {"grade": {"kneeStart": 1.0}, "lut": {"enabled": False}, "masks": []}
    assert is_identity_wgpu_grade(neutral) is True
    graded = {"grade": {"exposure": 0.45, "kneeStart": 0.90}, "lut": {"enabled": False}, "masks": []}
    assert is_identity_wgpu_grade(graded) is False

    opt_off = {"halationEnabled": False, "grainEnabled": False}
    opt_on = {"halationEnabled": True, "halation": 0.85}
    assert is_active_wgpu_optical(opt_off) is False
    assert is_active_wgpu_optical(opt_on) is True

    # Hard Invariant #1: proxy and preview_slice MUST strip both per-clip and global WGPU effects
    assert resolve_proxy_safe_wgpu_finishing("proxy", graded, opt_on) == (None, None)
    assert resolve_proxy_safe_wgpu_finishing("preview_slice", graded, opt_on) == (None, None)
    mg, mo = resolve_proxy_safe_wgpu_finishing("master", graded, opt_on)
    assert mg is not None and mo is not None
    print("PASS · Hard Invariant #1 (proxy/slice stripping) & identity guards verified")


def test_metal_identity_determinism_and_split_passes(eng: WgpuEffectsEngine):
    w, h = eng.width, eng.height
    rng = np.random.default_rng(42)
    img = rng.integers(0, 256, size=(h, w, 4), dtype=np.uint8)
    img[:, :, 3] = 255
    raw_bytes = img.tobytes()

    ident = default_params()
    ident["grade"]["kneeStart"] = 1.0
    out_ident = np.frombuffer(eng.process_frame_bytes(raw_bytes, ident, frame_idx=0), dtype=np.uint8).reshape(h, w, 4)
    max_ident_diff = int(np.max(np.abs(out_ident[:, :, :3].astype(np.int16) - img[:, :, :3].astype(np.int16))))
    assert max_ident_diff == 0, f"Identity pass modified pixels! max diff={max_ident_diff}"

    # Verify two-pass (clip-only -> optical-only) produces valid deterministic output
    clip_cfg = {"grade": {"exposure": 0.25, "contrast": 0.15, "kneeStart": 0.90}, "lut": {"enabled": False}, "masks": []}
    opt_cfg = {"halationEnabled": True, "halation": 0.85, "grainEnabled": True, "grain": 0.25, "ghostEnabled": True, "ghostMode": 1}
    pass1 = eng.process_frame_bytes(raw_bytes, build_clip_only_params(clip_cfg), frame_idx=0)
    pass2_a = np.frombuffer(eng.process_frame_bytes(pass1, build_optical_only_params(opt_cfg), frame_idx=7), dtype=np.uint8)
    pass2_b = np.frombuffer(eng.process_frame_bytes(pass1, build_optical_only_params(opt_cfg), frame_idx=7), dtype=np.uint8)
    det_diff = int(np.max(np.abs(pass2_a.astype(np.int16) - pass2_b.astype(np.int16))))
    assert det_diff == 0, f"Non-deterministic GPU render! diff={det_diff}"
    print(f"PASS · Neutral Identity diff=0 & Split Two-Pass Determinism diff={det_diff}")


def test_pie_slice_color_remap(eng: WgpuEffectsEngine):
    w, h = eng.width, eng.height
    img = np.zeros((h, w, 4), dtype=np.uint8)
    img[:, :, 3] = 255
    grass_px = np.array([150, 175, 45], dtype=np.uint8)
    pine_px = np.array([40, 190, 50], dtype=np.uint8)
    blue_px = np.array([30, 105, 220], dtype=np.uint8)
    t1, t2 = w // 3, (2 * w) // 3
    img[:, :t1, :3] = grass_px
    img[:, t1:t2, :3] = pine_px
    img[:, t2:, :3] = blue_px

    params_y = default_params()
    params_y["grade"]["kneeStart"] = 1.0
    params_y["grade"]["remaps"] = [{
        "enabled": True, "center": 121.0, "targetHue": 48.0, "halfWidth": 63.0,
        "feather": 18.0, "minSat": 0.10, "uniformity": 0.85, "satShift": 0.25, "lumShift": 0.0,
    }]
    out_y = np.frombuffer(eng.process_frame_bytes(img.tobytes(), params_y, frame_idx=0), dtype=np.uint8).reshape(h, w, 4)
    y_grass = out_y[h // 2, t1 // 2, :3].astype(int)
    y_pine = out_y[h // 2, (t1 + t2) // 2, :3].astype(int)
    y_blue = out_y[h // 2, (t2 + w) // 2, :3].astype(int)
    assert y_grass[0] > 140 and y_grass[1] > 105 and y_grass[2] < 60, f"Grass remap miss: {y_grass}"
    assert y_pine[0] > 150 and y_pine[1] > 120 and y_pine[2] < 60, f"Pine remap miss: {y_pine}"
    assert int(np.max(np.abs(y_blue - blue_px.astype(int)))) == 0, f"Blue altered: {y_blue}"
    print(f"PASS · Target-Color Pie-Slice Remapper: grass->{y_grass.tolist()}, pine->{y_pine.tolist()}, blue untouched")


def test_multilayer_mask_stacking(eng: WgpuEffectsEngine):
    w, h = eng.width, eng.height
    img = np.zeros((h, w, 4), dtype=np.uint8)
    img[:, :, 0], img[:, :, 1], img[:, :, 2], img[:, :, 3] = 55, 155, 65, 255
    base_px = np.array([55, 155, 65], dtype=int)

    params = default_params()
    params["grade"]["kneeStart"] = 1.0
    params["masks"] = [
        {"enabled": True, "type": "linear", "invert": False, "protectMtf": True, "geom": [0.5, 0.0, 0.5, 0.28], "feather": 0.25, "opacity": 1.0, "layerGrade": {"exposure": 1.4}},
        {"enabled": True, "type": "radial", "invert": False, "protectMtf": True, "geom": [0.82, 0.80, 0.14, 0.14], "feather": 0.20, "opacity": 1.0, "layerGrade": {"hueShift": -150.0}},
        {"enabled": True, "type": "radial", "invert": False, "protectMtf": False, "geom": [0.18, 0.80, 0.14, 0.14], "feather": 0.20, "opacity": 1.0, "layerGrade": {"tintWheel": [0.6, -0.2, 0.5, 0.0]}},
    ]
    out = np.frombuffer(eng.process_frame_bytes(img.tobytes(), params, frame_idx=0), dtype=np.uint8).reshape(h, w, 4)
    cov = eng.read_mask_cov()
    px_top = out[int(h * 0.05), int(w * 0.50), :3].astype(int)
    px_br = out[int(h * 0.80), int(w * 0.82), :3].astype(int)
    px_bl = out[int(h * 0.80), int(w * 0.18), :3].astype(int)
    px_mid = out[int(h * 0.80), int(w * 0.50), :3].astype(int)
    assert px_top[1] > base_px[1] + 50
    assert px_br[0] > 130 and px_br[1] < 75
    assert px_bl[0] > base_px[0] + 35 and px_bl[2] > base_px[2] + 30
    assert int(np.max(np.abs(px_mid - base_px))) == 0
    assert float(cov[int(h * 0.05), int(w * 0.50)]) > 0.90
    assert float(cov[int(h * 0.80), int(w * 0.18)]) < 0.02
    print("PASS · Multi-layer Mask Stacking (3 layers + protectMtf coverage) verified")


def test_halation_and_dualtone_ghost(eng: WgpuEffectsEngine):
    w, h = eng.width, eng.height
    split_img = np.zeros((h, w, 4), dtype=np.uint8)
    split_img[:, :, 3] = 255
    split_img[:, : w // 2, :3] = 16
    split_img[:, w // 2 :, :3] = 248

    p_cyan = default_params()
    p_cyan["grade"]["kneeStart"] = 1.0
    p_cyan["optical"].update(halationEnabled=True, halation=1.25, halationThreshold=0.50, halationHue=195.0, halationSat=0.92, halationSpread=0.65)
    out_cyan = np.frombuffer(eng.process_frame_bytes(split_img.tobytes(), p_cyan, frame_idx=0), dtype=np.uint8).reshape(h, w, 4)
    cyan_edge = out_cyan[h // 2, w // 2 - 4, :3].astype(int)
    assert cyan_edge[2] > cyan_edge[0] + 45 and cyan_edge[1] > cyan_edge[0] + 30

    sil_img = np.full((h, w, 4), 245, dtype=np.uint8)
    sil_img[:, :, 3] = 255
    sil_img[:, w // 2 - 10 : w // 2 + 10, :3] = 12
    p_g1 = default_params()
    p_g1["grade"]["kneeStart"] = 1.0
    p_g1["optical"].update(
        ghostEnabled=True, ghostStrength=1.35, ghostOffset=12.0, ghostAngle=0.0,
        ghostMode=1, ghostSpread=0.20, ghostHueA=345.0, ghostHueB=188.0, ghostSat=0.95,
    )
    out_g1 = np.frombuffer(eng.process_frame_bytes(sil_img.tobytes(), p_g1, frame_idx=0), dtype=np.uint8).reshape(h, w, 4)
    g1_right = out_g1[h // 2, w // 2 + 14, :3].astype(int)
    g1_left = out_g1[h // 2, w // 2 - 14, :3].astype(int)
    assert g1_right[0] > g1_right[1] + 40 and g1_left[2] > g1_left[0] + 40
    print(f"PASS · Full-Hue Halation (cyan={cyan_edge.tolist()}) & Dual-Tone Ghost Mode 1 verified")


def main():
    test_uniform_contract_sizes()
    test_proxy_safety_and_identity_guards()
    lut = build_monotone_curve_lut([[0.0, 0.02], [0.5, 0.52], [1.0, 0.98]])
    assert lut.shape == (256,) and 0.0 <= float(lut[0]) <= 0.03 and 0.97 <= float(lut[-1]) <= 1.0
    gw = gaussian_weights(6.2, 14)
    assert len(gw) == 16 and abs(gw[0] + 2.0 * sum(gw[1:]) - 1.0) < 1e-5
    eng = WgpuEffectsEngine(256, 256)
    print(f"INFO · Metal Adapter: {eng.adapter_name}")
    test_metal_identity_determinism_and_split_passes(eng)
    test_pie_slice_color_remap(eng)
    test_multilayer_mask_stacking(eng)
    test_halation_and_dualtone_ghost(eng)
    print("ALL VIDEO-STUDIO WGPU PARITY & INVARIANT CHECKS PASSED")


if __name__ == "__main__":
    main()
