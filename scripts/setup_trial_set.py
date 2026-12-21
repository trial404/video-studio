#!/usr/bin/env python3
"""
Create a permanent, zero-disk-cost 10-Clip Symlinked Trial Folder (`_trial_10clips`)
covering real phone-footage edge cases across HRP hiking + gym/training so scanner,
Dailies, and eval changes can be validated in ~25-35 seconds instead of 12 minutes.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Dict, List, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "python"))
from common import HRP_PROXIES_DIR, PERSONAL_BRAND_MEDIA  # noqa: E402

HRP_ROOT = HRP_PROXIES_DIR
TRAINING_ROOT = PERSONAL_BRAND_MEDIA / "training-proxies"
TRIAL_DIR = HRP_ROOT / "_trial_10clips"

# 10 diverse real stress-test clips (symlinks — zero extra media disk usage)
TRIAL_CLIPS: List[Tuple[str, Path, str]] = [
    ("IMG_6826.mp4", HRP_ROOT / "oct 9" / "IMG_6826.mp4", "long_static_clone_stress_105s"),
    ("IMG_6809.mp4", HRP_ROOT / "oct 9" / "IMG_6809.mp4", "long_walk_clone_stress_83s"),
    ("IMG_6853.mp4", HRP_ROOT / "oct 9" / "IMG_6853.mp4", "long_scenic_clone_stress_90s"),
    ("IMG_6778.mp4", HRP_ROOT / "oct 9" / "IMG_6778.mp4", "mixed_speech_and_silent"),
    ("IMG_6539.mp4", HRP_ROOT / "oct 7" / "IMG_6539.mp4", "trail_walk_and_pan"),
    ("IMG_6521.mp4", HRP_ROOT / "oct 7" / "IMG_6521.mp4", "refuge_table_chewing_and_talk"),
    ("IMG_6627.mp4", HRP_ROOT / "oct 7" / "IMG_6627.mp4", "selfie_talking_head"),
    ("IMG_6587.mp4", HRP_ROOT / "oct 7" / "IMG_6587.mp4", "short_scenic_pan"),
    ("IMG_6599.mp4", HRP_ROOT / "oct 7" / "IMG_6599.mp4", "tripod_scenic_60s"),
    ("IMG_0025.mp4", TRAINING_ROOT / "IMG_0025.mp4", "gym_non_hiking_domain"),
]


def seed_preserved_transcripts(trial_dir: Path) -> int:
    """Seed any already-transcribed host Whisper words from oct 7 / oct 9 into trial cache."""
    cache_dir = trial_dir / "cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    idx_path = cache_dir / "clip_index.json"
    if idx_path.exists():
        return 0
    src_indexes: Dict[str, dict] = {}
    for day in ("oct 7", "oct 9"):
        p = HRP_ROOT / day / "cache" / "clip_index.json"
        if p.exists():
            try:
                src_indexes.update(json.loads(p.read_text(encoding="utf-8")).get("assets") or {})
            except Exception:
                pass
    seeded: Dict[str, dict] = {}
    for fname, _, _ in TRIAL_CLIPS:
        aid = Path(fname).stem
        if aid in src_indexes and (src_indexes[aid].get("transcriptWords") or []):
            seeded[aid] = {
                "assetId": aid,
                "filename": fname,
                "proxyPath": str(trial_dir / fname),
                "durationSec": src_indexes[aid].get("durationSec") or 0.0,
                "quarantinedZones": [],
                "cleanShots": [],
                "transcriptWords": src_indexes[aid]["transcriptWords"],
                "yapCandidates": [],
                "harvestedAudioPaths": [],
            }
    if seeded:
        idx_path.write_text(
            json.dumps(
                {
                    "schemaVersion": 1,
                    "dayFolder": str(trial_dir),
                    "scannedAt": "2026-12-20T00:00:00Z",
                    "stageBCommitted": False,
                    "assets": seeded,
                },
                indent=2,
            ),
            encoding="utf-8",
        )
    return len(seeded)


def main() -> int:
    TRIAL_DIR.mkdir(parents=True, exist_ok=True)
    linked = 0
    missing = []
    manifest = []
    for fname, src, role in TRIAL_CLIPS:
        if not src.exists():
            missing.append(str(src))
            continue
        dst = TRIAL_DIR / fname
        if dst.is_symlink() or dst.exists():
            dst.unlink()
        os.symlink(src, dst)
        linked += 1
        manifest.append({"filename": fname, "assetId": Path(fname).stem, "source": str(src), "stressRole": role})

    seeded = seed_preserved_transcripts(TRIAL_DIR)
    (TRIAL_DIR / "trial_manifest.json").write_text(json.dumps({"clips": manifest}, indent=2), encoding="utf-8")
    print(f"Trial set ready at {TRIAL_DIR}: {linked}/{len(TRIAL_CLIPS)} symlinked, {seeded} transcripts pre-seeded")
    if missing:
        print("Missing sources:", missing)
    return 0 if linked >= 8 else 1


if __name__ == "__main__":
    sys.exit(main())
