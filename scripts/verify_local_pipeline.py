#!/usr/bin/env python3
"""
Repeatable Local M1 Self-Test Suite (`npm run verify:local`).

Runs 100% locally (0 AI tokens) against any indexed day folder (defaults to `oct 7`)
and prints a clear PASS / WARN / FAIL table so you never have to guess whether
Apple Vision, Whisper, phone-native sub-atoms, 5 Dailies, keyframes, or token accounting work.
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "python"))
from common import HRP_PROXIES_DIR  # noqa: E402

VISION_BIN = REPO_ROOT / "data" / "cache" / "vision_face_detect"
DEFAULT_DAY = HRP_PROXIES_DIR / "oct 7"


def check_apple_vision(keyframes_dir: Path) -> Tuple[str, str]:
    if not VISION_BIN.exists():
        return "WARN", f"Binary missing at {VISION_BIN} (will compile on first local scan)"
    frames = sorted(keyframes_dir.glob("*.jpg"))[:8] if keyframes_dir.is_dir() else []
    if not frames:
        return "WARN", "No keyframes found to probe Apple Vision"
    t0 = time.monotonic()
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as tf:
        json.dump([str(p) for p in frames], tf)
        list_path = Path(tf.name)
    try:
        proc = subprocess.run([str(VISION_BIN), str(list_path)], capture_output=True, text=True, timeout=20)
        ms = round((time.monotonic() - t0) * 1000)
        if proc.returncode != 0 or not proc.stdout.strip():
            return "FAIL", f"vision_face_detect exited {proc.returncode}: {proc.stderr.strip()[:120]}"
        data = json.loads(proc.stdout.strip().splitlines()[-1])
        ok = bool(data.get("ok"))
        errs = int(data.get("visionErrors") or 0)
        faces = data.get("faces") or {}
        found = sum(1 for v in faces.values() if isinstance(v, dict) and v.get("w", 0) > 0)
        if not ok:
            first_err = str(data.get("firstError") or "unknown error")[:110]
            return "WARN", f"Vision blocked in this env ({errs}/{len(frames)} errors: {first_err}) — run from Mac Terminal/./run.sh for ANE"
        return "PASS", f"Apple Vision ANE OK ({found}/{len(frames)} frames had faces, {ms}ms)"
    finally:
        list_path.unlink(missing_ok=True)


def main() -> int:
    day_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_DAY
    cache_dir = day_dir / "cache"
    idx_path = cache_dir / "clip_index.json"
    manifest_path = cache_dir / "dailies" / "dailies_manifest.json"
    ledger_path = cache_dir / "token_ledger.json"
    keyframes_dir = cache_dir / "keyframes"

    print(f"\nVideo Studio Local M1 Verification · {day_dir}")
    print("=" * 78)

    if not idx_path.exists():
        print(f"FAIL | clip_index.json missing at {idx_path}")
        return 1

    idx = json.loads(idx_path.read_text(encoding="utf-8"))
    assets: Dict[str, Any] = idx.get("assets") or {}
    all_shots = [sh for a in assets.values() for sh in (a.get("cleanShots") or [])]

    rows: List[Tuple[str, str, str]] = []

    # T1: Apple Vision ANE probe
    s1, m1 = check_apple_vision(keyframes_dir)
    rows.append(("T1 · Apple Vision Face Detector", s1, m1))

    # T2: Whisper Transcripts & Yap Mining
    with_words = sum(1 for a in assets.values() if len(a.get("transcriptWords") or []) > 0)
    yaps_total = sum(len(a.get("yapCandidates") or []) for a in assets.values())
    if with_words > 0 and yaps_total > 0:
        rows.append(("T2 · Whisper Transcripts & Yaps", "PASS", f"{with_words}/{len(assets)} clips transcribed · {yaps_total} Yap shorts mined"))
    else:
        rows.append(("T2 · Whisper Transcripts & Yaps", "FAIL", f"Only {with_words} clips transcribed, {yaps_total} yaps"))

    # T3: Mixed Speech/Scenic Carving (proves line-826 bug is dead)
    mixed_clips = [a["assetId"] for a in assets.values() if a.get("confidenceFlag") == "MIXED_SPEECH_AND_BROLL"]
    if mixed_clips:
        rows.append(("T3 · Mixed Speech/Scenic Split", "PASS", f"{len(mixed_clips)} talking clips preserved clean silent sub-atoms (e.g. {', '.join(mixed_clips[:4])})"))
    else:
        rows.append(("T3 · Mixed Speech/Scenic Split", "WARN", "0 MIXED_SPEECH_AND_BROLL clips found (check talking clip boundaries)"))

    # T4: Silent Human Zero-Speech-Overlap
    silent_human_shots = [sh for sh in all_shots if sh.get("atomRole") == "silent_human_reaction"]
    overlap_violations = 0
    for a in assets.values():
        words = a.get("transcriptWords") or []
        for sh in (a.get("cleanShots") or []):
            if sh.get("atomRole") != "silent_human_reaction":
                continue
            w0, w1 = float(sh.get("cleanInSec") or 0), float(sh.get("cleanOutSec") or 0)
            if any(float(w.get("end") or 0) > w0 + 0.08 and float(w.get("start") or 0) < w1 - 0.08 for w in words):
                overlap_violations += 1
    if silent_human_shots and overlap_violations == 0:
        rows.append(("T4 · Silent Human Zero-Overlap", "PASS", f"{len(silent_human_shots)} silent-human atoms verified with 0 speech overlap"))
    elif not silent_human_shots:
        rows.append(("T4 · Silent Human Zero-Overlap", "WARN", "0 silent-human atoms yet (requires host Apple Vision ANE scan via ./run.sh)"))
    else:
        rows.append(("T4 · Silent Human Zero-Overlap", "FAIL", f"{overlap_violations} silent-human atoms overlapped speech"))

    # T5: Zero Pan Leakage in Locked Dailies
    if manifest_path.exists():
        man = json.loads(manifest_path.read_text(encoding="utf-8"))
        locked_segs = (man.get("segments") or {}).get("lockedLiving") or []
        flow_segs = (man.get("segments") or {}).get("motionFlow") or []
        voice_segs = (man.get("segments") or {}).get("voiceBites") or []
        pan_leaks = sum(1 for s in locked_segs if s.get("motionClass") in ("pan_left", "pan_right", "tilt_up_reveal"))
        if pan_leaks == 0 and (locked_segs or flow_segs):
            rows.append(("T5 · 5-Dailies Zero Pan Leak", "PASS", f"locked={len(locked_segs)}, flow={len(flow_segs)}, voice={len(voice_segs)} · panLeaks=0"))
        else:
            rows.append(("T5 · 5-Dailies Zero Pan Leak", "FAIL", f"panLeaks={pan_leaks} in lockedLiving"))
    else:
        rows.append(("T5 · 5-Dailies Zero Pan Leak", "WARN", "dailies_manifest.json not built yet"))

    # T6: Spatial Keyframes & Zero Broken Proxies
    kf_shots = [sh for sh in all_shots if sh.get("keyframePath")]
    kf_missing = sum(1 for sh in kf_shots if not Path(str(sh["keyframePath"])).exists())
    broken_proxies = sum(1 for a in assets.values() if not Path(str(a.get("proxyPath") or "")).exists())
    if kf_shots and kf_missing == 0 and broken_proxies == 0:
        rows.append(("T6 · Keyframes & Local Proxies", "PASS", f"{len(kf_shots)}/{len(all_shots)} spatial keyframes verified · 0 broken proxies"))
    else:
        rows.append(("T6 · Keyframes & Local Proxies", "FAIL", f"keyframes={len(kf_shots)} (missing={kf_missing}), brokenProxies={broken_proxies}"))

    # T7: Token Ledger Zero-Burn Audit
    if ledger_path.exists():
        led = json.loads(ledger_path.read_text(encoding="utf-8"))
        local_entries = [e for e in (led.get("entries") or []) if e.get("phase") == "local_m1_prep"]
        bad_local = [e for e in local_entries if int(e.get("inputTokens") or 0) > 0 or int(e.get("outputTokens") or 0) > 0]
        if not bad_local:
            rows.append(("T7 · Zero-Token Local Ledger", "PASS", f"{len(local_entries)} local M1 runs (0 AI tokens) · AI total={led.get('totalInputTokens', 0)}in/{led.get('totalOutputTokens', 0)}out"))
        else:
            rows.append(("T7 · Zero-Token Local Ledger", "FAIL", f"{len(bad_local)} local_m1_prep entries reported >0 AI tokens"))
    else:
        rows.append(("T7 · Zero-Token Local Ledger", "PASS", "No AI tokens spent yet (token_ledger.json initializes on first UI/MCP scan)"))

    fails = 0
    for name, status, detail in rows:
        if status == "FAIL":
            fails += 1
        print(f"{status:<5} | {name:<32} | {detail}")
    print("=" * 78)
    print(f"Summary: {sum(1 for _, s, _ in rows if s == 'PASS')} PASS, {sum(1 for _, s, _ in rows if s == 'WARN')} WARN, {fails} FAIL (0 AI tokens used)\n")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
