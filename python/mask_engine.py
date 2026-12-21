#!/usr/bin/env python3
"""Apple Silicon (MPS) ML Masking Engine: Depth-Anything-V2 (still & video), SAM 2 video, rembg BiRefNet."""

from __future__ import annotations

import os

# Mandatory Apple Silicon MPS fallback before importing torch
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

import math
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageOps

from common import (
    MODELS_DIR,
    build_cli_parser,
    emit_error,
    emit_progress,
    emit_result,
    ensure_cache_dir,
    ensure_models_dir,
    file_signature,
    frames_to_sec,
    parse_json_args,
    probe_media_summary,
    sha256_key,
)

# Direct HuggingFace caches into repo-local data/models/ (never inside media folders)
ensure_models_dir()
os.environ.setdefault("HF_HOME", str(MODELS_DIR / "hf"))
os.environ.setdefault("U2NET_HOME", str(MODELS_DIR / "rembg"))

DEPTH_MODELS = {
    "small": "depth-anything/Depth-Anything-V2-Small-hf",
    "base": "depth-anything/Depth-Anything-V2-Base-hf",
    "large": "depth-anything/Depth-Anything-V2-Large-hf",
}


def get_device():
    import torch  # type: ignore

    if torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def _encode_grayscale_mp4(raw_mp4: Path, out_mp4: Path) -> None:
    """Encode grayscale luma-matte H.264 MP4 (fast decode in browser + Remotion)."""
    cmd = [
        "ffmpeg", "-y", "-v", "error",
        "-i", str(raw_mp4),
        "-an",
        "-c:v", "libx264",
        "-preset", "fast",
        "-crf", "16",
        "-g", "12",
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        str(out_mp4),
    ]
    subprocess.run(cmd, check=True)


def _load_depth_model(variant: str = "small"):
    import torch  # type: ignore
    from transformers import AutoImageProcessor, AutoModelForDepthEstimation  # type: ignore

    repo_id = DEPTH_MODELS.get(variant.lower(), variant)
    device = get_device()
    processor = AutoImageProcessor.from_pretrained(repo_id, cache_dir=str(MODELS_DIR / "hf"))
    model = AutoModelForDepthEstimation.from_pretrained(repo_id, cache_dir=str(MODELS_DIR / "hf"))
    model.to(device)
    model.eval()
    return processor, model, device, repo_id


def _infer_depth_map(processor, model, device, pil_img: Image.Image) -> np.ndarray:
    """Run Depth-Anything-V2 on a single PIL RGB image and return float32 [0..1] depth map (1=near, 0=far)."""
    import torch  # type: ignore

    w, h = pil_img.size
    inputs = processor(images=pil_img, return_tensors="pt")
    inputs = {k: v.to(device) for k, v in inputs.items()}
    with torch.no_grad():
        outputs = model(**inputs)
        predicted_depth = outputs.predicted_depth

    pred = torch.nn.functional.interpolate(
        predicted_depth.unsqueeze(1),
        size=(h, w),
        mode="bicubic",
        align_corners=False,
    ).squeeze().detach().cpu().numpy().astype(np.float32)

    # Robust 1st-99th percentile normalization for clean Z-slider spread
    lo = float(np.percentile(pred, 1.0))
    hi = float(np.percentile(pred, 99.5))
    if hi - lo < 1e-6:
        return np.zeros((h, w), dtype=np.float32)
    norm = np.clip((pred - lo) / (hi - lo), 0.0, 1.0)
    return norm


def cmd_depth_still(jargs: Dict[str, Any]) -> Dict[str, Any]:
    src = jargs.get("sourcePath") or jargs.get("path")
    if not src or not Path(src).exists():
        raise FileNotFoundError(f"Image not found for depth-still: {src}")

    variant = str(jargs.get("modelVariant") or "small").lower()
    max_dim = int(jargs.get("maxDim") or 1920)
    force = bool(jargs.get("force", False))

    masks_dir = ensure_cache_dir("masks")
    ck = sha256_key("depth_still_v1", file_signature(src), variant, max_dim)
    out_png = masks_dir / f"{ck}_depth.png"

    if out_png.exists() and not force:
        emit_progress(100, "Loaded cached depth-still PNG")
        im = Image.open(out_png)
        return {
            "cacheKey": ck,
            "depthMattePath": str(out_png),
            "width": im.width,
            "height": im.height,
            "modelVariant": variant,
            "cached": True,
        }

    emit_progress(15, f"Loading Depth-Anything-V2 ({variant}) on Apple Silicon")
    processor, model, device, repo_id = _load_depth_model(variant)

    emit_progress(45, "Running depth estimation on still image")
    pil_img = ImageOps.exif_transpose(Image.open(src)).convert("RGB")
    orig_w, orig_h = pil_img.size
    if max(orig_w, orig_h) > max_dim:
        scale = max_dim / float(max(orig_w, orig_h))
        pil_img = pil_img.resize((int(round(orig_w * scale)), int(round(orig_h * scale))), Image.Resampling.LANCZOS)

    depth_norm = _infer_depth_map(processor, model, device, pil_img)

    emit_progress(85, "Saving normalized 8-bit grayscale depth PNG")
    u8 = np.clip(np.round(depth_norm * 255.0), 0, 255).astype(np.uint8)
    Image.fromarray(u8, mode="L").save(out_png)

    emit_progress(100, "Depth map ready")
    return {
        "cacheKey": ck,
        "depthMattePath": str(out_png),
        "width": pil_img.width,
        "height": pil_img.height,
        "model": repo_id,
        "device": str(device),
        "cached": False,
    }


def cmd_depth_video(jargs: Dict[str, Any]) -> Dict[str, Any]:
    src = jargs.get("sourcePath") or jargs.get("path")
    if not src or not Path(src).exists():
        raise FileNotFoundError(f"Video not found for depth-video: {src}")

    variant = str(jargs.get("modelVariant") or "small").lower()
    fps = int(jargs.get("fps") or 24)
    trim_before = int(jargs.get("trimBeforeFrames") or 0)
    duration_frames = int(jargs.get("durationInFrames") or (fps * 4))
    target_w = int(jargs.get("width") or 540)
    target_h = int(jargs.get("height") or 960)
    ema_alpha = float(jargs.get("temporalAlpha") or 0.65)
    force = bool(jargs.get("force", False))

    masks_dir = ensure_cache_dir("masks")
    ck = sha256_key("depth_vid_v1", file_signature(src), variant, fps, trim_before, duration_frames, target_w, target_h)
    out_mp4 = masks_dir / f"{ck}_depth.mp4"

    if out_mp4.exists() and not force:
        emit_progress(100, "Loaded cached depth-video MP4")
        return {
            "cacheKey": ck,
            "depthMattePath": str(out_mp4),
            "durationInFrames": duration_frames,
            "fps": fps,
            "cached": True,
        }

    import cv2  # type: ignore

    emit_progress(10, f"Loading Depth-Anything-V2 ({variant}) on Apple Silicon")
    processor, model, device, repo_id = _load_depth_model(variant)

    start_s = frames_to_sec(trim_before, fps)
    dur_s = frames_to_sec(duration_frames, fps)

    with tempfile.TemporaryDirectory() as tmp:
        # Extract trimmed clip at target resolution & exact fps
        trimmed_mp4 = Path(tmp) / "trimmed.mp4"
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error",
                "-ss", f"{start_s:.4f}",
                "-t", f"{dur_s + 0.15:.4f}",
                "-i", str(src),
                "-an",
                "-vf", f"fps={fps},scale={target_w}:{target_h}:force_original_aspect_ratio=increase,crop={target_w}:{target_h},setsar=1",
                "-frames:v", str(duration_frames),
                "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16",
                str(trimmed_mp4),
            ],
            check=True,
        )

        cap = cv2.VideoCapture(str(trimmed_mp4))
        raw_out = Path(tmp) / "depth_raw.mp4"
        writer = cv2.VideoWriter(str(raw_out), cv2.VideoWriter_fourcc(*"mp4v"), float(fps), (target_w, target_h))

        prev_depth: Optional[np.ndarray] = None
        frame_idx = 0
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            pil = Image.fromarray(rgb)
            depth = _infer_depth_map(processor, model, device, pil)

            # Temporal EMA smoothing to eliminate flicker
            if prev_depth is not None:
                depth = ema_alpha * depth + (1.0 - ema_alpha) * prev_depth
            prev_depth = depth

            # Edge-preserving bilateral filter for crisp rock ridge edges
            u8 = np.clip(np.round(depth * 255.0), 0, 255).astype(np.uint8)
            u8 = cv2.bilateralFilter(u8, d=5, sigmaColor=24, sigmaSpace=24)
            gray_bgr = cv2.cvtColor(u8, cv2.COLOR_GRAY2BGR)
            writer.write(gray_bgr)

            frame_idx += 1
            if frame_idx % max(1, duration_frames // 10) == 0:
                emit_progress(15 + int(75 * frame_idx / max(1, duration_frames)), f"Depth frame {frame_idx}/{duration_frames}")

        cap.release()
        writer.release()

        emit_progress(92, "Encoding grayscale depth H.264 MP4")
        _encode_grayscale_mp4(raw_out, out_mp4)

    emit_progress(100, "Depth video ready")
    return {
        "cacheKey": ck,
        "depthMattePath": str(out_mp4),
        "durationInFrames": frame_idx,
        "fps": fps,
        "model": repo_id,
        "device": str(device),
        "cached": False,
    }


def cmd_sam2_video(jargs: Dict[str, Any]) -> Dict[str, Any]:
    src = jargs.get("sourcePath") or jargs.get("path")
    if not src or not Path(src).exists():
        raise FileNotFoundError(f"Video not found for sam2-video: {src}")

    points = jargs.get("points") or [{"x": 0.5, "y": 0.5, "label": 1}]
    fps = int(jargs.get("fps") or 24)
    trim_before = int(jargs.get("trimBeforeFrames") or 0)
    duration_frames = int(jargs.get("durationInFrames") or (fps * 4))
    ref_frame_idx = int(jargs.get("refFrameIndex") or 0)
    target_w = int(jargs.get("width") or 540)
    target_h = int(jargs.get("height") or 960)
    model_id = str(jargs.get("model") or "facebook/sam2.1-hiera-small")
    force = bool(jargs.get("force", False))

    masks_dir = ensure_cache_dir("masks")
    ck = sha256_key("sam2_v1", file_signature(src), points, fps, trim_before, duration_frames, ref_frame_idx, target_w, target_h, model_id)
    out_mp4 = masks_dir / f"{ck}_sam2.mp4"

    if out_mp4.exists() and not force:
        emit_progress(100, "Loaded cached SAM 2 luma-matte MP4")
        return {
            "cacheKey": ck,
            "sam2MattePath": str(out_mp4),
            "durationInFrames": duration_frames,
            "fps": fps,
            "cached": True,
        }

    import cv2  # type: ignore
    import torch  # type: ignore

    start_s = frames_to_sec(trim_before, fps)
    dur_s = frames_to_sec(duration_frames, fps)
    device = get_device()

    with tempfile.TemporaryDirectory() as tmp:
        trimmed_mp4 = Path(tmp) / "trimmed.mp4"
        emit_progress(10, "Extracting trimmed clip window for SAM 2")
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error",
                "-ss", f"{start_s:.4f}",
                "-t", f"{dur_s + 0.15:.4f}",
                "-i", str(src),
                "-an",
                "-vf", f"fps={fps},scale={target_w}:{target_h}:force_original_aspect_ratio=increase,crop={target_w}:{target_h},setsar=1",
                "-frames:v", str(duration_frames),
                "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16",
                str(trimmed_mp4),
            ],
            check=True,
        )

        cap = cv2.VideoCapture(str(trimmed_mp4))
        frames_rgb: List[np.ndarray] = []
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            frames_rgb.append(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
        cap.release()

        if not frames_rgb:
            raise RuntimeError("No frames decoded for SAM 2 tracking")

        h, w = frames_rgb[0].shape[:2]
        abs_pts = [[float(p["x"]) * w, float(p["y"]) * h] for p in points]
        pt_labels = [int(p.get("label", 1)) for p in points]
        ref_idx = max(0, min(len(frames_rgb) - 1, ref_frame_idx))

        masks_u8: List[np.ndarray] = []

        emit_progress(25, f"Loading SAM 2 ({model_id}) on {device}")
        used_video_model = False
        try:
            from transformers import Sam2VideoModel, Sam2VideoProcessor  # type: ignore

            processor = Sam2VideoProcessor.from_pretrained(model_id, cache_dir=str(MODELS_DIR / "hf"))
            model = Sam2VideoModel.from_pretrained(model_id, cache_dir=str(MODELS_DIR / "hf")).to(device)
            model.eval()

            emit_progress(45, "Propagating SAM 2 masks across clip")
            session = processor.init_video_session(
                video=frames_rgb,
                inference_device=device,
                dtype=torch.float32,
            )
            processor.add_inputs_to_inference_session(
                inference_session=session,
                frame_idx=ref_idx,
                obj_ids=1,
                input_points=[[abs_pts]],
                input_labels=[[pt_labels]],
            )
            frame_masks: Dict[int, np.ndarray] = {}
            with torch.no_grad():
                for out in model.propagate_in_video_iterator(session):
                    f_i = int(out.frame_idx)
                    post = processor.post_process_masks(
                        [out.pred_masks],
                        original_sizes=[[h, w]],
                        binarize=False,
                    )[0]
                    prob = torch.sigmoid(post[0, 0]).detach().cpu().numpy()
                    frame_masks[f_i] = np.clip(np.round(prob * 255.0), 0, 255).astype(np.uint8)
            for i in range(len(frames_rgb)):
                masks_u8.append(frame_masks.get(i, np.zeros((h, w), dtype=np.uint8)))
            used_video_model = True
        except Exception:
            used_video_model = False

        if not used_video_model:
            # Clean fallback to Sam2Model per-frame segmentation with centroid propagation
            from transformers import Sam2Model, Sam2Processor  # type: ignore

            processor = Sam2Processor.from_pretrained(model_id, cache_dir=str(MODELS_DIR / "hf"))
            model = Sam2Model.from_pretrained(model_id, cache_dir=str(MODELS_DIR / "hf")).to(device)
            model.eval()

            cur_pts = list(abs_pts)
            for i, rgb in enumerate(frames_rgb):
                pil = Image.fromarray(rgb)
                inputs = processor(
                    images=pil,
                    input_points=[[cur_pts]],
                    input_labels=[[pt_labels]],
                    return_tensors="pt",
                ).to(device)
                with torch.no_grad():
                    outputs = model(**inputs)
                masks = processor.post_process_masks(
                    outputs.pred_masks.cpu(),
                    inputs["original_sizes"].cpu(),
                )[0]
                m_bin = (masks[0, 0].numpy() > 0.0).astype(np.uint8) * 255
                masks_u8.append(m_bin)
                if i % max(1, len(frames_rgb) // 8) == 0:
                    emit_progress(45 + int(40 * i / max(1, len(frames_rgb))), f"SAM 2 frame {i + 1}/{len(frames_rgb)}")

        emit_progress(88, "Applying 1.5px edge feather and encoding luma-matte MP4")
        raw_out = Path(tmp) / "sam2_raw.mp4"
        writer = cv2.VideoWriter(str(raw_out), cv2.VideoWriter_fourcc(*"mp4v"), float(fps), (w, h))
        for m in masks_u8:
            feathered = cv2.GaussianBlur(m, (5, 5), 1.5)
            writer.write(cv2.cvtColor(feathered, cv2.COLOR_GRAY2BGR))
        writer.release()

        _encode_grayscale_mp4(raw_out, out_mp4)

    emit_progress(100, "SAM 2 luma-matte ready")
    return {
        "cacheKey": ck,
        "sam2MattePath": str(out_mp4),
        "durationInFrames": len(masks_u8),
        "fps": fps,
        "model": model_id,
        "usedVideoPropagation": used_video_model,
        "cached": False,
    }


def cmd_cutout_still(jargs: Dict[str, Any]) -> Dict[str, Any]:
    src = jargs.get("sourcePath") or jargs.get("path")
    if not src or not Path(src).exists():
        raise FileNotFoundError(f"Image not found for cutout-still: {src}")

    model_name = str(jargs.get("model") or "birefnet-general")
    force = bool(jargs.get("force", False))

    masks_dir = ensure_cache_dir("masks")
    ck = sha256_key("cutout_v1", file_signature(src), model_name)
    out_rgba = masks_dir / f"{ck}_cutout.png"
    out_alpha = masks_dir / f"{ck}_alpha.png"

    if out_rgba.exists() and out_alpha.exists() and not force:
        emit_progress(100, "Loaded cached cutout-still PNG")
        return {
            "cacheKey": ck,
            "cutoutPngPath": str(out_rgba),
            "alphaMaskPath": str(out_alpha),
            "cached": True,
        }

    from rembg import new_session, remove  # type: ignore

    emit_progress(20, f"Initializing rembg ({model_name})")
    used_model = model_name
    try:
        session = new_session(model_name)
    except Exception:
        used_model = "u2net"
        session = new_session("u2net")

    emit_progress(55, "Running foreground cutout")
    pil_img = ImageOps.exif_transpose(Image.open(src)).convert("RGB")
    rgba = remove(pil_img, session=session).convert("RGBA")
    alpha = rgba.split()[-1]

    rgba.save(out_rgba)
    alpha.save(out_alpha)

    emit_progress(100, "Foreground cutout ready")
    return {
        "cacheKey": ck,
        "cutoutPngPath": str(out_rgba),
        "alphaMaskPath": str(out_alpha),
        "model": used_model,
        "width": rgba.width,
        "height": rgba.height,
        "cached": False,
    }


def main() -> int:
    parser = build_cli_parser(
        "Video Studio Apple Silicon ML Masking Engine",
        subcommands=["depth-still", "depth-video", "sam2-video", "cutout-still"],
    )
    args = parser.parse_args()
    try:
        jargs = parse_json_args(args.json_args)
        if args.subcommand == "depth-still":
            res = cmd_depth_still(jargs)
        elif args.subcommand == "depth-video":
            res = cmd_depth_video(jargs)
        elif args.subcommand == "sam2-video":
            res = cmd_sam2_video(jargs)
        elif args.subcommand == "cutout-still":
            res = cmd_cutout_still(jargs)
        else:
            raise ValueError(f"Unknown subcommand: {args.subcommand}")
        emit_result(res)
        return 0
    except Exception as exc:
        emit_error(str(exc))
        return 1


if __name__ == "__main__":
    sys.exit(main())
