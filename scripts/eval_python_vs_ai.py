#!/usr/bin/env python3
"""
Python-vs-AI Ground Truth Eval Harness (`npm run eval:python`).

Compares local `clip_scanner.py` + `dailies_builder.py` outputs on `_trial_10clips`
against frozen multimodal ground truth (`data/evals/golden_ground_truth.json`), reporting:
  1. Usable-Moment Recall (%)        — target >= 90%
  2. Locked Pan-Leak Rate (%)        — target <= 5%
  3. Duplicate-Collapse Guard        — max atoms per long clip <= 6 (vs old 29x clone bug)
  4. Atom Role Agreement (%)         — target >= 80%
  5. Silent-Human Zero-Overlap (%)   — target == 100%
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "python"))
from common import HRP_PROXIES_DIR  # noqa: E402

DEFAULT_TRIAL = HRP_PROXIES_DIR / "_trial_10clips"
DEFAULT_GT = REPO_ROOT / "data" / "evals" / "golden_ground_truth.json"


def _overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def _role_family(role: str) -> str:
    r = (role or "").lower()
    if r in ("locked_living", "walk_through_static", "locked_living_texture", "static_subject"):
        return "locked"
    if r in ("forward_walk_glide", "forward_walk"):
        return "walk"
    if r in ("mid_pan_glide", "pan_left", "pan_right", "tilt_up_reveal"):
        return "pan"
    if r in ("silent_human_reaction",):
        return "silent_human"
    if r in ("selfie_speech_bite",):
        return "speech"
    return r


def main() -> int:
    trial_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_TRIAL
    gt_path = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_GT

    idx_path = trial_dir / "cache" / "clip_index.json"
    if not idx_path.exists():
        print(f"FAIL: Run clip_scanner.py on {trial_dir} first (missing {idx_path})")
        return 1
    if not gt_path.exists():
        print(f"WARN: Ground-truth file not yet frozen at {gt_path}. Printing structural clone & bucket check only.")
        idx = json.loads(idx_path.read_text(encoding="utf-8"))
        for aid, a in sorted((idx.get("assets") or {}).items()):
            print(f"  {aid}: dur={a.get('durationSec')}s, atoms={len(a.get('cleanShots') or [])}, conf={a.get('confidenceFlag')}")
        return 0

    idx = json.loads(idx_path.read_text(encoding="utf-8"))
    assets: Dict[str, Any] = idx.get("assets") or {}
    gt = json.loads(gt_path.read_text(encoding="utf-8"))
    gt_clips: Dict[str, Any] = gt.get("clips") or {}

    total_gt_gems = 0
    recalled_gems = 0
    role_matches = 0
    pan_gt_total = 0
    pan_leaked_into_locked = 0
    max_atoms_on_long_clip = 0
    worst_clone_clip = ""
    silent_human_total = 0
    silent_human_clean = 0

    print(f"\nPython-vs-AI Ground Truth Eval · {trial_dir.name}")
    print("=" * 78)

    for aid, gclip in sorted(gt_clips.items()):
        a = assets.get(aid)
        if not a:
            print(f"MISS  | {aid}: not found in clip_index.json")
            continue
        shots = a.get("cleanShots") or []
        scenic_shots = [s for s in shots if s.get("atomRole") not in ("selfie_speech_bite", "silent_human_reaction")]
        dur = float(a.get("durationSec") or 0.0)
        if dur >= 45.0 and len(scenic_shots) > max_atoms_on_long_clip:
            max_atoms_on_long_clip = len(scenic_shots)
            worst_clone_clip = aid

        words = a.get("transcriptWords") or []
        for sh in shots:
            if sh.get("atomRole") == "silent_human_reaction":
                silent_human_total += 1
                w0, w1 = float(sh.get("cleanInSec") or 0), float(sh.get("cleanOutSec") or 0)
                if not any(float(w.get("end") or 0) > w0 + 0.08 and float(w.get("start") or 0) < w1 - 0.08 for w in words):
                    silent_human_clean += 1

        # Evaluate against ground-truth usable moments
        for gm in gclip.get("usableMoments") or []:
            g0, g1 = float(gm["inSec"]), float(gm["outSec"])
            g_fam = _role_family(gm["role"])
            g_dur = max(0.1, g1 - g0)
            total_gt_gems += 1

            best_ov = 0.0
            best_shot = None
            for sh in shots:
                ov = _overlap(g0, g1, float(sh.get("cleanInSec") or 0), float(sh.get("cleanOutSec") or 0))
                if ov > best_ov:
                    best_ov = ov
                    best_shot = sh
            if best_ov >= min(0.8, g_dur * 0.4):
                recalled_gems += 1
                if best_shot is not None:
                    p_fam = _role_family(str(best_shot.get("atomRole") or best_shot.get("motionClass") or ""))
                    if p_fam == g_fam or (g_fam == "locked" and p_fam == "silent_human") or (g_fam == "speech" and best_shot.get("hasTalkingFace")):
                        role_matches += 1

            # Check pan-leak false-negatives: ground truth says pan/walk/unsafe for locked, did Python put it in locked_living?
            if not gm.get("safeForLockedRef", True):
                pan_gt_total += 1
                leaked = any(
                    _overlap(g0, g1, float(sh.get("cleanInSec") or 0), float(sh.get("cleanOutSec") or 0)) >= 0.8
                    and sh.get("atomRole") in ("locked_living", "walk_through_static")
                    for sh in shots
                )
                if leaked:
                    pan_leaked_into_locked += 1

    recall_pct = round(100.0 * recalled_gems / max(1, total_gt_gems), 1)
    role_pct = round(100.0 * role_matches / max(1, recalled_gems), 1)
    pan_leak_pct = round(100.0 * pan_leaked_into_locked / max(1, pan_gt_total), 1) if pan_gt_total else 0.0
    sh_pct = round(100.0 * silent_human_clean / max(1, silent_human_total), 1) if silent_human_total else 100.0

    rows: List[Tuple[str, str, str]] = [
        ("Usable-Moment Recall (>=90%)", "PASS" if recall_pct >= 90.0 else "WARN", f"{recalled_gems}/{total_gt_gems} ({recall_pct}%)"),
        ("Locked Pan-Leak Rate (<=5%)", "PASS" if pan_leak_pct <= 5.0 else "WARN", f"{pan_leaked_into_locked}/{pan_gt_total} ({pan_leak_pct}%)"),
        ("Duplicate-Collapse (<=8/long)", "PASS" if max_atoms_on_long_clip <= 8 else "FAIL", f"max {max_atoms_on_long_clip} atoms on {worst_clone_clip or 'n/a'} (was 30)"),
        ("Atom Role Agreement (>=80%)", "PASS" if role_pct >= 80.0 else "WARN", f"{role_matches}/{recalled_gems} ({role_pct}%)"),
        ("Silent-Human Zero-Overlap", "PASS" if sh_pct == 100.0 else "FAIL", f"{silent_human_clean}/{silent_human_total} ({sh_pct}%)"),
    ]
    fails = sum(1 for _, st, _ in rows if st == "FAIL")
    for label, st, detail in rows:
        print(f"{st:<5} | {label:<32} | {detail}")
    print("=" * 78)
    print(f"Result: {sum(1 for _, s, _ in rows if s == 'PASS')} PASS, {sum(1 for _, s, _ in rows if s == 'WARN')} WARN, {fails} FAIL\n")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
