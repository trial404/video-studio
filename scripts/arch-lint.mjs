#!/usr/bin/env node
/**
 * Deterministic Architecture & Invariant Linter (`npm run check`).
 * Enforces progressive-disclosure budgets, module import boundaries,
 * lean MCP tool limits, and bloat-prevention rules with self-fixing errors.
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const errors = [];
const warnings = [];

function walkFiles(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".venv" || entry.name === "__pycache__") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

// 1. Rules Budget: AGENTS.md must exist, be a regular file, and stay <= 6 KB
const agentsPath = path.join(ROOT, "AGENTS.md");
if (!fs.existsSync(agentsPath)) {
  errors.push("Missing root AGENTS.md. Create a lean (<6 KB) repo contract pointing to agent-docs/.");
} else {
  const stat = fs.lstatSync(agentsPath);
  if (stat.isSymbolicLink()) {
    errors.push("AGENTS.md must be a dedicated repo file (<6 KB), not a symlink to a large external rule file.");
  }
  const bytes = stat.size;
  if (bytes > 6144) {
    errors.push(
      `AGENTS.md is ${bytes} bytes (limit: 6,144 bytes). Move deep subsystem details into agent-docs/*.md and keep only a routing link in AGENTS.md.`
    );
  }
  const content = fs.readFileSync(agentsPath, "utf8");
  for (const match of content.matchAll(/\]\(\.\/(agent-docs\/[^)]+\.md)\)/g)) {
    const target = path.join(ROOT, match[1]);
    if (!fs.existsSync(target)) {
      errors.push(`Broken progressive-disclosure link in AGENTS.md: ${match[1]} does not exist.`);
    }
  }
}

// 2. ARCHITECTURE.md must exist
if (!fs.existsSync(path.join(ROOT, "ARCHITECTURE.md"))) {
  errors.push("Missing ARCHITECTURE.md at repo root.");
}

// 3. No bloat regressions (legacy one-off scripts, snapshot dumps, duplicate local .agents/skills)
const forbiddenPaths = [
  "docs/ai-studio-context",
  ".agents/skills",
  "python/legacy_archived",
  "python/day4_clean_lib.py",
];
for (const rel of forbiddenPaths) {
  if (fs.existsSync(path.join(ROOT, rel))) {
    errors.push(`Forbidden legacy bloat path detected: ${rel}. Remove it (git preserves history).`);
  }
}
for (const pyFile of walkFiles(path.join(ROOT, "python"), [".py"])) {
  const base = path.basename(pyFile);
  if (/^build_day\d+/i.test(base)) {
    errors.push(`One-off day script detected: python/${base}. Use EditScript IR + studio_compile_edit instead.`);
  }
}

// 4. Strict Layer Import Boundaries
const sharedFiles = walkFiles(path.join(ROOT, "shared"), [".ts", ".tsx"]).filter(
  (f) => !f.includes("__tests__")
);
for (const file of sharedFiles) {
  const rel = path.relative(ROOT, file);
  const txt = fs.readFileSync(file, "utf8");
  if (/from\s+["'](?:\.\.\/)*(?:server|src|mcp)\//.test(txt)) {
    errors.push(`Boundary violation in ${rel}: shared/ must never import from server/, src/, or mcp/.`);
  }
  if (/from\s+["']node:(?:fs|child_process|http)["']/.test(txt)) {
    errors.push(`Boundary violation in ${rel}: shared/ must remain browser-safe (no node:fs/http/child_process).`);
  }
}

const srcFiles = walkFiles(path.join(ROOT, "src"), [".ts", ".tsx"]);
for (const file of srcFiles) {
  const rel = path.relative(ROOT, file);
  const lines = fs.readFileSync(file, "utf8").split("\n");
  for (const line of lines) {
    if (/from\s+["'](?:\.\.\/)+(?:server|mcp)\//.test(line)) {
      if (/^\s*import\s+type\b/.test(line)) {
        warnings.push(`Type-only cross-layer import in ${rel}: move shared DTO types into shared/ when editing this file.`);
      } else {
        errors.push(`Boundary violation in ${rel}: src/ UI must never runtime-import server/ or mcp/ directly.`);
      }
    }
  }
}

// 5. Lean MCP Tool Cap (<= 16 exposed tools in AI_FIRST_TOOL_NAMES)
const toolsPath = path.join(ROOT, "mcp", "tools.ts");
if (fs.existsSync(toolsPath)) {
  const txt = fs.readFileSync(toolsPath, "utf8");
  const m = txt.match(/AI_FIRST_TOOL_NAMES\s*=\s*new Set<string>\(\[([\s\S]*?)\]\)/);
  if (!m) {
    errors.push("mcp/tools.ts must export AI_FIRST_TOOL_NAMES defining the canonical exposed MCP surface.");
  } else {
    const names = [...m[1].matchAll(/"(studio_[^"]+)"/g)].map((x) => x[1]);
    if (names.length > 16) {
      errors.push(
        `MCP tool bloat: AI_FIRST_TOOL_NAMES exposes ${names.length} tools (limit: 16). Consolidate into an existing tool or put batch workflows in scripts/.`
      );
    }
    if (txt.includes("VIDEO_STUDIO_LEGACY_MCP")) {
      errors.push("Remove VIDEO_STUDIO_LEGACY_MCP flag from mcp/tools.ts; keep only the canonical tool surface.");
    }
  }
}

// 6. Proxy-safety & rawDayFolder invariants in fast_renderer.py & discoveryEngine.ts
const rendererPath = path.join(ROOT, "python", "fast_renderer.py");
if (fs.existsSync(rendererPath)) {
  const rtxt = fs.readFileSync(rendererPath, "utf8");
  if (!rtxt.includes("def resolve_true_master_source") || !rtxt.includes("def resolve_proxy_safe_finishing")) {
    errors.push("python/fast_renderer.py is missing required invariant guards (resolve_true_master_source / resolve_proxy_safe_finishing).");
  }
}

// 7. New God-File Guard (>700 LOC fails on any NEW file not in grandfathered refactor list)
const GRANDFATHERED_LARGE = new Set([
  "mcp/tools.ts",
  "python/audio_engine.py",
  "python/clip_scanner.py",
  "python/conform_engine.py",
  "python/dailies_builder.py",
  "python/fast_renderer.py",
  "python/optical_film.py",
  "python/otio_export.py",
  "python/ref_analyzer.py",
  "server/compiler/narrativeCompiler.ts",
  "server/discoveryEngine.ts",
  "server/index.ts",
  "server/projectStore.ts",
  "server/remotionRenderer.ts",
  "shared/ops.ts",
  "shared/schema.ts",
  "src/remotion/EpisodeComposition.tsx",
  "src/remotion/components/DepthMaskedLayer.tsx",
  "src/state/useStudioStore.ts",
  "src/workspaces/batch/BatchFactoryWorkspace.tsx",
  "src/workspaces/editor/AudioInspectorSection.tsx",
  "src/workspaces/editor/InspectorPanel.tsx",
  "src/workspaces/editor/TimelinePanel.tsx",
  "src/workspaces/finish/FinishColorWorkspace.tsx",
]);

for (const dir of ["src", "server", "shared", "python", "mcp"]) {
  for (const file of walkFiles(path.join(ROOT, dir), [".ts", ".tsx", ".py"])) {
    const rel = path.relative(ROOT, file);
    if (rel.includes("__tests__")) continue;
    const loc = fs.readFileSync(file, "utf8").split("\n").length;
    if (loc > 700 && !GRANDFATHERED_LARGE.has(rel)) {
      errors.push(
        `God-file guard: ${rel} has ${loc} LOC (new-file cap: 700). Split into cohesive module files under server/routes/, src/workspaces/, or python/ helpers.`
      );
    } else if (loc > 1000 && GRANDFATHERED_LARGE.has(rel)) {
      warnings.push(`Refactor target (${loc} LOC): ${rel}`);
    }
  }
}

// 8. Public-Repo Hygiene: forbid hardcoded personal home directories (/Users/<name>/) in tracked source/docs
const scanRoots = ["src", "server", "shared", "python", "mcp", "scripts", "agent-docs"];
const scanFiles = [
  ...scanRoots.flatMap((d) => walkFiles(path.join(ROOT, d), [".ts", ".tsx", ".py", ".md", ".json", ".mjs"])),
  ...["AGENTS.md", "ARCHITECTURE.md", "README.md", "mcp-config.snippet.json", ".env.example"]
    .map((f) => path.join(ROOT, f))
    .filter((f) => fs.existsSync(f)),
];
for (const file of scanFiles) {
  const rel = path.relative(ROOT, file);
  if (rel === "scripts/arch-lint.mjs") continue;
  const txt = fs.readFileSync(file, "utf8");
  if (/\/Users\/[A-Za-z0-9._-]+\//.test(txt)) {
    errors.push(
      `Public-repo leak in ${rel}: hardcoded /Users/<name>/ path detected. Read from server/config.ts, python/common.py, or .env instead.`
    );
  }
}

if (warnings.length > 0) {
  console.log(`[arch-lint] ${warnings.length} grandfathered large file(s) tracked for gradual splitting:`);
  for (const w of warnings) console.log(`  - ${w}`);
}

if (errors.length > 0) {
  console.error(`\n[arch-lint] FAILED with ${errors.length} architecture violation(s):`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}

console.log("[arch-lint] PASS — AGENTS.md budget, layer boundaries, MCP cap, and invariants verified.");
