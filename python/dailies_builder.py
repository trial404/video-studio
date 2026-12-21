#!/usr/bin/env python3
"""
M1 Local Prep: 0-Token Timecode-Burned Native Video+Audio Dailies Builder (`dailies_builder.py`).

Instead of forcing multimodal models to inspect static 4x4 JPEGs (which destroy motion flow) or
firing 22 separate Stage-B CLI calls per day, this script runs ONCE locally on Apple Silicon
(0 LLM tokens) and produces:
  1. Offline-safe 540px EXIF-oriented local still proxies (`cache/stills/*.jpg`)
  2. Three compact 360x640 timecode-burned native `.mp4` Dailies Reels (with native audio):
       - `cache/dailies/dailies_motion_scenic.mp4`   (trail walks, pans, dips, tripod frames, vistas)
       - `cache/dailies/dailies_human_voice.mp4`     (on-camera reactions, spoken takes, native voice)
       - `cache/dailies/dailies_stills_flipbook.mp4` (all Canon/iPhone stills at 2 stills/sec)
  3. `cache/dailies/dailies_manifest.json` mapping every dailies segment back to exact source paths,
     source timecodes, 60fps slow-mo eligibility, and motion characteristics.

Preserves kinetic camera moves (pans, tilts, dips) rather than discarding them so a multimodal
creative director can spot "intentionally accidental" motion match-cuts directly in native video.
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

from common import (
    build_cli_parser,
    emit_error,
    emit_progress,
    emit_result,
    parse_json_args,
    probe_media_summary,
)

VIDEO_EXTS = {".mp4", ".mov", ".m4v"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".heic"}
from common import ORICO_VIDEOS_DIR
ORICO_VIDEOS_ROOT = ORICO_VIDEOS_DIR

_VT_LOCK = threading.Lock()
_VT_CHECKED = False
_VT_AVAILABLE = False
_SW_FALLBACK_ARGS = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "30"]
_VT_HW_ARGS = ["-c:v", "h264_videotoolbox", "-b:v", "650k", "-allow_sw", "1"]


def _use_videotoolbox() -> bool:
    """Probe once per process whether Apple Silicon h264_videotoolbox succeeds in this session."""
    global _VT_CHECKED, _VT_AVAILABLE
    with _VT_LOCK:
        if _VT_CHECKED:
            return _VT_AVAILABLE
        _VT_CHECKED = True
        if sys.platform != "darwin":
            _VT_AVAILABLE = False
            return False
        try:
            pr = subprocess.run(
                [
                    "ffmpeg", "-hide_banner", "-v", "error",
                    "-f", "lavfi", "-i", "testsrc=duration=0.25:size=288x512:rate=12",
                    *_VT_HW_ARGS, "-pix_fmt", "yuv420p", "-f", "null", "-",
                ],
                capture_output=True,
                timeout=8,
            )
            _VT_AVAILABLE = pr.returncode == 0
        except Exception:
            _VT_AVAILABLE = False
        return _VT_AVAILABLE


def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for fp in (
        "/System/Library/Fonts/Menlo.ttc",
        "/System/Library/Fonts/HelveticaNeue.ttc",
        "/System/Library/Fonts/Supplemental/Arial.ttf",
    ):
        if Path(fp).exists():
            try:
                return ImageFont.truetype(fp, size)
            except Exception:
                pass
    return ImageFont.load_default()


def _make_badge_png(out_png: Path, line1: str, line2: str, w: int = 360, h: int = 640) -> None:
    """Create a tiny crisp corner badge overlay (filename + source timecode + 60fps tag)."""
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(im)
    f1 = _load_font(14)
    f2 = _load_font(12)
    b1 = draw.textbbox((0, 0), line1, font=f1)
    b2 = draw.textbbox((0, 0), line2, font=f2)
    bw = max(b1[2] - b1[0], b2[2] - b2[0]) + 16
    bh = (b1[3] - b1[1]) + (b2[3] - b2[1]) + 14
    draw.rounded_rectangle([8, 8, 8 + bw, 8 + bh], radius=5, fill=(0, 0, 0, 185))
    draw.text((16, 12), line1, font=f1, fill=(255, 224, 110, 250))
    draw.text((16, 14 + (b1[3] - b1[1]) + 3), line2, font=f2, fill=(225, 238, 255, 240))
    im.save(out_png)


def _extract_active_windows(
    video_path: Path,
    duration_sec: float,
    clip_meta: Optional[Dict[str, Any]] = None,
) -> Tuple[List[Tuple[float, float, str]], bool]:
    """
    Pick 1-2 representative moving windows (2.2-4.0s each) from a clip while keeping
    kinetic camera movements (pans, tilts, dips) and skipping only extreme head/tail fumbles.
    Returns (windows, is_likely_human_voice).
    """
    dur = max(0.5, float(duration_sec))
    is_human = False
    if clip_meta:
        conf = str(clip_meta.get("confidenceFlag") or "")
        words = clip_meta.get("transcriptWords") or []
        shots = clip_meta.get("cleanShots") or []
        if (
            conf in ("CONFIRMED_TALKING_CLIP", "AMBIGUOUS_SELFIE_CHECK")
            or len(words) >= 6
            or any(s.get("hasTalkingFace") for s in shots)
        ):
            is_human = True

    # Quick RMS audio speech check if clip_meta has no transcripts yet (e.g. sandboxed scan)
    if not is_human and clip_meta:
        shots = clip_meta.get("cleanShots") or []
        if any(s.get("audioClass") == "clean_speech" for s in shots):
            is_human = True

    # Keep short clips nearly intact (skipping only first 0.25s camera tap if >2.5s)
    if dur <= 4.2:
        s0 = 0.25 if dur > 2.4 else 0.0
        s1 = max(s0 + 0.8, min(dur, s0 + 3.4))
        return [(round(s0, 2), round(s1, 2), "full_short")], is_human

    # If clip_index has cleanShots, sample around the cleanest peak + a late kinetic window if long
    if clip_meta and clip_meta.get("cleanShots"):
        shots = sorted(
            clip_meta["cleanShots"],
            key=lambda s: float(s.get("cleanOutSec") or 0) - float(s.get("cleanInSec") or 0),
            reverse=True,
        )
        windows: List[Tuple[float, float, str]] = []
        primary = shots[0]
        p_in = float(primary.get("cleanInSec") or 0.4)
        p_out = min(dur, float(primary.get("cleanOutSec") or dur))
        p_peak = float(primary.get("visualPeakSec") or (p_in + p_out) * 0.5)
        w_dur = min(3.2, max(1.6, p_out - p_in))
        w0 = max(p_in, min(p_peak - w_dur * 0.45, p_out - w_dur))
        windows.append((round(w0, 2), round(min(dur, w0 + w_dur), 2), str(primary.get("motionClass") or "active")))

        # For long clips (>12s), grab a second distinct late window (often has a reveal, pan, or reaction!)
        if dur >= 12.0:
            late_s = max(w0 + w_dur + 1.5, dur * 0.62)
            if late_s + 1.8 <= dur - 0.3:
                windows.append((round(late_s, 2), round(min(dur - 0.2, late_s + 2.8), 2), "late_window"))
        return windows, is_human

    # Fallback when no clip_index exists yet: sample early-mid + late-mid
    w1_s = min(0.8, dur * 0.15)
    windows = [(round(w1_s, 2), round(min(dur, w1_s + 3.0), 2), "sample_1")]
    if dur >= 12.0:
        w2_s = dur * 0.62
        windows.append((round(w2_s, 2), round(min(dur - 0.2, w2_s + 2.6), 2), "sample_2"))
    return windows, is_human


def _build_local_still_proxies(
    photos_dir: Optional[Path],
    stills_cache_dir: Path,
) -> List[Dict[str, Any]]:
    """Create tiny offline-safe 540px EXIF-transposed JPEG proxies for all Canon/iPhone stills, preserving existing offline cache."""
    stills_cache_dir.mkdir(parents=True, exist_ok=True)
    out: List[Dict[str, Any]] = []
    seen: set[str] = set()
    if photos_dir and photos_dir.exists():
        files = sorted(
            [p for p in photos_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS and not p.name.startswith(".")]
        )
        for p in files:
            aid = p.stem
            seen.add(aid)
            local_jpg = stills_cache_dir / f"{aid}.jpg"
            if not local_jpg.exists() or local_jpg.stat().st_size < 1000:
                try:
                    im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")
                    im.thumbnail((720, 1280), Image.Resampling.LANCZOS)
                    im.save(local_jpg, format="JPEG", quality=86, optimize=True)
                except Exception:
                    continue
            out.append({
                "assetId": aid,
                "filename": p.name,
                "masterPath": str(p),
                "localProxyPath": str(local_jpg),
                "mediaType": "still_photo",
            })

    # Fallback: include already-cached offline stills even when ORICO is unmounted
    for cached in sorted(stills_cache_dir.iterdir()):
        if not cached.is_file() or cached.suffix.lower() not in IMAGE_EXTS or cached.name.startswith("."):
            continue
        aid = cached.stem
        if aid in seen:
            continue
        seen.add(aid)
        out.append({
            "assetId": aid,
            "filename": cached.name,
            "masterPath": str(cached),
            "localProxyPath": str(cached),
            "mediaType": "still_photo",
        })
    return out


def _render_daily_segment(
    idx: int,
    src_path: Path,
    in_sec: float,
    out_sec: float,
    badge1: str,
    badge2: str,
    work: Path,
    w: int = 288,
    h: int = 512,
    fps: int = 12,
    keep_audio: bool = False,
) -> Tuple[int, Optional[Path]]:
    dur = max(0.4, out_sec - in_sec)
    badge_png = work / f"b_{idx:04d}.png"
    out_mp4 = work / f"seg_{idx:04d}.mp4"
    _make_badge_png(badge_png, badge1, badge2, w=w, h=h)

    # Probe audio presence only when keeping audio (voice_bites)
    has_audio = False
    if keep_audio:
        try:
            pr = subprocess.run(
                ["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "csv=p=0", str(src_path)],
                capture_output=True, text=True, check=False,
            )
            has_audio = bool(pr.stdout.strip())
        except Exception:
            has_audio = False

    cmd = [
        "ffmpeg", "-y", "-v", "error",
        "-ss", f"{in_sec:.3f}", "-t", f"{dur:.3f}", "-i", str(src_path),
        "-loop", "1", "-t", f"{dur:.3f}", "-i", str(badge_png),
    ]
    if keep_audio and not has_audio:
        cmd += ["-f", "lavfi", "-t", f"{dur:.3f}", "-i", "anullsrc=channel_layout=mono:sample_rate=24000"]

    vf = (
        f"[0:v]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},setsar=1,fps={fps}[bg];"
        f"[bg][1:v]overlay=0:0:shortest=1,format=yuv420p[v]"
    )
    cmd += ["-filter_complex", vf, "-map", "[v]"]
    if keep_audio:
        if has_audio:
            cmd += ["-map", "0:a", "-af", "aresample=24000,aformat=channel_layouts=mono,afade=t=in:st=0:d=0.05", "-c:a", "aac", "-b:a", "48k"]
        else:
            cmd += ["-map", "2:a", "-c:a", "aac", "-b:a", "48k"]
    else:
        cmd += ["-an"]

    base_tail = [
        "-pix_fmt", "yuv420p", "-shortest",
        str(out_mp4),
    ]
    use_vt = _use_videotoolbox()
    vcodec = _VT_HW_ARGS if use_vt else _SW_FALLBACK_ARGS
    r = subprocess.run([*cmd, "-t", f"{dur:.3f}", *vcodec, *base_tail], capture_output=True, text=True)
    if (r.returncode != 0 or not out_mp4.exists()) and use_vt:
        r = subprocess.run([*cmd, "-t", f"{dur:.3f}", *_SW_FALLBACK_ARGS, *base_tail], capture_output=True, text=True)
    if r.returncode != 0 or not out_mp4.exists():
        return idx, None
    return idx, out_mp4


def _concat_segments(seg_paths: List[Path], out_mp4: Path, work: Path) -> bool:
    if not seg_paths:
        return False
    lst = work / f"{out_mp4.stem}_list.txt"
    lst.write_text("\n".join(f"file '{p}'" for p in seg_paths), encoding="utf-8")
    r = subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "concat", "-safe", "0", "-i", str(lst),
            "-c", "copy", "-movflags", "+faststart", str(out_mp4),
        ],
        capture_output=True, text=True,
    )
    return r.returncode == 0 and out_mp4.exists()


def _build_stills_flipbook(stills: List[Dict[str, Any]], out_mp4: Path, work: Path, sec_per_still: float = 0.55) -> List[Dict[str, Any]]:
    if not stills:
        return []
    w, h, fps = 360, 640, 24
    seg_paths: List[Path] = []
    entries: List[Dict[str, Any]] = []
    cursor = 0.0
    for i, st in enumerate(stills):
        p = Path(st["localProxyPath"])
        if not p.exists():
            continue
        frame_jpg = work / f"st_{i:04d}.jpg"
        try:
            im = Image.open(p).convert("RGB")
            # Fit inside 360x640 preserving full photo (letterboxed on dark gray so orientation & full frame are visible!)
            canvas = Image.new("RGB", (w, h), (16, 18, 22))
            im.thumbnail((w, h), Image.Resampling.LANCZOS)
            canvas.paste(im, ((w - im.width) // 2, (h - im.height) // 2))
            draw = ImageDraw.Draw(canvas)
            f1 = _load_font(14)
            txt = f"{st['assetId']} ({im.width}x{im.height})"
            bb = draw.textbbox((0, 0), txt, font=f1)
            draw.rounded_rectangle([8, 8, 22 + bb[2] - bb[0], 18 + bb[3] - bb[1]], radius=5, fill=(0, 0, 0))
            draw.text((14, 12), txt, font=f1, fill=(255, 224, 110))
            canvas.save(frame_jpg, quality=88)
        except Exception:
            continue

        seg_mp4 = work / f"st_seg_{i:04d}.mp4"
        r = subprocess.run([
            "ffmpeg", "-y", "-v", "error",
            "-loop", "1", "-t", f"{sec_per_still:.3f}", "-i", str(frame_jpg),
            "-f", "lavfi", "-t", f"{sec_per_still:.3f}", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
            "-map", "0:v", "-map", "1:a",
            "-r", str(fps), "-c:v", "libx264", "-preset", "ultrafast", "-crf", "22", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "64k", "-shortest", str(seg_mp4),
        ], capture_output=True, text=True)
        if r.returncode == 0 and seg_mp4.exists():
            seg_paths.append(seg_mp4)
            entries.append({
                "dailiesStartSec": round(cursor, 2),
                "dailiesEndSec": round(cursor + sec_per_still, 2),
                "assetId": st["assetId"],
                "filename": st["filename"],
                "localProxyPath": st["localProxyPath"],
                "masterPath": st["masterPath"],
                "mediaType": "still_photo",
            })
            cursor += sec_per_still

    _concat_segments(seg_paths, out_mp4, work)
    return entries


def build_day_dailies(
    day_folder: Path,
    photos_folder: Optional[Path] = None,
    force: bool = False,
) -> Dict[str, Any]:
    t0 = time.monotonic()
    day_name = day_folder.name
    cache_dir = day_folder / "cache"
    dailies_dir = cache_dir / "dailies"
    stills_cache_dir = cache_dir / "stills"
    dailies_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = dailies_dir / "dailies_manifest.json"

    if manifest_path.exists() and not force:
        existing = json.loads(manifest_path.read_text(encoding="utf-8"))
        if all(Path(p).exists() for p in (existing.get("reels") or {}).values() if p):
            return existing

    # Auto-detect ORICO photos folder if not provided
    if photos_folder is None:
        cand_local = day_folder / "photos"
        cand_orico = ORICO_VIDEOS_ROOT / day_name / "photos"
        if cand_local.is_dir():
            photos_folder = cand_local
        elif cand_orico.is_dir():
            photos_folder = cand_orico

    # Load existing clip_index.json if present for transcripts/cleanShots/fps
    clip_index: Dict[str, Any] = {}
    idx_path = cache_dir / "clip_index.json"
    if idx_path.exists():
        try:
            clip_index = json.loads(idx_path.read_text(encoding="utf-8")).get("assets") or {}
        except Exception:
            clip_index = {}

    emit_progress(10, f"Caching offline 540px still proxies ({day_name})")
    stills = _build_local_still_proxies(photos_folder, stills_cache_dir)

    video_files = sorted(
        [p for p in day_folder.iterdir() if p.is_file() and p.suffix.lower() in VIDEO_EXTS and not p.name.startswith(".")]
    )

    locked_jobs: List[Dict[str, Any]] = []
    motion_jobs: List[Dict[str, Any]] = []
    silent_human_jobs: List[Dict[str, Any]] = []
    voice_jobs: List[Dict[str, Any]] = []

    has_non_filler_shots = any(
        sh.get("visualTier") != "SKIP_FILLER"
        for asset_meta in clip_index.values()
        for sh in (asset_meta.get("cleanShots") or [])
    )

    def _window_around_peak(s_in: float, s_out: float, peak: float, max_dur: float) -> Tuple[float, float]:
        span = max(0.5, s_out - s_in)
        if span <= max_dur:
            return round(s_in, 2), round(s_out, 2)
        w0 = max(s_in, min(peak - max_dur * 0.45, s_out - max_dur))
        return round(w0, 2), round(min(s_out, w0 + max_dur), 2)

    for vf in video_files:
        aid = vf.stem
        meta = clip_index.get(aid) or {}
        dur = float(meta.get("durationSec") or 0.0)
        src_fps = float(meta.get("sourceFps") or 0.0)
        if dur <= 0.1 or src_fps <= 0.1:
            info = probe_media_summary(vf)
            dur = float(info.get("durationSec") or 1.0)
            src_fps = float(info.get("fps") or 30.0)

        orico_master = ORICO_VIDEOS_ROOT / day_name / f"{aid}.MOV"
        if not orico_master.exists():
            orico_master = ORICO_VIDEOS_ROOT / day_name / vf.name
        master_path = str(orico_master) if orico_master.exists() else str(vf)
        slow_mo_eligible = src_fps >= 50.0 or orico_master.suffix.upper() == ".MOV"
        fps_tag = "60fps" if slow_mo_eligible else f"{int(round(src_fps))}fps"

        shots = meta.get("cleanShots") or []
        if shots:
            # Collect per-clip candidates per bucket, then sample evenly across the clip's timeline
            # (prevents taking 3 empty opening slices while dropping late walk-in/sit moments at t=30s+
            # and prevents 1 long clip from dumping 9 slices into motion_flow).
            clip_buckets: Dict[str, List[Dict[str, Any]]] = {
                "locked": [],
                "motion": [],
                "silent_human": [],
                "voice": [],
            }
            for sh in shots:
                if has_non_filler_shots and sh.get("visualTier") == "SKIP_FILLER":
                    continue
                s_in = float(sh.get("cleanInSec") or 0.0)
                s_out = min(dur, float(sh.get("cleanOutSec") or dur))
                if s_out - s_in < 0.55:
                    continue
                peak = float(sh.get("visualPeakSec") or (s_in + s_out) * 0.5)
                motion_cls = str(sh.get("motionClass") or "static_subject")
                atom_role = str(sh.get("atomRole") or "")
                pan_dir = str(sh.get("panDirection") or "none")
                max_hold = float(sh.get("maxHoldSec") or 2.0)
                kf_path = sh.get("keyframePath")
                sid = str(sh.get("selectId") or f"{aid}_s01")
                is_talk = bool(sh.get("hasTalkingFace"))

                if atom_role == "selfie_speech_bite" or is_talk:
                    w_in, w_out = _window_around_peak(s_in, s_out, peak, 3.2)
                    bucket_name = "voice"
                    b_tag = f"VOICE · {fps_tag}"
                elif atom_role == "silent_human_reaction":
                    w_in, w_out = _window_around_peak(s_in, s_out, peak, 1.8)
                    bucket_name = "silent_human"
                    b_tag = f"SILENT HUMAN · max {max_hold:.1f}s"
                elif (
                    atom_role in ("locked_living", "walk_through_static")
                    and motion_cls not in ("pan_left", "pan_right", "tilt_up_reveal", "forward_walk")
                ) or (
                    not atom_role and motion_cls in ("locked_living_texture", "walk_through_static", "static_subject")
                ):
                    w_in, w_out = _window_around_peak(s_in, s_out, peak, 1.8)
                    bucket_name = "locked"
                    lbl = "WALK-THRU" if (atom_role == "walk_through_static" or motion_cls == "walk_through_static") else "LOCKED"
                    b_tag = f"{lbl} · max {max_hold:.1f}s"
                else:
                    w_in, w_out = _window_around_peak(s_in, s_out, peak, 1.8)
                    bucket_name = "motion"
                    if motion_cls == "pan_right" or pan_dir == "right":
                        dir_lbl = "PAN ->"
                    elif motion_cls == "pan_left" or pan_dir == "left":
                        dir_lbl = "PAN <-"
                    elif motion_cls == "tilt_up_reveal" or pan_dir == "up":
                        dir_lbl = "TILT ^"
                    else:
                        dir_lbl = "WALK"
                    b_tag = f"{dir_lbl} · max {max_hold:.1f}s"

                clip_buckets[bucket_name].append({
                    "selectId": sid,
                    "assetId": aid,
                    "filename": vf.name,
                    "proxyPath": str(vf),
                    "masterPath": master_path,
                    "sourceInSec": w_in,
                    "sourceOutSec": w_out,
                    "sourceFps": 60 if slow_mo_eligible else int(round(src_fps)),
                    "slowMoEligible": slow_mo_eligible,
                    "atomRole": atom_role or motion_cls,
                    "motionClass": motion_cls,
                    "panDirection": pan_dir,
                    "maxHoldSec": max_hold,
                    "keyframePath": kf_path,
                    "tag": b_tag,
                    "badge1": f"{aid}  {w_in:04.1f}-{w_out:04.1f}s",
                    "badge2": b_tag,
                })

            def _pick_evenly(items: List[Dict[str, Any]], cap: int) -> List[Dict[str, Any]]:
                if len(items) <= cap:
                    return items
                # Always preserve walk_through_static first, then evenly space across the full clip timeline
                walk_thrus = [it for it in items if it.get("atomRole") == "walk_through_static" or it.get("motionClass") == "walk_through_static"]
                if walk_thrus and cap >= 2:
                    rest = [it for it in items if it not in walk_thrus]
                    chosen = list(walk_thrus[:1])
                    need = cap - len(chosen)
                    if need > 0 and rest:
                        idxs = sorted({int(round(k * (len(rest) - 1) / max(1, need - 1))) for k in range(need)})
                        chosen.extend(rest[i] for i in idxs[:need])
                    return sorted(chosen, key=lambda x: x["sourceInSec"])
                idxs = sorted({int(round(k * (len(items) - 1) / max(1, cap - 1))) for k in range(cap)})
                return [items[i] for i in idxs[:cap]]

            locked_jobs.extend(_pick_evenly(clip_buckets["locked"], 2))
            motion_jobs.extend(_pick_evenly(clip_buckets["motion"], 1))
            silent_human_jobs.extend(_pick_evenly(clip_buckets["silent_human"], 1))
            voice_jobs.extend(_pick_evenly(clip_buckets["voice"], 1))
        else:
            windows, is_human = _extract_active_windows(vf, dur, meta)
            target_list = voice_jobs if is_human else motion_jobs
            for w_in, w_out, tag in windows:
                target_list.append({
                    "selectId": f"{aid}_raw",
                    "assetId": aid,
                    "filename": vf.name,
                    "proxyPath": str(vf),
                    "masterPath": master_path,
                    "sourceInSec": w_in,
                    "sourceOutSec": w_out,
                    "sourceFps": 60 if slow_mo_eligible else int(round(src_fps)),
                    "slowMoEligible": slow_mo_eligible,
                    "atomRole": "selfie_speech_bite" if is_human else "forward_walk_glide",
                    "motionClass": "forward_walk",
                    "panDirection": "forward",
                    "maxHoldSec": 2.0,
                    "keyframePath": None,
                    "tag": tag,
                    "badge1": f"{aid}  {w_in:04.1f}-{w_out:04.1f}s",
                    "badge2": f"{tag} · {fps_tag}",
                })

    # Hard verification: zero pans may leak into locked_jobs
    locked_pan_leaks = sum(
        1 for j in locked_jobs if j.get("motionClass") in ("pan_left", "pan_right", "tilt_up_reveal")
    )

    emit_progress(
        25,
        f"Encoding 5 Dailies: {len(locked_jobs)} locked, {len(motion_jobs)} flow, {len(silent_human_jobs)} silent-human, {len(voice_jobs)} voice (0 tokens)",
    )

    locked_mp4 = dailies_dir / "dailies_locked_living.mp4"
    motion_mp4 = dailies_dir / "dailies_motion_flow.mp4"
    silent_human_mp4 = dailies_dir / "dailies_silent_human.mp4"
    voice_mp4 = dailies_dir / "dailies_voice_bites.mp4"
    stills_mp4 = dailies_dir / "dailies_stills_flipbook.mp4"

    with tempfile.TemporaryDirectory(prefix="vs_dailies_") as td:
        work = Path(td)

        def build_reel(jobs: List[Dict[str, Any]], out_mp4: Path, prefix: str, keep_audio: bool = False) -> List[Dict[str, Any]]:
            if not jobs:
                return []
            seg_dir = work / prefix
            seg_dir.mkdir(parents=True, exist_ok=True)
            seg_map: Dict[int, Path] = {}
            with ThreadPoolExecutor(max_workers=4) as pool:
                futs = [
                    pool.submit(
                        _render_daily_segment,
                        i,
                        Path(j["proxyPath"]),
                        j["sourceInSec"],
                        j["sourceOutSec"],
                        j["badge1"],
                        j["badge2"],
                        seg_dir,
                        288,
                        512,
                        12,
                        keep_audio,
                    )
                    for i, j in enumerate(jobs)
                ]
                for fut in as_completed(futs):
                    i, p = fut.result()
                    if p is not None:
                        seg_map[i] = p

            ordered_paths: List[Path] = []
            entries: List[Dict[str, Any]] = []
            cursor = 0.0
            for i, j in enumerate(jobs):
                p = seg_map.get(i)
                if not p:
                    continue
                dur_seg = max(0.4, j["sourceOutSec"] - j["sourceInSec"])
                ordered_paths.append(p)
                entries.append({
                    "dailiesStartSec": round(cursor, 2),
                    "dailiesEndSec": round(cursor + dur_seg, 2),
                    "selectId": j.get("selectId"),
                    "assetId": j["assetId"],
                    "filename": j["filename"],
                    "proxyPath": j["proxyPath"],
                    "masterPath": j["masterPath"],
                    "sourceInSec": j["sourceInSec"],
                    "sourceOutSec": j["sourceOutSec"],
                    "slowMoEligible": j["slowMoEligible"],
                    "atomRole": j.get("atomRole"),
                    "motionClass": j.get("motionClass"),
                    "panDirection": j.get("panDirection"),
                    "maxHoldSec": j.get("maxHoldSec"),
                    "keyframePath": j.get("keyframePath"),
                    "tag": j["tag"],
                    "mediaType": "video_clip",
                })
                cursor += dur_seg

            _concat_segments(ordered_paths, out_mp4, work)
            return entries

        locked_entries = build_reel(locked_jobs, locked_mp4, "locked", keep_audio=False)
        emit_progress(45, f"Locked/walk-thru dailies built ({len(locked_entries)} segments)")

        motion_entries = build_reel(motion_jobs, motion_mp4, "motion", keep_audio=False)
        emit_progress(65, f"Motion-flow dailies built ({len(motion_entries)} segments)")

        silent_human_entries = build_reel(silent_human_jobs, silent_human_mp4, "silent_human", keep_audio=False)
        emit_progress(75, f"Silent-human dailies built ({len(silent_human_entries)} segments)")

        voice_entries = build_reel(voice_jobs, voice_mp4, "voice", keep_audio=True)
        emit_progress(88, f"Voice-bites dailies built ({len(voice_entries)} segments)")

        stills_entries = _build_stills_flipbook(stills, stills_mp4, work, sec_per_still=0.55)
        emit_progress(96, f"Stills flipbook built ({len(stills_entries)} photos)")

    build_sec = round(time.monotonic() - t0, 1)
    manifest = {
        "schemaVersion": 2,
        "dayName": day_name,
        "dayFolder": str(day_folder),
        "builtAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "buildSec": build_sec,
        "llmTokensUsed": 0,
        "lockedPanLeakCount": locked_pan_leaks,
        "counts": {
            "videos": len(video_files),
            "stills": len(stills),
            "lockedLivingSegments": len(locked_entries),
            "motionFlowSegments": len(motion_entries),
            "silentHumanSegments": len(silent_human_entries),
            "voiceBitesSegments": len(voice_entries),
            "scenicSegments": len(locked_entries) + len(motion_entries),
            "humanSegments": len(voice_entries) + len(silent_human_entries),
            "lockedDurationSec": round(locked_entries[-1]["dailiesEndSec"], 1) if locked_entries else 0.0,
            "motionFlowDurationSec": round(motion_entries[-1]["dailiesEndSec"], 1) if motion_entries else 0.0,
            "silentHumanDurationSec": round(silent_human_entries[-1]["dailiesEndSec"], 1) if silent_human_entries else 0.0,
            "voiceBitesDurationSec": round(voice_entries[-1]["dailiesEndSec"], 1) if voice_entries else 0.0,
            "stillsDurationSec": round(stills_entries[-1]["dailiesEndSec"], 1) if stills_entries else 0.0,
        },
        "reels": {
            "lockedLivingMp4": str(locked_mp4) if locked_mp4.exists() else None,
            "motionFlowMp4": str(motion_mp4) if motion_mp4.exists() else None,
            "silentHumanMp4": str(silent_human_mp4) if silent_human_mp4.exists() else None,
            "voiceBitesMp4": str(voice_mp4) if voice_mp4.exists() else None,
            "stillsFlipbookMp4": str(stills_mp4) if stills_mp4.exists() else None,
            # Backwards-compatible aliases
            "motionScenicMp4": str(motion_mp4) if motion_mp4.exists() else (str(locked_mp4) if locked_mp4.exists() else None),
            "humanVoiceMp4": str(voice_mp4) if voice_mp4.exists() else None,
        },
        "stillsLocalProxies": stills,
        "segments": {
            "lockedLiving": locked_entries,
            "motionFlow": motion_entries,
            "silentHuman": silent_human_entries,
            "voiceBites": voice_entries,
            "stills": stills_entries,
        },
    }
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    # Update cache/handoff_report.json with dailies verification
    handoff_path = cache_dir / "handoff_report.json"
    if handoff_path.exists():
        try:
            hr = json.loads(handoff_path.read_text(encoding="utf-8"))
            hr["dailiesBuilt"] = True
            hr["dailiesBuildSec"] = build_sec
            hr["lockedPanLeakCount"] = locked_pan_leaks
            hr["reels"] = manifest["reels"]
            checks = dict(hr.get("checks") or {})
            checks["zeroPanLeakInLocked"] = checks.get("zeroPanLeakInLocked", True) and (locked_pan_leaks == 0)
            hr["checks"] = checks
            handoff_path.write_text(json.dumps(hr, indent=2), encoding="utf-8")
        except Exception:
            pass

    emit_progress(100, f"5 motion-grouped 0-token Dailies built in {build_sec}s")
    return manifest


def main() -> int:
    parser = build_cli_parser("Video Studio 0-Token Native Dailies Builder", subcommands=["build-dailies"])
    args = parser.parse_args()
    try:
        jargs = parse_json_args(args.json_args)
        day_folder = Path(str(jargs["dayFolder"]))
        photos = Path(str(jargs["photosFolder"])) if jargs.get("photosFolder") else None
        force = bool(jargs.get("force", False))
        res = build_day_dailies(day_folder, photos_folder=photos, force=force)
        emit_result(res)
        return 0
    except Exception as exc:
        emit_error(str(exc))
        return 1


if __name__ == "__main__":
    sys.exit(main())
