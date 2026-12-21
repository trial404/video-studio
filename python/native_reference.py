"""Native presentation timestamps, seam measurements and 5 ms audio grid."""
import time
import tempfile
import json
import sys
from pathlib import Path
import subprocess

import cv2
import numpy as np
from scipy.ndimage import median_filter, uniform_filter1d
from scipy.signal import correlate, find_peaks

cv2.setNumThreads(1)
FACE = (cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
        if hasattr(cv2, "CascadeClassifier") else None)


def detect_faces(gray):
    if FACE is None:
        return []
    return FACE.detectMultiScale(gray, 1.15, 5, minSize=(24, 24))


def scan(path):
    started = time.perf_counter()
    cap = cv2.VideoCapture(str(path))
    fps = cap.get(cv2.CAP_PROP_FPS)
    frames, timestamps, scores, exposure = [], [], [], []
    try:
        while True:
            ok, raw = cap.read()
            if not ok:
                break
            t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000
            timestamps.append(t if not timestamps or t > timestamps[-1] else timestamps[-1] + 1 / fps)
            small = cv2.resize(raw, (180, 320) if raw.shape[0] > raw.shape[1] else (320, 180))
            gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
            # Codec noise on repeated display frames cannot clear the noise floor.
            if frames and cv2.mean(cv2.absdiff(gray, frames[-1]))[0] < .6:
                frames.append(gray)
                scores.append(0.)
                exposure.append(cv2.mean(gray)[0])
                continue
            edges = cv2.Canny(cv2.resize(gray, (90, 160)), 55, 125)
            hsv = cv2.cvtColor(cv2.resize(small, (90, 160)), cv2.COLOR_BGR2HSV)
            if frames:
                diff = cv2.absdiff(gray, frames[-1])
                patches = cv2.resize(diff, (4,4), interpolation=cv2.INTER_AREA)
                edge = cv2.mean(cv2.absdiff(edges, prev_edges))[0]
                hue, sat, val = cv2.mean(cv2.absdiff(hsv, prev_hsv))[:3]
                coarse = cv2.resize(gray, (8, 8), interpolation=cv2.INTER_AREA)
                previous = cv2.resize(frames[-1], (8, 8), interpolation=cv2.INTER_AREA)
                structure = cv2.mean(cv2.absdiff(coarse, previous))[0]
                score = .35 * np.median(patches) + .45 * structure + .08 * edge + .12 * (hue + sat + val) / 3
            else:
                score = 0
            frames.append(gray)
            scores.append(score)
            exposure.append(cv2.mean(gray)[0])
            prev_hsv, prev_edges = hsv, edges
    finally:
        cap.release()
    if not frames:
        raise ValueError("No decodable video frames")
    scores = np.asarray(scores)
    baseline = median_filter(scores, size=7, mode="nearest")
    candidates = np.flatnonzero((scores > 2.5 * baseline) & (scores > 12))
    starts = [0]
    for i in sorted(candidates.tolist(), key=lambda i: -scores[i]):
        # Repeated display frames depress the median. Reject coherent motion
        # when the same features survive across a putative seam.
        before, after = frames[i-1], frames[i]
        pts = cv2.goodFeaturesToTrack(before, 60, .01, 7)
        if pts is not None and len(pts) >= 8:
            dest, status, error = cv2.calcOpticalFlowPyrLK(before, after, pts, None, maxLevel=2)
            good = (status.ravel() > 0) & (error.ravel() < 23)
            if good.sum() >= 6:
                _, inliers = cv2.estimateAffinePartial2D(pts[good], dest[good])
                if inliers is not None and inliers.sum() > .38 * len(pts):
                    continue
        if len(frames) - i >= 3 and all(abs(i - prev) >= 3 for prev in starts):
            starts.append(i)
    starts.sort()
    timestamps.append(timestamps[-1] + 1 / fps)
    elapsed = time.perf_counter() - started
    return frames, timestamps, starts, scores, exposure, fps, elapsed


def face_evidence(frames, starts):
    mids = [frames[(a+b)//2] for a, b in zip(starts, starts[1:]+[len(frames)])]
    if sys.platform == "darwin":
        with tempfile.TemporaryDirectory() as tmp:
            files = [str(Path(tmp)/f"{i}.jpg") for i in range(len(mids))]
            for frame, file in zip(mids, files):
                cv2.imwrite(file, frame)
            try:
                result = subprocess.run(["swift", "-module-cache-path", str(Path(tempfile.gettempdir())/"vs-swift"),
                                         str(Path(__file__).with_name("reference_faces.swift")), *files],
                                        capture_output=True, check=True, timeout=8)
                return np.array(json.loads(result.stdout))
            except (OSError, subprocess.SubprocessError, ValueError):
                pass
    return np.array([[max((float(w*h)/frame.size for _, _, w, h in detect_faces(np.rot90(frame, -k))),
                          default=0) for k in range(4)] for frame in mids])


def motion(first, last):
    pts = cv2.goodFeaturesToTrack(first, 80, .015, 6)
    if pts is None:
        return "locked_living", [0, 0, 1]
    end, status, _ = cv2.calcOpticalFlowPyrLK(first, last, pts, None, maxLevel=2)
    mask = status.ravel() == 1
    if mask.sum() < 5:
        return "handheld", [0, 0, 1]
    matrix, inliers = cv2.estimateAffinePartial2D(pts[mask], end[mask])
    if matrix is None or inliers.mean() < .4:
        return "handheld", [0, 0, 1]
    scale = np.linalg.norm(matrix[:, 0])
    center = np.array(first.shape[::-1])/2
    dx, dy = matrix @ np.r_[center, 1] - center
    if abs(scale-1) > .023:
        label = "push_in" if scale > 1 else "pull_out"
    elif max(abs(dx), abs(dy)) < 2:
        label = "locked_living"
    elif abs(dx) >= abs(dy):
        label = "pan_right" if dx < 0 else "pan_left"
    else:
        label = "tilt_up" if dy > 0 else "tilt_down"
    return label, np.round([dx, dy, scale], 4).tolist()


def audio_map(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1",
                          "-ar", "16000", "-f", "f32le", "pipe:1"], capture_output=True)
    signal = np.frombuffer(raw.stdout, np.float32)
    if not len(signal):
        if b"does not contain any stream" not in raw.stderr:
            raise ValueError("Audio decode failed: " + raw.stderr.decode(errors="replace"))
        return dict(onset=[], transientPeaksRelSec=[], beatTimesSec=[], bpm=None, drops=[], transients=[])
    chunks = np.lib.stride_tricks.sliding_window_view(np.pad(signal, 256), 512)[::80]
    spec = np.abs(np.fft.rfft(chunks * np.hanning(512), axis=1))
    flux = np.maximum(0, np.diff(np.log1p(spec), axis=0, prepend=0))
    flux[0] = 0
    strength = flux.mean(axis=1)
    strength /= max(1e-6, strength.max())
    peaks, _ = find_peaks(strength, distance=9, prominence=.07, height=median_filter(strength, 21)+.045)
    bass = spec[:, 1:6].mean(axis=1)
    level = np.sqrt((chunks**2).mean(axis=1))
    drops = []
    for band, kind in [(bass, "bass"), (level, "silence")]:
        smooth = uniform_filter1d(band, 10)
        low = smooth < max(1e-6, np.percentile(smooth, 80) * (.15 if kind == "bass" else .05))
        for i in np.flatnonzero(low[1:] & ~low[:-1])+1:
            if i+16 <= len(low) and low[i:i+16].all():
                drops.append(dict(sec=i/200, kind=kind))
    bpm, beats = None, []
    if len(peaks) >= 4 and len(strength) > 200:
        env = strength - strength.mean()
        ac = correlate(env, env, mode="full", method="fft")[len(env)-1:]
        lag = 67 + int(np.argmax(ac[67:185]))
        bpm = round(12000/lag, 2)
        phase = int(np.argmax([strength[i::lag].mean() for i in range(lag)]))
        beats = [i/200 for i in range(phase, len(env), lag)]
    return dict(onset=np.round(strength, 3).tolist(), bpm=bpm, beatTimesSec=beats,
                transientPeaksRelSec=(peaks/200).tolist(), drops=drops,
                transients=[dict(sec=i/200, kind="kick" if flux[i, 1:6].mean() > 2*strength[i]*flux.mean(axis=1).max() else "snare_or_accent") for i in peaks])


def analyze(path, rotation=None, speech=()):
    frames, ts, starts, scores, light, fps, elapsed = scan(path)
    evidence = face_evidence(frames, starts)
    if rotation is None:
        votes = np.sqrt(evidence).sum(axis=0)
        rotation = int(np.argmax(votes)) * 90
        if not votes.any() and frames[0].shape[0] > frames[0].shape[1]:
            # For letterboxed landscapes, use the brighter sky side only
            # when the top and bottom have symmetric dark borders.
            samples = np.stack(frames[::max(1, len(frames)//60)])
            borders = samples[:, [0, -1], :].mean()
            left, right = samples[:, :, :45].mean(), samples[:, :, -45:].mean()
            if borders < samples.mean() * .6 and abs(left-right) > 5:
                rotation = 270 if right > left else 90
    rotation %= 360
    audio = audio_map(path)
    cuts, phases = [], []
    for a, b in zip(starts, starts[1:]+[len(frames)]):
        t, duration = ts[a], ts[b]-ts[a]
        def rotated(i):
            return np.ascontiguousarray(np.rot90(frames[i], -rotation//90))
        mid = rotated((a+b)//2)
        movement, vector = motion(rotated(min(a+1,b-1)), rotated(b-1))
        face_ratio = np.sqrt(evidence[len(cuts), rotation//90])
        scale = "tight_detail" if face_ratio > .34 else "medium_subject" if face_ratio else "wide_scale"
        if not face_ratio:
            # Fallback estimate from the spatial concentration of detail.
            edges = cv2.Canny(mid, 55, 125)
            h, w = edges.shape
            center = edges[h//4:3*h//4, w//4:3*w//4].mean()
            if center > 1.6 * max(3, edges.mean()):
                scale = "medium_subject"
            elif edges.mean() > 35:
                scale = "tight_detail"
        transition = "hard_cut"
        if a and max(light[a:a+2]) > max(light[a-1], light[a+2])+48:
            transition = "flash_pop"
        elif a and abs(vector[2]-1) > .12:
            transition = "zoom_punch"
        elif a and np.linalg.norm(vector[:2]) > 15 and cv2.Laplacian(frames[a], cv2.CV_32F).var() < 80:
            transition = "whip_pan_blur"
        elif a and min(scores[a-1], scores[a+1]) > scores[a]*.32:
            transition = "dissolve"
        nearest = min(audio["transientPeaksRelSec"], key=lambda x: abs(t-x), default=None)
        delta = round((t-nearest)*1000, 2) if nearest is not None else None
        trigger = "off_beat"
        if delta is not None and abs(delta) <= 15:
            trigger = "on_beat"
        if audio["bpm"]:
            step = 60/audio["bpm"]
            beat = min(audio["beatTimesSec"], key=lambda x: abs(t-x))
            if abs(t-beat) > .015 and abs((t-beat) - round((t-beat)*4/step)*step/4) <= .015:
                trigger = "subdivision_burst_1_8_or_1_16"
        voice = any(w["startSec"] < ts[b] and w["endSec"] > t for w in speech)
        music = bool(audio["bpm"] and any(t <= p < ts[b] for p in audio["transientPeaksRelSec"]))
        active = any(v > .02 for v in audio["onset"][int(t*200):int(ts[b]*200)])
        cuts.append(dict(relSec=round(t, 6), shotDurSec=round(duration, 6), startFrame=a, frames=b-a,
                         transition=transition, motion=movement, vector=vector, scale=scale,
                         nearestTransientDeltaMs=delta, trigger=trigger,
                         stems=dict(voice=voice, music=music, ambience=active and not music and not voice)))
        kind = "burst" if duration < .5 else "hold"
        if not phases or phases[-1]["kind"] != kind:
            phases.append(dict(kind=kind, startSec=t, count=0))
        phases[-1].update(endSec=ts[b], count=phases[-1]["count"]+1)
    return dict(cuts=cuts, phases=phases, fps=fps, rotation=rotation, audio=audio,
                frameCount=len(frames), scanSeconds=round(elapsed, 3), durationSec=ts[-1])

