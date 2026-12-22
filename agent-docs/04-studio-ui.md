# Subsystem 04 — Studio UI & Control Plane (3-Tab Linear NLE + Routes)

Read this file when working on the React frontend (`src/`), Zustand state (`src/state/`), workspace tabs, or Node HTTP API routes (`server/routes/`).

## Responsibility
Provide a fast, code-split 3-Tab linear editing workflow (`1. Batch Factory` → `2. Editor` → `3. Color & FX (Finish)` + `Reference Vault`) over atomic `project.json` storage with real-time SSE sync. Heavy masking & bespoke VFX run headlessly via agents (`python/mask_engine.py`), not manual browser UI tabs.

## Primary Files
- **Workspace Registry (Extensibility Hub):** `src/workspaces/registry.tsx` (lazy-loaded `React.lazy()` tabs)
- **Media URL Helper:** `src/utils/mediaUrl.ts` (decoupled from Remotion so lightweight tabs stay small)
- **App Shell:** `src/App.tsx` (top header, keyboard shortcuts `J/K/L/Space/B/Cmd+Z`, mounts visited tabs from `WORKSPACE_TABS`)
- **State:** `src/state/useStudioStore.ts`, `src/state/useClipIndexStore.ts`
- **Workspaces:**
  - Tab 1: `src/workspaces/batch/BatchFactoryWorkspace.tsx` (synced Side-by-Side Preview, Flag-to-Change checkboxes, clean discovery cards)
  - Tab 2: `src/workspaces/editor/EditorWorkspace.tsx`, `MediaBinPanel.tsx`, `TimelinePanel.tsx`, `PreviewStage.tsx`, `SourceClipXRayStage.tsx`
  - Tab 3: `src/workspaces/finish/FinishColorWorkspace.tsx`, `ColorWheelControl.tsx`, `ToneCurveControl.tsx`
  - Vault: `src/workspaces/references/ReferenceVaultWorkspace.tsx`
- **Server Control Plane:**
  - `server/index.ts` — thin HTTP server & static/SPA dispatcher
  - `server/routes/httpUtils.ts` — shared JSON body/response helpers
  - `server/routes/finishRoutes.ts` — Tab 3 raw-drive conform & preview-frame endpoints
  - `server/routes/discoveryRoutes.ts` — Batch Factory discovery, slot candidate, feedback, FCPXML export endpoints
  - `server/projectStore.ts` — atomic `project.json` + `history.json` persistence
  - `server/sseBus.ts` — live Server-Sent Events push to browser
  - `server/mediaServer.ts` — HTTP 206 byte-range video/image streaming

## Adding Tab 4..20 (Zero-Bloat Pattern)
1. Create a self-contained folder `src/workspaces/<new-tab>/<NewTabWorkspace>.tsx`.
2. Add the new tab ID to `WorkspaceTab` in `src/state/useStudioStore.ts`.
3. Register one entry in `WORKSPACE_TABS` inside `src/workspaces/registry.tsx` (`id`, `label`, `icon`, `component`, `keepMounted`, `inNavBar`).
4. If the tab needs backend endpoints, create `server/routes/<new-tab>Routes.ts` and add one `if (await handle<NewTab>Routes(ctx)) return;` call in `server/index.ts`.

## Layer Boundary Rules (Enforced by `arch-lint`)
- `src/` may import from `shared/` (`@shared/*`), **never** from `server/` or `mcp/`.
- `shared/` must stay pure TypeScript + Zod, **never** importing `server/`, `src/`, `mcp/`, or Node `fs`.
- All project mutations go through `applyStudioOps` (`shared/ops.ts`) so undo/redo and SSE stay atomic.
- Tab 1, Tab 2, and Tab 3 stay CSS-hidden (`hidden`) rather than unmounted so scroll/selection/preview state persists across tab switches.
