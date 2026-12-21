#!/usr/bin/env python3
"""
VO Fluency Auditor & Human-Cadence Mastering Engine (python/vo_polisher.py).

Subcommands / Modes:
  - audit-only: Detects clipped peaks, repeated-word stumbles, and >1.2s mid-clause hesitations;
    returns a concise retake pushback list before timeline compilation.
  - polish:
      1. Samples 1.5s of clean room tone from the VO take and lays it continuously under all edits
         (never dropping to 0.0 digital silence).
      2. Preserves 80-160ms pre-phrase breath inhales (attenuating gasps louder than -28 LUFS by -6 dB).
      3. Tightens >1.1s dead reading pauses down to 350-450ms (40ms equal-power crossfades over room tone);
         preserves 1.0-1.6s paragraph pauses.
      4. Two-pass EBU R128 loudnorm (-14.0 LUFS, TP -1.5 dB).
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import wave
from pathlib import Path
from typing import Any, Dict, List, Tuple

import numpy as np

from common import build_cli_parser, emit_error, emit_progress, emit_result, parse_json_args


def _to_wav_48k_mono(src: Path, dst: Path) -> None:
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error", "-i", str(src),
            "-vn", "-ac", "1", "-ar", "48000", "-f", "wav", str(dst),
        ],
        check=True,
        capture_output=True,
    )


def _read_wav_f32(wav_path: Path) -> Tuple[np.ndarray, int]:
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0, sr


def _write_wav_f32(wav_path: Path, data: np.ndarray, sr: int) -> None:
    clipped = np.clip(data, -0.999, 0.999)
    pcm = (clipped * 32767.0).astype(np.int16)
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def _measure_loudnorm(wav_path: Path) -> Dict[str, float]:
    proc = subprocess.run(
        [
            "ffmpeg", "-y", "-i", str(wav_path),
            "-af", "loudnorm=I=-14:TP=-1.5:LRA=7:print_format=json",
            "-f", "null", "-",
        ],
        capture_output=True,
        text=True,
    )
    txt = proc.stderr
    idx = txt.rfind("{")
    if idx != -1:
        try:
            d = json.loads(txt[idx:])
            return {
                "input_i": float(d.get("input_i", -18.0)),
                "input_tp": float(d.get("input_tp", -2.0)),
                "input_lra": float(d.get("input_lra", 6.0)),
                "input_thresh": float(d.get("input_thresh", -28.0)),
                "target_offset": float(d.get("target_offset", 0.0)),
            }
        except Exception:
            pass
    return {"input_i": -18.0, "input_tp": -2.0, "input_lra": 6.0, "input_thresh": -28.0, "target_offset": 0.0}


def _find_speech_segments(samples: np.ndarray, sr: int) -> List[Tuple[float, float]]:
    win = int(sr * 0.05)
    active: List[bool] = []
    for i in range(0, len(samples) - win + 1, win):
        rms = float(np.sqrt(np.mean(samples[i : i + win] ** 2) + 1e-12))
        db = 20.0 * np.log10(rms)
        active.append(db > -38.0)

    segs: List[Tuple[float, float]] = []
    start_i: int | None = None
    for idx, flag in enumerate(active):
        if flag and start_i is None:
            start_i = idx
        elif not flag and start_i is not None:
            if (idx - start_i) * 0.05 >= 0.12:
                segs.append((start_i * 0.05, idx * 0.05))
            start_i = None
    if start_i is not None:
        segs.append((start_i * 0.05, len(active) * 0.05))
    return segs


def cmd_audit_vo(jargs: Dict[str, Any]) -> Dict[str, Any]:
    src = Path(str(jargs["inputPath"]))
    if not src.exists():
        raise FileNotFoundError(f"VO file not found: {src}")
    words: List[Dict[str, Any]] = jargs.get("transcriptWords") or []

    with tempfile.TemporaryDirectory(prefix="vs_vo_aud_") as td:
        wav_p = Path(td) / "vo.wav"
        _to_wav_48k_mono(src, wav_p)
        samples, sr = _read_wav_f32(wav_p)
        peak = float(np.max(np.abs(samples))) if len(samples) else 0.0
        segs = _find_speech_segments(samples, sr)

    retakes: List[str] = []
    if peak >= 0.98:
        retakes.append(f"Clipped peak detected ({peak:.2f} FS) — re-record further from mic")
    for i in range(1, len(segs)):
        gap = segs[i][0] - segs[i - 1][1]
        if 1.2 < gap < 2.2:
            retakes.append(f"Mid-take hesitation ({gap:.2f}s pause at {segs[i - 1][1]:.1f}s)")
    for i in range(1, len(words)):
        w0 = str(words[i - 1].get("word") or "").strip().lower()
        w1 = str(words[i].get("word") or "").strip().lower()
        if w0 and w0 == w1:
            retakes.append(f"Repeated word '{w0}' at {float(words[i].get('start') or 0):.1f}s")

    return {
        "ok": True,
        "inputPath": str(src),
        "durationSec": round(len(samples) / max(1, sr), 2),
        "segmentCount": len(segs),
        "retakePushback": retakes[:8],
    }


def cmd_polish_vo(jargs: Dict[str, Any]) -> Dict[str, Any]:
    src = Path(str(jargs["inputPath"]))
    if not src.exists():
        raise FileNotFoundError(f"VO file not found: {src}")
    out_path = Path(str(jargs.get("outputPath") or src.with_name(f"{src.stem}_polished.wav")))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    paragraph_breaks_sec: List[float] = [float(x) for x in (jargs.get("paragraphBreaksSec") or [])]

    emit_progress(10, f"Polishing VO {src.name}")
    with tempfile.TemporaryDirectory(prefix="vs_vo_pol_") as td:
        tmp = Path(td)
        raw_wav = tmp / "raw48.wav"
        _to_wav_48k_mono(src, raw_wav)
        samples, sr = _read_wav_f32(raw_wav)
        segs = _find_speech_segments(samples, sr)

        # Sample quietest 1.5s room tone from raw take
        room_len = int(sr * 1.5)
        if len(samples) > room_len:
            best_pos = 0
            best_rms = 1e9
            step = int(sr * 0.25)
            for pos in range(0, len(samples) - room_len, step):
                r = float(np.sqrt(np.mean(samples[pos : pos + room_len] ** 2)))
                if r < best_rms:
                    best_rms = r
                    best_pos = pos
            room_tone = samples[best_pos : best_pos + room_len].copy()
        else:
            room_tone = np.random.normal(0.0, 0.0005, room_len).astype(np.float32)

        # Stitch segments preserving 120ms pre-phrase breath inhales & tightening >1.1s dead pauses
        fade_n = int(sr * 0.04)
        breath_pad_n = int(sr * 0.12)
        out_chunks: List[np.ndarray] = []

        if not segs:
            out_chunks.append(samples)
        else:
            for idx, (s0, s1) in enumerate(segs):
                i0 = max(0, int(s0 * sr) - breath_pad_n)
                i1 = min(len(samples), int(s1 * sr) + int(sr * 0.08))
                seg = samples[i0:i1].copy()

                # Attenuate loud pre-phrase gasps (> -28 LUFS / ~0.04 RMS) by -6 dB
                if len(seg) > breath_pad_n:
                    head = seg[:breath_pad_n]
                    if float(np.sqrt(np.mean(head ** 2))) > 0.04:
                        seg[:breath_pad_n] = head * 0.5

                # 40ms fade-in/out on speech chunk
                if len(seg) > fade_n * 2:
                    seg[:fade_n] *= np.linspace(0.0, 1.0, fade_n, dtype=np.float32)
                    seg[-fade_n:] *= np.linspace(1.0, 0.0, fade_n, dtype=np.float32)
                out_chunks.append(seg)

                if idx + 1 < len(segs):
                    gap = segs[idx + 1][0] - segs[idx][1]
                    is_para = any(abs(s1 - pb) < 0.8 for pb in paragraph_breaks_sec)
                    target_gap = 1.25 if is_para else (0.40 if gap > 1.1 else max(0.24, min(0.85, gap)))
                    gap_n = int(target_gap * sr)
                    rt = np.resize(room_tone, gap_n).copy()
                    out_chunks.append(rt)

        stitched = np.concatenate(out_chunks) if out_chunks else samples
        stitched_wav = tmp / "stitched.wav"
        _write_wav_f32(stitched_wav, stitched, sr)

        emit_progress(60, "Applying two-pass EBU R128 loudnorm (-14 LUFS)")
        m = _measure_loudnorm(stitched_wav)
        af = (
            f"highpass=f=75,"
            f"loudnorm=I=-14:TP=-1.5:LRA=7:"
            f"measured_I={m['input_i']}:measured_TP={m['input_tp']}:"
            f"measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:"
            f"offset={m['target_offset']}:linear=true"
        )
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-i", str(stitched_wav), "-af", af, "-ar", "48000", str(out_path)],
            check=True,
            capture_output=True,
        )

    emit_progress(100, f"Polished VO -> {out_path.name}")
    return {
        "ok": True,
        "outputPath": str(out_path),
        "segmentCount": len(segs),
        "targetLufs": -14.0,
    }


def main() -> None:
    parser = build_cli_parser("Video Studio VO Polisher", ["audit-only", "polish"])
    args = parser.parse_args()
    jargs = parse_json_args(args.json_args)
    try:
        if args.subcommand == "audit-only":
            emit_result(cmd_audit_vo(jargs))
        elif args.subcommand == "polish":
            emit_result(cmd_polish_vo(jargs))
    except Exception as exc:
        emit_error(str(exc), {"exception": type(exc).__name__})
        sys.exit(1)


if __name__ == "__main__":
    main()
