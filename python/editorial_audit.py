#!/usr/bin/env python3
"""Senior Editor Diagnostic Packet Generator: seam continuity strip, 24-frame storyboard, dialogue/word-tail & SHOT_LOG diff."""

from __future__ import annotations

import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageOps

from common import (
    REFERENCE_VAULT_DIR,
    atomic_write_json,
    build_cli_parser,
    emit_error,
    emit_progress,
    emit_result,
    ensure_cache_dir,
    format_timecode,
    frames_to_sec,
    parse_json_args,
)


def _extract_frame(asset: Dict[str, Any], rel_sec: float, tmp_dir: Path, tag: str) -> Optional[Image.Image]:
    """Extract a single RGB PIL frame from a video or photo asset."""
    kind = asset.get("kind")
    src = asset.get("proxyPath") or asset.get("masterPath")
    if not src or not Path(src).exists():
        src = asset.get("masterPath") or asset.get("proxyPath")
    if not src or not Path(src).exists():
        return None

    if kind == "photo":
        try:
            return ImageOps.exif_transpose(Image.open(src)).convert("RGB")
        except Exception:
            return None

    out_jpg = tmp_dir / f"{tag}.jpg"
    t = max(0.0, float(rel_sec))
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-ss", f"{t:.3f}",
            "-i", str(src),
            "-frames:v", "1",
            "-q:v", "3",
            str(out_jpg),
        ],
        check=False,
    )
    if out_jpg.exists():
        try:
            return Image.open(out_jpg).convert("RGB")
        except Exception:
            return None
    return None


def _mean_luma(im: Image.Image) -> float:
    arr = np.asarray(im.convert("L"), dtype=np.float32)
    return float(np.mean(arr)) / 255.0


def _dhash64(im: Image.Image) -> int:
    small = np.asarray(im.convert("L").resize((9, 8), Image.Resampling.BILINEAR), dtype=np.int16)
    diff = small[:, 1:] > small[:, :-1]
    bits = 0
    for b in diff.flatten():
        bits = (bits << 1) | int(bool(b))
    return bits


def _hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


def _fit_tile(im: Optional[Image.Image], w: int, h: int) -> Image.Image:
    if im is None:
        return Image.new("RGB", (w, h), (24, 26, 32))
    return ImageOps.fit(im, (w, h), method=Image.Resampling.LANCZOS)


def _get_track_items(project: Dict[str, Any], track_id: str) -> List[Dict[str, Any]]:
    for tr in project.get("tracks") or []:
        if tr.get("id") == track_id:
            return sorted(tr.get("items") or [], key=lambda it: int(it.get("startFrame", 0)))
    return []


def _build_seams_audit(
    v1_items: List[Dict[str, Any]],
    assets: Dict[str, Dict[str, Any]],
    fps: int,
    out_jpg: Path,
    tmp_dir: Path,
) -> List[Dict[str, Any]]:
    """Build audit_seams.jpg (before/after pairs) and return seam diagnostics."""
    seam_flags: List[Dict[str, Any]] = []
    pair_tiles: List[Image.Image] = []
    seen_hashes: List[Tuple[str, int]] = []

    tw, th = 180, 320
    pair_w = tw * 2 + 12
    pair_h = th + 42

    for i in range(len(v1_items) - 1):
        a = v1_items[i]
        b = v1_items[i + 1]
        asset_a = assets.get(a.get("assetId") or "")
        asset_b = assets.get(b.get("assetId") or "")
        if not asset_a or not asset_b:
            continue

        seam_frame = int(b.get("startFrame", int(a.get("startFrame", 0)) + int(a.get("durationInFrames", 0))))
        out_rel_f = max(0, int(a.get("trimBeforeFrames", 0)) + int(a.get("durationInFrames", 1)) - 2)
        in_rel_f = int(b.get("trimBeforeFrames", 0)) + 2

        img_a = _extract_frame(asset_a, frames_to_sec(out_rel_f, fps), tmp_dir, f"seam_{i:02d}_a")
        img_b = _extract_frame(asset_b, frames_to_sec(in_rel_f, fps), tmp_dir, f"seam_{i:02d}_b")

        delta_y = 0.0
        phash_dist = 64
        recycled_from: Optional[str] = None
        if img_a is not None and img_b is not None:
            delta_y = round(abs(_mean_luma(img_b) - _mean_luma(img_a)), 3)
            ha = _dhash64(img_a)
            hb = _dhash64(img_b)
            phash_dist = _hamming(ha, hb)
            for prev_id, prev_h in seen_hashes:
                if prev_id != b.get("id") and _hamming(hb, prev_h) <= 6:
                    recycled_from = prev_id
                    break
            seen_hashes.append((str(a.get("id")), ha))

        idx_a = int((asset_a.get("shotLog") or {}).get("idx") or 0)
        idx_b = int((asset_b.get("shotLog") or {}).get("idx") or 0)
        ct_a = str(asset_a.get("creationTime") or "")
        ct_b = str(asset_b.get("creationTime") or "")
        chronology_reversal = False
        if idx_a > 0 and idx_b > 0 and idx_b < idx_a:
            chronology_reversal = True
        elif ct_a and ct_b and ct_b < ct_a:
            chronology_reversal = True

        flags: List[str] = []
        if delta_y > 0.28:
            flags.append(f"EXPOSURE_JUMP(dY={delta_y:.2f})")
        if chronology_reversal:
            flags.append(f"CHRONOLOGY_REVERSAL(#{idx_a}->#{idx_b})")
        if recycled_from:
            flags.append(f"RECYCLED_VISUAL({recycled_from})")
        if phash_dist <= 5:
            flags.append("JUMP_CUT_SIMILAR_FRAME")

        seam_flags.append({
            "seamIndex": i,
            "frame": seam_frame,
            "timecode": format_timecode(seam_frame, fps),
            "outgoingClipId": a.get("id"),
            "outgoingAsset": asset_a.get("filename"),
            "incomingClipId": b.get("id"),
            "incomingAsset": asset_b.get("filename"),
            "hasTransition": bool(b.get("transitionIn")),
            "deltaY": delta_y,
            "pHashDistance": phash_dist,
            "chronologyReversal": chronology_reversal,
            "flags": flags,
        })

        # Render seam pair card
        card = Image.new("RGB", (pair_w, pair_h), (19, 21, 26))
        card.paste(_fit_tile(img_a, tw, th), (4, 36))
        card.paste(_fit_tile(img_b, tw, th), (tw + 8, 36))
        draw = ImageDraw.Draw(card)
        header_color = (244, 63, 94) if flags else (255, 165, 38)
        label = f"#{i + 1} {format_timecode(seam_frame, fps)} | {asset_a.get('filename', '')} -> {asset_b.get('filename', '')}"
        draw.text((6, 4), label[:52], fill=header_color)
        sub = f"dY={delta_y:.2f}  " + (", ".join(flags) if flags else "OK")
        draw.text((6, 18), sub[:54], fill=(230, 232, 238))
        pair_tiles.append(card)

    if pair_tiles:
        cols = min(3, len(pair_tiles))
        rows = int(math.ceil(len(pair_tiles) / float(cols)))
        sheet = Image.new("RGB", (cols * pair_w + 16, rows * pair_h + 16), (11, 12, 15))
        for idx, tile in enumerate(pair_tiles):
            r, c = divmod(idx, cols)
            sheet.paste(tile, (8 + c * pair_w, 8 + r * pair_h))
        out_jpg.parent.mkdir(parents=True, exist_ok=True)
        sheet.save(out_jpg, quality=88)
    else:
        # Write a clean placeholder sheet when timeline has <2 V1 clips
        placeholder = Image.new("RGB", (640, 180), (11, 12, 15))
        d = ImageDraw.Draw(placeholder)
        d.text((20, 75), "No V1_MAIN cut seams yet (fewer than 2 V1 clips).", fill=(255, 165, 38))
        out_jpg.parent.mkdir(parents=True, exist_ok=True)
        placeholder.save(out_jpg, quality=85)

    return seam_flags


def _build_storyboard(
    project: Dict[str, Any],
    v1_items: List[Dict[str, Any]],
    v2_items: List[Dict[str, Any]],
    subs: List[Dict[str, Any]],
    assets: Dict[str, Dict[str, Any]],
    fps: int,
    total_frames: int,
    out_jpg: Path,
    tmp_dir: Path,
    n_frames: int = 24,
) -> None:
    """Build 24-frame beat storyboard with active subtitle preview."""
    cols = 6
    rows = int(math.ceil(n_frames / float(cols)))
    tw, th = 216, 384
    sheet = Image.new("RGB", (cols * tw, rows * th), (11, 12, 15))
    draw = ImageDraw.Draw(sheet)

    def find_active_visual(frame: int) -> Optional[Tuple[Dict[str, Any], float]]:
        for lst in (v2_items, v1_items):
            for it in lst:
                s = int(it.get("startFrame", 0))
                d = int(it.get("durationInFrames", 0))
                if s <= frame < s + d:
                    aid = it.get("assetId")
                    if not aid and it.get("assetIds"):
                        aid = it["assetIds"][0]
                    if aid and aid in assets:
                        rel_f = int(it.get("trimBeforeFrames", 0)) + (frame - s)
                        return assets[aid], frames_to_sec(rel_f, fps)
        return None

    def find_active_sub(frame: int) -> str:
        for ph in subs:
            s = int(ph.get("startFrame", 0))
            d = int(ph.get("durationInFrames", 0))
            if s <= frame < s + d:
                return " ".join(w.get("text", "") for w in (ph.get("words") or []))
        return ""

    for i in range(n_frames):
        f = int(round(total_frames * (i + 0.5) / float(n_frames)))
        vis = find_active_visual(f)
        tile = _fit_tile(_extract_frame(vis[0], vis[1], tmp_dir, f"sb_{i:02d}") if vis else None, tw, th)
        r, c = divmod(i, cols)
        x0, y0 = c * tw, r * th
        sheet.paste(tile, (x0, y0))

        draw.rectangle([x0 + 4, y0 + 4, x0 + 82, y0 + 22], fill=(0, 0, 0))
        draw.text((x0 + 8, y0 + 7), format_timecode(f, fps), fill=(255, 165, 38))

        sub_txt = find_active_sub(f)
        if sub_txt:
            draw.rectangle([x0 + 4, y0 + th - 48, x0 + tw - 4, y0 + th - 6], fill=(11, 12, 15))
            draw.text((x0 + 8, y0 + th - 42), sub_txt[:28], fill=(255, 255, 255))
            if len(sub_txt) > 28:
                draw.text((x0 + 8, y0 + th - 26), sub_txt[28:56], fill=(255, 165, 38))

    out_jpg.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_jpg, quality=88)


def _audit_dialogue_and_words(
    project: Dict[str, Any],
    assets: Dict[str, Dict[str, Any]],
    fps: int,
) -> Dict[str, Any]:
    """Build interleaved [LIVE]/[VO] script and detect <80ms clipped word tails & >0.48s pauses."""
    a1 = _get_track_items(project, "A1_LIVE")
    a2 = _get_track_items(project, "A2_VO")
    subs = _get_track_items(project, "S1_SUBS")

    combined = [("LIVE", it) for it in a1] + [("VO", it) for it in a2]
    combined.sort(key=lambda pair: int(pair[1].get("startFrame", 0)))

    script_lines: List[Dict[str, Any]] = []
    clipped_word_tails: List[Dict[str, Any]] = []
    long_pauses: List[Dict[str, Any]] = []

    for kind, it in combined:
        s_f = int(it.get("startFrame", 0))
        d_f = int(it.get("durationInFrames", 0))
        e_f = s_f + d_f
        trim_f = int(it.get("trimBeforeFrames", 0))
        asset = assets.get(it.get("assetId") or "") or {}
        shot_idx = (asset.get("shotLog") or {}).get("idx")

        # Gather words from cached whisperWordsJson if present, else from overlapping S1_SUBS
        words_in_clip: List[Dict[str, Any]] = []
        wjson = (asset.get("cache") or {}).get("whisperWordsJson")
        if wjson and Path(wjson).exists():
            try:
                wdata = json.loads(Path(wjson).read_text(encoding="utf-8"))
                clip_in_s = frames_to_sec(trim_f, fps)
                clip_out_s = frames_to_sec(trim_f + d_f, fps)
                for w in wdata.get("words") or []:
                    ws, we = float(w["start"]), float(w["end"])
                    if we >= clip_in_s and ws <= clip_out_s + 0.15:
                        words_in_clip.append({"word": w["word"], "start": ws, "end": we})
                # Check clipped tail (<80ms before out boundary or crossing out boundary)
                for w in words_in_clip:
                    tail_margin = clip_out_s - w["end"]
                    if -0.15 <= tail_margin < 0.080:
                        clipped_word_tails.append({
                            "clipId": it.get("id"),
                            "kind": kind,
                            "word": w["word"],
                            "tailMarginMs": int(round(tail_margin * 1000)),
                            "frame": e_f,
                            "timecode": format_timecode(e_f, fps),
                        })
                # Check >0.48s pauses inside clip
                for w_i in range(len(words_in_clip) - 1):
                    gap = words_in_clip[w_i + 1]["start"] - words_in_clip[w_i]["end"]
                    if gap > 0.48:
                        pause_frame = s_f + int(round((words_in_clip[w_i]["end"] - clip_in_s) * fps))
                        long_pauses.append({
                            "clipId": it.get("id"),
                            "kind": kind,
                            "pauseSec": round(gap, 2),
                            "afterWord": words_in_clip[w_i]["word"],
                            "frame": max(s_f, pause_frame),
                            "timecode": format_timecode(max(s_f, pause_frame), fps),
                        })
            except Exception:
                pass

        if not words_in_clip:
            # Fallback to S1_SUBS phrases overlapping this audio clip
            for ph in subs:
                ps = int(ph.get("startFrame", 0))
                pe = ps + int(ph.get("durationInFrames", 0))
                if pe > s_f and ps < e_f:
                    for w in ph.get("words") or []:
                        ws_s = frames_to_sec(ps + int(w.get("relStartFrame", 0)), fps)
                        we_s = frames_to_sec(ps + int(w.get("relEndFrame", 0)), fps)
                        words_in_clip.append({"word": w.get("text", ""), "start": ws_s, "end": we_s})

        text = " ".join(w["word"] for w in words_in_clip).strip()
        if not text:
            text = (asset.get("shotLog") or {}).get("transcript") or (asset.get("shotLog") or {}).get("summary") or ""

        tag = f"[{kind} #{shot_idx:02d}]" if (kind == "LIVE" and shot_idx) else f"[{kind}]"
        script_lines.append({
            "tag": tag,
            "clipId": it.get("id"),
            "startFrame": s_f,
            "endFrame": e_f,
            "timecodeRange": f"{format_timecode(s_f, fps)}-{format_timecode(e_f, fps)}",
            "text": text[:300],
        })

    # Measure Live-to-VO segue overlaps
    segue_flags: List[Dict[str, Any]] = []
    for i in range(len(combined) - 1):
        k1, it1 = combined[i]
        k2, it2 = combined[i + 1]
        if k1 != k2:
            e1 = int(it1.get("startFrame", 0)) + int(it1.get("durationInFrames", 0))
            s2 = int(it2.get("startFrame", 0))
            overlap_s = frames_to_sec(e1 - s2, fps)
            if overlap_s < 0.25 and abs(overlap_s) < 2.0:
                segue_flags.append({
                    "from": k1,
                    "to": k2,
                    "frame": s2,
                    "timecode": format_timecode(s2, fps),
                    "overlapSec": round(overlap_s, 3),
                    "flag": "ABRUPT_LIVE_VO_SEGUE",
                })

    return {
        "interleavedScript": script_lines,
        "clippedWordTails": clipped_word_tails,
        "longPauses": long_pauses,
        "segueFlags": segue_flags,
    }


def cmd_prepare(jargs: Dict[str, Any]) -> Dict[str, Any]:
    project_path = jargs.get("projectPath") or jargs.get("project")
    if not project_path or not Path(project_path).exists():
        raise FileNotFoundError(f"project.json not found: {project_path}")

    project = json.loads(Path(project_path).read_text(encoding="utf-8"))
    proj_id = project.get("projectId") or Path(project_path).parent.name
    rev = int(project.get("revision") or 1)
    fps = int((project.get("meta") or {}).get("fps") or 24)
    assets = project.get("assets") or {}

    v1 = _get_track_items(project, "V1_MAIN")
    v2 = _get_track_items(project, "V2_OVERLAY")
    v3 = _get_track_items(project, "V3_TITLES")
    subs = _get_track_items(project, "S1_SUBS")
    a3 = _get_track_items(project, "A3_MUSIC")

    total_frames = max(
        [fps * 1]
        + [int(it.get("startFrame", 0)) + int(it.get("durationInFrames", 0)) for tr in (project.get("tracks") or []) for it in (tr.get("items") or [])]
    )

    out_dir = ensure_cache_dir("audits") / f"{proj_id}_rev{rev}"
    out_dir.mkdir(parents=True, exist_ok=True)
    seams_jpg = out_dir / "audit_seams.jpg"
    storyboard_jpg = out_dir / "audit_storyboard.jpg"
    report_json = out_dir / "audit_report.json"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        emit_progress(20, "Building audit_seams.jpg and checking exposure/chronology/pHash")
        seam_diagnostics = _build_seams_audit(v1, assets, fps, seams_jpg, tmp_dir)

        emit_progress(50, "Building 24-frame audit_storyboard.jpg")
        _build_storyboard(project, v1, v2, subs, assets, fps, total_frames, storyboard_jpg, tmp_dir, n_frames=24)

    emit_progress(70, "Analyzing interleaved [LIVE]/[VO] script & word-tail timing")
    dialogue = _audit_dialogue_and_words(project, assets, fps)

    emit_progress(82, "Computing pacing, B-roll flatlines, reference diff & unused SHOT_LOG gold")
    # Visual flatlines (>5.5s un-ramped B-roll span without V2/V3 graphic anchor)
    flatlines: List[Dict[str, Any]] = []
    for it in v1:
        dur_s = frames_to_sec(int(it.get("durationInFrames", 0)), fps)
        has_ramp = bool(it.get("speedRamps"))
        asset = assets.get(it.get("assetId") or "") or {}
        is_speech = bool((asset.get("shotLog") or {}).get("hasVerifiedSpeech"))
        if dur_s > 5.5 and not has_ramp and not is_speech:
            s_f = int(it.get("startFrame", 0))
            e_f = s_f + int(it.get("durationInFrames", 0))
            has_overlay = any(
                int(ov.get("startFrame", 0)) < e_f and int(ov.get("startFrame", 0)) + int(ov.get("durationInFrames", 0)) > s_f
                for ov in (v2 + v3)
            )
            if not has_overlay:
                flatlines.append({
                    "clipId": it.get("id"),
                    "asset": asset.get("filename"),
                    "durationSec": round(dur_s, 2),
                    "startFrame": s_f,
                    "endFrame": e_f,
                    "timecode": format_timecode(s_f, fps),
                })

    shot_durs = [frames_to_sec(int(it.get("durationInFrames", 0)), fps) for it in v1]
    avg_shot_s = round(float(np.mean(shot_durs)), 2) if shot_durs else 0.0
    music_entry_s = round(frames_to_sec(int(a3[0]["startFrame"]), fps), 2) if a3 else None

    # Pinned ReferenceCard pacing diff
    pinned_refs_diff: List[Dict[str, Any]] = []
    for ref_id in (project.get("references") or {}).get("pinnedRefIds") or []:
        rpath = REFERENCE_VAULT_DIR / "cards" / ref_id / "ref.json"
        if rpath.exists():
            try:
                rcard = json.loads(rpath.read_text(encoding="utf-8"))
                rtel = rcard.get("telemetry") or {}
                ref_asl = float(rtel.get("avgShotLengthSec") or 0.0)
                pinned_refs_diff.append({
                    "refId": ref_id,
                    "title": rcard.get("title"),
                    "refAvgShotLengthSec": ref_asl,
                    "projectAvgShotLengthSec": avg_shot_s,
                    "aslDeltaSec": round(avg_shot_s - ref_asl, 2),
                    "refMusicEntryRelSec": (rtel.get("audio") or {}).get("musicEntryRelSec"),
                    "projectMusicEntryRelSec": music_entry_s,
                })
            except Exception:
                pass

    # Unused SHOT_LOG.md hero selects diff
    placed_asset_ids: Set[str] = set()
    for tr in project.get("tracks") or []:
        for it in tr.get("items") or []:
            if it.get("assetId"):
                placed_asset_ids.add(str(it["assetId"]))
            for aid in it.get("assetIds") or []:
                placed_asset_ids.add(str(aid))

    unused_heroes: List[Dict[str, Any]] = []
    unused_photos: List[Dict[str, Any]] = []
    for aid, a in assets.items():
        if aid in placed_asset_ids:
            continue
        sl = a.get("shotLog") or {}
        if sl.get("skipFlag"):
            continue
        if a.get("kind") == "video" and (sl.get("heroRank") is not None or sl.get("hasVerifiedSpeech")):
            unused_heroes.append({
                "assetId": aid,
                "filename": a.get("filename"),
                "idx": sl.get("idx"),
                "heroRank": sl.get("heroRank"),
                "hasVerifiedSpeech": bool(sl.get("hasVerifiedSpeech")),
                "summary": sl.get("summary", ""),
            })
        elif a.get("kind") == "photo":
            unused_photos.append({
                "assetId": aid,
                "filename": a.get("filename"),
                "width": a.get("width"),
                "height": a.get("height"),
            })

    unused_heroes.sort(key=lambda x: (x["heroRank"] if x["heroRank"] is not None else 99, x["idx"] or 999))

    report = {
        "projectId": proj_id,
        "revision": rev,
        "fps": fps,
        "totalFrames": total_frames,
        "totalDurationSec": round(frames_to_sec(total_frames, fps), 2),
        "editorialBrief": (project.get("editorialReview") or {}).get("brief") or {},
        "files": {
            "auditSeamsPath": str(seams_jpg),
            "auditStoryboardPath": str(storyboard_jpg),
            "auditReportPath": str(report_json),
        },
        "seamDiagnostics": seam_diagnostics,
        "dialogueAudit": dialogue,
        "pacingTelemetry": {
            "v1ClipCount": len(v1),
            "avgShotLengthSec": avg_shot_s,
            "musicEntryRelSec": music_entry_s,
            "visualFlatlinesOver5_5s": flatlines,
            "pinnedReferenceDiffs": pinned_refs_diff,
        },
        "unusedShotLogGold": {
            "unusedHeroAndSpeechClips": unused_heroes[:15],
            "unusedPhotoCount": len(unused_photos),
            "sampleUnusedPhotos": unused_photos[:10],
        },
    }

    atomic_write_json(report_json, report)
    emit_progress(100, "Senior Editor Audit packet ready")
    return report


def main() -> int:
    parser = build_cli_parser("Video Studio Senior Editor Audit Engine", subcommands=["prepare"])
    parser.add_argument("--project", dest="project", default=None)
    argv = sys.argv[1:]
    if argv and argv[0].startswith("-"):
        argv = ["prepare"] + argv
    args = parser.parse_args(argv)
    try:
        jargs = parse_json_args(args.json_args)
        if args.project:
            jargs["projectPath"] = args.project
        res = cmd_prepare(jargs)
        emit_result(res)
        return 0
    except Exception as exc:
        emit_error(str(exc))
        return 1


if __name__ == "__main__":
    sys.exit(main())
