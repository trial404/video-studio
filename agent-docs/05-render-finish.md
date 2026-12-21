# Subsystem 05 — Render, Conform & Color/Optical Finish Engine

Read this file when working on `fast_renderer.py`, `optical_film.py`, `audio_engine.py`, `conform_engine.py`, `finishService.ts`, or `otio_export.py`.

## Responsibility
Turn a finalized `ProjectDocument` (`project.json`) into either a fast `<8s` ungraded `540p` proxy preview or a native full-resolution ORICO `1080×1920` master MP4 with per-clip Tab 3 color grades, global optical film finish, crisp post-glow typography, and `-14/-15 LUFS` audio.

## Primary Files
- **Master & Proxy Renderer:** `python/fast_renderer.py` (parallel FFmpeg `h264_videotoolbox`, HDR→Rec.709 Hable tonemapping, `resolve_true_master_source`, `resolve_proxy_safe_finishing`, `overlay_poetic_hook`, `render_static_title_png`, `build_subtitle_concat`)
- **Color & Optical Film Engine:** `python/optical_film.py` (shared WYSIWYG math used by BOTH Tab 3 live frame preview AND master video export: 4 Color Wheels, monotonic cubic spline Point Tone Curve, 6-band Selective HSL, Dehaze, linear-light Halation + Softness + Grain)
- **Tab 3 Conform Bridge:** `server/finishService.ts` (NDJSON streaming ORICO `1080p` midpoint frame conform + live graded PNG preview)
- **Audio DSP & Mix:** `python/audio_engine.py` (48 kHz master audio stem isolation, speech-aware ducking, WYSIWYG `0 dB` gain parity with browser preview, EBU R128 loudness normalization)
- **NLE Export Bridge:** `python/otio_export.py` (FCPXML v1.10 `full_timeline` and `color_strip` round-trip)
- **Remotion Motion Renderer (Optional Scene Bridges):** `server/remotionRenderer.ts`, `src/remotion/EpisodeComposition.tsx` (used when timeline contains `remotion_scene` motion-graphic bridges or `depth_title` masks)

## Hard Rendering & Compositing Invariants
1. **Invariant #1 (Proxy Safety):** On `mode === "proxy"` or `"preview_slice"`, `resolve_proxy_safe_finishing()` MUST return `("none", None)` and skip per-clip `item.grade` and `opticalFinish`. Proxies stay ungraded Rec.709.
2. **Invariant #2 (True Full-Res Master):** On `mode === "master"`, `resolve_true_master_source()` MUST reject any path containing `/hrp-proxies/` and resolve the native `.MOV`/`.JPG` under `VIDEO_STUDIO_RAW_ROOT` (failing loudly unless `allowProxyFallback: true` is explicitly passed).
3. **Strictly One-Way Order of Operations (`Per-Clip Primary Grade → Headless Agent VFX / Masking`):**
   - `Full-Res Native Source → HDR-to-Rec.709 Tonemap → Tab 3 Per-Clip Primary Color Grade → (Optional Global Optical Finish) → Headless Agent VFX (`mask_engine.py` SAM2 white paper cutout silhouettes, behind-subject titles, Remotion motion bridges) & Subtitles → Audio Mux`.
   - **Why:** Never bake white paper cutouts or colored titles *before* per-clip color grading — Tab 3 wheels/HSL would tint or muddy the graphics. Headless `python/mask_engine.py` runs on the **already-graded** clip so foreground and background planes preserve the exact Tab 3 grade while typography and cutouts stay 100% pure color.
   - If a cutout/title should look *printed onto film*, composite after per-clip grade and apply only subtle grain last; for crisp editorial graphics (`keepTitlesCrisp: true`), composite after halation/grain and cut off `0.5` frame early to prevent 1-frame bleed onto the next clip.
4. **No Hidden Audio Squashing:** Browser preview and `audio_engine.py` share the exact `0 dB` gain reference scale.
