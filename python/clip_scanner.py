#!/usr/bin/env python3
"""
Stage-A Local M1 Day Clip Scanner (`clip_scanner.py` + `clip_heuristics.py`).
  1. Single-pass `cap.grab()` optical flow (160x288 @ ~7.5fps) + in-memory 540p JPEG sample cache
  2. Native Apple Vision ANE face pass (`vision_face_detect.swift`)
  3. 16 kHz audio forensics, ambience harvesting & single-load `mlx_whisper` batch pass
  4. Zero-reopen contact grids (`cache/grids/*.jpg`), spatial keyframes & `cache/clip_index.json`
"""
from __future__ import annotations

import io
import json
import math
import os
import subprocess
import sys
import tempfile
import threading
import time
import wave
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

from clip_heuristics import (
    classify_ground_or_junk_shot,
    filter_whisper_words,
    frame_visual_metrics,
    infer_shot_scale,
    merge_and_cap_clean_shots,
)
from common import (
    HRP_PROXIES_DIR,
    RAW_VIDEOS_DIR,
    RAW_VOLUME_DIR,
    PERSONAL_BRAND_MEDIA,
    SOUND_BANK_DIR,
    build_cli_parser,
    emit_error,
    emit_progress,
    emit_result,
    parse_json_args,
    probe_media_summary,
)
from media_brain import search_media_brain, sync_all_roots_to_brain, sync_day_index_to_brain

REPO_ROOT = Path(__file__).resolve().parent.parent
VISION_SWIFT_SRC = Path(__file__).resolve().parent / "vision_face_detect.swift"
VISION_FACE_BIN = REPO_ROOT / "data" / "cache" / "vision_face_detect"
VISION_BATCH_CLIPS = 16
_VISION_COMPILE_LOCK = threading.Lock()
_VISION_READY: Optional[Path] = None
_VISION_CHECKED = False

HARVEST_BANK_DIR = SOUND_BANK_DIR
DEFAULT_LIBRARY_ROOTS = [
    HRP_PROXIES_DIR,
    PERSONAL_BRAND_MEDIA / "training-proxies",
    PERSONAL_BRAND_MEDIA / "curiosity-proxies",
    PERSONAL_BRAND_MEDIA / "explainer-proxies",
]
STILL_EXTS = {".jpg", ".jpeg", ".png", ".webp"}


_frame_visual_metrics = frame_visual_metrics


def _fmt_ts(sec: float) -> str:
    m = int(sec // 60)
    s = sec - m * 60
    return f"{m:02d}:{s:05.2f}"


def _probe_raw_native_fps(day_folder: Path, stem: str) -> Optional[float]:
    """Probe the true capture FPS (e.g. 59.94 / 60.0 / 29.97) from VIDEO_STUDIO_RAW_ROOT/<day>."""
    raw_dir = RAW_VIDEOS_DIR / day_folder.name
    if not raw_dir.is_dir():
        return None
    cand: Optional[Path] = None
    for ext in (".MOV", ".mov", ".MP4", ".mp4", ".M4V", ".m4v"):
        p = raw_dir / f"{stem}{ext}"
        if p.is_file():
            cand = p
            break
    if cand is None:
        return None
    try:
        proc = subprocess.run(
            [
                "ffprobe", "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=avg_frame_rate,r_frame_rate",
                "-of", "default=noprint_wrappers=1:nokey=1",
                str(cand),
            ],
            capture_output=True,
            text=True,
            timeout=6,
        )
        if proc.returncode != 0:
            return None
        for line in proc.stdout.strip().splitlines():
            line = line.strip()
            if not line or line == "0/0":
                continue
            if "/" in line:
                num_s, den_s = line.split("/", 1)
                num, den = float(num_s), float(den_s)
                if den > 0 and num > 0:
                    val = num / den
                    if 10.0 <= val <= 240.0:
                        return round(val, 2)
            else:
                val = float(line)
                if 10.0 <= val <= 240.0:
                    return round(val, 2)
    except Exception:
        return None
    return None


def _ensure_vision_face_binary() -> Optional[Path]:
    """Compile macOS Apple Vision face detector lazily once (uses ANE, zero model downloads)."""
    global _VISION_READY, _VISION_CHECKED
    with _VISION_COMPILE_LOCK:
        if _VISION_CHECKED:
            return _VISION_READY
        _VISION_CHECKED = True
        if not VISION_SWIFT_SRC.exists():
            return None
        needs_build = (
            not VISION_FACE_BIN.exists()
            or VISION_FACE_BIN.stat().st_mtime < VISION_SWIFT_SRC.stat().st_mtime
        )
        if not needs_build:
            _VISION_READY = VISION_FACE_BIN
            return _VISION_READY
        try:
            VISION_FACE_BIN.parent.mkdir(parents=True, exist_ok=True)
            mc_dir = Path("/tmp/vs_swift_mc")
            mc_dir.mkdir(parents=True, exist_ok=True)
            proc = subprocess.run(
                [
                    "swiftc",
                    "-O",
                    "-module-cache-path",
                    str(mc_dir),
                    str(VISION_SWIFT_SRC),
                    "-o",
                    str(VISION_FACE_BIN),
                    "-framework",
                    "Vision",
                    "-framework",
                    "ImageIO",
                    "-framework",
                    "Foundation",
                ],
                capture_output=True,
                text=True,
                timeout=45,
            )
            if proc.returncode == 0 and VISION_FACE_BIN.exists():
                _VISION_READY = VISION_FACE_BIN
        except Exception:
            _VISION_READY = None
        return _VISION_READY


def _detect_faces_apple_vision(frame_paths: List[Path]) -> Tuple[Dict[str, Optional[Dict[str, float]]], bool, Optional[str]]:
    """Run one Apple Vision ANE subprocess across all sampled frames for a clip."""
    if not frame_paths:
        return {}, True, None
    bin_path = _ensure_vision_face_binary()
    if not bin_path:
        return {}, False, "vision_face_detect binary unavailable"
    try:
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as tf:
            json.dump([str(p) for p in frame_paths], tf)
            list_path = Path(tf.name)
        try:
            proc = subprocess.run(
                [str(bin_path), str(list_path)],
                capture_output=True,
                text=True,
                timeout=max(30, min(180, 15 + len(frame_paths) // 6)),
            )
            if proc.returncode == 0 and proc.stdout.strip():
                raw = json.loads(proc.stdout.strip().splitlines()[-1])
                if isinstance(raw, dict) and "faces" in raw:
                    faces = raw.get("faces") or {}
                    ok = bool(raw.get("ok"))
                    first_err = raw.get("firstError")
                    return faces, ok, str(first_err) if first_err else None
                if isinstance(raw, dict):
                    return raw, True, None
        finally:
            try:
                list_path.unlink(missing_ok=True)
            except Exception:
                pass
    except Exception as exc:
        return {}, False, str(exc)[:180]
    return {}, False, "vision_face_detect returned empty output"


def _run_whisper_subprocess(audio_path: Path) -> List[Dict[str, Any]]:
    """Single-clip mlx_whisper helper (legacy fallback)."""
    res = _run_whisper_batch([("single", audio_path)])
    return res.get("single", [])


_WHISPER_STREAM_CODE = (
    "import inspect, json, sys, gc\n"
    "import mlx.core as mx\n"
    "import mlx_whisper\n"
    "repo = 'mlx-community/whisper-large-v3-turbo'\n"
    "try: mlx_whisper.transcribe.ModelHolder.get_model(repo, mx.float16)\n"
    "except Exception: pass\n"
    "sig = inspect.signature(mlx_whisper.transcribe)\n"
    "has_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())\n"
    "extra_kw = {k: v for k, v in (('temperature', 0.0), ('condition_on_previous_text', False), ('no_speech_threshold', 0.6), ('compression_ratio_threshold', 2.2)) if has_kw or k in sig.parameters}\n"
    "def _ok(s):\n"
    "    ws = s.get('words') or []\n"
    "    return bool(ws) and float(s.get('compression_ratio') or 0) <= 2.2 and float(s.get('avg_logprob') or -9) >= -0.95 and not (float(s.get('no_speech_prob') or 0) > 0.45 and float(s.get('avg_logprob') or -9) < -0.60) and (sum(float(w.get('probability', 1.0)) for w in ws) / len(ws)) >= 0.35\n"
    "lang_hint, idx_it = None, 0\n"
    "for raw_l in sys.stdin:\n"
    "    raw_l = raw_l.strip()\n"
    "    if not raw_l: continue\n"
    "    idx_it += 1\n"
    "    it = json.loads(raw_l)\n"
    "    aid = it['aid']\n"
    "    try:\n"
    "        kw = dict(extra_kw)\n"
    "        if lang_hint and has_kw: kw['language'] = lang_hint\n"
    "        res = mlx_whisper.transcribe(it['wav'], path_or_hf_repo=repo, word_timestamps=True, **kw)\n"
    "        words = [{'word': str(w.get('word','')).strip(), 'start': round(float(w.get('start',0)), 3), 'end': round(float(w.get('end',0)), 3)} "
    "for seg in (res.get('segments') or []) if _ok(seg) for w in (seg.get('words') or []) if str(w.get('word','')).strip()]\n"
    "        if not lang_hint and len(words) >= 8 and res.get('language'): lang_hint = res['language']\n"
    "        print(json.dumps({'aid': aid, 'ok': True, 'words': words}), flush=True)\n"
    "    except Exception as exc:\n"
    "        print(json.dumps({'aid': aid, 'ok': False, 'words': [], 'err': str(exc)[:180]}), flush=True)\n"
    "    if idx_it % 12 == 0: gc.collect()\n"
)


class _WhisperStreamSession:
    """Streams WAV paths over stdin to one persistent M1 GPU mlx_whisper worker concurrently with CPU/ANE scan."""
    def __init__(self, on_done: Optional[Callable[[int, str], None]] = None) -> None:
        self.results: Dict[str, List[Dict[str, Any]]] = {}
        self.completed = 0
        self._on_done = on_done
        self._proc = subprocess.Popen(
            [sys.executable, "-c", _WHISPER_STREAM_CODE],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1,
        )
        self._reader = threading.Thread(target=self._read_loop, daemon=True)
        self._reader.start()

    def _read_loop(self) -> None:
        assert self._proc.stdout is not None
        for line in self._proc.stdout:
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                ev = json.loads(line)
                aid = str(ev.get("aid") or "")
                if aid:
                    self.results[aid] = ev.get("words") or []
                    self.completed += 1
                    if self._on_done:
                        self._on_done(self.completed, aid)
            except Exception:
                continue

    def submit(self, aid: str, wav_path: Path) -> None:
        try:
            if self._proc.stdin and self._proc.poll() is None:
                self._proc.stdin.write(json.dumps({"aid": aid, "wav": str(wav_path)}) + "\n")
                self._proc.stdin.flush()
        except Exception:
            self.results.setdefault(aid, [])

    def finish(self) -> Dict[str, List[Dict[str, Any]]]:
        try:
            if self._proc.stdin:
                self._proc.stdin.close()
        except Exception:
            pass
        self._reader.join(timeout=300)
        try:
            self._proc.wait(timeout=30)
        except Exception:
            self._proc.kill()
        return self.results


def _run_whisper_batch(candidates: List[Tuple[str, Path]], progress_cb: Optional[Callable[[int, int, str], None]] = None) -> Dict[str, List[Dict[str, Any]]]:
    if not candidates:
        return {}
    total = len(candidates)
    with tempfile.TemporaryDirectory(prefix="vs_whisp_batch_") as td:
        td_path = Path(td)
        sess = _WhisperStreamSession(on_done=(lambda done, aid: progress_cb(done, total, aid)) if progress_cb else None)
        for aid, vp in candidates:
            wp = vp if vp.suffix.lower() == ".wav" else (td_path / f"{aid}.wav")
            if vp.suffix.lower() == ".wav" or _extract_pcm_16k(vp, wp):
                sess.submit(aid, wp)
            else:
                sess.results[aid] = []
        return sess.finish()


def _extract_pcm_16k(video_path: Path, out_wav: Path) -> bool:
    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error", "-i", str(video_path),
                "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", str(out_wav),
            ],
            capture_output=True,
            timeout=30,
        )
        return proc.returncode == 0 and out_wav.exists() and out_wav.stat().st_size > 100
    except Exception:
        return False


def _read_wav_float(wav_path: Path) -> Tuple[np.ndarray, int]:
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    return samples, sr


def analyze_audio_forensics(
    video_path: Path,
    asset_id: str,
    duration_sec: float,
    skip_whisper: bool,
    harvest_dir: Path,
    keep_wav_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Analyze wind overload (20-350 Hz), speech windows, transients, and harvest clean ambience."""
    with tempfile.TemporaryDirectory(prefix="vs_aud_") as td:
        wav_path = keep_wav_path if keep_wav_path is not None else (Path(td) / "mono16k.wav")
        empty_aud = {"audioClass": "clean_field_audio", "words": [], "windWindows": [], "transients": [], "harvestedPaths": []}
        if not _extract_pcm_16k(video_path, wav_path):
            return empty_aud
        samples, sr = _read_wav_float(wav_path)
        if len(samples) < sr * 0.25:
            return empty_aud

        words = [] if skip_whisper else filter_whisper_words(_run_whisper_subprocess(wav_path), duration_sec)

        # 250ms windows for 20-350 Hz wind rumble vs overall RMS
        win_len = max(1, int(sr * 0.25))
        wind_flags: List[bool] = []
        rms_vals: List[float] = []
        speech_energy_windows = 0
        for i in range(0, len(samples) - win_len + 1, win_len):
            chunk = samples[i : i + win_len]
            rms = float(np.sqrt(np.mean(chunk * chunk) + 1e-9))
            rms_vals.append(rms)
            spec = np.abs(np.fft.rfft(chunk * np.hanning(len(chunk))))
            freqs = np.fft.rfftfreq(len(chunk), d=1.0 / sr)
            low_mask = (freqs >= 20.0) & (freqs <= 350.0)
            speech_mask = (freqs >= 300.0) & (freqs <= 3400.0)
            high_mask, vhi_mask = freqs > 350.0, freqs > 3600.0
            low_e = float(np.mean(spec[low_mask] ** 2)) if np.any(low_mask) else 0.0
            speech_e = float(np.mean(spec[speech_mask] ** 2)) if np.any(speech_mask) else 0.0
            high_e = float(np.mean(spec[high_mask] ** 2)) if np.any(high_mask) else 1e-9
            vhi_e = float(np.mean(spec[vhi_mask] ** 2)) if np.any(vhi_mask) else 1e-9
            is_wind = rms > 0.045 and (low_e / max(1e-9, high_e)) > 5.5
            wind_flags.append(is_wind)
            if rms > 0.025 and not is_wind and speech_e > low_e * 0.65 and speech_e > vhi_e * 3.0:
                speech_energy_windows += 1

        wind_ratio = sum(1 for w in wind_flags if w) / max(1, len(wind_flags))
        wind_contaminated = wind_ratio > 0.18

        # Crisp high-freq transient peaks (shutter_click, pole_clack, cowbell)
        transients: List[Dict[str, Any]] = []
        hop = max(1, int(sr * 0.05))
        prev_e = 0.0
        for i in range(0, len(samples) - hop, hop):
            chunk = samples[i : i + hop]
            e = float(np.max(np.abs(chunk)))
            sec = i / float(sr)
            if e > 0.35 and e > prev_e * 3.2 and (not transients or sec - transients[-1]["sec"] > 0.6):
                spec = np.abs(np.fft.rfft(chunk))
                freqs = np.fft.rfftfreq(len(chunk), d=1.0 / sr)
                centroid = float(np.sum(freqs * spec) / max(1e-6, np.sum(spec)))
                if centroid > 2600:
                    kind = "shutter_click"
                elif 1200 <= centroid <= 2600:
                    kind = "pole_clack"
                else:
                    kind = "cowbell"
                transients.append({"sec": round(sec, 2), "kind": kind})
            prev_e = 0.7 * prev_e + 0.3 * e

        # Harvest >=3.0s wind-free, speech-free clean field audio windows
        harvested_paths: List[str] = []
        speech_spans = [(float(w.get("start", 0)), float(w.get("end", 0))) for w in words]
        clean_run_start: Optional[float] = None
        for idx_w, is_w in enumerate(wind_flags):
            t0 = idx_w * 0.25
            t1 = t0 + 0.25
            in_speech = any(not (t1 <= s0 - 0.15 or t0 >= s1 + 0.15) for s0, s1 in speech_spans)
            if not is_w and not in_speech:
                if clean_run_start is None:
                    clean_run_start = t0
            else:
                if clean_run_start is not None and (t0 - clean_run_start) >= 3.0 and len(harvested_paths) < 2:
                    harvest_dir.mkdir(parents=True, exist_ok=True)
                    out_h = harvest_dir / f"{asset_id}_amb_{int(clean_run_start)}s.wav"
                    if not out_h.exists():
                        subprocess.run(
                            [
                                "ffmpeg", "-y", "-v", "error",
                                "-ss", f"{clean_run_start:.2f}", "-t", f"{min(10.0, t0 - clean_run_start):.2f}",
                                "-i", str(video_path), "-vn", "-ac", "2", "-ar", "48000", str(out_h),
                            ],
                            capture_output=True,
                            timeout=20,
                        )
                    if out_h.exists():
                        harvested_paths.append(str(out_h))
                clean_run_start = None

        audio_class = "wind_contaminated" if wind_contaminated else ("clean_speech" if len(words) >= 4 else "clean_field_audio")
        p90_rms = float(np.percentile(rms_vals, 90)) if rms_vals else 0.0
        is_dead_silent = (speech_energy_windows == 0 and p90_rms < 0.016) or (
            speech_energy_windows == 0 and not wind_contaminated and p90_rms < 0.038
        )
        return {
            "audioClass": audio_class,
            "audioPeaks": [round(float(np.max(np.abs(block))), 4) for block in np.array_split(samples, min(512, len(samples)))],
            "words": words, "transients": transients[:12], "harvestedPaths": harvested_paths,
            "hasSpeechEnergy": speech_energy_windows >= 4, "isDeadSilent": is_dead_silent,
        }


def extract_video_motion_and_frames(
    video_path: Path,
    vision_out_dir: Path,
    file_prefix: str = "",
) -> Dict[str, Any]:
    """Pass 1: single-pass cap.grab() optical flow, JPEG cache & Vision frame export (batch-friendly)."""
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return {"opened": False}

    fps = cap.get(cv2.CAP_PROP_FPS) or 24.0
    vid_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    vid_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    duration_sec = total_frames / max(1.0, fps)

    prev_gray: Optional[np.ndarray] = None
    dx_series: List[float] = []
    dy_series: List[float] = []
    mag_series: List[float] = []
    top_mag_series: List[float] = []
    bot_mag_series: List[float] = []
    delta_series: List[float] = []
    fg_ratio_series: List[float] = []
    hist_series: List[np.ndarray] = []
    tilt_samples: List[float] = []
    metric_samples: List[Dict[str, Any]] = []
    metric_series: List[Tuple[float, Dict[str, Any]]] = []
    cached_jpegs: List[Tuple[float, bytes]] = []

    frame_idx = 0
    step = max(1, int(round(fps / 7.5)))  # Sample ~7.5 fps for optical flow (~2x faster, catches pans/walks/wrist-flips cleanly)
    sample_dt = step / max(1.0, fps)
    face_stride = max(1, int(round(0.55 / max(0.02, sample_dt))))  # ~1.8 fps for Apple Vision
    metric_every = max(1, total_frames // 5) if total_frames > 0 else 30
    jpeg_stride = max(1, total_frames // 24) if total_frames > 0 else 15

    vision_frames: List[Tuple[int, Path]] = []
    prefix = f"{file_prefix}_" if file_prefix else ""
    sample_idx = 0
    while True:
        need_metric = frame_idx % metric_every == 0 and len(metric_samples) < 5
        need_flow = frame_idx % step == 0
        need_jpeg = frame_idx % jpeg_stride == 0 and len(cached_jpegs) < 28
        if not (need_metric or need_flow or need_jpeg):
            if not cap.grab():
                break
            frame_idx += 1
            continue

        ret, frame = cap.read()
        if not ret:
            break
        if need_jpeg:
            fh, fw = frame.shape[:2]
            kw = min(540, fw)
            kh = max(1, int(round(kw * fh / max(1, fw))))
            small_kf = cv2.resize(frame, (kw, kh), interpolation=cv2.INTER_AREA) if kw < fw else frame
            ts_kf = round(frame_idx / max(1.0, fps), 2)
            ok_enc, buf = cv2.imencode(".jpg", small_kf, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
            if ok_enc:
                cached_jpegs.append((ts_kf, buf.tobytes()))
            metric_series.append((ts_kf, _frame_visual_metrics(small_kf)))
        if need_metric and not need_jpeg:
            metric_samples.append(_frame_visual_metrics(frame))
        if not need_flow:
            frame_idx += 1
            continue

        small = cv2.resize(frame, (160, 288), interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
        h_hist = cv2.calcHist([hsv], [0], None, [16], [0, 180]).flatten()
        s_hist = cv2.calcHist([hsv], [1], None, [16], [0, 256]).flatten()
        hv = np.concatenate([h_hist, s_hist]).astype(np.float32)
        hv_norm = float(np.linalg.norm(hv))
        if hv_norm > 1e-6:
            hv = hv / hv_norm
        hist_series.append(hv)

        if prev_gray is not None:
            flow = cv2.calcOpticalFlowFarneback(prev_gray, gray, None, 0.5, 2, 11, 2, 5, 1.1, 0)
            dx = float(np.median(flow[..., 0]))
            dy = float(np.median(flow[..., 1]))
            fmag = np.sqrt(flow[..., 0] ** 2 + flow[..., 1] ** 2)
            mag = float(np.mean(fmag))
            top_mag = float(np.mean(fmag[:96, :]))
            bot_mag = float(np.mean(fmag[192:, :]))
            p90 = float(np.percentile(fmag, 90))
            p20 = float(np.percentile(fmag, 20))
            fg_ratio = p90 / max(0.08, p20)
            diff = float(np.mean(np.abs(gray.astype(np.float32) - prev_gray.astype(np.float32))) / 255.0)
            dx_series.append(dx)
            dy_series.append(dy)
            mag_series.append(mag)
            top_mag_series.append(top_mag)
            bot_mag_series.append(bot_mag)
            delta_series.append(diff)
            fg_ratio_series.append(fg_ratio)
        else:
            dx_series.append(0.0)
            dy_series.append(0.0)
            mag_series.append(0.0)
            top_mag_series.append(0.0)
            bot_mag_series.append(0.0)
            delta_series.append(0.0)
            fg_ratio_series.append(1.0)

        # Save compact RGB frame at ~1.8 fps for batched Apple Vision ANE face pass
        if sample_idx % face_stride == 0:
            fp = vision_out_dir / f"{prefix}f_{sample_idx:05d}.jpg"
            fh, fw = frame.shape[:2]
            tw = 240
            th = max(135, int(round(tw * fh / max(1, fw))))
            cv2.imwrite(str(fp), cv2.resize(frame, (tw, th), interpolation=cv2.INTER_AREA), [int(cv2.IMWRITE_JPEG_QUALITY), 82])
            vision_frames.append((sample_idx, fp))

        if len(tilt_samples) < 5:
            edges = cv2.Canny(gray, 60, 150)
            lines = cv2.HoughLinesP(edges, 1, math.pi / 180.0, threshold=35, minLineLength=45, maxLineGap=8)
            if lines is not None:
                for line in lines[:8]:
                    x1, y1, x2, y2 = np.asarray(line).reshape(-1)[:4]
                    if abs(x2 - x1) > 20:
                        ang = math.degrees(math.atan2(y2 - y1, x2 - x1))
                        if -12.0 <= ang <= 12.0:
                            tilt_samples.append(ang)

        prev_gray = gray
        sample_idx += 1
        frame_idx += 1

    cap.release()
    return {
        "opened": True,
        "fps": fps,
        "vid_w": vid_w,
        "vid_h": vid_h,
        "duration_sec": duration_sec,
        "sample_dt": sample_dt,
        "dx_series": dx_series,
        "dy_series": dy_series,
        "mag_series": mag_series,
        "top_mag_series": top_mag_series,
        "bot_mag_series": bot_mag_series,
        "delta_series": delta_series,
        "fg_ratio_series": fg_ratio_series,
        "hist_series": hist_series,
        "tilt_samples": tilt_samples,
        "metric_samples": metric_samples,
        "metric_series": metric_series,
        "cached_jpegs": cached_jpegs,
        "vision_frames": vision_frames,
    }


def finalize_video_motion_and_faces(
    raw: Dict[str, Any],
    words: List[Dict[str, Any]],
    vision_map: Dict[str, Optional[Dict[str, float]]],
    vision_ok: bool,
    vision_err: Optional[str],
) -> Dict[str, Any]:
    """Pass 2: merge batched Apple Vision face detections into quarantine, motion & confidence metadata."""
    if not raw.get("opened"):
        return {
            "durationSec": 0.0, "quarantinedZones": [], "horizonTiltDeg": 0.0, "motionClass": "static_subject",
            "hasTalkingFace": False, "visualPeakSec": 0.5, "focalX": 0.5, "focalY": 0.45,
            "topThirdBrightness": "medium", "cinematicScore": 50.0, "skinRatio": 0.0,
            "confidenceFlag": "CONFIRMED_SCENIC_BROLL", "faceDetector": "fallback",
            "series": {"sampleDt": 0.1, "dx": [], "dy": [], "mag": [], "topMag": [], "botMag": [], "delta": [], "fgRatio": [], "faces": []},
        }

    fps = raw["fps"]
    vid_w = raw["vid_w"]
    vid_h = raw["vid_h"]
    duration_sec = raw["duration_sec"]
    sample_dt = raw["sample_dt"]
    dx_series = raw["dx_series"]
    dy_series = raw["dy_series"]
    mag_series = raw["mag_series"]
    top_mag_series = raw["top_mag_series"]
    bot_mag_series = raw["bot_mag_series"]
    delta_series = raw["delta_series"]
    fg_ratio_series = raw["fg_ratio_series"]
    hist_series = raw["hist_series"]
    tilt_samples = raw["tilt_samples"]
    metric_samples = raw["metric_samples"]
    metric_series = raw["metric_series"]
    cached_jpegs = raw["cached_jpegs"]
    vision_frames = raw["vision_frames"]

    face_boxes: List[Optional[Dict[str, float]]] = [None] * len(mag_series)
    last_box: Optional[Dict[str, float]] = None
    vision_idx_map: Dict[int, Optional[Dict[str, float]]] = {}
    for s_idx, fp in vision_frames:
        box = vision_map.get(str(fp))
        if isinstance(box, dict) and box.get("w", 0) > 0:
            vision_idx_map[s_idx] = {
                "x": round(float(box["x"]), 4),
                "y": round(float(box["y"]), 4),
                "w": round(float(box["w"]), 4),
                "h": round(float(box["h"]), 4),
            }
        else:
            vision_idx_map[s_idx] = None

    for i in range(len(mag_series)):
        if i in vision_idx_map:
            last_box = vision_idx_map[i]
        face_boxes[i] = last_box

    quarantined: List[Dict[str, Any]] = []
    add_q = lambda s, e, r, c: quarantined.append({"startSec": round(s, 2), "endSec": round(e, 2), "reason": r, "confidence": c})

    # 1. Camera grab jerk (acceleration spike)
    for i in range(2, len(mag_series)):
        if mag_series[i] > 8.5 and mag_series[i] - mag_series[i - 1] > 4.5:
            add_q(max(0.0, i * sample_dt - 0.3), min(duration_sec, i * sample_dt + 0.5), "camera_grab_jerk", 0.82)

    # 1b. Wrist-flip blur (sustained extreme flow >= 0.25s, e.g. selfie <-> landscape swing)
    wf_run_start: Optional[int] = None
    min_wf_samples = max(3, int(round(0.25 / max(0.02, sample_dt))))
    for i, m in enumerate(mag_series):
        if m > 7.5:
            if wf_run_start is None:
                wf_run_start = i
        else:
            if wf_run_start is not None and (i - wf_run_start) >= min_wf_samples:
                add_q(max(0.0, wf_run_start * sample_dt - 0.15), min(duration_sec, i * sample_dt + 0.15), "wrist_flip_blur", 0.85)
            wf_run_start = None
    if wf_run_start is not None and (len(mag_series) - wf_run_start) >= min_wf_samples:
        add_q(max(0.0, wf_run_start * sample_dt - 0.15), duration_sec, "wrist_flip_blur", 0.85)

    # 2. Camera stop tilt at clip end (last 1.5s downward pitch)
    if len(dy_series) > 6 and float(np.mean(dy_series[-max(3, int(1.5 / sample_dt)) :])) > 2.2:
        add_q(max(0.0, duration_sec - 1.5), duration_sec, "camera_stop_tilt", 0.8)

    # 3. Pan reversal (strong left <-> right flip mid-clip)
    for i in range(4, len(dx_series) - 2):
        prev_dx, next_dx = float(np.mean(dx_series[i - 3 : i])), float(np.mean(dx_series[i : i + 3]))
        if abs(prev_dx) > 1.8 and abs(next_dx) > 1.8 and (prev_dx * next_dx < 0):
            add_q(max(0.0, i * sample_dt - 0.4), min(duration_sec, i * sample_dt + 0.4), "pan_reversal", 0.78)
            break

    # 4. Tripod setup empty & retrieval walkback
    med_mag = float(np.median(mag_series)) if mag_series else 0.0
    if med_mag < 0.7 and len(face_boxes) > 6:
        first_face = next((i for i, b in enumerate(face_boxes) if b is not None), None)
        if first_face is not None and first_face * sample_dt >= 1.2 and first_face < len(face_boxes) * 0.6:
            add_q(0.0, first_face * sample_dt, "tripod_setup_empty", 0.75)
        tail_faces = [(i, b) for i, b in enumerate(face_boxes[-max(4, int(3.0 / sample_dt)) :]) if b is not None]
        if len(tail_faces) >= 3:
            areas = [b["w"] * b["h"] for _, b in tail_faces]
            if areas[-1] > areas[0] * 1.45 and duration_sec > 4.0:
                add_q(max(0.0, duration_sec - 2.5), duration_sec, "tripod_retrieval_walkback", 0.74)

    # Merge overlapping quarantine zones
    quarantined.sort(key=lambda z: (z["startSec"], z["endSec"]))
    merged_q: List[Dict[str, Any]] = []
    for q in quarantined:
        if merged_q and q["startSec"] <= merged_q[-1]["endSec"] + 0.15:
            merged_q[-1]["endSec"] = round(max(merged_q[-1]["endSec"], q["endSec"]), 2)
        else:
            merged_q.append(q)

    # Motion classification (clip-level fallback)
    med_delta = float(np.median(delta_series)) if delta_series else 0.0
    med_dx = float(np.median(dx_series)) if dx_series else 0.0
    med_dy = float(np.median(dy_series)) if dy_series else 0.0
    med_fg = float(np.median(fg_ratio_series)) if fg_ratio_series else 1.0
    if med_mag < 0.48:
        if med_fg > 2.6 and med_delta > 0.012:
            motion_class = "walk_through_static"
        else:
            motion_class = "locked_living_texture" if med_delta > 0.015 else "still_photo"
    elif med_dx > 1.15:
        motion_class = "pan_right"
    elif med_dx < -1.15:
        motion_class = "pan_left"
    elif med_dy < -1.15:
        motion_class = "tilt_up_reveal"
    elif med_mag >= 0.85:
        motion_class = "forward_walk"
    else:
        motion_class = "static_subject"

    all_metrics = [m for _, m in metric_series] if metric_series else metric_samples
    skin_ratio = round(float(np.median([m["skinRatio"] for m in all_metrics])), 4) if all_metrics else 0.0
    focal_x = round(float(np.median([m["focalX"] for m in all_metrics])), 3) if all_metrics else 0.5
    focal_y = round(float(np.median([m["focalY"] for m in all_metrics])), 3) if all_metrics else 0.45
    cinematic_score = round(float(np.median([m["cinematicScore"] for m in all_metrics])), 1) if all_metrics else 50.0
    mean_luma = float(np.median([m.get("meanLuma", 120.0) for m in all_metrics])) if all_metrics else 120.0
    contrast = float(np.median([m.get("contrast", 40.0) for m in all_metrics])) if all_metrics else 40.0
    mean_sat = float(np.median([m.get("meanSat", 50.0) for m in all_metrics])) if all_metrics else 50.0
    top_bot_luma_diff = float(np.median([m.get("topBotLumaDiff", 30.0) for m in all_metrics])) if all_metrics else 30.0
    upper_struct_lines = int(round(float(np.median([m.get("upperStructLines", 0) for m in all_metrics])))) if all_metrics else 0
    top_lap_var = float(np.median([m.get("topLapVar", 500.0) for m in all_metrics])) if all_metrics else 500.0
    bot_lap_var = float(np.median([m.get("botLapVar", 500.0) for m in all_metrics])) if all_metrics else 500.0
    edge_center_ratio = float(np.median([m.get("edgeCenterRatio", 0.35) for m in all_metrics])) if all_metrics else 0.35
    top_brights = [m["topThirdBrightness"] for m in all_metrics] or ["medium"]
    top_bright = max(set(top_brights), key=top_brights.count)

    vision_has_face = any(b is not None for b in face_boxes)
    if (vision_has_face or (not vision_ok and skin_ratio > 0.085)) and len(words) >= 4:
        has_talking_face = True
        confidence_flag = "CONFIRMED_TALKING_CLIP"
    elif vision_has_face and len(words) < 4:
        has_talking_face = False
        confidence_flag = "CONFIRMED_SILENT_HUMAN"
    else:
        has_talking_face = False
        confidence_flag = "CONFIRMED_SCENIC_BROLL"

    horizon_tilt = round(float(np.median(tilt_samples)), 2) if tilt_samples else 0.0
    peak_idx = int(np.argmax(delta_series)) if delta_series else 0
    visual_peak_sec = round(max(0.2, min(max(0.3, duration_sec - 0.2), peak_idx * sample_dt)), 2)

    return {
        "durationSec": round(duration_sec, 2),
        "width": vid_w,
        "height": vid_h,
        "sourceFps": round(float(fps), 2),
        "quarantinedZones": merged_q,
        "horizonTiltDeg": horizon_tilt,
        "motionClass": motion_class,
        "hasTalkingFace": has_talking_face,
        "visualPeakSec": visual_peak_sec,
        "focalX": focal_x,
        "focalY": focal_y,
        "topThirdBrightness": top_bright,
        "cinematicScore": cinematic_score,
        "skinRatio": skin_ratio,
        "meanLuma": mean_luma,
        "contrast": contrast,
        "meanSat": mean_sat,
        "topBotLumaDiff": top_bot_luma_diff,
        "upperStructLines": upper_struct_lines,
        "topLapVar": top_lap_var,
        "botLapVar": bot_lap_var,
        "edgeCenterRatio": edge_center_ratio,
        "medMag": med_mag,
        "medTopMag": float(np.median(top_mag_series[1:])) if len(top_mag_series) > 1 else 0.0,
        "medBotMag": float(np.median(bot_mag_series[1:])) if len(bot_mag_series) > 1 else 0.0,
        "metricSeries": metric_series,
        "cachedJpegs": cached_jpegs,
        "confidenceFlag": confidence_flag,
        "visionHasFace": bool(vision_has_face),
        "faceDetector": "apple_vision" if vision_ok else "error_needs_host_ane",
        "faceDetectorError": vision_err,
        "series": {
            "sampleDt": sample_dt,
            "dx": dx_series,
            "dy": dy_series,
            "mag": mag_series,
            "topMag": top_mag_series,
            "botMag": bot_mag_series,
            "delta": delta_series,
            "fgRatio": fg_ratio_series,
            "hist": hist_series,
            "faces": face_boxes,
        },
    }


def analyze_video_motion_and_faces(
    video_path: Path,
    words: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Single-clip wrapper: optical flow + Apple Vision ANE face & phone-fumble scanner."""
    with tempfile.TemporaryDirectory(prefix="vs_vface_") as td:
        raw = extract_video_motion_and_frames(video_path, Path(td))
        if not raw.get("opened"):
            return finalize_video_motion_and_faces(raw, words, {}, False, None)
        vision_map, vision_ok, vision_err = _detect_faces_apple_vision([p for _, p in raw["vision_frames"]])
        return finalize_video_motion_and_faces(raw, words, vision_map, vision_ok, vision_err)


def _export_keyframe_jpg(
    video_path: Path,
    sec: float,
    out_jpg: Path,
    cached_jpegs: Optional[List[Tuple[float, bytes]]] = None,
) -> Optional[str]:
    """Export one clean full-frame 540px spatial keyframe JPEG at `sec` (0 VideoCapture opens when cached)."""
    if cached_jpegs:
        _, jpg_bytes = min(cached_jpegs, key=lambda item: abs(item[0] - sec))
        out_jpg.parent.mkdir(parents=True, exist_ok=True)
        out_jpg.write_bytes(jpg_bytes)
        return str(out_jpg) if out_jpg.exists() else None
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return None
    fps = cap.get(cv2.CAP_PROP_FPS) or 24.0
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    f_idx = max(0, min(max(0, total - 1), int(round(sec * fps))))
    cap.set(cv2.CAP_PROP_POS_FRAMES, f_idx)
    ret, frame = cap.read()
    cap.release()
    if not ret or frame is None:
        return None
    h, w = frame.shape[:2]
    if w > 540:
        nh = max(1, int(round(540 * h / max(1, w))))
        frame = cv2.resize(frame, (540, nh), interpolation=cv2.INTER_AREA)
    out_jpg.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out_jpg), frame, [int(cv2.IMWRITE_JPEG_QUALITY), 86])
    return str(out_jpg) if out_jpg.exists() else None


def _carve_phone_native_atoms(
    aid: str,
    vp: Path,
    dur: float,
    vis: Dict[str, Any],
    aud: Dict[str, Any],
    words: List[Dict[str, Any]],
    grids_dir: Path,
    keyframes_dir: Path,
    cached_jpegs: Optional[List[Tuple[float, bytes]]] = None,
) -> Tuple[List[Dict[str, Any]], str]:
    """
    Carve a single raw video clip into phone-native sub-atoms AFTER Whisper completes so
    speech timestamps attach strictly to the overlapping sub-atom (never poisoning silent
    trail walks or unspoken face reactions inside talking clips).
    """
    if cached_jpegs is None:
        cached_jpegs = vis.get("cachedJpegs")
    qzones = sorted(vis.get("quarantinedZones") or [], key=lambda z: z["startSec"])
    quarantined_dur = sum(max(0.0, float(q.get("endSec") or 0.0) - float(q.get("startSec") or 0.0)) for q in qzones)
    quarantined_ratio = quarantined_dur / max(0.5, dur)
    series = vis.get("series") or {}
    sdt = float(series.get("sampleDt") or 0.1)
    dx_s: List[float] = series.get("dx") or []
    dy_s: List[float] = series.get("dy") or []
    mag_s: List[float] = series.get("mag") or []
    top_mag_s: List[float] = series.get("topMag") or []
    bot_mag_s: List[float] = series.get("botMag") or []
    delta_s: List[float] = series.get("delta") or []
    fg_s: List[float] = series.get("fgRatio") or []
    faces_s: List[Optional[Dict[str, float]]] = series.get("faces") or []
    clip_jerks = [abs(mag_s[k] - mag_s[k - 1]) for k in range(1, len(mag_s))] or [0.0]
    clip_p90_jerk = float(np.percentile(clip_jerks, 90))

    def window_stats(w0: float, w1: float) -> Dict[str, Any]:
        i0 = max(0, min(len(mag_s), int(w0 / max(0.01, sdt))))
        i1 = max(i0 + 1, min(len(mag_s), int(math.ceil(w1 / max(0.01, sdt)))))
        if not mag_s or i0 >= len(mag_s):
            return {
                "mag": 0.3,
                "topMag": 0.1,
                "botMag": 0.3,
                "dx": 0.0,
                "dy": 0.0,
                "delta": 0.02,
                "fgRatio": 1.0,
                "p90Jerk": 0.5,
                "faceRatio": 0.0,
                "faceBox": None,
                "peakSec": round((w0 + w1) * 0.5, 2),
            }
        sl_mag = mag_s[i0:i1]
        sl_top = top_mag_s[i0:i1] if top_mag_s else sl_mag
        sl_bot = bot_mag_s[i0:i1] if bot_mag_s else sl_mag
        sl_dx = dx_s[i0:i1]
        sl_dy = dy_s[i0:i1]
        sl_delta = delta_s[i0:i1]
        sl_fg = fg_s[i0:i1]
        sl_faces = faces_s[i0:i1]
        valid_faces = [b for b in sl_faces if b is not None]
        face_ratio = len(valid_faces) / max(1, len(sl_faces))
        med_face: Optional[Dict[str, float]] = None
        if valid_faces:
            med_face = {
                "x": round(float(np.median([b["x"] for b in valid_faces])), 4),
                "y": round(float(np.median([b["y"] for b in valid_faces])), 4),
                "w": round(float(np.median([b["w"] for b in valid_faces])), 4),
                "h": round(float(np.median([b["h"] for b in valid_faces])), 4),
            }
        jerks = [abs(sl_mag[k] - sl_mag[k - 1]) for k in range(1, len(sl_mag))] or [0.0]
        local_peak = int(np.argmax(sl_delta)) if sl_delta else 0
        peak_sec = round(max(w0, min(w1, (i0 + local_peak) * sdt)), 2)
        return {
            "mag": float(np.median(sl_mag)),
            "topMag": float(np.median(sl_top)) if sl_top else 0.0,
            "botMag": float(np.median(sl_bot)) if sl_bot else 0.0,
            "dx": float(np.median(sl_dx)),
            "dy": float(np.median(sl_dy)),
            "delta": float(np.median(sl_delta)),
            "fgRatio": float(np.median(sl_fg)),
            "p90Jerk": float(np.percentile(jerks, 90)),
            "faceRatio": face_ratio,
            "faceBox": med_face,
            "peakSec": peak_sec,
        }

    # 1. Subtract quarantined zones
    spans: List[Tuple[float, float]] = [(0.0, dur)]
    for q in qzones:
        nxt: List[Tuple[float, float]] = []
        for s0, s1 in spans:
            if q["endSec"] <= s0 or q["startSec"] >= s1:
                nxt.append((s0, s1))
            else:
                if q["startSec"] - s0 >= 0.75:
                    nxt.append((s0, q["startSec"]))
                if s1 - q["endSec"] >= 0.75:
                    nxt.append((q["endSec"], s1))
        spans = nxt
    if not spans:
        spans = [(0.0, max(0.8, dur))]

    # Trim slight opening/closing button-press fumble on >3.0s clips if jerky
    if dur > 3.0 and spans:
        s0, s1 = spans[0]
        if s0 == 0.0 and s1 - s0 > 1.8 and mag_s and mag_s[0] > 2.2:
            spans[0] = (0.25, s1)
        e0, e1 = spans[-1]
        if abs(e1 - dur) < 0.05 and e1 - e0 > 1.8 and mag_s and mag_s[-1] > 2.2:
            spans[-1] = (e0, round(max(e0 + 0.8, e1 - 0.25), 2))

    # 2. Build contiguous speech blocks from Whisper words (gaps >= 1.1s split blocks; ignore 1-2 word stray noise)
    speech_blocks: List[Tuple[float, float]] = []
    if words:
        cur_words = [words[0]]
        b_start = max(0.0, float(words[0].get("start") or 0.0) - 0.12)
        b_end = min(dur, float(words[0].get("end") or 0.0) + 0.18)
        for w in words[1:]:
            ws = float(w.get("start") or 0.0)
            we = float(w.get("end") or ws)
            if ws - b_end >= 2.6:
                if len(cur_words) >= 3:
                    speech_blocks.append((round(b_start, 2), round(b_end, 2)))
                cur_words = [w]
                b_start = max(0.0, ws - 0.12)
                b_end = min(dur, we + 0.18)
            else:
                cur_words.append(w)
                b_end = max(b_end, min(dur, we + 0.18))
        if len(cur_words) >= 3:
            speech_blocks.append((round(b_start, 2), round(b_end, 2)))

    # 3. Split non-quarantined spans at speech boundaries so silent sections stay separate!
    typed_spans: List[Tuple[float, float, bool]] = []  # (start, end, is_speech)
    for s0, s1 in spans:
        if not speech_blocks:
            typed_spans.append((s0, s1, False))
            continue
        cur = s0
        for bs, be in speech_blocks:
            if be <= cur or bs >= s1:
                continue
            if bs - cur >= 0.75:
                typed_spans.append((round(cur, 2), round(bs, 2), False))
            sp_in = max(cur, bs)
            sp_out = min(s1, be)
            if sp_out - sp_in >= 0.5:
                typed_spans.append((round(sp_in, 2), round(sp_out, 2), True))
            cur = max(cur, sp_out)
        if s1 - cur >= 0.75:
            typed_spans.append((round(cur, 2), round(s1, 2), False))

    if not typed_spans:
        typed_spans = [(spans[0][0], spans[0][1], bool(speech_blocks))]

    primary_grid = generate_contact_grid(
        vp, grids_dir / f"{aid}_s01.jpg", spans[0][0], spans[-1][1], cached_jpegs=cached_jpegs
    )
    clean_shots: List[Dict[str, Any]] = []
    edge_center_ratio = float(vis.get("edgeCenterRatio") or 0.0)

    hist_s: List[np.ndarray] = series.get("hist") or []

    def _local_regime(idx: int) -> str:
        lo = max(0, idx - 4)
        hi = min(len(mag_s), idx + 5)
        if hi <= lo:
            return "locked"
        mm = float(np.median(mag_s[lo:hi]))
        mx = float(np.median(dx_s[lo:hi]))
        my = float(np.median(dy_s[lo:hi]))
        if mm < 0.48:
            return "locked"
        if mx > 1.15:
            return "pan_r"
        if mx < -1.15:
            return "pan_l"
        if my < -1.15:
            return "tilt"
        if mm >= 0.85:
            return "walk"
        return "locked"

    def _segment_by_change(t0: float, t1: float) -> List[Tuple[float, float]]:
        """
        Split a non-speech span ONLY on real motion-regime, face-presence, or HSV visual changes.
        For continuous unchanging spans (e.g., 90s static tripod or steady trail walk), return at
        most 2-3 clean representative windows instead of cloning duplicate slices.
        """
        span_len = t1 - t0
        if span_len <= 9.0 or not mag_s:
            return [(t0, t1)]
        i0 = max(0, min(len(mag_s) - 1, int(t0 / max(0.01, sdt))))
        i1 = max(i0 + 1, min(len(mag_s), int(math.ceil(t1 / max(0.01, sdt)))))

        raw_segs: List[Tuple[float, float]] = []
        seg_start = i0
        anchor_hist = hist_s[i0] if i0 < len(hist_s) else None
        anchor_reg = _local_regime(i0)
        anchor_face = faces_s[i0] is not None if i0 < len(faces_s) else False
        min_seg_samples = max(6, int(round(2.8 / max(0.02, sdt))))

        for idx in range(i0 + min_seg_samples, i1):
            if idx - seg_start < min_seg_samples:
                continue
            cur_reg = _local_regime(idx)
            cur_face = faces_s[idx] is not None if idx < len(faces_s) else False
            hist_drop = False
            if anchor_hist is not None and idx < len(hist_s):
                sim = float(np.dot(anchor_hist, hist_s[idx]))
                hist_drop = sim < 0.68
            if cur_reg != anchor_reg or cur_face != anchor_face or hist_drop:
                s_start_t = round(max(t0, seg_start * sdt), 2)
                s_end_t = round(min(t1, idx * sdt), 2)
                if s_end_t - s_start_t >= 1.0:
                    raw_segs.append((s_start_t, s_end_t))
                seg_start = idx
                anchor_hist = hist_s[idx] if idx < len(hist_s) else None
                anchor_reg = cur_reg
                anchor_face = cur_face

        tail_start_t = round(max(t0, seg_start * sdt), 2)
        if t1 - tail_start_t >= 1.0 or not raw_segs:
            raw_segs.append((tail_start_t, round(t1, 2)))

        # Collapse visually unchanging long segments to <=2-3 representative windows
        out_wins: List[Tuple[float, float]] = []
        for a, b in raw_segs:
            seg_dur = b - a
            if seg_dur <= 12.0:
                out_wins.append((a, b))
            elif seg_dur <= 30.0:
                out_wins.append((a, round(a + 4.5, 2)))
                mid = a + seg_dur * 0.52
                out_wins.append((round(mid, 2), round(min(b, mid + 4.5), 2)))
            else:
                out_wins.append((round(a + 0.5, 2), round(a + 5.0, 2)))
                mid = a + seg_dur * 0.45
                out_wins.append((round(mid, 2), round(min(b, mid + 4.5), 2)))
                late = b - 5.0
                if late > mid + 6.0:
                    out_wins.append((round(late, 2), round(b - 0.3, 2)))
        return out_wins[:4]

    for t0, t1, is_speech_span in typed_spans:
        span_len = t1 - t0
        if is_speech_span or span_len <= 9.0:
            sub_windows = [(t0, t1)]
        else:
            sub_windows = _segment_by_change(t0, t1)

        for w0, w1 in sub_windows:
            if w1 - w0 < 0.5:
                continue
            atom_words = [
                w for w in words
                if float(w.get("end") or 0.0) > w0 + 0.08 and float(w.get("start") or 0.0) < w1 - 0.08
            ]
            st = window_stats(w0, w1)
            w_mag = st["mag"]
            w_dx = st["dx"]
            w_dy = st["dy"]
            w_delta = st["delta"]
            w_fg = st["fgRatio"]
            w_jerk = st["p90Jerk"]
            face_box = st["faceBox"]
            has_face = st["faceRatio"] >= 0.30 and face_box is not None
            has_speech_face = (st["faceRatio"] >= 0.20 and face_box is not None) or (
                vis.get("faceDetector") != "apple_vision" and float(vis.get("skinRatio") or 0.0) > 0.085
            )
            default_audio_cls = (
                "wind_contaminated"
                if aud["audioClass"] == "wind_contaminated"
                else ("clean_speech" if len(atom_words) >= 3 else "clean_field_audio")
            )

            pan_dir = "none"
            is_walk = False
            if len(atom_words) >= 3 and has_speech_face:
                atom_role = "selfie_speech_bite"
                has_talking = True
                motion_cls = "forward_walk" if w_mag >= 0.85 else "static_subject"
                pan_dir = "forward" if w_mag >= 0.85 else "none"
                is_walk = w_mag >= 0.85
                audio_cls = "wind_contaminated" if aud["audioClass"] == "wind_contaminated" else "clean_speech"
                conf_flag = "CONFIRMED_TALKING_CLIP"
                max_hold = round(min(6.0, w1 - w0), 2)
                sc = infer_shot_scale(face_box, w_mag, max(w_fg, 2.7), is_walk=False, edge_center_ratio=edge_center_ratio)
            elif has_face and len(atom_words) == 0 and (w1 - w0) >= 0.72:
                atom_role = "silent_human_reaction"
                has_talking = False
                motion_cls = "locked_living_texture" if w_mag < 0.55 else "static_subject"
                pan_dir = "none"
                audio_cls = default_audio_cls
                conf_flag = "CONFIRMED_SILENT_HUMAN"
                max_hold = round(min(2.2, w1 - w0), 2)
                sc = infer_shot_scale(face_box, w_mag, max(w_fg, 2.7), is_walk=False, edge_center_ratio=edge_center_ratio)
            elif w_mag < 0.48 and w_fg > 2.6 and w_delta > 0.012:
                atom_role = "walk_through_static"
                has_talking = False
                motion_cls = "walk_through_static"
                pan_dir = "none"
                is_walk = True
                audio_cls = default_audio_cls
                conf_flag = "CONFIRMED_SCENIC_BROLL"
                max_hold = 3.5
                sc = "wide_scale"
            elif w_mag < 0.48:
                atom_role = "locked_living"
                has_talking = False
                motion_cls = "locked_living_texture"
                pan_dir = "none"
                audio_cls = default_audio_cls
                conf_flag = "CONFIRMED_SCENIC_BROLL"
                max_hold = 3.0
                sc = infer_shot_scale(face_box, w_mag, w_fg, is_walk=False, edge_center_ratio=edge_center_ratio)
            elif abs(w_dx) > 1.15:
                if (w1 - w0) > 1.6:
                    w0 = round(w0 + 0.30, 2)
                    w1 = round(w1 - 0.30, 2)
                atom_role = "mid_pan_glide"
                has_talking = False
                motion_cls = "pan_right" if w_dx > 0 else "pan_left"
                pan_dir = "right" if w_dx > 0 else "left"
                audio_cls = default_audio_cls
                conf_flag = "CONFIRMED_SCENIC_BROLL"
                max_hold = 1.6 if w_jerk < 5.0 else 0.7
                sc = infer_shot_scale(face_box, w_mag, w_fg, is_walk=False, edge_center_ratio=edge_center_ratio)
            elif w_dy < -1.15:
                atom_role = "mid_pan_glide"
                has_talking = False
                motion_cls = "tilt_up_reveal"
                pan_dir = "up"
                audio_cls = default_audio_cls
                conf_flag = "CONFIRMED_SCENIC_BROLL"
                max_hold = 1.8
                sc = infer_shot_scale(face_box, w_mag, w_fg, is_walk=False, edge_center_ratio=edge_center_ratio)
            elif w_mag >= 0.85:
                atom_role = "forward_walk_glide"
                has_talking = False
                motion_cls = "forward_walk"
                pan_dir = "forward"
                is_walk = True
                audio_cls = default_audio_cls
                conf_flag = "CONFIRMED_SCENIC_BROLL"
                max_hold = 2.2 if w_jerk < 5.5 else 0.8
                sc = infer_shot_scale(face_box, w_mag, w_fg, is_walk=True, edge_center_ratio=edge_center_ratio)
            else:
                atom_role = "locked_living"
                has_talking = False
                motion_cls = "static_subject"
                pan_dir = "none"
                audio_cls = default_audio_cls
                conf_flag = "CONFIRMED_SCENIC_BROLL"
                max_hold = 2.5
                sc = infer_shot_scale(face_box, w_mag, w_fg, is_walk=False, edge_center_ratio=edge_center_ratio)

            if w_jerk >= 7.0:
                max_hold = min(max_hold, 0.65)

            m_series = vis.get("metricSeries") or []
            if m_series:
                win_ms = [m for ts, m in m_series if (w0 - 0.35) <= ts <= (w1 + 0.35)]
                if not win_ms:
                    mid_t = 0.5 * (w0 + w1)
                    nearest = min(m_series, key=lambda pair: abs(pair[0] - mid_t))
                    win_ms = [nearest[1]]
                w_luma = float(np.median([m.get("meanLuma", 120.0) for m in win_ms]))
                w_contrast = float(np.median([m.get("contrast", 40.0) for m in win_ms]))
                w_sat = float(np.median([m.get("meanSat", 50.0) for m in win_ms]))
                w_tb_diff = float(np.median([m.get("topBotLumaDiff", 30.0) for m in win_ms]))
                w_ulines = int(round(float(np.median([m.get("upperStructLines", 0) for m in win_ms]))))
                w_top_lap = float(np.median([m.get("topLapVar", 500.0) for m in win_ms]))
                w_bot_lap = float(np.median([m.get("botLapVar", 500.0) for m in win_ms]))
                w_cscore = round(float(np.median([m.get("cinematicScore", 50.0) for m in win_ms])), 1)
                w_skin = float(np.median([m.get("skinRatio", 0.0) for m in win_ms]))
                w_occ = max(float(m.get("cornerOcclusion", 0.0)) for m in win_ms)
                w_fx = round(float(np.median([m.get("focalX", 0.5) for m in win_ms])), 3)
                w_fy = round(float(np.median([m.get("focalY", 0.45) for m in win_ms])), 3)
                w_tb_list = [m.get("topThirdBrightness", "medium") for m in win_ms]
                w_top_bright = max(set(w_tb_list), key=w_tb_list.count)
                if quarantined_ratio >= 0.35 and w_mag >= 0.85:
                    eff_mag = max(w_mag, float(vis.get("medMag") or 0.0))
                    eff_top = float(vis.get("medTopMag") or st["topMag"])
                    eff_bot = float(vis.get("medBotMag") or st["botMag"])
                    eff_jerk = max(w_jerk, clip_p90_jerk)
                else:
                    eff_mag, eff_top, eff_bot, eff_jerk = w_mag, st["topMag"], st["botMag"], w_jerk
            else:
                w_luma = float(vis.get("meanLuma") or 120.0)
                w_contrast = float(vis.get("contrast") or 40.0)
                w_sat = float(vis.get("meanSat") or 50.0)
                w_tb_diff = float(vis.get("topBotLumaDiff") or 30.0)
                w_ulines = int(vis.get("upperStructLines") or 0)
                w_top_lap = float(vis.get("topLapVar") or 500.0)
                w_bot_lap = float(vis.get("botLapVar") or 500.0)
                w_cscore = float(vis["cinematicScore"])
                w_skin = float(vis.get("skinRatio") or 0.0)
                w_occ = 0.0
                w_fx, w_fy = vis["focalX"], vis["focalY"]
                w_top_bright = vis["topThirdBrightness"]
                eff_mag = max(w_mag, float(vis.get("medMag") or 0.0)) if quarantined_ratio >= 0.35 else w_mag
                eff_top = float(vis.get("medTopMag") or st["topMag"]) if quarantined_ratio >= 0.35 else st["topMag"]
                eff_bot = float(vis.get("medBotMag") or st["botMag"]) if quarantined_ratio >= 0.35 else st["botMag"]
                eff_jerk = max(w_jerk, clip_p90_jerk if quarantined_ratio >= 0.35 else 0.0)

            v_tier, junk_reason, shot_cscore = classify_ground_or_junk_shot(
                has_face=bool(has_face or has_talking),
                mean_luma=w_luma,
                contrast=w_contrast,
                mean_sat=w_sat,
                top_bot_luma_diff=w_tb_diff,
                upper_struct_lines=w_ulines,
                top_lap_var=w_top_lap,
                bot_lap_var=w_bot_lap,
                med_mag=eff_mag,
                med_top_mag=eff_top,
                med_bot_mag=eff_bot,
                p90_jerk=eff_jerk,
                quarantined_ratio=quarantined_ratio,
                base_score=w_cscore,
                skin_ratio=w_skin,
                corner_occlusion=w_occ,
            )

            peak_sec = round(min(w1, max(w0, st["peakSec"])), 2)
            fx = round(min(0.85, max(0.15, face_box["x"] + face_box["w"] * 0.5)), 3) if face_box else w_fx
            fy = round(min(0.80, max(0.18, face_box["y"] + face_box["h"] * 0.45)), 3) if face_box else w_fy

            shot_obj: Dict[str, Any] = {
                "selectId": f"{aid}_s00",
                "assetId": aid,
                "mediaType": "video_clip",
                "cleanInSec": round(w0, 2),
                "visualPeakSec": peak_sec,
                "cleanOutSec": round(w1, 2),
                "shotScale": sc,
                "motionClass": motion_cls,
                "atomRole": atom_role,
                "maxHoldSec": round(max_hold, 2),
                "panDirection": pan_dir,
                "hasTalkingFace": has_talking,
                "hasVisibleWater": False,
                "isWalkingShot": is_walk,
                "audioClass": audio_cls,
                "horizonTiltDeg": vis["horizonTiltDeg"],
                "transients": [t for t in aud["transients"] if w0 <= t["sec"] <= w1],
                "gridPath": primary_grid,
                "description": f"{aid} · {atom_role.replace('_', ' ')} ({w0:.1f}s–{w1:.1f}s)",
                "keywords": [motion_cls, atom_role, sc],
                "focalX": fx,
                "focalY": fy,
                "topThirdBrightness": w_top_bright,
                "cinematicScore": shot_cscore,
                "confidenceFlag": conf_flag,
            }
            if v_tier:
                shot_obj["visualTier"] = v_tier
            if junk_reason:
                shot_obj["junkReason"] = junk_reason
            if face_box:
                shot_obj["faceBox"] = face_box
            clean_shots.append(shot_obj)

    # Merge adjacent duplicate micro-atoms (gap <= 0.35s, combined <= 8.0s) and cap scenic sub-atoms to <= 3
    clean_shots = merge_and_cap_clean_shots(clean_shots, max_scenic=3 if dur >= 35.0 else 2)
    for k, shot_obj in enumerate(clean_shots, 1):
        sid = f"{aid}_s{k:02d}"
        shot_obj["selectId"] = sid
        kf_path = _export_keyframe_jpg(
            vp, float(shot_obj["visualPeakSec"]), keyframes_dir / f"{sid}.jpg", cached_jpegs=cached_jpegs
        )
        if kf_path:
            shot_obj["keyframePath"] = kf_path

    speech_shots = sum(1 for s in clean_shots if s["hasTalkingFace"])
    non_speech_shots = len(clean_shots) - speech_shots
    if speech_shots > 0 and non_speech_shots > 0:
        clip_conf = "MIXED_SPEECH_AND_BROLL"
    elif speech_shots > 0:
        clip_conf = "CONFIRMED_TALKING_CLIP"
    elif any(s.get("atomRole") == "silent_human_reaction" for s in clean_shots):
        clip_conf = "CONFIRMED_SILENT_HUMAN"
    else:
        clip_conf = "CONFIRMED_SCENIC_BROLL"
    return clean_shots, clip_conf


def generate_contact_grid(
    video_path: Path,
    out_jpg: Path,
    in_sec: float,
    out_sec: float,
    cached_jpegs: Optional[List[Tuple[float, bytes]]] = None,
) -> Optional[str]:
    """Generate 1280x1280 4x4 JPEG grid of clean sub-shot with t=MM:SS.ms burned on each tile."""
    span = max(0.4, out_sec - in_sec)
    tile_w, tile_h = 320, 320
    canvas = Image.new("RGB", (1280, 1280), (13, 14, 17))
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.load_default()
    cap: Optional[cv2.VideoCapture] = None
    fps = 24.0
    if not cached_jpegs:
        cap = cv2.VideoCapture(str(video_path))
        if not cap.isOpened():
            return None
        fps = cap.get(cv2.CAP_PROP_FPS) or 24.0
    thumb_cache: Dict[int, Image.Image] = {}
    for idx in range(16):
        t = in_sec + (span * idx / 15.0)
        if cached_jpegs:
            best_i = min(range(len(cached_jpegs)), key=lambda j: abs(cached_jpegs[j][0] - t))
            im = thumb_cache.get(best_i)
            if im is None:
                im = Image.open(io.BytesIO(cached_jpegs[best_i][1])).convert("RGB")
                im.thumbnail((tile_w, tile_h), Image.Resampling.LANCZOS)
                thumb_cache[best_i] = im
        else:
            assert cap is not None
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(round(t * fps)))
            ret, frame = cap.read()
            if not ret:
                continue
            im = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
            im.thumbnail((tile_w, tile_h), Image.Resampling.LANCZOS)
        gx, gy = (idx % 4) * tile_w + (tile_w - im.width) // 2, (idx // 4) * tile_h + (tile_h - im.height) // 2
        canvas.paste(im, (gx, gy))
        lbl = f"t={_fmt_ts(t)}"
        tx, ty = (idx % 4) * tile_w + 8, (idx // 4) * tile_h + 8
        draw.rectangle([tx - 3, ty - 2, tx + len(lbl) * 7 + 4, ty + 14], fill=(0, 0, 0))
        draw.text((tx, ty), lbl, fill=(255, 165, 38), font=font)
    if cap is not None:
        cap.release()
    out_jpg.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_jpg, quality=84)
    return str(out_jpg)


def _heuristic_yaps(
    aid: str,
    words: List[Dict[str, Any]],
    audio_class: str,
    qzones: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Deterministic standalone-short candidate from whisper words (Stage-B refines hook/core point)."""
    if len(words) < 12:
        return []
    false_end = max((q["endSec"] for q in qzones if q.get("reason") == "false_start"), default=0.0)
    usable = [w for w in words if float(w.get("start") or 0) >= false_end]
    if len(usable) < 12:
        return []
    in_sec = max(0.0, float(usable[0].get("start") or 0) - 0.15)
    out_sec = float(usable[-1].get("end") or 0) + 0.2
    if out_sec - in_sec < 8.0:
        return []
    trims: List[List[float]] = []
    for a, b in zip(usable, usable[1:]):
        gap_s = float(a.get("end") or 0)
        gap_e = float(b.get("start") or 0)
        if gap_e - gap_s > 1.2:
            trims.append([round(gap_s + 0.25, 2), round(gap_e - 0.2, 2)])
    hook = " ".join(str(w.get("word") or "").strip() for w in usable[:12]).strip()
    return [{
        "yapId": f"{aid}_yap_01",
        "assetId": aid,
        "inSec": round(in_sec, 2),
        "outSec": round(out_sec, 2),
        "hookLine": hook,
        "corePoint": "",
        "internalTrimRangesSec": trims,
        "windContaminated": audio_class == "wind_contaminated",
    }]


def scan_still_photo(photo_path: Path, grids_dir: Path) -> Tuple[str, Dict[str, Any]]:
    """Index a Canon/iPhone still photo as a first-class asset + cleanShot."""
    aid = photo_path.stem
    im0 = Image.open(photo_path)
    im = ImageOps.exif_transpose(im0).convert("RGB")
    w, h = im.size
    bgr = cv2.cvtColor(np.asarray(im), cv2.COLOR_RGB2BGR)
    metrics = _frame_visual_metrics(bgr)

    # Generate a compact preview JPEG for Stage-B visual batch labeling
    preview_jpg = grids_dir / f"{aid}_s01.jpg"
    thumb = im.copy()
    thumb.thumbnail((720, 720), Image.Resampling.LANCZOS)
    preview_jpg.parent.mkdir(parents=True, exist_ok=True)
    thumb.save(preview_jpg, quality=84)

    orientation = "landscape_still" if w > h * 1.1 else ("portrait_still" if h > w * 1.1 else "square_still")
    is_canon = aid.upper().startswith(("H39A", "DSC", "_MG_", "IMG_")) and w >= 2000
    conf_flag = "AMBIGUOUS_SELFIE_CHECK" if metrics["skinRatio"] > 0.14 else "CONFIRMED_STILL_PHOTO"
    shot = {
        "selectId": f"{aid}_s01",
        "assetId": aid,
        "mediaType": "still_photo",
        "cleanInSec": 0.0,
        "visualPeakSec": 1.0,
        "cleanOutSec": 4.0,
        "shotScale": "wide_scale" if orientation == "landscape_still" else "medium_subject",
        "motionClass": "still_photo",
        "atomRole": "casual_photo",
        "maxHoldSec": 2.0,
        "panDirection": "none",
        "hasTalkingFace": False,
        "hasVisibleWater": False,
        "isWalkingShot": False,
        "audioClass": "clean_field_audio",
        "horizonTiltDeg": 0.0,
        "transients": [],
        "gridPath": str(preview_jpg),
        "keyframePath": str(preview_jpg),
        "description": f"{aid} · {orientation.replace('_', ' ')} ({w}x{h})",
        "keywords": ["still_photo", orientation] + (["high_res_still"] if is_canon else []),
        "focalX": metrics["focalX"],
        "focalY": metrics["focalY"],
        "topThirdBrightness": metrics["topThirdBrightness"],
        "cinematicScore": metrics["cinematicScore"],
        "confidenceFlag": conf_flag,
    }
    return aid, {
        "assetId": aid,
        "filename": photo_path.name,
        "proxyPath": str(photo_path),
        "mediaType": "still_photo",
        "width": w,
        "height": h,
        "durationSec": 4.0,
        "quarantinedZones": [],
        "cleanShots": [shot],
        "transcriptWords": [],
        "yapCandidates": [],
        "audioPeaks": [],
        "harvestedAudioPaths": [],
        "confidenceFlag": conf_flag,
    }


def cmd_scan_day(jargs: Dict[str, Any]) -> Dict[str, Any]:
    t_start = time.monotonic()
    day_folder = Path(str(jargs["dayFolder"]))
    if not day_folder.exists():
        raise FileNotFoundError(f"Day folder not found: {day_folder}")
    skip_whisper = bool(jargs.get("skipWhisper", False))
    include_stills = bool(jargs.get("includeStills", True))
    harvest_dir = Path(str(jargs.get("harvestDir") or HARVEST_BANK_DIR))
    extra_photos_folder = Path(str(jargs["photosFolder"])) if jargs.get("photosFolder") else None

    # Locate video proxies under day_folder (never external raw drive for video scanning)
    if str(day_folder).startswith(str(RAW_VOLUME_DIR)):
        raise ValueError(f"Stage-A clip_scanner must run on local proxies, never {RAW_VOLUME_DIR}")

    cache_dir = day_folder / "cache"
    grids_dir = cache_dir / "grids"
    keyframes_dir = cache_dir / "keyframes"
    stills_cache_dir = cache_dir / "stills"
    cache_dir.mkdir(parents=True, exist_ok=True)
    grids_dir.mkdir(parents=True, exist_ok=True)
    keyframes_dir.mkdir(parents=True, exist_ok=True)

    out_json = cache_dir / "clip_index.json"
    prev_assets: Dict[str, Any] = {}
    prev_committed = False
    if out_json.exists():
        try:
            prev_doc = json.loads(out_json.read_text(encoding="utf-8"))
            prev_assets = dict(prev_doc.get("assets") or {})
            prev_committed = bool(prev_doc.get("stageBCommitted"))
        except Exception:
            prev_assets = {}

    exts = {".mp4", ".mov", ".m4v"}
    only_files = {str(f) for f in (jargs.get("onlyFiles") or [])}
    video_files = sorted(
        p for p in day_folder.iterdir()
        if p.is_file() and p.suffix.lower() in exts and not p.name.startswith(".")
        and (not only_files or p.name in only_files or p.stem in only_files)
    )

    still_files: List[Path] = []
    if include_stills:
        still_dirs = [day_folder]
        if (day_folder / "photos").is_dir():
            still_dirs.append(day_folder / "photos")
        if extra_photos_folder and extra_photos_folder.is_dir():
            still_dirs.append(extra_photos_folder)
        if stills_cache_dir.is_dir():
            still_dirs.append(stills_cache_dir)
        seen_stems: set[str] = set()
        for sd in still_dirs:
            for p in sorted(sd.iterdir()):
                if (
                    p.is_file()
                    and p.suffix.lower() in STILL_EXTS
                    and not p.name.startswith(".")
                    and (not only_files or p.name in only_files or p.stem in only_files)
                    and p.stem not in seen_stems
                ):
                    seen_stems.add(p.stem)
                    still_files.append(p)

    # Pre-compile Apple Vision face detector once on main thread before ThreadPoolExecutor
    vision_bin = _ensure_vision_face_binary()

    total = len(video_files) + len(still_files)
    emit_progress(5, f"Scanning {len(video_files)} video proxies + {len(still_files)} stills (Apple Vision + 30fps)")
    indexed_assets: Dict[str, Any] = {}
    raw_video_scans: Dict[str, Tuple[Path, float, Dict[str, Any], Dict[str, Any], Dict[str, Any]]] = {}
    whisper_candidates: List[Tuple[str, Path]] = []

    day_wav_td = tempfile.TemporaryDirectory(prefix="vs_day_wav_")
    day_wav_dir = Path(day_wav_td.name)

    def extract_one_video(vp: Path, vdir: Path) -> Tuple[str, Path, float, Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
        aid = vp.stem
        raw_vis = extract_video_motion_and_frames(vp, vdir, file_prefix=aid)
        dur = float(raw_vis.get("duration_sec") or 0.0)
        info = (
            {"width": raw_vis.get("vid_w") or 0, "height": raw_vis.get("vid_h") or 0, "fps": raw_vis.get("fps") or 30.0}
            if dur > 0
            else probe_media_summary(vp)
        )
        dur = dur or float(info.get("durationSec") or 0.0)
        shared_wav = day_wav_dir / f"{aid}.wav"
        aud = analyze_audio_forensics(vp, aid, dur, skip_whisper=True, harvest_dir=harvest_dir, keep_wav_path=shared_wav)
        return aid, vp, dur, info, aud, raw_vis

    done, face_detector_used, vision_ok_clips, vision_err_clips, first_vision_err = 0, "fallback", 0, 0, None
    vision_batches_invoked = 0
    whisper_sess = _WhisperStreamSession() if (not skip_whisper and video_files) else None
    with ThreadPoolExecutor(max_workers=4) as pool:
        s_futs = [pool.submit(scan_still_photo, sp, grids_dir) for sp in still_files]

        # Process videos in chunks of VISION_BATCH_CLIPS (16) -> 16x fewer Apple Vision Swift subprocess launches
        # while still streaming Whisper candidates after every chunk!
        for chunk_start in range(0, len(video_files), VISION_BATCH_CLIPS):
            chunk_vids = video_files[chunk_start : chunk_start + VISION_BATCH_CLIPS]
            with tempfile.TemporaryDirectory(prefix="vs_vface_batch_") as vtd:
                vdir = Path(vtd)
                v_futs = [pool.submit(extract_one_video, vp, vdir) for vp in chunk_vids]
                chunk_extracted: List[Tuple[str, Path, float, Dict[str, Any], Dict[str, Any], Dict[str, Any]]] = []
                batch_frame_paths: List[Path] = []
                for fut in as_completed(v_futs):
                    row = fut.result()
                    chunk_extracted.append(row)
                    raw_vis = row[5]
                    if raw_vis.get("opened"):
                        batch_frame_paths.extend(p for _, p in (raw_vis.get("vision_frames") or []))

                vision_map, vision_ok, vision_err = _detect_faces_apple_vision(batch_frame_paths) if batch_frame_paths else ({}, True, None)
                if batch_frame_paths:
                    vision_batches_invoked += 1

                for aid, vp, dur, info, aud, raw_vis in chunk_extracted:
                    vis = finalize_video_motion_and_faces(raw_vis, [], vision_map, vision_ok, vision_err)
                    raw_video_scans[aid] = (vp, dur, info, aud, vis)
                    if vis.get("faceDetector") == "apple_vision":
                        vision_ok_clips += 1
                    else:
                        vision_err_clips += 1
                        if not first_vision_err and vis.get("faceDetectorError"):
                            first_vision_err = str(vis["faceDetectorError"])
                    needs_w = (not skip_whisper) and (not aud.get("isDeadSilent")) and (
                        aud.get("hasSpeechEnergy")
                        or vis.get("visionHasFace")
                        or (vis.get("faceDetector") != "apple_vision" and vis["skinRatio"] > 0.085)
                    )
                    shared_wav = day_wav_dir / f"{aid}.wav"
                    if needs_w:
                        cand_p = shared_wav if shared_wav.exists() else vp
                        whisper_candidates.append((aid, cand_p))
                        if whisper_sess is not None:
                            whisper_sess.submit(aid, cand_p)
                    else:
                        shared_wav.unlink(missing_ok=True)
                    done += 1
                    emit_progress(5 + int(50 * done / max(1, total)), f"Scanned [{done}/{total}] {aid}")

        for fut in as_completed(s_futs):
            aid, entry = fut.result()
            indexed_assets[aid] = entry
            done += 1
            emit_progress(5 + int(50 * done / max(1, total)), f"Scanned [{done}/{total}] {aid}")

    face_detector_used = "apple_vision" if vision_ok_clips > 0 else ("error_needs_host_ane" if vision_err_clips > 0 else ("apple_vision" if vision_bin else "fallback"))
    whisper_results: Dict[str, List[Dict[str, Any]]] = {}
    transcribed_count = 0
    if whisper_sess is not None:
        if whisper_candidates:
            emit_progress(56, f"Draining pipelined Whisper ({whisper_sess.completed}/{len(whisper_candidates)} completed during scan)…")
        whisper_results = whisper_sess.finish()
        transcribed_count = sum(1 for w in whisper_results.values() if w)
    day_wav_td.cleanup()

    # Preserve existing transcripts if skip_whisper=True or batch Whisper returned 0 (e.g., no Metal in sandbox)
    preserved_existing = 0
    emit_progress(82, f"Carving phone-native sub-atoms & keyframes ({len(raw_video_scans)} videos)")

    def carve_one_clip(item: Tuple[str, Tuple[Path, float, Dict[str, Any], Dict[str, Any], Dict[str, Any]]]) -> Tuple[str, Dict[str, Any], int]:
        aid, (vp, dur, info, aud, vis) = item
        words = whisper_results.get(aid) or []
        preserved = 0
        if not words and (skip_whisper or transcribed_count == 0):
            prev_a = prev_assets.get(aid)
            if prev_a and (prev_a.get("transcriptWords") or []):
                prev_dur = float(prev_a.get("durationSec") or 0.0)
                if prev_dur <= 0.1 or abs(prev_dur - dur) < 1.5:
                    words = list(prev_a["transcriptWords"])
                    preserved = 1

        words = filter_whisper_words(words, dur)
        cached_jpegs = vis.pop("cachedJpegs", None)
        clean_shots, clip_conf = _carve_phone_native_atoms(
            aid=aid,
            vp=vp,
            dur=dur,
            vis=vis,
            aud=aud,
            words=words,
            grids_dir=grids_dir,
            keyframes_dir=keyframes_dir,
            cached_jpegs=cached_jpegs,
        )
        yaps = (
            _heuristic_yaps(
                aid,
                words,
                clean_shots[0]["audioClass"] if clean_shots else aud["audioClass"],
                vis["quarantinedZones"],
            )
            if len(words) >= 12
            else []
        )
        native_fps = _probe_raw_native_fps(day_folder, vp.stem)
        entry: Dict[str, Any] = {
            "assetId": aid,
            "filename": vp.name,
            "proxyPath": str(vp),
            "mediaType": "video_clip",
            "width": int(info.get("width") or 0),
            "height": int(info.get("height") or 0),
            "sourceFps": float(info.get("fps") or 30.0),
            "durationSec": round(dur, 2),
            "quarantinedZones": vis["quarantinedZones"],
            "cleanShots": clean_shots,
            "transcriptWords": words,
            "yapCandidates": yaps,
            "audioPeaks": aud.get("audioPeaks", []),
            "harvestedAudioPaths": aud["harvestedPaths"],
            "confidenceFlag": clip_conf,
        }
        if native_fps is not None:
            entry["nativeFps"] = native_fps
        return aid, entry, preserved

    sorted_items = sorted(raw_video_scans.items())
    carved_done = 0
    with ThreadPoolExecutor(max_workers=4) as carve_pool:
        c_futs = [carve_pool.submit(carve_one_clip, it) for it in sorted_items]
        for fut in as_completed(c_futs):
            aid, entry, pres = fut.result()
            indexed_assets[aid] = entry
            preserved_existing += pres
            carved_done += 1
            if carved_done % 10 == 0 or carved_done == len(sorted_items):
                emit_progress(
                    82 + int(15 * carved_done / max(1, len(sorted_items))),
                    f"Carved atoms [{carved_done}/{len(sorted_items)}] {aid}",
                )

    # Layer-1 sanity gates + Deterministic Handoff Report
    merged_assets: Dict[str, Any] = {}
    if only_files and prev_assets:
        merged_assets = dict(prev_assets)
    merged_assets.update(indexed_assets)

    all_shots = [sh for a in merged_assets.values() for sh in (a.get("cleanShots") or [])]
    locked_cnt = sum(1 for s in all_shots if s.get("atomRole") == "locked_living")
    walk_thru_cnt = sum(1 for s in all_shots if s.get("atomRole") == "walk_through_static")
    fwd_walk_cnt = sum(1 for s in all_shots if s.get("atomRole") == "forward_walk_glide")
    mid_pan_cnt = sum(1 for s in all_shots if s.get("atomRole") == "mid_pan_glide")
    silent_human_cnt = sum(1 for s in all_shots if s.get("atomRole") == "silent_human_reaction")
    talking_bites_cnt = sum(1 for s in all_shots if s.get("atomRole") == "selfie_speech_bite")
    total_yaps = sum(len(a.get("yapCandidates") or []) for a in merged_assets.values())
    total_with_words = sum(1 for a in merged_assets.values() if len(a.get("transcriptWords") or []) > 0)
    broken_proxies = sum(1 for a in merged_assets.values() if not Path(str(a.get("proxyPath") or "")).exists())
    locked_pan_leaks = sum(
        1 for s in all_shots
        if s.get("atomRole") in ("locked_living", "walk_through_static")
        and s.get("motionClass") in ("pan_left", "pan_right", "tilt_up_reveal")
    )

    ambiguous_selfies = [
        aid for aid, a in merged_assets.items()
        if a.get("confidenceFlag") == "AMBIGUOUS_SELFIE_CHECK"
    ]
    health_warnings: List[str] = []
    whisper_ok = True
    if not skip_whisper and len(whisper_candidates) >= 3 and transcribed_count == 0 and preserved_existing == 0:
        whisper_ok = False
        health_warnings.append("WHISPER_SILENT_FAILURE: 0 clips transcribed despite speech-energy candidates")
    if broken_proxies > 0:
        health_warnings.append(f"BROKEN_PROXIES: {broken_proxies} assets reference missing local files")
    if locked_pan_leaks > 0:
        health_warnings.append(f"LOCKED_PAN_LEAK: {locked_pan_leaks} pan atoms leaked into locked_living")

    face_detector_ok = face_detector_used == "apple_vision"
    if not face_detector_ok and len(video_files) > 0:
        err_note = (first_vision_err or "Vision unavailable")[:140]
        health_warnings.append(
            f"APPLE_VISION_UNAVAILABLE: {err_note} (run Re-Scan Local M1 via ./run.sh on host macOS for ANE face detection)"
        )

    scan_sec = round(time.monotonic() - t_start, 1)
    handoff_status = "FAIL" if (not whisper_ok or broken_proxies > 0 or locked_pan_leaks > 0) else ("WARN" if health_warnings else "PASS")
    handoff_report = {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "dayFolder": str(day_folder),
        "status": handoff_status,
        "llmTokensUsed": 0,
        "scanDurationSec": scan_sec,
        "faceDetector": face_detector_used,
        "whisper": {
            "candidates": len(whisper_candidates),
            "transcribed": transcribed_count,
            "preservedExisting": preserved_existing,
            "totalWithTranscripts": total_with_words,
            "ok": whisper_ok,
        },
        "counts": {
            "videos": len(video_files),
            "stills": len(still_files),
            "totalAtoms": len(all_shots),
            "lockedLiving": locked_cnt,
            "walkThroughStatic": walk_thru_cnt,
            "forwardWalk": fwd_walk_cnt,
            "midPan": mid_pan_cnt,
            "silentHuman": silent_human_cnt,
            "talkingBites": talking_bites_cnt,
            "yaps": total_yaps,
        },
        "checks": {
            "whisperOk": whisper_ok,
            "faceDetectorOk": face_detector_ok,
            "zeroPanLeakInLocked": locked_pan_leaks == 0,
            "zeroBrokenProxies": broken_proxies == 0,
            "stillsOfflineReady": len(still_files) > 0,
        },
        "warnings": health_warnings,
    }

    layer1_health = {
        "videoCount": len(video_files),
        "stillCount": len(still_files),
        "whisperCandidates": len(whisper_candidates),
        "transcribedClips": transcribed_count,
        "preservedExistingTranscripts": preserved_existing,
        "faceDetector": face_detector_used,
        "ambiguousSelfieChecks": ambiguous_selfies,
        "warnings": health_warnings,
    }

    handoff_path = cache_dir / "handoff_report.json"
    handoff_path.write_text(json.dumps(handoff_report, indent=2), encoding="utf-8")

    doc = {
        "schemaVersion": 1,
        "dayFolder": str(day_folder),
        "scannedAt": datetime.now(timezone.utc).isoformat(),
        "stageBCommitted": prev_committed and not indexed_assets,
        "assets": merged_assets,
        "layer1Health": layer1_health,
        "handoffReport": handoff_report,
    }
    pending = out_json.with_suffix(".json.tmp")
    pending.write_text(json.dumps(doc, indent=2), encoding="utf-8")
    pending.replace(out_json)
    try:
        sync_day_index_to_brain(day_folder, doc, index_mtime=out_json.stat().st_mtime)
    except Exception:
        pass
    emit_progress(100, f"Local M1 scan complete in {scan_sec}s ({len(video_files)} videos, {len(still_files)} stills, {vision_batches_invoked} Vision batch(es), 0 AI tokens)")

    return {
        "clipIndexPath": str(out_json),
        "handoffReportPath": str(handoff_path),
        "gridsDir": str(grids_dir),
        "keyframesDir": str(keyframes_dir),
        "assetCount": len(indexed_assets),
        "videoCount": len(video_files),
        "stillCount": len(still_files),
        "quarantinedCount": sum(len(a["quarantinedZones"]) for a in indexed_assets.values()),
        "harvestedAudioCount": sum(len(a["harvestedAudioPaths"]) for a in indexed_assets.values()),
        "layer1Health": layer1_health,
        "handoffReport": handoff_report,
    }


def cmd_backfill_native_fps(jargs: Dict[str, Any]) -> Dict[str, Any]:
    """Probe true capture nativeFps from VIDEO_STUDIO_RAW_ROOT/<day> without re-running Stage A."""
    day_folder = Path(str(jargs.get("dayFolder") or "")).expanduser().resolve()
    idx_path = day_folder / "cache" / "clip_index.json"
    if not idx_path.is_file():
        raise FileNotFoundError(f"clip_index.json not found: {idx_path}")
    doc = json.loads(idx_path.read_text(encoding="utf-8"))
    assets = doc.get("assets") or {}
    video_items = [
        (aid, a) for aid, a in assets.items()
        if (a.get("mediaType") or "video_clip") != "still_photo"
    ]
    probed = 0
    fps60 = 0
    fps30 = 0
    missing = 0

    def probe_one(item: Tuple[str, Dict[str, Any]]) -> Tuple[str, Optional[float]]:
        aid, a = item
        stem = Path(str(a.get("filename") or aid)).stem
        return aid, _probe_raw_native_fps(day_folder, stem)

    with ThreadPoolExecutor(max_workers=8) as pool:
        for aid, nfps in pool.map(probe_one, video_items):
            if nfps is not None:
                assets[aid]["nativeFps"] = nfps
                probed += 1
                if nfps >= 48.0:
                    fps60 += 1
                else:
                    fps30 += 1
            else:
                missing += 1

    tmp = idx_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc, indent=2), encoding="utf-8")
    tmp.replace(idx_path)
    return {
        "clipIndexPath": str(idx_path),
        "rawDayFolder": str(RAW_VIDEOS_DIR / day_folder.name),
        "videoCount": len(video_items),
        "probed": probed,
        "fps60Count": fps60,
        "fps30Count": fps30,
        "missingRaw": missing,
    }


def cmd_search_library(jargs: Dict[str, Any]) -> Dict[str, Any]:
    """Cross-library search powered by SQLite + FTS5 Media Brain (`data/library.db`) across all domains."""
    roots = [Path(str(r)) for r in (jargs.get("roots") or [])] or [r for r in DEFAULT_LIBRARY_ROOTS if r.exists()]
    db_path = Path(str(jargs["dbPath"])) if jargs.get("dbPath") else None
    searched_indexes = sync_all_roots_to_brain(roots, db_path=db_path)
    return search_media_brain(jargs, db_path=db_path, searched_indexes=searched_indexes)


def main() -> None:
    parser = build_cli_parser(
        "Video Studio Stage-A 30-FPS Day Clip Scanner",
        ["scan-day", "search-library", "backfill-native-fps"],
    )
    args = parser.parse_args()
    jargs = parse_json_args(args.json_args)
    try:
        if args.subcommand == "scan-day":
            emit_result(cmd_scan_day(jargs))
        elif args.subcommand == "search-library":
            emit_result(cmd_search_library(jargs))
        elif args.subcommand == "backfill-native-fps":
            emit_result(cmd_backfill_native_fps(jargs))
    except Exception as exc:
        emit_error(str(exc), {"exception": type(exc).__name__})
        sys.exit(1)


if __name__ == "__main__":
    main()
