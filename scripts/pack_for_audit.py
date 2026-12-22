#!/usr/bin/env python3
"""
Two-Way AI Studio <-> Antigravity Audit & Exchange Packer (`npm run audit:pack`).

Builds a gitignored workflow exchange directory under `exports/ai-studio-exchange/`:
  outbox/
    00_AI_STUDIO_SYSTEM_PROMPT.md  — Kickoff prompt for AI Studio (Auditor / Architect)
    01_pipeline_audit_packet.txt   — Focused ~120K-token packet (Indexing + State + Batch Factory + real samples; NO UI/Remotion/Color noise)
    02_latest_change_packet.md     — Incremental ~5K-15K-token diff + live arch-lint status after each Antigravity change
    03_overview_only.txt           — Lightweight ~36K-token architecture + contracts overview
  inbox/
    README_INBOX.md                — Drop zone for AI Studio directional change specs -> Antigravity implementation
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "python"))
from common import HRP_PROXIES_DIR, REFERENCE_VAULT_DIR  # noqa: E402

EXCLUDED_PREFIXES = (
    ".agents/",
    "docs/archive/",
    "docs/ai-studio-context/",
    "python/legacy_archived/",
)
EXCLUDED_FILES = {"package-lock.json"}
BINARY_EXTS = {
    ".png", ".jpg", ".jpeg", ".gif", ".ico", ".woff", ".woff2",
    ".ttf", ".mp4", ".mov", ".wav", ".mp3", ".pyc", ".onnx",
}

PIPELINE_FILES = [
    "AGENTS.md",
    "ARCHITECTURE.md",
    "agent-docs/01-media-indexer.md",
    "agent-docs/02-reference-specs.md",
    "agent-docs/03-ai-caster.md",
    "shared/clipIndexSchema.ts",
    "shared/refSchema.ts",
    "shared/dayAuditSchema.ts",
    "shared/editIrSchema.ts",
    "shared/proposalId.ts",
    "python/clip_heuristics.py",
    "python/clip_scanner.py",
    "python/dailies_builder.py",
    "server/indexOrchestrator.ts",
    "server/dayAuditStore.ts",
    "server/routes/discoveryRoutes.ts",
    "server/projectStore.ts",
    "server/proposalSyncService.ts",
    "server/discoveryEngine.ts",
    "server/compiler/narrativeCompiler.ts",
    "server/compiler/yapMinerCompiler.ts",
    "server/compiler/refTemplateMatcher.ts",
    "server/compiler/preFlightGate.ts",
]

OVERVIEW_FILES = [
    "AGENTS.md",
    "ARCHITECTURE.md",
    "README.md",
    "package.json",
    "agent-docs/01-media-indexer.md",
    "agent-docs/02-reference-specs.md",
    "agent-docs/03-ai-caster.md",
    "agent-docs/04-studio-ui.md",
    "agent-docs/05-render-finish.md",
]

CURRENT_BOTTLENECKS_BLOCK = """## Current Observed Pain Points & Runtime Numbers
- **Workflow split:** AI Studio = Architect & Auditor (root-cause diagnosis + impact review); Antigravity = Implementer (`npm run check`, edits, tests, renders).
- **Hardware & constraints:** Solo personal-use tool on macOS Apple Silicon + external USB SSD (`VIDEO_STUDIO_RAW_ROOT`). Zero paid cloud hosting/SaaS infra. Browser UI is a thin steering surface (Tab 1 Review -> Tab 2 Swap/Slip -> Tab 3 Grade); headless backend + AI chats handle heavy lifting (indexing, casting, post-grade SAM2 masking/cutout VFX).
- **Content scale & budget:** ~1,840 HRP trail clips across 23 days + 67-300 gym/workout clips + future curiosity/explainer lanes. Cloud tagging budget ~$40 on `gemini-4-hydrogen` (Batch/Flex API).
- **Measured bottlenecks to audit:**
  1. **Indexing speed & Dailies bloat:** Local M1 scan took `11.3 min` on 80 clips (`oct 9`); generated Dailies totaled `26.7 min` across 571 sub-atoms (too verbose for cheap 1-pass multimodal casting).
  2. **Poor starting-point reel casting in Batch Factory:** Suggested/cast clips frequently miss visual intent (e.g., accidental ground-filming clip `IMG_6860` scored `77.9`, repetitive slots, low fit) forcing manual swaps on most slots.
  3. **State carry-through drift:** Tab 1 (`day_audit.json`) and Tab 2 (`project.json`) are not unified around a single deterministic project ID; `Open in Editor` spawns new project folders instead of reusing/syncing state cleanly.
  4. **Unfinished Yap & Story outputs:** `yapMinerCompiler.ts` emits bare spliced video+live audio without `S1_SUBS` word subtitles, `V3_TITLES`, ducked `A3_MUSIC`, `A4_SFX` ambience, or B-roll cutaways.
  5. **Audio source hygiene:** Reference reels must stop ripping dirty mic-bleed audio from screen recordings (move to `platform_native_audio` / `clean_local_track` / `voice_plus_bed` + clean SFX).
"""

AI_STUDIO_SYSTEM_PROMPT = """# Role: Senior Software Architect & Pipeline Auditor (Video Studio)

You are auditing **Video Studio**, a local-first Apple Silicon Content Factory & 3-Tab NLE.
- **Your job:** Deep root-cause architecture audit, concrete design specs, and regression/impact review of diffs.
- **Antigravity's job:** Direct code implementation, running `npm run check` (`tsc` + `arch-lint` + `vitest`), and packing the next `02_latest_change_packet.md` for you to review.

## Non-Negotiable Constraints (Do NOT Violate)
1. **100% local macOS Apple Silicon workstation** + external USB SSD for full-res originals. Never suggest cloud databases, Docker clusters, AWS/Supabase hosting, or manual GUI VFX editors.
2. **UI/UX is mostly fine — stay focused on the 3 broken core pipelines:**
   - **Indexing:** `clip_scanner.py` + `dailies_builder.py` + `indexOrchestrator.ts` -> future cross-day/cross-domain SQLite Media Brain.
   - **State & Workflow Carry-Through:** `dayAuditStore.ts` + `discoveryRoutes.ts` + `projectStore.ts` (Tab 1 <-> Tab 2 single source of truth).
   - **Batch Factory Starting-Point Generation:** `discoveryEngine.ts` + `server/compiler/*` (actually usable first-pass Reels, Yaps with subs/music/SFX, and Day Recaps).
3. **Domain-agnostic:** Must work cleanly across `outdoor`, `fitness`, `reflection`, and `explainer` footage.
4. **Hard invariants:** Never grade/optical-filter proxies; master renders require full-res raw originals (`VIDEO_STUDIO_RAW_ROOT`); keep `AGENTS.md <= 6 KB` and exposed MCP tools `<= 16`; zero silent paid/Codex fallback.
5. **Models:** Use `gemini-4-hydrogen` (`thinking: "low"`, Batch/Flex) for bulk cloud media tagging — never suggest deprecated `gemini-2.5-flash`.

## How to Format Your Change Directives (For `exports/ai-studio-exchange/inbox/`)
Whenever we agree on a change for Antigravity to implement, output a self-contained Markdown spec with:
1. **Goal & Root Cause Fixed** (2-3 bullets, citing exact file/symbol names from the packet)
2. **Contract / Schema Changes** (exact Zod/TS/SQLite shapes, if any)
3. **Exact Implementation Steps & Code Snippets** (scoped to specific modules — respect `arch-lint` layer boundaries & `700 LOC` cap on new files)
4. **Verification Criteria** (exact Vitest cases / CLI commands / measurable before-vs-after numbers Antigravity must report back in `02_latest_change_packet.md`)

---

## Kickoff Request (Paste After Uploading `01_pipeline_audit_packet.txt`)
Read `01_pipeline_audit_packet.txt` (including the real sample `clip_index`, `ref.json`, and `day_audit.json` at the bottom).
Give me a blunt, senior-architect diagnosis of:
1. The top 3 structural root causes making **Indexing**, **Tab 1 <-> Tab 2 State Carry-Through**, and **Batch Factory Reel/Yap Starting Points** fail right now.
2. The highest-leverage, ordered refactor sequence (designed to scale to the next 20 features and across both hiking + workout/explainer domains without adding bloat).
3. Your first scoped Change Spec ready for me to save into `exports/ai-studio-exchange/inbox/` for Antigravity to implement.
"""

INBOX_README = """# AI Studio -> Antigravity Inbox

Save scoped implementation tickets from AI Studio here using the model-tier naming convention:
- `YYYY-MM-DD_NN_FAST_<topic>.md` — Cheap/fast model (`<= 3` files, strictly obey `Touch ONLY`, 2-strike stop rule).
- `YYYY-MM-DD_NN_STD_<topic>.md` — Strong coding model (multi-file state, concurrency, GPU/Python parity).

Execute each ticket in order with the `implement-ticket` skill and commit atomically after `npm run check` passes.
Run milestone-batched audit packing **once per milestone** (not after every commit):
`npm run audit:pack -- --base <milestone-start-sha>`

Upload the refreshed `exports/ai-studio-exchange/outbox/02_latest_change_packet.md` back to AI Studio for one combined milestone audit.
"""


def run_cmd(cmd: List[str]) -> str:
    proc = subprocess.run(cmd, cwd=str(REPO_ROOT), capture_output=True, text=True, check=False)
    return (proc.stdout or "") + (("\n" + proc.stderr) if proc.stderr and proc.returncode != 0 else "")


def run_git(args: List[str]) -> str:
    proc = subprocess.run(["git", "-C", str(REPO_ROOT), *args], capture_output=True, text=True, check=False)
    return proc.stdout if proc.returncode == 0 else ""


def is_excluded(relpath: str) -> bool:
    norm = relpath.replace("\\", "/")
    if norm in EXCLUDED_FILES:
        return True
    if any(norm.startswith(p) for p in EXCLUDED_PREFIXES):
        return True
    return Path(norm).suffix.lower() in BINARY_EXTS


def read_text_safe(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return path.read_text(encoding="latin-1", errors="replace")


def sanitize_personal_paths(text: str) -> str:
    text = re.sub(r"/Users/[A-Za-z0-9._-]+/Desktop/Personal-brand/media/hrp-proxies", "$VIDEO_STUDIO_PROXIES_ROOT", text)
    text = re.sub(r"/Users/[A-Za-z0-9._-]+/Desktop/Personal-brand/media/video/references", "$VIDEO_STUDIO_REFS_ROOT", text)
    text = re.sub(r"/Users/[A-Za-z0-9._-]+/Desktop/Personal-brand/media", "$VIDEO_STUDIO_MEDIA_ROOT", text)
    text = re.sub(r"/Users/[A-Za-z0-9._-]+/dev/video-studio", "$REPO_ROOT", text)
    text = re.sub(r"/Users/[A-Za-z0-9._-]+/", "$HOME/", text)
    text = text.replace("/Volumes/WDBlack 1tb/hrp/videos", "$VIDEO_STUDIO_RAW_ROOT")
    text = text.replace("/Volumes/WDBlack 1tb/hrp", "$VIDEO_STUDIO_RAW_VOLUME")
    text = text.replace("/Volumes/ORICO/hrp/videos", "$VIDEO_STUDIO_RAW_ROOT")
    text = text.replace("/Volumes/ORICO/hrp", "$VIDEO_STUDIO_RAW_VOLUME")
    return text


def build_sample_evidence_section() -> str:
    blocks: List[str] = ["\n# REAL SANITIZED SAMPLE DATA (Trail + Gym Workout + Reference + DayAudit)\n"]

    # 1. Sample 3 real clips from _trial_10clips/cache/clip_index.json
    trial_idx = HRP_PROXIES_DIR / "_trial_10clips" / "cache" / "clip_index.json"
    if trial_idx.is_file():
        try:
            raw = json.loads(trial_idx.read_text(encoding="utf-8"))
            assets: Dict[str, Any] = raw.get("assets") or {}
            picks = [k for k in ("IMG_6853", "IMG_6778", "IMG_0025") if k in assets]
            if not picks:
                picks = list(assets.keys())[:3]
            trimmed_assets: Dict[str, Any] = {}
            for k in picks:
                a = dict(assets[k])
                # Keep representative shots & transcript words without giant arrays
                if isinstance(a.get("cleanShots"), list):
                    a["cleanShots"] = a["cleanShots"][:4]
                if isinstance(a.get("transcriptWords"), list):
                    a["transcriptWords"] = a["transcriptWords"][:20]
                trimmed_assets[k] = a
            sample_idx = {
                "schemaVersion": raw.get("schemaVersion"),
                "dayFolder": raw.get("dayFolder"),
                "stageACompletedAt": raw.get("stageACompletedAt"),
                "totalAssetsInTrial": len(assets),
                "sampleAssetKeys": picks,
                "assets": trimmed_assets,
            }
            txt = sanitize_personal_paths(json.dumps(sample_idx, indent=2))
            blocks.append(
                "\n=== SAMPLE 1: Real Phase-1 clip_index.json (3 clips: trail scenic, trail mixed speech+scenic, gym workout) ===\n"
                + txt + "\n"
            )
        except Exception as exc:
            blocks.append(f"\n(Skipped sample clip_index.json: {exc})\n")

    # 2. Sample Reference Blueprint (trimmed to editorial blueprint + first 8 shots)
    ref_json = REFERENCE_VAULT_DIR / "cards" / "ref-20261217-02-nature" / "ref.json"
    if ref_json.is_file():
        try:
            raw_ref = json.loads(ref_json.read_text(encoding="utf-8"))
            trimmed_ref = {
                k: v for k, v in raw_ref.items()
                if k not in ("frameMetrics", "opticalFlowSeries", "audioPeaks", "rawBeats")
            }
            if isinstance(trimmed_ref.get("shots"), list):
                trimmed_ref["shots"] = trimmed_ref["shots"][:8]
                trimmed_ref["_shotsNote"] = f"Showing first 8 of {len(raw_ref.get('shots') or [])} shots"
            txt = sanitize_personal_paths(json.dumps(trimmed_ref, indent=2))
            if len(txt) > 14000:
                txt = txt[:14000] + "\n... (truncated for audit brevity)\n"
            blocks.append("\n=== SAMPLE 2: Real Reference Card JSON (ref-20261217-02-nature) ===\n" + txt + "\n")
        except Exception as exc:
            blocks.append(f"\n(Skipped sample ref.json: {exc})\n")

    # 3. Sample Phase-2 day_audit.json (oct 9)
    oct9_audit = HRP_PROXIES_DIR / "oct 9" / "cache" / "day_audit.json"
    if oct9_audit.is_file():
        try:
            txt = sanitize_personal_paths(oct9_audit.read_text(encoding="utf-8"))
            if len(txt) > 16000:
                txt = txt[:16000] + "\n... (truncated)\n"
            blocks.append("\n=== SAMPLE 3: Real Phase-2 day_audit.json (oct 9) ===\n" + txt + "\n")
        except Exception as exc:
            blocks.append(f"\n(Skipped sample day_audit.json: {exc})\n")

    return "".join(blocks)


def write_packet(
    out_path: Path,
    title: str,
    files: List[str],
    head_sha: str,
    extra_preamble: str = "",
    extra_epilogue: str = "",
) -> Tuple[Path, int, int]:
    chunks: List[str] = []
    present_files: List[str] = []
    total_src_bytes = 0
    for rel in files:
        p = REPO_ROOT / rel
        if not p.is_file():
            continue
        present_files.append(rel)
        txt = read_text_safe(p)
        total_src_bytes += len(txt.encode("utf-8"))
        chunks.append(f"\n=== FILE: {rel} ===\n{txt}")
        if not txt.endswith("\n"):
            chunks.append("\n")

    tree_lines = "\n".join(f"  - {f}" for f in present_files)
    header = (
        f"# {title}\n"
        f"# HEAD: {head_sha}\n"
        f"# Files included: {len(present_files)}\n"
        f"#\n"
        f"# Included Files:\n"
        f"{tree_lines}\n"
        f"{'=' * 72}\n\n"
    )
    payload = header + extra_preamble + "".join(chunks) + extra_epilogue
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(payload, encoding="utf-8")
    sz = out_path.stat().st_size
    return out_path, sz, sz // 4


def write_change_packet(out_path: Path, base_rev: str, head_sha: str, arch_lint_out: str) -> Tuple[Path, int, int]:
    resolved_base = run_git(["rev-parse", "--verify", base_rev]).strip()
    if not resolved_base:
        resolved_base = run_git(["rev-parse", "--verify", "HEAD~1"]).strip()
    range_spec = f"{base_rev}..HEAD" if resolved_base else "HEAD"

    log_out = run_git(["log", "-10", "--oneline"]).strip()
    head_body = run_git(["log", "-1", "--pretty=%B"]).strip()
    if resolved_base:
        diff_stat = run_git(["diff", "--stat", range_spec]).strip()
        diff_full = run_git(["diff", range_spec, "--", ".", ":(exclude)package-lock.json"]).strip()
        changed_raw = run_git(["diff", "--name-only", range_spec]).splitlines()
    else:
        diff_stat = "(initial commit)"
        diff_full = run_git(["show", "--stat", "HEAD"]).strip()
        changed_raw = run_git(["ls-files"]).splitlines()

    changed_files = [
        f.strip()
        for f in changed_raw
        if f.strip() and not is_excluded(f.strip()) and (REPO_ROOT / f.strip()).is_file()
    ]

    parts: List[str] = [
        f"# Video Studio Change Packet (`{range_spec}`)\n",
        f"- **HEAD:** `{head_sha}`\n",
        f"- **Base:** `{base_rev}` (`{resolved_base[:7] if resolved_base else 'none'}`)\n",
        f"- **Changed active files ({len(changed_files)}):**\n",
    ]
    for f in changed_files:
        parts.append(f"  - `{f}`\n")

    if head_body:
        parts.append("\n## Latest Commit & Verification Report\n```text\n" + head_body + "\n```\n")
    parts.append("\n## Live `arch-lint` Status\n```text\n" + arch_lint_out.strip() + "\n```\n")
    parts.append("\n## Recent Commits\n```text\n" + (log_out or "(none)") + "\n```\n")
    parts.append("\n## Diff Summary\n```text\n" + (diff_stat or "(no diff)") + "\n```\n")
    parts.append("\n## Unified Diff\n```diff\n" + (diff_full or "(no diff)") + "\n```\n")
    parts.append("\n## Full Contents of Modified / Added Files\n")

    for rel in changed_files:
        txt = read_text_safe(REPO_ROOT / rel)
        parts.append(f"\n=== FILE: {rel} ===\n{txt}")
        if not txt.endswith("\n"):
            parts.append("\n")

    payload = "".join(parts)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(payload, encoding="utf-8")
    sz = out_path.stat().st_size
    return out_path, sz, sz // 4


def main() -> int:
    parser = argparse.ArgumentParser(description="Build 2-way AI Studio <-> Antigravity exchange packets.")
    parser.add_argument("--base", default="HEAD~1", help="Base git revision for 02_latest_change_packet.md (default: HEAD~1)")
    parser.add_argument("--out-dir", default="exports/ai-studio-exchange", help="Exchange root relative to repo root")
    args = parser.parse_args()

    exchange_root = Path(args.out_dir)
    if not exchange_root.is_absolute():
        exchange_root = REPO_ROOT / exchange_root
    outbox = exchange_root / "outbox"
    inbox = exchange_root / "inbox"
    outbox.mkdir(parents=True, exist_ok=True)
    inbox.mkdir(parents=True, exist_ok=True)

    head_sha = run_git(["rev-parse", "--short", "HEAD"]).strip() or "unknown"
    arch_lint_out = run_cmd(["node", "scripts/arch-lint.mjs"])
    all_tracked = [f.strip() for f in run_git(["ls-files"]).splitlines() if f.strip() and not is_excluded(f.strip())]
    shared_contracts = [f for f in all_tracked if f.startswith("shared/") and f.endswith(".ts") and "__tests__" not in f]

    preamble = (
        CURRENT_BOTTLENECKS_BLOCK
        + "\n## Live `npm run arch:lint` Hotspot & Coupling Report\n```text\n"
        + arch_lint_out.strip()
        + "\n```\n\n## Full Active Repository File Tree (`git ls-files`)\n```text\n"
        + "\n".join(all_tracked)
        + "\n```\n"
    )
    sample_epilogue = build_sample_evidence_section()

    prompt_path = outbox / "00_AI_STUDIO_SYSTEM_PROMPT.md"
    prompt_path.write_text(AI_STUDIO_SYSTEM_PROMPT, encoding="utf-8")
    inbox_readme_path = inbox / "README_INBOX.md"
    if not inbox_readme_path.exists():
        inbox_readme_path.write_text(INBOX_README, encoding="utf-8")

    results = [
        (prompt_path, prompt_path.stat().st_size, prompt_path.stat().st_size // 4),
        write_packet(
            outbox / "01_pipeline_audit_packet.txt",
            "Video Studio — Focused Pipeline Audit Packet (Indexing + State + Batch Factory + Real Samples)",
            PIPELINE_FILES,
            head_sha,
            extra_preamble=preamble,
            extra_epilogue=sample_epilogue,
        ),
        write_change_packet(outbox / "02_latest_change_packet.md", args.base, head_sha, arch_lint_out),
        write_packet(
            outbox / "03_overview_only.txt",
            "Video Studio — Architecture & Contracts Overview",
            OVERVIEW_FILES + shared_contracts,
            head_sha,
            extra_preamble=preamble,
        ),
    ]

    print(f"AI Studio Exchange ready at HEAD {head_sha} (base={args.base}):")
    print(f"{'File':<58} {'Size (KB)':>10} {'Est. Tokens':>14}")
    print("-" * 86)
    for p, sz, toks in results:
        rel = p.relative_to(REPO_ROOT) if str(p).startswith(str(REPO_ROOT)) else p
        print(f"{str(rel):<58} {sz / 1024:>10.1f} {toks:>14,}")
    print(f"\nInbox drop folder ready: {inbox}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
