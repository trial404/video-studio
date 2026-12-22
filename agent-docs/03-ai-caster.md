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

## Canonical 3-Stage Visual Audit & Casting Pipeline (Strict Stage A -> Stage B -> Stage C Split)
Never ask one agent turn to classify 80 clips, build holistic day memory, AND cast reels/scripts at the same time — splitting **Stage B (Workspace Builder)** from **Stage C (Specialist Casters + Critic)** eliminates context bloat and single-pass bias. *(Why: combining grid classification + casting in one session caused literal noun over-indexing on `@yusraexplores` and missed subtle clips in the tail of the day.)*

1. **Stage A — Local M1 Scan + `nativeFps` Probe (`studio_scan_media`, 0 tokens):**
   - Builds `cache/clip_index.json` + one 16-frame timestamped `.jpg` contact grid per clip (`cache/grids/<assetId>_s01.jpg`) + probes true capture `nativeFps` (`59.94` / `60.0` / `29.97`) from `VIDEO_STUDIO_RAW_ROOT/<day>` originals via `ffprobe` (or `clip_scanner.py backfill-native-fps` for already-scanned days). Leaves `stageBCommitted: false`.
2. **Stage B — Holistic Workspace Builder (`studio_commit_media_index`, REQUIRED before Stage C — ZERO casting decisions):**
   - Never rely on `.mp4` `read_file` (1 fps downsampling + parallel drops) or ~3.75m Dailies slices to audit a day.
   - Fan out parallel Antigravity subagents (`~10` `.jpg` grids per subagent) across **100% of `cache/grids/*.jpg`**, passing each subagent its clips' Whisper transcripts + Python motion/quarantine metadata + `nativeFps`.
   - Each Stage-B subagent outputs pure holistic understanding for every clip (zero casting yet): real visual descriptions, keywords, `spatialFeel` (`wide_expanse`, `telephoto_compressed`, `human_tiny_in_vastness`, `intimate_macro`, `walking_selfie`, `forest_canopy`, `water_detail`, `other`), `experientialVibes` (e.g. `carefree`, `playful`, `exploratory`, `unbothered`, `awe`, `peaceful`, `gritty`), `HERO`/`USABLE`/`SKIP_FILLER` ratings, clean `[cleanInSec, cleanOutSec]` hero windows, and `discardZones` (AI decides what is ugly/shaky/boring, not Python!), plus a day-level `dayPaletteSummary`.
   - Commit via `studio_commit_media_index({ dayFolder, dayPaletteSummary, updates })` -> sets `stageBCommitted: true` and syncs `data/library.db` (`visual_vetted = 1`).
3. **Stage C — Fresh Specialist Casters + High-FPS Verification (`verify_audit_slots.py` -> `studio_commit_day_audit`):**
   - **Fail-Loud `TOOL_MEDIA_UNAVAILABLE`:** Never read `>1` `.mp4` in parallel via `read_file`. If any media read returns `omitted: unavailable`, halt immediately and report `TOOL_MEDIA_UNAVAILABLE: <path>`.
   - **2-Pass Reference Analysis (`editorCraftRead` → `whySaved` Grader Weighting → `collaborativeLens`):**
     - **Pass 1 (`editorCraftRead` — Blind Craft Anatomy, cached once per reference):** A fresh subagent watches the reference video *without* reading `whySaved`, capturing 100% of the silent editing craft (camera physics, framing/scale, subject behavior, pacing/transitions, lighting/mood, audio/text curve, literal elements) needed to recreate the video.
     - **Pass 2 (`collaborativeLens` — Weighted by Immutable `whySaved`, tracked via `whySavedHash`):** Using David's verbatim `whySaved` as the **grader's weighting rubric** (never averaging or overriding it with literal creator props), re-weight Pass 1 into `targetSentiment`, `keepFromCraft` (high-weight mechanics that serve or support the sentiment), `demoteAsIncidental` (swappable creator props like prone pose / campfire pour / cliff jump), `whatMakesAClipServeThis`, `whatBreaksTheSentiment`, `matchMode`, and per-slot `slotSpecs` (`visualIntent` + `emotionalBeat`). Stage C casts strictly from `collaborativeLens` + `whySaved` — never from un-weighted literal props. *(Why: Mixing AI-written `hardDisqualifiers` into `humanSpec` previously inverted David's explicit seated-vista substitution on `@fabianamsolano` and rejected `@wildbysofia_` for lacking camp cooking.)*
   - **Respect `matchMode` (`visual_grammar` vs. `experiential_transference`) on Reference Cards:**
     - `visual_grammar` (e.g., `@nikibsen`, `@andrewiwanicki`): match framing, lens scale (`wide_expanse` vs `telephoto_compressed`), human-to-landscape ratio, and camera physics.
     - `experiential_transference` (e.g., `@yusraexplores`, `F4_carefree_vibe`): match the **viewer feeling / `emotionalBeat`** from David's verbatim `humanSpec.whySaved` using Stage B's `experientialVibes` (e.g. boulder-hopping, goat-path wandering, sun-warmed pauses convey carefree bliss without needing literal cliff jumps!). Never reject a vibe reel just because the literal nouns differ.
   - **60 fps Slow-Mo (`playbackRate` `0.50–0.85`):** On muted/music-cut visual slots where a clip has the right composition/vibe but slightly fast camera motion, Stage C may set `playbackRate` (`0.60–0.85`) **ONLY when `nativeFps >= 48` and `!hasTalkingFace`** (enforced by `verify_audit_slots.py`). Proxies stay 24 fps; Tab 3 conforms at native 60 fps and previews the full 1080p graded reel before master export.
   - **High-FPS Verification & Adversarial Critic Loop (Draft -> Paired Ref-vs-Pick Strip -> Fresh Critic -> Revise):**
     1. Run `.venv/bin/python python/verify_audit_slots.py verify --json-args '{"dayFolder":"...","refId":"...","slots":[...]}'` -> produces paired `[2 REF Frames | 4 Candidate/BLANK Frames]` `cache/audit_verify/<refId>_verify.jpg` (`pairedRefFrames: true`) + `<refId>_verify.json` (`slotsHash`, `physicsPass`, `playbackRate` & 60fps checks).
     2. Run `.venv/bin/python python/verify_audit_slots.py verify-speech --json-args '{"dayFolder":"...","extractWav":true,"yaps":[...],"quotes":[...]}'` -> produces `cache/audit_verify/speech_verify.jpg`, `speech_verify.json` (`quotesHash`, phoneme-clip checks), and `16kHz` `.wav` slices for listening.
     3. Spawn a **fresh-context Critic subagent** given the paired `<refId>_verify.jpg` strip, David's verbatim `humanSpec` (including `matchMode` and `emotionalBeat`), and the Stage-B unchosen clip catalog to score every slot `KEEP` / `SWAP` / `UNFILL`. Apply every valid swap or honest `unfilled: true` blank (recording `whyPicked` / `whyLeftBlank` / `criticNote`), re-run `verify_audit_slots.py`, and set `verification.criticReviewed: true`. *(Why: Single-pass casting previously noun-matched telephoto `IMG_6779` into `@nikibsen` Slot 0 and wrongly rejected `@yusraexplores` on literal jump nouns.)*
   - **Partial AI Casts Over Forced Substitutes:** If a day genuinely fits only a subset of slots (e.g., 5/12 on `@annamcnaughty 10s`), commit `partialCast: true` with `unfilled: true` + `whyLeftBlank` on missing slots so Batch Factory opens honest dark `BLANK` slots instead of blind-JS guesses.
   - **Visually inspect `<refId>_verify.jpg` (and `speech_verify.jpg` / `.wav`)** via `read_file` before committing; `writeDayAudit(..., { requireSlotVerification: true })` enforces `STAGE_B_GRID_AUDIT_REQUIRED`, `slotsHash`, and `quotesHash` (HTTP 422 on any missing/stale proof).

## Section 2 Yap Curation & Editorial Cutting (`YAP_CURATION_PLAYBOOK.md`)
- Governed strictly by [YAP_CURATION_PLAYBOOK.md](./YAP_CURATION_PLAYBOOK.md) (`@orenmeetsworld` *The Art of Yapping* `CS0A4hJfcy4.vb`).
- **Keep-or-Kill Gate:** Only rank talking takes that carry one of the 5 archetypes (`strong_take`, `strong_take_education`, `small_epiphany`, `humor_scenario`, `story_time`); reject pure logistics/status updates or low-energy ramble even if audio is clean.
- **Sculpt the Take, Not Just Silences:** Cut awkward opening warm-ups or reorder a punchier late hook to `0:00` via `keptSpans`, drop meandering middles via `dropSpans`, add short `bridgeTitles` when splicing two ideas without VO, and pick `yapStyle` (`walking_candid` for sparse FaceTime-style cutaways vs. `visual_overlay` + topic-matched `brollAssetIds` every `~2.5–4s` for static/descriptive yaps). *(Why: Raw stream-of-consciousness takes bury hooks after 5–15s of warm-up, and blind 6s scenic overlays fought candid walking energy while missing visual proof on static talks.)*

## Section 3 Spoken VO Scripting & Visual-vs-Spoken Separation (Stage C Story Specialist)
- **Batch Factory 3-Slot Lane Split (Strict Separation):** Each outdoor/fitness day targets at least 3 long-form spoken videos:
  1. **1× Day Recap (`category: "day_recap"`, `scriptEngine: "day_recap_susi"`):** Concise, grounded, chronological **`@susi.ritter`-style** show-as-you-tell recap governed by [SPOKEN_RECAP_PLAYBOOK.md](./SPOKEN_RECAP_PLAYBOOK.md) — pure VO over one continuous unobtrusive music bed (zero `A4_SFX` field ambience jumps) and *not* forced into dry satire or dislocated openers. (`"day_recap_mary"` remains accepted as a legacy schema alias.)
  2. **2+× Emergent Standalone Narrative Features (`category: "standalone_feature" | "concept_reel"`, `scriptEngine: "engine_a_escalation" | "engine_b_deadpan_satire" | "engine_c_gear3_flip"`):** Strictly governed by [SPOKEN_SCRIPT_CALIBRATION_LEDGER.md](./SPOKEN_SCRIPT_CALIBRATION_LEDGER.md) (Gate 0 3-Line A/B Card + Engines A/B/C), backed by the 24 full-depth diagnostic lenses in [SPOKEN_SCRIPT_LENSES.md](./SPOKEN_SCRIPT_LENSES.md) and 3 Day 9 gold case studies in [SPOKEN_SCRIPT_CASE_STUDIES.md](./SPOKEN_SCRIPT_CASE_STUDIES.md), plus [spoken_vo_anchors.md](./spoken_vo_anchors.md) (Day 2 & Day 3) and locked Vault narrative transcripts (`anchorRefId`) — never written essay prose (`Writer_Voice_Model.md`). Do not prescribe the Outdoor/Fitness dry-humor playbook onto Explainer/Reflection lanes (`STYLE_LANES.md` Lanes 8–9). *(Why: mixing `@susi.ritter` Day Recap exposition with Engines A/B/C comedy flattened Batch Factory variability, and unanchored drafts previously generated AI essay prose.)*
- **Mandatory Visual-vs-Spoken Separation Rule (How Stage C Casts Visuals for Section 3):**
  - Never cast Section 3 visuals by matching literal spoken nouns (`"wheelchair ramp"` or `"VR headset"` do NOT need ramp/VR footage), and never leave `beatSheet` / `sourceAssetIds` as random scenic filler.
  - **For Engines A/B/C (`A-Plot VO / B-Plot Visual Roadmap`):** Select clips from Stage B's verified holistic library (`spatialFeel`, `experientialVibes`, `visualTier`, clean windows) to carry the **continuous B-Plot visual journey** while serving one of 4 explicit `visualStrategy` roles per `beatSheet` entry:
    - `curiosity_gap`: Calm/scenic trail or physical activity footage underneath a dislocated everyday opener (`@noodlesandblisters` / Engine B).
    - `visual_counterproof`: Footage that physically contradicts or underscores a deadpan VO claim (e.g. steep mountain ascent under *"I took a rest day"*, Engine A).
    - `b_plot_roadmap`: Chronological day progression showing what David actually did so VO never wastes words narrating logistics.
    - `live_echo` / `scenic_breathing`: Verified `[LIVE]` trail clips (`livePunchlineQuotes` with `speech_verify.json`) or 1–2s Gear-3 wide vista holds (`wide_expanse` / `human_tiny_in_vastness`) that let a turn breathe.
  - **For `@susi.ritter`-style Day Recaps ([SPOKEN_RECAP_PLAYBOOK.md](./SPOKEN_RECAP_PLAYBOOK.md)):** Pair each chronological beat literally (show-as-you-tell, grid-verified nouns only) with fast `1.5–2.5s` alternating **David-in-frame <-> POV/landscape** cuts over one continuous unobtrusive music bed (zero ambient jump noise).
- `writeDayAudit` enforces `lintSpokenVoScript` (`VO_SLOP_REJECTED` on `>= 2` em-dashes or `"not just X, it's Y"` formulas) and cross-day `shippedStoryThemes` dedupe (`DUPLICATE_STORY_THEME` via `server/shippedThemes.ts`).

## Superseded / Rationale History
- **2026-12-22 — Added Section 2 Yap Curation Playbook (`@orenmeetsworld`) & Native `"day_recap_susi"` Script Engine:**
  - *Superseded wording:* `03-ai-caster.md` previously had no Section 2 Yap curation rules (relying solely on mechanical ReCut silence trimming + blind 6s B-roll overlays) and used `"day_recap_mary"` as an alias for `@susi.ritter` Day Recaps.
  - *Original why:* Early Yap mining focused on getting dead-air cuts and captions running locally before David's `@orenmeetsworld` reference was integrated.
  - *Reason for change:* David's saved `@orenmeetsworld` reference (`CS0A4hJfcy4.vb`) showed that watchable Yaps require Keep-or-Kill archetype filtering, non-linear hook/tangent cutting (`keptSpans` / `dropSpans` / `bridgeTitles`), and `walking_candid` vs. `visual_overlay` pacing, while `@susi.ritter` Day Recaps require skipping `A4_SFX` field ambience jumps.
- **2026-12-22 — Single-session "Step 2 + Step 3" audit/casting & implicit Section 3 visual selection superseded by Strict Stage A -> Stage B -> Stage C Split + Experiential Transference + Section 3 Visual-vs-Spoken Separation:**
  - *Superseded wording:* Previous "3-Step Visual Audit & Casting Pipeline" lacked `nativeFps` probing, `experientialVibes` / `matchMode`, `playbackRate` slow-mo guardrails, explicit Stage B/C boundary, and explicit B-Plot visual casting rules for Section 3 spoken scripts.
  - *Original why:* Focused first on stopping `1 fps` `.mp4` blindness and enforcing 100% `.jpg` grid coverage before casting.
  - *Reason for change:* Live Day 9 review showed (1) combining Stage B classification with Stage C casting created context overload and noun over-indexing (`@yusraexplores` rejected on literal cliff-jump nouns), (2) 60 fps WDBlack originals can smoothly slow down fast-moving clips (`0.60–0.85×`) for muted visual slots, and (3) Section 3's new specialist scripting library requires explicit visual-vs-spoken separation rules so Batch Factory casts intentional B-Plot / counter-proof visuals rather than random or literal-noun B-roll.
