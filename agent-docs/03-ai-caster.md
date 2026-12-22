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

## Canonical 3-Step Visual Audit & Casting Pipeline (1 Path — Zero `.mp4` `read_file` Blindness)
1. **Step 1 — Local M1 Scan (`studio_scan_media`, 0 tokens):** Builds `cache/clip_index.json` + one 16-frame timestamped `.jpg` contact grid per clip (`cache/grids/<assetId>_s01.jpg`). Leaves `stageBCommitted: false`.
2. **Step 2 — 100% Full-Clip AI Grid Audit (`studio_commit_media_index`, REQUIRED before casting):**
   - Never rely on `.mp4` `read_file` (1 fps downsampling + parallel drops) or ~3.75m Dailies slices to audit a day.
   - Fan out parallel Antigravity subagents (`~10` `.jpg` grids per subagent) across **100% of `cache/grids/*.jpg`**, passing each subagent its clips' Whisper transcripts + Python motion/quarantine metadata.
   - Each subagent inspects every clip end-to-end and outputs real visual descriptions, keywords, `HERO`/`USABLE`/`SKIP_FILLER` ratings, clean `[cleanInSec, cleanOutSec]` hero windows, and `discardZones` (AI decides what is ugly/shaky/boring, not Python!).
   - Commit via `studio_commit_media_index({ dayFolder, updates })` -> sets `stageBCommitted: true` and syncs `data/library.db` (`visual_vetted = 1`).
3. **Step 3 — Casting & High-FPS Boundary Verification (`verify_audit_slots.py` -> `studio_commit_day_audit`):**
   - **Fail-Loud `TOOL_MEDIA_UNAVAILABLE`:** Never read `>1` `.mp4` in parallel via `read_file`. If any media read returns `omitted: unavailable`, halt immediately and report `TOOL_MEDIA_UNAVAILABLE: <path>`.
   - Before calling `studio_commit_day_audit` or `POST /api/discover-day/audit`, run:
     1. `.venv/bin/python python/verify_audit_slots.py verify --json-args '{"dayFolder":"...","refId":"...","slots":[...]}'` -> produces `cache/audit_verify/<refId>_verify.jpg` (6 boundary frames/slot + amber `WARN` badges) and `<refId>_verify.json` (`slotsHash`, `physicsPass`).
     2. `.venv/bin/python python/verify_audit_slots.py verify-speech --json-args '{"dayFolder":"...","extractWav":true,"yaps":[...],"quotes":[...]}'` -> produces `cache/audit_verify/speech_verify.jpg`, `speech_verify.json` (`quotesHash`, phoneme-clip checks), and `16kHz` `.wav` slices for listening.
   - **Mandatory Glass-Box & Adversarial Critic Loop (Draft -> Paired Ref-vs-Pick Strip -> Fresh Critic -> Revise):**
     - `verify_audit_slots.py verify` renders **paired `[2 REF Frames | 4 Candidate/BLANK Frames]`** rows (`pairedRefFrames: true`) alongside `ref.json` `slotSpecs[]` (`visualIntent`, `mustHave`, `rejectIf`).
     - Before committing any cast, spawn a **fresh-context Critic subagent** given the paired `<refId>_verify.jpg` strip, David's verbatim `humanSpec`, and the Stage-B unchosen clip catalog to score every slot `KEEP` / `SWAP` / `UNFILL`. Apply every valid swap or honest `unfilled: true` blank (recording `whyPicked` / `whyLeftBlank` / `criticNote`), re-run `verify_audit_slots.py`, and set `verification.criticReviewed: true`. *(Why: Single-pass casting previously noun-matched telephoto `IMG_6779` into `@nikibsen` Slot 0 and passed it for sharpness without comparing against the reference's wide Earth-scale expanse.)*
   - **Partial AI Casts Over Forced Substitutes:** If a day genuinely fits only a subset of slots (e.g., 5/12 on `@annamcnaughty 10s`), commit `partialCast: true` with `unfilled: true` + `whyLeftBlank` on missing slots so Batch Factory opens honest dark `BLANK` slots instead of blind-JS guesses.
   - **Visually inspect `<refId>_verify.jpg` (and `speech_verify.jpg` / `.wav`)** via `read_file` before committing; `writeDayAudit(..., { requireSlotVerification: true })` enforces `STAGE_B_GRID_AUDIT_REQUIRED`, `slotsHash`, and `quotesHash` (HTTP 422 on any missing/stale proof).
   - *(Why: Skipping Step 2 left 80/80 grids unread and forced casting from Python placeholder labels + 1 fps `.mp4` drops.)*

## Section 3 Spoken VO Provenance & Cross-Day Dedupe
- **Batch Factory 3-Slot Split (Strict Lane Separation):** Each outdoor/fitness day targets at least 3 long-form spoken videos: **1× Day Recap** (concise, warm, lightly whimsical `@hikingwithmary`-style recap — *not* forced into dry satire) + **2+× Emergent Standalone Narrative Features** grounded on [SPOKEN_SCRIPT_CALIBRATION_LEDGER.md](./SPOKEN_SCRIPT_CALIBRATION_LEDGER.md) (Gate 0 3-Line A/B Card + Engines A/B/C, backed by the 24 full-depth lenses in [SPOKEN_SCRIPT_LENSES.md](./SPOKEN_SCRIPT_LENSES.md) and 3 Day 9 gold case studies in [SPOKEN_SCRIPT_CASE_STUDIES.md](./SPOKEN_SCRIPT_CASE_STUDIES.md)) plus [spoken_vo_anchors.md](./spoken_vo_anchors.md) (Day 2 & Day 3) and locked Vault narrative transcripts (`anchorRefId`) — never written essay prose (`Writer_Voice_Model.md`). Do not prescribe the Outdoor/Fitness dry-humor playbook onto Explainer/Reflection lanes (`STYLE_LANES.md` Lanes 8–9). *(Why: mixing Day Recap tone with Engines A/B/C comedy flattened Batch Factory variability, and unanchored drafts previously generated AI essay prose.)*
- `writeDayAudit` enforces `lintSpokenVoScript` (`VO_SLOP_REJECTED` on `>= 2` em-dashes or `"not just X, it's Y"` formulas) and cross-day `shippedStoryThemes` dedupe (`DUPLICATE_STORY_THEME` via `server/shippedThemes.ts`). *(Why: unanchored freeform drafts previously generated em-dash AI prose, inverted A/B plots into trail logs, and re-pitched already-shipped Day 3 stories.)*
