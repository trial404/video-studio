# Video Studio — System Architecture Blueprint

Video Studio is a local-first, domain-agnostic Content Factory and 3-Tab NLE (`outdoor`, `fitness`, `reflection`, `explainer`) running on macOS Apple Silicon.

## 1. Five Decoupled Subsystems & Typed Boundaries

Every subsystem communicates **only** through explicit versioned contracts in `shared/` and on-disk JSON/media files. Never import internals across subsystem boundaries.

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ 1. MEDIA INDEXER  (Local M1 · 0 AI Tokens)                              │
│    python/clip_scanner.py · dailies_builder.py · vision_face_detect     │
│    ──writes──▶ Contract A: DayClipIndex (shared/clipIndexSchema.ts)     │
└────────────────────────────────────┬────────────────────────────────────┘
                                     │
┌────────────────────────────────────┴────────────────────────────────────┐
│ 2. REFERENCE TEMPLATES & AUDIO CONTRACT                                 │
│    python/ref_analyzer.py · Human Reference Review Specs                │
│    ──writes──▶ Contract B: ReferenceCard / Spec (shared/refSchema.ts)   │
└────────────────────────────────────┬────────────────────────────────────┘
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ 3. AI PRODUCER / CASTER  (Reads A + B · Swappable Brain)                │
│    mcp/tools.ts (14 tools) · server/discoveryEngine.ts · compiler/*     │
│    ──writes──▶ Contract C: DayAudit (shared/dayAuditSchema.ts)          │
│                + ProjectDocument (shared/schema.ts)                     │
└────────────────────────────────────┬────────────────────────────────────┘
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ 4. STUDIO UI & CONTROL PLANE  (Thin Browser UI + Node :8796)            │
│    src/workspaces/registry.tsx (Batch -> Editor -> Color & FX -> Vault)  │
│    server/routes/* · server/projectStore.ts · server/sseBus.ts          │
│    ──mutates──▶ Contract C via pure reversible StudioOp (shared/ops.ts) │
└────────────────────────────────────┬────────────────────────────────────┘
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ 5. RENDER & FINISH ENGINE  (Native Raw 1080p · Apple Silicon)           │
│    python/fast_renderer.py · optical_film.py · audio_engine.py          │
│    server/finishService.ts · python/otio_export.py                      │
│    ──outputs──▶ Final 1080x1920 Master MP4 / Picture-Lock / FCPXML      │
└─────────────────────────────────────────────────────────────────────────┘
```

## 2. Delegating One Subsystem to Any External Chat

You **never** need to paste the entire repo to get help on one subsystem:
- **Working on Indexing / Media Brain:** Share `AGENTS.md` + `ARCHITECTURE.md` + `agent-docs/01-media-indexer.md` + `shared/clipIndexSchema.ts`.
- **Working on Reference Specs / Audio:** Share `AGENTS.md` + `ARCHITECTURE.md` + `agent-docs/02-reference-specs.md` + `shared/refSchema.ts`.
- **Working on AI Casting / Compilers (Phase 3):** Share `AGENTS.md` + `ARCHITECTURE.md` + `agent-docs/03-ai-caster.md` + `shared/clipIndexSchema.ts` + `shared/refSchema.ts` + `shared/dayAuditSchema.ts` + `shared/schema.ts`.
- **Working on UI / New Tabs:** Share `AGENTS.md` + `agent-docs/04-studio-ui.md` + `src/workspaces/registry.tsx`.
- **Working on Grading / Halation / Master Render:** Share `AGENTS.md` + `agent-docs/05-render-finish.md` + `python/fast_renderer.py` + `python/optical_film.py`.

## 3. Why Browser UI + Native Local Engine (Not Electron/SwiftUI)

Chrome is strictly a lightweight control surface (timeline DOM, CSS preview, color sliders). **100% of compute-heavy hardware work runs natively outside Chrome** on Apple Silicon:
- **Apple Neural Engine (ANE):** `python/vision_face_detect.swift`
- **Apple Silicon Metal / GPU:** `mlx_whisper`, PyTorch MPS (`mask_engine.py`, `optical_film.py`), FFmpeg `h264_videotoolbox`
- **Direct Drive I/O:** Node `server/mediaServer.ts` (HTTP 206 byte-range) + Python direct reads from `VIDEO_STUDIO_RAW_ROOT` (WDBlack 1tb)

Installing `http://127.0.0.1:8796/` as a Chrome App (PWA) gives a standalone desktop window with zero browser chrome while keeping fast React iteration and full native Apple Silicon speed.

## 4. Extensibility Pattern (Built for the Next 20 Features)

1. **Workspace Registry (`src/workspaces/registry.tsx`):** Every UI tab is a declarative registry record (`id`, `label`, `icon`, `component`, `keepMounted`, `navGroup`). Adding a tab never requires editing layout boilerplate in `src/App.tsx`.
2. **Modular Server Routes (`server/routes/*.ts`):** Domain endpoints live in focused route modules (`projects`, `discovery`, `finish`, `media`, `system`) mounted by a thin `server/index.ts`.
3. **Contract-First Storage (`shared/*.ts`):** All UI edits compile to reversible `StudioOp` operations (`shared/ops.ts`), keeping undo/redo, SSE sync, and AI MCP patching automatically consistent.
4. **Deterministic Guardrails (`npm run check`):** `scripts/arch-lint.mjs` enforces `AGENTS.md` size limits, layer import boundaries (`shared/` never imports `server/` or `src/`, `src/` never imports `server/`), and zero-duplicate MCP rules on every commit.
