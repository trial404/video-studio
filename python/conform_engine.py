#!/usr/bin/env python3
"""Full-res raw drive HDR->Rec.709 master conform, speed-ramp baker, and Rec.709 MP4 finalizer + audit strips."""

from __future__ import annotations

import json
import math
import os
import re
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw

from common import (
    RAW_DRIVE_LABEL,
    RAW_VOLUME_DIR,
    build_cli_parser,
    emit_error,
    emit_progress,
    emit_result,
    ensure_cache_dir,
    file_signature,
    frames_to_sec,
    is_raw_drive_mounted,
    parse_json_args,
    probe_media_summary,
    resolve_raw_media,
    sha256_key,
)

HDR_TRANSFERS = {"arib-std-b67", "smpte2084"}


def _ease_val(u: float, ease: str) -> float:
    u = max(0.0, min(1.0, u))
    if ease == "easeIn":
        return u * u
    if ease == "easeOut":
        return 1.0 - (1.0 - u) * (1.0 - u)
    if ease == "easeInOut":
        return 2 * u * u if u < 0.5 else 1.0 - ((-2 * u + 2) ** 2) / 2.0
    return u


def _speed_at_frame(rel_f: float, ramps: List[Dict[str, Any]]) -> float:
    if not ramps:
        return 1.0
    pts = sorted(ramps, key=lambda r: float(r.get("relFrame", 0)))
    if rel_f <= float(pts[0]["relFrame"]):
        return max(0.1, float(pts[0].get("speed", 1.0)))
    if rel_f >= float(pts[-1]["relFrame"]):
        return max(0.1, float(pts[-1].get("speed", 1.0)))
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        fa, fb = float(a["relFrame"]), float(b["relFrame"])
        if fa <= rel_f <= fb:
            span = max(1e-6, fb - fa)
            u = _ease_val((rel_f - fa) / span, str(b.get("ease") or "easeInOut"))
            sa = max(0.1, float(a.get("speed", 1.0)))
            sb = max(0.1, float(b.get("speed", 1.0)))
            return sa + (sb - sa) * u
    return 1.0


def _encode_h264(
    cmd_prefix: List[str],
    out_path: Path,
    bitrate: str = "28M",
    gop: int = 12,
) -> None:
    """Encode using VideoToolbox hardware encoder, falling back cleanly to libx264 if unavailable."""
    vt_cmd = cmd_prefix + [
        "-c:v", "h264_videotoolbox",
        "-b:v", bitrate,
        "-g", str(gop),
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        str(out_path),
    ]
    res = subprocess.run(vt_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if res.returncode == 0 and out_path.exists() and out_path.stat().st_size > 0:
        return
    # Fallback to software libx264 (e.g., inside restricted sandbox without VideoToolbox Mach port)
    sw_cmd = cmd_prefix + [
        "-c:v", "libx264",
        "-preset", "fast",
        "-crf", "16",
        "-g", str(gop),
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        str(out_path),
    ]
    subprocess.run(sw_cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def cmd_bake_ramp(jargs: Dict[str, Any]) -> Dict[str, Any]:
    source_path = jargs.get("sourcePath") or jargs.get("path")
    if not source_path or not Path(source_path).exists():
        raise FileNotFoundError(f"Source video not found for bake-ramp: {source_path}")

    ramps = jargs.get("speedRamps") or []
    fps = int(jargs.get("fps") or 24)
    trim_before = int(jargs.get("trimBeforeFrames") or 0)
    duration_frames = int(jargs.get("durationInFrames") or (fps * 3))
    out_w = int(jargs.get("width") or 0)
    out_h = int(jargs.get("height") or 0)
    force = bool(jargs.get("force", False))

    ramps_dir = ensure_cache_dir("ramps")
    cache_key = sha256_key("ramp_v1", file_signature(source_path), ramps, fps, trim_before, duration_frames, out_w, out_h)
    out_mp4 = ramps_dir / f"{cache_key}.mp4"

    if out_mp4.exists() and not force:
        emit_progress(100, "Loaded cached baked speed ramp")
        return {"cacheKey": cache_key, "bakedRampPath": str(out_mp4), "durationInFrames": duration_frames, "cached": True}

    import cv2  # type: ignore

    emit_progress(10, "Computing speed-ramp curve")
    info = probe_media_summary(source_path)
    src_fps = info["fps"] or 30.0
    src_w = out_w or info["width"] or 540
    src_h = out_h or info["height"] or 960

    # Integrate speed curve to compute source timestamp for each output frame
    src_times: List[float] = []
    cur_src_s = frames_to_sec(trim_before, fps)
    dt_out = 1.0 / float(fps)
    for f in range(duration_frames):
        src_times.append(cur_src_s)
        spd = _speed_at_frame(float(f), ramps)
        cur_src_s += dt_out * spd

    max_src_s = min(info["duration"] or (cur_src_s + 1.0), cur_src_s + 0.5)
    min_src_s = max(0.0, frames_to_sec(trim_before, fps))

    emit_progress(25, "Reading source frames for smooth frame-blended time-warp")
    cap = cv2.VideoCapture(str(source_path))
    if not cap.isOpened():
        raise RuntimeError(f"Failed to open video: {source_path}")

    # Decode window into memory for fast sub-frame linear blending
    start_idx = max(0, int(math.floor(min_src_s * src_fps)))
    end_idx = int(math.ceil(max_src_s * src_fps)) + 2
    cap.set(cv2.CAP_PROP_POS_FRAMES, start_idx)
    decoded: List[np.ndarray] = []
    for _ in range(max(1, end_idx - start_idx)):
        ok, frame = cap.read()
        if not ok:
            break
        if frame.shape[1] != src_w or frame.shape[0] != src_h:
            frame = cv2.resize(frame, (src_w, src_h), interpolation=cv2.INTER_AREA)
        decoded.append(frame)
    cap.release()

    if not decoded:
        raise RuntimeError(f"No frames decoded from {source_path} at {min_src_s:.2f}s")

    emit_progress(60, f"Baking {duration_frames} speed-ramped frames")
    with tempfile.TemporaryDirectory() as tmp:
        raw_avi = Path(tmp) / "ramp_raw.mp4"
        fourcc = cv2.VideoWriter_fourcc(*"mp4v")
        writer = cv2.VideoWriter(str(raw_avi), fourcc, float(fps), (src_w, src_h))
        n_dec = len(decoded)
        for idx_out, t_s in enumerate(src_times):
            rel_idx = (t_s * src_fps) - start_idx
            lo = int(np.clip(math.floor(rel_idx), 0, n_dec - 1))
            hi = int(np.clip(lo + 1, 0, n_dec - 1))
            alpha = float(np.clip(rel_idx - math.floor(rel_idx), 0.0, 1.0))
            if lo == hi or alpha < 1e-3:
                blended = decoded[lo]
            else:
                blended = cv2.addWeighted(decoded[lo], 1.0 - alpha, decoded[hi], alpha, 0.0)
            writer.write(blended)
            if idx_out % max(1, duration_frames // 5) == 0:
                emit_progress(60 + int(25 * idx_out / max(1, duration_frames)), "Blending ramp frames")
        writer.release()

        emit_progress(88, "Encoding H.264 ramp clip")
        _encode_h264(["ffmpeg", "-y", "-v", "error", "-i", str(raw_avi), "-an"], out_mp4, bitrate="14M", gop=12)

    emit_progress(100, "Speed ramp baked")
    return {
        "cacheKey": cache_key,
        "bakedRampPath": str(out_mp4),
        "durationInFrames": duration_frames,
        "fps": fps,
        "cached": False,
    }


def prune_conform_cache(conform_dir: Path, max_bytes: int = 2 * 1024 * 1024 * 1024) -> Dict[str, Any]:
    """Enforce LRU size cap (default 2 GB) on data/cache/conform/."""
    if not conform_dir.exists():
        return {"deletedCount": 0, "freedBytes": 0, "remainingBytes": 0}
    files: List[Tuple[float, int, Path]] = []
    for p in conform_dir.iterdir():
        if not p.is_file() or p.name.startswith("."):
            continue
        try:
            st = p.stat()
            files.append((st.st_mtime, st.st_size, p))
        except OSError:
            pass
    files.sort(key=lambda x: x[0])  # oldest mtime first
    total = sum(x[1] for x in files)
    freed = 0
    deleted = 0
    for _, sz, p in files:
        if total <= max_bytes:
            break
        try:
            p.unlink()
            total -= sz
            freed += sz
            deleted += 1
        except OSError:
            pass
    return {"deletedCount": deleted, "freedBytes": freed, "remainingBytes": max(0, total)}


def cmd_conform_timeline(jargs: Dict[str, Any]) -> Dict[str, Any]:
    project_path = jargs.get("projectPath")
    project = jargs.get("project")
    if project is None:
        if not project_path or not Path(project_path).exists():
            raise FileNotFoundError(f"project.json not found: {project_path}")
        project = json.loads(Path(project_path).read_text(encoding="utf-8"))

    fps = int((project.get("meta") or {}).get("fps") or 24)
    raw_day = (project.get("meta") or {}).get("rawDayFolder") or ""
    width = int((project.get("meta") or {}).get("width") or 1080)
    height = int((project.get("meta") or {}).get("height") or 1920)
    handle_frames = int(jargs.get("handleFrames") or 16)
    max_workers = max(1, min(2, int(jargs.get("maxWorkers") or 2)))
    max_cache_gb = float(jargs.get("maxCacheGb") or 2.0)
    allow_proxy_fallback = bool(jargs.get("allowProxyFallback", False))
    force = bool(jargs.get("force", False))

    assets = project.get("assets") or {}
    tracks = project.get("tracks") or []

    # Collect video clip windows on V1_MAIN and V2_OVERLAY
    windows: List[Dict[str, Any]] = []
    for tr in tracks:
        if tr.get("id") not in ("V1_MAIN", "V2_OVERLAY"):
            continue
        for item in tr.get("items") or []:
            if item.get("type") != "video" or item.get("muted"):
                continue
            asset = assets.get(item.get("assetId"))
            if not asset or asset.get("kind") != "video":
                continue
            trim_f = int(item.get("trimBeforeFrames") or 0)
            dur_f = int(item.get("durationInFrames") or 1)
            win_start_f = max(0, trim_f - handle_frames)
            win_end_f = trim_f + dur_f + handle_frames
            windows.append({
                "clipId": item["id"],
                "assetId": item["assetId"],
                "asset": asset,
                "trimBeforeFrames": trim_f,
                "winStartFrame": win_start_f,
                "trimOffsetInConformed": trim_f - win_start_f,
                "winDurFrames": max(1, win_end_f - win_start_f),
            })

    if not windows:
        emit_progress(100, "No video clips to conform")
        return {"conformedByClipId": {}, "count": 0}

    conform_dir = ensure_cache_dir("conform")
    total_w = len(windows)

    # Prepare unique work specs by cache key so identical source windows only encode once
    work_by_key: Dict[str, Dict[str, Any]] = {}
    clip_to_key: Dict[str, Tuple[str, Dict[str, Any]]] = {}

    for w in windows:
        asset = w["asset"]
        fname = asset.get("filename") or ""
        src_path: Optional[Path] = None
        if asset.get("masterPath"):
            try:
                p = Path(asset["masterPath"])
                if p.exists() and p.is_file():
                    src_path = p
            except OSError:
                pass
        if src_path is None and raw_day and fname:
            src_path = resolve_raw_media(raw_day, fname, is_photo=False)

        used_master = src_path is not None
        if src_path is None:
            if allow_proxy_fallback and asset.get("proxyPath") and Path(asset["proxyPath"]).exists():
                src_path = Path(asset["proxyPath"])
            else:
                mounted = is_raw_drive_mounted()
                raise RuntimeError(
                    f"{RAW_DRIVE_LABEL} master file unavailable for {fname} (mounted={mounted}). "
                    f"Mount {RAW_VOLUME_DIR} or export in Proxy mode."
                )

        ck = sha256_key("conform_v1", file_signature(src_path), w["winStartFrame"], w["winDurFrames"], fps, width, height)
        clip_to_key[w["clipId"]] = (ck, w)
        if ck not in work_by_key:
            work_by_key[ck] = {
                "ck": ck,
                "src_path": src_path,
                "fname": fname or src_path.name,
                "used_master": used_master,
                "winStartFrame": w["winStartFrame"],
                "winDurFrames": w["winDurFrames"],
                "out_mp4": conform_dir / f"{ck}.mp4",
            }

    lock = threading.Lock()
    done_count = 0
    total_unique = len(work_by_key)
    results_by_key: Dict[str, Dict[str, Any]] = {}

    def conform_one(spec: Dict[str, Any]) -> Tuple[str, Dict[str, Any]]:
        nonlocal done_count
        src_path: Path = spec["src_path"]
        out_mp4: Path = spec["out_mp4"]

        # Check SSD cache hit BEFORE running ffprobe over USB on /Volumes/ORICO!
        if out_mp4.exists() and out_mp4.stat().st_size > 0 and not force:
            try:
                os.utime(out_mp4, None)
            except OSError:
                pass
            is_hdr = False
            transfer = "bt709"
        else:
            info = probe_media_summary(src_path)
            transfer = (info.get("colorTransfer") or "").lower()
            is_hdr = transfer in HDR_TRANSFERS
            start_s = frames_to_sec(spec["winStartFrame"], fps)
            dur_s = frames_to_sec(spec["winDurFrames"], fps)
            if is_hdr:
                vf = (
                    f"fps={fps},"
                    f"zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,"
                    f"tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,"
                    f"scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,"
                    f"crop={width}:{height},setsar=1,format=yuv420p"
                )
            else:
                vf = (
                    f"fps={fps},"
                    f"scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,"
                    f"crop={width}:{height},setsar=1,format=yuv420p"
                )
            tmp_mp4 = conform_dir / f".{spec['ck']}.{threading.get_ident()}.tmp.mp4"
            cmd_prefix = ["ffmpeg", "-y", "-v", "error"]
            if not is_hdr:
                cmd_prefix += ["-hwaccel", "videotoolbox"]
            cmd_prefix += [
                "-ss", f"{start_s:.4f}",
                "-t", f"{dur_s:.4f}",
                "-i", str(src_path),
                "-an",
                "-vf", vf,
            ]
            _encode_h264(cmd_prefix, tmp_mp4, bitrate="28M", gop=12)
            os.replace(tmp_mp4, out_mp4)

        entry = {
            "conformedPath": str(out_mp4),
            "winStartFrame": spec["winStartFrame"],
            "winDurFrames": spec["winDurFrames"],
            "isHdrTonemapped": is_hdr,
            "usedMaster": spec["used_master"],
            "colorTransfer": transfer or "bt709",
        }
        with lock:
            done_count += 1
            pct = 5 + int(90 * done_count / max(1, total_unique))
            emit_progress(pct, f"SSD Conform [{done_count}/{total_unique}] {spec['fname']}")
        return spec["ck"], entry

    emit_progress(5, f"Staging {total_unique} clip windows to SSD ({max_workers}x parallel)")
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futs = [pool.submit(conform_one, sp) for sp in work_by_key.values()]
        for fut in as_completed(futs):
            ck, entry = fut.result()
            results_by_key[ck] = entry

    conformed_by_clip: Dict[str, Dict[str, Any]] = {}
    for clip_id, (ck, w) in clip_to_key.items():
        base_entry = dict(results_by_key[ck])
        base_entry["trimOffsetInConformed"] = w["trimOffsetInConformed"]
        conformed_by_clip[clip_id] = base_entry

    prune_stats = prune_conform_cache(conform_dir, max_bytes=int(max_cache_gb * 1024 * 1024 * 1024))
    emit_progress(100, f"SSD Conform complete ({total_w} clips staged)")
    return {
        "conformedByClipId": conformed_by_clip,
        "count": len(conformed_by_clip),
        "uniqueEncoded": total_unique,
        "pruneStats": prune_stats,
    }


def measure_ebur128(mp4_path: Path) -> Dict[str, Optional[float]]:
    """Measure integrated LUFS and true peak via ffmpeg ebur128 filter."""
    res = subprocess.run(
        ["ffmpeg", "-v", "info", "-i", str(mp4_path), "-af", "ebur128=peak=true", "-f", "null", "-"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    stderr = res.stderr or ""
    integrated = None
    lra = None
    true_peak = None
    m_i = re.findall(r"I:\s*(-?\d+(?:\.\d+)?)\s*LUFS", stderr)
    if m_i:
        integrated = float(m_i[-1])
    m_lra = re.findall(r"LRA:\s*(-?\d+(?:\.\d+)?)\s*LU", stderr)
    if m_lra:
        lra = float(m_lra[-1])
    m_tp = re.findall(r"Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS", stderr)
    if m_tp:
        true_peak = float(m_tp[-1])
    return {"integratedLufs": integrated, "lraLu": lra, "truePeakDbfs": true_peak}


def generate_audit_strips(mp4_path: Path, contact_path: Path, sub_zoom_path: Path, count: int = 12, duration_sec: Optional[float] = None) -> None:
    """Generate a 12-frame contact strip and bottom-28% subtitle zoom strip in parallel."""
    dur = max(0.2, duration_sec if duration_sec else (probe_media_summary(mp4_path)["duration"] or 1.0))
    times = [dur * (i + 0.5) / float(count) for i in range(count)]

    frames_by_idx: Dict[int, Tuple[float, Image.Image]] = {}
    with tempfile.TemporaryDirectory() as tmp:
        def grab_one(pair: Tuple[int, float]) -> Optional[Tuple[int, float, Image.Image]]:
            i, t = pair
            jpg = Path(tmp) / f"f_{i:02d}.jpg"
            subprocess.run(
                [
                    "ffmpeg", "-y", "-v", "error",
                    "-ss", f"{t:.3f}",
                    "-i", str(mp4_path),
                    "-frames:v", "1",
                    "-q:v", "3",
                    str(jpg),
                ],
                check=False,
            )
            if jpg.exists():
                with Image.open(jpg) as im:
                    return i, t, im.convert("RGB")
            return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            for res in pool.map(grab_one, enumerate(times)):
                if res is not None:
                    i, t, img = res
                    frames_by_idx[i] = (t, img)

    frames = [frames_by_idx[i] for i in sorted(frames_by_idx.keys())]
    if not frames:
        return

    # 12-frame contact strip (6x2 grid, 240x426 tiles)
    cols = 6
    rows = int(math.ceil(len(frames) / float(cols)))
    tw, th = 240, 426
    sheet = Image.new("RGB", (cols * tw, rows * th), (11, 12, 15))
    draw = ImageDraw.Draw(sheet)
    for idx, (t, img) in enumerate(frames):
        r, c = divmod(idx, cols)
        tile = img.resize((tw, th), Image.Resampling.LANCZOS)
        sheet.paste(tile, (c * tw, r * th))
        draw.rectangle([c * tw + 6, r * th + 6, c * tw + 74, r * th + 26], fill=(0, 0, 0))
        draw.text((c * tw + 10, r * th + 10), f"{t:05.2f}s", fill=(255, 165, 38))
    contact_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(contact_path, quality=88)

    # Subtitle zoom strip (bottom 28% of 6 evenly spaced frames, 4 cols x 2 rows)
    sub_frames = frames[:8]
    s_cols = 4
    s_rows = int(math.ceil(len(sub_frames) / float(s_cols)))
    sw, sh = 360, 180
    sub_sheet = Image.new("RGB", (s_cols * sw, s_rows * sh), (11, 12, 15))
    s_draw = ImageDraw.Draw(sub_sheet)
    for idx, (t, img) in enumerate(sub_frames):
        w0, h0 = img.size
        crop = img.crop((0, int(h0 * 0.70), w0, h0)).resize((sw, sh), Image.Resampling.LANCZOS)
        r, c = divmod(idx, s_cols)
        sub_sheet.paste(crop, (c * sw, r * sh))
        s_draw.rectangle([c * sw + 6, r * sh + 6, c * sw + 74, r * sh + 26], fill=(0, 0, 0))
        s_draw.text((c * sw + 10, r * sh + 10), f"{t:05.2f}s", fill=(255, 165, 38))
    sub_sheet.save(sub_zoom_path, quality=90)


def cmd_finalize_mp4(jargs: Dict[str, Any]) -> Dict[str, Any]:
    input_path = Path(jargs.get("inputPath") or jargs.get("path") or "")
    if not input_path.exists():
        raise FileNotFoundError(f"Input MP4 not found: {input_path}")

    output_path = Path(jargs.get("outputPath") or str(input_path))
    in_place = output_path.resolve() == input_path.resolve()
    target_path = output_path.with_suffix(".rec709.tmp.mp4") if in_place else output_path
    target_path.parent.mkdir(parents=True, exist_ok=True)

    probe = probe_media_summary(input_path)
    already_bt709 = (
        in_place
        and probe.get("colorPrimaries") == "bt709"
        and probe.get("colorTransfer") == "bt709"
        and probe.get("colorSpace") == "bt709"
    )
    if already_bt709:
        emit_progress(35, "Rec.709 VUI tags already stamped (skipping re-mux)")
    else:
        emit_progress(20, "Stamping Rec.709 VUI tags (1/1/1) + faststart")
        cmd = [
            "ffmpeg", "-y", "-v", "error",
            "-i", str(input_path),
            "-c", "copy",
            "-bsf:v", "h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1",
            "-color_primaries", "bt709",
            "-color_trc", "bt709",
            "-colorspace", "bt709",
            "-movflags", "+faststart",
            str(target_path),
        ]
        subprocess.run(cmd, check=True)
        if in_place:
            os.replace(target_path, output_path)
        probe = probe_media_summary(output_path)

    emit_progress(55, "Building contact strips & measuring LUFS in parallel")
    stem = output_path.stem
    contact_strip = output_path.parent / f"{stem}_contact_strip.jpg"
    sub_zoom = output_path.parent / f"{stem}_sub_zoom.jpg"

    with ThreadPoolExecutor(max_workers=2) as pool:
        fut_strips = pool.submit(
            generate_audit_strips,
            output_path,
            contact_strip,
            sub_zoom,
            12,
            probe.get("duration"),
        )
        fut_lufs = pool.submit(measure_ebur128, output_path)
        fut_strips.result()
        loudness = fut_lufs.result()

    emit_progress(100, "MP4 finalized")
    return {
        "outputPath": str(output_path),
        "contactStripPath": str(contact_strip),
        "subtitleZoomPath": str(sub_zoom),
        "loudness": loudness,
        "vui": {
            "colorPrimaries": probe.get("colorPrimaries"),
            "colorTransfer": probe.get("colorTransfer"),
            "colorSpace": probe.get("colorSpace"),
        },
        "durationSec": probe.get("duration"),
        "width": probe.get("width"),
        "height": probe.get("height"),
    }


def cmd_stabilize(jargs: Dict[str, Any]) -> Dict[str, Any]:
    """2-pass OpenCV optical-flow affine trajectory smoothing for handheld clips before subtle zoom/pan."""
    source_path = jargs.get("sourcePath") or jargs.get("path")
    if not source_path or not Path(source_path).exists():
        raise FileNotFoundError(f"Source video not found for stabilize: {source_path}")

    fps = int(jargs.get("fps") or 24)
    trim_before = max(0, int(jargs.get("trimBeforeFrames") or 0))
    duration_frames = max(1, int(jargs.get("durationInFrames") or (fps * 3)))
    smooth_radius = max(3, min(45, int(jargs.get("smoothRadius") or 15)))
    border_zoom = max(1.02, min(1.18, float(jargs.get("borderZoom") or 1.06)))
    force = bool(jargs.get("force", False))

    stab_dir = ensure_cache_dir("stabilized")
    cache_key = sha256_key(
        "stab_v1",
        file_signature(source_path),
        fps,
        trim_before,
        duration_frames,
        smooth_radius,
        round(border_zoom, 3),
    )
    out_mp4 = stab_dir / f"{cache_key}.mp4"

    if out_mp4.exists() and not force:
        emit_progress(100, "Loaded cached stabilized clip")
        return {
            "cacheKey": cache_key,
            "stabilizedPath": str(out_mp4),
            "durationInFrames": duration_frames,
            "borderZoom": border_zoom,
            "smoothRadius": smooth_radius,
            "cached": True,
        }

    import cv2  # type: ignore

    info = probe_media_summary(source_path)
    src_fps = info["fps"] or float(fps)
    start_s = frames_to_sec(trim_before, fps)
    dur_s = frames_to_sec(duration_frames, fps)

    emit_progress(10, "Extracting trimmed clip window for stabilization")
    with tempfile.TemporaryDirectory() as tmp:
        win_mp4 = Path(tmp) / "window.mp4"
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error",
                "-ss", f"{start_s:.4f}",
                "-t", f"{dur_s + 0.15:.4f}",
                "-i", str(source_path),
                "-an",
                "-vf", f"fps={fps}",
                "-c:v", "libx264", "-preset", "ultrafast", "-crf", "14", "-pix_fmt", "yuv420p",
                str(win_mp4),
            ],
            check=True,
        )

        cap = cv2.VideoCapture(str(win_mp4))
        frames: List[np.ndarray] = []
        while len(frames) < duration_frames:
            ok, fr = cap.read()
            if not ok:
                break
            frames.append(fr)
        cap.release()

        if len(frames) < 2:
            raise RuntimeError(f"Insufficient frames decoded for stabilize ({len(frames)})")

        h, w = frames[0].shape[:2]
        n = len(frames)

        emit_progress(30, f"Tracking optical flow across {n} frames")
        transforms = np.zeros((n - 1, 3), dtype=np.float64)  # dx, dy, da
        prev_gray = cv2.cvtColor(frames[0], cv2.COLOR_BGR2GRAY)
        for i in range(1, n):
            curr_gray = cv2.cvtColor(frames[i], cv2.COLOR_BGR2GRAY)
            pts = cv2.goodFeaturesToTrack(prev_gray, maxCorners=200, qualityLevel=0.01, minDistance=20, blockSize=3)
            if pts is not None and len(pts) >= 6:
                curr_pts, status, _ = cv2.calcOpticalFlowPyrLK(prev_gray, curr_gray, pts, None)
                if curr_pts is not None and status is not None:
                    good_prev = pts[status.ravel() == 1]
                    good_curr = curr_pts[status.ravel() == 1]
                    if len(good_prev) >= 6:
                        M, _ = cv2.estimateAffinePartial2D(
                            good_prev, good_curr, method=cv2.RANSAC, ransacReprojThreshold=3.0
                        )
                        if M is not None:
                            dx = float(M[0, 2])
                            dy = float(M[1, 2])
                            da = math.atan2(float(M[1, 0]), float(M[0, 0]))
                            transforms[i - 1] = [dx, dy, da]
            prev_gray = curr_gray

        # Cumulative trajectory + Gaussian smoothing (preserves intentional smooth pans, removes high-freq shake)
        trajectory = np.cumsum(transforms, axis=0)
        smoothed = np.copy(trajectory)
        k_rad = min(smooth_radius, max(1, len(trajectory) // 2))
        if k_rad >= 1 and len(trajectory) > 2:
            xs = np.arange(-k_rad, k_rad + 1, dtype=np.float64)
            sigma = max(1.0, k_rad / 2.2)
            kernel = np.exp(-0.5 * (xs / sigma) ** 2)
            kernel /= np.sum(kernel)
            for col in range(3):
                padded = np.pad(trajectory[:, col], (k_rad, k_rad), mode="edge")
                smoothed[:, col] = np.convolve(padded, kernel, mode="valid")

        diff = smoothed - trajectory
        # Clamp per-frame correction so edges never expose black bars beyond border_zoom
        max_shift_x = w * (border_zoom - 1.0) * 0.45
        max_shift_y = h * (border_zoom - 1.0) * 0.45
        max_rot = 0.035  # ~2 deg max rotation correction
        diff[:, 0] = np.clip(diff[:, 0], -max_shift_x, max_shift_x)
        diff[:, 1] = np.clip(diff[:, 1], -max_shift_y, max_shift_y)
        diff[:, 2] = np.clip(diff[:, 2], -max_rot, max_rot)

        emit_progress(65, "Warping stabilized frames with border compensation")
        raw_stab = Path(tmp) / "stab_raw.mp4"
        fourcc = cv2.VideoWriter_fourcc(*"mp4v")
        writer = cv2.VideoWriter(str(raw_stab), fourcc, float(fps), (w, h))

        # Border-compensation zoom matrix centered at frame center
        T_zoom = cv2.getRotationMatrix2D((w / 2.0, h / 2.0), 0.0, border_zoom)
        T_zoom_3 = np.vstack([T_zoom, [0.0, 0.0, 1.0]])

        for i in range(n):
            if i == 0:
                dx, dy, da = 0.0, 0.0, 0.0
            else:
                dx, dy, da = float(diff[i - 1, 0]), float(diff[i - 1, 1]), float(diff[i - 1, 2])
            cos_a, sin_a = math.cos(da), math.sin(da)
            M_corr = np.array(
                [
                    [cos_a, -sin_a, dx],
                    [sin_a, cos_a, dy],
                    [0.0, 0.0, 1.0],
                ],
                dtype=np.float64,
            )
            M_total = (T_zoom_3 @ M_corr)[:2, :]
            warped = cv2.warpAffine(
                frames[i],
                M_total,
                (w, h),
                flags=cv2.INTER_LINEAR,
                borderMode=cv2.BORDER_REFLECT_101,
            )
            writer.write(warped)
        writer.release()

        emit_progress(88, "Encoding H.264 stabilized clip")
        _encode_h264(["ffmpeg", "-y", "-v", "error", "-i", str(raw_stab), "-an"], out_mp4, bitrate="16M", gop=12)

    emit_progress(100, "Clip stabilized")
    return {
        "cacheKey": cache_key,
        "stabilizedPath": str(out_mp4),
        "durationInFrames": n,
        "fps": fps,
        "borderZoom": border_zoom,
        "smoothRadius": smooth_radius,
        "cached": False,
    }


def main() -> int:
    parser = build_cli_parser(
        "Video Studio Conform & Finalize Engine",
        subcommands=["bake-ramp", "stabilize", "conform-timeline", "finalize-mp4"],
    )
    args = parser.parse_args()
    try:
        jargs = parse_json_args(args.json_args)
        if args.subcommand == "bake-ramp":
            res = cmd_bake_ramp(jargs)
        elif args.subcommand == "stabilize":
            res = cmd_stabilize(jargs)
        elif args.subcommand == "conform-timeline":
            res = cmd_conform_timeline(jargs)
        elif args.subcommand == "finalize-mp4":
            res = cmd_finalize_mp4(jargs)
        else:
            raise ValueError(f"Unknown subcommand: {args.subcommand}")
        emit_result(res)
        return 0
    except Exception as exc:
        emit_error(str(exc))
        return 1


if __name__ == "__main__":
    sys.exit(main())
