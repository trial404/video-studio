# Subsystem 05 — Render, Conform & Color/Optical Finish Engine

Read this file when working on `fast_renderer.py`, `optical_film.py`, `audio_engine.py`, `conform_engine.py`, `finishService.ts`, or `otio_export.py`.

## Responsibility
Turn a finalized `ProjectDocument` (`project.json`) into either a fast `<8s` ungraded `540p` proxy preview or a native full-resolution `1080×1920` master MP4 (from `VIDEO_STUDIO_RAW_ROOT`, e.g. WDBlack 1tb) with per-clip Tab 3 color grades, global optical film finish, crisp post-glow typography, and `-14/-15 LUFS` audio.

## Primary Files
- **Master & Proxy Renderer:** `python/fast_renderer.py` (parallel FFmpeg `h264_videotoolbox`, HDR→Rec.709 Hable tonemapping, `resolve_true_master_source`, `resolve_proxy_safe_finishing`, `resolve_proxy_safe_wgpu_finishing`, `overlay_poetic_hook`, `render_static_title_png`, `build_subtitle_concat`)
- **Shared-WGSL WebGPU Metal Color & Optical Engine (Canonical Tab 3 + Master):**
  - `shaders/*.wgsl` (10 modular compute/render shaders shared 1:1 between Chrome WebGPU and headless `wgpu-py` Metal: `grade.wgsl` 240B + 10-slot 480B Target-Color Pie-Slice Remapper, `mask_blend.wgsl` 80B 4-layer GPU/AI masks, `lut3d.wgsl` tetrahedral `.cube`, `blur.wgsl`, `optical.wgsl` 112B MTF Softness / Black Pro-Mist Diffusion / 360° Physical Halation / Dual-Tone Split Ghost / Grain, `scopes.wgsl`)
  - `python/wgpu_params.py` & `python/wgpu_renderer.py` (headless Apple Silicon Metal renderer for per-clip `wgpuGrade` and global post-concat `wgpuOptical`, plus `python/test_wgpu_parity.py`)
  - `python/vision_masker.swift` (native Apple Vision ANE `auto-person` & `click-subject` video matte tracker, compiled lazily to `data/cache/vision_masker`)
  - `shared/wgpuSchema.ts` (additive Zod contracts `WgpuClipGradeSchema`, `WgpuOpticalConfigSchema` + reversible `set_clip_wgpu_grade` / `set_wgpu_optical` ops)
  - `src/workspaces/finish/` (`wgpuMath.ts`, `wgpuEngine.ts`, `FinishColorWorkspace.tsx`, `PrimaryGradePanel.tsx`, `PieSliceRemapPanel.tsx`, `MasksPanel.tsx`, `OpticalFilmPanel.tsx` — live 60fps demand-driven 0%-idle-GPU Tab 3 grading)
- **Legacy CPU/OpenCV Color Engine (Backwards-Compat Fallback):** `python/optical_film.py` (retained for existing `item.grade` / `meta.opticalFinish` projects)
- **Tab 3 Conform & Streaming Bridge:** `server/finishService.ts`, `server/routes/finishRoutes.ts` (NDJSON streaming raw-drive `1080p` filmstrip conform, on-demand per-clip HDR→Rec.709 1080p H.264 slice conform, `/api/wgpu/shaders/*`, `/api/luts`, and streaming Apple Vision ANE `finish/mask`)
- **Audio DSP & Mix:** `python/audio_engine.py` (48 kHz master audio stem isolation, speech-aware ducking, WYSIWYG `0 dB` gain parity with browser preview, EBU R128 loudness normalization)
- **NLE Export Bridge:** `python/otio_export.py` (FCPXML v1.10 `full_timeline` and `color_strip` round-trip)
- **Remotion Motion Renderer (Optional Scene Bridges):** `server/remotionRenderer.ts`, `src/remotion/EpisodeComposition.tsx` (used when timeline contains `remotion_scene` motion-graphic bridges or `depth_title` masks)

## Hard Rendering & Compositing Invariants
1. **Invariant #1 (Proxy Safety):** On `mode === "proxy"` or `"preview_slice"`, `resolve_proxy_safe_finishing()` and `resolve_proxy_safe_wgpu_finishing()` MUST return `("none", None)` / `(None, None)` and skip both legacy (`item.grade`, `opticalFinish`) and WebGPU (`item.wgpuGrade`, `wgpuOptical`) effects. Proxies stay ungraded Rec.709.
2. **Invariant #2 (True Full-Res Master):** On `mode === "master"`, `resolve_true_master_source()` MUST reject any path containing `/hrp-proxies/` and resolve the native `.MOV`/`.JPG` under `VIDEO_STUDIO_RAW_ROOT` (failing loudly unless `allowProxyFallback: true` is explicitly passed).
3. **Strictly One-Way Order of Operations (`Per-Clip WebGPU Grade/Masks/LUT → Concat → Global WebGPU Optical Finish → Crisp Titles/VFX/Subtitles`):**
   - `Full-Res Native Source → HDR-to-Rec.709 Tonemap → Tab 3 Per-Clip WebGPU (Grade + Masks + 3D LUT) → Concat → Global WebGPU Optical Finish (Softness / Diffusion / Halation / Split Ghost / Grain) → Crisp V2/V3 Titles, Cutouts & S1 Subtitles → Audio Mux`.
   - **Why:** Never bake white paper cutouts or colored titles *before* per-clip color grading or halation — Tab 3 grades/bloom would tint or blur the graphics. Keeping `keepTitlesCrisp: true` composites typography strictly after global optical finishing.
4. **No Hidden Audio Squashing:** Browser preview and `audio_engine.py` share the exact `0 dB` gain reference scale.
