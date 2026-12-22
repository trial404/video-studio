# Video Studio — Repo Engineering Contract (`AGENTS.md`)

Keep this file **under 6 KB** (enforced by `npm run check`). Put subsystem deep dives in `agent-docs/`, never here.

## Stack & Runtime Split
- **Thin UI (Chrome / PWA):** React 18 + TypeScript + Tailwind + Zustand (`src/`, served at `:8796`, Vite HMR `:8797`). Chrome does **no** heavy video/AI work.
- **Control Plane:** Node.js HTTP + SSE + 14-tool MCP server (`server/`, `mcp/`, `shared/`).
- **Native Hardware Engine (macOS Apple Silicon):** Python 3.12 (`.venv`), Swift (`vision_face_detect.swift`), `mlx_whisper`, PyTorch MPS, and FFmpeg `h264_videotoolbox` (`python/`).

## Commands
- `npm run check` — **Run before every commit:** TypeScript strict check + `arch-lint` (boundaries, byte budgets, invariants) + Vitest suite.
- `npm test` — Run Vitest unit & integration tests (`shared/__tests__/`).
- `npm run typecheck` — `tsc --noEmit`.
- `npm run build` — Production Vite bundle into `dist/`.
- `./run.sh` (or `./run.sh --dev`) — Start local Video Studio (`http://127.0.0.1:8796/`).
- `npm run verify:local` — Zero-token local M1 pipeline verification (`T1–T7`).

## Execution Speed, Atomic Commits & Model Routing
- **Atomic commits (Rule of 1):** 1 commit = 1 concern (`<= 3` primary files, `<= 150` net LOC where practical). Never mix unrelated subsystems (Python + React + Node state) in one commit.
- **Model tier routing (`inbox/`):**
  - `*_FAST_*.md` -> run on a cheap/fast model; strictly obey `Touch ONLY`. **2-Strike rule:** if `tsc` or Vitest fails twice, STOP immediately and report the exact error instead of looping.
  - `*_STD_*.md` -> run on a strong coding model (multi-file state, concurrency, GPU/Python parity).
- **3-Tier verification loop:**
  - Tier 1 Inner Loop (`< 2s`): iterate with `npx vitest run <target-test-file>`.
  - Tier 2 Commit Gate (`< 8s`): run `npm run check` once before committing.
  - Tier 3 Media Bench (`1–4 min`): run `npm run verify:local` **ONLY** when `python/` changed — never for pure `shared/` / `server/` / `src/` edits.
- **Branch isolation for side-quests:** Put unrelated UI/feature bursts on `git checkout -b feat/<topic>` so `main` and active `inbox/` tickets stay aligned.

## Non-Negotiable Engineering Invariants (Enforced by Tests & `arch-lint`)
1. **Never grade or optical-filter proxies.** `mode !== "master"` strips `grade`, `gradeMode`, and `opticalFinish` (`resolve_proxy_safe_finishing` in `python/fast_renderer.py`).
2. **Master exports require native full-res originals (`VIDEO_STUDIO_RAW_ROOT`, e.g. WDBlack 1tb).** `resolve_true_master_source` refuses `/hrp-proxies/` paths on `mode === "master"`, and `meta.rawDayFolder` must point under `VIDEO_STUDIO_RAW_ROOT`, never `/hrp-proxies/`. *(Why: ORICO is now a mobile drive; full-res originals live on the WDBlack drive configured in `.env`.)*
3. **Zero silent external AI spend.** Never fall back silently to Codex or paid cloud APIs during local M1 scans (`server/agentRunner.ts` guard).
4. **Keep the MCP surface lean (`<= 16` canonical tools).** External MCP clients only see `AI_FIRST_TOOL_NAMES` in `mcp/tools.ts`. Put batch/maintenance workflows in `scripts/`, not new MCP tools.
5. **No one-off day scripts or snapshot dumps in repo.** Never commit `build_day*.py`, `docs/ai-studio-context/` dumps, or duplicate `.agents/skills/` trees.
6. **Verify media outputs multimodally before handoff.** Inspect rendered frames/video directly before declaring a render done.

## How to Add the Next 20 Features Without Bloat
- **New UI Tab / Workspace:** Create `src/workspaces/<name>/` and register one entry in `src/workspaces/registry.tsx` (never hardcode new tab switches in `src/App.tsx`).
- **New HTTP Endpoint Group:** Add a focused module in `server/routes/<domain>.ts` and mount it in `server/index.ts` (do not grow `server/index.ts`).
- **New Media/Audio/AI Adapter:** Implement behind the existing Zod contracts in `shared/` (`clipIndexSchema.ts`, `refSchema.ts`, `dayAuditSchema.ts`, `schema.ts`).
- **New Domain Knowledge:** Add or update one file in `agent-docs/` and add a single row below — zero baseline token cost for unrelated chats.

## Progressive Disclosure — Read ONLY What You Need
Start with [ARCHITECTURE.md](./ARCHITECTURE.md) for the 1-page system map, then load **only** the domain doc for the subsystem you are changing:

| When touching... | Read this first | Primary directories |
|---|---|---|
| Local M1 scanning, Whisper, Vision faces, Dailies, SQLite Media Brain | [agent-docs/01-media-indexer.md](./agent-docs/01-media-indexer.md) | `python/clip_scanner.py`, `python/dailies_builder.py`, `shared/clipIndexSchema.ts` |
| Reference Vault, human Reference Review specs, Audio/SFX sourcing | [agent-docs/02-reference-specs.md](./agent-docs/02-reference-specs.md) | `python/ref_analyzer.py`, `shared/refSchema.ts`, `src/workspaces/references/` |
| AI Day Audit, shot casting, compilers, MCP tools, Phase 3 handoff | [agent-docs/03-ai-caster.md](./agent-docs/03-ai-caster.md) | `server/discoveryEngine.ts`, `server/compiler/`, `mcp/tools.ts`, `shared/dayAuditSchema.ts` |
| 3-Tab React UI, workspace registry, Zustand store, HTTP routes | [agent-docs/04-studio-ui.md](./agent-docs/04-studio-ui.md) | `src/workspaces/`, `src/state/`, `server/routes/` |
| Native raw-drive conform, Tab 3 color/FX, `fast_renderer.py`, audio mix | [agent-docs/05-render-finish.md](./agent-docs/05-render-finish.md) | `python/fast_renderer.py`, `python/optical_film.py`, `python/audio_engine.py`, `server/finishService.ts` |
