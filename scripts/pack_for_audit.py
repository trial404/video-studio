#!/usr/bin/env python3
"""
Repeatable AI Studio Audit Packer for Video Studio.

Generates gitignored plain-text bundles under `exports/audit/`:
  - video_studio_core.txt     (all active source + active docs, excluding .agents/archives/legacy/lockfile)
  - video_studio_engine.txt   (server/, shared/, mcp/, python/, scripts/, root configs, AI_FIRST_ROADMAP)
  - video_studio_ui.txt       (src/)
  - latest_change_packet.md   (git log + git diff <base>..HEAD + full contents of modified/added files)
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path
from typing import Iterable, List, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent

EXCLUDED_PREFIXES = (
    ".agents/",
    "docs/archive/",
    "docs/ai-studio-context/",
    "python/legacy_archived/",
)
EXCLUDED_FILES = {
    "package-lock.json",
}
BINARY_EXTS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".ico",
    ".woff",
    ".woff2",
    ".ttf",
    ".mp4",
    ".mov",
    ".wav",
    ".mp3",
    ".pyc",
    ".onnx",
}


def run_git(args: List[str]) -> str:
    proc = subprocess.run(
        ["git", "-C", str(REPO_ROOT), *args],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return ""
    return proc.stdout


def is_excluded(relpath: str) -> bool:
    norm = relpath.replace("\\", "/")
    if norm in EXCLUDED_FILES:
        return True
    if any(norm.startswith(p) for p in EXCLUDED_PREFIXES):
        return True
    ext = Path(norm).suffix.lower()
    if ext in BINARY_EXTS:
        return True
    return False


def list_active_tracked_files() -> List[str]:
    raw = run_git(["ls-files"])
    out: List[str] = []
    for line in raw.splitlines():
        rel = line.strip()
        if not rel or is_excluded(rel):
            continue
        p = REPO_ROOT / rel
        if p.is_file():
            out.append(rel)
    return sorted(out)


def is_engine_file(rel: str) -> bool:
    if rel.startswith(("server/", "shared/", "mcp/", "python/", "scripts/")):
        return True
    if rel == "docs/AI_FIRST_ROADMAP.md":
        return True
    if "/" not in rel:
        return True
    return False


def read_text_safe(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return path.read_text(encoding="latin-1", errors="replace")


def write_bundle(out_path: Path, title: str, files: List[str], head_sha: str) -> Tuple[Path, int, int]:
    chunks: List[str] = []
    total_src_bytes = 0
    for rel in files:
        p = REPO_ROOT / rel
        if not p.is_file():
            continue
        txt = read_text_safe(p)
        total_src_bytes += len(txt.encode("utf-8"))
        chunks.append(f"\n=== FILE: {rel} ===\n{txt}")
        if not txt.endswith("\n"):
            chunks.append("\n")

    tree_lines = "\n".join(f"  - {f}" for f in files)
    header = (
        f"# {title}\n"
        f"# HEAD: {head_sha}\n"
        f"# Files: {len(files)}\n"
        f"# Source bytes: {total_src_bytes:,} (~{total_src_bytes // 4:,} est. tokens)\n"
        f"#\n"
        f"# Directory Tree:\n"
        f"{tree_lines}\n"
        f"{'=' * 72}\n"
    )
    payload = header + "".join(chunks)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(payload, encoding="utf-8")
    sz = out_path.stat().st_size
    return out_path, sz, sz // 4


def write_change_packet(out_path: Path, base_rev: str, head_sha: str) -> Tuple[Path, int, int]:
    # Validate base_rev; fallback to HEAD~1 or empty tree if repo has 1 commit
    resolved_base = run_git(["rev-parse", "--verify", base_rev]).strip()
    if not resolved_base:
        resolved_base = run_git(["rev-parse", "--verify", "HEAD~1"]).strip()
    range_spec = f"{base_rev}..HEAD" if resolved_base else "HEAD"

    log_out = run_git(["log", "-10", "--oneline"]).strip()
    if resolved_base:
        diff_stat = run_git(["diff", "--stat", range_spec]).strip()
        diff_full = run_git(["diff", range_spec, "--", ".", ":(exclude)package-lock.json", ":(exclude).agents/**"]).strip()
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
    parser = argparse.ArgumentParser(description="Pack Video Studio active source & git diff for AI Studio audits.")
    parser.add_argument("--base", default="HEAD~1", help="Base git revision for latest_change_packet.md (default: HEAD~1)")
    parser.add_argument("--out-dir", default="exports/audit", help="Output directory relative to repo root")
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    if not out_dir.is_absolute():
        out_dir = REPO_ROOT / out_dir

    head_sha = run_git(["rev-parse", "--short", "HEAD"]).strip() or "unknown"
    active_files = list_active_tracked_files()
    engine_files = [f for f in active_files if is_engine_file(f)]
    ui_files = [f for f in active_files if f.startswith("src/")]

    results = [
        write_bundle(out_dir / "video_studio_core.txt", "Video Studio — Core Active Codebase", active_files, head_sha),
        write_bundle(out_dir / "video_studio_engine.txt", "Video Studio — Engine & Backend", engine_files, head_sha),
        write_bundle(out_dir / "video_studio_ui.txt", "Video Studio — Frontend UI (src/)", ui_files, head_sha),
        write_change_packet(out_dir / "latest_change_packet.md", args.base, head_sha),
    ]

    print(f"Packed audit bundles at HEAD {head_sha} (base={args.base}):")
    print(f"{'File':<36} {'Size (KB)':>10} {'Est. Tokens':>14}")
    print("-" * 64)
    for p, sz, toks in results:
        rel = p.relative_to(REPO_ROOT) if str(p).startswith(str(REPO_ROOT)) else p
        print(f"{str(rel):<36} {sz / 1024:>10.1f} {toks:>14,}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
