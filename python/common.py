#!/usr/bin/env python3
"""Shared utilities for Video Studio Suite Python engine."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

# Always allow MPS fallback to CPU for unsupported PyTorch ops on Apple Silicon
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

REPO_ROOT = Path(__file__).resolve().parent.parent


def _load_dotenv() -> None:
    env_file = REPO_ROOT / ".env"
    if not env_file.exists():
        return
    try:
        for line in env_file.read_text(encoding="utf-8").splitlines():
            trimmed = line.strip()
            if not trimmed or trimmed.startswith("#") or "=" not in trimmed:
                continue
            key, val = trimmed.split("=", 1)
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = val
    except Exception:
        pass


_load_dotenv()


def _env_path(key: str, default: str | Path) -> Path:
    val = os.environ.get(key, "").strip()
    raw = val if val else str(default)
    return Path(raw).expanduser().resolve()


DATA_DIR = REPO_ROOT / "data"
CACHE_ROOT = DATA_DIR / "cache"
MODELS_DIR = DATA_DIR / "models"

PERSONAL_BRAND_MEDIA = _env_path("VIDEO_STUDIO_MEDIA_ROOT", Path.home() / "video-studio-media")
HRP_EDITS_DIR = PERSONAL_BRAND_MEDIA / "hrp-edits"
HRP_PROXIES_DIR = _env_path("VIDEO_STUDIO_PROXIES_ROOT", PERSONAL_BRAND_MEDIA / "proxies")
AUDIO_MUSIC_DIR = PERSONAL_BRAND_MEDIA / "audio" / "music"
AUDIO_SFX_DIR = PERSONAL_BRAND_MEDIA / "audio" / "sound-design"
REFERENCE_VAULT_DIR = _env_path("VIDEO_STUDIO_REFS_ROOT", PERSONAL_BRAND_MEDIA / "references")
SOUND_BANK_DIR = _env_path("VIDEO_STUDIO_SOUND_BANK_ROOT", PERSONAL_BRAND_MEDIA / "sound-bank" / "harvested")

RAW_VOLUME_DIR = _env_path("VIDEO_STUDIO_RAW_VOLUME", "/Volumes/EXTERNAL_SSD")
RAW_VIDEOS_DIR = _env_path("VIDEO_STUDIO_RAW_ROOT", RAW_VOLUME_DIR / "videos")
_vol_match = re.match(r"^/Volumes/([^/]+)", str(RAW_VOLUME_DIR))
RAW_DRIVE_LABEL = _vol_match.group(1) if _vol_match else (RAW_VOLUME_DIR.name or "Raw Drive")
# Backward-compatible aliases
ORICO_VOLUME_DIR = RAW_VOLUME_DIR
ORICO_VIDEOS_DIR = RAW_VIDEOS_DIR
DEMUCS_PYTHON = _env_path("VIDEO_STUDIO_DEMUCS_PYTHON", Path.home() / ".local" / "pipx" / "venvs" / "demucs" / "bin" / "python")


def ensure_cache_dir(subdir: str) -> Path:
    """Create and return a cache directory under <repo>/data/cache/<subdir>."""
    p = CACHE_ROOT / subdir
    p.mkdir(parents=True, exist_ok=True)
    return p


def ensure_models_dir() -> Path:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    return MODELS_DIR


def emit_progress(pct: float, stage: str, **extra: Any) -> None:
    payload: Dict[str, Any] = {
        "event": "progress",
        "pct": max(0, min(100, int(round(pct)))),
        "stage": stage,
    }
    if extra:
        payload.update(extra)
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def emit_result(data: Any) -> None:
    payload = {"event": "result", "data": data}
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def emit_error(message: str, details: Optional[Dict[str, Any]] = None) -> None:
    payload: Dict[str, Any] = {"event": "error", "error": message}
    if details:
        payload["details"] = details
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def parse_json_args(json_args: Optional[str]) -> Dict[str, Any]:
    """Parse JSON arguments from --json-args string or piped stdin."""
    if json_args:
        return json.loads(json_args)
    if not sys.stdin.isatty():
        raw = sys.stdin.read().strip()
        if raw:
            return json.loads(raw)
    return {}


def build_cli_parser(description: str, subcommands: Optional[List[str]] = None) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=description)
    if subcommands:
        parser.add_argument("subcommand", nargs="?", choices=subcommands, default=subcommands[0])
    parser.add_argument("--json-args", dest="json_args", default=None, help="JSON-encoded arguments")
    return parser


def sha256_key(*parts: Any, length: int = 20) -> str:
    """Deterministic SHA-256 hex digest from arbitrary JSON-serializable parts."""
    h = hashlib.sha256()
    for part in parts:
        if isinstance(part, (dict, list, tuple)):
            encoded = json.dumps(part, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        else:
            encoded = str(part).encode("utf-8")
        h.update(encoded)
        h.update(b"\x1f")
    return h.hexdigest()[:length]


def file_signature(path: str | Path) -> str:
    """Fast file signature using resolved path, size, and mtime_ns."""
    p = Path(path)
    try:
        st = p.stat()
        return f"{p.resolve()}|{st.st_size}|{st.st_mtime_ns}"
    except OSError:
        return f"{p}|missing"


def atomic_write_json(path: str | Path, data: Any, indent: int = 2) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + f".tmp.{os.getpid()}")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=indent, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, p)


def ffprobe_json(path: str | Path) -> Dict[str, Any]:
    """Run ffprobe and return parsed JSON with format and streams."""
    cmd = [
        "ffprobe",
        "-v", "error",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        str(path),
    ]
    out = subprocess.check_output(cmd, text=True)
    return json.loads(out)


def probe_media_summary(path: str | Path) -> Dict[str, Any]:
    """Extract duration, width, height, fps, rotation, color_transfer, audio sample_rate."""
    info = ffprobe_json(path)
    fmt = info.get("format", {}) or {}
    streams = info.get("streams", []) or []
    vstream = next((s for s in streams if s.get("codec_type") == "video"), None)
    astream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    duration = float(fmt.get("duration") or (vstream or astream or {}).get("duration") or 0.0)
    width = int((vstream or {}).get("width") or 0)
    height = int((vstream or {}).get("height") or 0)

    fps = 0.0
    if vstream:
        r_rate = vstream.get("avg_frame_rate") or vstream.get("r_frame_rate") or "0/1"
        if "/" in str(r_rate):
            num, den = str(r_rate).split("/", 1)
            try:
                fps = float(num) / float(den) if float(den) != 0 else 0.0
            except ValueError:
                fps = 0.0

    rotation = 0
    if vstream:
        tags = vstream.get("tags") or {}
        if "rotate" in tags:
            try:
                rotation = int(tags["rotate"]) % 360
            except ValueError:
                rotation = 0
        for sd in vstream.get("side_data_list") or []:
            if "rotation" in sd:
                try:
                    rotation = int(round(float(sd["rotation"]))) % 360
                except (ValueError, TypeError):
                    pass

    color_transfer = (vstream or {}).get("color_transfer") or ""
    color_primaries = (vstream or {}).get("color_primaries") or ""
    color_space = (vstream or {}).get("color_space") or ""
    creation_time = (fmt.get("tags") or {}).get("creation_time") or ((vstream or {}).get("tags") or {}).get("creation_time") or ""

    audio_sr = int((astream or {}).get("sample_rate") or 0)
    audio_channels = int((astream or {}).get("channels") or 0)

    return {
        "duration": duration,
        "width": width,
        "height": height,
        "fps": round(fps, 3) if fps else 0.0,
        "rotationDeg": rotation if rotation in (0, 90, 180, 270) else 0,
        "colorTransfer": color_transfer,
        "colorPrimaries": color_primaries,
        "colorSpace": color_space,
        "creationTime": creation_time,
        "hasAudio": astream is not None,
        "audioSampleRate": audio_sr,
        "audioChannels": audio_channels,
    }


def day_folder_to_raw_day(day_folder: str) -> str:
    """Convert 'day-04-oct-08' -> 'oct 8', 'day-01-oct-05' -> 'oct 5', etc."""
    m = re.search(r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[-_ ]+0*(\d{1,2})$", day_folder.strip(), re.I)
    if m:
        return f"{m.group(1).lower()} {int(m.group(2))}"
    return day_folder


def is_raw_drive_mounted() -> bool:
    try:
        return RAW_VIDEOS_DIR.exists() and RAW_VIDEOS_DIR.is_dir()
    except OSError:
        return False


is_orico_mounted = is_raw_drive_mounted


def resolve_raw_media(raw_day_folder: str, filename: str, is_photo: bool = False) -> Optional[Path]:
    """Resolve a full-resolution raw master file path from VIDEO_STUDIO_RAW_ROOT (remapping legacy /Volumes/ORICO paths)."""
    if not raw_day_folder or not filename:
        return None
    raw_p = Path(raw_day_folder)
    if raw_p.is_absolute():
        if str(raw_p).startswith("/Volumes/ORICO/") or not raw_p.exists():
            base = RAW_VIDEOS_DIR / raw_p.name
        else:
            base = raw_p
    else:
        base = RAW_VIDEOS_DIR / raw_day_folder
    candidates: List[Path] = []
    if is_photo:
        candidates.extend([base / "photos" / filename, base / filename])
    else:
        candidates.append(base / filename)
        stem = Path(filename).stem
        for ext in (".MOV", ".mov", ".MP4", ".mp4"):
            candidates.append(base / f"{stem}{ext}")
    for c in candidates:
        try:
            if c.exists() and c.is_file():
                return c
        except OSError:
            continue
    return None


resolve_orico_media = resolve_raw_media


def resolve_proxy_media(raw_day_folder: str, filename: str) -> Optional[Path]:
    """Resolve a local proxy file under hrp-proxies/<rawDayFolder>/."""
    if not raw_day_folder or not filename:
        return None
    base = HRP_PROXIES_DIR / raw_day_folder
    stem = Path(filename).stem
    candidates = [
        base / filename,
        base / f"{stem}.mp4",
        base / f"{stem}.MP4",
        base / f"{stem}.mov",
        base / f"{stem}.MOV",
        base / "photos" / filename,
    ]
    for c in candidates:
        try:
            if c.exists() and c.is_file():
                return c
        except OSError:
            continue
    return None


def resolve_best_audio_source(
    master_path: Optional[str],
    proxy_path: Optional[str],
    raw_day_folder: Optional[str] = None,
    filename: Optional[str] = None,
) -> Tuple[str, bool]:
    """Return (resolved_path, is_master_audio). Prefers full-res raw drive 48kHz master, falls back cleanly to proxy."""
    if master_path:
        try:
            p = Path(master_path)
            if p.exists() and p.is_file() and not str(p).startswith("/Volumes/ORICO/"):
                return str(p), True
            if str(p).startswith("/Volumes/ORICO/"):
                remapped = resolve_raw_media(p.parent.name, p.name, is_photo=False)
                if remapped is not None:
                    return str(remapped), True
        except OSError:
            pass

    if raw_day_folder and filename:
        raw_master = resolve_raw_media(raw_day_folder, filename, is_photo=False)
        if raw_master is not None:
            return str(raw_master), True

    if proxy_path:
        p = Path(proxy_path)
        if p.exists() and p.is_file():
            # If this is a standalone VO/music/SFX wav (not an hrp-proxy mp4), treat as master audio
            is_proxy = "hrp-proxies" in str(p)
            return str(p), not is_proxy

    if raw_day_folder and filename:
        proxy = resolve_proxy_media(raw_day_folder, filename)
        if proxy is not None:
            return str(proxy), False

    raise FileNotFoundError(f"Could not resolve audio source (master={master_path}, proxy={proxy_path}, filename={filename})")


def sec_to_frames(sec: float, fps: int = 24) -> int:
    return int(round(float(sec) * int(fps)))


def frames_to_sec(frames: int, fps: int = 24) -> float:
    return float(frames) / float(fps)


def format_timecode(frames: int, fps: int = 24) -> str:
    total_sec = max(0.0, frames_to_sec(frames, fps))
    mins = int(total_sec // 60)
    secs = int(total_sec % 60)
    rem_frames = int(frames % fps)
    return f"{mins:02d}:{secs:02d}:{rem_frames:02d}"
