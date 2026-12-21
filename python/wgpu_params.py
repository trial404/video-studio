#!/usr/bin/env python3
"""
Parameter contracts, default presets, LUT/curve builders, and binary uniform packing
for the Video Studio shared-WGSL Metal WebGPU Color & Optical Effects Engine.

Uniform byte layouts MUST match `shaders/*.wgsl` and `src/workspaces/finish/wgpuEngine.ts`:
  - GradeParams:   240 bytes (`<4I56f`) + 10-slot Remaps storage buffer (480 bytes)
  - MaskParams:     80 bytes (`<8I12f`)
  - LutParams:      64 bytes (`<4I12f`)
  - OpticalParams: 112 bytes (`<8I20f`)
"""
from __future__ import annotations

import math
import struct
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

ROOT_DIR = Path(__file__).resolve().parent.parent
SHADERS_DIR = ROOT_DIR / "shaders"
LUTS_DIR = ROOT_DIR / "luts"


def default_grade_section() -> Dict[str, Any]:
    return {
        "enabled": True,
        "temp": 0.0,
        "tint": 0.0,
        "exposure": 0.0,
        "contrast": 0.0,
        "highlights": 0.0,
        "shadows": 0.0,
        "whites": 0.0,
        "blacks": 0.0,
        "dehaze": 0.0,
        "vibrance": 0.0,
        "saturation": 0.0,
        "kneeStart": 0.90,
        "wheels": {
            "shadow": [0.0, 0.0, 0.0, 0.0],
            "midtone": [0.0, 0.0, 0.0, 0.0],
            "highlight": [0.0, 0.0, 0.0, 0.0],
            "master": [0.0, 0.0, 0.0, 0.0],
        },
        "hsl": {
            "red": [0.0, 0.0, 0.0],
            "orange": [0.0, 0.0, 0.0],
            "yellow": [0.0, 0.0, 0.0],
            "green": [0.0, 0.0, 0.0],
            "blue": [0.0, 0.0, 0.0],
            "purple": [0.0, 0.0, 0.0],
        },
        "curvePoints": [[0.0, 0.0], [1.0, 1.0]],
        "curveRegions": {"highlights": 0.0, "lights": 0.0, "darks": 0.0, "shadows": 0.0},
        "isolateSlot": 0,
        "remaps": [],
    }


def default_lut_section() -> Dict[str, Any]:
    return {
        "enabled": False,
        "path": "",
        "intensity": 0.75,
    }


def default_mask_layer() -> Dict[str, Any]:
    return {
        "type": "off",  # off | linear | radial | range | ai_matte
        "enabled": True,
        "invert": False,
        "showOverlay": False,
        "protectMtf": True,
        "rangeMode": "luma",  # luma | hue
        "geom": [0.5, 0.0, 0.5, 0.44],
        "feather": 0.45,
        "opacity": 1.0,
        "expand": 0.0,
        "satMin": 0.15,
        "mattePath": "",
        "layerGrade": {
            "temp": 0.0,
            "tint": 0.0,
            "exposure": 0.0,
            "contrast": 0.0,
            "highlights": 0.0,
            "shadows": 0.0,
            "whites": 0.0,
            "blacks": 0.0,
            "dehaze": 0.0,
            "vibrance": 0.0,
            "saturation": 0.0,
            "hueShift": 0.0,
            "tintWheel": [0.0, 0.0, 0.0, 0.0],
        },
    }


def default_optical_section() -> Dict[str, Any]:
    return {
        "softnessEnabled": False,
        "softness": 0.35,
        "mtfProtect": 0.85,
        "diffusionEnabled": False,
        "diffusion": 0.45,
        "diffusionThreshold": 0.35,
        "halationEnabled": False,
        "halation": 0.85,
        "halationThreshold": 0.55,
        "halationHue": 10.0,
        "halationSat": 0.92,
        "halationSpread": 0.65,
        "ghostEnabled": False,
        "ghostStrength": 0.55,
        "ghostOffset": 8.0,
        "ghostAngle": 15.0,
        "ghostMode": 0,
        "ghostSpread": 0.45,
        "ghostHueA": 345.0,
        "ghostHueB": 188.0,
        "ghostSat": 0.92,
        "previewMap": False,
        "grainEnabled": False,
        "grain": 0.35,
        "coolSplitEnabled": False,
        "coolSplit": 0.35,
        "keepTitlesCrisp": True,
    }


def default_params() -> Dict[str, Any]:
    return {
        "grade": default_grade_section(),
        "lut": default_lut_section(),
        "masks": [],
        "mask": default_mask_layer(),
        "optical": default_optical_section(),
    }


def deep_merge(base: Dict[str, Any], override: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    out = dict(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def is_active_wgpu_optical(opt: Optional[Dict[str, Any]]) -> bool:
    if not isinstance(opt, dict):
        return False
    return bool(
        opt.get("softnessEnabled")
        or opt.get("diffusionEnabled")
        or opt.get("halationEnabled")
        or opt.get("ghostEnabled")
        or opt.get("grainEnabled")
        or opt.get("coolSplitEnabled")
    )


def is_identity_wgpu_grade(clip_cfg: Optional[Dict[str, Any]]) -> bool:
    """Return True if a per-clip wgpuGrade has no active grade, LUT, remap, curve, or mask."""
    if not isinstance(clip_cfg, dict) or len(clip_cfg) == 0:
        return True
    merged = deep_merge(
        {"grade": default_grade_section(), "lut": default_lut_section(), "masks": []},
        clip_cfg,
    )
    lut = merged.get("lut") or {}
    if lut.get("enabled") and str(lut.get("path") or "").strip():
        return False

    m_types = {"linear", "radial", "range", "ai_matte"}
    for m in merged.get("masks") or []:
        if isinstance(m, dict) and m.get("enabled", True) and str(m.get("type") or "off") in m_types:
            return False

    g = merged.get("grade") or {}
    if not g.get("enabled", True):
        return True

    scalar_keys = (
        "temp", "tint", "exposure", "contrast",
        "highlights", "shadows", "whites", "blacks",
        "dehaze", "vibrance", "saturation",
    )
    for k in scalar_keys:
        if abs(float(g.get(k, 0.0))) > 1e-4:
            return False
    if float(g.get("kneeStart", 0.90)) < 0.999:
        return False
    for arr in (g.get("wheels") or {}).values():
        if any(abs(float(x)) > 1e-4 for x in (arr or [])):
            return False
    for arr in (g.get("hsl") or {}).values():
        if any(abs(float(x)) > 1e-4 for x in (arr or [])):
            return False
    for val in (g.get("curveRegions") or {}).values():
        if abs(float(val)) > 1e-4:
            return False
    pts = g.get("curvePoints") or [[0.0, 0.0], [1.0, 1.0]]
    if len(pts) != 2 or abs(float(pts[0][0])) > 1e-4 or abs(float(pts[0][1])) > 1e-4 or abs(float(pts[1][0]) - 1.0) > 1e-4 or abs(float(pts[1][1]) - 1.0) > 1e-4:
        return False
    for slot in g.get("remaps") or []:
        if isinstance(slot, dict) and slot.get("enabled", False):
            return False
    return True


def build_clip_only_params(wgpu_grade: Dict[str, Any]) -> Dict[str, Any]:
    """Build params running ONLY per-clip Grade + Masks + LUT (optical bypassed)."""
    cfg = deep_merge(default_params(), wgpu_grade)
    cfg["optical"] = default_optical_section()
    return cfg


def build_optical_only_params(wgpu_optical: Dict[str, Any]) -> Dict[str, Any]:
    """Build params running ONLY global Optical Finish (grade/masks/LUT bypassed as exact identity)."""
    cfg = default_params()
    cfg["grade"]["kneeStart"] = 1.0
    cfg["grade"]["enabled"] = False
    cfg["lut"]["enabled"] = False
    cfg["masks"] = []
    cfg["optical"] = deep_merge(default_optical_section(), wgpu_optical)
    cfg["optical"]["previewMap"] = False
    return cfg


def build_monotone_curve_lut(
    points: Optional[List[List[float]]],
    regions: Optional[Dict[str, float]] = None,
) -> np.ndarray:
    """Fritsch-Carlson monotone cubic spline -> 256-entry float32 LUT (exact match with wgpuEngine.ts)."""
    pts = sorted([(float(p[0]), float(p[1])) for p in (points or [[0.0, 0.0], [1.0, 1.0]])], key=lambda t: t[0])
    clean: List[Tuple[float, float]] = []
    for x, y in pts:
        x = max(0.0, min(1.0, x))
        y = max(0.0, min(1.0, y))
        if not clean or x - clean[-1][0] > 1e-4:
            clean.append((x, y))
    if len(clean) < 2:
        return np.linspace(0.0, 1.0, 256, dtype=np.float32)

    xs = [p[0] for p in clean]
    ys = [p[1] for p in clean]
    n = len(clean)
    dx = [xs[i + 1] - xs[i] for i in range(n - 1)]
    dy = [ys[i + 1] - ys[i] for i in range(n - 1)]
    sec = [dy[i] / max(dx[i], 1e-6) for i in range(n - 1)]

    m = [0.0] * n
    m[0] = sec[0]
    m[-1] = sec[-1]
    for i in range(1, n - 1):
        if sec[i - 1] * sec[i] <= 0.0:
            m[i] = 0.0
        else:
            m[i] = (sec[i - 1] + sec[i]) * 0.5

    for i in range(n - 1):
        if abs(sec[i]) < 1e-6:
            m[i] = 0.0
            m[i + 1] = 0.0
        else:
            a = m[i] / sec[i]
            b = m[i + 1] / sec[i]
            h = math.hypot(a, b)
            if h > 3.0:
                t = 3.0 / h
                m[i] = t * a * sec[i]
                m[i + 1] = t * b * sec[i]

    lut = np.empty(256, dtype=np.float32)
    seg = 0
    for i in range(256):
        x = i / 255.0
        if x <= xs[0]:
            lut[i] = ys[0]
            continue
        if x >= xs[-1]:
            lut[i] = ys[-1]
            continue
        while seg < n - 2 and x > xs[seg + 1]:
            seg += 1
        h = max(dx[seg], 1e-6)
        t = (x - xs[seg]) / h
        t2 = t * t
        t3 = t2 * t
        h00 = 2.0 * t3 - 3.0 * t2 + 1.0
        h10 = t3 - 2.0 * t2 + t
        h01 = -2.0 * t3 + 3.0 * t2
        h11 = t3 - t2
        val = h00 * ys[seg] + h10 * h * m[seg] + h01 * ys[seg + 1] + h11 * h * m[seg + 1]
        if regions:
            val += (
                float(regions.get("shadows", 0.0)) * 0.22 * math.exp(-((x - 0.12) / 0.15) ** 2)
                + float(regions.get("darks", 0.0)) * 0.22 * math.exp(-((x - 0.34) / 0.17) ** 2)
                + float(regions.get("lights", 0.0)) * 0.22 * math.exp(-((x - 0.66) / 0.17) ** 2)
                + float(regions.get("highlights", 0.0)) * 0.22 * math.exp(-((x - 0.88) / 0.15) ** 2)
            )
        lut[i] = max(0.0, min(1.0, val))
    return lut


def gaussian_weights(sigma: float, radius: int) -> List[float]:
    r = max(1, min(15, radius))
    raw = [math.exp(-0.5 * (k / max(sigma, 0.1)) ** 2) for k in range(r + 1)]
    norm = raw[0] + 2.0 * sum(raw[1:])
    w = [v / norm for v in raw]
    return w + [0.0] * (16 - len(w))


def parse_cube_lut(path: Path) -> Tuple[int, List[float], List[float], np.ndarray]:
    size = 0
    dmin = [0.0, 0.0, 0.0]
    dmax = [1.0, 1.0, 1.0]
    entries: List[Tuple[float, float, float, float]] = []
    for raw_line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        head = parts[0].upper()
        if head == "TITLE":
            continue
        if head == "LUT_3D_SIZE" and len(parts) >= 2:
            size = int(parts[1])
            continue
        if head == "DOMAIN_MIN" and len(parts) >= 4:
            dmin = [float(parts[1]), float(parts[2]), float(parts[3])]
            continue
        if head == "DOMAIN_MAX" and len(parts) >= 4:
            dmax = [float(parts[1]), float(parts[2]), float(parts[3])]
            continue
        if len(parts) >= 3:
            try:
                entries.append((float(parts[0]), float(parts[1]), float(parts[2]), 1.0))
            except ValueError:
                pass
    if size < 2 or len(entries) < size ** 3:
        raise ValueError(f"Invalid .cube LUT: {path} (size={size}, entries={len(entries)})")
    arr = np.array(entries[: size ** 3], dtype=np.float32)
    return size, dmin, dmax, arr


def _v4(lst: Optional[List[float]]) -> Tuple[float, float, float, float]:
    a = [float(x) for x in (lst or [])] + [0.0, 0.0, 0.0, 0.0]
    return (a[0], a[1], a[2], a[3])


def pack_remap_buffer(remaps: Optional[List[Dict[str, Any]]]) -> Tuple[bytes, int]:
    remaps_raw = [r for r in (remaps or []) if isinstance(r, dict)][:10]
    remap_arr = np.zeros(10 * 12, dtype=np.float32)
    for idx, slot in enumerate(remaps_raw):
        center = float(slot.get("center", 0.0))
        if "targetHue" in slot and slot["targetHue"] is not None:
            target_h = float(slot["targetHue"]) % 360.0
            is_rel = 0.0
        else:
            target_h = (center + float(slot.get("hueShift", 0.0))) % 360.0
            is_rel = 0.0
        base = idx * 12
        remap_arr[base : base + 12] = [
            center,
            float(slot.get("halfWidth", 32.0)),
            float(slot.get("feather", 18.0)),
            float(slot.get("minSat", 0.14)),
            target_h,
            float(slot.get("satShift", 0.0)),
            float(slot.get("lumShift", 0.0)),
            1.0 if slot.get("enabled", False) else 0.0,
            float(slot.get("uniformity", 0.85)),
            is_rel,
            0.0,
            0.0,
        ]
    return remap_arr.tobytes(), len(remaps_raw)


def pack_grade_uniform(width: int, height: int, g: Dict[str, Any], remap_count: int) -> bytes:
    w = g["wheels"]
    h = g["hsl"]
    return struct.pack(
        "<4I56f",
        width,
        height,
        1 if g.get("enabled", True) else 0,
        0,
        float(g["temp"]), float(g["tint"]), float(g["exposure"]), float(g["contrast"]),
        float(g["highlights"]), float(g["shadows"]), float(g["whites"]), float(g["blacks"]),
        float(g["dehaze"]), float(g["vibrance"]), float(g["saturation"]), float(g["kneeStart"]),
        *_v4(w["shadow"]),
        *_v4(w["midtone"]),
        *_v4(w["highlight"]),
        *_v4(w["master"]),
        *_v4(h["red"]),
        *_v4(h["orange"]),
        *_v4(h["yellow"]),
        *_v4(h["green"]),
        *_v4(h["blue"]),
        *_v4(h["purple"]),
        float(g.get("isolateSlot", 0)), float(remap_count), 0.0, 0.0,
    )


def pack_mask_layer_payload(
    width: int,
    height: int,
    matte_w: int,
    matte_h: int,
    layer: Dict[str, Any],
    layer_idx: int,
) -> Tuple[bytes, bytes, bytes, bool]:
    m_map = {"off": 0, "linear": 1, "radial": 2, "range": 3, "ai_matte": 4}
    m_type = m_map.get(str(layer.get("type") or "off"), 0)
    lg = layer.get("layerGrade") or {}
    hue_shift = float(lg.get("hueShift", 0.0))
    tint_wheel = _v4(lg.get("tintWheel"))
    layer_remaps = np.zeros(10 * 12, dtype=np.float32)
    layer_remap_cnt = 0.0
    if abs(hue_shift) > 1e-4:
        layer_remaps[0:12] = [0.0, 180.0, 1.0, 0.05, hue_shift, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0]
        layer_remap_cnt = 1.0

    zeros4 = (0.0, 0.0, 0.0, 0.0)
    layer_grade_bytes = struct.pack(
        "<4I56f",
        width, height, 1, 0,
        float(lg.get("temp", 0.0)), float(lg.get("tint", 0.0)), float(lg.get("exposure", 0.0)), float(lg.get("contrast", 0.0)),
        float(lg.get("highlights", 0.0)), float(lg.get("shadows", 0.0)), float(lg.get("whites", 0.0)), float(lg.get("blacks", 0.0)),
        float(lg.get("dehaze", 0.0)), float(lg.get("vibrance", 0.0)), float(lg.get("saturation", 0.0)), 1.0,
        *zeros4, *zeros4, *zeros4, *tint_wheel,
        *zeros4, *zeros4, *zeros4, *zeros4, *zeros4, *zeros4,
        0.0, layer_remap_cnt, 0.0, 0.0,
    )

    protect_mtf = bool(layer.get("protectMtf", True))
    geom = [float(x) for x in (layer.get("geom") or [0.5, 0.0, 0.5, 0.44])] + [0.0, 0.0, 0.0, 0.0]
    mask_bytes = struct.pack(
        "<8I12f",
        width, height, matte_w, matte_h,
        m_type,
        1 if layer.get("invert") else 0,
        0,  # Never bake red rubylith overlay into master exports!
        1 if str(layer.get("rangeMode") or "luma") == "hue" else 0,
        geom[0], geom[1], geom[2], geom[3],
        float(layer.get("feather", 0.45)), float(layer.get("opacity", 1.0)), float(layer.get("expand", 0.0)), float(layer.get("satMin", 0.15)),
        0.0 if layer_idx == 0 else 1.0,
        1.0 if protect_mtf else 0.0,
        0.0,
        0.0,
    )
    return layer_grade_bytes, layer_remaps.tobytes(), mask_bytes, protect_mtf


def pack_optical_uniform(
    width: int,
    height: int,
    half_w: int,
    half_h: int,
    qtr_w: int,
    qtr_h: int,
    opt: Dict[str, Any],
    frame_idx: int,
    has_any_mask_cov: bool,
) -> Tuple[bytes, bool]:
    flags = 0
    if opt.get("softnessEnabled"): flags |= 1
    if opt.get("diffusionEnabled"): flags |= 2
    if opt.get("halationEnabled"): flags |= 4
    if opt.get("grainEnabled"): flags |= 8
    if opt.get("coolSplitEnabled"): flags |= 16
    if opt.get("ghostEnabled"): flags |= 32
    if opt.get("previewMap"): flags |= 64
    if has_any_mask_cov: flags |= 128

    opt_bytes = struct.pack(
        "<8I20f",
        width, height, half_w, half_h,
        qtr_w, qtr_h, int(frame_idx), flags,
        float(opt["softness"]), float(opt["diffusion"]), float(opt["diffusionThreshold"]), float(opt["halation"]),
        float(opt["halationThreshold"]), float(opt.get("halationHue", 10.0)), float(opt["grain"]), float(opt["coolSplit"]),
        float(opt.get("mtfProtect", 0.85)), float(opt.get("ghostStrength", 0.55)), float(opt.get("ghostOffset", 8.0)), float(opt.get("halationSpread", 0.65)),
        float(opt.get("halationSat", 0.92)), float(opt.get("ghostAngle", 15.0)), float(opt.get("ghostMode", 0)), float(opt.get("ghostSpread", 0.45)),
        float(opt.get("ghostHueA", 345.0)), float(opt.get("ghostHueB", 188.0)), float(opt.get("ghostSat", 0.92)), 0.0,
    )
    return opt_bytes, ((flags & 127) != 0)
