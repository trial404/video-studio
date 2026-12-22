# Subsystem 03 — AI Producer / Caster & Canonical MCP Surface

Read this file when working on AI Day Audits, shot casting, narrative/Yap compilers, `discoveryEngine.ts`, or the 14-tool MCP server (`mcp/tools.ts`).

## Responsibility
Read **Contract A** (`DayClipIndex` / Media Brain) + **Contract B** (`ReferenceCard` / Human Reference Spec) and produce **Contract C** (`DayAudit` recommendations + validated `ProjectDocument` timelines) without touching UI code or low-level FFmpeg rendering.

## Primary Files
- **Contracts:**
  - `shared/dayAuditSchema.ts` (`DayAuditSchema`, `RefCastRecommendation`, `YapRecommendation`, `EmergentStory`)
  - `shared/editIrSchema.ts` (`EditScriptSchema` — high-level scene/beat IR)
  - `shared/schema.ts` (`ProjectDocumentSchema` — canonical NLE timeline)
  - `shared/editorialLinter.ts` (deterministic pacing/continuity/audio checks)
- **Compilers:**
  - `server/compiler/narrativeCompiler.ts` (lowers `EditScript` IR → `ProjectDocument`, preserving `humanLocked` items)
  - `server/compiler/yapMinerCompiler.ts` (builds standalone Yap shorts from speech highlights)
  - `server/compiler/refTemplateMatcher.ts` & `server/compiler/preFlightGate.ts`
- **Discovery & Audit Store:** `server/discoveryEngine.ts`, `server/dayAuditStore.ts`, `server/markupResolver.ts`
- **MCP Surface (14 Canonical Tools):** `mcp/tools.ts` (`AI_FIRST_TOOL_NAMES`), `mcp/stdio-server.ts`, `server/mcpHttp.ts`

## Canonical 14-Tool MCP Surface (`AI_FIRST_TOOL_NAMES`)
External AI clients (Antigravity, Codex, Claude) see **strictly these 14 tools**:
1. `studio_inspect_workspace` — list projects/days, inspect compact timeline, read Reference Vault
2. `studio_scan_media` — trigger Phase 1 local M1 scan (0 AI tokens)
3. `studio_commit_media_index` — commit semantic clip tags into `clip_index.json`
4. `studio_commit_day_audit` — commit AI-verified reference casts, Yaps, and emergent stories into `day_audit.json`
5. `studio_search_library` — query indexed clips/selects
6. `studio_audit_and_polish_vo` — audit or polish voiceover stems (`vo_polisher.py`)
7. `studio_preflight_plan` — validate `EditScript` IR against available media before compiling
8. `studio_compile_edit` — lower `EditScript` IR → `project.json` + run `editorialLinter`
9. `studio_patch_edit` — surgical timeline/beat edits preserving `humanLocked` items
10. `studio_pull_human_markup` — fetch unresolved human timeline notes + speech/audio context
11. `studio_prepare_editorial_audit` — generate seam/storyboard audit sheets
12. `studio_render_video` — queue proxy/slice/master renders
13. `studio_export_fcpxml` — export FCPXML v1.10 (`full_timeline` or `color_strip`)
14. `studio_get_job_status` — check background job status & telemetry

## Hard Rules for Casting & Phase 3 Upgrades
- **Never render blind-JS heuristic reference casts.** Batch Factory only surfaces reference reels explicitly cast and explained via `studio_commit_day_audit`.
- **Preserve `humanLocked: true` clips.** Re-compiling or patching an edit must never overwrite human slot swaps.
- **No silent paid/Codex fallback.** `server/agentRunner.ts` must never silently invoke Codex without explicit provider opt-in.
- **Model pricing rule:** Never hardcode deprecated `gemini-2.5-flash`; use `gemini-4-hydrogen` (`thinking: "low"`, Batch/Flex API) for bulk cloud media tagging.

## Fail-Loud Media Inspection & Verification Gate (`verify_audit_slots.py`)
- **Fail-Loud `TOOL_MEDIA_UNAVAILABLE`:** Never read `>1` `.mp4` in parallel via `read_file`. If any media read returns `omitted: unavailable` or drops frames, halt immediately and report `TOOL_MEDIA_UNAVAILABLE: <path>` rather than casting from text notes or cut timestamps.
- **Mandatory Local High-FPS Slot & Speech Gate:** Before calling `studio_commit_day_audit` or `POST /api/discover-day/audit`, run:
  1. `.venv/bin/python python/verify_audit_slots.py verify --json-args '{"dayFolder":"...","refId":"...","slots":[...]}'` -> produces `cache/audit_verify/<refId>_verify.jpg` (6 boundary frames/slot + amber `WARN` badges) and `<refId>_verify.json` (`slotsHash`, `physicsPass`).
  2. `.venv/bin/python python/verify_audit_slots.py verify-speech --json-args '{"dayFolder":"...","extractWav":true,"yaps":[...],"quotes":[...]}'` -> produces `cache/audit_verify/speech_verify.jpg`, `speech_verify.json` (`quotesHash`, phoneme-clip checks), and `16kHz` `.wav` slices for listening.
- **Visually inspect `<refId>_verify.jpg` (and `speech_verify.jpg` / `.wav`)** via `read_file` before committing; `writeDayAudit(..., { requireSlotVerification: true })` rejects missing/stale `slotsHash` or `quotesHash` with HTTP 422.
- *(Why: `1 fps` `.mp4` reads and silent parallel media drops previously allowed unviewed timestamps, finger-over-lens cuts, and mid-word clips into `day_audit.json`.)*

## Section 3 Spoken VO Provenance & Cross-Day Dedupe
- Ground every spoken `emergentStories[*]` draft and `beatSheet` on [spoken_vo_anchors.md](./spoken_vo_anchors.md) (David's verbatim Day 2 & Day 3 steered VOs) plus locked Vault narrative transcripts (`anchorRefId`) — never written essay prose (`Writer_Voice_Model.md`).
- `writeDayAudit` enforces `lintSpokenVoScript` (`VO_SLOP_REJECTED` on `>= 2` em-dashes or `"not just X, it's Y"` formulas) and cross-day `shippedStoryThemes` dedupe (`DUPLICATE_STORY_THEME` via `server/shippedThemes.ts`). *(Why: unanchored freeform drafts previously generated em-dash AI prose and re-pitched already-shipped Day 3 stories.)*
