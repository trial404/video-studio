import { z } from "zod";

export const TokenLedgerEntrySchema = z.object({
  id: z.string().min(1),
  timestamp: z.string().min(1),
  phase: z.enum(["local_m1_prep", "ai_day_audit", "ai_ref_cast", "ai_vo_scripts"]),
  provider: z.enum(["apple_silicon_mps", "antigravity_neon", "codex", "gemini"]),
  model: z.string().min(1),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedTokens: z.number().int().nonnegative().optional(),
  estimated: z.boolean().default(false),
  durationSec: z.number().nonnegative().default(0),
  summary: z.string().default(""),
});
export type TokenLedgerEntry = z.infer<typeof TokenLedgerEntrySchema>;

export const TokenLedgerSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  dayFolder: z.string().min(1),
  totalInputTokens: z.number().int().nonnegative().default(0),
  totalOutputTokens: z.number().int().nonnegative().default(0),
  localPrepRuns: z.number().int().nonnegative().default(0),
  entries: z.array(TokenLedgerEntrySchema).default([]),
});
export type TokenLedger = z.infer<typeof TokenLedgerSchema>;

export const EmergentStoryConceptSchema = z.object({
  conceptId: z.string().min(1),
  anchorRefId: z.string().trim().min(1).optional(),
  anchorRefNotes: z.string().trim().min(1).optional(),
  category: z.enum([
    "day_recap",
    "standalone_feature",
    "live_trail_doc",
    "talking_short",
    "concept_reel",
  ]),
  title: z.string().min(1),
  hookHeadline: z.string().min(1),
  formatHint: z.enum(["vo_plus_live", "vo_only", "live_only", "music_visual"]),
  estimatedSec: z.number().positive(),
  rationale: z.string().default(""),
  draftOutlineOrScript: z.string().default(""),
  userFeedback: z.string().optional(),
  sourceAssetIds: z.array(z.string()).default([]),
  livePunchlineQuotes: z
    .array(
      z.object({
        assetId: z.string().min(1),
        inSec: z.number().nonnegative(),
        outSec: z.number().nonnegative(),
        quote: z.string().min(1),
      })
    )
    .optional(),
  matchedSelectIds: z.array(z.string()).optional(),
});
export type EmergentStoryConcept = z.infer<typeof EmergentStoryConceptSchema>;

export const AuditedYapSchema = z.object({
  yapId: z.string().min(1),
  assetId: z.string().min(1),
  rank: z.number().int().positive(),
  liveAudioWatchability: z.number().min(1).max(5),
  hookLine: z.string().min(1),
  corePoint: z.string().default(""),
  reason: z.string().default(""),
});
export type AuditedYap = z.infer<typeof AuditedYapSchema>;

export const AuditedRefRecommendationSchema = z.object({
  refId: z.string().min(1),
  recommended: z.boolean(),
  fitScore: z.number().min(0).max(100),
  physicsCompatible: z.boolean(),
  reason: z.string().default(""),
  overrideLetterboxAspect: z.number().nonnegative().optional(),
  overrideDurationSec: z.number().positive().optional(),
  slotOverrides: z
    .array(
      z.object({
        slotIndex: z.number().int().nonnegative(),
        selectId: z.string().min(1),
        assetId: z.string().min(1),
        proxyPath: z.string().min(1).optional(),
        sourceDayFolder: z.string().min(1).optional(),
        sourceInSec: z.number().nonnegative(),
        sourceOutSec: z.number().nonnegative(),
        startSec: z.number().nonnegative().optional(),
        durationSec: z.number().positive().optional(),
        roleLabel: z.string().optional(),
        reason: z.string().optional(),
        alternates: z
          .array(
            z.object({
              assetId: z.string().min(1),
              proxyPath: z.string().min(1).optional(),
              sourceDayFolder: z.string().min(1).optional(),
              sourceInSec: z.number().nonnegative(),
              sourceOutSec: z.number().nonnegative(),
              roleLabel: z.string().optional(),
              reason: z.string().optional(),
            })
          )
          .optional(),
      })
    )
    .optional(),
});
export type AuditedRefRecommendation = z.infer<typeof AuditedRefRecommendationSchema>;

export const DayAuditSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  dayFolder: z.string().min(1),
  auditedAt: z.string().optional(),
  auditedByModel: z.string().min(1).default("antigravity-neon"),
  handoffHash: z.string().optional(),
  daySummary: z.string().min(1),
  keyMoments: z.array(z.string()).default([]),
  emergentStories: z.array(EmergentStoryConceptSchema).default([]),
  rankedYaps: z.array(AuditedYapSchema).default([]),
  refRecommendations: z.array(AuditedRefRecommendationSchema).default([]),
  tokenUsage: z
    .object({
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      cachedTokens: z.number().int().nonnegative().optional(),
      estimated: z.boolean().default(true),
    })
    .optional(),
});
export type DayAudit = z.infer<typeof DayAuditSchema>;
