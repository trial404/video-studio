import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DayAuditSchema,
  TokenLedgerSchema,
  type DayAudit,
  type TokenLedger,
  type TokenLedgerEntry,
} from "../shared/dayAuditSchema";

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
  opts?: { recordLedger?: boolean }
): { audit: DayAudit; ledger: TokenLedger } {
  const parsed = DayAuditSchema.parse({
    ...(rawAudit as Record<string, unknown>),
    dayFolder: dir,
    auditedAt: (rawAudit as Record<string, unknown>)?.auditedAt || new Date().toISOString(),
  });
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
