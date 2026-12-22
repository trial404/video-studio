# Subsystem 01 — Media Indexer (Local M1 · Zero AI Tokens)

Read this file when working on media scanning, Whisper transcription, Apple Vision face detection, optical-flow sub-atoms, Dailies generation, or the upcoming SQLite Media Brain.

## Responsibility
Turn raw local proxy folders (`media/hrp-proxies/<day>`, gym clips, explainer takes) into deterministic, zero-token metadata (`clip_index.json` + spatial keyframes + compact Dailies reels) ready for downstream AI semantic casting.

## Primary Files
- **Contract:** `shared/clipIndexSchema.ts` (`DayClipIndexSchema`, `ClipAssetIndexSchema`, `ClipSelectAtomSchema`, `YapCandidateSchema`)
- **Scanner Engine:** `python/clip_scanner.py` (FFprobe, 1-load `mlx_whisper`, 16-clip batched Apple Vision face pass, optical-flow camera motion & dead-zone quarantine, sub-atom slicing)
- **SQLite Media Brain:** `python/media_brain.py` (`data/library.db` SQLite + FTS5 across `outdoor`, `fitness`, `reflection`, `explainer` with persistent `visualVetted`/`rejectedAsset` flags)
- **Bulk Cloud Tagger (Opt-In CLI):** `scripts/tag_library_batch.py` (`gemini-4-hydrogen`, `thinking_level="low"`, Batch API `prepare`/`submit`/`apply` — never invoked during local M1 scans)
- **Apple Vision ANE Helper:** `python/vision_face_detect.swift` (compiled native helper for face bounding boxes)
- **Dailies Builder:** `python/dailies_builder.py` (builds compact 5-role Dailies `.mp4` reels for multimodal AI inspection)
- **Server Orchestrator:** `server/indexOrchestrator.ts` (manages scan jobs and manual clip overrides)
- **Local Verification CLI:** `scripts/verify_local_pipeline.py` (`npm run verify:local`, checks `T1–T7` at 0 AI tokens)

## Input / Output Contract
- **Input:** Local proxy directory (`540p` H.264 `.mp4` + `.jpg` stills). Never reads `VIDEO_STUDIO_RAW_VOLUME` (WDBlack 1tb) during Phase 1 indexing.
- **Output (`<dayFolder>/cache/`):**
  - `clip_index.json` — validated against `DayClipIndexSchema`
  - `keyframes/*.jpg` — spatial keyframes per clean select atom
  - `dailies_*.mp4` — role-bucketed compact review reels (`locked_living`, `motion_flow`, `silent_human`, `voice_bites`, `stills`)

## Hard Invariants
1. **Zero AI tokens during Phase 1 scan.** Never invoke external LLMs or Codex inside `clip_scanner.py` or `indexOrchestrator.ts` unless explicitly requested by a Phase 2/3 action.
2. **Preserve clean silent sub-atoms on talking clips.** A clip where the creator speaks for 5s and pans a mountain for 8s must yield both a speech atom and a clean silent scenic atom (`0s` speech overlap).
3. **Never leak camera-shake/wrist-flip dead zones into scenic selects.**

## Extension Point (Phase 3 — Cross-Day / Cross-Domain Media Brain)
When upgrading from per-day `clip_index.json` to a unified `data/library.db` (SQLite + FTS5 + semantic tags from `gemini-4-hydrogen`):
- Keep `DayClipIndexSchema` compatible (or version it as `schemaVersion: 2`) so existing UI media bins continue working without UI rewrites.
- Store collection/domain tags (`outdoor`, `fitness`, `reflection`, `explainer`) and asset-level `rejectedAsset` / `visualVetted` flags in the library table so Subsystem 03 (`ai-caster`) can query across all days and collections.
