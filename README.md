# Video Studio

Local-first Content Factory & 3-Tab NLE (`1. Batch Factory` → `2. Editor` → `3. Color & FX (Finish)`) powered by a lightweight React UI and native Apple Silicon Python/Swift/FFmpeg engines.

- **App & API:** `http://127.0.0.1:8796/`
- **Dev HMR Proxy:** `http://127.0.0.1:8797/` (proxies `/api`, `/media`, `/mcp` to `:8796`)

## Quick Start

```bash
# 1. Configure your local media & full-res drive folders (gitignored)
cp .env.example .env

# 2. Production mode (builds dist/ if missing, serves UI + API on :8796)
./run.sh

# Or Dev mode (tsx watch on :8796 + Vite HMR on :8797)
./run.sh --dev
```

> **Local Workstation Only:** Video Studio binds to `127.0.0.1:8796` with no authentication and streams local files from the roots configured in `.env`. Do not expose it to a public network. Note also that `remotion` is licensed under the Remotion License.

## Verification & Guardrails

```bash
npm run check      # TypeScript + architecture/invariant lint + Vitest suite
npm test           # Vitest unit & integration tests
npm run typecheck  # TypeScript strict check
npm run build      # Production frontend build
npm run verify:local # Zero-token local M1 pipeline verification (T1-T7)
```

## Documentation (Progressive Disclosure)

- **[ARCHITECTURE.md](./ARCHITECTURE.md)** — 1-page system blueprint, 5 subsystems, typed boundaries, and external-chat delegation guide.
- **[AGENTS.md](./AGENTS.md)** — Lean engineering contract (`< 6 KB`) and routing table for AI coding agents.
- **`agent-docs/`** — Focused subsystem contracts loaded on demand:
  - [01-media-indexer.md](./agent-docs/01-media-indexer.md)
  - [02-reference-specs.md](./agent-docs/02-reference-specs.md)
  - [03-ai-caster.md](./agent-docs/03-ai-caster.md)
  - [04-studio-ui.md](./agent-docs/04-studio-ui.md)
  - [05-render-finish.md](./agent-docs/05-render-finish.md)
