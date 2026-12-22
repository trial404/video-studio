#!/usr/bin/env python3
"""
Pure, deterministic heuristics for Stage-A M1 media indexing (`clip_scanner.py`).

Covers:
  1. Whisper phantom stock-island & n-gram repetition-loop filtering (`filter_whisper_words`)
  2. Frame visual metrics + structural horizon/edge analysis (`frame_visual_metrics`)
  3. Accidental ground-plane, dark/blocked lens, whiteout & extreme-shake tagging (`classify_ground_or_junk_shot`)
  4. Deterministic shot-scale inference (`infer_shot_scale`)
  5. Adjacent micro-atom merging & scenic sub-atom capping (`merge_and_cap_clean_shots`)
"""
from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

_STOCK_PHANTOM_TOKENS = {
    "thank", "you", "thanks", "for", "watching", "bye",
    "subtitles", "by", "amara", "org", "subscribe",
}


def _norm_tok(raw: str) -> str:
    return re.sub(r"[^a-z0-9']+", "", raw.strip().lower())


def filter_whisper_words(words: List[Dict[str, Any]], duration_sec: float) -> List[Dict[str, Any]]:
    """Strip Whisper stock silence hallucinations and n-gram decoding loops."""
    if not words:
        return []
    cleaned = [w for w in words if _norm_tok(str(w.get("word") or ""))]
    if not cleaned:
        return []

    # 1. Group by >= 3.5s silence gaps and prune isolated stock-hallucination islands (e.g. "Thank you." on 90s tripod)
    clusters: List[List[Dict[str, Any]]] = [[cleaned[0]]]
    for w in cleaned[1:]:
        prev_end = float(clusters[-1][-1].get("end") or 0.0)
        cur_start = float(w.get("start") or 0.0)
        if cur_start - prev_end >= 3.5:
            clusters.append([w])
        else:
            clusters[-1].append(w)

    kept: List[Dict[str, Any]] = []
    for idx, cl in enumerate(clusters):
        toks = [_norm_tok(str(w.get("word") or "")) for w in cl]
        cl_start = float(cl[0].get("start") or 0.0)
        cl_end = float(cl[-1].get("end") or cl_start)
        gap_before = cl_start if idx == 0 else cl_start - float(clusters[idx - 1][-1].get("end") or 0.0)
        gap_after = (
            max(0.0, duration_sec - cl_end)
            if idx == len(clusters) - 1
            else float(clusters[idx + 1][0].get("start") or 0.0) - cl_end
        )
        is_stock_only = len(toks) <= 4 and all(t in _STOCK_PHANTOM_TOKENS for t in toks)
        isolated_island = gap_before >= 3.5 and gap_after >= 3.5
        stretched_single = len(clusters) == 1 and (cl_end - cl_start) / max(1, len(toks)) >= 1.45
        if is_stock_only and (isolated_island or stretched_single):
            continue
        kept.extend(cl)

    if not kept:
        return []

    tokens = [_norm_tok(str(w.get("word") or "")) for w in kept]
    n_tok = len(tokens)

    # 2. Consecutive 1-gram loop (>= 5)
    run = 1
    for a, b in zip(tokens, tokens[1:]):
        run = run + 1 if a == b else 1
        if run >= 5:
            return []

    # 3. Repeated n-gram phrase loop (e.g. 4x "And I'm just going to...")
    if n_tok >= 9:
        for n in (2, 3, 4, 5, 6):
            if n_tok < n * 3:
                continue
            counts: Dict[Tuple[str, ...], int] = {}
            for i in range(n_tok - n + 1):
                ng = tuple(tokens[i : i + n])
                counts[ng] = counts.get(ng, 0) + 1
            top_reps = max(counts.values(), default=0)
            if top_reps >= 3 and (top_reps * n) / float(n_tok) >= 0.55:
                return []

    # 4. Collapsed <=20ms timestamp degeneracy + low vocabulary diversity
    if n_tok >= 8:
        zero_dur = sum(1 for w in kept if (float(w.get("end") or 0.0) - float(w.get("start") or 0.0)) <= 0.02)
        unique_ratio = len(set(tokens)) / float(n_tok)
        if unique_ratio < 0.24 or (unique_ratio <= 0.36 and (zero_dur / float(n_tok)) >= 0.40):
            return []

    return kept


def frame_visual_metrics(bgr: np.ndarray) -> Dict[str, Any]:
    """Compute YCrCb skin ratio, salience centroid, brightness, sharpness, and ground-plane cues."""
    h, w = bgr.shape[:2]
    small = cv2.resize(bgr, (160, max(90, int(round(160 * h / max(1, w))))), interpolation=cv2.INTER_AREA)
    sh, sw = small.shape[:2]
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)

    third_h = max(1, sh // 3)
    top_luma = float(np.mean(gray[:third_h, :]))
    bot_luma = float(np.mean(gray[sh - third_h :, :]))
    if top_luma < 95.0:
        top_bright = "dark"
    elif top_luma > 175.0:
        top_bright = "bright_fog_sky"
    else:
        top_bright = "medium"

    ycrcb = cv2.cvtColor(small, cv2.COLOR_BGR2YCrCb)
    roi = ycrcb[int(sh * 0.12) : int(sh * 0.72), int(sw * 0.18) : int(sw * 0.82)]
    skin_mask = (
        (roi[..., 0] > 55)
        & (roi[..., 1] >= 133)
        & (roi[..., 1] <= 173)
        & (roi[..., 2] >= 77)
        & (roi[..., 2] <= 127)
    )
    skin_ratio = float(np.mean(skin_mask)) if skin_mask.size else 0.0

    raw_edges = cv2.Canny(gray, 55, 145).astype(np.float32)
    center_e = float(np.sum(raw_edges[int(sh * 0.22) : int(sh * 0.78), int(sw * 0.22) : int(sw * 0.78)]))
    all_e = float(np.sum(raw_edges))
    edge_center_ratio = center_e / max(1.0, all_e)

    edges = raw_edges.copy()
    edges[: int(sh * 0.12), :] *= 0.25
    edges[int(sh * 0.86) :, :] *= 0.25
    total_e = float(np.sum(edges))
    if total_e > 100.0:
        ys, xs = np.indices((sh, sw), dtype=np.float32)
        fx = float(np.sum(xs * edges) / total_e) / max(1.0, float(sw))
        fy = float(np.sum(ys * edges) / total_e) / max(1.0, float(sh))
    else:
        fx, fy = 0.5, 0.45
    fx = round(min(0.85, max(0.15, fx)), 3)
    fy = round(min(0.80, max(0.20, fy)), 3)

    upper_blur = cv2.GaussianBlur(gray[: max(2, sh // 2), :], (7, 7), 1.5)
    upper_edges = cv2.Canny(upper_blur, 55, 145)
    lines = cv2.HoughLinesP(
        upper_edges, 1, math.pi / 180.0, threshold=42, minLineLength=max(36, int(sw * 0.40)), maxLineGap=6
    )
    upper_struct_lines = 0
    if lines is not None:
        for ln in lines:
            x1, y1, x2, y2 = np.asarray(ln).reshape(-1)[:4]
            ang = abs(math.degrees(math.atan2(y2 - y1, x2 - x1)))
            if ang <= 16.0 or ang >= 78.0:
                upper_struct_lines += 1

    sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    top_lap = float(cv2.Laplacian(gray[:third_h, :], cv2.CV_64F).var())
    bot_lap = float(cv2.Laplacian(gray[sh - third_h :, :], cv2.CV_64F).var())
    mean_luma = float(np.mean(gray))
    contrast = float(np.std(gray))
    sat = float(np.mean(hsv[..., 1]))

    ch, cw = max(8, int(sh * 0.20)), max(8, int(sw * 0.20))
    corner_occlusion = 0.0
    if mean_luma > 70.0:
        for y0, y1, x0, x1 in (
            (0, ch, 0, cw),
            (0, ch, sw - cw, sw),
            (sh - ch, sh, 0, cw),
            (sh - ch, sh, sw - cw, sw),
        ):
            cg = gray[y0:y1, x0:x1]
            ccr = ycrcb[y0:y1, x0:x1, 1]
            clap = float(cv2.Laplacian(cg, cv2.CV_64F).var())
            if clap < 30.0:
                occ = float(np.mean((cg < 34) | ((ccr >= 140) & (clap < 25.0))))
                if occ > corner_occlusion:
                    corner_occlusion = occ

    cinematic_score = round(
        min(
            100.0,
            max(
                0.0,
                (min(contrast, 70.0) / 70.0) * 40.0
                + (min(sharpness, 600.0) / 600.0) * 35.0
                + (min(sat, 120.0) / 120.0) * 25.0,
            ),
        ),
        1,
    )
    return {
        "skinRatio": round(skin_ratio, 4),
        "focalX": fx,
        "focalY": fy,
        "topThirdBrightness": top_bright,
        "cinematicScore": cinematic_score,
        "meanLuma": round(mean_luma, 2),
        "contrast": round(contrast, 2),
        "meanSat": round(sat, 2),
        "topBotLumaDiff": round(abs(top_luma - bot_luma), 2),
        "upperStructLines": upper_struct_lines,
        "topLapVar": round(top_lap, 1),
        "botLapVar": round(bot_lap, 1),
        "edgeCenterRatio": round(edge_center_ratio, 3),
        "cornerOcclusion": round(corner_occlusion, 3),
    }


def classify_ground_or_junk_shot(
    *,
    has_face: bool,
    mean_luma: float,
    contrast: float,
    mean_sat: float,
    top_bot_luma_diff: float,
    upper_struct_lines: int,
    top_lap_var: float,
    bot_lap_var: float,
    med_mag: float,
    med_top_mag: float,
    med_bot_mag: float,
    p90_jerk: float,
    quarantined_ratio: float,
    base_score: float,
    skin_ratio: float = 0.0,
    corner_occlusion: float = 0.0,
) -> Tuple[Optional[str], Optional[str], float]:
    """Return (visualTier, junkReason, adjustedCinematicScore) for deterministic junk shots."""
    _ = corner_occlusion  # Surfaced as WARN_CORNER_CHECK in verify_audit_slots.py
    if mean_luma < 22.0 and contrast < 16.0:
        return "SKIP_FILLER", "lens_blocked_or_dark", round(min(base_score, 18.0), 1)
    if mean_luma > 238.0 and contrast < 14.0:
        return "SKIP_FILLER", "blown_out_whiteout", round(min(base_score, 18.0), 1)
    if not has_face:
        tb_mag_ratio = med_top_mag / max(0.15, med_bot_mag)
        min_lap = min(top_lap_var, bot_lap_var)
        max_lap = max(1.0, max(top_lap_var, bot_lap_var))
        uniform_high_micro_texture = min_lap > 1200.0 and (min_lap / max_lap) >= 0.45
        moving_ground = (
            med_mag > 1.65
            and tb_mag_ratio > 0.74
            and (top_bot_luma_diff < 22.0 or (top_bot_luma_diff < 28.0 and top_lap_var > 900.0 and quarantined_ratio >= 0.35))
            and upper_struct_lines == 0
            and (p90_jerk >= 2.4 or quarantined_ratio >= 0.35 or mean_sat < 42.0)
        )
        flat_grey_ground = (
            upper_struct_lines == 0
            and top_bot_luma_diff < 13.0
            and mean_sat < 40.0
            and skin_ratio < 0.18
            and uniform_high_micro_texture
        )
        if moving_ground or flat_grey_ground:
            return "SKIP_FILLER", "accidental_ground_plane", round(min(base_score, 22.0), 1)
        if p90_jerk >= 9.5 and med_mag >= 11.0:
            return "SKIP_FILLER", "extreme_shake", round(min(base_score, 20.0), 1)
    return None, None, base_score


def infer_shot_scale(
    face_box: Optional[Dict[str, float]],
    w_mag: float,
    w_fg: float,
    is_walk: bool = False,
    edge_center_ratio: float = 0.0,
) -> str:
    """Deterministic shot-scale inference replacing round-robin modulo cycling."""
    face_area = (float(face_box.get("w") or 0.0) * float(face_box.get("h") or 0.0)) if face_box else 0.0
    if face_area >= 0.08 or (not face_box and not is_walk and w_mag < 0.55 and edge_center_ratio >= 0.62):
        return "tight_detail"
    if face_area >= 0.015 or w_fg > 2.6:
        return "medium_subject"
    if is_walk:
        return "pov_walk"
    return "wide_scale"


def _sample_cap(items: List[Dict[str, Any]], cap: int) -> List[Dict[str, Any]]:
    if len(items) <= cap:
        return items
    if cap <= 1:
        return [items[len(items) // 2]]
    idxs = sorted({int(round(k * (len(items) - 1) / float(cap - 1))) for k in range(cap)})
    return [items[i] for i in idxs[:cap]]


def merge_and_cap_clean_shots(clean_shots: List[Dict[str, Any]], max_scenic: int = 3) -> List[Dict[str, Any]]:
    """Merge adjacent identical non-speech micro-atoms (gap <= 0.35s, combined <= 8.0s) and cap per-role atoms."""
    if not clean_shots:
        return []
    ordered = sorted(clean_shots, key=lambda s: float(s.get("cleanInSec") or 0.0))
    merged: List[Dict[str, Any]] = [dict(ordered[0])]
    for nxt in ordered[1:]:
        cur = merged[-1]
        cur_role, nxt_role = cur.get("atomRole"), nxt.get("atomRole")
        non_speech = (
            not cur.get("hasTalkingFace") and not nxt.get("hasTalkingFace")
            and cur_role not in ("selfie_speech_bite", "silent_human_reaction")
            and nxt_role not in ("selfie_speech_bite", "silent_human_reaction")
        )
        gap = float(nxt.get("cleanInSec") or 0.0) - float(cur.get("cleanOutSec") or 0.0)
        comb_dur = float(nxt.get("cleanOutSec") or 0.0) - float(cur.get("cleanInSec") or 0.0)
        if non_speech and cur_role == nxt_role and cur.get("motionClass") == nxt.get("motionClass") and cur.get("visualTier") == nxt.get("visualTier") and gap <= 0.35 and comb_dur <= 8.0:
            cur["cleanOutSec"] = round(float(nxt["cleanOutSec"]), 2)
            if float(nxt.get("cinematicScore") or 0.0) > float(cur.get("cinematicScore") or 0.0):
                cur["visualPeakSec"], cur["cinematicScore"] = nxt["visualPeakSec"], nxt["cinematicScore"]
            cur["transients"] = list(cur.get("transients") or []) + [t for t in (nxt.get("transients") or []) if t not in (cur.get("transients") or [])]
            role_lbl = str(cur_role or cur.get("motionClass") or "shot").replace("_", " ")
            cur["description"] = f"{cur.get('assetId', '')} · {role_lbl} ({cur['cleanInSec']:.1f}s–{cur['cleanOutSec']:.1f}s)"
        else:
            merged.append(dict(nxt))

    speech = _sample_cap([s for s in merged if s.get("atomRole") == "selfie_speech_bite"], 2)
    human = _sample_cap([s for s in merged if s.get("atomRole") == "silent_human_reaction"], 1 if speech else 2)
    scenic_cap = 1 if speech else (min(max_scenic, 2) if human else max_scenic)
    raw_scenic = [s for s in merged if s.get("atomRole") not in ("selfie_speech_bite", "silent_human_reaction")]
    non_filler_scenic = [s for s in raw_scenic if s.get("visualTier") != "SKIP_FILLER"]
    scenic = _sample_cap(non_filler_scenic if non_filler_scenic else raw_scenic, scenic_cap)
    return sorted(speech + human + scenic, key=lambda s: float(s.get("cleanInSec") or 0.0))
