#!/usr/bin/env python3
"""Broadcast audio DSP, waveform peak generator, mlx_whisper word transcription, and -15 LUFS master mixer."""

from __future__ import annotations

import json
import math
import os
import re
import subprocess
import sys
import tempfile
import threading
import wave
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from scipy.signal import butter, sosfiltfilt

from common import (
    atomic_write_json,
    build_cli_parser,
    emit_error,
    emit_progress,
    emit_result,
    ensure_cache_dir,
    file_signature,
    frames_to_sec,
    parse_json_args,
    probe_media_summary,
    resolve_best_audio_source,
    sec_to_frames,
    sha256_key,
)

SR = 48000

# Pyrenees & HRP proper-noun dictionary (canonical spellings + common Whisper mishearings)
PROPER_NOUN_CORRECTIONS: List[Tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bgavani\b", re.I), "Gavarnie"),
    (re.compile(r"\bgavarny\b", re.I), "Gavarnie"),
    (re.compile(r"\bgavarnie\b", re.I), "Gavarnie"),
    (re.compile(r"\boulettes?\s+de\s+gaube\b", re.I), "Oulettes de Gaube"),
    (re.compile(r"\bbass?el+ance\b", re.I), "Bayssellance"),
    (re.compile(r"\bbayssellance\b", re.I), "Bayssellance"),
    (re.compile(r"\bhourquette\s+d['’]ossoue\b", re.I), "Hourquette d'Ossoue"),
    (re.compile(r"\bvignemale\b", re.I), "Vignemale"),
    (re.compile(r"\bwallon\b", re.I), "Wallon"),
    (re.compile(r"\bhexa[\s-]?trek\b", re.I), "Hexatrek"),
    (re.compile(r"\bdex[ae]?trophin\b", re.I), "dexketoprofen"),
    (re.compile(r"\bdexketoprofen\b", re.I), "dexketoprofen"),
    (re.compile(r"\bhermano\b", re.I), "Hermano"),
]

PYRENEES_INITIAL_PROMPT = (
    "HRP Pyrenees thru-hike vlog: Gavarnie, Oulettes de Gaube, Bayssellance, "
    "Hourquette d'Ossoue, Vignemale, Wallon, Hexatrek, dexketoprofen, Hermano."
)


def apply_proper_noun_dict(text: str) -> str:
    out = text
    for pattern, replacement in PROPER_NOUN_CORRECTIONS:
        out = pattern.sub(replacement, out)
    return out


def compute_peaks_int8(arr: np.ndarray, sr: int = SR, peaks_per_sec: int = 100) -> Dict[str, Any]:
    """Compute 100Hz min/max waveform envelope quantized to int8 [-127..127]."""
    if arr.ndim == 2:
        mono = np.mean(arr, axis=1).astype(np.float32)
    else:
        mono = arr.astype(np.float32)
    hop = max(1, int(round(sr / float(peaks_per_sec))))
    n_bins = max(1, int(math.ceil(len(mono) / float(hop))))
    mins: List[int] = []
    maxs: List[int] = []
    for i in range(n_bins):
        seg = mono[i * hop : (i + 1) * hop]
        if len(seg) == 0:
            mins.append(0)
            maxs.append(0)
        else:
            lo = int(np.clip(round(float(np.min(seg)) * 127.0), -127, 127))
            hi = int(np.clip(round(float(np.max(seg)) * 127.0), -127, 127))
            mins.append(lo)
            maxs.append(hi)
    return {
        "sampleRate": sr,
        "peaksPerSec": peaks_per_sec,
        "durationSec": round(len(mono) / float(sr), 4),
        "channels": 1,
        "min": mins,
        "max": maxs,
    }


def write_wav_pcm16(path: Path, arr: np.ndarray, sr: int = SR) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}")
    channels = 1 if arr.ndim == 1 else arr.shape[1]
    pcm = np.clip(arr * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(tmp), "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())
    os.replace(tmp, path)


def clean_audio_mono(
    path: str,
    start_s: Optional[float] = None,
    dur_s: Optional[float] = None,
    dsp_profile: str = "live_trail_48k",
    is_master_audio: bool = True,
    tempo: float = 1.0,
) -> np.ndarray:
    """Ported verbatim from Day 3 broadcast audio pipeline (render_day3_v1_main.py L142-215)."""
    is_live_trail = dsp_profile == "live_trail_48k"
    target_rms = 0.155 if is_live_trail else (0.160 if dsp_profile == "voiceover_clean" else 0.150)

    if is_live_trail:
        af_parts = [
            "highpass=f=140:poles=2",
            "highpass=f=115:poles=2",
            "equalizer=f=175:t=q:w=1.0:g=-3.5",
        ]
        # CRITICAL: Only run spectral denoise on 48 kHz master audio (never proxy fallback)
        if is_master_audio:
            af_parts.append("afftdn=nr=11:nf=-28:tn=1")
        af_parts += [
            "equalizer=f=2900:t=q:w=1.2:g=1.8",
            "acompressor=threshold=-20dB:ratio=2.2:attack=12:release=120",
        ]
        af = ",".join(af_parts)
    elif dsp_profile == "voiceover_clean":
        af = (
            "highpass=f=75,"
            "equalizer=f=240:t=q:w=1.2:g=-1.5,"
            "acompressor=threshold=-18dB:ratio=2.0:attack=10:release=100"
        )
    else:
        af = "anull"

    if abs(tempo - 1.0) > 1e-4:
        af = f"atempo={tempo:.4f}," + af

    cmd = ["ffmpeg", "-v", "error"]
    if start_s is not None and start_s > 0:
        cmd += ["-ss", f"{start_s:.4f}"]
    if dur_s is not None and dur_s > 0:
        cmd += ["-t", f"{dur_s:.4f}"]
    cmd += ["-i", path, "-vn"]
    if af != "anull":
        cmd += ["-af", af]
    cmd += ["-ac", "1", "-ar", str(SR), "-f", "f32le", "pipe:1"]

    raw = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout
    arr = np.frombuffer(raw, dtype=np.float32).copy()

    if dur_s is not None and dur_s > 0:
        target = int(round((dur_s / tempo) * SR))
        if len(arr) < target:
            arr = np.pad(arr, (0, target - len(arr)))
        arr = arr[:target]

    if is_live_trail and len(arr) > int(0.25 * SR):
        # 2-band dynamic 120-290 Hz vs 320-3200 Hz wind-thud suppressor
        sos_low = butter(4, [120, 290], btype="bandpass", fs=SR, output="sos")
        sos_vox = butter(4, [320, 3200], btype="bandpass", fs=SR, output="sos")
        low_band = sosfiltfilt(sos_low, arr).astype(np.float32)
        vox_band = sosfiltfilt(sos_vox, arr).astype(np.float32)
        win = int(0.025 * SR)
        kern = np.ones(win, dtype=np.float32) / win
        low_env = np.sqrt(np.convolve(low_band * low_band, kern, mode="same") + 1e-12)
        vox_env = np.sqrt(np.convolve(vox_band * vox_band, kern, mode="same") + 1e-12)
        ratio = low_env / (vox_env + 0.008)
        gain_low = np.clip(1.0 / (1.0 + np.maximum(0.0, ratio - 1.15) * 1.8), 0.20, 1.0)
        sm_k = np.ones(int(0.05 * SR), dtype=np.float32) / int(0.05 * SR)
        gain_low = np.convolve(gain_low, sm_k, mode="same")
        arr = (arr - low_band) + low_band * gain_low

        # Smooth speech-envelope non-speech wind-gap attenuator (-10 dB floor 0.316; 20ms attack / 180ms release)
        vox2 = sosfiltfilt(sos_vox, arr).astype(np.float32)
        env_abs = np.abs(vox2)
        att = float(np.exp(-1.0 / (0.020 * SR)))
        rel = float(np.exp(-1.0 / (0.180 * SR)))
        fol = np.zeros_like(env_abs)
        cur = 0.0
        for i in range(len(env_abs)):
            v = float(env_abs[i])
            cur = att * cur + (1.0 - att) * v if v > cur else rel * cur + (1.0 - rel) * v
            fol[i] = cur
        thr = float(np.percentile(fol, 42)) * 1.15
        gap_gain = np.where(
            fol >= thr,
            1.0,
            0.316 + 0.684 * np.clip(fol / max(thr, 1e-6), 0.0, 1.0) ** 2,
        )
        sm2 = np.ones(int(0.02 * SR), dtype=np.float32) / int(0.02 * SR)
        gap_gain = np.convolve(gap_gain.astype(np.float32), sm2, mode="same")
        arr = (arr * gap_gain).astype(np.float32)

    if dsp_profile in ("live_trail_48k", "voiceover_clean") and len(arr) > 0:
        hop = int(SR * 0.05)
        frames = [
            np.sqrt(np.mean(arr[i : i + hop] ** 2) + 1e-12)
            for i in range(0, max(1, len(arr) - hop), hop)
        ]
        active_rms = float(np.percentile(frames, 75)) if frames else 0.05
        if active_rms > 1e-4:
            arr *= min(3.5, target_rms / active_rms)

    return np.clip(arr, -0.92, 0.92)


def cmd_prepare_stem(jargs: Dict[str, Any]) -> Dict[str, Any]:
    emit_progress(5, "Resolving best audio source (48kHz raw master first)")
    master_path = jargs.get("masterPath") or jargs.get("master_path")
    proxy_path = jargs.get("proxyPath") or jargs.get("proxy_path") or jargs.get("sourcePath") or jargs.get("path")
    raw_day = jargs.get("rawDayFolder") or jargs.get("raw_day_folder")
    filename = jargs.get("filename")
    dsp_profile = jargs.get("dspProfile") or jargs.get("dsp_profile") or "live_trail_48k"
    start_s = jargs.get("startSec")
    dur_s = jargs.get("durSec")
    tempo = float(jargs.get("tempo") or 1.0)
    force = bool(jargs.get("force", False))

    src_path, is_master_audio = resolve_best_audio_source(master_path, proxy_path, raw_day, filename)

    stems_dir = ensure_cache_dir("stems")
    cache_key = sha256_key(
        "stem_v1",
        file_signature(src_path),
        dsp_profile,
        is_master_audio,
        start_s,
        dur_s,
        round(tempo, 4),
    )
    wav_path = stems_dir / f"{cache_key}.wav"
    peaks_path = stems_dir / f"{cache_key}.peaks.json"

    if wav_path.exists() and peaks_path.exists() and not force:
        emit_progress(100, "Loaded cached cleaned stem")
        peaks_meta = json.loads(peaks_path.read_text(encoding="utf-8"))
        return {
            "cacheKey": cache_key,
            "sourcePath": src_path,
            "isMasterAudio": is_master_audio,
            "afftdnApplied": is_master_audio and dsp_profile == "live_trail_48k",
            "dspProfile": dsp_profile,
            "cleanedStemWav": str(wav_path),
            "peaksJson": str(peaks_path),
            "durationSec": peaks_meta.get("durationSec", 0.0),
            "sampleRate": SR,
            "cached": True,
        }

    emit_progress(30, f"Running {dsp_profile} DSP ({'48kHz master' if is_master_audio else 'proxy fallback'})")
    arr = clean_audio_mono(
        src_path,
        start_s=float(start_s) if start_s is not None else None,
        dur_s=float(dur_s) if dur_s is not None else None,
        dsp_profile=dsp_profile,
        is_master_audio=is_master_audio,
        tempo=tempo,
    )

    emit_progress(75, "Writing 48kHz WAV and 100Hz peaks.json")
    write_wav_pcm16(wav_path, arr, sr=SR)
    peaks = compute_peaks_int8(arr, sr=SR, peaks_per_sec=100)
    atomic_write_json(peaks_path, peaks, indent=None)

    emit_progress(100, "Stem ready")
    return {
        "cacheKey": cache_key,
        "sourcePath": src_path,
        "isMasterAudio": is_master_audio,
        "afftdnApplied": is_master_audio and dsp_profile == "live_trail_48k",
        "dspProfile": dsp_profile,
        "cleanedStemWav": str(wav_path),
        "peaksJson": str(peaks_path),
        "durationSec": peaks["durationSec"],
        "sampleRate": SR,
        "cached": False,
    }


def group_words_to_phrases(
    words: List[Dict[str, Any]],
    fps: int = 24,
    timeline_offset_frames: int = 0,
    source_audio_clip_id: Optional[str] = None,
    max_words: int = 6,
    max_dur_s: float = 2.4,
    pause_split_s: float = 0.42,
) -> List[Dict[str, Any]]:
    """Group word-level timestamps into SubtitlePhraseItem objects with integer frames."""
    if not words:
        return []

    raw_groups: List[List[Dict[str, Any]]] = []
    cur: List[Dict[str, Any]] = []

    for w in words:
        if not cur:
            cur.append(w)
            continue
        prev = cur[-1]
        gap = float(w["start"]) - float(prev["end"])
        span = float(w["end"]) - float(cur[0]["start"])
        ends_sentence = bool(re.search(r"[.!?…]$", prev["word"].strip()))
        if len(cur) >= max_words or span > max_dur_s or gap > pause_split_s or ends_sentence:
            raw_groups.append(cur)
            cur = [w]
        else:
            cur.append(w)
    if cur:
        raw_groups.append(cur)

    phrases: List[Dict[str, Any]] = []
    for p_idx, grp in enumerate(raw_groups):
        p0_s = float(grp[0]["start"])
        p1_s = float(grp[-1]["end"])
        start_frame = max(0, timeline_offset_frames + sec_to_frames(p0_s, fps))
        end_frame = max(start_frame + 1, timeline_offset_frames + sec_to_frames(p1_s, fps))

        # Prevent overlap with next phrase
        if p_idx + 1 < len(raw_groups):
            next_start = max(0, timeline_offset_frames + sec_to_frames(float(raw_groups[p_idx + 1][0]["start"]), fps))
            if end_frame > next_start:
                end_frame = max(start_frame + 1, next_start)

        dur_frames = max(1, end_frame - start_frame)
        phrase_id = f"sub_{source_audio_clip_id or 'auto'}_{p_idx:03d}"

        word_items = []
        for w_idx, w in enumerate(grp):
            w_rel_s = max(0, (timeline_offset_frames + sec_to_frames(float(w["start"]), fps)) - start_frame)
            w_rel_e = max(w_rel_s + 1, (timeline_offset_frames + sec_to_frames(float(w["end"]), fps)) - start_frame)
            w_rel_e = min(dur_frames, w_rel_e)
            word_items.append({
                "id": f"{phrase_id}_w{w_idx:02d}",
                "text": w["word"].strip(),
                "relStartFrame": w_rel_s,
                "relEndFrame": max(w_rel_s + 1, w_rel_e),
            })

        item: Dict[str, Any] = {
            "id": phrase_id,
            "type": "subtitle_phrase",
            "trackId": "S1_SUBS",
            "startFrame": start_frame,
            "durationInFrames": dur_frames,
            "words": word_items,
        }
        if source_audio_clip_id:
            item["sourceAudioClipId"] = source_audio_clip_id
        phrases.append(item)

    return phrases


def cmd_transcribe_words(jargs: Dict[str, Any]) -> Dict[str, Any]:
    audio_path = jargs.get("audioPath") or jargs.get("cleanedStemWav") or jargs.get("path")
    if not audio_path or not Path(audio_path).exists():
        raise FileNotFoundError(f"Audio file not found for transcription: {audio_path}")

    fps = int(jargs.get("fps") or 24)
    timeline_offset_frames = int(jargs.get("timelineOffsetFrames") or 0)
    source_audio_clip_id = jargs.get("sourceAudioClipId")
    max_words = int(jargs.get("maxWordsPerPhrase") or 6)
    model_repo = str(jargs.get("model") or "mlx-community/whisper-large-v3-turbo")
    force = bool(jargs.get("force", False))

    stems_dir = ensure_cache_dir("stems")
    cache_key = sha256_key("whisper_v1", file_signature(audio_path), model_repo)
    words_json_path = stems_dir / f"{cache_key}.words.json"

    words: List[Dict[str, Any]] = []
    full_text = ""

    if words_json_path.exists() and not force:
        emit_progress(70, "Loaded cached Whisper word timestamps")
        cached = json.loads(words_json_path.read_text(encoding="utf-8"))
        words = cached.get("words", [])
        full_text = cached.get("transcript", "")
    else:
        emit_progress(15, f"Running mlx_whisper ({model_repo})")
        import mlx_whisper  # type: ignore

        res = mlx_whisper.transcribe(
            str(audio_path),
            path_or_hf_repo=model_repo,
            word_timestamps=True,
            initial_prompt=PYRENEES_INITIAL_PROMPT,
        )
        emit_progress(80, "Applying Pyrenees proper-noun dictionary")
        for seg in res.get("segments", []) or []:
            for w in seg.get("words", []) or []:
                token = apply_proper_noun_dict(str(w.get("word") or "").strip())
                if not token:
                    continue
                words.append({
                    "word": token,
                    "start": round(float(w.get("start") or 0.0), 3),
                    "end": round(float(w.get("end") or w.get("start") or 0.0), 3),
                })
        full_text = apply_proper_noun_dict(str(res.get("text") or "").strip())
        atomic_write_json(words_json_path, {"transcript": full_text, "words": words})

    phrases = group_words_to_phrases(
        words,
        fps=fps,
        timeline_offset_frames=timeline_offset_frames,
        source_audio_clip_id=source_audio_clip_id,
        max_words=max_words,
    )
    emit_progress(100, f"Transcribed {len(words)} words into {len(phrases)} phrases")
    return {
        "whisperWordsJson": str(words_json_path),
        "transcript": full_text,
        "words": words,
        "phrases": phrases,
    }


def load_stereo_pcm(
    path: str,
    start_s: float,
    dur_s: float,
    af_extra: Optional[str] = None,
    loop: bool = False,
) -> np.ndarray:
    cmd = ["ffmpeg", "-v", "error"]
    if loop:
        cmd += ["-stream_loop", "-1"]
    if start_s > 0:
        cmd += ["-ss", f"{start_s:.4f}"]
    cmd += ["-t", f"{dur_s:.4f}", "-i", path, "-vn"]
    if af_extra:
        cmd += ["-af", af_extra]
    cmd += ["-ac", "2", "-ar", str(SR), "-f", "f32le", "pipe:1"]
    raw = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout
    arr = np.frombuffer(raw, dtype=np.float32).copy()
    if len(arr) % 2 == 1:
        arr = arr[:-1]
    stereo = arr.reshape(-1, 2)
    target = int(round(dur_s * SR))
    if len(stereo) < target:
        stereo = np.pad(stereo, ((0, target - len(stereo)), (0, 0)))
    return stereo[:target]


def db_to_lin(db: float) -> float:
    return float(10.0 ** (db / 20.0))


def apply_fades(
    arr: np.ndarray,
    fade_in_s: float,
    fade_out_s: float,
    clip_offset_s: float = 0.0,
    full_clip_dur_s: Optional[float] = None,
) -> np.ndarray:
    """Cosine fade-in/fade-out matching EpisodeComposition.tsx, supporting sliced clip windows."""
    n = len(arr)
    if n == 0:
        return arr
    total_s = full_clip_dur_s if full_clip_dur_s is not None else (n / float(SR))
    if fade_in_s <= 0 and fade_out_s <= 0:
        return arr

    t = clip_offset_s + (np.arange(n, dtype=np.float32) / float(SR))
    gain = np.ones(n, dtype=np.float32)
    if fade_in_s > 1e-5:
        mask_in = t < fade_in_s
        if np.any(mask_in):
            u = np.clip(t[mask_in] / float(fade_in_s), 0.0, 1.0)
            gain[mask_in] *= 0.5 * (1.0 - np.cos(np.pi * u))
    if fade_out_s > 1e-5:
        rem = total_s - t
        mask_out = rem < fade_out_s
        if np.any(mask_out):
            u = np.clip(rem[mask_out] / float(fade_out_s), 0.0, 1.0)
            gain[mask_out] *= 0.5 * (1.0 - np.cos(np.pi * u))

    if arr.ndim == 2:
        arr *= gain[:, None]
    else:
        arr *= gain
    return arr


def apply_volume_envelope(
    seg: np.ndarray,
    duration_frames: int,
    nodes: Optional[List[Dict[str, Any]]],
    clip_offset_frames: float = 0.0,
    slice_frames: Optional[float] = None,
) -> np.ndarray:
    """Apply piecewise-linear custom volumeEnvelope nodes (0..1.5 gain) to mono or stereo PCM."""
    if not nodes or len(seg) == 0 or duration_frames <= 0:
        return seg
    sorted_nodes = sorted(
        [
            (max(0, int(n.get("relFrame", 0))), max(0.0, min(1.5, float(n.get("gain", 1.0)))))
            for n in nodes
        ],
        key=lambda x: x[0],
    )
    if not sorted_nodes:
        return seg
    last_f = max(1, duration_frames - 1)
    pts: List[Tuple[float, float]] = []
    if sorted_nodes[0][0] > 1:
        pts.append((0.0, 1.0))
    pts.extend((float(f), g) for f, g in sorted_nodes)
    if sorted_nodes[-1][0] < last_f - 1:
        pts.append((float(last_f), 1.0))

    n_samples = len(seg)
    span_f = slice_frames if slice_frames is not None else float(last_f)
    xs_f = np.linspace(float(clip_offset_frames), float(clip_offset_frames) + span_f, n_samples, dtype=np.float32)
    px = np.array([p[0] for p in pts], dtype=np.float32)
    py = np.array([p[1] for p in pts], dtype=np.float32)
    curve = np.interp(xs_f, px, py).astype(np.float32)
    if seg.ndim == 2:
        return seg * curve[:, None]
    return seg * curve


def merge_audio_fx(
    track_fx: Optional[Dict[str, Any]],
    clip_fx: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    t = track_fx or {}
    c = clip_fx or {}
    comp_c = str(c.get("compression") or "off")
    comp_t = str(t.get("compression") or "off")
    return {
        "lowCutHz": max(float(t.get("lowCutHz") or 0), float(c.get("lowCutHz") or 0)),
        "warmthDb": max(-10.0, min(10.0, float(t.get("warmthDb") or 0) + float(c.get("warmthDb") or 0))),
        "deMudDb": max(-10.0, min(6.0, float(t.get("deMudDb") or 0) + float(c.get("deMudDb") or 0))),
        "clarityDb": max(-8.0, min(10.0, float(t.get("clarityDb") or 0) + float(c.get("clarityDb") or 0))),
        "airDb": max(-8.0, min(8.0, float(t.get("airDb") or 0) + float(c.get("airDb") or 0))),
        "compression": comp_c if comp_c != "off" else comp_t,
        "deEss": bool(t.get("deEss") or c.get("deEss")),
    }


def build_audio_fx_filter(fx: Dict[str, Any], base_af: Optional[str] = None) -> Optional[str]:
    """Build FFmpeg filter chain matching ShapedAudio.tsx Web Audio EQ + Compressor 1:1."""
    parts: List[str] = []
    if base_af:
        parts.append(base_af)
    lc = float(fx.get("lowCutHz") or 0)
    if lc >= 20.0:
        parts.append(f"highpass=f={lc:.1f}:poles=2")
    warmth = float(fx.get("warmthDb") or 0)
    if abs(warmth) >= 0.05:
        parts.append(f"bass=g={warmth:.2f}:f=135:w=0.707:t=q")
    demud = float(fx.get("deMudDb") or 0)
    if abs(demud) >= 0.05:
        parts.append(f"equalizer=f=280:t=q:w=1.2:g={demud:.2f}")
    clarity = float(fx.get("clarityDb") or 0)
    if abs(clarity) >= 0.05:
        parts.append(f"equalizer=f=3200:t=q:w=1.1:g={clarity:.2f}")
    if fx.get("deEss"):
        parts.append("equalizer=f=6500:t=q:w=2.2:g=-3.0")
    air = float(fx.get("airDb") or 0)
    if abs(air) >= 0.05:
        parts.append(f"treble=g={air:.2f}:f=9000:w=0.707:t=q")
    comp = str(fx.get("compression") or "off")
    if comp == "broadcast":
        parts.append("acompressor=threshold=-22dB:ratio=3.2:attack=8:release=95:makeup=2.5dB")
    elif comp == "light":
        parts.append("acompressor=threshold=-20dB:ratio=2.0:attack=12:release=110:makeup=1.5dB")
    return ",".join(parts) if parts else None


def measure_integrated_lufs(wav_path: Path) -> Optional[float]:
    """Measure integrated LUFS cleanly via ffmpeg ebur128 (used for flat linear normalization)."""
    res = subprocess.run(
        ["ffmpeg", "-v", "info", "-i", str(wav_path), "-af", "ebur128=peak=none", "-f", "null", "-"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    matches = re.findall(r"I:\s*(-?\d+(?:\.\d+)?)\s*LUFS", res.stderr or "")
    return float(matches[-1]) if matches else None


def cmd_build_master_mix(jargs: Dict[str, Any]) -> Dict[str, Any]:
    project_path = jargs.get("projectPath")
    project = jargs.get("project")
    if project is None:
        if not project_path or not Path(project_path).exists():
            raise FileNotFoundError(f"project.json not found: {project_path}")
        project = json.loads(Path(project_path).read_text(encoding="utf-8"))

    fps = int((project.get("meta") or {}).get("fps") or 24)
    assets = project.get("assets") or {}
    tracks = project.get("tracks") or []
    audio_mix_cfg = project.get("audioMix") or {}

    target_lufs = float(audio_mix_cfg.get("targetLufs", -15.0))
    true_peak_db = float(audio_mix_cfg.get("truePeakDb", -1.2))
    duck_amount = float(audio_mix_cfg.get("musicDuckUnderSpeech", 0.42))

    # Determine total timeline frames
    max_frame = 0
    for tr in tracks:
        for item in tr.get("items") or []:
            max_frame = max(max_frame, int(item.get("startFrame", 0)) + int(item.get("durationInFrames", 0)))
    if max_frame <= 0:
        max_frame = fps * 1

    # Optional slice windowing (dramatically speeds up preview_slice audio mixing!)
    req_start_sec = jargs.get("startSec")
    req_end_sec = jargs.get("endSec")
    if req_start_sec is not None and req_end_sec is not None:
        win_start_f = max(0, int(round(float(req_start_sec) * fps)))
        win_end_f = min(max_frame, max(win_start_f + 1, int(round(float(req_end_sec) * fps))))
    else:
        win_start_f = 0
        win_end_f = max_frame

    slice_start_s = frames_to_sec(win_start_f, fps)
    total_dur = max(0.05, frames_to_sec(win_end_f - win_start_f, fps))
    total_samples = max(1, int(round(total_dur * SR)))

    dlg_track = np.zeros((total_samples, 2), dtype=np.float32)
    music_track = np.zeros((total_samples, 2), dtype=np.float32)
    sfx_track = np.zeros((total_samples, 2), dtype=np.float32)

    # Build speech mask with 0.6s pre/post padding so ducking at slice edges is exact
    pad_samples = int(round(0.6 * SR))
    speech_mask_padded = np.zeros(total_samples + 2 * pad_samples, dtype=np.float32)
    pad_frames = int(math.ceil(0.6 * fps))

    # Collect parallel decode tasks across A1_LIVE, A2_VO, A3_MUSIC, A4..A8_SFX
    tasks: List[Dict[str, Any]] = []

    for tr in tracks:
        if tr.get("muted"):
            continue
        tid = str(tr.get("id") or "")
        kind = str(tr.get("kind") or "")
        tr_gain_db = float(tr.get("gainDb") or 0.0)

        if tid in ("A1_LIVE", "A2_VO") or kind in ("audio_live", "audio_vo"):
            bus = "dlg"
            default_gain = 0.0
        elif tid == "A3_MUSIC" or kind == "audio_music":
            bus = "music"
            default_gain = 0.0
        elif kind == "audio_sfx" or tid.startswith(("A4_", "A5_", "A6_", "A7_", "A8_")):
            bus = "sfx"
            default_gain = -10.0
        else:
            continue

        for item in tr.get("items") or []:
            if item.get("muted"):
                continue
            asset = assets.get(item.get("assetId"))
            if not asset:
                continue

            start_f = int(item.get("startFrame", 0))
            dur_f = int(item.get("durationInFrames", 0))
            trim_f = int(item.get("trimBeforeFrames", 0))
            if dur_f <= 0:
                continue

            # Populate padded speech mask for A1_LIVE / A2_VO even if clip sits just outside slice edge
            if bus == "dlg":
                ms0 = max(win_start_f - pad_frames, start_f)
                ms1 = min(win_end_f + pad_frames, start_f + dur_f)
                if ms1 > ms0:
                    p0 = max(0, pad_samples + int(round(frames_to_sec(ms0 - win_start_f, fps) * SR)))
                    p1 = min(len(speech_mask_padded), pad_samples + int(round(frames_to_sec(ms1 - win_start_f, fps) * SR)))
                    if p1 > p0:
                        speech_mask_padded[p0:p1] = 1.0

            ov_start_f = max(win_start_f, start_f)
            ov_end_f = min(win_end_f, start_f + dur_f)
            if ov_end_f <= ov_start_f:
                continue

            # WYSIWYG Parity: read the exact same stem Video Studio browser preview plays!
            # (cleanedStemWav if explicitly prepared and not bypassed; otherwise masterPath/proxyPath raw)
            cached_wav = None if item.get("bypassCleanedStem") else (asset.get("cache") or {}).get("cleanedStemWav")
            src_path: Optional[str] = None
            if cached_wav and Path(cached_wav).exists():
                src_path = str(cached_wav)
            else:
                cand_master = asset.get("masterPath")
                cand_proxy = asset.get("proxyPath")
                if cand_master and Path(cand_master).exists():
                    src_path = str(cand_master)
                elif cand_proxy and Path(cand_proxy).exists():
                    src_path = str(cand_proxy)
            if not src_path:
                continue

            eff_fx = merge_audio_fx(tr.get("audioFx"), item.get("audioFx"))
            base_af = "highpass=f=35" if bus == "music" else None
            af_chain = build_audio_fx_filter(eff_fx, base_af=base_af)

            clip_offset_f = ov_start_f - start_f
            ov_dur_f = ov_end_f - ov_start_f
            tasks.append({
                "bus": bus,
                "label": str(item.get("label") or asset.get("filename") or item.get("id") or "clip"),
                "src_path": src_path,
                "read_start_s": frames_to_sec(trim_f + clip_offset_f, fps),
                "read_dur_s": frames_to_sec(ov_dur_f, fps),
                "clip_offset_s": frames_to_sec(clip_offset_f, fps),
                "full_dur_s": frames_to_sec(dur_f, fps),
                "clip_offset_f": clip_offset_f,
                "ov_dur_f": ov_dur_f,
                "full_dur_f": dur_f,
                "out_offset_f": ov_start_f - win_start_f,
                "gain_db": float(item.get("gainDb", default_gain)) + tr_gain_db,
                "fade_in_s": frames_to_sec(int(item.get("fadeInFrames", 48 if bus == "music" else 1)), fps),
                "fade_out_s": frames_to_sec(int(item.get("fadeOutFrames", 42 if bus == "music" else 1)), fps),
                "volume_env": item.get("volumeEnvelope"),
                "loop": bus == "music",
                "af_extra": af_chain,
            })

    # Optional ambient air bed if configured
    air_bed_id = audio_mix_cfg.get("airBedAssetId")
    if air_bed_id and air_bed_id in assets:
        air_asset = assets[air_bed_id]
        air_path = air_asset.get("masterPath") or air_asset.get("proxyPath")
        if air_path and Path(air_path).exists():
            tasks.append({
                "bus": "sfx",
                "label": "Mountain air bed",
                "src_path": str(air_path),
                "read_start_s": slice_start_s,
                "read_dur_s": total_dur,
                "clip_offset_s": 0.0,
                "full_dur_s": total_dur,
                "clip_offset_f": 0,
                "ov_dur_f": win_end_f - win_start_f,
                "full_dur_f": win_end_f - win_start_f,
                "out_offset_f": 0,
                "gain_db": float(audio_mix_cfg.get("airBedGainDb", -26.0)),
                "fade_in_s": 0.0,
                "fade_out_s": 0.0,
                "volume_env": None,
                "loop": True,
                "af_extra": None,
            })

    total_tasks = len(tasks)
    emit_progress(10, f"Decoding {total_tasks} audio clips (4x parallel)")

    lock = threading.Lock()
    done_tasks = 0

    def decode_task(t: Dict[str, Any]) -> Tuple[str, int, np.ndarray]:
        nonlocal done_tasks
        seg = load_stereo_pcm(
            t["src_path"],
            t["read_start_s"],
            t["read_dur_s"],
            af_extra=t["af_extra"],
            loop=t["loop"],
        )
        seg *= db_to_lin(t["gain_db"])
        seg = apply_fades(
            seg,
            t["fade_in_s"],
            t["fade_out_s"],
            clip_offset_s=t["clip_offset_s"],
            full_clip_dur_s=t["full_dur_s"],
        )
        seg = apply_volume_envelope(
            seg,
            t["full_dur_f"],
            t["volume_env"],
            clip_offset_frames=float(t["clip_offset_f"]),
            slice_frames=float(t["ov_dur_f"]),
        )
        i0 = int(round(frames_to_sec(t["out_offset_f"], fps) * SR))
        with lock:
            done_tasks += 1
            pct = 10 + int(62 * done_tasks / max(1, total_tasks))
            emit_progress(pct, f"Audio Mix [{done_tasks}/{total_tasks}] {t['label'][:36]}")
        return t["bus"], i0, seg

    if tasks:
        with ThreadPoolExecutor(max_workers=min(2, max(1, total_tasks))) as pool:
            futs = [pool.submit(decode_task, t) for t in tasks]
            for fut in as_completed(futs):
                bus, i0, seg = fut.result()
                i1 = min(total_samples, i0 + len(seg))
                if i1 > i0:
                    if bus == "dlg":
                        dlg_track[i0:i1] += seg[: i1 - i0]
                    elif bus == "music":
                        music_track[i0:i1] += seg[: i1 - i0]
                    else:
                        sfx_track[i0:i1] += seg[: i1 - i0]

    # Smooth 0.45s speech ducking mask on A3_MUSIC
    emit_progress(75, "Applying speech ducking to music bed")
    k_len = max(1, int(0.45 * SR))
    kern = np.ones(k_len, dtype=np.float32) / float(k_len)
    smooth_padded = np.convolve(speech_mask_padded, kern, mode="same")
    smooth_mask = np.clip(smooth_padded[pad_samples : pad_samples + total_samples], 0.0, 1.0)
    if bool(jargs.get("muteMusic", False)):
        music_track *= 0.0
    else:
        # 3.2 kHz vocal-pocket EQ dip (-4.5 dB, Q=1.2) blended during active speech + breath swell
        if len(music_track) > 0 and float(np.max(np.abs(music_track))) > 1e-6 and float(np.max(smooth_mask)) > 0.1:
            with tempfile.TemporaryDirectory() as tmp_eq:
                m_in = Path(tmp_eq) / "m_in.wav"
                m_eq = Path(tmp_eq) / "m_eq.wav"
                write_wav_pcm16(m_in, music_track, sr=SR)
                subprocess.run(
                    [
                        "ffmpeg", "-y", "-v", "error", "-i", str(m_in),
                        "-af", "equalizer=f=3200:t=q:w=1.2:g=-4.5",
                        "-ac", "2", "-ar", str(SR), str(m_eq),
                    ],
                    check=True,
                )
                # Read back EQ-dipped music and blend with smooth_mask
                with wave.open(str(m_eq), "rb") as wf:
                    raw_eq = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
                m_dipped = raw_eq.reshape(-1, 2)[: len(music_track)]
                if len(m_dipped) == len(music_track):
                    music_track = music_track * (1.0 - smooth_mask[:, None]) + m_dipped * smooth_mask[:, None]
        m_env = 1.0 - duck_amount * smooth_mask
        music_track *= m_env[:, None]

    master = dlg_track + sfx_track + music_track
    # Soft pre-clip headroom guard before flat loudness measurement
    peak_raw = float(np.max(np.abs(master))) if len(master) > 0 else 0.0
    pre_scale = 1.0
    if peak_raw > 0.98:
        pre_scale = 0.96 / peak_raw
        master = master * pre_scale

    out_path_str = jargs.get("outputPath")
    if out_path_str:
        out_wav = Path(out_path_str)
    else:
        stems_dir = ensure_cache_dir("stems")
        proj_id = project.get("projectId") or "project"
        rev = project.get("revision") or 1
        mix_key = sha256_key("mix_v2_linear", proj_id, rev, target_lufs, true_peak_db, duck_amount, win_start_f, win_end_f)
        out_wav = stems_dir / f"master_mix_{proj_id}_r{rev}_{mix_key}.wav"

    # Flat linear loudness normalization (1 constant dB shift + transparent true-peak limiter -> ZERO dynamic pumping!)
    emit_progress(82, f"Measuring loudness for flat linear normalization ({target_lufs} LUFS)")
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    applied_gain_db = 0.0
    with tempfile.TemporaryDirectory() as tmp:
        raw_wav = Path(tmp) / "mix_raw.wav"
        write_wav_pcm16(raw_wav, master, sr=SR)
        if peak_raw < 1e-6:
            write_wav_pcm16(out_wav, master, sr=SR)
        else:
            measured_lufs = measure_integrated_lufs(raw_wav)
            if measured_lufs is not None and math.isfinite(measured_lufs) and measured_lufs > -60.0:
                applied_gain_db = max(-18.0, min(18.0, target_lufs - measured_lufs))
            tp_lin = max(0.0625, min(1.0, db_to_lin(true_peak_db)))
            emit_progress(92, f"Applying flat {applied_gain_db:+.1f} dB linear gain + {true_peak_db} dBTP limiter")
            af_chain = f"volume={applied_gain_db:.3f}dB,alimiter=limit={tp_lin:.5f}:attack=5:release=50:level=disabled"
            subprocess.run(
                [
                    "ffmpeg", "-y", "-v", "error",
                    "-i", str(raw_wav),
                    "-af", af_chain,
                    "-ac", "2", "-ar", str(SR),
                    str(out_wav),
                ],
                check=True,
            )

    peaks_path = out_wav.with_suffix(".peaks.json")
    peaks = compute_peaks_int8(master, sr=SR, peaks_per_sec=100)
    atomic_write_json(peaks_path, peaks, indent=None)

    clean_stems_wav: Optional[Path] = None
    if bool(jargs.get("dualStemTrendingExport", False)):
        clean_stems_wav = out_wav.with_name(f"{out_wav.stem}_clean_stems.wav")
        clean_raw = (dlg_track + sfx_track) * pre_scale
        with tempfile.TemporaryDirectory() as tmp_cs:
            cs_tmp = Path(tmp_cs) / "clean_raw.wav"
            write_wav_pcm16(cs_tmp, clean_raw, sr=SR)
            tp_lin = max(0.0625, min(1.0, db_to_lin(true_peak_db)))
            af_chain = f"volume={applied_gain_db:.3f}dB,alimiter=limit={tp_lin:.5f}:attack=5:release=50:level=disabled"
            subprocess.run(
                [
                    "ffmpeg", "-y", "-v", "error",
                    "-i", str(cs_tmp),
                    "-af", af_chain,
                    "-ac", "2", "-ar", str(SR),
                    str(clean_stems_wav),
                ],
                check=True,
            )

    emit_progress(100, f"48kHz linear master mix ready ({applied_gain_db:+.1f} dB flat)")
    return {
        "masterMixWav": str(out_wav),
        **({"cleanStemsWav": str(clean_stems_wav)} if clean_stems_wav else {}),
        "peaksJson": str(peaks_path),
        "durationSec": round(total_dur, 4),
        "sliceStartSec": round(slice_start_s, 4),
        "sampleRate": SR,
        "targetLufs": target_lufs,
        "truePeakDb": true_peak_db,
        "appliedLinearGainDb": round(applied_gain_db, 2),
    }


def cmd_beat_grid(jargs: Dict[str, Any]) -> Dict[str, Any]:
    """Detect BPM, beat timestamps/frames, downbeats, and strong transients for Mode 2 music-cut snapping."""
    source_path = jargs.get("sourcePath") or jargs.get("path")
    if not source_path or not Path(source_path).exists():
        raise FileNotFoundError(f"Audio source not found for beat-grid: {source_path}")

    fps = int(jargs.get("fps") or 24)
    offset_sec = float(jargs.get("offsetSec") or 0.0)
    max_duration_sec = float(jargs.get("maxDurationSec") or 0.0)
    force = bool(jargs.get("force", False))

    peaks_dir = ensure_cache_dir("peaks")
    cache_key = sha256_key("beatgrid_v1", file_signature(source_path), fps, round(offset_sec, 3), round(max_duration_sec, 3))
    out_json = peaks_dir / f"{cache_key}_beats.json"

    if out_json.exists() and not force:
        cached = json.loads(out_json.read_text(encoding="utf-8"))
        cached["cached"] = True
        cached["beatGridJson"] = str(out_json)
        emit_progress(100, "Loaded cached beat grid")
        return cached

    emit_progress(15, "Decoding audio for beat/onset analysis")
    cmd = ["ffmpeg", "-v", "error"]
    if offset_sec > 0:
        cmd += ["-ss", f"{offset_sec:.4f}"]
    cmd += ["-i", str(source_path)]
    if max_duration_sec > 0:
        cmd += ["-t", f"{max_duration_sec:.4f}"]
    cmd += ["-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "pipe:1"]
    raw = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout
    mono = np.frombuffer(raw, dtype=np.float32).copy()
    dur_sec = round(len(mono) / float(SR), 4)

    if len(mono) < SR:
        payload = {
            "bpm": None,
            "fps": fps,
            "durationSec": dur_sec,
            "beatTimesSec": [],
            "beatFrames": [],
            "downbeatTimesSec": [],
            "downbeatFrames": [],
            "transientTimesSec": [],
            "transientFrames": [],
            "beatGridJson": str(out_json),
            "cached": False,
        }
        atomic_write_json(out_json, payload)
        return payload

    emit_progress(50, "Computing spectral-flux onset envelope and tempo")
    sig = mono[::4].astype(np.float32)  # 12 kHz
    fs = SR / 4.0
    n_fft = 1024
    hop = 256  # ~21.3 ms
    win = np.hanning(n_fft).astype(np.float32)
    n_frames = 1 + (len(sig) - n_fft) // hop
    frames = np.lib.stride_tricks.as_strided(
        sig,
        shape=(n_frames, n_fft),
        strides=(sig.strides[0] * hop, sig.strides[0]),
    )
    mag = np.abs(np.fft.rfft(frames * win, axis=1))
    log_mag = np.log1p(mag * 10.0)
    flux = np.maximum(0.0, np.diff(log_mag, axis=0)).mean(axis=1)
    # Low-frequency band (< 250 Hz) energy for downbeat emphasis
    low_bins = max(2, int(round(250.0 * n_fft / fs)))
    low_flux = np.maximum(0.0, np.diff(log_mag[:, :low_bins], axis=0)).mean(axis=1)

    flux = np.maximum(0.0, flux - float(np.median(flux)))
    fps_env = fs / hop

    min_lag = max(1, int(round(fps_env * 60.0 / 165.0)))
    max_lag = min(len(flux) - 2, int(round(fps_env * 60.0 / 65.0)))
    if max_lag <= min_lag or float(np.max(flux)) <= 1e-6:
        bpm = None
        beat_times: List[float] = []
        downbeat_times: List[float] = []
    else:
        f_zero = flux - float(np.mean(flux))
        ac = np.correlate(f_zero, f_zero, mode="full")[len(flux) - 1 :]
        lags = np.arange(min_lag, max_lag + 1)
        bpms = 60.0 * fps_env / lags
        prior = np.exp(-0.5 * ((np.log2(bpms / 112.0)) / 0.65) ** 2)
        best_lag = int(lags[int(np.argmax(ac[min_lag : max_lag + 1] * prior))])
        bpm = round(float(60.0 * fps_env / best_lag), 1)

        best_phase = 0
        best_score = -1.0
        for ph in range(best_lag):
            sc = float(np.mean(flux[np.arange(ph, len(flux), best_lag)]))
            if sc > best_score:
                best_score = sc
                best_phase = ph

        beat_indices: List[int] = []
        beat_times = []
        idx = best_phase
        while idx < len(flux):
            lo = max(0, idx - 2)
            hi = min(len(flux), idx + 3)
            local_i = lo + int(np.argmax(flux[lo:hi]))
            t_s = round(float((local_i + 1) * hop / fs), 3)
            if not beat_times or t_s - beat_times[-1] >= 0.22:
                beat_indices.append(local_i)
                beat_times.append(t_s)
            idx += best_lag

        # Pick strongest bar phase (0..3) using low-band onset flux
        if len(beat_indices) >= 4:
            phase_scores = [
                float(np.mean([low_flux[bi] for bi in beat_indices[p::4]]))
                for p in range(4)
            ]
            bar_phase = int(np.argmax(phase_scores))
            downbeat_times = beat_times[bar_phase::4]
        else:
            downbeat_times = list(beat_times)

    # Strong musical transients (local maxima > mean + 1.8*std, spaced >= 0.35s)
    thr = float(np.mean(flux) + 1.8 * np.std(flux))
    transient_times: List[float] = []
    for i in range(1, len(flux) - 1):
        if flux[i] >= thr and flux[i] >= flux[i - 1] and flux[i] >= flux[i + 1]:
            t_s = round(float((i + 1) * hop / fs), 3)
            if not transient_times or t_s - transient_times[-1] >= 0.35:
                transient_times.append(t_s)

    beat_frames = sorted(set(sec_to_frames(t, fps) for t in beat_times))
    downbeat_frames = sorted(set(sec_to_frames(t, fps) for t in downbeat_times))
    transient_frames = sorted(set(sec_to_frames(t, fps) for t in transient_times))

    payload = {
        "bpm": bpm,
        "fps": fps,
        "durationSec": dur_sec,
        "beatTimesSec": beat_times,
        "beatFrames": beat_frames,
        "downbeatTimesSec": downbeat_times,
        "downbeatFrames": downbeat_frames,
        "transientTimesSec": transient_times,
        "transientFrames": transient_frames,
        "beatGridJson": str(out_json),
        "cached": False,
    }
    atomic_write_json(out_json, payload)
    emit_progress(100, f"Detected {len(beat_frames)} beats ({bpm} BPM)")
    return payload


def cmd_measure_lufs(jargs: Dict[str, Any]) -> Dict[str, Any]:
    """Batch-measure baseline integrated LUFS + true peak for audio assets (cached by file signature)."""
    items = jargs.get("assets") or []
    peaks_dir = ensure_cache_dir("peaks")
    results: Dict[str, Dict[str, Any]] = {}

    def measure_one(entry: Dict[str, Any]) -> Tuple[str, Optional[Dict[str, Any]]]:
        aid = str(entry.get("assetId") or "")
        src = str(entry.get("path") or "")
        if not aid or not src or not Path(src).exists():
            return aid, None
        ck = sha256_key("lufs_v1", file_signature(src))
        cache_json = peaks_dir / f"{ck}_lufs.json"
        if cache_json.exists():
            try:
                return aid, json.loads(cache_json.read_text(encoding="utf-8"))
            except Exception:
                pass
        res = subprocess.run(
            ["ffmpeg", "-v", "info", "-i", src, "-af", "ebur128=peak=true", "-f", "null", "-"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        stderr = res.stderr or ""
        m_i = re.findall(r"I:\s*(-?\d+(?:\.\d+)?)\s*LUFS", stderr)
        m_tp = re.findall(r"Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS", stderr)
        if not m_i:
            return aid, None
        data = {
            "sourceLufs": round(float(m_i[-1]), 1),
            "sourceTruePeakDb": round(float(m_tp[-1]), 1) if m_tp else -1.0,
        }
        atomic_write_json(cache_json, data)
        return aid, data

    if items:
        with ThreadPoolExecutor(max_workers=min(2, len(items))) as pool:
            for aid, data in pool.map(measure_one, items):
                if aid and data:
                    results[aid] = data

    return {"lufsByAssetId": results}


def cmd_isolate_voice(jargs: Dict[str, Any]) -> Dict[str, Any]:
    """
    48 kHz voice isolation (uses DeepFilterNet 3 automatically if installed, otherwise clean
    FFmpeg non-local-means + FFT denoise + speech-envelope noise-floor gate preserving natural
    timbre and original loudness so WYSIWYG parity stays intact).
    """
    master_path = jargs.get("masterPath") or jargs.get("master_path")
    proxy_path = jargs.get("proxyPath") or jargs.get("proxy_path") or jargs.get("sourcePath")
    raw_day = jargs.get("rawDayFolder")
    filename = jargs.get("filename")
    strength = float(jargs.get("strength") or 0.7)
    force = bool(jargs.get("force", False))

    src_path, is_master_audio = resolve_best_audio_source(master_path, proxy_path, raw_day, filename)
    stems_dir = ensure_cache_dir("stems")

    has_df = False
    try:
        import df  # type: ignore  # noqa: F401
        has_df = True
    except Exception:
        has_df = False

    method = "deepfilternet3" if has_df else "studio_48k_isolate"
    ck = sha256_key("isolate_v1", method, file_signature(src_path), is_master_audio, round(strength, 2))
    wav_path = stems_dir / f"iso_{ck}.wav"
    peaks_path = stems_dir / f"iso_{ck}.peaks.json"

    if wav_path.exists() and peaks_path.exists() and not force:
        emit_progress(100, f"Loaded cached isolated voice ({method})")
        return {
            "cleanedStemWav": str(wav_path),
            "peaksJson": str(peaks_path),
            "method": method,
            "cached": True,
        }

    emit_progress(20, f"Isolating voice ({'DeepFilterNet 3' if has_df else '48 kHz studio denoiser'})")
    if has_df:
        from df.enhance import enhance, init_df, load_audio, save_audio  # type: ignore
        with tempfile.TemporaryDirectory() as tmp:
            in_48 = Path(tmp) / "in48.wav"
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-i", src_path, "-vn", "-ac", "1", "-ar", "48000", str(in_48)],
                check=True,
            )
            model, df_state, _ = init_df()
            audio, _ = load_audio(str(in_48), sr=df_state.sr())
            enhanced = enhance(model, df_state, audio)
            save_audio(str(wav_path), enhanced, df_state.sr())
        arr = load_stereo_pcm(str(wav_path), 0.0, probe_media_summary(str(wav_path))["duration"] or 1.0)[:, 0]
    else:
        # Clean 48kHz multi-stage voice isolation WITHOUT altering overall voice RMS
        nr = max(6, min(14, int(round(6 + strength * 8))))
        nlm_s = 0.00012 + strength * 0.00014
        af_parts = [
            "highpass=f=85:poles=2",
            f"anlmdn=s={nlm_s:.6f}:p=0.002:r=0.006",
        ]
        if is_master_audio:
            af_parts.append(f"afftdn=nr={nr}:nf=-30:tn=1")
        cmd = [
            "ffmpeg", "-v", "error",
            "-i", src_path, "-vn",
            "-af", ",".join(af_parts),
            "-ac", "1", "-ar", str(SR), "-f", "f32le", "pipe:1",
        ]
        raw = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout
        arr = np.frombuffer(raw, dtype=np.float32).copy()

        # Gentle non-speech noise-floor gate (-12 dB floor during silent pauses)
        if len(arr) > int(0.3 * SR):
            sos_vox = butter(4, [250, 3600], btype="bandpass", fs=SR, output="sos")
            vox = sosfiltfilt(sos_vox, arr).astype(np.float32)
            env_abs = np.abs(vox)
            att = float(np.exp(-1.0 / (0.015 * SR)))
            rel = float(np.exp(-1.0 / (0.160 * SR)))
            fol = np.zeros_like(env_abs)
            cur = 0.0
            for i in range(len(env_abs)):
                v = float(env_abs[i])
                cur = att * cur + (1.0 - att) * v if v > cur else rel * cur + (1.0 - rel) * v
                fol[i] = cur
            thr = float(np.percentile(fol, 38)) * 1.2
            floor_lin = max(0.18, 0.45 - strength * 0.25)
            gap_gain = np.where(
                fol >= thr,
                1.0,
                floor_lin + (1.0 - floor_lin) * np.clip(fol / max(thr, 1e-6), 0.0, 1.0) ** 2,
            )
            sm_k = np.ones(int(0.02 * SR), dtype=np.float32) / int(0.02 * SR)
            gap_gain = np.convolve(gap_gain.astype(np.float32), sm_k, mode="same")
            arr = (arr * gap_gain).astype(np.float32)

        write_wav_pcm16(wav_path, np.clip(arr, -0.96, 0.96), sr=SR)

    emit_progress(80, "Generating isolated waveform peaks")
    peaks = compute_peaks_int8(arr, sr=SR, peaks_per_sec=100)
    atomic_write_json(peaks_path, peaks, indent=None)
    emit_progress(100, f"Voice isolated ({method})")
    return {
        "cleanedStemWav": str(wav_path),
        "peaksJson": str(peaks_path),
        "method": method,
        "cached": False,
    }


def main() -> int:
    parser = build_cli_parser(
        "Video Studio Audio DSP Engine",
        subcommands=["prepare-stem", "transcribe-words", "build-master-mix", "beat-grid", "measure-lufs", "isolate-voice"],
    )
    args = parser.parse_args()
    try:
        jargs = parse_json_args(args.json_args)
        if args.subcommand == "prepare-stem":
            res = cmd_prepare_stem(jargs)
        elif args.subcommand == "transcribe-words":
            res = cmd_transcribe_words(jargs)
        elif args.subcommand == "build-master-mix":
            res = cmd_build_master_mix(jargs)
        elif args.subcommand == "beat-grid":
            res = cmd_beat_grid(jargs)
        elif args.subcommand == "measure-lufs":
            res = cmd_measure_lufs(jargs)
        elif args.subcommand == "isolate-voice":
            res = cmd_isolate_voice(jargs)
        else:
            raise ValueError(f"Unknown subcommand: {args.subcommand}")
        emit_result(res)
        return 0
    except Exception as exc:
        emit_error(str(exc))
        return 1


if __name__ == "__main__":
    sys.exit(main())
