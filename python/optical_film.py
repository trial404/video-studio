#!/usr/bin/env python3
"""
LUT-Accelerated 32-Bit Linear-Light Optical Film Finish Pass (`optical_film.py`).

Implements the Chungking Express / vintage T1.3 optical finish approved for 1080p SDR footage:
  - Vintage T1.3 optical MTF softening / negative micro-clarity (melts synthetic iPhone sharpening)
  - Highlight dynamic range carving (~0.74 ridge separation so misty silhouettes stay crisp)
  - Cool cyan-slate shadows & cool-blue atmospheric presence (configurable via `coolTint`)
  - 3-octave linear-light "Deep Glow" (Black Pro-Mist 1/2) + dark-edge-masked 35mm halation
  - Whisper-fine organic luma grain (tile-rolled per frame for speed)

Uses precomputed 4096-entry 1D LUTs for nonlinear curves/gamma + downsampled pyramid Gaussian blurs
so 1080x1920 renders ~6-8x faster than naive per-pixel pow()/exp() math with visually identical output.
"""
from __future__ import annotations

import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

from common import (
    build_cli_parser,
    emit_error,
    emit_progress,
    emit_result,
    parse_json_args,
    probe_media_summary,
)

LUT_SIZE = 4096
_LUT_X = np.linspace(0.0, 1.0, LUT_SIZE, dtype=np.float32)

# Precomputed nonlinear 1D LUTs (eliminates millions of pow/exp calls per frame)
_SRGB_TO_LIN_LUT = np.power(_LUT_X, 2.2).astype(np.float32)
_LIN_TO_SRGB_LUT = np.power(_LUT_X, 1.0 / 2.2).astype(np.float32)

# Tone shaping curve: shadow anchor + 0.74 ridge highlight carve + >0.88 highlight peak lift
_TONE_CURVE_LUT = np.clip(
    _LUT_X
    - 0.055 * np.exp(-((_LUT_X - 0.16) / 0.16) ** 2)
    - 0.072 * np.exp(-((_LUT_X - 0.74) / 0.14) ** 2)
    + 0.048 * np.clip((_LUT_X - 0.88) / 0.12, 0.0, 1.0) ** 1.4,
    0.0,
    1.0,
).astype(np.float32)

_SHADOW_W_LUT = (np.clip(1.0 - _LUT_X * 1.65, 0.0, 1.0) ** 1.3).astype(np.float32)
_MIST_W_LUT = np.exp(-((_LUT_X - 0.74) / 0.17) ** 2).astype(np.float32)
_BRIGHT_GATE_LUT = (np.clip((_LUT_X - 0.58) / 0.42, 0.0, 1.0) ** 1.55).astype(np.float32)
_DARK_EDGE_LUT = (np.clip(1.0 - _LUT_X * 1.18, 0.06, 1.0) ** 1.15).astype(np.float32)

PRESETS: Dict[str, Dict[str, float]] = {
    "pure_halation": {
        "coolTint": 0.0,
        "colorShift": 0.0,
        "halationStrength": 1.0,
        "softness": 0.95,
        "grainStrength": 0.85,
    },
    "chungking_cool": {
        "coolTint": 1.0,
        "colorShift": 1.0,
        "halationStrength": 1.0,
        "softness": 1.0,
        "grainStrength": 0.9,
    },
    "natural_soft": {
        "coolTint": 0.35,
        "colorShift": 0.35,
        "halationStrength": 0.8,
        "softness": 0.85,
        "grainStrength": 0.65,
    },
}


def _lut_eval(arr: np.ndarray, lut: np.ndarray) -> np.ndarray:
    idx = np.clip((arr * (LUT_SIZE - 1) + 0.5).astype(np.int32), 0, LUT_SIZE - 1)
    return lut[idx]


def _blur_pyramid(img: np.ndarray, sigma: float, ds: int) -> np.ndarray:
    h, w = img.shape[:2]
    small = cv2.resize(img, (max(1, w // ds), max(1, h // ds)), interpolation=cv2.INTER_AREA)
    blurred = cv2.GaussianBlur(small, (0, 0), sigmaX=max(0.1, sigma / ds))
    return cv2.resize(blurred, (w, h), interpolation=cv2.INTER_LINEAR)


def resolve_optical_params(config: Optional[Dict[str, Any]]) -> Optional[Dict[str, float]]:
    if not config:
        return None
    preset = str(config.get("preset") or "off").strip().lower()
    if preset == "off":
        return None
    base = dict(PRESETS.get(preset, PRESETS["pure_halation"]))
    for key in ("coolTint", "colorShift", "halationStrength", "softness", "grainStrength"):
        if key in config and config[key] is not None:
            base[key] = max(0.0, min(1.5, float(config[key])))
    return base


_HSL_BANDS: List[Tuple[str, float, float]] = [
    ("red", 0.0, 30.0),
    ("orange", 30.0, 28.0),
    ("yellow", 60.0, 32.0),
    ("green", 120.0, 52.0),
    ("blue", 215.0, 55.0),
    ("purple", 290.0, 48.0),
]


def is_identity_grade(grade: Optional[Dict[str, Any]]) -> bool:
    """Return True when grade is missing or all wheels/sliders are at neutral zero."""
    if not grade or not isinstance(grade, dict):
        return True
    for k in ("dehaze", "exposure", "contrast", "saturation", "temp", "tint"):
        if abs(float(grade.get(k) or 0.0)) > 1e-4:
            return False
    for wk in ("shadows", "midtones", "highlights", "master"):
        w = grade.get(wk)
        if isinstance(w, dict):
            if (
                abs(float(w.get("x") or 0.0)) > 1e-4
                or abs(float(w.get("y") or 0.0)) > 1e-4
                or abs(float(w.get("luma") or 0.0)) > 1e-4
            ):
                return False
    tc = grade.get("toneCurve")
    if isinstance(tc, dict):
        for tk in ("highlights", "lights", "darks", "shadows"):
            if abs(float(tc.get(tk) or 0.0)) > 1e-4:
                return False
        pts = tc.get("points")
        if isinstance(pts, list) and len(pts) >= 2:
            for pt in pts:
                if isinstance(pt, dict) and abs(float(pt.get("y", 0.0)) - float(pt.get("x", 0.0))) > 1e-3:
                    return False
    hsl = grade.get("hsl")
    if isinstance(hsl, dict):
        for band, _, _ in _HSL_BANDS:
            b = hsl.get(band)
            if isinstance(b, dict):
                if abs(float(b.get("hue") or 0.0)) > 1e-3 or abs(float(b.get("sat") or 0.0)) > 1e-4:
                    return False
    return True


def _wheel_rgb_delta(wheel: Optional[Dict[str, Any]], color_amp: float = 0.28, luma_amp: float = 0.28) -> Tuple[np.ndarray, float]:
    """Convert unit-circle (x, y) + luma into exact zero-mean RGB shift matching CSS conic-gradient(from 90deg)."""
    if not isinstance(wheel, dict):
        return np.zeros(3, dtype=np.float32), 0.0
    x = max(-1.0, min(1.0, float(wheel.get("x") or 0.0)))
    y = max(-1.0, min(1.0, float(wheel.get("y") or 0.0)))
    luma = max(-1.0, min(1.0, float(wheel.get("luma") or 0.0)))
    # r = x, g = -0.5x + (sqrt(3)/2)y, b = -0.5x - (sqrt(3)/2)y -> exact 0deg=Red, 60=Yellow, 120=Green, 180=Cyan, 240=Blue, 300=Magenta
    s3_2 = 0.8660254
    vec = np.array([x, -0.5 * x + s3_2 * y, -0.5 * x - s3_2 * y], dtype=np.float32) * float(color_amp)
    return vec, luma * float(luma_amp)


def _eval_monotonic_curve_lut(points: List[Dict[str, Any]], x_lut: np.ndarray) -> np.ndarray:
    """Fritsch-Carlson monotonic cubic Hermite spline matching Lightroom/Resolve point Tone Curve."""
    clean: List[Tuple[float, float]] = []
    for p in points:
        if isinstance(p, dict):
            px = max(0.0, min(1.0, float(p.get("x", 0.0))))
            py = max(0.0, min(1.0, float(p.get("y", px))))
            clean.append((px, py))
    if len(clean) < 2:
        return x_lut.copy()
    clean.sort(key=lambda t: t[0])
    # Deduplicate points closer than 0.004 in x
    dedup: List[Tuple[float, float]] = [clean[0]]
    for px, py in clean[1:]:
        if px - dedup[-1][0] < 0.004:
            dedup[-1] = (dedup[-1][0], py)
        else:
            dedup.append((px, py))
    if len(dedup) < 2:
        return x_lut.copy()

    xs = np.array([p[0] for p in dedup], dtype=np.float64)
    ys = np.array([p[1] for p in dedup], dtype=np.float64)
    n = len(xs)
    dxs = np.diff(xs)
    dys = np.diff(ys)
    slopes = dys / np.maximum(1e-6, dxs)

    tangents = np.zeros(n, dtype=np.float64)
    tangents[0] = slopes[0]
    tangents[-1] = slopes[-1]
    for i in range(1, n - 1):
        if slopes[i - 1] * slopes[i] <= 0:
            tangents[i] = 0.0
        else:
            tangents[i] = 0.5 * (slopes[i - 1] + slopes[i])
    for i in range(n - 1):
        if abs(slopes[i]) < 1e-7:
            tangents[i] = 0.0
            tangents[i + 1] = 0.0
        else:
            a = tangents[i] / slopes[i]
            b = tangents[i + 1] / slopes[i]
            h = np.hypot(a, b)
            if h > 3.0:
                s = 3.0 / h
                tangents[i] = s * a * slopes[i]
                tangents[i + 1] = s * b * slopes[i]

    out = np.empty_like(x_lut, dtype=np.float32)
    out[x_lut <= xs[0]] = float(ys[0])
    out[x_lut >= xs[-1]] = float(ys[-1])
    for i in range(n - 1):
        mask = (x_lut >= xs[i]) & (x_lut <= xs[i + 1])
        if not np.any(mask):
            continue
        dx = max(1e-6, xs[i + 1] - xs[i])
        t = (x_lut[mask].astype(np.float64) - xs[i]) / dx
        t2 = t * t
        t3 = t2 * t
        h00 = 2.0 * t3 - 3.0 * t2 + 1.0
        h10 = t3 - 2.0 * t2 + t
        h01 = -2.0 * t3 + 3.0 * t2
        h11 = t3 - t2
        val = h00 * ys[i] + h10 * dx * tangents[i] + h01 * ys[i + 1] + h11 * dx * tangents[i + 1]
        out[mask] = np.clip(val, 0.0, 1.0).astype(np.float32)
    return out


def apply_clip_grade_bgr(bgr_u8: np.ndarray, grade: Optional[Dict[str, Any]]) -> np.ndarray:
    """
    Apply per-clip Color & FX grade to a single BGR uint8 frame:
      1. Exposure, Temp, Tint, Contrast
      2. Dehaze (dark-channel atmospheric veil removal)
      3. 4 Color Wheels (Shadows / Midtones / Highlights / Master: color puck + brightness)
      4. Global Saturation + 6-Band Selective HSL (Red, Orange, Yellow, Green, Blue, Purple)
    Shared identically between Tab 3 single-frame preview and Tab 3 final 1080p master export.
    """
    if is_identity_grade(grade):
        return bgr_u8
    assert grade is not None

    rgb = bgr_u8[..., ::-1].astype(np.float32) * (1.0 / 255.0)
    h, w = rgb.shape[:2]

    # 1. Exposure, White Balance (Temp / Tint), Contrast
    exposure = max(-2.0, min(2.0, float(grade.get("exposure") or 0.0)))
    if abs(exposure) > 1e-4:
        rgb = rgb * float(2.0 ** (exposure * 0.75))

    temp = max(-1.0, min(1.0, float(grade.get("temp") or 0.0)))
    tint = max(-1.0, min(1.0, float(grade.get("tint") or 0.0)))
    if abs(temp) > 1e-4 or abs(tint) > 1e-4:
        rgb[..., 0] = rgb[..., 0] + temp * 0.14 + tint * 0.06
        rgb[..., 1] = rgb[..., 1] - tint * 0.12
        rgb[..., 2] = rgb[..., 2] - temp * 0.14 + tint * 0.06

    contrast = max(-1.0, min(1.0, float(grade.get("contrast") or 0.0)))
    if abs(contrast) > 1e-4:
        rgb = (rgb - 0.5) * (1.0 + contrast * 0.65) + 0.5

    rgb = np.clip(rgb, 0.0, 1.0)

    # 1b. Interactive Point Curve + Parametric 4-Region Tone Curve (Shadows / Darks / Lights / Highlights)
    tc = grade.get("toneCurve")
    if isinstance(tc, dict):
        tc_sh = max(-1.0, min(1.0, float(tc.get("shadows") or 0.0)))
        tc_dk = max(-1.0, min(1.0, float(tc.get("darks") or 0.0)))
        tc_lt = max(-1.0, min(1.0, float(tc.get("lights") or 0.0)))
        tc_hi = max(-1.0, min(1.0, float(tc.get("highlights") or 0.0)))
        pts = tc.get("points")
        has_pts = isinstance(pts, list) and len(pts) >= 2 and any(
            isinstance(p, dict) and abs(float(p.get("y", 0.0)) - float(p.get("x", 0.0))) > 1e-3 for p in pts
        )
        has_param = max(abs(tc_sh), abs(tc_dk), abs(tc_lt), abs(tc_hi)) > 1e-4
        if has_pts or has_param:
            x_lut = _LUT_X
            tc_lut = _eval_monotonic_curve_lut(pts, x_lut) if has_pts else x_lut.copy()
            if has_param:
                curve_delta = (
                    tc_sh * 0.22 * np.exp(-((x_lut - 0.12) / 0.15) ** 2)
                    + tc_dk * 0.22 * np.exp(-((x_lut - 0.34) / 0.17) ** 2)
                    + tc_lt * 0.22 * np.exp(-((x_lut - 0.66) / 0.17) ** 2)
                    + tc_hi * 0.22 * np.exp(-((x_lut - 0.88) / 0.15) ** 2)
                )
                tc_lut = np.clip(tc_lut + curve_delta, 0.0, 1.0).astype(np.float32)
            rgb = _lut_eval(rgb, tc_lut)

    # 2. Dehaze (dark-channel veil removal when > 0, soft atmospheric mist when < 0)
    dehaze = max(-1.0, min(1.0, float(grade.get("dehaze") or 0.0)))
    if dehaze > 1e-4:
        dark = np.minimum(np.minimum(rgb[..., 0], rgb[..., 1]), rgb[..., 2])
        veil = _blur_pyramid(dark, sigma=max(10.0, w * 0.028), ds=4)
        strength = 0.58 * dehaze
        denom = np.maximum(0.35, 1.0 - strength * veil)[..., None]
        rgb = np.clip((rgb - strength * veil[..., None]) / denom, 0.0, 1.0)
        # Subtle saturation compensation matching Lightroom/Resolve Dehaze
        lum_dh = (0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2])[..., None]
        rgb = np.clip(lum_dh + (rgb - lum_dh) * (1.0 + 0.14 * dehaze), 0.0, 1.0)
    elif dehaze < -1e-4:
        mist = -dehaze * 0.32
        rgb = np.clip(rgb * (1.0 - mist) + 0.88 * mist, 0.0, 1.0)

    # 3. 4 Color Wheels: Shadows, Midtones, Highlights, Master
    sh_c, sh_l = _wheel_rgb_delta(grade.get("shadows"), color_amp=0.28, luma_amp=0.25)
    md_c, md_l = _wheel_rgb_delta(grade.get("midtones"), color_amp=0.28, luma_amp=0.25)
    hi_c, hi_l = _wheel_rgb_delta(grade.get("highlights"), color_amp=0.28, luma_amp=0.25)
    ms_c, ms_l = _wheel_rgb_delta(grade.get("master"), color_amp=0.24, luma_amp=0.28)

    has_wheels = (
        np.any(np.abs(sh_c) > 1e-4) or abs(sh_l) > 1e-4
        or np.any(np.abs(md_c) > 1e-4) or abs(md_l) > 1e-4
        or np.any(np.abs(hi_c) > 1e-4) or abs(hi_l) > 1e-4
        or np.any(np.abs(ms_c) > 1e-4) or abs(ms_l) > 1e-4
    )
    if has_wheels:
        y_lum = 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]
        w_sh = ((1.0 - y_lum) ** 2)[..., None]
        w_md = (4.0 * y_lum * (1.0 - y_lum))[..., None]
        w_hi = (y_lum ** 2)[..., None]

        delta = (
            w_sh * (sh_c[None, None, :] + sh_l)
            + w_md * (md_c[None, None, :] + md_l)
            + w_hi * (hi_c[None, None, :] + hi_l)
            + (ms_c[None, None, :] + ms_l)
        )
        rgb = np.clip(rgb + delta, 0.0, 1.0)

    # 4. Global Saturation
    sat = max(-1.0, min(1.0, float(grade.get("saturation") or 0.0)))
    if abs(sat) > 1e-4:
        lum = (0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2])[..., None]
        rgb = np.clip(lum + (rgb - lum) * (1.0 + sat), 0.0, 1.0)

    # 5. 6-Band Selective HSL (Hue ±60°, Sat -1..+1)
    hsl_cfg = grade.get("hsl")
    if isinstance(hsl_cfg, dict):
        active_bands: List[Tuple[float, float, float, float]] = []
        for band_name, center_deg, half_w in _HSL_BANDS:
            b = hsl_cfg.get(band_name)
            if isinstance(b, dict):
                dh = max(-60.0, min(60.0, float(b.get("hue") or 0.0)))
                ds = max(-1.0, min(1.0, float(b.get("sat") or 0.0)))
                if abs(dh) > 1e-3 or abs(ds) > 1e-4:
                    active_bands.append((center_deg, half_w, dh, ds))
        if active_bands:
            hsv = cv2.cvtColor(rgb.astype(np.float32), cv2.COLOR_RGB2HSV)
            h_deg = hsv[..., 0]
            s_ch = hsv[..., 1]
            # Protect desaturated grays/neutrals from noisy hue shifts
            sat_gate = np.clip((s_ch - 0.05) / 0.14, 0.0, 1.0)
            hue_shift = np.zeros_like(h_deg)
            sat_shift = np.zeros_like(s_ch)
            for center_deg, half_w, dh, ds in active_bands:
                dist = np.abs(((h_deg - center_deg + 180.0) % 360.0) - 180.0)
                mask = dist < half_w
                if np.any(mask):
                    w_band = np.zeros_like(h_deg)
                    w_band[mask] = 0.5 * (1.0 + np.cos(np.pi * dist[mask] / half_w))
                    w_band *= sat_gate
                    if abs(dh) > 1e-3:
                        hue_shift += w_band * dh
                    if abs(ds) > 1e-4:
                        sat_shift += w_band * ds
            hsv[..., 0] = (h_deg + hue_shift) % 360.0
            hsv[..., 1] = np.clip(s_ch * (1.0 + sat_shift), 0.0, 1.0)
            rgb = np.clip(cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB), 0.0, 1.0)

    return (rgb[..., ::-1] * 255.0 + 0.5).astype(np.uint8)


def apply_clip_grade_to_video(
    input_mp4: Path,
    output_mp4: Path,
    grade: Dict[str, Any],
    fps: Optional[int] = None,
    bitrate: str = "16M",
) -> Dict[str, Any]:
    """Stream a single conformed clip segment through per-clip color grade using parallel CPU workers."""
    if is_identity_grade(grade):
        raise ValueError("Clip grade is identity")
    info = probe_media_summary(str(input_mp4))
    out_fps = int(fps or round(float(info.get("fps") or 30)))
    w, h, _ = _probe_exact_video_dims_and_frames(input_mp4, out_fps)
    workers = max(2, min(8, (os.cpu_count() or 4)))
    batch_size = workers * 2

    dec = subprocess.Popen(
        [
            "ffmpeg", "-v", "error", "-i", str(input_mp4),
            "-vf", f"fps={out_fps}",
            "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
        ],
        stdout=subprocess.PIPE,
    )
    enc = subprocess.Popen(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-r", str(out_fps), "-i", "-",
            "-c:v", "libx264", "-preset", "veryfast", "-b:v", bitrate,
            "-pix_fmt", "yuv420p",
            "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
            "-movflags", "+faststart",
            str(output_mp4),
        ],
        stdin=subprocess.PIPE,
    )
    frame_bytes = w * h * 3
    frames_done = 0
    assert dec.stdout is not None and enc.stdin is not None
    with ThreadPoolExecutor(max_workers=workers) as pool:
        while True:
            batch: List[np.ndarray] = []
            for _ in range(batch_size):
                buf = dec.stdout.read(frame_bytes)
                if len(buf) < frame_bytes:
                    break
                batch.append(np.frombuffer(buf, dtype=np.uint8).reshape((h, w, 3)))
            if not batch:
                break
            out_batch = list(pool.map(lambda fr: apply_clip_grade_bgr(fr, grade), batch))
            for out_fr in out_batch:
                enc.stdin.write(out_fr.tobytes())
                frames_done += 1
    enc.stdin.close()
    dec.stdout.close()
    dec.wait()
    enc.wait()
    if enc.returncode != 0:
        raise RuntimeError(f"FFmpeg encode failed during per-clip grade pass (code {enc.returncode})")
    return {"outputPath": str(output_mp4), "framesProcessed": frames_done, "width": w, "height": h, "fps": out_fps}


def preview_single_frame(
    input_path: Path,
    output_path: Path,
    grade: Optional[Dict[str, Any]] = None,
    optical_finish: Optional[Dict[str, Any]] = None,
    max_dim: int = 1280,
) -> Dict[str, Any]:
    """Run exact per-clip grade + optional optical film pass on one cached 1080p PNG for WYSIWYG Tab 3 preview."""
    bgr = cv2.imread(str(input_path), cv2.IMREAD_COLOR)
    if bgr is None:
        raise FileNotFoundError(f"Could not read frame image: {input_path}")
    h, w = bgr.shape[:2]
    if max_dim > 0 and max(h, w) > max_dim:
        sc = max_dim / float(max(h, w))
        bgr = cv2.resize(bgr, (max(2, int(round(w * sc))), max(2, int(round(h * sc)))), interpolation=cv2.INTER_AREA)
        h, w = bgr.shape[:2]

    out = apply_clip_grade_bgr(bgr, grade)
    opt_params = resolve_optical_params(optical_finish)
    if opt_params is not None:
        proc = OpticalFilmProcessor(w, h, opt_params, seed=42)
        out = proc.process_frame_bgr(out, frame_idx=0)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    ok = cv2.imwrite(str(output_path), out, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
    if not ok:
        raise RuntimeError(f"Failed to write preview JPEG: {output_path}")
    return {"outputPath": str(output_path), "width": w, "height": h}


class OpticalFilmProcessor:
    """Stateful per-clip/video optical film processor with pre-allocated tileable grain."""

    def __init__(self, width: int, height: int, params: Dict[str, float], seed: int = 42) -> None:
        self.w = width
        self.h = height
        self.scale = width / 540.0
        self.cool_tint = float(params.get("coolTint", 0.0))
        self.color_shift = float(params.get("colorShift", self.cool_tint))
        self.hal_strength = float(params.get("halationStrength", 1.0))
        self.softness = float(params.get("softness", 0.95))
        self.grain_strength = float(params.get("grainStrength", 0.85))
        self.rng = np.random.default_rng(seed)
        # Pre-generate one organic grain plate (oversized) and shift deterministically per frame index
        self._g_pad = 64
        self._grain_plate = self.rng.normal(
            0.0, 0.013 * self.grain_strength, size=(height + self._g_pad, width + self._g_pad, 1)
        ).astype(np.float32)

    def process_frame_bgr(self, bgr_u8: np.ndarray, frame_idx: int = 0) -> np.ndarray:
        rgb = bgr_u8[..., ::-1].astype(np.float32) * (1.0 / 255.0)

        # 1. Optical T1.3 Lens MTF Softness / Negative Micro-Clarity (color-neutral)
        if self.softness > 0.01:
            soft_fine = cv2.GaussianBlur(rgb, (0, 0), sigmaX=0.65 * self.scale * self.softness)
            soft_mid = _blur_pyramid(rgb, 2.4 * self.scale * self.softness, ds=2)
            veil = 0.18 * min(1.25, self.softness)
            img = (1.0 - veil) * soft_fine + veil * soft_mid
        else:
            img = rgb

        # 2. Optional Color-Temperature / Tone-Curve Science (0.0 in `pure_halation` -> untouched colors!)
        if self.color_shift > 0.01:
            curved = _lut_eval(img, _TONE_CURVE_LUT)
            if self.color_shift < 0.99:
                img = img * (1.0 - self.color_shift) + curved * self.color_shift
            else:
                img = curved

        if self.cool_tint > 0.01:
            luma = 0.2126 * img[..., 0] + 0.7152 * img[..., 1] + 0.0722 * img[..., 2]
            warm_mask = np.clip((img[..., 0] - img[..., 2]) * 2.5, 0.0, 1.0)
            cool_weight = 1.0 - 0.78 * warm_mask
            shadow_w = _lut_eval(luma, _SHADOW_W_LUT) * self.cool_tint
            mist_w = _lut_eval(luma, _MIST_W_LUT) * cool_weight * self.cool_tint

            img[..., 0] = np.clip(
                img[..., 0] - 0.028 * shadow_w - 0.028 * mist_w + 0.022 * warm_mask * (1.0 - np.minimum(1.0, shadow_w)),
                0.0,
                1.0,
            )
            img[..., 1] = np.clip(img[..., 1] + 0.008 * shadow_w + 0.002 * mist_w, 0.0, 1.0)
            img[..., 2] = np.clip(img[..., 2] + 0.034 * shadow_w + 0.040 * mist_w, 0.0, 1.0)

        # 3. Linear-Light Multi-Octave Deep Glow + Dark-Edge-Masked 35mm Halation
        if self.hal_strength > 0.01:
            lin = _lut_eval(img, _SRGB_TO_LIN_LUT)
            lin_luma = 0.2126 * lin[..., 0] + 0.7152 * lin[..., 1] + 0.0722 * lin[..., 2]

            bright_gate = _lut_eval(lin_luma, _BRIGHT_GATE_LUT)
            bright_src = lin * bright_gate[..., None]

            g1 = _blur_pyramid(bright_src, 4.5 * self.scale, ds=2)
            g2 = _blur_pyramid(bright_src, 15.0 * self.scale, ds=4)
            g3 = _blur_pyramid(bright_src, 38.0 * self.scale, ds=8)

            dark_edge_mask = _lut_eval(lin_luma, _DARK_EDGE_LUT)

            # Pure neutral bloom when coolTint == 0.0; cool silver-ice tint only when coolTint > 0
            cool_glow = np.array(
                [
                    1.0 - 0.08 * self.cool_tint,
                    1.0 - 0.02 * self.cool_tint,
                    1.0 + 0.08 * self.cool_tint,
                ],
                dtype=np.float32,
            )
            deep_glow = (0.48 * g1 + 0.34 * g2 + 0.18 * g3) * cool_glow[None, None, :]

            # Subtle neutral-warm 35mm film halation on high-contrast dark edges (reduced red shift when colorShift == 0)
            hal_tint = np.array(
                [1.0 + 0.28 * max(0.35, self.color_shift), 0.72 - 0.38 * self.color_shift, 0.58 - 0.48 * self.color_shift],
                dtype=np.float32,
            )
            edge_halation = (0.72 * g1 + 0.28 * g2) * hal_tint[None, None, :]

            lin_out = (
                lin
                + deep_glow * ((0.18 + 0.56 * dark_edge_mask[..., None]) * self.hal_strength)
                + edge_halation * ((0.26 * dark_edge_mask[..., None]) * self.hal_strength)
            )

            excess = np.maximum(lin_out - 0.90, 0.0)
            lin_out = np.where(lin_out > 0.90, 0.90 + excess / (1.0 + excess * 1.8), lin_out)
            out = _lut_eval(np.clip(lin_out, 0.0, 1.0), _LIN_TO_SRGB_LUT)
        else:
            out = img

        # 4. Filmic shadow floor polish (only when colorShift > 0) & whisper-fine organic grain
        if self.color_shift > 0.01:
            lift = 0.010 * self.color_shift
            out = np.clip(out * (1.0 - lift * 1.2) + lift, 0.0, 1.0)
        if self.grain_strength > 0.01:
            oy = (frame_idx * 17 + 7) % self._g_pad
            ox = (frame_idx * 29 + 13) % self._g_pad
            grain = self._grain_plate[oy : oy + self.h, ox : ox + self.w]
            mid_grain_w = 4.0 * out * (1.0 - out)
            out = np.clip(out + grain * mid_grain_w, 0.0, 1.0)

        return (out[..., ::-1] * 255.0 + 0.5).astype(np.uint8)


def _try_build_mps_processor(width: int, height: int, params: Dict[str, float]):
    """Build Apple Silicon PyTorch MPS batched GPU processor when available on host macOS."""
    try:
        import torch
        import torch.nn.functional as F

        if not torch.backends.mps.is_available():
            return None

        device = torch.device("mps")
        scale = width / 540.0
        cool_tint = float(params.get("coolTint", 0.0))
        color_shift = float(params.get("colorShift", cool_tint))
        hal_strength = float(params.get("halationStrength", 1.0))
        softness = float(params.get("softness", 0.95))
        grain_strength = float(params.get("grainStrength", 0.85))

        def _gauss_kernel_1d(sigma: float) -> torch.Tensor:
            s = max(0.15, float(sigma))
            rad = max(1, int(round(s * 2.5)))
            xs = torch.arange(-rad, rad + 1, dtype=torch.float32, device=device)
            k = torch.exp(-0.5 * (xs / s) ** 2)
            k = k / k.sum()
            return k

        def _sep_blur(x: torch.Tensor, sigma: float, ds: int = 1) -> torch.Tensor:
            _, c, h0, w0 = x.shape
            if ds > 1:
                x_s = F.interpolate(x, size=(max(1, h0 // ds), max(1, w0 // ds)), mode="area")
            else:
                x_s = x
            k = _gauss_kernel_1d(sigma / max(1, ds))
            rad = k.numel() // 2
            kh = k.view(1, 1, 1, -1).repeat(c, 1, 1, 1)
            kv = k.view(1, 1, -1, 1).repeat(c, 1, 1, 1)
            x_s = F.pad(x_s, (rad, rad, 0, 0), mode="reflect")
            x_s = F.conv2d(x_s, kh, groups=c)
            x_s = F.pad(x_s, (0, 0, rad, rad), mode="reflect")
            x_s = F.conv2d(x_s, kv, groups=c)
            if ds > 1:
                return F.interpolate(x_s, size=(h0, w0), mode="bilinear", align_corners=False)
            return x_s

        g_pad = 64
        rng = np.random.default_rng(42)
        grain_plate = torch.from_numpy(
            rng.normal(0.0, 0.013 * grain_strength, size=(1, 1, height + g_pad, width + g_pad)).astype(np.float32)
        ).to(device)
        cool_glow_t = torch.tensor(
            [1.0 - 0.08 * cool_tint, 1.0 - 0.02 * cool_tint, 1.0 + 0.08 * cool_tint],
            dtype=torch.float32,
            device=device,
        ).view(1, 3, 1, 1)
        hal_tint_t = torch.tensor(
            [1.0 + 0.28 * max(0.35, color_shift), 0.72 - 0.38 * color_shift, 0.58 - 0.48 * color_shift],
            dtype=torch.float32,
            device=device,
        ).view(1, 3, 1, 1)

        @torch.no_grad()
        def process_batch(bgr_batch: List[np.ndarray], start_idx: int) -> List[np.ndarray]:
            arr = np.stack(bgr_batch, axis=0)[..., ::-1].copy()
            x = torch.from_numpy(arr).to(device=device, dtype=torch.float32).permute(0, 3, 1, 2) * (1.0 / 255.0)

            if softness > 0.01:
                sf = _sep_blur(x, 0.65 * scale * softness, ds=1)
                sm = _sep_blur(x, 2.4 * scale * softness, ds=2)
                veil = 0.18 * min(1.25, softness)
                img = (1.0 - veil) * sf + veil * sm
            else:
                img = x

            if color_shift > 0.01:
                curved = torch.clamp(
                    img
                    - 0.055 * torch.exp(-((img - 0.16) / 0.16) ** 2)
                    - 0.072 * torch.exp(-((img - 0.74) / 0.14) ** 2)
                    + 0.048 * torch.clamp((img - 0.88) / 0.12, 0.0, 1.0) ** 1.4,
                    0.0,
                    1.0,
                )
                img = img * (1.0 - color_shift) + curved * color_shift

            if cool_tint > 0.01:
                luma = 0.2126 * img[:, 0:1] + 0.7152 * img[:, 1:2] + 0.0722 * img[:, 2:3]
                warm_mask = torch.clamp((img[:, 0:1] - img[:, 2:3]) * 2.5, 0.0, 1.0)
                cool_weight = 1.0 - 0.78 * warm_mask
                shadow_w = (torch.clamp(1.0 - luma * 1.65, 0.0, 1.0) ** 1.3) * cool_tint
                mist_w = torch.exp(-((luma - 0.74) / 0.17) ** 2) * cool_weight * cool_tint
                r = torch.clamp(img[:, 0:1] - 0.028 * shadow_w - 0.028 * mist_w + 0.022 * warm_mask * (1.0 - torch.clamp(shadow_w, max=1.0)), 0.0, 1.0)
                g = torch.clamp(img[:, 1:2] + 0.008 * shadow_w + 0.002 * mist_w, 0.0, 1.0)
                b = torch.clamp(img[:, 2:3] + 0.034 * shadow_w + 0.040 * mist_w, 0.0, 1.0)
                img = torch.cat([r, g, b], dim=1)

            if hal_strength > 0.01:
                lin = torch.clamp(img, 0.0, 1.0) ** 2.2
                lin_luma = 0.2126 * lin[:, 0:1] + 0.7152 * lin[:, 1:2] + 0.0722 * lin[:, 2:3]
                bright_gate = torch.clamp((lin_luma - 0.58) / 0.42, 0.0, 1.0) ** 1.55
                bright_src = lin * bright_gate
                g1 = _sep_blur(bright_src, 4.5 * scale, ds=2)
                g2 = _sep_blur(bright_src, 15.0 * scale, ds=4)
                g3 = _sep_blur(bright_src, 38.0 * scale, ds=8)
                dark_edge = torch.clamp(1.0 - lin_luma * 1.18, 0.06, 1.0) ** 1.15
                deep_glow = (0.48 * g1 + 0.34 * g2 + 0.18 * g3) * cool_glow_t
                edge_hal = (0.72 * g1 + 0.28 * g2) * hal_tint_t
                lin_out = lin + deep_glow * ((0.18 + 0.56 * dark_edge) * hal_strength) + edge_hal * ((0.26 * dark_edge) * hal_strength)
                excess = torch.clamp(lin_out - 0.90, min=0.0)
                lin_out = torch.where(lin_out > 0.90, 0.90 + excess / (1.0 + excess * 1.8), lin_out)
                out = torch.clamp(lin_out, 0.0, 1.0) ** (1.0 / 2.2)
            else:
                out = img

            if color_shift > 0.01:
                lift = 0.010 * color_shift
                out = torch.clamp(out * (1.0 - lift * 1.2) + lift, 0.0, 1.0)

            if grain_strength > 0.01:
                grains = []
                for bi in range(out.shape[0]):
                    fi = start_idx + bi
                    oy = (fi * 17 + 7) % g_pad
                    ox = (fi * 29 + 13) % g_pad
                    grains.append(grain_plate[:, :, oy : oy + height, ox : ox + width])
                g_cat = torch.cat(grains, dim=0)
                out = torch.clamp(out + g_cat * (4.0 * out * (1.0 - out)), 0.0, 1.0)

            out_u8 = (out.permute(0, 2, 3, 1) * 255.0 + 0.5).clamp(0, 255).to(torch.uint8).cpu().numpy()
            return [out_u8[i, ..., ::-1] for i in range(out_u8.shape[0])]

        return process_batch
    except Exception:
        return None


def _probe_exact_video_dims_and_frames(input_mp4: Path, out_fps: int) -> Tuple[int, int, int]:
    info = probe_media_summary(str(input_mp4))
    w = int(info.get("width") or 1080)
    h = int(info.get("height") or 1920)
    dur_sec = float(info.get("durationSec") or 0.0)
    total_frames = int(round(dur_sec * out_fps)) if dur_sec > 0.05 else 0
    if total_frames <= 1:
        cap = cv2.VideoCapture(str(input_mp4))
        try:
            cnt = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
            src_fps = float(cap.get(cv2.CAP_PROP_FPS) or out_fps)
            if cnt > 1:
                total_frames = max(1, int(round(cnt * (out_fps / max(1.0, src_fps)))))
        finally:
            cap.release()
    return w, h, max(1, total_frames)


def apply_optical_finish_to_video(
    input_mp4: Path,
    output_mp4: Path,
    config: Dict[str, Any],
    fps: Optional[int] = None,
    bitrate: str = "14M",
) -> Dict[str, Any]:
    """Stream video through Apple Silicon MPS (or multi-core parallel CPU) optical film pass."""
    params = resolve_optical_params(config)
    if params is None:
        raise ValueError("Optical finish preset is 'off'")

    info = probe_media_summary(str(input_mp4))
    out_fps = int(fps or round(float(info.get("fps") or 30)))
    w, h, total_frames = _probe_exact_video_dims_and_frames(input_mp4, out_fps)

    mps_fn = _try_build_mps_processor(w, h, params)
    backend = "apple_silicon_mps" if mps_fn is not None else "parallel_cpu"
    cpu_proc = None if mps_fn is not None else OpticalFilmProcessor(w, h, params)
    workers = max(2, min(8, (os.cpu_count() or 4)))
    batch_size = 4 if mps_fn is not None else workers * 2

    dec = subprocess.Popen(
        [
            "ffmpeg", "-v", "error", "-i", str(input_mp4),
            "-vf", f"fps={out_fps}",
            "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
        ],
        stdout=subprocess.PIPE,
    )

    enc_cmd = [
        "ffmpeg", "-y", "-v", "error",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-r", str(out_fps), "-i", "-",
        "-c:v", "libx264", "-preset", "veryfast", "-b:v", bitrate,
        "-pix_fmt", "yuv420p",
        "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
        "-movflags", "+faststart",
        str(output_mp4),
    ]
    enc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE)

    frame_bytes = w * h * 3
    frames_done = 0
    assert dec.stdout is not None and enc.stdin is not None

    def _run_cpu_item(item: Tuple[int, np.ndarray]) -> np.ndarray:
        assert cpu_proc is not None
        return cpu_proc.process_frame_bgr(item[1], frame_idx=item[0])

    pool = ThreadPoolExecutor(max_workers=workers) if cpu_proc is not None else None
    try:
        while True:
            batch: List[np.ndarray] = []
            for _ in range(batch_size):
                buf = dec.stdout.read(frame_bytes)
                if len(buf) < frame_bytes:
                    break
                batch.append(np.frombuffer(buf, dtype=np.uint8).reshape((h, w, 3)))
            if not batch:
                break

            if mps_fn is not None:
                out_batch = mps_fn(batch, frames_done)
            else:
                assert pool is not None
                out_batch = list(pool.map(_run_cpu_item, [(frames_done + i, fr) for i, fr in enumerate(batch)]))

            for out_fr in out_batch:
                enc.stdin.write(out_fr.tobytes())
                frames_done += 1
                if frames_done % max(1, out_fps) == 0:
                    emit_progress(
                        min(99, int(100 * frames_done / max(total_frames, frames_done))),
                        f"Optical film finish [{backend}] ({frames_done}/{max(total_frames, frames_done)} frames)",
                    )
    finally:
        if pool is not None:
            pool.shutdown(wait=True)

    enc.stdin.close()
    dec.stdout.close()
    dec.wait()
    enc.wait()
    if enc.returncode != 0:
        raise RuntimeError(f"FFmpeg encode failed during optical film pass (code {enc.returncode})")

    return {
        "outputPath": str(output_mp4),
        "framesProcessed": frames_done,
        "width": w,
        "height": h,
        "fps": out_fps,
        "preset": config.get("preset"),
        "backend": backend,
    }


def main() -> int:
    parser = build_cli_parser(
        "Video Studio Optical Film Finish & Per-Clip Color Grade",
        subcommands=["apply-video", "preview-frame"],
    )
    args = parser.parse_args()
    try:
        jargs = parse_json_args(args.json_args)
        if args.subcommand == "apply-video":
            res = apply_optical_finish_to_video(
                input_mp4=Path(jargs["inputPath"]),
                output_mp4=Path(jargs["outputPath"]),
                config=jargs.get("opticalFinish") or {"preset": "pure_halation"},
                fps=jargs.get("fps"),
                bitrate=str(jargs.get("bitrate") or "14M"),
            )
            emit_result(res)
        elif args.subcommand == "preview-frame":
            res = preview_single_frame(
                input_path=Path(jargs["inputPath"]),
                output_path=Path(jargs["outputPath"]),
                grade=jargs.get("grade"),
                optical_finish=jargs.get("opticalFinish"),
                max_dim=int(jargs.get("maxDim") or 1280),
            )
            emit_result(res)
        return 0
    except Exception as exc:
        emit_error(str(exc))
        return 1


if __name__ == "__main__":
    sys.exit(main())
