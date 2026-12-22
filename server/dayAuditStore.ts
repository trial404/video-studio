import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DayAuditSchema,
  RefSlotVerificationSchema,
  TokenLedgerSchema,
  computeLiveQuotesHash,
  computeRefSlotsHash,
  findDuplicateStoryTheme,
  lintSpokenVoScript,
  type DayAudit,
  type ShippedStoryTheme,
  type TokenLedger,
  type TokenLedgerEntry,
} from "../shared/dayAuditSchema";
import { scanShippedStoryThemes } from "./shippedThemes";

function atomicWriteJson(targetPath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmp, targetPath);
}

export function handoffReportPathFor(dir: string): string {
  return path.join(dir, "cache", "handoff_report.json");
}

export function dayAuditPathFor(dir: string): string {
  return path.join(dir, "cache", "day_audit.json");
}

export function dayMemoryPathFor(dir: string): string {
  return path.join(dir, "cache", "day_memory.md");
}

export function readDayMemory(dir: string): string {
  const p = dayMemoryPathFor(dir);
  if (!fs.existsSync(p)) return "";
  try {
    return fs.readFileSync(p, "utf-8");
  } catch {
    return "";
  }
}

export function writeDayMemory(dir: string, text: string): string {
  const p = dayMemoryPathFor(dir);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const cleaned = String(text ?? "").replace(/\r\n/g, "\n");
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, cleaned, "utf-8");
  fs.renameSync(tmp, p);
  return cleaned;
}

export function tokenLedgerPathFor(dir: string): string {
  return path.join(dir, "cache", "token_ledger.json");
}

export function dailiesManifestPathFor(dir: string): string {
  return path.join(dir, "cache", "dailies", "dailies_manifest.json");
}

export function readHandoffReport(dir: string): Record<string, unknown> | null {
  const p = handoffReportPathFor(dir);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function readDailiesManifest(dir: string): Record<string, unknown> | null {
  const p = dailiesManifestPathFor(dir);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function readDayAudit(dir: string): DayAudit | null {
  const p = dayAuditPathFor(dir);
  if (!fs.existsSync(p)) return null;
  try {
    return DayAuditSchema.parse(JSON.parse(fs.readFileSync(p, "utf-8")));
  } catch {
    return null;
  }
}

export function readTokenLedger(dir: string): TokenLedger {
  const p = tokenLedgerPathFor(dir);
  if (fs.existsSync(p)) {
    try {
      return TokenLedgerSchema.parse(JSON.parse(fs.readFileSync(p, "utf-8")));
    } catch {
      // fall through to clean empty ledger
    }
  }
  return TokenLedgerSchema.parse({
    schemaVersion: 1,
    dayFolder: dir,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    localPrepRuns: 0,
    entries: [],
  });
}

export function appendTokenLedgerEntry(
  dir: string,
  entry: Omit<TokenLedgerEntry, "id" | "timestamp">
): TokenLedger {
  const ledger = readTokenLedger(dir);
  const fullEntry: TokenLedgerEntry = {
    ...entry,
    id: `led_${randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
  };
  ledger.entries.push(fullEntry);
  if (ledger.entries.length > 100) {
    ledger.entries = ledger.entries.slice(-100);
  }
  ledger.totalInputTokens = ledger.entries.reduce((s, e) => s + e.inputTokens, 0);
  ledger.totalOutputTokens = ledger.entries.reduce((s, e) => s + e.outputTokens, 0);
  ledger.localPrepRuns = ledger.entries.filter((e) => e.phase === "local_m1_prep").length;
  atomicWriteJson(tokenLedgerPathFor(dir), ledger);
  return ledger;
}

export function writeDayAudit(
  dir: string,
  rawAudit: unknown,
  opts?: {
    recordLedger?: boolean;
    requireSlotVerification?: boolean;
    checkStoryQuality?: boolean;
    shippedThemesOverride?: ShippedStoryTheme[];
  }
): { audit: DayAudit; ledger: TokenLedger } {
  const parsed = DayAuditSchema.parse({
    ...(rawAudit as Record<string, unknown>),
    dayFolder: dir,
    auditedAt: (rawAudit as Record<string, unknown>)?.auditedAt || new Date().toISOString(),
  });

  if (opts?.requireSlotVerification === true || opts?.checkStoryQuality === true) {
    const shippedThemes = opts?.shippedThemesOverride ?? scanShippedStoryThemes({ excludeDayDir: dir });
    for (const st of parsed.emergentStories) {
      if (st.formatHint !== "music_visual" && (st.draftOutlineOrScript || "").trim().length >= 40) {
        const voIssues = lintSpokenVoScript(st.draftOutlineOrScript);
        if (voIssues.length > 0) {
          throw new Error(
            `VO_SLOP_REJECTED: Story "${st.conceptId}" failed spoken-VO quality check (${voIssues.join("; ")}). Ground spoken drafts on agent-docs/spoken_vo_anchors.md (Day 2 & Day 3 steered VOs) with 0 em-dashes and zero AI contrast aphorisms.`
          );
        }
      }
      const dup = findDuplicateStoryTheme(st, shippedThemes);
      if (dup) {
        throw new Error(
          `DUPLICATE_STORY_THEME: Story "${st.conceptId}" ("${st.title}") overlaps already-shipped theme "${dup.theme.title}" (${dup.theme.daySlug}/${dup.theme.projectId}) on [${dup.matchedKeywords.join(", ")}]. Pitch a fresh angle for this day.`
        );
      }
    }
  }

  if (opts?.requireSlotVerification === true) {
    const clipIdxPath = path.join(dir, "cache", "clip_index.json");
    if (fs.existsSync(clipIdxPath)) {
      let clipIdxStageB = false;
      try {
        const rawIdx = JSON.parse(fs.readFileSync(clipIdxPath, "utf-8")) as { stageBCommitted?: boolean };
        clipIdxStageB = Boolean(rawIdx.stageBCommitted);
      } catch {
        clipIdxStageB = false;
      }
      if (!clipIdxStageB) {
        throw new Error(
          `STAGE_B_GRID_AUDIT_REQUIRED: ${dir} has clip_index.json with stageBCommitted=false (full-clip AI visual grid audit not committed). Audit 100% of cache/grids/*.jpg via batched subagents and commit via studio_commit_media_index before calling studio_commit_day_audit.`
        );
      }
    }

    const verifyDir = path.join(dir, "cache", "audit_verify");
    for (const rec of parsed.refRecommendations) {
      if ((!rec.recommended && !rec.partialCast) || !rec.slotOverrides || rec.slotOverrides.length === 0) continue;
      const expectedHash = computeRefSlotsHash(rec.refId, rec.slotOverrides);
      const verifyPath = path.join(verifyDir, `${rec.refId}_verify.json`);
      if (!fs.existsSync(verifyPath)) {
        throw new Error(
          `SLOT_VERIFICATION_REQUIRED: Reference "${rec.refId}" slotOverrides (hash ${expectedHash}) lack a verification artifact at cache/audit_verify/${rec.refId}_verify.json. Run python/verify_audit_slots.py verify and visually inspect ${rec.refId}_verify.jpg before committing day_audit.json.`
        );
      }
      let verifyJson: Record<string, unknown>;
      try {
        verifyJson = JSON.parse(fs.readFileSync(verifyPath, "utf-8")) as Record<string, unknown>;
      } catch {
        throw new Error(`SLOT_VERIFICATION_REQUIRED: Invalid JSON in ${verifyPath}.`);
      }
      const stripPath = String(verifyJson.stripPath ?? "");
      if (
        verifyJson.slotsHash !== expectedHash ||
        verifyJson.physicsPass !== true ||
        !stripPath ||
        !fs.existsSync(stripPath)
      ) {
        throw new Error(
          `SLOT_VERIFICATION_REQUIRED: Reference "${rec.refId}" verification mismatch or failed physics (expected hash ${expectedHash}, got ${String(verifyJson.slotsHash ?? "none")}, physicsPass=${String(verifyJson.physicsPass)}). Re-run python/verify_audit_slots.py verify and inspect ${rec.refId}_verify.jpg.`
        );
      }
      rec.verification = RefSlotVerificationSchema.parse({
        verifiedAt: String(verifyJson.verifiedAt || new Date().toISOString()),
        slotsHash: expectedHash,
        stripPath,
        physicsPass: true,
        warningCount: Number(verifyJson.warningCount ?? 0),
        ...(typeof verifyJson.pairedRefFrames === "boolean" ? { pairedRefFrames: verifyJson.pairedRefFrames } : {}),
        ...(typeof rec.verification?.criticReviewed === "boolean" ? { criticReviewed: rec.verification.criticReviewed } : {}),
        ...(typeof rec.verification?.criticSwaps === "number" ? { criticSwaps: rec.verification.criticSwaps } : {}),
      });
    }

    const allQuotes: Array<{ storyId: string; assetId: string; inSec: number; outSec: number }> = [];
    for (const st of parsed.emergentStories) {
      for (const q of st.livePunchlineQuotes ?? []) {
        allQuotes.push({ storyId: st.conceptId, assetId: q.assetId, inSec: q.inSec, outSec: q.outSec });
      }
    }
    if (allQuotes.length > 0) {
      const expectedQuotesHash = computeLiveQuotesHash(allQuotes);
      const speechPath = path.join(verifyDir, "speech_verify.json");
      if (!fs.existsSync(speechPath)) {
        throw new Error(
          `SPEECH_VERIFICATION_REQUIRED: Emergent stories include ${allQuotes.length} livePunchlineQuotes (hash ${expectedQuotesHash}) without cache/audit_verify/speech_verify.json. Run python/verify_audit_slots.py verify-speech first.`
        );
      }
      let speechJson: Record<string, unknown>;
      try {
        speechJson = JSON.parse(fs.readFileSync(speechPath, "utf-8")) as Record<string, unknown>;
      } catch {
        throw new Error(`SPEECH_VERIFICATION_REQUIRED: Invalid JSON in ${speechPath}.`);
      }
      const stripPath = String(speechJson.stripPath ?? "");
      if (
        speechJson.quotesHash !== expectedQuotesHash ||
        speechJson.physicsPass !== true ||
        !stripPath ||
        !fs.existsSync(stripPath)
      ) {
        throw new Error(
          `SPEECH_VERIFICATION_REQUIRED: livePunchlineQuotes verification mismatch or failed phoneme check (expected hash ${expectedQuotesHash}, got ${String(speechJson.quotesHash ?? "none")}, physicsPass=${String(speechJson.physicsPass)}). Re-run python/verify_audit_slots.py verify-speech.`
        );
      }
    }
  }

  atomicWriteJson(dayAuditPathFor(dir), parsed);

  if (opts?.recordLedger === false) {
    return { audit: parsed, ledger: readTokenLedger(dir) };
  }

  const ledger = appendTokenLedgerEntry(dir, {
    phase: "ai_day_audit",
    provider: parsed.auditedByModel.toLowerCase().includes("codex")
      ? "codex"
      : parsed.auditedByModel.toLowerCase().includes("gemini") && !parsed.auditedByModel.toLowerCase().includes("neon")
        ? "gemini"
        : "antigravity_neon",
    model: parsed.auditedByModel,
    inputTokens: parsed.tokenUsage?.inputTokens ?? 0,
    outputTokens: parsed.tokenUsage?.outputTokens ?? 0,
    cachedTokens: parsed.tokenUsage?.cachedTokens,
    estimated: parsed.tokenUsage?.estimated ?? true,
    durationSec: 0,
    summary: `AI Day Audit: ${parsed.emergentStories.length} emergent stories, ${parsed.rankedYaps.length} ranked yaps, ${parsed.refRecommendations.length} ref picks`,
  });
  return { audit: parsed, ledger };
}
