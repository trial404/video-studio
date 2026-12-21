#!/usr/bin/env python3
"""
Headless WebGPU (Apple Silicon Metal) Video Color & Optical Effects Renderer (`wgpu_renderer.py`).

Executes the EXACT SAME modular `.wgsl` compute shaders as Tab 3 Chrome WebGPU:
  1. shaders/grade.wgsl      - Ordered perceptual grading + 3-way wheels + 10-slot target-color pie-slice remapper
  2. shaders/mask_blend.wgsl - Multi-layer (up to 4) GPU Sky/Radial/Range + Apple Vision ANE AI matte blending
  3. shaders/lut3d.wgsl      - Exact tetrahedral 3D .cube LUT interpolation
  4. shaders/blur.wgsl       - Separable 1D Gaussian pyramid in 32-bit float linear light
  5. shaders/optical.wgsl    - MTF Softness + Black Pro-Mist Diffusion + 360° Halation + Dual-Tone Split Ghost + Grain

Used by `fast_renderer.py` strictly on `mode == "master"` exports (Hard Invariant #1) in the
exact one-way pipeline (Hard Invariant #3):
  Per-Clip WebGPU (Grade + Masks + LUT) -> Concat -> Global WebGPU Optical Finish -> Crisp Titles & Subtitles -> Audio Mux
"""
from __future__ import annotations

import argparse
import json
import struct
import subprocess
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image
import wgpu

from wgpu_params import (
    LUTS_DIR,
    SHADERS_DIR,
    build_clip_only_params,
    build_monotone_curve_lut,
    build_optical_only_params,
    deep_merge,
    default_params,
    gaussian_weights,
    pack_grade_uniform,
    pack_mask_layer_payload,
    pack_optical_uniform,
    pack_remap_buffer,
    parse_cube_lut,
)


class WgpuEffectsEngine:
    def __init__(self, width: int, height: int) -> None:
        self.width = int(width)
        self.height = int(height)
        self.count = self.width * self.height
        self.half_w = max(1, self.width // 2)
        self.half_h = max(1, self.height // 2)
        self.qtr_w = max(1, self.half_w // 2)
        self.qtr_h = max(1, self.half_h // 2)

        adapter = wgpu.gpu.request_adapter_sync(power_preference="high-performance")
        if adapter is None:
            raise RuntimeError("No Metal/WebGPU adapter available")
        self.adapter_name = adapter.summary
        self.device = adapter.request_device_sync()
        self.queue = self.device.queue

        # Load shared WGSL modules
        self.mod_io = self.device.create_shader_module(code=(SHADERS_DIR / "io_u8.wgsl").read_text())
        self.mod_grade = self.device.create_shader_module(code=(SHADERS_DIR / "grade.wgsl").read_text())
        self.mod_mask = self.device.create_shader_module(code=(SHADERS_DIR / "mask_blend.wgsl").read_text())
        self.mod_lut = self.device.create_shader_module(code=(SHADERS_DIR / "lut3d.wgsl").read_text())
        self.mod_blur = self.device.create_shader_module(code=(SHADERS_DIR / "blur.wgsl").read_text())
        self.mod_opt = self.device.create_shader_module(code=(SHADERS_DIR / "optical.wgsl").read_text())

        self.pipe_unpack = self.device.create_compute_pipeline(layout="auto", compute={"module": self.mod_io, "entry_point": "unpack_rgba8"})
        self.pipe_pack = self.device.create_compute_pipeline(layout="auto", compute={"module": self.mod_io, "entry_point": "pack_rgba8"})
        self.pipe_grade = self.device.create_compute_pipeline(layout="auto", compute={"module": self.mod_grade, "entry_point": "main"})
        self.pipe_mask = self.device.create_compute_pipeline(layout="auto", compute={"module": self.mod_mask, "entry_point": "main"})
        self.pipe_lut = self.device.create_compute_pipeline(layout="auto", compute={"module": self.mod_lut, "entry_point": "main"})
        self.pipe_down = self.device.create_compute_pipeline(layout="auto", compute={"module": self.mod_blur, "entry_point": "downsample_box"})
        self.pipe_gauss = self.device.create_compute_pipeline(layout="auto", compute={"module": self.mod_blur, "entry_point": "gaussian_1d"})
        self.pipe_extract = self.device.create_compute_pipeline(layout="auto", compute={"module": self.mod_opt, "entry_point": "extract_linear_half"})
        self.pipe_comp = self.device.create_compute_pipeline(layout="auto", compute={"module": self.mod_opt, "entry_point": "composite_optical"})

        # Allocate reusable GPU buffers
        u8_bytes = self.count * 4
        f32_full_bytes = self.count * 16
        f32_half_bytes = self.half_w * self.half_h * 16
        f32_qtr_bytes = self.qtr_w * self.qtr_h * 16

        self.buf_u8_in = self.device.create_buffer(size=u8_bytes, usage=wgpu.BufferUsage.STORAGE | wgpu.BufferUsage.COPY_DST)
        self.buf_u8_out = self.device.create_buffer(size=u8_bytes, usage=wgpu.BufferUsage.STORAGE | wgpu.BufferUsage.COPY_SRC)
        self.buf_readback = self.device.create_buffer(size=u8_bytes, usage=wgpu.BufferUsage.MAP_READ | wgpu.BufferUsage.COPY_DST)

        self.buf_raw = self.device.create_buffer(size=f32_full_bytes, usage=wgpu.BufferUsage.STORAGE)
        self.buf_a = self.device.create_buffer(size=f32_full_bytes, usage=wgpu.BufferUsage.STORAGE)
        self.buf_b = self.device.create_buffer(size=f32_full_bytes, usage=wgpu.BufferUsage.STORAGE)
        self.buf_layer = self.device.create_buffer(size=f32_full_bytes, usage=wgpu.BufferUsage.STORAGE)
        self.buf_mask_cov = self.device.create_buffer(size=self.count * 4, usage=wgpu.BufferUsage.STORAGE | wgpu.BufferUsage.COPY_SRC)
        self.buf_cov_readback = self.device.create_buffer(size=self.count * 4, usage=wgpu.BufferUsage.MAP_READ | wgpu.BufferUsage.COPY_DST)

        self._matte_w = 1
        self._matte_h = 1
        self.buf_matte = self.device.create_buffer_with_data(
            data=np.zeros(4, dtype=np.float32).tobytes(),
            usage=wgpu.BufferUsage.STORAGE | wgpu.BufferUsage.COPY_DST,
        )
        self.u_grade_layers = [
            self.device.create_buffer(size=240, usage=wgpu.BufferUsage.UNIFORM | wgpu.BufferUsage.COPY_DST)
            for _ in range(4)
        ]
        self.buf_remaps_layers = [
            self.device.create_buffer(size=480, usage=wgpu.BufferUsage.STORAGE | wgpu.BufferUsage.COPY_DST)
            for _ in range(4)
        ]
        self.u_masks = [
            self.device.create_buffer(size=80, usage=wgpu.BufferUsage.UNIFORM | wgpu.BufferUsage.COPY_DST)
            for _ in range(4)
        ]
        self.buf_curve_ident = self.device.create_buffer_with_data(
            data=np.linspace(0.0, 1.0, 256, dtype=np.float32).tobytes(),
            usage=wgpu.BufferUsage.STORAGE,
        )

        self.buf_half_a = self.device.create_buffer(size=f32_half_bytes, usage=wgpu.BufferUsage.STORAGE)
        self.buf_half_b = self.device.create_buffer(size=f32_half_bytes, usage=wgpu.BufferUsage.STORAGE)
        self.buf_qtr_a = self.device.create_buffer(size=f32_qtr_bytes, usage=wgpu.BufferUsage.STORAGE)
        self.buf_qtr_b = self.device.create_buffer(size=f32_qtr_bytes, usage=wgpu.BufferUsage.STORAGE)

        # Uniforms + Curve + 10-slot Remaps + Identity LUT
        self.u_io = self.device.create_buffer(size=16, usage=wgpu.BufferUsage.UNIFORM | wgpu.BufferUsage.COPY_DST)
        self.queue.write_buffer(self.u_io, 0, struct.pack("<4I", self.count, 0, 0, 0))

        self.u_grade = self.device.create_buffer(size=240, usage=wgpu.BufferUsage.UNIFORM | wgpu.BufferUsage.COPY_DST)
        self.buf_curve = self.device.create_buffer(size=256 * 4, usage=wgpu.BufferUsage.STORAGE | wgpu.BufferUsage.COPY_DST)
        self.buf_remaps = self.device.create_buffer(size=480, usage=wgpu.BufferUsage.STORAGE | wgpu.BufferUsage.COPY_DST)

        self.u_lut = self.device.create_buffer(size=64, usage=wgpu.BufferUsage.UNIFORM | wgpu.BufferUsage.COPY_DST)
        self._lut_size = 2
        self._lut_dmin = [0.0, 0.0, 0.0]
        self._lut_dmax = [1.0, 1.0, 1.0]
        self._lut_path_loaded: Optional[str] = None
        ident_lut = np.array(
            [[r, g, b, 1.0] for b in (0.0, 1.0) for g in (0.0, 1.0) for r in (0.0, 1.0)],
            dtype=np.float32,
        )
        self.buf_lut = self.device.create_buffer_with_data(data=ident_lut.tobytes(), usage=wgpu.BufferUsage.STORAGE)

        def make_blur_u(sw: int, sh: int, dw: int, dh: int, horiz: int, sigma: float, rad: int) -> wgpu.GPUBuffer:
            w = gaussian_weights(sigma, rad)
            raw = struct.pack("<8I16f", sw, sh, dw, dh, horiz, rad, 0, 0, *w)
            return self.device.create_buffer_with_data(data=raw, usage=wgpu.BufferUsage.UNIFORM)

        self.u_half_h = make_blur_u(self.half_w, self.half_h, self.half_w, self.half_h, 1, 2.2, 6)
        self.u_half_v = make_blur_u(self.half_w, self.half_h, self.half_w, self.half_h, 0, 2.2, 6)
        self.u_down_qtr = make_blur_u(self.half_w, self.half_h, self.qtr_w, self.qtr_h, 0, 1.0, 1)
        self.u_qtr_h = make_blur_u(self.qtr_w, self.qtr_h, self.qtr_w, self.qtr_h, 1, 6.2, 14)
        self.u_qtr_v = make_blur_u(self.qtr_w, self.qtr_h, self.qtr_w, self.qtr_h, 0, 6.2, 14)

        self.u_opt = self.device.create_buffer(size=112, usage=wgpu.BufferUsage.UNIFORM | wgpu.BufferUsage.COPY_DST)

        # Static bind groups
        self.bg_unpack = self._bg(self.pipe_unpack, [self.u_io, self.buf_u8_in, self.buf_raw])
        self.bg_grade = self._bg(self.pipe_grade, [self.u_grade, self.buf_raw, self.buf_a, self.buf_curve, self.buf_remaps])
        self.bg_grade_layers_from_a = [
            self._bg(self.pipe_grade, [u_gl, self.buf_a, self.buf_layer, self.buf_curve_ident, b_rm])
            for u_gl, b_rm in zip(self.u_grade_layers, self.buf_remaps_layers)
        ]
        self.bg_grade_layers_from_b = [
            self._bg(self.pipe_grade, [u_gl, self.buf_b, self.buf_layer, self.buf_curve_ident, b_rm])
            for u_gl, b_rm in zip(self.u_grade_layers, self.buf_remaps_layers)
        ]
        self._rebuild_mask_bgs()
        self.bg_lut_from_a = self._bg(self.pipe_lut, [self.u_lut, self.buf_lut, self.buf_a, self.buf_b])
        self.bg_lut_from_b = self._bg(self.pipe_lut, [self.u_lut, self.buf_lut, self.buf_b, self.buf_a])
        self.bg_extract_b = self._bg(self.pipe_extract, [self.u_opt, self.buf_b, self.buf_half_a])
        self.bg_extract_a = self._bg(self.pipe_extract, [self.u_opt, self.buf_a, self.buf_half_a])
        self.bg_half_h = self._bg(self.pipe_gauss, [self.u_half_h, self.buf_half_a, self.buf_half_b])
        self.bg_half_v = self._bg(self.pipe_gauss, [self.u_half_v, self.buf_half_b, self.buf_half_a])
        self.bg_down_qtr = self._bg(self.pipe_down, [self.u_down_qtr, self.buf_half_a, self.buf_qtr_a])
        self.bg_qtr_h = self._bg(self.pipe_gauss, [self.u_qtr_h, self.buf_qtr_a, self.buf_qtr_b])
        self.bg_qtr_v = self._bg(self.pipe_gauss, [self.u_qtr_v, self.buf_qtr_b, self.buf_qtr_a])
        self.bg_comp_from_b = self._bg(self.pipe_comp, [self.u_opt, self.buf_b, self.buf_a, self.buf_half_a, self.buf_qtr_a, self.buf_mask_cov])
        self.bg_comp_from_a = self._bg(self.pipe_comp, [self.u_opt, self.buf_a, self.buf_b, self.buf_half_a, self.buf_qtr_a, self.buf_mask_cov])
        self.bg_pack_a = self._bg(self.pipe_pack, [self.u_io, self.buf_a, self.buf_u8_out])
        self.bg_pack_b = self._bg(self.pipe_pack, [self.u_io, self.buf_b, self.buf_u8_out])

    def _bg(self, pipe: wgpu.GPUComputePipeline, bufs: List[wgpu.GPUBuffer]) -> wgpu.GPUBindGroup:
        entries = [{"binding": i, "resource": {"buffer": b, "offset": 0, "size": b.size}} for i, b in enumerate(bufs)]
        return self.device.create_bind_group(layout=pipe.get_bind_group_layout(0), entries=entries)

    def _ensure_lut(self, lut_cfg: Dict[str, Any]) -> None:
        raw_path = str(lut_cfg.get("path") or "").strip()
        if not lut_cfg.get("enabled") or not raw_path:
            return
        p = Path(raw_path)
        if not p.is_absolute():
            p = LUTS_DIR / raw_path
        resolved = str(p.resolve())
        if resolved == self._lut_path_loaded or not p.exists():
            return
        size, dmin, dmax, arr = parse_cube_lut(p)
        self._lut_size = size
        self._lut_dmin = dmin
        self._lut_dmax = dmax
        self._lut_path_loaded = resolved
        self.buf_lut = self.device.create_buffer_with_data(data=arr.tobytes(), usage=wgpu.BufferUsage.STORAGE)
        self.bg_lut_from_a = self._bg(self.pipe_lut, [self.u_lut, self.buf_lut, self.buf_a, self.buf_b])
        self.bg_lut_from_b = self._bg(self.pipe_lut, [self.u_lut, self.buf_lut, self.buf_b, self.buf_a])

    def _rebuild_mask_bgs(self) -> None:
        self.bg_masks_from_a = [
            self._bg(self.pipe_mask, [u_m, self.buf_a, self.buf_layer, self.buf_matte, self.buf_b, self.buf_mask_cov])
            for u_m in self.u_masks
        ]
        self.bg_masks_from_b = [
            self._bg(self.pipe_mask, [u_m, self.buf_b, self.buf_layer, self.buf_matte, self.buf_a, self.buf_mask_cov])
            for u_m in self.u_masks
        ]

    def upload_matte_gray_u8(self, matte_bytes: bytes, mw: int, mh: int) -> None:
        arr = np.frombuffer(matte_bytes, dtype=np.uint8).astype(np.float32) * (1.0 / 255.0)
        if mw != self._matte_w or mh != self._matte_h:
            self._matte_w = mw
            self._matte_h = mh
            self.buf_matte = self.device.create_buffer(size=arr.nbytes, usage=wgpu.BufferUsage.STORAGE | wgpu.BufferUsage.COPY_DST)
            self._rebuild_mask_bgs()
        self.queue.write_buffer(self.buf_matte, 0, arr.tobytes())

    def read_mask_cov(self) -> np.ndarray:
        enc = self.device.create_command_encoder()
        enc.copy_buffer_to_buffer(self.buf_mask_cov, 0, self.buf_cov_readback, 0, self.count * 4)
        self.queue.submit([enc.finish()])
        self.buf_cov_readback.map_sync(wgpu.MapMode.READ)
        arr = np.frombuffer(bytes(self.buf_cov_readback.read_mapped()), dtype=np.float32).reshape(self.height, self.width).copy()
        self.buf_cov_readback.unmap()
        return arr

    def upload_params(
        self,
        params: Dict[str, Any],
        frame_idx: int = 0,
        cur_time_sec: Optional[float] = None,
    ) -> Tuple[int, bool]:
        cfg = deep_merge(default_params(), params)
        g = cfg["grade"]

        remap_bytes, remap_cnt = pack_remap_buffer(g.get("remaps"))
        self.queue.write_buffer(self.buf_remaps, 0, remap_bytes)

        grade_bytes = pack_grade_uniform(self.width, self.height, g, remap_cnt)
        self.queue.write_buffer(self.u_grade, 0, grade_bytes)

        curve_lut = build_monotone_curve_lut(g.get("curvePoints"), g.get("curveRegions"))
        self.queue.write_buffer(self.buf_curve, 0, curve_lut.tobytes())

        # Multi-layer Mask Stack (up to 4 layers, backward-compatible with legacy single `mask`)
        m_valid = {"linear", "radial", "range", "ai_matte"}
        raw_masks = cfg.get("masks")
        active_layers: List[Dict[str, Any]] = []
        if isinstance(raw_masks, list) and len(raw_masks) > 0:
            for item in raw_masks:
                if isinstance(item, dict) and item.get("enabled", True) and str(item.get("type") or "off") in m_valid:
                    active_layers.append(item)
                    if len(active_layers) >= 4:
                        break
        else:
            m_legacy = cfg.get("mask") or {}
            if m_legacy.get("enabled", True) and str(m_legacy.get("type") or "off") in m_valid:
                active_layers.append(m_legacy)

        has_any_mask_cov = False
        for i, layer in enumerate(active_layers):
            eff_layer = layer
            if cur_time_sec is not None and str(layer.get("type") or "") == "ai_matte":
                m_start = float(layer.get("matteStartSec") or 0.0)
                m_dur = float(layer.get("matteDurationSec") or 0.0)
                if (m_start > 0.0 and cur_time_sec + 1e-3 < m_start) or (
                    m_dur > 0.0 and m_start > 0.0 and cur_time_sec > m_start + m_dur + 0.05
                ):
                    eff_layer = {**layer, "opacity": 0.0}
            lg_bytes, lr_bytes, m_bytes, protect_mtf = pack_mask_layer_payload(
                self.width, self.height, self._matte_w, self._matte_h, eff_layer, i
            )
            if protect_mtf:
                has_any_mask_cov = True
            self.queue.write_buffer(self.buf_remaps_layers[i], 0, lr_bytes)
            self.queue.write_buffer(self.u_grade_layers[i], 0, lg_bytes)
            self.queue.write_buffer(self.u_masks[i], 0, m_bytes)

        lut_cfg = cfg["lut"]
        self._ensure_lut(lut_cfg)
        lut_on = 1 if (lut_cfg.get("enabled") and self._lut_path_loaded) else 0
        lut_bytes = struct.pack(
            "<4I12f",
            self.width, self.height, self._lut_size, lut_on,
            self._lut_dmin[0], self._lut_dmin[1], self._lut_dmin[2], 0.0,
            self._lut_dmax[0], self._lut_dmax[1], self._lut_dmax[2], 0.0,
            float(lut_cfg.get("intensity", 0.75)), 0.0, 0.0, 0.0,
        )
        self.queue.write_buffer(self.u_lut, 0, lut_bytes)

        opt_bytes, opt_active = pack_optical_uniform(
            self.width, self.height, self.half_w, self.half_h,
            self.qtr_w, self.qtr_h, cfg["optical"], frame_idx, has_any_mask_cov,
        )
        self.queue.write_buffer(self.u_opt, 0, opt_bytes)
        return len(active_layers), opt_active

    def process_frame_bytes(
        self,
        rgba_bytes: bytes,
        params: Dict[str, Any],
        frame_idx: int = 0,
        cur_time_sec: Optional[float] = None,
    ) -> bytes:
        num_masks, opt_active = self.upload_params(params, frame_idx=frame_idx, cur_time_sec=cur_time_sec)
        self.queue.write_buffer(self.buf_u8_in, 0, rgba_bytes)

        enc = self.device.create_command_encoder()

        def run1d(pipe, bg, n):
            cp = enc.begin_compute_pass()
            cp.set_pipeline(pipe)
            cp.set_bind_group(0, bg)
            cp.dispatch_workgroups((n + 255) // 256, 1, 1)
            cp.end()

        def run2d(pipe, bg, w, h):
            cp = enc.begin_compute_pass()
            cp.set_pipeline(pipe)
            cp.set_bind_group(0, bg)
            cp.dispatch_workgroups((w + 15) // 16, (h + 15) // 16, 1)
            cp.end()

        run1d(self.pipe_unpack, self.bg_unpack, self.count)
        run2d(self.pipe_grade, self.bg_grade, self.width, self.height)  # raw -> A
        cur = "a"

        for i in range(num_masks):
            if cur == "a":
                run2d(self.pipe_grade, self.bg_grade_layers_from_a[i], self.width, self.height)
                run2d(self.pipe_mask, self.bg_masks_from_a[i], self.width, self.height)
                cur = "b"
            else:
                run2d(self.pipe_grade, self.bg_grade_layers_from_b[i], self.width, self.height)
                run2d(self.pipe_mask, self.bg_masks_from_b[i], self.width, self.height)
                cur = "a"

        if cur == "a":
            run2d(self.pipe_lut, self.bg_lut_from_a, self.width, self.height)
            cur = "b"
        else:
            run2d(self.pipe_lut, self.bg_lut_from_b, self.width, self.height)
            cur = "a"

        if opt_active:
            run2d(self.pipe_extract, self.bg_extract_a if cur == "a" else self.bg_extract_b, self.half_w, self.half_h)
            run2d(self.pipe_gauss, self.bg_half_h, self.half_w, self.half_h)
            run2d(self.pipe_gauss, self.bg_half_v, self.half_w, self.half_h)
            run2d(self.pipe_down, self.bg_down_qtr, self.qtr_w, self.qtr_h)
            run2d(self.pipe_gauss, self.bg_qtr_h, self.qtr_w, self.qtr_h)
            run2d(self.pipe_gauss, self.bg_qtr_v, self.qtr_w, self.qtr_h)
            if cur == "a":
                run2d(self.pipe_comp, self.bg_comp_from_a, self.width, self.height)
                cur = "b"
            else:
                run2d(self.pipe_comp, self.bg_comp_from_b, self.width, self.height)
                cur = "a"

        run1d(self.pipe_pack, self.bg_pack_a if cur == "a" else self.bg_pack_b, self.count)

        enc.copy_buffer_to_buffer(self.buf_u8_out, 0, self.buf_readback, 0, self.count * 4)
        self.queue.submit([enc.finish()])

        self.buf_readback.map_sync(wgpu.MapMode.READ)
        out_bytes = bytes(self.buf_readback.read_mapped())
        self.buf_readback.unmap()
        return out_bytes


def probe_video_basic(path: Path) -> Dict[str, Any]:
    out = subprocess.check_output(
        [
            "ffprobe", "-v", "error", "-print_format", "json",
            "-show_streams", "-show_format", str(path),
        ],
        text=True,
    )
    info = json.loads(out)
    v = next(s for s in info["streams"] if s.get("codec_type") == "video")
    w = int(v["width"])
    h = int(v["height"])
    rot = 0
    for sd in v.get("side_data_list") or []:
        if "rotation" in sd:
            rot = int(round(float(sd["rotation"])))
    if abs(rot) in (90, 270):
        w, h = h, w
    r_fps = v.get("avg_frame_rate") or v.get("r_frame_rate") or "30/1"
    num, den = (int(x) for x in r_fps.split("/")) if "/" in r_fps else (int(float(r_fps)), 1)
    fps = round(num / max(1, den), 3)
    dur = float(info.get("format", {}).get("duration") or v.get("duration") or 0.0)
    has_audio = any(s.get("codec_type") == "audio" for s in info["streams"])
    return {"width": w, "height": h, "fps": fps, "duration": dur, "hasAudio": has_audio}


def apply_wgpu_grade_to_image(im: Image.Image, wgpu_grade: Dict[str, Any]) -> Image.Image:
    """Apply per-clip Metal WebGPU grade + masks + LUT to a full-res PIL image."""
    rgba = im.convert("RGBA")
    w, h = rgba.size
    eng = WgpuEffectsEngine(w, h)
    params = build_clip_only_params(wgpu_grade)
    out_bytes = eng.process_frame_bytes(rgba.tobytes(), params, frame_idx=0)
    return Image.frombytes("RGBA", (w, h), out_bytes).convert("RGB")


def _resolve_matte_info(params: Dict[str, Any]) -> Tuple[str, float, float]:
    raw_masks = params.get("masks")
    if isinstance(raw_masks, list) and len(raw_masks) > 0:
        for ml in raw_masks:
            if isinstance(ml, dict) and ml.get("enabled", True) and ml.get("type") == "ai_matte" and ml.get("mattePath"):
                return (
                    str(ml.get("mattePath")),
                    max(0.0, float(ml.get("matteStartSec") or 0.0)),
                    max(0.0, float(ml.get("matteDurationSec") or 0.0)),
                )
    elif (params.get("mask") or {}).get("type") == "ai_matte":
        m = params.get("mask") or {}
        return (
            str(m.get("mattePath") or ""),
            max(0.0, float(m.get("matteStartSec") or 0.0)),
            max(0.0, float(m.get("matteDurationSec") or 0.0)),
        )
    return "", 0.0, 0.0


def _resolve_matte_path(params: Dict[str, Any]) -> str:
    return _resolve_matte_info(params)[0]


def apply_wgpu_to_video(
    src_path: Path,
    out_path: Path,
    params: Dict[str, Any],
    fps: float = 0.0,
    bitrate: str = "16M",
    start_sec: float = 0.0,
    duration_sec: float = 0.0,
    max_width: int = 0,
    keep_audio: bool = False,
    progress_cb: Optional[Callable[[int, int], None]] = None,
) -> Dict[str, Any]:
    """Stream video through Metal WebGPU compute shaders and encode H.264 (VideoToolbox -> libx264 fallback)."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    meta = probe_video_basic(src_path)
    w, h = meta["width"], meta["height"]
    if max_width and w > max_width:
        scale = max_width / w
        w = (int(round(w * scale)) // 2) * 2
        h = (int(round(h * scale)) // 2) * 2
    use_fps = fps or meta["fps"] or 30.0
    est_frames = max(1, int(round((duration_sec if duration_sec > 0 else meta["duration"]) * use_fps)))

    eng = WgpuEffectsEngine(w, h)
    t0 = time.monotonic()

    def _run_pipe(encoder_args: List[str]) -> Tuple[int, int, float]:
        dec_cmd = ["ffmpeg", "-v", "error"]
        if start_sec > 0:
            dec_cmd += ["-ss", f"{start_sec:.3f}"]
        dec_cmd += ["-i", str(src_path)]
        if duration_sec > 0:
            dec_cmd += ["-t", f"{duration_sec:.3f}"]
        dec_cmd += [
            "-vf", f"scale={w}:{h}:flags=lanczos,fps={use_fps}",
            "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1",
        ]

        enc_cmd = [
            "ffmpeg", "-y", "-v", "error",
            "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{w}x{h}", "-r", f"{use_fps}", "-i", "pipe:0",
        ]
        if keep_audio and meta["hasAudio"]:
            if start_sec > 0:
                enc_cmd += ["-ss", f"{start_sec:.3f}"]
            enc_cmd += ["-i", str(src_path)]
            if duration_sec > 0:
                enc_cmd += ["-t", f"{duration_sec:.3f}"]
            enc_cmd += ["-map", "0:v:0", "-map", "1:a:0?", "-c:a", "aac", "-b:a", "192k"]
        else:
            enc_cmd += ["-an"]
        enc_cmd += encoder_args + [str(out_path)]

        dec = subprocess.Popen(dec_cmd, stdout=subprocess.PIPE)
        enc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
        assert dec.stdout is not None and enc.stdin is not None

        matte_dec = None
        matte_w, matte_h = 0, 0
        matte_path, matte_start_sec, matte_dur_sec = _resolve_matte_info(params)
        if matte_path and Path(matte_path).exists():
            m_meta = probe_video_basic(Path(matte_path))
            matte_w, matte_h = m_meta["width"], m_meta["height"]
            m_cmd = ["ffmpeg", "-v", "error"]
            matte_seek = max(0.0, start_sec - matte_start_sec)
            if matte_seek > 0:
                m_cmd += ["-ss", f"{matte_seek:.3f}"]
            m_cmd += ["-i", matte_path]
            if duration_sec > 0:
                m_cmd += ["-t", f"{duration_sec:.3f}"]
            m_cmd += ["-vf", f"fps={use_fps}", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]
            matte_dec = subprocess.Popen(m_cmd, stdout=subprocess.PIPE)

        frame_bytes = w * h * 4
        matte_frame_bytes = matte_w * matte_h
        frames = 0
        t_gpu = 0.0
        half_frame_sec = 0.5 / max(1.0, use_fps)
        try:
            while True:
                buf = dec.stdout.read(frame_bytes)
                if len(buf) < frame_bytes:
                    break
                cur_sec = start_sec + (frames / max(1e-3, use_fps))
                if (
                    matte_dec is not None
                    and matte_dec.stdout is not None
                    and matte_frame_bytes > 0
                    and cur_sec + half_frame_sec >= matte_start_sec
                    and (matte_dur_sec <= 0.0 or matte_start_sec <= 0.0 or cur_sec <= matte_start_sec + matte_dur_sec + 0.05)
                ):
                    mbuf = matte_dec.stdout.read(matte_frame_bytes)
                    if len(mbuf) == matte_frame_bytes:
                        eng.upload_matte_gray_u8(mbuf, matte_w, matte_h)
                tg0 = time.monotonic()
                graded = eng.process_frame_bytes(buf, params, frame_idx=frames, cur_time_sec=cur_sec)
                t_gpu += time.monotonic() - tg0
                try:
                    enc.stdin.write(graded)
                except BrokenPipeError:
                    break
                frames += 1
                if progress_cb and (frames % 12 == 0 or frames == est_frames):
                    progress_cb(frames, est_frames)
        finally:
            dec.stdout.close()
            try:
                enc.stdin.close()
            except Exception:
                pass
            dec.wait()
            rc = enc.wait()
            if matte_dec is not None:
                if matte_dec.stdout:
                    matte_dec.stdout.close()
                matte_dec.wait()
        return rc, frames, t_gpu

    vt_args = [
        "-c:v", "h264_videotoolbox", "-b:v", bitrate, "-allow_sw", "1",
        "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
        "-movflags", "+faststart",
    ]
    sw_args = [
        "-c:v", "libx264", "-preset", "veryfast", "-b:v", bitrate,
        "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
        "-movflags", "+faststart",
    ]
    rc, frames, t_gpu = _run_pipe(vt_args)
    if rc != 0 or not out_path.exists() or out_path.stat().st_size < 1024:
        rc, frames, t_gpu = _run_pipe(sw_args)
    if rc != 0 or not out_path.exists():
        raise RuntimeError(f"WgpuEffectsEngine video encode failed (rc={rc}) for {src_path}")

    elapsed = max(1e-3, time.monotonic() - t0)
    return {
        "ok": True,
        "adapter": eng.adapter_name,
        "width": w,
        "height": h,
        "fps": use_fps,
        "frames": frames,
        "totalSec": round(elapsed, 2),
        "gpuOnlySec": round(t_gpu, 2),
        "effectiveFps": round(frames / elapsed, 1),
        "gpuFps": round(frames / max(1e-3, t_gpu), 1),
        "output": str(out_path),
    }


def apply_wgpu_clip_grade_to_video(
    src_path: Path,
    out_path: Path,
    wgpu_grade: Dict[str, Any],
    fps: float,
    bitrate: str = "16M",
) -> Dict[str, Any]:
    """Per-clip master grading pass (Grade + Masks + LUT only; optical finish bypassed)."""
    return apply_wgpu_to_video(
        src_path, out_path, build_clip_only_params(wgpu_grade),
        fps=fps, bitrate=bitrate, keep_audio=False,
    )


def apply_wgpu_optical_to_video(
    src_path: Path,
    out_path: Path,
    wgpu_optical: Dict[str, Any],
    fps: float,
    bitrate: str = "16M",
    progress_cb: Optional[Callable[[int, int], None]] = None,
) -> Dict[str, Any]:
    """Global post-concat master optical pass (Softness/Diffusion/Halation/Ghost/Grain only)."""
    return apply_wgpu_to_video(
        src_path, out_path, build_optical_only_params(wgpu_optical),
        fps=fps, bitrate=bitrate, keep_audio=False, progress_cb=progress_cb,
    )


def main() -> None:
    p = argparse.ArgumentParser(description="Video Studio Headless Metal WebGPU Effects Renderer")
    sub = p.add_subparsers(dest="cmd", required=True)

    pf = sub.add_parser("render-frame")
    pf.add_argument("--input", required=True)
    pf.add_argument("--output", required=True)
    pf.add_argument("--params", default="")
    pf.add_argument("--frame", type=int, default=0)

    pv = sub.add_parser("render-video")
    pv.add_argument("--input", required=True)
    pv.add_argument("--output", required=True)
    pv.add_argument("--params", default="")
    pv.add_argument("--start", type=float, default=0.0)
    pv.add_argument("--duration", type=float, default=0.0)
    pv.add_argument("--max-width", type=int, default=0)
    pv.add_argument("--fps", type=float, default=0.0)
    pv.add_argument("--bitrate", default="16M")

    args = p.parse_args()
    if args.cmd == "render-frame":
        params = json.loads(Path(args.params).read_text()) if args.params else default_params()
        im = Image.open(args.input).convert("RGBA")
        w, h = im.size
        t0 = time.monotonic()
        eng = WgpuEffectsEngine(w, h)
        t_init = time.monotonic() - t0
        t1 = time.monotonic()
        out_bytes = eng.process_frame_bytes(im.tobytes(), params, frame_idx=args.frame)
        t_frame = (time.monotonic() - t1) * 1000.0
        out_im = Image.frombytes("RGBA", (w, h), out_bytes).convert("RGB")
        Path(args.output).parent.mkdir(parents=True, exist_ok=True)
        out_im.save(args.output)
        print(json.dumps({
            "ok": True, "adapter": eng.adapter_name, "width": w, "height": h,
            "initMs": round(t_init * 1000.0, 1), "frameMs": round(t_frame, 2), "output": str(args.output),
        }))
    elif args.cmd == "render-video":
        params = json.loads(Path(args.params).read_text()) if args.params else default_params()
        res = apply_wgpu_to_video(
            Path(args.input), Path(args.output), params,
            fps=args.fps, bitrate=args.bitrate, start_sec=args.start,
            duration_sec=args.duration, max_width=args.max_width, keep_audio=True,
        )
        print(json.dumps(res))


if __name__ == "__main__":
    main()
