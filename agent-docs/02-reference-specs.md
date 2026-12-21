# Subsystem 02 — Reference Specs & Audio/SFX Contracts

Read this file when working on the Reference Vault, human Reference Review Passes, cut-grid extraction, or clean music/SFX sourcing.

## Responsibility
Store repeatable, **human-verified** editing templates (`ReferenceCard` / `ReferenceSpec`) and clean audio asset contracts so Subsystem 03 (`ai-caster`) never guesses what makes a reference work or rips dirty mic audio from screen recordings.

## Primary Files
- **Contract:** `shared/refSchema.ts` (`ReferenceCardSchema`, `ReferenceIndexSchema`, `ReferenceSlotSpecSchema`)
- **Analyzer:** `python/ref_analyzer.py` + `python/native_reference.py` (measures exact cut timestamps, ASL, beat grid, aspect ratio, and generates `excerpt_proxy.mp4`)
- **UI:** `src/workspaces/references/ReferenceVaultWorkspace.tsx`, `CraftCardDetail.tsx`, `Blueprint.tsx`
- **Storage:** `<VIDEO_STUDIO_REFS_ROOT>/cards/<refId>/`

## Human Reference Review Contract (How Templates Become Repeatable)
Automated shot detection (`ref_analyzer.py`) only measures **timing & geometry** (cut timestamps, duration, aspect ratio). Editorial intent must be locked by a **Human Reference Review Pass** stored on each reference card:
1. **Intent & Pillar Fit:** Why this edit works and which domains it serves (`outdoor`, `fitness`, `reflection`, `explainer`).
2. **Unifying Visual Law:** Transferable camera/composition law (e.g., *monumental scale + horizon band + smooth glide*) — never literal surface nouns (*"match waterfall with waterfall"*).
3. **Allowable Substitutions:** Explicit fallback rules for unplanned solo phone footage (no drone → high overlook + gentle pan; no tripod → rock-braced static hold).
4. **Hard Disqualifiers:** Explicit bans per template (e.g., *no eating/chewing clips, no ground-walk accidental shots, no talking selfies in pure scenic montages*).
5. **Living Slot Critique Notes:** Flagged slots in Tab 1/Tab 2 feed back into slot guidance so templates improve permanently over time.

## Audio & SFX Contract (Never Rip Dirty Screen-Recorded Mic Audio)
Every reference template must declare one explicit audio mode:
1. **`platform_native_audio`**: Cut strictly to the reference's **beat/cut timestamps**; export clean video (with optional subtle ambient SFX) and attach the official clean track natively in Instagram/TikTok.
2. **`clean_local_track`**: Use a clean, licensed, or generated local `.wav`/`.mp3` matched to the tempo/mood.
3. **`voice_plus_bed`**: Whisper-cleaned live speech / VO (`-14 LUFS`) + ducked music bed + curated real-world SFX/ambience.

### Clean SFX & Ambience Sourcing
- Prefer real recorded foley/ambience over synthesized tones:
  - **`openverse.org`** — CC0 / CC-BY real-world ambience and sound effects.
  - **`earshot.to`** — structured agent-searchable sound design catalog.
  - Curated local library in `<VIDEO_STUDIO_MEDIA_ROOT>/audio/` (listen before committing; never force mismatched local tracks).
