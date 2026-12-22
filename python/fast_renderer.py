#!/usr/bin/env python3
"""
Native FFmpeg + Apple Silicon VideoToolbox (`h264_videotoolbox`) Fast-Path Renderer.

Used automatically for straight-cut timelines (no WebGL transitions, DepthTitle, or React GraphicClipItem
overlays) — renders a 90s 1080x1920 master in ~15-30s on Apple Silicon instead of 10-15 min in headless Chrome.
Supports:
  - V1_MAIN video & photo clips with exact frame trims, playbackRate, static transform, kenBurns zoom/pan,
    stabilizedPath, bakedRampPath, and pre-conformed SSD segments (conformedByClipId)
  - S1_SUBS word-highlighted subtitles (Pillow crisp RGBA strips matching project.subtitleStyle)
  - Pre-mixed 48kHz master audio WAV muxing
  - Preview slice range (startFrame..endFrame)
  - Live JSON progress events with real-time fps and etaSec parsed from FFmpeg `-progress pipe:1`
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFont, ImageOps

from common import (
    build_cli_parser,
    emit_error,
    emit_result,
    parse_json_args,
    probe_media_summary,
    resolve_raw_media,
)

HDR_TRANSFERS = {"arib-std-b67", "smpte2084"}


def emit_rich_progress(
    pct: float,
    stage: str,
    fps: Optional[float] = None,
    eta_sec: Optional[float] = None,
) -> None:
    payload: Dict[str, Any] = {
        "event": "progress",
        "pct": max(0, min(100, int(round(pct)))),
        "stage": stage,
    }
    if fps is not None:
        payload["fps"] = round(float(fps), 1)
    if eta_sec is not None:
        payload["etaSec"] = max(0, int(round(eta_sec)))
    print(json.dumps(payload), flush=True)


def hex_to_rgba(hex_str: str, alpha: int = 255) -> Tuple[int, int, int, int]:
    h = (hex_str or "#FFA526").strip().lstrip("#")
    if len(h) == 6:
        return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), alpha)
    return (255, 165, 38, alpha)


def parse_rgba_str(val: str, fallback: Tuple[int, int, int, int]) -> Tuple[int, int, int, int]:
    if not val:
        return fallback
    v = val.strip()
    if v.startswith("#"):
        return hex_to_rgba(v)
    if v.lower().startswith("rgba(") and v.endswith(")"):
        parts = [p.strip() for p in v[5:-1].split(",")]
        if len(parts) == 4:
            try:
                return (
                    int(float(parts[0])),
                    int(float(parts[1])),
                    int(float(parts[2])),
                    int(max(0.0, min(1.0, float(parts[3]))) * 255),
                )
            except ValueError:
                pass
    return fallback


def load_font(font_family: str, size_px: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates: List[Tuple[str, int]] = []
    fam = (font_family or "").lower()
    if "avenir" in fam:
        candidates.append(("/System/Library/Fonts/Avenir Next.ttc", 0))
        candidates.append(("/System/Library/Fonts/Avenir Next.ttc", 2))
    if "sf" in fam:
        candidates.append(("/System/Library/Fonts/SFNS.ttf", 0))
    candidates.extend([
        ("/System/Library/Fonts/HelveticaNeue.ttc", 1),
        ("/System/Library/Fonts/HelveticaNeue.ttc", 0),
        ("/System/Library/Fonts/SFNS.ttf", 0),
        ("/Library/Fonts/Arial Bold.ttf", 0),
    ])
    for fp, idx in candidates:
        if os.path.exists(fp):
            try:
                return ImageFont.truetype(fp, size_px, index=idx)
            except Exception:
                try:
                    return ImageFont.truetype(fp, size_px)
                except Exception:
                    pass
    return ImageFont.load_default()


def encode_h264_fast(
    cmd_prefix: List[str],
    out_path: Path,
    bitrate: str,
    fps: int,
    total_frames: Optional[int] = None,
    stage_label: Optional[str] = None,
    pct_start: float = 40.0,
    pct_span: float = 50.0,
) -> str:
    """
    Encode H.264 with Apple Silicon VideoToolbox hardware acceleration (`h264_videotoolbox`),
    falling back automatically to libx264 if VideoToolbox Mach port is unavailable (e.g. sandbox).
    Returns the encoder name actually used.
    """
    vt_args = [
        "-c:v", "h264_videotoolbox",
        "-b:v", bitrate,
        "-allow_sw", "1",
        "-pix_fmt", "yuv420p",
        "-color_primaries", "bt709",
        "-color_trc", "bt709",
        "-colorspace", "bt709",
        "-movflags", "+faststart",
    ]
    sw_args = [
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-b:v", bitrate,
        "-pix_fmt", "yuv420p",
        "-color_primaries", "bt709",
        "-color_trc", "bt709",
        "-colorspace", "bt709",
        "-movflags", "+faststart",
    ]

    for enc_name, enc_args in [("h264_videotoolbox", vt_args), ("libx264", sw_args)]:
        cmd = cmd_prefix + enc_args + ["-progress", "pipe:1", "-nostats", str(out_path)]
        t0 = time.monotonic()
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        cur_frame = 0
        cur_fps = 0.0
        last_emit = 0.0
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.strip()
            if line.startswith("frame="):
                try:
                    cur_frame = int(line.split("=", 1)[1].strip())
                except ValueError:
                    pass
            elif line.startswith("fps="):
                try:
                    cur_fps = float(line.split("=", 1)[1].strip())
                except ValueError:
                    pass
            elif line.startswith("progress=") and total_frames and stage_label:
                now = time.monotonic()
                if now - last_emit >= 0.35 or line.endswith("end"):
                    last_emit = now
                    frac = max(0.0, min(1.0, cur_frame / max(1, total_frames)))
                    elapsed = max(0.1, now - t0)
                    eff_fps = cur_fps if cur_fps > 0.5 else (cur_frame / elapsed)
                    rem_frames = max(0, total_frames - cur_frame)
                    eta = (rem_frames / eff_fps) if eff_fps > 0.5 else None
                    pct = pct_start + frac * pct_span
                    emit_rich_progress(
                        pct,
                        f"{stage_label} ({int(frac * 100)}%)",
                        fps=eff_fps if eff_fps > 0.1 else None,
                        eta_sec=eta,
                    )
        stderr = proc.stderr.read() if proc.stderr else ""
        ret = proc.wait()
        if ret == 0 and out_path.exists() and out_path.stat().st_size > 0:
            return enc_name
        if enc_name == "libx264":
            raise RuntimeError(f"FFmpeg encode failed ({enc_name}): {stderr[-1500:]}")
    return "libx264"


def build_subtitle_concat(
    project: Dict[str, Any],
    work_dir: Path,
    width: int,
    height: int,
    fps: int,
    start_frame: int,
    end_frame: int,
) -> Optional[Path]:
    """Build Pillow RGBA subtitle strip concat file for S1_SUBS (returns None if no subtitles)."""
    tracks = project.get("tracks") or []
    s1 = next((t for t in tracks if t.get("id") == "S1_SUBS"), None)
    if not s1 or s1.get("visible") is False:
        return None
    phrases = [
        it for it in (s1.get("items") or [])
        if it.get("type") == "subtitle_phrase" and not it.get("muted")
    ]
    if not phrases:
        return None

    style = project.get("subtitleStyle") or {}
    scale_ratio = width / 1080.0
    font_size = max(14, int(round(float(style.get("fontSizePx") or 46) * scale_ratio)))
    font = load_font(str(style.get("fontFamily") or "Avenir Next"), font_size)
    active_col = hex_to_rgba(str(style.get("activeColorHex") or "#FFA526"))
    spoken_col = parse_rgba_str(str(style.get("spokenColorRgba") or ""), (245, 242, 235, 255))
    upcoming_col = parse_rgba_str(str(style.get("upcomingColorRgba") or ""), (245, 242, 235, 210))
    y_pct = float(style.get("yPercent") or 68.0)
    max_w = int(width * min(0.94, max(0.5, float(style.get("maxWidthPercent") or 84) / 100.0)))

    # Collect word states clipped to [start_frame, end_frame]
    events: List[Tuple[float, float, List[str], int]] = []
    for ph in phrases:
        bf = int(ph.get("startFrame") or 0)
        words = ph.get("words") or []
        if not words:
            continue
        tokens = [str(w.get("text") or "").strip() for w in words]
        for i, w in enumerate(words):
            f0 = bf + int(w.get("relStartFrame") or 0)
            if i + 1 < len(words):
                f1 = bf + int(words[i + 1].get("relStartFrame") or w.get("relEndFrame") or 0)
            else:
                f1 = bf + int(w.get("relEndFrame") or 0)
            c0 = max(start_frame, f0)
            c1 = min(end_frame, f1)
            if c1 > c0:
                events.append(((c0 - start_frame) / fps, (c1 - start_frame) / fps, tokens, i))

    if not events:
        return None

    events.sort(key=lambda e: e[0])
    sub_dir = work_dir / "subs"
    sub_dir.mkdir(parents=True, exist_ok=True)
    strip_h = int(round(220 * scale_ratio))
    blank = sub_dir / "blank.png"
    Image.new("RGBA", (width, strip_h), (0, 0, 0, 0)).save(blank)

    stroke = max(1, int(round(2 * scale_ratio)))
    total_ev = len(events)
    emit_rich_progress(58, f"Rendering {total_ev} subtitle frames (2x parallel)")

    def render_sub_png(item: Tuple[int, Tuple[float, float, List[str], int]]) -> Tuple[int, Path]:
        idx, (_, _, tokens, active_i) = item
        img = Image.new("RGBA", (width, strip_h), (0, 0, 0, 0))
        draw = ImageDraw.Draw(img)
        space_w = draw.textbbox((0, 0), " ", font=font)[2]

        wrapped: List[List[Tuple[int, str, int]]] = []
        cur_line: List[Tuple[int, str, int]] = []
        cur_w = 0
        for j, tok in enumerate(tokens):
            tw = draw.textbbox((0, 0), tok, font=font)[2]
            add_w = tw + (space_w if cur_line else 0)
            if cur_line and cur_w + add_w > max_w:
                wrapped.append(cur_line)
                cur_line = [(j, tok, tw)]
                cur_w = tw
            else:
                cur_line.append((j, tok, tw))
                cur_w += add_w
        if cur_line:
            wrapped.append(cur_line)

        line_h = int(round(font_size * 1.28))
        total_h = line_h * len(wrapped)
        y = max(4, (strip_h - total_h) // 2)
        for line_items in wrapped:
            lw = sum(tw for _, _, tw in line_items) + space_w * max(0, len(line_items) - 1)
            x = (width - lw) // 2
            for j, tok, tw in line_items:
                col = active_col if j == active_i else (spoken_col if j < active_i else upcoming_col)
                for ox, oy in [(-stroke, 0), (stroke, 0), (0, -stroke), (0, stroke), (0, stroke + 1)]:
                    draw.text((x + ox, y + oy), tok, font=font, fill=(0, 0, 0, 195))
                draw.text((x, y), tok, font=font, fill=col)
                x += tw + space_w
            y += line_h

        png_path = sub_dir / f"sub_{idx:04d}.png"
        img.save(png_path, compress_level=1)
        return idx, png_path

    png_by_idx: Dict[int, Path] = {}
    with ThreadPoolExecutor(max_workers=min(2, max(1, total_ev))) as pool:
        futs = [pool.submit(render_sub_png, pair) for pair in enumerate(events)]
        done_subs = 0
        for fut in as_completed(futs):
            idx, png_path = fut.result()
            png_by_idx[idx] = png_path
            done_subs += 1
            if done_subs == total_ev or done_subs % max(1, total_ev // 5) == 0:
                emit_rich_progress(58 + 4 * (done_subs / max(1, total_ev)), f"Subtitles [{done_subs}/{total_ev}]")

    lines = ["ffconcat version 1.0\n"]
    cur_t = 0.0
    for idx, (t0, t1, _, _) in enumerate(events):
        if t0 > cur_t + 0.005:
            lines.append(f"file '{blank}'\nduration {t0 - cur_t:.5f}\n")
        dur = max(1.0 / fps, t1 - t0)
        lines.append(f"file '{png_by_idx[idx]}'\nduration {dur:.5f}\n")
        cur_t = t0 + dur

    total_dur = (end_frame - start_frame) / fps
    if total_dur > cur_t + 0.01:
        lines.append(f"file '{blank}'\nduration {total_dur - cur_t + 0.5:.5f}\n")
    lines.append(f"file '{blank}'\n")
    concat_path = sub_dir / "subs_concat.txt"
    concat_path.write_text("".join(lines), encoding="utf-8")
    return concat_path


def resolve_true_master_source(
    asset: Dict[str, Any],
    raw_day: str,
    day_folder: str,
    is_photo: bool = False,
) -> Optional[Path]:
    """
    Resolve the native full-resolution raw master file for `mode == "master"`.
    Hard guard: NEVER mistakes a 540p file inside `/hrp-proxies/` for a native master!
    """
    import re

    def _is_proxy_path(p: Path) -> bool:
        return "/hrp-proxies/" in str(p).replace("\\", "/")

    mp = str(asset.get("masterPath") or "")
    if mp and not mp.startswith("/Volumes/ORICO/"):
        p = Path(mp)
        if p.exists() and not _is_proxy_path(p):
            return p

    fname = str(asset.get("filename") or "")
    proxy_p = str(asset.get("proxyPath") or "")
    if not fname and proxy_p:
        fname = Path(proxy_p).name
    if not fname:
        return None

    from common import RAW_VIDEOS_DIR
    raw_videos_root = str(RAW_VIDEOS_DIR)
    candidate_dirs: List[str] = []
    # 1. Cross-day raw master inference straight from asset.proxyPath
    m = re.search(r"/hrp-proxies/([^/]+)/", proxy_p)
    if m:
        candidate_dirs.append(f"{raw_videos_root}/{m.group(1)}")
    # 2. Project rawDayFolder — ONLY if it's NOT pointing at /hrp-proxies/ or legacy /Volumes/ORICO/
    if raw_day and "/hrp-proxies/" not in raw_day and not raw_day.startswith("/Volumes/ORICO/"):
        candidate_dirs.append(raw_day)
    # 3. Infer <VIDEO_STUDIO_RAW_ROOT>/<dayName> from dayFolder or rawDayFolder basename
    for base_dir in (raw_day, day_folder):
        if base_dir:
            bn = Path(base_dir).name
            if bn:
                candidate_dirs.append(f"{raw_videos_root}/{bn}")

    seen: set[str] = set()
    for d in candidate_dirs:
        if not d or d in seen:
            continue
        seen.add(d)
        found = resolve_raw_media(d, fname, is_photo=is_photo)
        if found is not None and found.exists() and not _is_proxy_path(found):
            return found
    return None


def resolve_proxy_safe_finishing(
    mode: str,
    raw_grade_mode: str,
    raw_optical_cfg: Any,
) -> Tuple[str, Optional[Dict[str, Any]]]:
    """
    Hard Invariant #1: Proxies and preview slices are NEVER color-graded or optical-filtered.
    Color grading and optical film finishing apply strictly on finalized `master` exports.
    """
    if mode != "master":
        return "none", None
    grade = str(raw_grade_mode or "none").strip() or "none"
    opt = (
        raw_optical_cfg
        if isinstance(raw_optical_cfg, dict) and str(raw_optical_cfg.get("preset") or "off").lower() != "off"
        else None
    )
    return grade, opt


def resolve_proxy_safe_wgpu_finishing(
    mode: str,
    raw_wgpu_grade: Any,
    raw_wgpu_optical: Any,
) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    """
    Hard Invariant #1 for WebGPU Metal Color & Optical Effects:
    Proxies and preview slices ALWAYS strip both per-clip `wgpuGrade` and global `wgpuOptical`.
    """
    if mode != "master":
        return None, None
    from wgpu_params import is_active_wgpu_optical, is_identity_wgpu_grade

    wgpu_grade = (
        raw_wgpu_grade
        if isinstance(raw_wgpu_grade, dict) and not is_identity_wgpu_grade(raw_wgpu_grade)
        else None
    )
    wgpu_opt = (
        raw_wgpu_optical
        if isinstance(raw_wgpu_optical, dict) and is_active_wgpu_optical(raw_wgpu_optical)
        else None
    )
    return wgpu_grade, wgpu_opt


def build_cached_graphic_png(
    item: Dict[str, Any],
    assets: Dict[str, Any],
    width: int,
    height: int,
    cache_dir: Path,
) -> Path:
    """Render static Day Header / GPX Stats / Photo Card into cached transparent PNG."""
    import hashlib

    cache_dir.mkdir(parents=True, exist_ok=True)
    key_payload = json.dumps({"item": item, "w": width, "h": height}, sort_keys=True)
    digest = hashlib.sha256(key_payload.encode("utf-8")).hexdigest()[:16]
    out_png = cache_dir / f"card_{digest}.png"
    if out_png.exists() and out_png.stat().st_size > 256:
        return out_png

    scale_r = width / 1080.0
    template = str(item.get("template") or "location_banner")
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    if template in ("location_banner", "gpx_stats_card"):
        stats = item.get("statsOverride") or {}
        headline = str(stats.get("headline") or item.get("bannerText") or item.get("label") or "PYRENEES · HRP")
        metrics = str(stats.get("metricsLine") or "")
        loc = str(stats.get("locationLine") or "")
        pad_x = int(round(48 * scale_r))
        box_y = int(round(height * 0.14))
        box_w = width - pad_x * 2
        box_h = int(round((140 if metrics or loc else 92) * scale_r))
        draw.rounded_rectangle(
            [pad_x, box_y, pad_x + box_w, box_y + box_h],
            radius=int(round(18 * scale_r)),
            fill=(13, 14, 17, 205),
            outline=(255, 165, 38, 180),
            width=max(1, int(round(2 * scale_r))),
        )
        f_head = load_font("Avenir Next", max(16, int(round(36 * scale_r))))
        f_sub = load_font("Avenir Next", max(12, int(round(24 * scale_r))))
        draw.text((pad_x + int(24 * scale_r), box_y + int(18 * scale_r)), headline, font=f_head, fill=(252, 251, 248, 255))
        if metrics or loc:
            sub_txt = " · ".join(p for p in [metrics, loc] if p)
            draw.text((pad_x + int(24 * scale_r), box_y + int(72 * scale_r)), sub_txt, font=f_sub, fill=(255, 165, 38, 240))
    else:
        # Photo card / collage fallback on V1_MAIN
        asset_ids = item.get("assetIds") or []
        gutter = int(round(float(item.get("gutterPx") or 12) * scale_r))
        bg = (13, 14, 17, 255)
        draw.rectangle([0, 0, width, height], fill=bg)
        valid_paths: List[Path] = []
        for aid in asset_ids[:3]:
            a = assets.get(aid) or {}
            p = a.get("proxyPath") or a.get("masterPath")
            if p and Path(p).exists():
                valid_paths.append(Path(p))
        if valid_paths:
            n = len(valid_paths)
            cell_h = (height - gutter * (n + 1)) // n
            for idx_p, p in enumerate(valid_paths):
                im = ImageOps.exif_transpose(Image.open(p)).convert("RGBA")
                im = ImageOps.fit(im, (width - gutter * 2, cell_h), method=Image.Resampling.LANCZOS)
                img.paste(im, (gutter, gutter + idx_p * (cell_h + gutter)))

    img.save(out_png, compress_level=1)
    return out_png



def overlay_poetic_hook(
    seg_mp4: Path,
    hook_spec: Dict[str, Any],
    width: int,
    height: int,
    fps: int,
    dur_s: float,
    bitrate: str,
    t_offset_s: float = 0.0,
) -> None:
    """Overlay @nikibsen-style staggered Georgia Serif + Italic waterfall timed across a shot window.

    Uses measured textbbox pixel widths so words never collide, renders bold serif on the opening
    subject (i == 0) and closing anchor (i == len(words) - 1), and keeps crisp post-glow legibility.
    """
    words = [str(w).strip() for w in (hook_spec.get("words") or []) if str(w).strip()]
    if not words or dur_s < 1.2:
        return
    from PIL import Image, ImageDraw, ImageFilter, ImageFont

    serif_bold_ital = "/System/Library/Fonts/Supplemental/Georgia Bold Italic.ttf"
    serif_bold = "/System/Library/Fonts/Supplemental/Georgia Bold.ttf"
    serif_ital = "/System/Library/Fonts/Supplemental/Georgia Italic.ttf"
    serif_reg = "/System/Library/Fonts/Supplemental/Georgia.ttf"

    def _font(path: str, px: int) -> Any:
        for cand in (path, serif_bold, serif_reg):
            if os.path.exists(cand):
                return ImageFont.truetype(cand, max(14, px))
        return ImageFont.load_default()

    scale_r = width / 1080.0
    base_px = max(20, int(round(width * 0.056)))
    word_gap = max(10, int(round(width * 0.024)))
    margin_x = int(round(width * 0.09))
    max_row_w = width - 2 * margin_x

    # Partition tokens into editorial waterfall rows:
    # Row 0: Hero opening subject (Bold Italic, e.g. "The Pyrenees")
    # Row 1: First cascading middle words (Italic, gentle downward step)
    # Row 2: Remaining middle words + Hero closing anchor (Bold, e.g. "dreams")
    n = len(words)
    if n == 1:
        rows_spec = [[(0, words[0], 1.38, serif_bold)]]
    elif n <= 3:
        rows_spec = [
            [(0, words[0], 1.32, serif_bold_ital)],
            [(i, words[i], 0.88 if i < n - 1 else 1.42, serif_ital if i < n - 1 else serif_bold) for i in range(1, n)],
        ]
    else:
        mid_indices = list(range(1, n - 1))
        split = (len(mid_indices) + 1) // 2  # e.g. 5 middle words -> 3 on Row 1, 2 + anchor on Row 2
        row1_idx = mid_indices[:split]
        row2_idx = mid_indices[split:]
        rows_spec = [
            [(0, words[0], 1.32, serif_bold_ital)],
            [(i, words[i], 0.86, serif_ital) for i in row1_idx],
            [(i, words[i], 0.86, serif_ital) for i in row2_idx] + [(n - 1, words[n - 1], 1.44, serif_bold)],
        ]

    # Measure every token & place rows with zero horizontal collision
    probe_im = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    probe_dr = ImageDraw.Draw(probe_im)
    placements: List[Tuple[int, str, Any, int, int]] = []  # (word_idx, text, font, tx, ty)

    row_y_fracs = [0.355, 0.432, 0.512] if len(rows_spec) == 3 else ([0.41, 0.49] if len(rows_spec) == 2 else [0.44])
    row_x_anchors = [0.14, 0.34, 0.22] if len(rows_spec) == 3 else ([0.16, 0.34] if len(rows_spec) == 2 else [0.50])

    for r_idx, row_tokens in enumerate(rows_spec):
        # Load fonts and auto-fit row width if needed
        scale_fit = 1.0
        for _ in range(4):
            measured = []
            for w_idx, text, mult, fpath in row_tokens:
                f = _font(fpath, int(round(base_px * mult * scale_fit)))
                bb = probe_dr.textbbox((0, 0), text, font=f)
                tw, th = bb[2] - bb[0], bb[3] - bb[1]
                measured.append((w_idx, text, f, tw, th, bb[0], bb[1]))
            total_w = sum(m[3] for m in measured) + word_gap * max(0, len(measured) - 1)
            if total_w <= max_row_w or scale_fit <= 0.65:
                break
            scale_fit *= (max_row_w / max(1, total_w)) * 0.96

        # Compute row x start respecting margins (cascading left->right across rows)
        if len(rows_spec) == 1:
            start_x = (width - total_w) // 2
        else:
            desired_x = int(round(width * row_x_anchors[r_idx]))
            # Keep Row 2 gracefully right-leaning so the closing Bold word anchors bottom-right
            if r_idx == len(rows_spec) - 1 and len(rows_spec) >= 2:
                desired_x = max(margin_x, min(width - margin_x - total_w, int(round(width * 0.86 - total_w))))
            start_x = max(margin_x, min(width - margin_x - total_w, desired_x))

        base_y = int(round(height * row_y_fracs[r_idx]))
        cur_x = start_x
        for pos_in_row, (w_idx, text, f, tw, th, bx0, by0) in enumerate(measured):
            # Subtle cascading drop on interior Row 1 words for poetic rhythm
            cascade_dy = int(round(pos_in_row * height * 0.011)) if (r_idx == 1 and len(measured) > 1) else 0
            # Baseline-align shorter italic words with the tall bold closing word on the final row
            tx = cur_x - bx0
            ty = base_y + cascade_dy - th // 2 - by0
            placements.append((w_idx, text, f, tx, ty))
            cur_x += tw + word_gap

    placements.sort(key=lambda p: p[0])

    # Match @nikibsen waterfall cadence: ~0.12s -> ~2.65s build, held cleanly through shot cut (minus 0.5 frame)
    custom_timings = hook_spec.get("timings")
    build_span = min(2.55, max(0.9, dur_s * 0.50))
    step_t = build_span / max(1, n - 1) if n > 1 else 0.0
    t_end = t_offset_s + max(0.5, dur_s - (0.5 / max(1, fps)))
    blur_r = max(1.5, 3.2 * scale_r)
    sh_off = max(1, int(round(2.0 * scale_r)))

    pngs: List[Tuple[Path, float]] = []
    for i, (w_idx, text, font, tx, ty) in enumerate(placements):
        # Soft blurred shadow layer + crisp warm off-white glyph layer
        sh_im = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        sh_dr = ImageDraw.Draw(sh_im)
        sh_dr.text((tx + sh_off, ty + sh_off + 1), text, font=font, fill=(0, 0, 0, 165))
        sh_im = sh_im.filter(ImageFilter.GaussianBlur(radius=blur_r))

        im = sh_im
        dr = ImageDraw.Draw(im)
        dr.text((tx + 1, ty + 1), text, font=font, fill=(0, 0, 0, 110))
        dr.text((tx, ty), text, font=font, fill=(250, 248, 243, 246))

        p_out = seg_mp4.parent / f"{seg_mp4.stem}_hk_{int(t_offset_s * 10)}_{w_idx}.png"
        im.save(p_out, compress_level=1)
        if isinstance(custom_timings, list) and i < len(custom_timings):
            t_on = t_offset_s + float(custom_timings[i])
        else:
            t_on = t_offset_s + 0.12 + i * step_t
        pngs.append((p_out, min(t_on, t_end - 0.15)))

    cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(seg_mp4)]
    for p_out, _ in pngs:
        cmd += ["-i", str(p_out)]
    fc = []
    prev = "0:v"
    for idx_p, (_, t_on) in enumerate(pngs, 1):
        nxt = f"v{idx_p}"
        fc.append(f"[{prev}][{idx_p}:v]overlay=0:0:enable='between(t,{t_on:.3f},{t_end:.3f})'[{nxt}]")
        prev = nxt
    tmp_out = seg_mp4.with_suffix(".hooked.mp4")
    cmd += ["-filter_complex", ";".join(fc), "-map", f"[{prev}]", "-an"]
    encode_h264_fast(cmd, tmp_out, bitrate=bitrate, fps=fps)
    if tmp_out.exists():
        tmp_out.replace(seg_mp4)


def render_static_title_png(item: Dict[str, Any], width: int, height: int, out_png: Path) -> Path:
    """Render a crisp centered static micro-caption (V3_TITLES with maskMode='none') onto transparent RGBA."""
    scale = width / 1080.0
    typo = item.get("typography") or {}
    text = str(item.get("headline") or item.get("text") or "").strip()
    subtitle = str(item.get("subline") or item.get("subtitleText") or "").strip()
    font_family = str(typo.get("fontFamily") or "Avenir Next")
    font_size = max(14, int(round(float(typo.get("headlineSizePx") or item.get("fontSizePx") or 52) * scale)))
    y_pct = float(typo.get("yPercent") if typo.get("yPercent") is not None else item.get("yPercent", 48.0))
    opacity = max(0.0, min(1.0, float(typo.get("opacity") if typo.get("opacity") is not None else 0.96)))
    fill_rgba = hex_to_rgba(str(typo.get("colorHex") or item.get("colorHex") or "#FFFFFF"), int(round(opacity * 255)))
    font = load_font(font_family, font_size)
    sub_font = load_font(font_family, max(12, int(round(font_size * 0.62))))

    im = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(im)
    y_center = int(round((y_pct / 100.0) * height))

    if text:
        bb = draw.textbbox((0, 0), text, font=font)
        tw, th = bb[2] - bb[0], bb[3] - bb[1]
        tx = (width - tw) // 2
        ty = y_center - th // 2
        sh_off = max(1, int(round(2 * scale)))
        draw.text((tx + sh_off, ty + sh_off), text, font=font, fill=(0, 0, 0, 155))
        draw.text((tx, ty), text, font=font, fill=fill_rgba)
        if subtitle:
            sbb = draw.textbbox((0, 0), subtitle, font=sub_font)
            stw = sbb[2] - sbb[0]
            stx = (width - stw) // 2
            sty = ty + th + max(6, int(round(14 * scale)))
            draw.text((stx + sh_off, sty + sh_off), subtitle, font=sub_font, fill=(0, 0, 0, 145))
            draw.text((stx, sty), subtitle, font=sub_font, fill=(245, 245, 245, 230))

    out_png.parent.mkdir(parents=True, exist_ok=True)
    im.save(out_png)
    return out_png


def cmd_render_fast(jargs: Dict[str, Any]) -> Dict[str, Any]:
    project_path = jargs.get("projectPath")
    project = jargs.get("project")
    if project is None:
        if not project_path or not Path(project_path).exists():
            raise FileNotFoundError(f"project.json not found: {project_path}")
        project = json.loads(Path(project_path).read_text(encoding="utf-8"))

    mode = str(jargs.get("mode") or "proxy")
    output_path = Path(str(jargs["outputPath"]))
    output_path.parent.mkdir(parents=True, exist_ok=True)
    master_mix_path = jargs.get("masterMixPath")
    master_mix_start_sec = float(jargs.get("masterMixStartSec") or 0.0)
    meta = project.get("meta") or {}
    # Auto-wire FCP Color Strip graded clips from project.meta.gradedClipsByClipId (explicit arg overrides)
    conformed_by_clip: Dict[str, Dict[str, Any]] = {}
    for cid, entry in (meta.get("gradedClipsByClipId") or {}).items():
        if isinstance(entry, dict) and entry.get("conformedPath") and Path(str(entry["conformedPath"])).exists():
            conformed_by_clip[str(cid)] = entry
    conformed_by_clip.update(jargs.get("conformedByClipId") or {})
    scene_cache_by_id: Dict[str, str] = jargs.get("sceneCacheByItemId") or {}
    allow_proxy_fallback = bool(jargs.get("allowProxyFallback", False))
    cards_cache_dir = Path(__file__).resolve().parent.parent / "data" / "cache" / "cards"

    fps = int(meta.get("fps") or 24)
    raw_day = str(meta.get("rawDayFolder") or "")
    day_folder = str(meta.get("dayFolder") or "")
    full_w = int(meta.get("width") or 1080)
    full_h = int(meta.get("height") or 1920)
    if mode == "master":
        width, height = full_w, full_h
        bitrate = "16M"
    else:
        width, height = (540, 960) if full_h > full_w else (960, 540)
        bitrate = "4M"

    probe_cache: Dict[str, Dict[str, Any]] = {}
    probe_lock = threading.Lock()

    def get_probe(p: Path) -> Dict[str, Any]:
        key = str(p)
        with probe_lock:
            cached = probe_cache.get(key)
        if cached is not None:
            return cached
        info = probe_media_summary(p)
        with probe_lock:
            probe_cache[key] = info
        return info

    tracks = project.get("tracks") or []
    assets = project.get("assets") or {}
    v1 = next((t for t in tracks if t.get("id") == "V1_MAIN"), None)
    v1_items = sorted(
        [it for it in (v1.get("items") or []) if not it.get("muted")] if v1 else [],
        key=lambda x: int(x.get("startFrame") or 0),
    )

    # Determine timeline span
    max_end = 0
    for tr in tracks:
        for it in tr.get("items") or []:
            max_end = max(max_end, int(it.get("startFrame") or 0) + int(it.get("durationInFrames") or 0))
    total_timeline_frames = max(max_end, fps * 2)

    if mode == "preview_slice":
        start_f = max(0, int(round(float(jargs.get("startSec") or 0.0) * fps)))
        end_f = min(total_timeline_frames, max(start_f + 1, int(round(float(jargs.get("endSec") or 12.0) * fps))))
    else:
        start_f = 0
        end_f = total_timeline_frames
    span_frames = max(1, end_f - start_f)

    # Resolve proxy-safe optical finishing up front so we know whether poeticHook titles should defer post-glow
    raw_opt_cfg = jargs.get("opticalFinish") or meta.get("opticalFinish")
    _, opt_cfg = resolve_proxy_safe_finishing(mode, "none", raw_opt_cfg)
    raw_wgpu_opt_cfg = jargs.get("wgpuOptical") or meta.get("wgpuOptical")
    _, wgpu_opt_cfg = resolve_proxy_safe_wgpu_finishing(mode, None, raw_wgpu_opt_cfg)
    wgpu_lock = threading.Lock()
    defer_poetic_hooks = bool(
        (wgpu_opt_cfg is not None and wgpu_opt_cfg.get("keepTitlesCrisp", True))
        or (wgpu_opt_cfg is None and opt_cfg is not None and opt_cfg.get("keepTitlesCrisp", True))
    )
    deferred_hooks: List[Tuple[Dict[str, Any], float, float]] = []
    v3_track_check = next((t for t in tracks if t.get("id") == "V3_TITLES" and not t.get("muted") and t.get("visible") is not False), None)
    has_v3_titles = bool(v3_track_check and any(not it.get("muted") for it in (v3_track_check.get("items") or [])))

    # Build contiguous segment plan (filling any gaps with clean black frames)
    plan: List[Dict[str, Any]] = []
    cursor = start_f
    for item in v1_items:
        s0 = int(item.get("startFrame") or 0)
        s1 = s0 + int(item.get("durationInFrames") or 0)
        c0 = max(start_f, s0)
        c1 = min(end_f, s1)
        if c1 <= c0:
            continue
        if c0 > cursor:
            plan.append({"kind": "gap", "durFrames": c0 - cursor, "relStartFrames": cursor - start_f})
        plan.append({
            "kind": item.get("type"),
            "item": item,
            "offsetIntoClip": c0 - s0,
            "durFrames": c1 - c0,
            "relStartFrames": c0 - start_f,
        })
        if defer_poetic_hooks and item.get("poeticHook") and not has_v3_titles:
            deferred_hooks.append((item["poeticHook"], (c0 - start_f) / float(fps), (c1 - c0) / float(fps)))
        cursor = c1
    if cursor < end_f:
        plan.append({"kind": "gap", "durFrames": end_f - cursor, "relStartFrames": cursor - start_f})

    emit_rich_progress(10, f"Encoding {len(plan)} timeline segments (VideoToolbox parallel)")

    with tempfile.TemporaryDirectory(prefix="vs_fast_") as tmp_str:
        work = Path(tmp_str)
        seg_paths: List[Optional[Path]] = [None] * len(plan)
        done_segs = 0
        t_seg0 = time.monotonic()

        def render_segment(idx: int, spec: Dict[str, Any]) -> Tuple[int, Path]:
            out_seg = work / f"seg_{idx:04d}.mp4"
            dur_f = spec["durFrames"]
            dur_s = dur_f / float(fps)

            if spec["kind"] == "gap":
                cmd = [
                    "ffmpeg", "-y", "-v", "error",
                    "-f", "lavfi", "-i", f"color=c=#0B0C0F:s={width}x{height}:r={fps}:d={dur_s:.5f}",
                    "-an",
                ]
                encode_h264_fast(cmd, out_seg, bitrate=bitrate, fps=fps)
                return idx, out_seg

            item = spec["item"]
            asset = assets.get(item.get("assetId")) or {}
            kb = item.get("kenBurns")
            trf = item.get("transform") or {}
            static_scale = max(1.0, float(trf.get("scale") or 1.0))
            focal_x = min(1.0, max(0.0, float(trf.get("focalX") if trf.get("focalX") is not None else 0.5)))
            focal_y = min(1.0, max(0.0, float(trf.get("focalY") if trf.get("focalY") is not None else 0.45)))
            lb_aspect = float(item.get("letterboxAspect") or meta.get("letterboxAspect") or 0.0)
            raw_grade_mode = str(item.get("gradeMode") or meta.get("gradeMode") or "none")
            grade_mode, _ = resolve_proxy_safe_finishing(mode, raw_grade_mode, None)

            grade_vf = ""
            if grade_mode == "ref_moody":
                grade_vf = (
                    ",curves=m='0/0 0.18/0.09 0.50/0.49 0.85/0.90 1/0.98'"
                    ",colorbalance=rs=-0.04:gs=-0.01:bs=0.05:rm=0.05:gm=0.02:bm=-0.04:rh=0.03:gh=0.01:bh=-0.02"
                    ",eq=saturation=1.18:contrast=1.06,unsharp=3:3:0.45:3:3:0.0"
                )
            elif grade_mode == "alpine_crisp":
                grade_vf = ",curves=m='0/0 0.15/0.11 0.50/0.51 0.88/0.92 1/1',eq=saturation=1.12:contrast=1.04"

            if lb_aspect > 0.70 and height > width:
                win_w = width
                win_h = max(200, min(height - 40, int(round(width / lb_aspect / 2)) * 2))
                eff_scale = max(1.22, static_scale)
                sw = int(round(win_w * eff_scale / 2)) * 2
                pad_y = (height - win_h) // 2
                zoom_vf = (
                    f"scale={sw}:{win_h}:force_original_aspect_ratio=increase:flags=lanczos,"
                    f"crop={win_w}:{win_h}:trunc((iw-{win_w})*{focal_x:.3f}):trunc((ih-{win_h})*{focal_y:.3f})"
                    f"{grade_vf},pad={width}:{height}:0:{pad_y}:color=black"
                )
            elif kb:
                s_start = max(1.0, float(kb.get("startScale") or 1.0))
                s_end = max(1.0, float(kb.get("endScale") or 1.04))
                scale_expr = f"{s_start:.5f}+({s_end - s_start:.5f})*min(t/{max(0.05, dur_s):.5f},1)"
                zoom_vf = (
                    f"scale=w='trunc({width}*({scale_expr})/2)*2':h='trunc({height}*({scale_expr})/2)*2':"
                    f"force_original_aspect_ratio=increase:eval=frame:flags=lanczos,"
                    f"crop={width}:{height}:(iw-{width})/2:(ih-{height})/2{grade_vf}"
                )
            elif static_scale > 1.005:
                sw = int(round(width * static_scale / 2)) * 2
                sh = int(round(height * static_scale / 2)) * 2
                zoom_vf = (
                    f"scale={sw}:{sh}:force_original_aspect_ratio=increase:flags=lanczos,"
                    f"crop={width}:{height}:trunc((iw-{width})*{focal_x:.3f}):trunc((ih-{height})*{focal_y:.3f}){grade_vf}"
                )
            else:
                zoom_vf = (
                    f"scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,"
                    f"crop={width}:{height}:trunc((iw-{width})*{focal_x:.3f}):trunc((ih-{height})*{focal_y:.3f}){grade_vf}"
                )

            if spec["kind"] == "graphic":
                card_png = build_cached_graphic_png(item, assets, width, height, cards_cache_dir)
                vf = f"fps={fps},setsar=1,format=yuv420p"
                cmd = [
                    "ffmpeg", "-y", "-v", "error",
                    "-loop", "1", "-t", f"{dur_s:.5f}", "-i", str(card_png),
                    "-an", "-vf", vf, "-r", str(fps),
                ]
                encode_h264_fast(cmd, out_seg, bitrate=bitrate, fps=fps)
                return idx, out_seg

            if spec["kind"] == "remotion_scene":
                cached_scene = scene_cache_by_id.get(item.get("id") or "")
                if cached_scene and Path(cached_scene).exists():
                    seek_s = int(spec["offsetIntoClip"]) / float(fps)
                    cmd = [
                        "ffmpeg", "-y", "-v", "error",
                        "-ss", f"{seek_s:.5f}", "-t", f"{dur_s:.5f}",
                        "-i", str(cached_scene),
                        "-an", "-vf", f"scale={width}:{height},fps={fps},setsar=1,format=yuv420p", "-r", str(fps),
                    ]
                    encode_h264_fast(cmd, out_seg, bitrate=bitrate, fps=fps)
                    return idx, out_seg
                cmd = [
                    "ffmpeg", "-y", "-v", "error",
                    "-f", "lavfi", "-i", f"color=c=#0D0E11:s={width}x{height}:r={fps}:d={dur_s:.5f}",
                    "-an",
                ]
                encode_h264_fast(cmd, out_seg, bitrate=bitrate, fps=fps)
                return idx, out_seg

            if spec["kind"] == "photo":
                clip_id = item.get("id") or ""
                graded_photo = conformed_by_clip.get(clip_id)
                if mode == "master" and graded_photo and Path(str(graded_photo.get("conformedPath") or "")).exists():
                    raw_path = graded_photo["conformedPath"]
                elif mode == "master":
                    resolved_photo = resolve_true_master_source(asset, raw_day, day_folder, is_photo=True)
                    raw_path = str(resolved_photo) if resolved_photo else asset.get("proxyPath")
                else:
                    raw_path = asset.get("proxyPath")
                if not raw_path or not Path(raw_path).exists():
                    raise FileNotFoundError(f"Photo asset missing: {raw_path}")
                fixed_png = work / f"pho_{idx:04d}.png"
                im = ImageOps.exif_transpose(Image.open(raw_path)).convert("RGB")
                # Hard Invariant #1: per-clip color grade runs ONLY on master exports, never proxies
                wgpu_photo_grade, _ = resolve_proxy_safe_wgpu_finishing(mode, item.get("wgpuGrade"), None)
                if wgpu_photo_grade is not None:
                    from wgpu_renderer import apply_wgpu_grade_to_image
                    with wgpu_lock:
                        im = apply_wgpu_grade_to_image(im, wgpu_photo_grade)
                elif mode == "master" and isinstance(item.get("grade"), dict):
                    from optical_film import apply_clip_grade_bgr, is_identity_grade
                    if not is_identity_grade(item["grade"]):
                        import numpy as _np
                        arr_bgr = _np.asarray(im)[..., ::-1].copy()
                        graded_bgr = apply_clip_grade_bgr(arr_bgr, item["grade"])
                        im = Image.fromarray(graded_bgr[..., ::-1])
                im.save(fixed_png)
                vf = f"fps={fps},{zoom_vf},setsar=1,format=yuv420p"
                cmd = [
                    "ffmpeg", "-y", "-v", "error",
                    "-loop", "1", "-t", f"{dur_s:.5f}", "-i", str(fixed_png),
                    "-an", "-vf", vf, "-r", str(fps),
                ]
                encode_h264_fast(cmd, out_seg, bitrate=bitrate, fps=fps)
                if item.get("poeticHook") and not defer_poetic_hooks and not has_v3_titles:
                    overlay_poetic_hook(out_seg, item["poeticHook"], width, height, fps, dur_s, bitrate)
                return idx, out_seg

            # Video clip: prefer bakedRampPath > stabilizedPath > conformed SSD > direct raw master (1-pass!) > proxy
            clip_id = item["id"]
            conformed = conformed_by_clip.get(clip_id)
            trim_f = int(item.get("trimBeforeFrames") or 0) + int(spec["offsetIntoClip"])
            rate = float(item.get("playbackRate") or 1.0)
            from_conformed = False

            if item.get("bakedRampPath") and Path(item["bakedRampPath"]).exists():
                src_path = Path(item["bakedRampPath"])
                seek_s = spec["offsetIntoClip"] / float(fps)
                rate = 1.0
            elif item.get("stabilizedPath") and Path(item["stabilizedPath"]).exists():
                src_path = Path(item["stabilizedPath"])
                seek_s = spec["offsetIntoClip"] / float(fps)
            elif mode == "master" and conformed and Path(conformed["conformedPath"]).exists():
                src_path = Path(conformed["conformedPath"])
                win_start = int(conformed.get("winStartFrame") or 0)
                seek_s = max(0, trim_f - win_start) / float(fps)
                from_conformed = True
            elif mode == "master":
                resolved_master = resolve_true_master_source(asset, raw_day, day_folder, is_photo=False)
                if resolved_master is not None:
                    src_path = resolved_master
                    seek_s = trim_f / float(fps)
                elif allow_proxy_fallback and asset.get("proxyPath") and Path(asset["proxyPath"]).exists():
                    src_path = Path(str(asset["proxyPath"]))
                    seek_s = trim_f / float(fps)
                else:
                    raise FileNotFoundError(
                        f"Full-resolution master file missing for {asset.get('filename') or clip_id} (mount VIDEO_STUDIO_RAW_ROOT or allow proxy fallback)"
                    )
            else:
                from common import RAW_VOLUME_DIR
                proxy_raw = str(asset.get("proxyPath") or "")
                if not proxy_raw or proxy_raw.startswith(str(RAW_VOLUME_DIR)):
                    raise FileNotFoundError(
                        f"Local proxy missing for {clip_id} (proxy/slice mode never reads external raw drive): {proxy_raw}"
                    )
                src_path = Path(proxy_raw)
                seek_s = trim_f / float(fps)

            if not src_path.exists():
                raise FileNotFoundError(f"Video asset missing for {clip_id}: {src_path}")

            is_hdr = False
            needs_scale = bool(kb or static_scale > 1.005)
            if not from_conformed:
                info = get_probe(src_path)
                transfer = str(info.get("colorTransfer") or "").lower()
                is_hdr = transfer in HDR_TRANSFERS
                if not needs_scale:
                    needs_scale = int(info.get("width") or 0) != width or int(info.get("height") or 0) != height

            vf_parts: List[str] = []
            if abs(rate - 1.0) > 0.005:
                vf_parts.append(f"setpts=PTS/{rate:.5f}")
            vf_parts.append(f"fps={fps}")
            if is_hdr:
                vf_parts.append(
                    "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,"
                    "tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv"
                )
            if needs_scale:
                vf_parts.append(zoom_vf)
            tilt_deg = float(item.get("horizonTiltDeg") or asset.get("horizonTiltDeg") or 0.0)
            if abs(tilt_deg) > 0.25:
                rad = tilt_deg * 3.14159265 / 180.0
                vf_parts.append(f"rotate={rad:.5f}:ow=rotw(iw):oh=roth(ih),scale=iw*1.07:ih*1.07,crop={width}:{height}")
            vf_parts.extend(["setsar=1", "format=yuv420p"])
            vf = ",".join(vf_parts)

            src_read_s = dur_s * max(0.2, rate) + 0.25
            cmd = ["ffmpeg", "-y", "-v", "error"]
            if not is_hdr:
                cmd += ["-hwaccel", "videotoolbox"]
            cmd += [
                "-ss", f"{seek_s:.5f}",
                "-t", f"{src_read_s:.5f}",
                "-i", str(src_path),
                "-t", f"{dur_s:.5f}",
                "-an", "-vf", vf, "-r", str(fps),
            ]
            encode_h264_fast(cmd, out_seg, bitrate=bitrate, fps=fps)
            # Hard Invariant #1: per-clip color grade runs ONLY on master exports, never proxies
            wgpu_clip_grade, _ = resolve_proxy_safe_wgpu_finishing(mode, item.get("wgpuGrade"), None)
            if wgpu_clip_grade is not None:
                from wgpu_renderer import apply_wgpu_clip_grade_to_video
                graded_seg = work / f"seg_{idx:04d}_wgpu_graded.mp4"
                with wgpu_lock:
                    apply_wgpu_clip_grade_to_video(out_seg, graded_seg, wgpu_clip_grade, fps=fps, bitrate=bitrate)
                graded_seg.replace(out_seg)
            elif mode == "master" and isinstance(item.get("grade"), dict):
                from optical_film import apply_clip_grade_to_video, is_identity_grade
                if not is_identity_grade(item["grade"]):
                    graded_seg = work / f"seg_{idx:04d}_graded.mp4"
                    apply_clip_grade_to_video(out_seg, graded_seg, item["grade"], fps=fps, bitrate=bitrate)
                    graded_seg.replace(out_seg)
            if item.get("poeticHook") and not defer_poetic_hooks and not has_v3_titles:
                overlay_poetic_hook(out_seg, item["poeticHook"], width, height, fps, dur_s, bitrate)
            return idx, out_seg

        with ThreadPoolExecutor(max_workers=2) as pool:
            futs = [pool.submit(render_segment, i, sp) for i, sp in enumerate(plan)]
            for fut in as_completed(futs):
                i, p = fut.result()
                seg_paths[i] = p
                done_segs += 1
                elapsed = max(0.1, time.monotonic() - t_seg0)
                est_total = elapsed * len(plan) / max(1, done_segs)
                eta = max(0.0, est_total - elapsed)
                est_fps = (span_frames * (done_segs / len(plan))) / elapsed
                emit_rich_progress(
                    10 + 50 * (done_segs / max(1, len(plan))),
                    f"Video Encode [{done_segs}/{len(plan)} clips]",
                    fps=est_fps,
                    eta_sec=eta,
                )

        concat_txt = work / "concat.txt"
        concat_txt.write_text("".join(f"file '{p}'\n" for p in seg_paths if p is not None), encoding="utf-8")
        video_concat = work / "video_concat.mp4"
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(concat_txt), "-c", "copy", str(video_concat)],
            check=True,
        )

        # Optional global 32-bit linear-light optical film finish pass (runs ONLY on master exports, BEFORE crisp titles/subtitles)
        if wgpu_opt_cfg is not None:
            from wgpu_renderer import apply_wgpu_optical_to_video

            emit_rich_progress(62, "WebGPU Metal optical film finish")
            video_optical = work / "video_wgpu_optical.mp4"
            apply_wgpu_optical_to_video(
                video_concat,
                video_optical,
                wgpu_opt_cfg,
                fps=fps,
                bitrate=bitrate,
                progress_cb=lambda f_done, f_tot: emit_rich_progress(
                    62 + 10 * (f_done / max(1, f_tot)),
                    f"WebGPU Optical Finish ({int(100 * f_done / max(1, f_tot))}%)",
                ),
            )
            video_concat = video_optical
            for hook_spec, h_off_s, h_dur_s in deferred_hooks:
                overlay_poetic_hook(video_concat, hook_spec, width, height, fps, h_dur_s, bitrate, t_offset_s=h_off_s)
        elif opt_cfg is not None:
            from optical_film import apply_optical_finish_to_video

            emit_rich_progress(62, f"Optical film finish ({opt_cfg.get('preset')})")
            video_optical = work / "video_optical.mp4"
            apply_optical_finish_to_video(video_concat, video_optical, opt_cfg, fps=fps, bitrate=bitrate)
            video_concat = video_optical
            for hook_spec, h_off_s, h_dur_s in deferred_hooks:
                overlay_poetic_hook(video_concat, hook_spec, width, height, fps, h_dur_s, bitrate, t_offset_s=h_off_s)

        # Collect V2_OVERLAY static PNG cards AND V3_TITLES static micro-captions (maskMode == 'none')
        v2 = next((t for t in tracks if t.get("id") == "V2_OVERLAY" and not t.get("muted") and t.get("visible") is not False), None)
        v2_cards: List[Tuple[Path, float, float]] = []
        if v2:
            for it in v2.get("items") or []:
                if it.get("muted") or it.get("type") != "graphic":
                    continue
                s0 = int(it.get("startFrame") or 0)
                s1 = s0 + int(it.get("durationInFrames") or 0)
                c0 = max(start_f, s0)
                c1 = min(end_f, s1)
                if c1 > c0:
                    card_png = build_cached_graphic_png(it, assets, width, height, cards_cache_dir)
                    v2_cards.append((card_png, (c0 - start_f) / float(fps), (c1 - start_f) / float(fps)))

        v3 = next((t for t in tracks if t.get("id") == "V3_TITLES" and not t.get("muted") and t.get("visible") is not False), None)
        if v3:
            for t_idx, it in enumerate(v3.get("items") or []):
                if it.get("muted") or it.get("type") != "depth_title" or it.get("maskMode", "none") != "none":
                    continue
                s0 = int(it.get("startFrame") or 0)
                s1 = s0 + int(it.get("durationInFrames") or 0)
                c0 = max(start_f, s0)
                c1 = min(end_f, s1)
                if c1 > c0:
                    title_png = render_static_title_png(it, width, height, work / f"v3_title_{t_idx:03d}.png")
                    v2_cards.append((title_png, (c0 - start_f) / float(fps), (c1 - start_f) / float(fps)))

        # Build subtitle overlay track if S1_SUBS has phrases
        sub_concat = build_subtitle_concat(project, work, width, height, fps, start_f, end_f)
        has_audio = bool(master_mix_path and Path(str(master_mix_path)).exists())

        y_pct = float((project.get("subtitleStyle") or {}).get("yPercent") or 68.0)
        strip_h = int(round(220 * (width / 1080.0)))
        sub_y = max(0, min(height - strip_h, int(round((y_pct / 100.0) * height - strip_h / 2))))

        needs_composite = sub_concat is not None or len(v2_cards) > 0
        final_cmd = ["ffmpeg", "-y", "-v", "error"]
        if needs_composite:
            final_cmd += ["-hwaccel", "videotoolbox"]
        final_cmd += ["-i", str(video_concat)]
        next_in = 1
        sub_in_idx: Optional[int] = None
        if sub_concat is not None:
            final_cmd += ["-f", "concat", "-safe", "0", "-i", str(sub_concat)]
            sub_in_idx = next_in
            next_in += 1
        card_in_specs: List[Tuple[int, float, float]] = []
        for c_path, t0, t1 in v2_cards:
            final_cmd += ["-loop", "1", "-t", f"{span_frames / float(fps):.5f}", "-i", str(c_path)]
            card_in_specs.append((next_in, t0, t1))
            next_in += 1
        audio_in_idx: Optional[int] = None
        if has_audio:
            audio_ss = max(0.0, (start_f / float(fps)) - master_mix_start_sec)
            audio_dur = span_frames / float(fps)
            final_cmd += ["-ss", f"{audio_ss:.5f}", "-t", f"{audio_dur:.5f}", "-i", str(master_mix_path)]
            audio_in_idx = next_in

        if needs_composite:
            fc_parts: List[str] = []
            cur_v = "0:v"
            step_i = 0
            for c_idx, t0, t1 in card_in_specs:
                out_lbl = f"vc{step_i}"
                fc_parts.append(f"[{cur_v}][{c_idx}:v]overlay=0:0:enable='between(t,{t0:.3f},{t1:.3f})'[{out_lbl}]")
                cur_v = out_lbl
                step_i += 1
            if sub_in_idx is not None:
                fc_parts.append(f"[{cur_v}][{sub_in_idx}:v]overlay=0:{sub_y}:shortest=1,format=yuv420p[vout]")
            else:
                fc_parts.append(f"[{cur_v}]format=yuv420p[vout]")
            final_cmd += ["-filter_complex", ";".join(fc_parts), "-map", "[vout]"]
            if audio_in_idx is not None:
                final_cmd += ["-map", f"{audio_in_idx}:a", "-c:a", "aac", "-b:a", "256k", "-ar", "48000"]
            enc_used = encode_h264_fast(
                final_cmd + ["-shortest"],
                output_path,
                bitrate=bitrate,
                fps=fps,
                total_frames=span_frames,
                stage_label="Compositing cards/subtitles & muxing (VideoToolbox)",
                pct_start=62.0,
                pct_span=36.0,
            )
        else:
            # Zero re-encode copy if no overlays or subtitles!
            if audio_in_idx is not None:
                final_cmd += ["-map", "0:v", f"-map", f"{audio_in_idx}:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-movflags", "+faststart", "-shortest", str(output_path)]
            else:
                final_cmd += ["-map", "0:v", "-c:v", "copy", "-movflags", "+faststart", str(output_path)]
            subprocess.run(final_cmd, check=True)
            enc_used = "h264_videotoolbox"

    emit_rich_progress(100, f"Fast render complete ({enc_used})")
    return {
        "outputPath": str(output_path),
        "encoder": enc_used,
        "durationFrames": span_frames,
        "width": width,
        "height": height,
        "fps": fps,
    }


def main() -> None:
    parser = build_cli_parser("Video Studio Native FFmpeg VideoToolbox Fast Renderer", ["render-fast"])
    args = parser.parse_args()
    jargs = parse_json_args(args.json_args)
    try:
        if args.subcommand == "render-fast":
            emit_result(cmd_render_fast(jargs))
    except Exception as exc:
        emit_error(str(exc), {"exception": type(exc).__name__})
        sys.exit(1)


if __name__ == "__main__":
    main()
