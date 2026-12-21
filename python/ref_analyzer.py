#!/usr/bin/env python3
"""Reference Vault Craft Deconstructor: native-frame scan, Demucs dual-band peaks, mlx_whisper, 5-color palette."""

from __future__ import annotations

import datetime
import json
import math
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image
from scipy.signal import butter, sosfiltfilt

from native_reference import analyze as native_analysis
from common import (
    DEMUCS_PYTHON,
    REFERENCE_VAULT_DIR,
    atomic_write_json,
    build_cli_parser,
    emit_error,
    emit_progress,
    emit_result,
    parse_json_args,
    probe_media_summary,
)

SR = 48000


def _slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s[:36] or "reference"


def _apply_analysis(card, result):
    telemetry = card["telemetry"]
    cuts = result["cuts"]
    telemetry.update(cuts=cuts, phases=result["phases"], fps=result["fps"],
                     frameCount=result["frameCount"], rotation=result["rotation"],
                     avgShotLengthSec=round(result["durationSec"]/len(cuts), 3),
                     pacingCurve=_classify_pacing(cuts))
    audio = telemetry["audio"]
    audio.update(result["audio"])
    peaks_file = Path(card["files"]["peaksPath"])
    peaks = json.loads(peaks_file.read_text()) if peaks_file.is_file() else {}
    bed = peaks.get("music", {})
    hz = peaks.get("peaksPerSec", 100)
    for cut in cuts:
        cut["stems"]["voice"] = any(
            w["startSec"] < cut["relSec"] + cut["shotDurSec"] and w["endSec"] > cut["relSec"]
            for w in audio["speechWindows"])
        if isinstance(bed, dict) and bed.get("max"):
            left = int(cut["relSec"] * hz)
            right = math.ceil((cut["relSec"] + cut["shotDurSec"]) * hz)
            active = max(bed["max"][left:right], default=0) >= 3
            # The stored non-vocal bed contains both music and location sound.
            nearby = any(cut["relSec"]-.35 <= t <= cut["relSec"]+cut["shotDurSec"]+.35
                         for t in audio["transientPeaksRelSec"])
            cut["stems"]["music"] = bool(active and nearby and audio["bpm"])
            cut["stems"]["ambience"] = active and not cut["stems"]["music"]
    audio["cutBeatSyncPct"] = round(100 * sum(c["trigger"] == "on_beat" for c in cuts[1:]) / max(1, len(cuts)-1), 1)


def cmd_deep(args):
    ref_id = args.get("refId")
    if ref_id and not re.fullmatch(r"[a-zA-Z0-9_-]+", ref_id):
        raise ValueError("Invalid reference ID")
    card = None
    if ref_id:
        folder = REFERENCE_VAULT_DIR / "cards" / ref_id
        card_file = folder / "ref.json"
        card = json.loads(card_file.read_text())
        source = Path(card["files"]["excerptProxyPath"])
    else:
        source = Path(args["sourcePath"])
    result = native_analysis(source, args.get("rotation", card["telemetry"].get("rotation") if card else None), card["telemetry"]["audio"]["speechWindows"] if card else [])
    cuts = result["cuts"]
    report = dict(source=str(source), fps=result["fps"], frames=result["frameCount"],
                  scanSeconds=result["scanSeconds"], rotation=result["rotation"],
                  shots=len(cuts), meanSec=round(result["durationSec"]/len(cuts), 3),
                  sub400ms=sum(c["shotDurSec"] < .4 for c in cuts), phases=result["phases"],
                  bpm=result["audio"]["bpm"], seamsSec=[round(c["relSec"], 3) for c in cuts[1:]])
    if card:
        old = card["telemetry"]
        report.update(beforeShots=len(old["cuts"]), beforeMeanSec=old["avgShotLengthSec"])
        _apply_analysis(card, result)
        strip = folder / f"filmstrip-{result['rotation']}.jpg"
        _build_filmstrip(source, cuts, strip, result["rotation"])
        card["files"]["filmstripPath"] = str(strip)
        atomic_write_json(card_file, card)
        index_file = REFERENCE_VAULT_DIR / "index.json"
        index = json.loads(index_file.read_text())
        for entry in index["cards"]:
            if entry["refId"] == ref_id:
                entry.update(avgShotLengthSec=old["avgShotLengthSec"], pacingCurve=old["pacingCurve"],
                             filmstripPath=str(strip), bpm=old["audio"]["bpm"], rotation=result["rotation"],
                             cutBeatSyncPct=old["audio"]["cutBeatSyncPct"])
        index["updatedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        atomic_write_json(index_file, index)
    return report


def _classify_pacing(cuts: List[Dict[str, float]]) -> str:
    if len(cuts) < 3:
        return "steady"
    durs = [c["shotDurSec"] for c in cuts]
    first_half = float(np.mean(durs[: len(durs) // 2]))
    second_half = float(np.mean(durs[len(durs) // 2 :]))
    if durs[0] < 1.8 and len(durs) >= 4 and np.mean(durs[:2]) < 0.7 * np.mean(durs[2:]):
        return "hook_burst_then_calm"
    if second_half < first_half * 0.8:
        return "accelerating"
    if second_half > first_half * 1.25:
        return "decelerating"
    return "steady"


def _build_filmstrip(excerpt_mp4, cuts, out_jpg, rotation=0):
    import cv2
    cap = cv2.VideoCapture(str(excerpt_mp4))
    targets = {c["startFrame"] + c["frames"]//2 for c in cuts}
    thumbs = []
    i = 0
    while cap.grab():
        if i in targets:
            ok, frame = cap.retrieve()
            if ok:
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                im = Image.fromarray(np.rot90(rgb, -rotation//90))
                im.thumbnail((180, 160))
                thumbs.append(im)
        i += 1
    cap.release()
    if not thumbs:
        raise ValueError("Unable to extract reference thumbnails")
    width, height = thumbs[0].size
    strip = Image.new("RGB", (width * len(thumbs), height))
    for i, thumb in enumerate(thumbs):
        strip.paste(thumb, (i*width, 0))
    strip.save(out_jpg, quality=90)
    return thumbs


def _extract_palette(images: List[Image.Image], k: int = 5) -> List[str]:
    if not images:
        return ["#13151A", "#38BDF8", "#FFA526", "#34D399", "#F4F4F5"]
    # Downscale and concatenate thumbnails, then quantize to 5 dominant hex swatches
    small = [im.resize((64, 64), Image.Resampling.BILINEAR) for im in images[:12]]
    canvas = Image.new("RGB", (64 * len(small), 64))
    for i, s in enumerate(small):
        canvas.paste(s, (i * 64, 0))
    pal_img = canvas.quantize(colors=k, method=Image.Quantize.MEDIANCUT)
    palette = pal_img.getpalette() or []
    counts = sorted(pal_img.getcolors() or [], reverse=True)
    hexes: List[str] = []
    for _, idx in counts[:k]:
        r = palette[idx * 3]
        g = palette[idx * 3 + 1]
        b = palette[idx * 3 + 2]
        hexes.append(f"#{r:02X}{g:02X}{b:02X}")
    return hexes


def _load_mono_48k(path: Path) -> np.ndarray:
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "pipe:1"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.float32).copy()


def _peaks_int8_1d(arr: np.ndarray, peaks_per_sec: int = 100) -> Tuple[List[int], List[int]]:
    hop = max(1, int(round(SR / float(peaks_per_sec))))
    n_bins = max(1, int(math.ceil(len(arr) / float(hop))))
    mins: List[int] = []
    maxs: List[int] = []
    for i in range(n_bins):
        seg = arr[i * hop : (i + 1) * hop]
        if len(seg) == 0:
            mins.append(0)
            maxs.append(0)
        else:
            mins.append(int(np.clip(round(float(np.min(seg)) * 127.0), -127, 127)))
            maxs.append(int(np.clip(round(float(np.max(seg)) * 127.0), -127, 127)))
    return mins, maxs


def _detect_beats_and_bpm(music: np.ndarray, sr: int = SR) -> Tuple[Optional[float], List[float]]:
    """Estimate BPM and beat timestamps from audio using STFT spectral-flux onset autocorrelation."""
    if len(music) < sr:
        return None, []
    # Downsample to 22050-like rate (~12000 Hz by decimation by 4) for fast STFT
    sig = music[::4].astype(np.float32)
    fs = sr / 4.0
    n_fft = 1024
    hop = 256  # ~21.3 ms per frame
    if len(sig) < n_fft * 4:
        return None, []

    win = np.hanning(n_fft).astype(np.float32)
    n_frames = 1 + (len(sig) - n_fft) // hop
    frames = np.lib.stride_tricks.as_strided(
        sig,
        shape=(n_frames, n_fft),
        strides=(sig.strides[0] * hop, sig.strides[0]),
    )
    mag = np.abs(np.fft.rfft(frames * win, axis=1))
    # Weight low-mid percussion/bass slightly more for beat clarity
    log_mag = np.log1p(mag * 10.0)
    flux = np.maximum(0.0, np.diff(log_mag, axis=0)).mean(axis=1)
    if len(flux) < 16 or float(np.max(flux)) <= 1e-6:
        return None, []

    # Normalize local onset envelope
    flux = flux - np.median(flux)
    flux = np.maximum(0.0, flux)
    fps_env = fs / hop

    # Autocorrelation over 65..165 BPM
    min_lag = max(1, int(round(fps_env * 60.0 / 165.0)))
    max_lag = min(len(flux) - 2, int(round(fps_env * 60.0 / 65.0)))
    if max_lag <= min_lag:
        return None, []

    f_zero = flux - float(np.mean(flux))
    ac = np.correlate(f_zero, f_zero, mode="full")[len(flux) - 1 :]
    # Mild perceptual prior favoring ~95-130 BPM
    lags = np.arange(min_lag, max_lag + 1)
    bpms = 60.0 * fps_env / lags
    prior = np.exp(-0.5 * ((np.log2(bpms / 112.0)) / 0.65) ** 2)
    scores = ac[min_lag : max_lag + 1] * prior
    best_idx = int(np.argmax(scores))
    best_lag = int(lags[best_idx])
    bpm = round(float(60.0 * fps_env / best_lag), 1)

    # Find best phase offset over one beat period
    best_phase = 0
    best_phase_score = -1.0
    for ph in range(best_lag):
        grid = np.arange(ph, len(flux), best_lag)
        sc = float(np.mean(flux[grid]))
        if sc > best_phase_score:
            best_phase_score = sc
            best_phase = ph

    # Snap each nominal beat to local onset maximum within ±2 frames (~42ms)
    beats: List[float] = []
    search_r = 2
    idx = best_phase
    while idx < len(flux):
        lo = max(0, idx - search_r)
        hi = min(len(flux), idx + search_r + 1)
        local_i = lo + int(np.argmax(flux[lo:hi]))
        t_sec = round(float((local_i + 1) * hop / fs), 3)
        if not beats or t_sec - beats[-1] >= 0.22:
            beats.append(t_sec)
        idx += best_lag

    return bpm, beats


def _measure_camera_motion(excerpt_mp4: Path, cuts: List[Dict[str, float]]) -> Dict[str, Any]:
    """Measure subtle zoom (scale %/s) and pan (%/s) via OpenCV sparse optical flow."""
    try:
        import cv2  # type: ignore

        cap = cv2.VideoCapture(str(excerpt_mp4))
        if not cap.isOpened():
            raise RuntimeError("Cannot open excerpt")
        fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
        w = cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 540.0
        h = cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 960.0
        diag = math.hypot(w, h)
        step = max(1, int(round(fps / 4.0)))  # ~4 Hz sampling
        dt = step / float(fps)

        # Build cut timestamps to skip optical flow across hard cuts
        cut_times = [c["relSec"] for c in cuts[1:]]

        scale_rates: List[float] = []
        pan_rates: List[float] = []
        prev_gray = None
        prev_t = 0.0
        frame_idx = 0

        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if frame_idx % step == 0:
                t_now = frame_idx / float(fps)
                gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                gray_small = cv2.resize(gray, (270, max(120, int(round(270 * h / max(1.0, w))))))
                if prev_gray is not None:
                    crossed_cut = any(prev_t <= ct <= t_now for ct in cut_times)
                    if not crossed_cut:
                        pts = cv2.goodFeaturesToTrack(prev_gray, maxCorners=80, qualityLevel=0.05, minDistance=12)
                        if pts is not None and len(pts) >= 8:
                            next_pts, status, _ = cv2.calcOpticalFlowPyrLK(prev_gray, gray_small, pts, None)
                            if next_pts is not None and status is not None:
                                good_old = pts[status.ravel() == 1]
                                good_new = next_pts[status.ravel() == 1]
                                if len(good_old) >= 6:
                                    M, _ = cv2.estimateAffinePartial2D(
                                        good_old, good_new, method=cv2.RANSAC, ransacReprojThreshold=3.0
                                    )
                                    if M is not None:
                                        scale = math.hypot(float(M[0, 0]), float(M[1, 0]))
                                        tx, ty = float(M[0, 2]), float(M[1, 2])
                                        scale_pct_s = abs(scale - 1.0) * 100.0 / max(0.05, dt)
                                        pan_pct_s = (math.hypot(tx, ty) / max(1.0, math.hypot(gray_small.shape[1], gray_small.shape[0]))) * 100.0 / max(0.05, dt)
                                        if scale_pct_s < 40.0 and pan_pct_s < 60.0:
                                            scale_rates.append(scale_pct_s)
                                            pan_rates.append(pan_pct_s)
                prev_gray = gray_small
                prev_t = t_now
            frame_idx += 1
        cap.release()

        med_scale = round(float(np.median(scale_rates)), 2) if scale_rates else 0.0
        med_pan = round(float(np.median(pan_rates)), 2) if pan_rates else 0.0
        has_subtle_zoom = med_scale >= 0.6
        if med_pan >= 6.0 and med_scale >= 3.0:
            style = "dynamic_handheld"
        elif med_pan >= 1.2 and med_scale >= 0.6:
            style = "pan_plus_zoom"
        elif med_scale >= 0.6:
            style = "subtle_push_pull"
        elif med_pan >= 1.2:
            style = "pan_only"
        else:
            style = "static"
        return {
            "medianScalePctPerSec": med_scale,
            "medianPanPctPerSec": med_pan,
            "hasSubtleZoom": has_subtle_zoom,
            "motionStyle": style,
        }
    except Exception:
        return {
            "medianScalePctPerSec": 0.0,
            "medianPanPctPerSec": 0.0,
            "hasSubtleZoom": False,
            "motionStyle": "static",
        }


def _compute_cut_beat_sync_pct(cuts: List[Dict[str, float]], beats: List[float], transients: List[float]) -> float:
    anchors = sorted(set(beats + transients))
    if len(cuts) <= 1 or not anchors:
        return 0.0
    cut_pts = [c["relSec"] for c in cuts[1:]]
    hits = 0
    for ct in cut_pts:
        if any(abs(ct - a) <= 0.12 for a in anchors):
            hits += 1
    return round(100.0 * hits / max(1, len(cut_pts)), 1)


def _classify_edit_mode(
    audio_tel: Dict[str, Any],
    captions: Dict[str, Any],
    duration_sec: float,
) -> str:
    wps = float(captions.get("wordsPerSecond") or 0.0)
    words = captions.get("words") or []
    speech_dur = sum(max(0.0, w["endSec"] - w["startSec"]) for w in (audio_tel.get("speechWindows") or []))
    speech_ratio = speech_dur / max(0.5, duration_sec)
    # Require real spoken cadence (not just singing lyrics picked up sparingly)
    if wps >= 1.35 and len(words) >= 12:
        return "mode_1_story"
    if wps >= 0.65 and speech_ratio >= 0.35 and len(words) >= 8:
        return "hybrid"
    return "mode_2_visual_music"


def _separate_vocals_and_music(excerpt_mp4: Path, skip_demucs: bool = False) -> Tuple[np.ndarray, np.ndarray, bool]:
    """Run Demucs htdemucs --two-stems=vocals via pipx venv, falling back to spectral band-split."""
    with tempfile.TemporaryDirectory() as tmp:
        wav_in = Path(tmp) / "audio.wav"
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-i", str(excerpt_mp4), "-vn", "-ac", "2", "-ar", str(SR), str(wav_in)],
            check=True,
        )
        if not skip_demucs and DEMUCS_PYTHON.exists():
            out_dir = Path(tmp) / "demucs_out"
            res = subprocess.run(
                [
                    str(DEMUCS_PYTHON), "-m", "demucs",
                    "-n", "htdemucs",
                    "--two-stems=vocals",
                    "-o", str(out_dir),
                    str(wav_in),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            vocals_wav = out_dir / "htdemucs" / "audio" / "vocals.wav"
            no_vocals_wav = out_dir / "htdemucs" / "audio" / "no_vocals.wav"
            if res.returncode == 0 and vocals_wav.exists() and no_vocals_wav.exists():
                return _load_mono_48k(vocals_wav), _load_mono_48k(no_vocals_wav), True

        # Graceful spectral band-split fallback (vocals: 280-3400Hz, music/bed: residual)
        full = _load_mono_48k(wav_in)
        if len(full) < 64:
            return full, np.zeros_like(full), False
        sos_vox = butter(4, [280, 3400], btype="bandpass", fs=SR, output="sos")
        vox = sosfiltfilt(sos_vox, full).astype(np.float32)
        mus = (full - vox).astype(np.float32)
        return vox, mus, False


def _analyze_audio_telemetry(excerpt_mp4: Path, vocals: np.ndarray, music: np.ndarray) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """Compute dual-channel peaks.json + speechWindows, musicEntryRelSec, voiceMusicOverlapSec, transients, LUFS."""
    v_min, v_max = _peaks_int8_1d(vocals, 100)
    m_min, m_max = _peaks_int8_1d(music, 100)
    dur_s = round(max(len(vocals), len(music)) / float(SR), 4)

    peaks_payload = {
        "sampleRate": SR,
        "peaksPerSec": 100,
        "durationSec": dur_s,
        "channels": 2,
        "vocals": {"min": v_min, "max": v_max},
        "music": {"min": m_min, "max": m_max},
    }

    # 100ms RMS windows for speech & music activity
    hop = int(0.1 * SR)
    n_win = max(1, min(len(vocals), len(music)) // hop)
    vox_db = np.array([
        20.0 * math.log10(float(np.sqrt(np.mean(vocals[i * hop : (i + 1) * hop] ** 2) + 1e-12)))
        for i in range(n_win)
    ])
    mus_db = np.array([
        20.0 * math.log10(float(np.sqrt(np.mean(music[i * hop : (i + 1) * hop] ** 2) + 1e-12)))
        for i in range(n_win)
    ])

    # Speech windows (> -36 dBFS)
    speech_active = vox_db > -36.0
    speech_windows: List[Dict[str, float]] = []
    in_seg = False
    s0 = 0.0
    for i, flag in enumerate(speech_active):
        t = i * 0.1
        if flag and not in_seg:
            in_seg = True
            s0 = t
        elif not flag and in_seg:
            in_seg = False
            if t - s0 >= 0.2:
                speech_windows.append({"startSec": round(s0, 2), "endSec": round(t, 2)})
    if in_seg:
        speech_windows.append({"startSec": round(s0, 2), "endSec": round(n_win * 0.1, 2)})

    # Music entry (> -38 dBFS)
    music_active = mus_db > -38.0
    music_entry: Optional[float] = None
    for i, flag in enumerate(music_active):
        if flag:
            music_entry = round(i * 0.1, 2)
            break

    # Voice/music overlap seconds
    overlap_bins = int(np.sum(speech_active & music_active))
    overlap_sec = round(overlap_bins * 0.1, 2)

    # Transient peaks in music/SFX stem (> 8 dB jump over local median)
    transients: List[float] = []
    if len(mus_db) > 3:
        med = float(np.median(mus_db))
        for i in range(1, len(mus_db) - 1):
            if mus_db[i] > med + 8.0 and mus_db[i] >= mus_db[i - 1] and mus_db[i] >= mus_db[i + 1]:
                t = round(i * 0.1, 2)
                if not transients or t - transients[-1] >= 0.4:
                    transients.append(t)

    # Integrated LUFS via ffmpeg ebur128
    res = subprocess.run(
        ["ffmpeg", "-v", "info", "-i", str(excerpt_mp4), "-af", "ebur128=framelog=quiet", "-f", "null", "-"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    m_i = re.findall(r"I:\s*(-?\d+(?:\.\d+)?)\s*LUFS", res.stderr or "")
    lufs = float(m_i[-1]) if m_i else -16.0

    bpm, beat_times = _detect_beats_and_bpm(music, sr=SR)

    audio_telemetry = {
        "integratedLufs": round(lufs, 2),
        "speechWindows": speech_windows,
        "musicEntryRelSec": music_entry,
        "voiceMusicOverlapSec": overlap_sec,
        "transientPeaksRelSec": transients[:20],
        "bpm": bpm,
        "beatTimesSec": beat_times[:120],
    }
    return peaks_payload, audio_telemetry


def _transcribe_excerpt(excerpt_mp4: Path, duration_sec: float) -> Dict[str, Any]:
    try:
        import mlx_whisper  # type: ignore

        res = mlx_whisper.transcribe(
            str(excerpt_mp4),
            path_or_hf_repo="mlx-community/whisper-large-v3-turbo",
            word_timestamps=True,
        )
        words: List[Dict[str, Any]] = []
        for seg in res.get("segments", []) or []:
            for w in seg.get("words", []) or []:
                txt = str(w.get("word") or "").strip()
                if not txt:
                    continue
                words.append({
                    "word": txt,
                    "startSec": round(float(w.get("start") or 0.0), 3),
                    "endSec": round(float(w.get("end") or w.get("start") or 0.0), 3),
                })
        transcript = str(res.get("text") or "").strip()
        wps = round(len(words) / max(0.5, duration_sec), 2)
        return {"wordsPerSecond": wps, "transcript": transcript, "words": words}
    except Exception:
        return {"wordsPerSecond": 0.0, "transcript": "", "words": []}


def cmd_analyze(jargs: Dict[str, Any]) -> Dict[str, Any]:
    source_path = Path(jargs.get("sourcePath") or jargs.get("path") or "")
    if not source_path.exists():
        raise FileNotFoundError(f"Reference source video not found: {source_path}")

    title = str(jargs.get("title") or source_path.stem)
    creator = jargs.get("creator")
    tags = list(jargs.get("tags") or [])
    human_note = str(jargs.get("humanNote") or "")

    info = probe_media_summary(source_path)
    total_dur = max(0.2, info["duration"] or 1.0)
    in_sec = max(0.0, float(jargs.get("inSec") or 0.0))
    out_sec = float(jargs.get("outSec") or total_dur)
    out_sec = min(total_dur, max(in_sec + 0.25, out_sec))
    dur_sec = round(out_sec - in_sec, 3)

    now = datetime.datetime.now(datetime.timezone.utc)
    date_tag = now.strftime("%Y%m%d")
    ref_id = str(jargs.get("refId") or f"ref-{date_tag}-{uuid.uuid4().hex[:6]}")

    raw_dir = REFERENCE_VAULT_DIR / "raw"
    card_dir = REFERENCE_VAULT_DIR / "cards" / ref_id
    raw_dir.mkdir(parents=True, exist_ok=True)
    card_dir.mkdir(parents=True, exist_ok=True)

    # Copy original into references/raw/ if not already there
    dest_raw = raw_dir / source_path.name
    if source_path.resolve() != dest_raw.resolve() and not dest_raw.exists():
        shutil.copy2(source_path, dest_raw)

    excerpt_mp4 = card_dir / "excerpt_proxy.mp4"
    filmstrip_jpg = card_dir / "filmstrip.jpg"
    peaks_json = card_dir / "peaks.json"
    ref_json = card_dir / "ref.json"

    emit_progress(15, "Trimming 540p excerpt_proxy.mp4")
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-ss", f"{in_sec:.3f}",
            "-t", f"{dur_sec:.3f}",
            "-i", str(source_path),
            "-vf", "scale=540:-2:flags=lanczos",
            "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "160k", "-ar", str(SR), "-ac", "2",
            "-movflags", "+faststart",
            str(excerpt_mp4),
        ],
        check=True,
    )

    emit_progress(35, "Detecting scene cuts and building filmstrip.jpg")
    deep = native_analysis(excerpt_mp4)
    cuts = deep["cuts"]
    avg_shot = round(float(np.mean([c["shotDurSec"] for c in cuts])), 2) if cuts else dur_sec
    pacing_curve = _classify_pacing(cuts)
    thumbs = _build_filmstrip(excerpt_mp4, cuts, filmstrip_jpg, deep["rotation"])
    palette = _extract_palette(thumbs, k=5)

    emit_progress(50, "Measuring optical-flow camera motion (pan & subtle zoom)")
    motion_tel = _measure_camera_motion(excerpt_mp4, cuts)

    emit_progress(60, "Separating vocals & music stems (Demucs / spectral fallback)")
    skip_demucs = bool(jargs.get("skipDemucs", False))
    vocals, music, used_demucs = _separate_vocals_and_music(excerpt_mp4, skip_demucs=skip_demucs)
    peaks_payload, audio_tel = _analyze_audio_telemetry(excerpt_mp4, vocals, music)
    cut_beat_sync_pct = _compute_cut_beat_sync_pct(
        cuts,
        audio_tel.get("beatTimesSec") or [],
        audio_tel.get("transientPeaksRelSec") or [],
    )
    audio_tel["cutBeatSyncPct"] = cut_beat_sync_pct
    atomic_write_json(peaks_json, peaks_payload, indent=None)

    emit_progress(80, "Transcribing reference cadence with mlx_whisper")
    captions = _transcribe_excerpt(excerpt_mp4, dur_sec)
    edit_mode = _classify_edit_mode(audio_tel, captions, dur_sec)

    # Auto-tag mode, motion, and beat-sync while preserving valid ReferenceTagSchema values
    auto_tags = list(tags)
    mode_tag = "mode-1-story" if edit_mode == "mode_1_story" else "mode-2-visual-music"
    if mode_tag not in auto_tags:
        auto_tags.append(mode_tag)
    if motion_tel.get("hasSubtleZoom") and "camera-motion" not in auto_tags:
        auto_tags.append("camera-motion")
    if cut_beat_sync_pct >= 45.0 and "beat-sync" not in auto_tags:
        auto_tags.append("beat-sync")
    if "pacing" not in auto_tags:
        auto_tags.append("pacing")
    tags = auto_tags

    ex_info = probe_media_summary(excerpt_mp4)
    w, h = ex_info["width"] or 540, ex_info["height"] or 960
    aspect = "9:16" if h > w else ("16:9" if w > h else "1:1")

    card: Dict[str, Any] = {
        "refId": ref_id,
        "createdAt": now.isoformat().replace("+00:00", "Z"),
        "title": title,
        "sourceFilename": dest_raw.name,
        "inSec": round(in_sec, 3),
        "outSec": round(out_sec, 3),
        "durationSec": dur_sec,
        "tags": tags,
        "editMode": edit_mode,
        "humanNote": human_note,
        "telemetry": {
            "aspectRatio": aspect,
            "fps": ex_info["fps"] or 30.0,
            "cuts": cuts,
            "avgShotLengthSec": avg_shot,
            "pacingCurve": pacing_curve,
            "audio": audio_tel,
            "motion": motion_tel,
            "captions": captions,
            "dominantHexPalette": palette,
        },
        "files": {
            "excerptProxyPath": str(excerpt_mp4),
            "filmstripPath": str(filmstrip_jpg),
            "peaksPath": str(peaks_json),
        },
    }
    if creator:
        card["creator"] = str(creator)

    _apply_analysis(card, deep)
    atomic_write_json(ref_json, card)

    emit_progress(95, "Updating Reference Vault index.json")
    index_path = REFERENCE_VAULT_DIR / "index.json"
    if index_path.exists():
        index_data = json.loads(index_path.read_text(encoding="utf-8"))
    else:
        index_data = {"schemaVersion": 1, "updatedAt": "", "cards": []}

    summary_entry = {
        "refId": ref_id,
        "createdAt": card["createdAt"],
        "title": title,
        "creator": creator or "",
        "durationSec": dur_sec,
        "tags": tags,
        "editMode": edit_mode,
        "humanNote": human_note,
        "avgShotLengthSec": card["telemetry"]["avgShotLengthSec"],
        "rotation": deep["rotation"],
        "pacingCurve": pacing_curve,
        "bpm": audio_tel.get("bpm"),
        "cutBeatSyncPct": audio_tel["cutBeatSyncPct"],
        "motionStyle": motion_tel.get("motionStyle"),
        "musicEntryRelSec": audio_tel["musicEntryRelSec"],
        "voiceMusicOverlapSec": audio_tel["voiceMusicOverlapSec"],
        "wordsPerSecond": captions["wordsPerSecond"],
        "dominantHexPalette": palette,
        "cardJsonPath": str(ref_json),
        "refJsonPath": str(ref_json),
        "filmstripPath": str(filmstrip_jpg),
        "excerptProxyPath": str(excerpt_mp4),
        "peaksPath": str(peaks_json),
    }

    cards_list = [c for c in (index_data.get("cards") or []) if c.get("refId") != ref_id]
    cards_list.insert(0, summary_entry)
    index_data["cards"] = cards_list
    index_data["updatedAt"] = now.isoformat().replace("+00:00", "Z")
    atomic_write_json(index_path, index_data)

    emit_progress(100, "Reference Craft Card ready")
    return {"card": card, "usedDemucs": used_demucs, "indexPath": str(index_path)}


def main() -> int:
    parser = build_cli_parser("Video Studio Reference Vault Analyzer", subcommands=["analyze", "ingest", "deep"])
    args = parser.parse_args()
    try:
        jargs = parse_json_args(args.json_args)
        res = cmd_deep(jargs) if args.subcommand == "deep" else cmd_analyze(jargs)
        emit_result(res)
        return 0
    except Exception as exc:
        emit_error(str(exc))
        return 1


if __name__ == "__main__":
    sys.exit(main())
