#!/usr/bin/env python3
"""Local native-FPS physics/occlusion/phoneme verifier & 6-frame contact-strip renderer."""
from __future__ import annotations

import json, math, re, subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional
import cv2
import numpy as np

from clip_heuristics import classify_ground_or_junk_shot, frame_visual_metrics
from common import REFERENCE_VAULT_DIR, build_cli_parser, emit_error, emit_result, parse_json_args

TILE_W, TILE_H, BANNER_H = 216, 384, 34


def _round_ms(sec: float) -> int:
    return int(math.floor(float(sec) * 1000.0 + 0.5))


def fnv1a_hex(canonical: str) -> str:
    h = 0x811C9DC5
    for ch in canonical:
        h ^= ord(ch) & 0xFF
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


def compute_ref_slots_hash(ref_id: str, slots: List[Dict[str, Any]]) -> str:
    ordered = sorted(slots, key=lambda s: int(s["slotIndex"]))
    parts: List[str] = []
    for s in ordered:
        sidx = int(s["slotIndex"])
        if s.get("unfilled") or not str(s.get("assetId") or "").strip():
            parts.append(f"{sidx}:BLANK:0:0")
            continue
        base = f"{sidx}:{s['assetId']}:{_round_ms(s.get('sourceInSec') or 0.0)}:{_round_ms(s.get('sourceOutSec') or 0.0)}"
        rate = s.get("playbackRate")
        if rate is not None and abs(float(rate) - 1.0) > 0.005:
            base += f"@{int(round(float(rate) * 100))}"
        parts.append(base)
    return fnv1a_hex(f"{ref_id}|{';'.join(parts)}")


def compute_live_quotes_hash(quotes: List[Dict[str, Any]]) -> str:
    ordered = sorted(quotes, key=lambda q: (str(q["storyId"]), str(q["assetId"]), float(q["inSec"])))
    body = ";".join(
        f"{q['storyId']}:{q['assetId']}:{_round_ms(q['inSec'])}:{_round_ms(q['outSec'])}"
        for q in ordered
    )
    return fnv1a_hex(f"quotes|{body}")


def _load_clip_index(day_folder: Path, cache: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    key = str(day_folder.resolve())
    if key not in cache:
        p = day_folder / "cache" / "clip_index.json"
        cache[key] = json.loads(p.read_text(encoding="utf-8")) if p.is_file() else {}
    return cache[key]


def _sample_timestamps(in_s: float, out_s: float, count: int = 6) -> List[float]:
    span = max(0.04, out_s - in_s)
    eps, edge = min(0.02, span * 0.05), min(0.20, span * 0.18)
    if count == 4:
        raw = [in_s + eps, in_s + span * 0.34, in_s + span * 0.67, out_s - eps]
    else:
        raw = [in_s + eps, in_s + edge, in_s + span * 0.35, in_s + span * 0.65, out_s - edge, out_s - eps]
    return [round(min(out_s, max(in_s, t)), 3) for t in raw]


def _fit_tile(frame: Optional[np.ndarray], ts: float, label_prefix: str = "t=", border_bgr: Optional[tuple] = None) -> np.ndarray:
    tile = np.zeros((TILE_H, TILE_W, 3), dtype=np.uint8)
    if frame is None or frame.size == 0:
        cv2.putText(tile, "MISSING", (40, TILE_H // 2), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (80, 80, 255), 2)
    else:
        fh, fw = frame.shape[:2]
        scale = min(TILE_W / max(1, fw), TILE_H / max(1, fh))
        nw, nh = max(1, int(round(fw * scale))), max(1, int(round(fh * scale)))
        y0, x0 = (TILE_H - nh) // 2, (TILE_W - nw) // 2
        tile[y0 : y0 + nh, x0 : x0 + nw] = cv2.resize(frame, (nw, nh), interpolation=cv2.INTER_AREA)
    if border_bgr is not None:
        cv2.rectangle(tile, (0, 0), (TILE_W - 1, TILE_H - 1), border_bgr, 3)
    cv2.rectangle(tile, (0, TILE_H - 22), (TILE_W, TILE_H), (15, 15, 18), -1)
    cv2.putText(tile, f"{label_prefix}{ts:05.2f}s", (8, TILE_H - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (240, 240, 240), 1, cv2.LINE_AA)
    return tile


def _blank_tile(text: str, sub: str = "") -> np.ndarray:
    tile = np.full((TILE_H, TILE_W, 3), (26, 22, 34), dtype=np.uint8)
    cv2.rectangle(tile, (2, 2), (TILE_W - 3, TILE_H - 3), (95, 72, 180), 2)
    cv2.putText(tile, text[:18], (16, TILE_H // 2 - 12), cv2.FONT_HERSHEY_SIMPLEX, 0.56, (180, 170, 255), 2, cv2.LINE_AA)
    if sub:
        cv2.putText(tile, sub[:26], (12, TILE_H // 2 + 16), cv2.FONT_HERSHEY_SIMPLEX, 0.38, (190, 190, 205), 1, cv2.LINE_AA)
    return tile


def _load_ref_context(ref_id: str) -> Dict[str, Any]:
    card_dir = REFERENCE_VAULT_DIR / "cards" / ref_id
    ref_json = card_dir / "ref.json"
    if not ref_json.is_file():
        return {}
    try:
        card = json.loads(ref_json.read_text(encoding="utf-8"))
        ex = Path(str((card.get("files") or {}).get("excerptProxyPath") or (card_dir / "excerpt_proxy.mp4")))
        if not ex.is_file():
            ex = card_dir / "excerpt_proxy.mp4"
        return {
            "card": card,
            "videoPath": ex if ex.is_file() else None,
            "cuts": list((card.get("telemetry") or {}).get("cuts") or []),
            "slotSpecs": {int(s["slotIndex"]): s for s in (card.get("slotSpecs") or []) if "slotIndex" in s},
            "rotation": int((card.get("telemetry") or {}).get("rotation") or 0),
        }
    except Exception:
        return {}


def _rotate_frame(fr: Optional[np.ndarray], rot: int) -> Optional[np.ndarray]:
    if fr is None or not rot:
        return fr
    if rot == 90:
        return cv2.rotate(fr, cv2.ROTATE_90_CLOCKWISE)
    if rot == 180:
        return cv2.rotate(fr, cv2.ROTATE_180)
    if rot == 270:
        return cv2.rotate(fr, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return fr


def _render_row(banner_text: str, status: str, tiles: List[np.ndarray], split_after: int = 0) -> np.ndarray:
    row = np.zeros((BANNER_H + TILE_H, TILE_W * 6, 3), dtype=np.uint8)
    row[:BANNER_H, :] = (
        (28, 92, 42) if status == "PASS"
        else ((78, 56, 128) if status == "BLANK" else ((24, 118, 178) if status == "WARN" else (32, 32, 165)))
    )
    cv2.putText(row, banner_text[:156], (10, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.46, (255, 255, 255), 1, cv2.LINE_AA)
    for i, t in enumerate(tiles[:6]):
        row[BANNER_H:, i * TILE_W : (i + 1) * TILE_W] = t
    if 0 < split_after < 6:
        x = split_after * TILE_W
        cv2.line(row, (x, BANNER_H), (x, BANNER_H + TILE_H), (0, 196, 255), 4)
    return row


def _read_frames_at(cap: cv2.VideoCapture, fps: float, times: List[float]) -> List[Optional[np.ndarray]]:
    out: List[Optional[np.ndarray]] = []
    for t in times:
        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, int(round(t * fps))))
        ok, fr = cap.read()
        out.append(fr if ok else None)
    return out


def _analyze_window_flow(cap: cv2.VideoCapture, fps: float, in_s: float, out_s: float) -> Dict[str, float]:
    step = max(1, int(round(fps / 15.0)))
    f0, f1 = max(0, int(math.floor(in_s * fps))), max(1, int(math.ceil(out_s * fps)))
    cap.set(cv2.CAP_PROP_POS_FRAMES, f0)
    prev_gray: Optional[np.ndarray] = None
    dxs, dys, mags, top_mags, bot_mags = [], [], [], [], []
    fi = f0
    while fi <= f1:
        if (fi - f0) % step != 0:
            if not cap.grab():
                break
            fi += 1
            continue
        ok, fr = cap.read()
        if not ok:
            break
        gray = cv2.cvtColor(cv2.resize(fr, (160, 288), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        if prev_gray is not None:
            flow = cv2.calcOpticalFlowFarneback(prev_gray, gray, None, 0.5, 2, 11, 2, 5, 1.1, 0)
            fmag = np.sqrt(flow[..., 0] ** 2 + flow[..., 1] ** 2)
            dxs.append(float(np.median(flow[..., 0])))
            dys.append(float(np.median(flow[..., 1])))
            mags.append(float(np.mean(fmag)))
            top_mags.append(float(np.mean(fmag[:96, :])))
            bot_mags.append(float(np.mean(fmag[192:, :])))
        prev_gray, fi = gray, fi + 1
    jerks = [abs(mags[i] - mags[i - 1]) for i in range(1, len(mags))]
    return {
        "medMag": round(float(np.median(mags)), 3) if mags else 0.0,
        "medDx": round(float(np.median(dxs)), 3) if dxs else 0.0,
        "medDy": round(float(np.median(dys)), 3) if dys else 0.0,
        "medTopMag": round(float(np.median(top_mags)), 3) if top_mags else 0.0,
        "medBotMag": round(float(np.median(bot_mags)), 3) if bot_mags else 0.0,
        "maxJerk": round(max(jerks), 3) if jerks else 0.0,
        "p90Jerk": round(float(np.percentile(jerks, 90)), 3) if jerks else 0.0,
    }


def verify_ref_slots(day_folder: Path, ref_id: str, slots: List[Dict[str, Any]], idx_cache: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    out_dir = day_folder / "cache" / "audit_verify"
    out_dir.mkdir(parents=True, exist_ok=True)
    ordered = sorted(slots, key=lambda s: int(s["slotIndex"]))
    reports: List[Dict[str, Any]] = []
    rows: List[np.ndarray] = []

    ref_ctx = _load_ref_context(ref_id)
    ref_cap = cv2.VideoCapture(str(ref_ctx["videoPath"])) if ref_ctx.get("videoPath") else None
    ref_fps = float(ref_cap.get(cv2.CAP_PROP_FPS) or 30.0) if ref_cap is not None and ref_cap.isOpened() else 30.0
    paired_ref = bool(ref_cap is not None and ref_cap.isOpened() and ref_ctx.get("cuts"))

    for sl in ordered:
        sidx = int(sl["slotIndex"])
        is_blank = bool(sl.get("unfilled")) or not str(sl.get("assetId") or "").strip()
        aid = "" if is_blank else str(sl["assetId"])
        in_s = 0.0 if is_blank else float(sl.get("sourceInSec") or 0.0)
        out_s = 0.0 if is_blank else float(sl.get("sourceOutSec") or 0.0)
        rate = 1.0 if is_blank else float(sl.get("playbackRate") or 1.0)
        req_dur = float(sl.get("durationSec") or ((out_s - in_s) / max(0.25, rate)) or 1.0)
        req_src_dur = req_dur * rate
        ref_spec = (ref_ctx.get("slotSpecs") or {}).get(sidx) or {}
        role_lbl = str(sl.get("roleLabel") or ref_spec.get("visualIntent") or "")
        exp_motion = str(sl.get("expectedMotion") or "")

        ref_tiles: List[np.ndarray] = []
        if paired_ref and ref_cap is not None:
            cuts = ref_ctx["cuts"]
            rcut = cuts[sidx] if 0 <= sidx < len(cuts) else None
            if rcut is not None:
                r0 = float(rcut.get("relSec") or 0.0)
                rdur = max(0.08, float(rcut.get("shotDurSec") or req_dur))
                rtimes = [round(r0 + min(0.15, rdur * 0.2), 3), round(r0 + rdur * 0.6, 3)]
                rframes = [_rotate_frame(fr, ref_ctx.get("rotation", 0)) for fr in _read_frames_at(ref_cap, ref_fps, rtimes)]
                ref_tiles = [_fit_tile(fr, ts, label_prefix="REF ", border_bgr=(215, 130, 255)) for fr, ts in zip(rframes, rtimes)]
            else:
                ref_tiles = [_blank_tile("REF N/A"), _blank_tile("REF N/A")]

        cand_count = 4 if paired_ref else 6
        errors, warnings, flow_stats, max_occ = [], [], {}, 0.0

        if is_blank:
            why_blank = str(sl.get("whyLeftBlank") or sl.get("reason") or "Needs manual/cross-day fill")
            cand_tiles = [_blank_tile("BLANK SLOT", why_blank if k == 0 else "") for k in range(cand_count)]
            banner = f"Slot #{sidx} | BLANK | {role_lbl[:55] or 'slot'} | {why_blank[:55]}"
            rows.append(_render_row(banner, "BLANK", ref_tiles + cand_tiles, split_after=2 if paired_ref else 0))
            reports.append({
                "slotIndex": sidx, "assetId": "", "unfilled": True, "sourceInSec": 0.0, "sourceOutSec": 0.0,
                "status": "BLANK", "errors": [], "warnings": [], "flow": {}, "maxCornerOcclusion": 0.0,
            })
            continue

        src_day = Path(str(sl.get("sourceDayFolder") or day_folder))
        asset = (_load_clip_index(src_day, idx_cache).get("assets") or {}).get(aid) or {}
        proxy_p = Path(str(sl.get("proxyPath") or asset.get("proxyPath") or (src_day / f"{aid}.mp4")))
        times = _sample_timestamps(in_s, max(in_s + 0.04, out_s), count=cand_count)
        frames: List[Optional[np.ndarray]] = [None] * cand_count

        if not proxy_p.is_file():
            errors.append("MISSING_PROXY")
        else:
            cap = cv2.VideoCapture(str(proxy_p))
            fps = float(cap.get(cv2.CAP_PROP_FPS) or asset.get("sourceFps") or 30.0)
            dur_s = float(asset.get("durationSec") or (int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0) / max(1.0, fps)))
            if in_s < 0.0 or out_s > dur_s + 0.05 or (out_s - in_s) < max(0.15, req_src_dur - 0.05):
                errors.append("HANDLE_OVERRUN")
            if rate < 0.99:
                native_fps = float(asset.get("nativeFps") or asset.get("sourceFps") or 0.0)
                if native_fps < 48.0:
                    errors.append(f"SLOWMO_REQUIRES_60FPS_NATIVE(nativeFps={native_fps:.1f})")
                has_speech_in_win = any(
                    float(w.get("end") or 0.0) > in_s and float(w.get("start") or 0.0) < out_s
                    for w in (asset.get("transcriptWords") or [])
                )
                if bool(asset.get("hasTalkingFace")) or has_speech_in_win:
                    errors.append("SLOWMO_FORBIDDEN_ON_TALKING")
            for qz in asset.get("quarantinedZones") or []:
                if min(out_s, float(qz.get("endSec") or 0.0)) - max(in_s, float(qz.get("startSec") or 0.0)) > 0.08:
                    errors.append(f"QUARANTINE_OVERLAP:{qz.get('reason', 'zone')}")
                    break
            flow_stats = _analyze_window_flow(cap, fps, max(0.0, in_s), min(dur_s, max(in_s + 0.05, out_s)))
            is_locked = exp_motion == "locked_living" or any(k in role_lbl.lower() for k in ("locked", "tripod", "stillness"))
            if is_locked and (flow_stats["medMag"] > 0.95 or abs(flow_stats["medDx"]) > 1.15 or abs(flow_stats["medDy"]) > 1.15):
                errors.append("LOCKED_SLOT_MOTION_LEAK")
            elif not is_locked and (flow_stats["maxJerk"] > 7.2 or flow_stats["p90Jerk"] > 4.5):
                warnings.append(f"WARN_BORDERLINE_JERK(max={flow_stats['maxJerk']},p90={flow_stats['p90Jerk']})")

            frames = _read_frames_at(cap, fps, times)
            cap.release()
            q_dur = sum(max(0.0, float(z.get("endSec") or 0.0) - float(z.get("startSec") or 0.0)) for z in (asset.get("quarantinedZones") or []))
            q_ratio = q_dur / max(0.5, dur_s)
            junk_hits: List[str] = []
            for fr in frames:
                if fr is None:
                    continue
                m = frame_visual_metrics(fr)
                max_occ = max(max_occ, float(m.get("cornerOcclusion", 0.0)))
                tier, jreason, _ = classify_ground_or_junk_shot(
                    has_face=bool(asset.get("hasTalkingFace")), mean_luma=float(m["meanLuma"]),
                    contrast=float(m["contrast"]), mean_sat=float(m["meanSat"]),
                    top_bot_luma_diff=float(m["topBotLumaDiff"]), upper_struct_lines=int(m["upperStructLines"]),
                    top_lap_var=float(m["topLapVar"]), bot_lap_var=float(m["botLapVar"]),
                    med_mag=flow_stats["medMag"], med_top_mag=flow_stats["medTopMag"], med_bot_mag=flow_stats["medBotMag"],
                    p90_jerk=flow_stats["p90Jerk"], quarantined_ratio=q_ratio,
                    base_score=float(m["cinematicScore"]), skin_ratio=float(m["skinRatio"]),
                    corner_occlusion=float(m.get("cornerOcclusion", 0.0)),
                )
                if tier == "SKIP_FILLER" and jreason and jreason not in junk_hits:
                    junk_hits.append(jreason)
            errors.extend(f"SKIP_FILLER:{j}" for j in junk_hits)
            if max_occ >= 0.55:
                warnings.append(f"WARN_CORNER_CHECK(occ={max_occ:.2f})")

        status = "FAIL" if errors else ("WARN" if warnings else "PASS")
        rate_tag = f" @{rate:.2f}x" if abs(rate - 1.0) > 0.005 else ""
        banner = f"Slot #{sidx} | {aid} {in_s:.2f}-{out_s:.2f}s{rate_tag} | {role_lbl[:48] or exp_motion or 'slot'} | {status}: {', '.join(errors + warnings) or 'OK'}"
        cand_tiles = [_fit_tile(fr, ts) for fr, ts in zip(frames, times)]
        rows.append(_render_row(banner, status, ref_tiles + cand_tiles, split_after=2 if paired_ref else 0))
        reports.append({
            "slotIndex": sidx, "assetId": aid, "sourceInSec": in_s, "sourceOutSec": out_s,
            "playbackRate": round(rate, 3), "nativeFps": asset.get("nativeFps"),
            "status": status, "errors": errors, "warnings": warnings,
            "flow": flow_stats, "maxCornerOcclusion": round(max_occ, 3),
        })

    if ref_cap is not None:
        ref_cap.release()

    strip_path = out_dir / f"{ref_id}_verify.jpg"
    canvas = np.vstack(rows) if rows else np.zeros((BANNER_H + TILE_H, TILE_W * 6, 3), dtype=np.uint8)
    cv2.imwrite(str(strip_path), canvas, [int(cv2.IMWRITE_JPEG_QUALITY), 86])
    payload = {
        "schemaVersion": 1, "refId": ref_id,
        "verifiedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "slotsHash": compute_ref_slots_hash(ref_id, ordered), "stripPath": str(strip_path),
        "physicsPass": all(len(r["errors"]) == 0 for r in reports) and len(reports) > 0,
        "warningCount": sum(len(r["warnings"]) for r in reports),
        "pairedRefFrames": paired_ref,
        "slotReports": reports,
    }
    (out_dir / f"{ref_id}_verify.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


def verify_speech_items(day_folder: Path, yaps: List[Dict[str, Any]], quotes: List[Dict[str, Any]], extract_wav: bool, idx_cache: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    out_dir = day_folder / "cache" / "audit_verify"
    out_dir.mkdir(parents=True, exist_ok=True)
    idx = _load_clip_index(day_folder, idx_cache)
    assets = idx.get("assets") or {}
    yap_lookup: Dict[str, Dict[str, Any]] = {}
    for y in idx.get("yapCandidates") or []:
        yap_lookup[str(y.get("yapId"))] = y
    for aid, a in assets.items():
        for yi, y in enumerate(a.get("yapCandidates") or []):
            yap_lookup[str(y.get("yapId") or f"{aid}_y{yi+1:02d}")] = {**y, "assetId": aid}
            yap_lookup[f"{aid}_yap_{yi+1:02d}"] = {**y, "assetId": aid}

    entries: List[Dict[str, Any]] = []
    for y in yaps:
        yid = str(y.get("yapId") or "")
        yc = yap_lookup.get(yid) or yap_lookup.get(yid.replace("_yap_", "_y")) or {}
        aid = str(y.get("assetId") or yc.get("assetId") or "")
        asset_dur = float((assets.get(aid) or {}).get("durationSec") or 0.0)
        in_s = float(y["inSec"]) if y.get("inSec") is not None else float(yc.get("inSec") if yc.get("inSec") is not None else 0.0)
        out_s = float(y["outSec"]) if y.get("outSec") is not None else float(yc.get("outSec") if yc.get("outSec") is not None else asset_dur)
        entries.append({"kind": "yap", "id": yid or aid, "assetId": aid, "inSec": in_s, "outSec": out_s, "text": str(y.get("hookLine") or yc.get("transcript") or "")})
    for q in quotes:
        entries.append({"kind": "quote", "id": str(q["storyId"]), "assetId": str(q["assetId"]), "inSec": float(q["inSec"]), "outSec": float(q["outSec"]), "text": str(q.get("quote") or "")})

    rows: List[np.ndarray] = []
    item_reports: List[Dict[str, Any]] = []
    for item in entries:
        aid, in_s, out_s = item["assetId"], item["inSec"], item["outSec"]
        asset = assets.get(aid) or {}
        proxy_p = Path(str(asset.get("proxyPath") or (day_folder / f"{aid}.mp4")))
        errors, warnings, head_ms, tail_ms, wav_path = [], [], None, None, None
        times = _sample_timestamps(in_s, max(in_s + 0.04, out_s))
        frames: List[Optional[np.ndarray]] = [None] * 6

        if not proxy_p.is_file():
            errors.append("MISSING_PROXY")
        else:
            cap = cv2.VideoCapture(str(proxy_p))
            fps = float(cap.get(cv2.CAP_PROP_FPS) or asset.get("sourceFps") or 30.0)
            dur_s = float(asset.get("durationSec") or (int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0) / max(1.0, fps)))
            if in_s < 0.0 or out_s > dur_s + 0.05 or out_s <= in_s + 0.15:
                errors.append("HANDLE_OVERRUN")
            words = asset.get("transcriptWords") or []
            for w in words:
                ws, we = float(w.get("start") or 0.0), float(w.get("end") or 0.0)
                if (ws + 0.03) < in_s < (we - 0.03):
                    errors.append(f"MID_WORD_PHONEME_CLIP:in({w.get('word', '')})")
                    break
                if (ws + 0.03) < out_s < (we - 0.03):
                    errors.append(f"MID_WORD_PHONEME_CLIP:out({w.get('word', '')})")
                    break
            prev_ends = [float(w.get("end") or 0.0) for w in words if float(w.get("end") or 0.0) <= in_s + 0.03]
            next_starts = [float(w.get("start") or 0.0) for w in words if float(w.get("start") or 0.0) >= out_s - 0.03]
            if prev_ends:
                head_ms = int(round(max(0.0, in_s - max(prev_ends)) * 1000))
                if head_ms < 80:
                    warnings.append(f"TIGHT_BREATH_MARGIN:head={head_ms}ms")
            if next_starts:
                tail_ms = int(round(max(0.0, min(next_starts) - out_s) * 1000))
                if tail_ms < 80:
                    warnings.append(f"TIGHT_BREATH_MARGIN:tail={tail_ms}ms")
            if asset.get("audioClass") == "wind_contaminated":
                warnings.append("WIND_CONTAMINATED")
            frames = _read_frames_at(cap, fps, times)
            cap.release()
            if extract_wav and not errors:
                safe_id = re.sub(r"[^a-zA-Z0-9_-]+", "_", item["id"])[:36]
                wp = out_dir / f"speech_{safe_id}_{aid}.wav"
                cmd = ["ffmpeg", "-y", "-v", "error", "-ss", f"{max(0.0, in_s):.3f}", "-to", f"{out_s:.3f}", "-i", str(proxy_p), "-ac", "1", "-ar", "16000", str(wp)]
                if subprocess.run(cmd, capture_output=True, text=True).returncode == 0 and wp.is_file():
                    wav_path = str(wp)

        status = "FAIL" if errors else ("WARN" if warnings else "PASS")
        snip = re.sub(r"\s+", " ", item["text"]).strip()[:48]
        banner = f"{item['kind'].upper()} {item['id']} | {aid} {in_s:.2f}-{out_s:.2f}s | {status} | \"{snip}\" | {','.join(errors + warnings) or 'OK'}"
        rows.append(_render_row(banner, status, [_fit_tile(fr, ts) for fr, ts in zip(frames, times)]))
        item_reports.append({**item, "status": status, "errors": errors, "warnings": warnings, "headMarginMs": head_ms, "tailMarginMs": tail_ms, "wavPath": wav_path})

    strip_path = out_dir / "speech_verify.jpg"
    canvas = np.vstack(rows) if rows else np.zeros((BANNER_H + TILE_H, TILE_W * 6, 3), dtype=np.uint8)
    cv2.imwrite(str(strip_path), canvas, [int(cv2.IMWRITE_JPEG_QUALITY), 86])
    quote_items = [r for r in item_reports if r["kind"] == "quote"]
    physics_pass = all(len(r["errors"]) == 0 for r in quote_items) if quote_items else all(len(r["errors"]) == 0 for r in item_reports)
    payload = {
        "schemaVersion": 1, "verifiedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "quotesHash": compute_live_quotes_hash(quotes), "stripPath": str(strip_path),
        "physicsPass": physics_pass, "warningCount": sum(len(r["warnings"]) for r in item_reports), "items": item_reports,
    }
    (out_dir / "speech_verify.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


def main() -> None:
    parser = build_cli_parser("Verify DayAudit slots & speech slices at native proxy FPS.", ["verify", "verify-speech"])
    ns = parser.parse_args()
    args = parse_json_args(ns.json_args)
    day_folder = Path(str(args.get("dayFolder") or "")).expanduser().resolve()
    if not day_folder.is_dir():
        emit_error(f"dayFolder not found: {day_folder}")
    idx_cache: Dict[str, Dict[str, Any]] = {}

    if ns.subcommand == "verify":
        if args.get("fromDayAudit") or not args.get("slots"):
            audit_p = day_folder / "cache" / "day_audit.json"
            if not audit_p.is_file():
                emit_error(f"day_audit.json not found at {audit_p}")
            audit = json.loads(audit_p.read_text(encoding="utf-8"))
            results = [
                verify_ref_slots(day_folder, str(rec["refId"]), rec["slotOverrides"], idx_cache)
                for rec in (audit.get("refRecommendations") or [])
                if (rec.get("recommended") or rec.get("partialCast")) and rec.get("slotOverrides")
            ]
            emit_result({"dayFolder": str(day_folder), "verifiedRefs": results})
        else:
            ref_id = str(args.get("refId") or "")
            if not ref_id:
                emit_error("refId is required when slots are provided")
            emit_result(verify_ref_slots(day_folder, ref_id, list(args["slots"]), idx_cache))
    elif ns.subcommand == "verify-speech":
        yaps, quotes = list(args.get("yaps") or []), list(args.get("quotes") or [])
        if args.get("fromDayAudit") or (not yaps and not quotes):
            audit_p = day_folder / "cache" / "day_audit.json"
            if audit_p.is_file():
                audit = json.loads(audit_p.read_text(encoding="utf-8"))
                if not yaps:
                    yaps = list(audit.get("rankedYaps") or [])
                if not quotes:
                    for st in audit.get("emergentStories") or []:
                        for q in st.get("livePunchlineQuotes") or []:
                            quotes.append({"storyId": str(st.get("conceptId") or ""), **q})
        emit_result(verify_speech_items(day_folder, yaps, quotes, bool(args.get("extractWav")), idx_cache))
    else:
        emit_error(f"Unknown subcommand: {ns.subcommand}. Use 'verify' or 'verify-speech'.")


if __name__ == "__main__":
    main()
