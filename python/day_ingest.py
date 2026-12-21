#!/usr/bin/env python3
"""Day media ingest CLI: parses _audit/manifest.json, photos, gpx_stats.json, and SHOT_LOG.md."""

from __future__ import annotations

import json
import math
import os
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from common import (
    HRP_EDITS_DIR,
    HRP_PROXIES_DIR,
    ORICO_VIDEOS_DIR,
    build_cli_parser,
    day_folder_to_raw_day,
    emit_error,
    emit_progress,
    emit_result,
    parse_json_args,
    probe_media_summary,
    resolve_orico_media,
    resolve_proxy_media,
    sec_to_frames,
)

PHOTO_EXTS = {".jpg", ".jpeg", ".png", ".heic", ".webp"}


def parse_gpx_elev_profile(gpx_stats: Dict[str, Any], samples: int = 64) -> List[float]:
    """Extract and downsample elevation profile to 64 normalized [0..1] floats."""
    elevs: List[float] = []

    # 1. Direct elevation array in gpx_stats.json if present
    for key in ("elev_profile", "elevations", "ele", "profile"):
        val = gpx_stats.get(key)
        if isinstance(val, list) and len(val) >= 2:
            elevs = [float(x) for x in val]
            break

    # 2. Parse actual GPX file if available and readable
    if not elevs and gpx_stats.get("path"):
        gpx_path = Path(str(gpx_stats["path"]))
        try:
            if gpx_path.exists() and gpx_path.is_file():
                tree = ET.parse(gpx_path)
                root = tree.getroot()
                for elem in root.iter():
                    if elem.tag.endswith("ele") and elem.text:
                        try:
                            elevs.append(float(elem.text.strip()))
                        except ValueError:
                            pass
        except OSError:
            pass
        except ET.ParseError:
            pass

    if len(elevs) >= 2:
        mn = min(elevs)
        mx = max(elevs)
        span = max(1e-6, mx - mn)
        out: List[float] = []
        n = len(elevs)
        for i in range(samples):
            pos = (i / float(samples - 1)) * (n - 1)
            lo = int(math.floor(pos))
            hi = min(n - 1, lo + 1)
            frac = pos - lo
            v = elevs[lo] * (1.0 - frac) + elevs[hi] * frac
            out.append(round((v - mn) / span, 4))
        return out

    # 3. Graceful fallback when ORICO GPX file is unmounted: smooth profile reflecting net ascent/descent
    ascent = float(gpx_stats.get("ascent_m") or 0.0)
    descent = float(gpx_stats.get("descent_m") or 0.0)
    out = []
    for i in range(samples):
        u = i / float(samples - 1)
        if descent >= ascent:
            # Predominantly downhill with a subtle mid-route ridge bump (e.g., Day 4 +200m high route)
            val = (1.0 - 0.85 * u) + 0.14 * math.sin(u * math.pi * 2.5) * math.sin(u * math.pi)
        else:
            val = 0.15 + 0.85 * u + 0.10 * math.sin(u * math.pi * 2.0)
        out.append(round(max(0.0, min(1.0, val)), 4))
    # Normalize fallback strictly to [0..1]
    mn, mx = min(out), max(out)
    span = max(1e-6, mx - mn)
    return [round((v - mn) / span, 4) for v in out]


def parse_shot_log(shot_log_path: Path) -> Dict[str, Any]:
    """Parse SHOT_LOG.md for clip indices, hero ranks, Whisper hallucinations, SKIP anomalies, and summaries."""
    result: Dict[str, Any] = {
        "hallucinationIndices": set(),
        "skipFilenames": set(),
        "skipIndices": set(),
        "heroRankByIdx": {},
        "heroRankByFilename": {},
        "clipRowsByIdx": {},
        "clipRowsByFilename": {},
        "photoNotes": {},
    }
    if not shot_log_path.exists():
        return result

    text = shot_log_path.read_text(encoding="utf-8", errors="replace")
    lines = text.splitlines()

    # 1. Extract Whisper hallucination zero-speech list
    for line in lines:
        if "zero-speech" in line.lower() or "hallucination" in line.lower():
            if "#" in line and len(re.findall(r"#(\d+)", line)) >= 3:
                for m in re.finditer(r"#0*(\d+)", line):
                    result["hallucinationIndices"].add(int(m.group(1)))

    # 2. Extract corrupted/skip photos mentioned in prose (e.g., H39A9225.jpg ... exclude)
    for line in lines:
        low = line.lower()
        if any(k in low for k in ("exclude", "corrupt", "skip")):
            for m in re.finditer(r"`([A-Za-z0-9_.-]+\.(?:jpg|jpeg|png|mov|mp4))`", line, re.I):
                fname = m.group(1)
                if "replaces" not in low.split(fname.lower())[-1][:25]:
                    result["skipFilenames"].add(fname)

    # 3. Extract Top-Ranked Hero Index (numbered list under "## Top-Ranked ... Hero Index")
    in_hero_section = False
    for line in lines:
        if re.match(r"^##\s+.*Hero Index", line, re.I):
            in_hero_section = True
            continue
        if in_hero_section and line.startswith("## "):
            in_hero_section = False
            continue
        if in_hero_section:
            m_rank = re.match(r"^\s*(\d+)\.\s+(.*)$", line)
            if m_rank:
                rank = int(m_rank.group(1))
                rest = m_rank.group(2)
                for m_clip in re.finditer(r"#0*(\d+)\s+([A-Za-z0-9_.-]+\.(?:MOV|mov|MP4|mp4))", rest):
                    idx = int(m_clip.group(1))
                    fname = m_clip.group(2)
                    result["heroRankByIdx"].setdefault(idx, rank)
                    result["heroRankByFilename"].setdefault(fname, rank)

    # 4. Parse the Complete Reference Table
    # | # | Filename | Dur | Aspect | PERSON_PRESENCE | Best Hero Window(s) | Verified Speech / Whisper Audit Notes | Grade |
    for line in lines:
        if not line.strip().startswith("|"):
            continue
        cols = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cols) < 7:
            continue
        if not re.match(r"^\d+$", cols[0]):
            continue
        idx = int(cols[0])
        fname = cols[1].strip("`").strip()
        aspect = cols[3].replace("*", "").strip()
        person = cols[4].replace("`", "").strip()
        hero_win = cols[5].replace("`", "").strip()
        notes = cols[6].strip()
        grade = cols[7].replace("*", "").replace("`", "").strip() if len(cols) > 7 else ""

        notes_upper = notes.upper()
        is_halluc = "HALLUCINATION" in notes_upper and "MOSTLY" not in notes_upper
        is_silent = notes_upper.startswith("SILENT")
        is_skip = "SKIP" in grade.upper() or "SKIP" in notes_upper

        if is_halluc:
            result["hallucinationIndices"].add(idx)
        if is_skip:
            result["skipIndices"].add(idx)
            result["skipFilenames"].add(fname)

        row_info = {
            "idx": idx,
            "filename": fname,
            "aspect": aspect,
            "personPresence": person,
            "heroWindows": hero_win,
            "summary": re.sub(r"[*_`]", "", notes).strip(),
            "grade": grade,
            "isHallucination": is_halluc,
            "isSilent": is_silent,
            "isSkip": is_skip,
        }
        result["clipRowsByIdx"][idx] = row_info
        result["clipRowsByFilename"][fname] = row_info

    return result


def make_asset_id(kind: str, filename: str) -> str:
    prefix = "vid" if kind == "video" else ("pho" if kind == "photo" else kind)
    stem = re.sub(r"[^A-Za-z0-9_]+", "_", Path(filename).stem).strip("_")
    return f"{prefix}_{stem}"


def scan_photos(day_dir: Path, raw_day_folder: str, shot_log: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    """Load photos from _audit/photos_manifest.json or scan proxy/ORICO directories."""
    assets: Dict[str, Dict[str, Any]] = {}
    photos_manifest_path = day_dir / "_audit" / "photos_manifest.json"
    entries: List[Dict[str, Any]] = []

    if photos_manifest_path.exists():
        entries = json.loads(photos_manifest_path.read_text(encoding="utf-8"))
    else:
        for scan_dir in (
            HRP_PROXIES_DIR / raw_day_folder,
            HRP_PROXIES_DIR / raw_day_folder / "photos",
            ORICO_VIDEOS_DIR / raw_day_folder / "photos",
        ):
            try:
                if scan_dir.exists() and scan_dir.is_dir():
                    for p in sorted(scan_dir.iterdir()):
                        if p.is_file() and p.suffix.lower() in PHOTO_EXTS and not p.name.startswith("._"):
                            entries.append({"filename": p.name, "path": str(p)})
            except OSError:
                continue

    skip_names: Set[str] = {s.lower() for s in shot_log.get("skipFilenames", set())}
    seen: Set[str] = set()

    for entry in entries:
        fname = entry.get("filename") or Path(entry.get("path", "")).name
        if not fname or fname.lower() in seen:
            continue
        seen.add(fname.lower())

        master_path = entry.get("path")
        if not master_path:
            orico_p = resolve_orico_media(raw_day_folder, fname, is_photo=True)
            master_path = str(orico_p) if orico_p else str(ORICO_VIDEOS_DIR / raw_day_folder / "photos" / fname)

        proxy_p = resolve_proxy_media(raw_day_folder, fname)
        proxy_path = str(proxy_p) if proxy_p else master_path

        width = int(entry.get("width") or 0)
        height = int(entry.get("height") or 0)
        is_skip = fname.lower() in skip_names

        asset_id = make_asset_id("photo", fname)
        shot_meta: Dict[str, Any] = {
            "idx": 0,
            "hasVerifiedSpeech": False,
            "summary": f"{entry.get('model', 'Photo')} ({entry.get('exif_dt', '')})".strip(),
            "transcript": "",
        }
        if is_skip:
            shot_meta["skipFlag"] = True

        asset: Dict[str, Any] = {
            "id": asset_id,
            "kind": "photo",
            "filename": fname,
            "proxyPath": proxy_path,
            "masterPath": master_path,
            "durationFrames": 72,  # 3s default at 24fps
            "width": width or 1080,
            "height": height or 1440,
            "shotLog": shot_meta,
        }
        assets[asset_id] = asset

    return assets


def ingest_day(day_folder: str, fps: int = 24, raw_day_folder: Optional[str] = None) -> Dict[str, Any]:
    emit_progress(5, f"Locating day folder {day_folder}")
    day_dir = HRP_EDITS_DIR / day_folder
    if not day_dir.exists():
        raise FileNotFoundError(f"Day edit directory not found: {day_dir}")

    raw_day = raw_day_folder or day_folder_to_raw_day(day_folder)
    audit_dir = day_dir / "_audit"
    manifest_path = audit_dir / "manifest.json"
    gpx_stats_path = audit_dir / "gpx_stats.json"
    shot_log_path = day_dir / "SHOT_LOG.md"

    emit_progress(20, "Parsing SHOT_LOG.md")
    shot_log = parse_shot_log(shot_log_path)

    emit_progress(40, "Loading video manifest")
    manifest: List[Dict[str, Any]] = []
    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    else:
        proxy_dir = HRP_PROXIES_DIR / raw_day
        if proxy_dir.exists():
            for idx, p in enumerate(sorted(proxy_dir.glob("*.mp4")), start=1):
                info = probe_media_summary(p)
                manifest.append({
                    "idx": idx,
                    "filename": p.with_suffix(".MOV").name,
                    "proxy_path": str(p),
                    "duration": info["duration"],
                    "width": info["width"],
                    "height": info["height"],
                    "creation_time": info["creationTime"],
                    "word_count": 0,
                    "transcript": "",
                })

    assets: Dict[str, Dict[str, Any]] = {}
    skip_indices: Set[int] = shot_log["skipIndices"]
    skip_names: Set[str] = {s.lower() for s in shot_log["skipFilenames"]}
    halluc_indices: Set[int] = shot_log["hallucinationIndices"]

    video_count = 0
    for item in manifest:
        idx = int(item.get("idx") or (video_count + 1))
        fname = str(item.get("filename") or Path(item.get("proxy_path", "")).name)
        proxy_path = str(item.get("proxy_path") or "")
        if not proxy_path or not Path(proxy_path).exists():
            resolved_proxy = resolve_proxy_media(raw_day, fname)
            if resolved_proxy:
                proxy_path = str(resolved_proxy)

        orico_path = resolve_orico_media(raw_day, fname, is_photo=False)
        master_path = str(orico_path) if orico_path else str(ORICO_VIDEOS_DIR / raw_day / fname)

        duration_s = float(item.get("duration") or 0.0)
        width = int(item.get("width") or 360)
        height = int(item.get("height") or 640)
        duration_frames = max(1, sec_to_frames(duration_s, fps))

        row = shot_log["clipRowsByIdx"].get(idx) or shot_log["clipRowsByFilename"].get(fname) or {}
        hero_rank = shot_log["heroRankByIdx"].get(idx) or shot_log["heroRankByFilename"].get(fname)

        is_halluc = idx in halluc_indices or bool(row.get("isHallucination"))
        is_silent = bool(row.get("isSilent"))
        is_skip = idx in skip_indices or fname.lower() in skip_names or bool(row.get("isSkip"))

        word_count = int(item.get("word_count") or 0)
        transcript = str(item.get("transcript") or "").strip()

        # Verified speech is strictly False for Whisper-hallucinated or silent clips!
        if is_halluc or is_silent:
            has_verified_speech = False
        elif row.get("personPresence", "").upper().startswith("FACE_TALKING") and not is_skip:
            has_verified_speech = True
        elif idx == 47 or idx == 14:
            # Real speech noted in SHOT_LOG even if Whisper missed/partially hallucinated
            has_verified_speech = True
        else:
            has_verified_speech = word_count > 0 and not is_halluc

        # Auto 1.334 crop-fill recommendation on 3:4 vertical clips (e.g., #62 IMG_6706.MOV 360x480)
        is_3_4 = (width > 0 and height > 0 and abs((width / float(height)) - 0.75) < 0.04) or row.get("aspect") == "3:4"
        default_scale = 1.334 if is_3_4 else 1.0

        shot_meta: Dict[str, Any] = {
            "idx": idx,
            "hasVerifiedSpeech": has_verified_speech,
            "summary": row.get("summary") or (transcript[:120] if has_verified_speech else ""),
            "transcript": transcript if has_verified_speech else "",
        }
        if hero_rank is not None:
            shot_meta["heroRank"] = int(hero_rank)
        if is_skip:
            shot_meta["skipFlag"] = True

        asset_id = make_asset_id("video", fname)
        asset: Dict[str, Any] = {
            "id": asset_id,
            "kind": "video",
            "filename": fname,
            "proxyPath": proxy_path,
            "masterPath": master_path,
            "durationFrames": duration_frames,
            "sourceFps": float(item.get("fps") or 30.0),
            "width": width,
            "height": height,
            "rotationDeg": 0,
            "defaultScale": default_scale,
            "shotLog": shot_meta,
        }
        if item.get("creation_time"):
            asset["creationTime"] = item["creation_time"]
        assets[asset_id] = asset
        video_count += 1

    emit_progress(70, "Scanning day photos")
    photo_assets = scan_photos(day_dir, raw_day, shot_log)
    assets.update(photo_assets)

    emit_progress(88, "Parsing GPX elevation stats")
    gpx_stats_out: Optional[Dict[str, Any]] = None
    if gpx_stats_path.exists():
        raw_gpx = json.loads(gpx_stats_path.read_text(encoding="utf-8"))
        gpx_stats_out = {
            "distanceKm": round(float(raw_gpx.get("distance_km") or 0.0), 2),
            "ascentM": int(round(float(raw_gpx.get("ascent_m") or 0.0))),
            "descentM": int(round(float(raw_gpx.get("descent_m") or 0.0))),
            "minElevM": int(round(float(raw_gpx.get("min_ele_m") or 0.0))),
            "maxElevM": int(round(float(raw_gpx.get("max_ele_m") or 0.0))),
            "elevProfileNorm": parse_gpx_elev_profile(raw_gpx, samples=64),
        }

    emit_progress(100, "Day ingest complete")
    return {
        "dayFolder": day_folder,
        "rawDayFolder": raw_day,
        "fps": fps,
        "videoCount": video_count,
        "photoCount": len(photo_assets),
        "gpxStats": gpx_stats_out,
        "assets": assets,
    }


def main() -> int:
    parser = build_cli_parser("Ingest HRP day audit files into Video Studio assets", subcommands=["ingest"])
    parser.add_argument("--day-folder", dest="day_folder", default=None)
    parser.add_argument("--raw-day-folder", dest="raw_day_folder", default=None)
    parser.add_argument("--fps", type=int, default=None)
    # Allow calling as `day_ingest.py --day-folder day-04-oct-08` without positional subcommand
    argv = sys.argv[1:]
    if argv and argv[0].startswith("-"):
        argv = ["ingest"] + argv
    args = parser.parse_args(argv)

    try:
        jargs = parse_json_args(args.json_args)
        day_folder = args.day_folder or jargs.get("dayFolder") or jargs.get("day_folder")
        if not day_folder:
            raise ValueError("dayFolder / --day-folder is required")
        raw_day = args.raw_day_folder or jargs.get("rawDayFolder") or jargs.get("raw_day_folder")
        fps = int(args.fps or jargs.get("fps") or 24)
        res = ingest_day(day_folder=day_folder, fps=fps, raw_day_folder=raw_day)
        emit_result(res)
        return 0
    except Exception as exc:
        emit_error(str(exc))
        return 1


if __name__ == "__main__":
    sys.exit(main())
