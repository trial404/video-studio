#!/usr/bin/env python3
"""OpenTimelineIO (.otio) and Final Cut Pro 12.3 compatible FCPXML v1.10 exporter."""

from __future__ import annotations

import json
import subprocess
import sys
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from xml.dom import minidom

from common import (
    build_cli_parser,
    emit_error,
    emit_progress,
    emit_result,
    parse_json_args,
    probe_media_summary,
)


VIDEO_CONTAINER_EXTS = {".mp4", ".mov", ".m4v", ".mkv", ".webm"}


def _extract_audio_only_m4a(src_path: Path, out_m4a: Path) -> Path:
    """Extract a clean 48 kHz stereo AAC .m4a from a video container so FCP imports pure audio cleanly."""
    out_m4a.parent.mkdir(parents=True, exist_ok=True)
    if out_m4a.exists() and out_m4a.stat().st_size > 0:
        if out_m4a.stat().st_mtime >= src_path.stat().st_mtime:
            return out_m4a
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            str(src_path),
            "-vn",
            "-c:a",
            "aac",
            "-b:a",
            "256k",
            "-ar",
            "48000",
            "-ac",
            "2",
            str(out_m4a),
        ],
        check=True,
    )
    return out_m4a


def _probe_full_duration_frames(src_path: Path, fps: int, fallback_frames: int) -> int:
    """Ensure FCPXML <asset duration> covers the full raw source clip so FCP Slip (T) never clips short."""
    try:
        summary = probe_media_summary(str(src_path))
        dur_sec = float(summary.get("durationSec") or 0.0)
        if dur_sec > 0.05:
            return max(1, int(round(dur_sec * fps)))
    except Exception:
        pass
    return max(1, int(fallback_frames))


def _file_uri(path_str: str) -> str:
    p = Path(path_str).resolve()
    return "file://" + urllib.parse.quote(str(p))


def _fcpxml_time(frames: int, fps: int) -> str:
    """Format integer frames as exact FCPXML rational time (e.g. '100/24s' or '0s')."""
    if frames == 0:
        return "0s"
    return f"{int(frames)}/{int(fps)}s"


def export_otio(project: Dict[str, Any], out_path: Path) -> Tuple[int, int]:
    """Export project.json to OpenTimelineIO (.otio) with exact RationalTime(frames, fps)."""
    import opentimelineio as otio  # type: ignore

    meta = project.get("meta") or {}
    fps = int(meta.get("fps") or 24)
    assets = project.get("assets") or {}

    tl = otio.schema.Timeline(name=meta.get("title") or project.get("projectId") or "Video Studio Episode")
    tl.global_start_time = otio.opentime.RationalTime(0, fps)

    track_count = 0
    clip_count = 0

    for tr in project.get("tracks") or []:
        tid = str(tr.get("id") or "")
        tkind = str(tr.get("kind") or "")
        if tkind == "subtitles":
            continue

        is_audio = tkind.startswith("audio")
        otio_track = otio.schema.Track(
            name=tid,
            kind=otio.schema.TrackKind.Audio if is_audio else otio.schema.TrackKind.Video,
        )
        items = sorted(tr.get("items") or [], key=lambda it: int(it.get("startFrame", 0)))
        cursor = 0

        for it in items:
            s_f = int(it.get("startFrame", 0))
            d_f = max(1, int(it.get("durationInFrames", 1)))
            if s_f > cursor:
                gap = otio.schema.Gap(
                    source_range=otio.opentime.TimeRange(
                        start_time=otio.opentime.RationalTime(0, fps),
                        duration=otio.opentime.RationalTime(s_f - cursor, fps),
                    )
                )
                otio_track.append(gap)
                cursor = s_f

            # Transition marker on V1_MAIN
            if tid == "V1_MAIN" and it.get("transitionIn"):
                tspec = it["transitionIn"]
                tdur = max(2, int(tspec.get("durationInFrames", 6)))
                half = tdur // 2
                tr_node = otio.schema.Transition(
                    name=str(tspec.get("type") or "cross_dissolve"),
                    transition_type=otio.schema.TransitionTypes.SMPTE_Dissolve,
                    in_offset=otio.opentime.RationalTime(half, fps),
                    out_offset=otio.opentime.RationalTime(tdur - half, fps),
                )
                otio_track.append(tr_node)

            aid = it.get("assetId")
            asset = assets.get(aid) if aid else None
            media_ref = None
            if asset:
                target = asset.get("masterPath") or asset.get("proxyPath") or ""
                if target:
                    avail_dur = max(d_f, int(asset.get("durationFrames") or d_f))
                    media_ref = otio.schema.ExternalReference(
                        target_url=_file_uri(target),
                        available_range=otio.opentime.TimeRange(
                            start_time=otio.opentime.RationalTime(0, fps),
                            duration=otio.opentime.RationalTime(avail_dur, fps),
                        ),
                    )

            trim_f = int(it.get("trimBeforeFrames", 0))
            clip_name = it.get("label") or (asset.get("filename") if asset else it.get("headline") or it.get("type") or it.get("id"))
            clip = otio.schema.Clip(
                name=str(clip_name),
                media_reference=media_ref,
                source_range=otio.opentime.TimeRange(
                    start_time=otio.opentime.RationalTime(trim_f, fps),
                    duration=otio.opentime.RationalTime(d_f, fps),
                ),
            )
            otio_track.append(clip)
            cursor = s_f + d_f
            clip_count += 1

        tl.tracks.append(otio_track)
        track_count += 1

    # Add Reference Pins & Editorial Review Notes as Timeline Markers on the first track
    if tl.tracks:
        base_track = tl.tracks[0]
        for pin in (project.get("references") or {}).get("pins") or []:
            base_track.markers.append(
                otio.schema.Marker(
                    name=f"RefPin: {pin.get('aspect', '')}",
                    comment=str(pin.get("note") or ""),
                    color=otio.schema.MarkerColor.MAGENTA,
                    marked_range=otio.opentime.TimeRange(
                        start_time=otio.opentime.RationalTime(int(pin.get("frame", 0)), fps),
                        duration=otio.opentime.RationalTime(1, fps),
                    ),
                )
            )
        for note in (project.get("editorialReview") or {}).get("notes") or []:
            s_f = int(note.get("startFrame", 0))
            e_f = max(s_f + 1, int(note.get("endFrame", s_f + 1)))
            base_track.markers.append(
                otio.schema.Marker(
                    name=f"[{note.get('lens', 'review')}] {note.get('headline', '')}",
                    comment=str(note.get("prescription") or note.get("diagnosis") or ""),
                    color=otio.schema.MarkerColor.ORANGE,
                    marked_range=otio.opentime.TimeRange(
                        start_time=otio.opentime.RationalTime(s_f, fps),
                        duration=otio.opentime.RationalTime(e_f - s_f, fps),
                    ),
                )
            )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    otio.adapters.write_to_file(tl, str(out_path))
    return track_count, clip_count


def export_fcpxml_v1_10(
    project: Dict[str, Any],
    out_path: Path,
    prefer_originals: bool = True,
) -> Dict[str, int]:
    """Export clean, direct FCPXML v1.10 compatible with Final Cut Pro (1080p exit hatch)."""
    meta = project.get("meta") or {}
    fps = int(meta.get("fps") or 24)
    width = int(meta.get("width") or 1080)
    height = int(meta.get("height") or 1920)
    title = str(meta.get("title") or project.get("projectId") or "Video Studio Episode")
    assets = project.get("assets") or {}
    tracks = project.get("tracks") or []

    v1_items: List[Dict[str, Any]] = []
    v1_by_id: Dict[str, Dict[str, Any]] = {}
    connected_tracks: List[Tuple[str, int, Dict[str, Any]]] = []
    subtitle_items: List[Dict[str, Any]] = []
    depth_title_items: List[Dict[str, Any]] = []
    poetic_hook_specs: List[Tuple[int, int, List[str]]] = []
    has_a1_live = False
    has_a2_vo = False
    has_a3_music = False

    lane_map = {
        "V2_OVERLAY": 1,
        "V3_TITLES": 2,
        "A1_LIVE": -1,
        "A2_VO": -2,
        "A3_MUSIC": -3,
        "A4_SFX": -4,
        "A5_SFX": -5,
        "A6_SFX": -6,
        "A7_SFX": -7,
        "A8_SFX": -8,
    }
    audio_role_map = {
        "A1_LIVE": "dialogue.live",
        "A2_VO": "dialogue.vo",
        "A3_MUSIC": "music.score",
        "A4_SFX": "effects.foley",
        "A5_SFX": "effects.foley",
        "A6_SFX": "effects.foley",
        "A7_SFX": "effects.foley",
        "A8_SFX": "effects.foley",
    }

    total_frames = fps
    used_asset_ids: List[str] = []
    for tr in tracks:
        tid = str(tr.get("id") or "")
        items = sorted(tr.get("items") or [], key=lambda it: int(it.get("startFrame", 0)))
        for it in items:
            total_frames = max(total_frames, int(it.get("startFrame", 0)) + int(it.get("durationInFrames", 0)))
            aid = it.get("assetId")
            if aid and aid in assets and aid not in used_asset_ids:
                used_asset_ids.append(aid)
        if tid == "V1_MAIN":
            v1_items = items
            for it in items:
                if it.get("id"):
                    v1_by_id[str(it["id"])] = it
                ph = it.get("poeticHook") or {}
                ph_words = [str(w).strip() for w in (ph.get("words") or []) if str(w).strip()]
                if ph_words:
                    poetic_hook_specs.append(
                        (int(it.get("startFrame", 0)), max(1, int(it.get("durationInFrames", 1))), ph_words)
                    )
        elif tid == "S1_SUBS":
            subtitle_items.extend(items)
        elif tid in lane_map:
            if tid == "A1_LIVE" and items:
                has_a1_live = True
            elif tid == "A2_VO" and items:
                has_a2_vo = True
            elif tid == "A3_MUSIC" and items:
                has_a3_music = True
            for it in items:
                if it.get("type") == "depth_title":
                    depth_title_items.append(it)
                else:
                    connected_tracks.append((tid, lane_map[tid], it))

    # Music-only reels (A3_MUSIC present, no A1_LIVE / A2_VO): mute V1 camera audio non-destructively at -96 dB
    mute_v1_camera_audio = bool(has_a3_music and not has_a1_live and not has_a2_vo)

    root = ET.Element("fcpxml", version="1.10")
    resources = ET.SubElement(root, "resources")

    # Sequence format r1
    ET.SubElement(
        resources,
        "format",
        id="r1",
        name=f"FFVideoFormat{width}x{height}p{fps}",
        frameDuration=f"1/{fps}s",
        width=str(width),
        height=str(height),
        colorSpace="1-1-1 (Rec. 709)",
    )

    has_titles = bool(subtitle_items or depth_title_items or poetic_hook_specs)
    if has_titles:
        ET.SubElement(
            resources,
            "effect",
            id="r_basic_title",
            name="Basic Title",
            uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti",
        )

    asset_ref_id: Dict[str, str] = {}
    asset_display_name: Dict[str, str] = {}
    originals_linked = 0
    proxies_linked = 0
    extracted_audio_files = 0
    next_r = 2
    for aid in used_asset_ids:
        a = assets[aid]
        rid = f"r{next_r}"
        next_r += 1
        asset_ref_id[aid] = rid
        master_p = a.get("masterPath") or ""
        proxy_p = a.get("proxyPath") or ""
        if prefer_originals and master_p and Path(master_p).exists():
            src_path = master_p
            originals_linked += 1
        elif proxy_p and Path(proxy_p).exists():
            src_path = proxy_p
            proxies_linked += 1
        else:
            src_path = master_p or proxy_p
            if src_path:
                proxies_linked += 1
        is_audio = a.get("kind") in ("vo", "music", "sfx")
        is_photo = a.get("kind") == "photo"
        asset_name = str(a.get("filename") or aid)

        # If an audio asset points to a video container (e.g. reference excerpt_proxy.mp4),
        # extract a clean 48 kHz stereo .m4a sidecar so Final Cut Pro imports pure audio with zero warnings.
        if is_audio and src_path and Path(src_path).exists() and Path(src_path).suffix.lower() in VIDEO_CONTAINER_EXTS:
            audio_dir = out_path.parent / f"{out_path.stem}_audio"
            safe_aid = "".join(ch if ch.isalnum() or ch in ("_", "-") else "_" for ch in str(aid))
            m4a_path = _extract_audio_only_m4a(Path(src_path), audio_dir / f"{safe_aid}.m4a")
            src_path = str(m4a_path)
            asset_name = m4a_path.name
            extracted_audio_files += 1
        asset_display_name[aid] = asset_name

        fallback_dur_f = max(1, int(a.get("durationFrames") or fps * 3))
        if not is_photo and src_path and Path(src_path).exists():
            dur_f = max(fallback_dur_f, _probe_full_duration_frames(Path(src_path), fps, fallback_dur_f))
        else:
            dur_f = fallback_dur_f
        attrs = {
            "id": rid,
            "name": asset_name,
            "start": "0s",
            "duration": _fcpxml_time(dur_f, fps) if not is_photo else "0s",
            "hasVideo": "0" if is_audio else "1",
            "hasAudio": "1" if (is_audio or a.get("kind") == "video") else "0",
        }
        if not is_audio:
            attrs["format"] = "r1"
        if attrs["hasAudio"] == "1":
            attrs["audioSources"] = "1"
            attrs["audioChannels"] = "2"
            attrs["audioRate"] = "48000"
        asset_el = ET.SubElement(resources, "asset", **attrs)
        if src_path:
            ET.SubElement(asset_el, "media-rep", kind="original-media", src=_file_uri(src_path))

    lib = ET.SubElement(root, "library")
    day_folder_raw = str(meta.get("dayFolder") or "Video Studio")
    event_name = Path(day_folder_raw).name if ("/" in day_folder_raw or "\\" in day_folder_raw) else day_folder_raw
    ev = ET.SubElement(lib, "event", name=event_name or "Video Studio")
    proj_el = ET.SubElement(ev, "project", name=title)
    seq = ET.SubElement(
        proj_el,
        "sequence",
        format="r1",
        duration=_fcpxml_time(total_frames, fps),
        tcStart="0s",
        tcFormat="NDF",
        audioLayout="stereo",
        audioRate="48k",
    )
    spine = ET.SubElement(seq, "spine")

    def _apply_clip_extras(el: ET.Element, it: Dict[str, Any], force_mute_audio: bool = False) -> None:
        trf = it.get("transform") or {}
        sc = float(trf.get("scale") or 1.0)
        xp = float(trf.get("xPct") or 0.0)
        yp = float(trf.get("yPct") or 0.0)
        if abs(sc - 1.0) > 0.005 or abs(xp) > 0.05 or abs(yp) > 0.05:
            ET.SubElement(
                el,
                "adjust-transform",
                scale=f"{sc:.3f} {sc:.3f}",
                position=f"{xp:.2f} {-yp:.2f}",
            )
        gain_db = it.get("gainDb")
        if force_mute_audio or it.get("muted"):
            ET.SubElement(el, "adjust-volume", amount="-96dB")
        elif gain_db is not None and abs(float(gain_db)) > 0.05:
            ET.SubElement(el, "adjust-volume", amount=f"{float(gain_db):.1f}dB")
        beat_id = it.get("sourceBeatId")
        if beat_id:
            md_wrap = ET.SubElement(el, "metadata")
            ET.SubElement(md_wrap, "md", key="com.apple.proapps.studio.reel", value=str(beat_id))

    # Populate primary V1_MAIN spine (with gaps where needed)
    cursor = 0
    first_spine_node: Optional[ET.Element] = None
    anchor_start_f = 0
    anchor_offset_f = 0

    for it in v1_items:
        s_f = int(it.get("startFrame", 0))
        d_f = max(1, int(it.get("durationInFrames", 1)))
        if s_f > cursor:
            g = ET.SubElement(
                spine,
                "gap",
                name="Gap",
                offset=_fcpxml_time(cursor, fps),
                duration=_fcpxml_time(s_f - cursor, fps),
                start="0s",
            )
            if first_spine_node is None:
                first_spine_node = g
                anchor_start_f = 0
                anchor_offset_f = cursor
            cursor = s_f

        aid = it.get("assetId")
        rid = asset_ref_id.get(aid or "")
        trim_f = int(it.get("trimBeforeFrames", 0))
        name = str(it.get("label") or asset_display_name.get(aid or "") or (assets.get(aid or {}, {}).get("filename")) or it.get("id"))

        if rid:
            is_photo_item = (assets.get(aid or {}, {}).get("kind") == "photo") or (it.get("type") == "photo")
            if is_photo_item:
                node = ET.SubElement(
                    spine,
                    "video",
                    ref=rid,
                    name=name,
                    offset=_fcpxml_time(s_f, fps),
                    duration=_fcpxml_time(d_f, fps),
                    start="0s",
                )
                _apply_clip_extras(node, it, force_mute_audio=False)
            else:
                node = ET.SubElement(
                    spine,
                    "asset-clip",
                    ref=rid,
                    name=name,
                    offset=_fcpxml_time(s_f, fps),
                    duration=_fcpxml_time(d_f, fps),
                    start=_fcpxml_time(trim_f, fps),
                    tcFormat="NDF",
                    audioRole="dialogue.live",
                )
                _apply_clip_extras(node, it, force_mute_audio=mute_v1_camera_audio)
        else:
            node = ET.SubElement(
                spine,
                "gap",
                name=name,
                offset=_fcpxml_time(s_f, fps),
                duration=_fcpxml_time(d_f, fps),
                start="0s",
            )
        if first_spine_node is None:
            first_spine_node = node
            anchor_start_f = 0 if (not rid or (assets.get(aid or {}, {}).get("kind") == "photo") or (it.get("type") == "photo")) else trim_f
            anchor_offset_f = s_f
        cursor = s_f + d_f

    if first_spine_node is None:
        first_spine_node = ET.SubElement(
            spine,
            "gap",
            name="Base Gap",
            offset="0s",
            duration=_fcpxml_time(total_frames, fps),
            start="0s",
        )
        anchor_start_f = 0
        anchor_offset_f = 0

    def _connected_offset(timeline_frame: int) -> str:
        # In FCPXML, connected-clip offset is in the parent clip's local media timebase
        local_f = max(0, anchor_start_f + (timeline_frame - anchor_offset_f))
        return _fcpxml_time(local_f, fps)

    # Attach connected lanes (V2/V3/A1-A8) with explicit FCP Audio Roles
    for tid, lane, it in connected_tracks:
        aid = it.get("assetId")
        rid = asset_ref_id.get(aid or "")
        if not rid:
            continue
        s_f = int(it.get("startFrame", 0))
        d_f = max(1, int(it.get("durationInFrames", 1)))
        trim_f = int(it.get("trimBeforeFrames", 0))
        name = str(it.get("label") or asset_display_name.get(aid or "") or (assets.get(aid or {}, {}).get("filename")) or it.get("id"))
        attrs: Dict[str, str] = {
            "ref": rid,
            "lane": str(lane),
            "name": name,
            "offset": _connected_offset(s_f),
            "duration": _fcpxml_time(d_f, fps),
            "start": _fcpxml_time(trim_f, fps),
            "tcFormat": "NDF",
        }
        if tid in audio_role_map:
            attrs["audioRole"] = audio_role_map[tid]
        c_el = ET.SubElement(first_spine_node, "asset-clip", **attrs)
        _apply_clip_extras(c_el, it)

    # Editable FCP <title> items for S1_SUBS captions (1-click toggleable via titles.captions Role)
    title_style_idx = 0
    for sub in subtitle_items:
        words = sub.get("words") or []
        phrase_text = " ".join(str(w.get("text") or "").strip() for w in words).strip()
        if not phrase_text:
            continue
        title_style_idx += 1
        ts_id = f"ts_sub_{title_style_idx}"
        s_f = int(sub.get("startFrame", 0))
        d_f = max(1, int(sub.get("durationInFrames", 1)))
        t_el = ET.SubElement(
            first_spine_node,
            "title",
            ref="r_basic_title",
            lane="3",
            name=phrase_text[:40],
            offset=_connected_offset(s_f),
            duration=_fcpxml_time(d_f, fps),
            start="0s",
            role="titles.captions",
        )
        txt_el = ET.SubElement(t_el, "text")
        ts_ref = ET.SubElement(txt_el, "text-style", ref=ts_id)
        ts_ref.text = phrase_text
        ts_def = ET.SubElement(t_el, "text-style-def", id=ts_id)
        ET.SubElement(ts_def, "text-style", font="Avenir Next", fontSize="48", fontColor="1 1 1 1", alignment="center")

    # 3-Layer FCP Magnetic Mask Sandwiches for V3_TITLES depth_title beats
    magnetic_sandwiches = 0
    for dt in depth_title_items:
        title_style_idx += 1
        ts_id = f"ts_depth_{title_style_idx}"
        s_f = int(dt.get("startFrame", 0))
        d_f = max(1, int(dt.get("durationInFrames", 1)))
        headline = str(dt.get("headline") or dt.get("label") or "TITLE")
        t_el = ET.SubElement(
            first_spine_node,
            "title",
            ref="r_basic_title",
            lane="2",
            name=f"DepthTitle: {headline[:32]}",
            offset=_connected_offset(s_f),
            duration=_fcpxml_time(d_f, fps),
            start="0s",
            role="titles.display",
        )
        txt_el = ET.SubElement(t_el, "text")
        ts_ref = ET.SubElement(txt_el, "text-style", ref=ts_id)
        ts_ref.text = headline
        ts_def = ET.SubElement(t_el, "text-style-def", id=ts_id)
        ET.SubElement(ts_def, "text-style", font="Avenir Next", fontSize="120", fontColor="1 1 1 1", alignment="center")

        # Lane 4: Frame-synced muted foreground duplicate tagged for 1-click FCP Magnetic Mask
        target_v = v1_by_id.get(str(dt.get("targetVideoClipId") or ""))
        if target_v:
            taid = target_v.get("assetId")
            trid = asset_ref_id.get(taid or "")
            if trid:
                v_start = int(target_v.get("startFrame", 0))
                v_trim = int(target_v.get("trimBeforeFrames", 0))
                fg_trim = max(0, v_trim + (s_f - v_start))
                fg_el = ET.SubElement(
                    first_spine_node,
                    "asset-clip",
                    ref=trid,
                    lane="4",
                    name=f"{assets.get(taid or {}, {}).get('filename') or taid} (Magnetic Mask FG)",
                    offset=_connected_offset(s_f),
                    duration=_fcpxml_time(d_f, fps),
                    start=_fcpxml_time(fg_trim, fps),
                    tcFormat="NDF",
                )
                ET.SubElement(fg_el, "adjust-volume", amount="-96dB")
                ET.SubElement(
                    fg_el,
                    "marker",
                    start=_fcpxml_time(fg_trim, fps),
                    duration=_fcpxml_time(1, fps),
                    value="Apply FCP Magnetic Mask on foreground subject",
                )
                magnetic_sandwiches += 1

    # Editable FCP <title> items for poeticHook intro words (lane 2, titles.display)
    poetic_hook_titles = 0
    for ph_start_f, ph_dur_f, ph_words in poetic_hook_specs:
        step_f = max(1, ph_dur_f // max(1, len(ph_words)))
        for idx, word in enumerate(ph_words):
            w_start_f = ph_start_f + idx * step_f
            w_dur_f = (ph_start_f + ph_dur_f - w_start_f) if idx == len(ph_words) - 1 else step_f
            if w_dur_f < 1:
                continue
            title_style_idx += 1
            ts_id = f"ts_hook_{title_style_idx}"
            t_el = ET.SubElement(
                first_spine_node,
                "title",
                ref="r_basic_title",
                lane="2",
                name=f"Hook: {word[:32]}",
                offset=_connected_offset(w_start_f),
                duration=_fcpxml_time(w_dur_f, fps),
                start="0s",
                role="titles.display",
            )
            txt_el = ET.SubElement(t_el, "text")
            ts_ref = ET.SubElement(txt_el, "text-style", ref=ts_id)
            ts_ref.text = word
            ts_def = ET.SubElement(t_el, "text-style-def", id=ts_id)
            ET.SubElement(ts_def, "text-style", font="Georgia", fontSize="72", fontColor="1 1 1 1", alignment="center")
            poetic_hook_titles += 1

    # Add markers for review notes & open human annotations
    for note in (project.get("editorialReview") or {}).get("notes") or []:
        s_f = int(note.get("startFrame", 0))
        ET.SubElement(
            first_spine_node,
            "marker",
            start=_connected_offset(s_f),
            duration=_fcpxml_time(1, fps),
            value=str(note.get("headline") or "Review Note"),
            note=str(note.get("prescription") or ""),
        )
    for ann in (project.get("editorialReview") or {}).get("annotations") or []:
        if ann.get("status") == "resolved":
            continue
        fr = ann.get("frameRange") or [0, 1]
        ET.SubElement(
            first_spine_node,
            "marker",
            start=_connected_offset(int(fr[0])),
            duration=_fcpxml_time(max(1, int(fr[1]) - int(fr[0])), fps),
            value=f"Markup: {', '.join(ann.get('tags') or [])}",
            note=str(ann.get("note") or ""),
        )

    raw_xml = ET.tostring(root, encoding="utf-8")
    # Validate well-formedness
    ET.fromstring(raw_xml)
    pretty = minidom.parseString(raw_xml).toprettyxml(indent="  ", encoding="utf-8").decode("utf-8")
    # Insert standard FCPXML DOCTYPE after XML declaration
    lines = pretty.splitlines()
    if lines and lines[0].startswith("<?xml"):
        lines.insert(1, "<!DOCTYPE fcpxml>")
    final_xml = "\n".join(lines) + "\n"

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(final_xml, encoding="utf-8")
    return {
        "originalsLinked": originals_linked,
        "proxiesLinked": proxies_linked,
        "subtitleTitles": len(subtitle_items),
        "poeticHookTitles": poetic_hook_titles,
        "magneticMaskSandwiches": magnetic_sandwiches,
        "v1AudioMuted": mute_v1_camera_audio,
        "extractedAudioFiles": extracted_audio_files,
    }


def export_color_strip(
    project: Dict[str, Any],
    project_path: Path,
    out_dir: Path,
    handle_frames: int = 15,
    prefer_originals: bool = True,
    library_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Export an FCP Color Strip (.fcpxml + color_strip_manifest.json):
    Every active V1_MAIN / V2_OVERLAY video & photo clip placed back-to-back at 1080p
    with +handle_frames before/after, ZERO audio, ZERO transitions, ZERO titles/crops.
    The editor color-grades per clip in Final Cut Pro, exports ONE single ProRes/MP4 file
    (`graded/color_strip_graded.mov`), and `ingest-color-strip` slices it cleanly back
    into per-clip graded assets for Video Studio final compositing.
    """
    meta = project.get("meta") or {}
    fps = int(meta.get("fps") or 24)
    width = int(meta.get("width") or 1080)
    height = int(meta.get("height") or 1920)
    title = str(meta.get("title") or project.get("projectId") or "Color Strip")
    assets = project.get("assets") or {}
    tracks = project.get("tracks") or []

    visual_items: List[Dict[str, Any]] = []
    for tr in tracks:
        if tr.get("muted") or tr.get("visible") is False:
            continue
        if tr.get("id") not in ("V1_MAIN", "V2_OVERLAY"):
            continue
        for it in sorted(tr.get("items") or [], key=lambda x: int(x.get("startFrame", 0))):
            if it.get("muted"):
                continue
            if it.get("type") in ("video", "photo") and it.get("assetId") in assets:
                visual_items.append(it)

    root = ET.Element("fcpxml", version="1.10")
    resources = ET.SubElement(root, "resources")
    ET.SubElement(
        resources,
        "format",
        id="r1",
        name=f"FFVideoFormat{width}x{height}p{fps}",
        frameDuration=f"1/{fps}s",
        width=str(width),
        height=str(height),
        colorSpace="1-1-1 (Rec. 709)",
    )

    asset_ref_id: Dict[str, str] = {}
    originals_linked = 0
    proxies_linked = 0
    next_r = 2

    for it in visual_items:
        aid = str(it["assetId"])
        if aid in asset_ref_id:
            continue
        a = assets[aid]
        rid = f"r{next_r}"
        next_r += 1
        asset_ref_id[aid] = rid
        master_p = a.get("masterPath") or ""
        proxy_p = a.get("proxyPath") or ""
        if prefer_originals and master_p and Path(master_p).exists():
            src_path = master_p
            originals_linked += 1
        elif proxy_p and Path(proxy_p).exists():
            src_path = proxy_p
            proxies_linked += 1
        else:
            src_path = master_p or proxy_p
            if src_path:
                proxies_linked += 1
        dur_f = max(1, int(a.get("durationFrames") or fps * 3))
        is_photo = a.get("kind") == "photo" or it.get("type") == "photo"
        attrs = {
            "id": rid,
            "name": str(a.get("filename") or aid),
            "start": "0s",
            "duration": "0s" if is_photo else _fcpxml_time(dur_f, fps),
            "hasVideo": "1",
            "hasAudio": "0",
            "format": "r1",
        }
        asset_el = ET.SubElement(resources, "asset", **attrs)
        if src_path:
            ET.SubElement(asset_el, "media-rep", kind="original-media", src=_file_uri(src_path))

    lib_attrs: Dict[str, str] = {}
    if library_path:
        lib_attrs["location"] = _file_uri(library_path)
    lib = ET.SubElement(root, "library", **lib_attrs)
    ev = ET.SubElement(lib, "event", name=f"Color Strip — {meta.get('dayFolder') or 'Video Studio'}")
    proj_el = ET.SubElement(ev, "project", name=f"{title} [COLOR STRIP]")

    segments: List[Dict[str, Any]] = []
    strip_cursor = 0
    spine_nodes: List[Tuple[str, Dict[str, str], str]] = []

    for idx, it in enumerate(visual_items):
        clip_id = str(it.get("id") or f"clip_{idx}")
        aid = str(it["assetId"])
        a = assets[aid]
        rid = asset_ref_id[aid]
        is_photo = a.get("kind") == "photo" or it.get("type") == "photo"
        clip_dur_f = max(1, int(it.get("durationInFrames") or fps))

        if is_photo:
            win_start_f = 0
            # Give at least 12 frames on the color strip so it's easy to select & grade in FCP
            win_dur_f = max(clip_dur_f, 12)
            node_tag = "video"
            node_attrs = {
                "ref": rid,
                "name": f"{idx + 1:02d}_{clip_id}_{a.get('filename') or aid}",
                "offset": _fcpxml_time(strip_cursor, fps),
                "start": "0s",
                "duration": _fcpxml_time(win_dur_f, fps),
            }
        else:
            rate = float(it.get("playbackRate") or 1.0)
            trim_f = max(0, int(it.get("trimBeforeFrames") or 0))
            src_span_f = max(1, int(round(clip_dur_f * rate)))
            asset_dur_f = max(trim_f + src_span_f, int(a.get("durationFrames") or (trim_f + src_span_f)))
            win_start_f = max(0, trim_f - handle_frames)
            win_end_f = min(asset_dur_f, trim_f + src_span_f + handle_frames)
            win_dur_f = max(1, win_end_f - win_start_f)
            node_tag = "asset-clip"
            node_attrs = {
                "ref": rid,
                "name": f"{idx + 1:02d}_{clip_id}_{a.get('filename') or aid}",
                "offset": _fcpxml_time(strip_cursor, fps),
                "start": _fcpxml_time(win_start_f, fps),
                "duration": _fcpxml_time(win_dur_f, fps),
                "audioRole": "dialogue",
            }

        segments.append({
            "index": idx,
            "clipId": clip_id,
            "assetId": aid,
            "filename": str(a.get("filename") or aid),
            "kind": "photo" if is_photo else "video",
            "stripStartFrame": strip_cursor,
            "stripDurationFrames": win_dur_f,
            "winStartFrame": win_start_f,
            "winDurFrames": win_dur_f,
            "trimBeforeFrames": 0 if is_photo else int(it.get("trimBeforeFrames") or 0),
            "clipDurationFrames": clip_dur_f,
        })
        spine_nodes.append((node_tag, node_attrs, clip_id))
        strip_cursor += win_dur_f

    seq = ET.SubElement(
        proj_el,
        "sequence",
        format="r1",
        duration=_fcpxml_time(max(1, strip_cursor), fps),
        tcStart="0s",
        tcFormat="NDF",
        audioLayout="stereo",
        audioRate="48k",
    )
    spine = ET.SubElement(seq, "spine")
    for tag, attrs, clip_id in spine_nodes:
        el = ET.SubElement(spine, tag, **attrs)
        ET.SubElement(el, "keyword", start=attrs["start"], duration=attrs["duration"], value=f"clip:{clip_id}")

    raw_xml = ET.tostring(root, encoding="utf-8")
    ET.fromstring(raw_xml)
    pretty = minidom.parseString(raw_xml).toprettyxml(indent="  ", encoding="utf-8").decode("utf-8")
    lines = pretty.splitlines()
    if lines and lines[0].startswith("<?xml"):
        lines.insert(1, "<!DOCTYPE fcpxml>")
    final_xml = "\n".join(lines) + "\n"

    out_dir.mkdir(parents=True, exist_ok=True)
    graded_dir = project_path.parent / "graded"
    graded_dir.mkdir(parents=True, exist_ok=True)

    fcpxml_path = out_dir / "color_strip.fcpxml"
    manifest_path = out_dir / "color_strip_manifest.json"
    fcpxml_path.write_text(final_xml, encoding="utf-8")

    manifest = {
        "schemaVersion": 1,
        "projectId": project.get("projectId") or project_path.parent.name,
        "fps": fps,
        "width": width,
        "height": height,
        "handleFrames": handle_frames,
        "totalFrames": strip_cursor,
        "expectedGradedOutputPath": str(graded_dir / "color_strip_graded.mov"),
        "segments": segments,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    # Persist manifest link into project.json metadata
    project.setdefault("meta", {})["colorStripManifestPath"] = str(manifest_path)
    project_path.write_text(json.dumps(project, indent=2), encoding="utf-8")

    return {
        "fcpxmlPath": str(fcpxml_path),
        "manifestPath": str(manifest_path),
        "expectedGradedOutputPath": str(graded_dir / "color_strip_graded.mov"),
        "segmentCount": len(segments),
        "totalFrames": strip_cursor,
        "totalSec": round(strip_cursor / float(fps), 2),
        "originalsLinked": originals_linked,
        "proxiesLinked": proxies_linked,
    }


def ingest_color_strip(
    project: Dict[str, Any],
    project_path: Path,
    graded_video_path: Optional[str] = None,
    manifest_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Split a single FCP-exported color strip (ProRes 422 LT / H.264 `.mov`/`.mp4`) back into
    per-clip graded files using `color_strip_manifest.json`, and wire `meta.gradedClipsByClipId`
    into `project.json` so Video Studio composites transitions, Remotion graphics, optical finish,
    subtitles, and -14 LUFS audio on top of the editor's per-clip grades.
    """
    meta = project.get("meta") or {}
    m_path = Path(
        manifest_path
        or meta.get("colorStripManifestPath")
        or (project_path.parent / "exports" / "color_strip_manifest.json")
    )
    if not m_path.exists():
        raise FileNotFoundError(f"color_strip_manifest.json not found: {m_path}")
    manifest = json.loads(m_path.read_text(encoding="utf-8"))

    graded_dir = project_path.parent / "graded"
    src_path: Optional[Path] = Path(graded_video_path) if graded_video_path else None
    if src_path is None:
        default_mov = Path(manifest.get("expectedGradedOutputPath") or (graded_dir / "color_strip_graded.mov"))
        if default_mov.exists():
            src_path = default_mov
        elif graded_dir.exists():
            cands = sorted(
                [p for p in graded_dir.iterdir() if p.is_file() and p.suffix.lower() in (".mov", ".mp4")],
                key=lambda p: p.stat().st_mtime,
                reverse=True,
            )
            if cands:
                src_path = cands[0]
    if src_path is None or not src_path.exists():
        raise FileNotFoundError(
            f"Graded color strip export not found. Export once from FCP to {graded_dir / 'color_strip_graded.mov'}"
        )

    fps = int(manifest.get("fps") or meta.get("fps") or 24)
    clips_dir = graded_dir / "clips"
    clips_dir.mkdir(parents=True, exist_ok=True)
    graded_map: Dict[str, Dict[str, Any]] = {}
    segments = manifest.get("segments") or []

    for i, seg in enumerate(segments):
        clip_id = str(seg["clipId"])
        kind = str(seg.get("kind") or "video")
        s_start_f = int(seg["stripStartFrame"])
        s_dur_f = max(1, int(seg["stripDurationFrames"]))
        win_start_f = int(seg.get("winStartFrame") or 0)
        ss_sec = s_start_f / float(fps)
        dur_sec = s_dur_f / float(fps)

        if kind == "photo":
            # Grab crisp middle frame of the graded still segment as lossless PNG
            mid_sec = (s_start_f + s_dur_f / 2.0) / float(fps)
            out_file = clips_dir / f"{clip_id}_graded.png"
            subprocess.run([
                "ffmpeg", "-y", "-v", "error",
                "-ss", f"{mid_sec:.5f}", "-i", str(src_path),
                "-frames:v", "1", str(out_file),
            ], check=True)
        else:
            out_file = clips_dir / f"{clip_id}_graded.mp4"
            subprocess.run([
                "ffmpeg", "-y", "-v", "error",
                "-ss", f"{ss_sec:.5f}", "-t", f"{dur_sec:.5f}",
                "-i", str(src_path),
                "-an", "-r", str(fps),
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "14",
                "-pix_fmt", "yuv420p",
                "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
                "-movflags", "+faststart",
                str(out_file),
            ], check=True)

        graded_map[clip_id] = {
            "conformedPath": str(out_file),
            "winStartFrame": win_start_f,
        }
        emit_progress(int(10 + 85 * ((i + 1) / max(1, len(segments)))), f"Split graded clip {i + 1}/{len(segments)}")

    # Persist gradedClipsByClipId into project.json & bump revision
    project.setdefault("meta", {})["gradedClipsByClipId"] = graded_map
    project["revision"] = int(project.get("revision") or 1) + 1
    project_path.write_text(json.dumps(project, indent=2), encoding="utf-8")

    return {
        "gradedVideoPath": str(src_path),
        "manifestPath": str(m_path),
        "gradedClipCount": len(graded_map),
        "gradedClipsDir": str(clips_dir),
        "gradedClipsByClipId": graded_map,
    }


def cmd_export(jargs: Dict[str, Any]) -> Dict[str, Any]:
    project_path = jargs.get("projectPath") or jargs.get("projectJsonPath") or jargs.get("project")
    if not project_path or not Path(project_path).exists():
        raise FileNotFoundError(f"project.json not found: {project_path}")

    p_path = Path(project_path)
    project = json.loads(p_path.read_text(encoding="utf-8"))
    proj_id = project.get("projectId") or p_path.parent.name
    rev = int(project.get("revision") or 1)
    prefer_originals = bool(jargs.get("preferOriginals", True))

    out_dir = Path(jargs.get("outputDir") or (p_path.parent / "renders"))
    out_dir.mkdir(parents=True, exist_ok=True)
    basename = str(jargs.get("basename") or f"{proj_id}_rev{rev}")

    only_fcpxml = bool(jargs.get("onlyFcpxml", False))
    otio_path = out_dir / f"{basename}.otio"
    fcpxml_path = out_dir / f"{basename}.fcpxml"

    track_count = len(project.get("tracks") or [])
    clip_count = sum(len(tr.get("items") or []) for tr in (project.get("tracks") or []))
    if not only_fcpxml:
        emit_progress(25, "Exporting OpenTimelineIO (.otio)")
        track_count, clip_count = export_otio(project, otio_path)

    emit_progress(75, "Exporting Final Cut Pro FCPXML v1.10 (.fcpxml)")
    fcp_stats = export_fcpxml_v1_10(project, fcpxml_path, prefer_originals=prefer_originals)

    emit_progress(100, "OTIO & FCPXML export complete")
    return {
        **({"otioPath": str(otio_path)} if not only_fcpxml else {}),
        "fcpxmlPath": str(fcpxml_path),
        "trackCount": track_count,
        "clipCount": clip_count,
        "fcpxmlVersion": "1.10",
        **fcp_stats,
    }


def cmd_export_color_strip(jargs: Dict[str, Any]) -> Dict[str, Any]:
    project_path = jargs.get("projectPath") or jargs.get("projectJsonPath") or jargs.get("project")
    if not project_path or not Path(project_path).exists():
        raise FileNotFoundError(f"project.json not found: {project_path}")
    p_path = Path(project_path)
    project = json.loads(p_path.read_text(encoding="utf-8"))
    out_dir = Path(jargs.get("outputDir") or (p_path.parent / "exports"))
    handle_frames = int(jargs.get("handleFrames", 15))
    prefer_originals = bool(jargs.get("preferOriginals", True))
    library_path = jargs.get("libraryPath")
    emit_progress(35, "Building FCP Color Strip (.fcpxml + manifest)")
    res = export_color_strip(
        project=project,
        project_path=p_path,
        out_dir=out_dir,
        handle_frames=handle_frames,
        prefer_originals=prefer_originals,
        library_path=library_path,
    )
    emit_progress(100, "Color Strip export complete")
    return res


def cmd_ingest_color_strip(jargs: Dict[str, Any]) -> Dict[str, Any]:
    project_path = jargs.get("projectPath") or jargs.get("projectJsonPath") or jargs.get("project")
    if not project_path or not Path(project_path).exists():
        raise FileNotFoundError(f"project.json not found: {project_path}")
    p_path = Path(project_path)
    project = json.loads(p_path.read_text(encoding="utf-8"))
    emit_progress(10, "Splitting FCP graded color strip into per-clip assets")
    res = ingest_color_strip(
        project=project,
        project_path=p_path,
        graded_video_path=jargs.get("gradedVideoPath"),
        manifest_path=jargs.get("manifestPath"),
    )
    emit_progress(100, "Graded clips ingested into project.json")
    return res


def main() -> int:
    parser = build_cli_parser(
        "Video Studio OTIO, FCPXML & Color Strip Exporter",
        subcommands=["export", "export-color-strip", "ingest-color-strip"],
    )
    parser.add_argument("--project", dest="project", default=None)
    parser.add_argument("--output-dir", dest="output_dir", default=None)
    argv = sys.argv[1:]
    if argv and argv[0].startswith("-"):
        argv = ["export"] + argv
    args = parser.parse_args(argv)
    try:
        jargs = parse_json_args(args.json_args)
        if args.project:
            jargs["projectPath"] = args.project
        if args.output_dir:
            jargs["outputDir"] = args.output_dir
        if args.subcommand == "export-color-strip":
            res = cmd_export_color_strip(jargs)
        elif args.subcommand == "ingest-color-strip":
            res = cmd_ingest_color_strip(jargs)
        else:
            res = cmd_export(jargs)
        emit_result(res)
        return 0
    except Exception as exc:
        emit_error(str(exc))
        return 1


if __name__ == "__main__":
    sys.exit(main())
