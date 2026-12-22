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

export const StoryBeatSchema = z.object({
  beatIndex: z.number().int().nonnegative(),
  refBeatRole: z.string().min(1),
  durationSec: z.number().positive(),
  mode: z.enum(["vo", "live_punchline", "silent_hold"]),
  visualStrategy: z.string().optional(),
  lineOrQuote: z.string().min(1),
  assetIds: z.array(z.string().min(1)).default([]),
});
export type StoryBeat = z.infer<typeof StoryBeatSchema>;

export const ShippedStoryThemeSchema = z.object({
  projectId: z.string().min(1),
  daySlug: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().default(""),
  keywords: z.array(z.string()).default([]),
});
export type ShippedStoryTheme = z.infer<typeof ShippedStoryThemeSchema>;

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
  scriptEngine: z
    .enum([
      "day_recap_susi",
      "day_recap_mary",
      "engine_a_escalation",
      "engine_b_deadpan_satire",
      "engine_c_gear3_flip",
      "other",
    ])
    .optional(),
  title: z.string().min(1),
  hookHeadline: z.string().min(1),
  formatHint: z.enum(["vo_plus_live", "vo_only", "live_only", "music_visual"]),
  estimatedSec: z.number().positive(),
  rationale: z.string().default(""),
  draftOutlineOrScript: z.string().default(""),
  beatSheet: z.array(StoryBeatSchema).optional(),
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
  scratchBeats: z.array(z.union([
    z.object({ quoteIndex: z.number().int().nonnegative() }),
    z.object({ assetId: z.string().min(1), inSec: z.number().nonnegative(), durationSec: z.number().positive(), text: z.string().trim().min(1) }),
  ])).optional(),
  matchedSelectIds: z.array(z.string()).optional(),
});
export type EmergentStoryConcept = z.infer<typeof EmergentStoryConceptSchema>;

export const YapArchetypeSchema = z.enum([
  "strong_take",
  "strong_take_education",
  "small_epiphany",
  "humor_scenario",
  "story_time",
]);
export type YapArchetype = z.infer<typeof YapArchetypeSchema>;

export const YapStyleSchema = z.enum(["walking_candid", "visual_overlay"]);
export type YapStyle = z.infer<typeof YapStyleSchema>;

export const YapBridgeTitleSchema = z.object({
  atSpanIndex: z.number().int().nonnegative(),
  text: z.string().min(1).max(72),
});
export type YapBridgeTitle = z.infer<typeof YapBridgeTitleSchema>;

export const AuditedYapSchema = z.object({
  yapId: z.string().min(1),
  assetId: z.string().min(1),
  inSec: z.number().nonnegative().optional(),
  outSec: z.number().positive().optional(),
  rank: z.number().int().positive(),
  liveAudioWatchability: z.number().min(1).max(5),
  hookLine: z.string().min(1),
  corePoint: z.string().default(""),
  reason: z.string().default(""),
  yapArchetype: YapArchetypeSchema.optional(),
  yapStyle: YapStyleSchema.optional(),
  dropSpans: z.array(z.tuple([z.number().nonnegative(), z.number().positive()])).optional(),
  keptSpans: z.array(z.tuple([z.number().nonnegative(), z.number().positive()])).optional(),
  brollAssetIds: z.array(z.string().min(1)).optional(),
  bridgeTitles: z.array(YapBridgeTitleSchema).optional(),
});
export type AuditedYap = z.infer<typeof AuditedYapSchema>;

export const RefSlotVerificationSchema = z.object({
  verifiedAt: z.string().min(1),
  slotsHash: z.string().regex(/^[0-9a-f]{8}$/),
  stripPath: z.string().min(1),
  physicsPass: z.boolean(),
  warningCount: z.number().int().nonnegative().default(0),
  pairedRefFrames: z.boolean().optional(),
  criticReviewed: z.boolean().optional(),
  criticSwaps: z.number().int().nonnegative().optional(),
});
export type RefSlotVerification = z.infer<typeof RefSlotVerificationSchema>;

export const AuditedRefRecommendationSchema = z.object({
  refId: z.string().min(1),
  recommended: z.boolean(),
  partialCast: z.boolean().optional(),
  fitScore: z.number().min(0).max(100),
  physicsCompatible: z.boolean(),
  reason: z.string().default(""),
  overrideLetterboxAspect: z.number().nonnegative().optional(),
  overrideDurationSec: z.number().positive().optional(),
  slotOverrides: z
    .array(
      z.object({
        slotIndex: z.number().int().nonnegative(),
        selectId: z.string().default(""),
        assetId: z.string().default(""),
        unfilled: z.boolean().optional(),
        proxyPath: z.string().min(1).optional(),
        sourceDayFolder: z.string().min(1).optional(),
        sourceInSec: z.number().nonnegative().default(0),
        sourceOutSec: z.number().nonnegative().default(0),
        playbackRate: z.number().min(0.4).max(1.25).optional(),
        startSec: z.number().nonnegative().optional(),
        durationSec: z.number().positive().optional(),
        roleLabel: z.string().optional(),
        reason: z.string().optional(),
        whyPicked: z.string().optional(),
        whyLeftBlank: z.string().optional(),
        criticNote: z.string().optional(),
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
  verification: RefSlotVerificationSchema.optional(),
});
export type AuditedRefRecommendation = z.infer<typeof AuditedRefRecommendationSchema>;

function fnv1aHex(canonical: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function computeRefSlotsHash(
  refId: string,
  slots: Array<{ slotIndex: number; assetId?: string; unfilled?: boolean; sourceInSec?: number; sourceOutSec?: number; playbackRate?: number }>
): string {
  const ordered = [...slots].sort((a, b) => a.slotIndex - b.slotIndex);
  const body = ordered
    .map((s) => {
      if (s.unfilled || !s.assetId) return `${s.slotIndex}:BLANK:0:0`;
      const base = `${s.slotIndex}:${s.assetId}:${Math.round((s.sourceInSec ?? 0) * 1000)}:${Math.round((s.sourceOutSec ?? 0) * 1000)}`;
      return typeof s.playbackRate === "number" && Math.abs(s.playbackRate - 1) > 0.005
        ? `${base}@${Math.round(s.playbackRate * 100)}`
        : base;
    })
    .join(";");
  return fnv1aHex(`${refId}|${body}`);
}

export function computeLiveQuotesHash(
  quotes: Array<{ storyId: string; assetId: string; inSec: number; outSec: number }>
): string {
  const ordered = [...quotes].sort(
    (a, b) =>
      a.storyId.localeCompare(b.storyId) ||
      a.assetId.localeCompare(b.assetId) ||
      a.inSec - b.inSec
  );
  const body = ordered
    .map((q) => `${q.storyId}:${q.assetId}:${Math.round(q.inSec * 1000)}:${Math.round(q.outSec * 1000)}`)
    .join(";");
  return fnv1aHex(`quotes|${body}`);
}

const AI_SLOP_CONTRAST_RE =
  /\b(?:it(?:'s| is)\s+not\s+(?:just\s+|about\s+)?[^.!?\n]{3,60},\s*it(?:'s| is)\s+(?:about\s+)?|not\s+just\s+[^.!?\n]{3,50},\s*(?:but|it(?:'s| is))\s+|wasn't\s+about\s+[^.!?\n]{3,50},\s*it\s+was\s+about\s+)/gi;

/**
 * Deterministic spoken-VO linter calibrated against David's Day 2 & Day 3 steered VOs
 * (0 false positives on real spoken transcripts; catches em-dash essay prose & AI aphorisms).
 */
export function lintSpokenVoScript(scriptText: string): string[] {
  const text = (scriptText || "").trim();
  if (text.length < 40) return [];
  const issues: string[] = [];

  const emDashes = (text.match(/—|\s--\s/g) ?? []).length;
  if (emDashes >= 2) {
    issues.push(`EM_DASH_OVERUSE (${emDashes} em-dashes; keep spoken VO conversational with 0 em-dashes)`);
  }

  const contrastHits = text.match(AI_SLOP_CONTRAST_RE) ?? [];
  if (contrastHits[0]) {
    issues.push(`AI_CONTRAST_FORMULA ("${contrastHits[0].trim().slice(0, 64)}...")`);
  }

  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith("["));
  for (const s of sentences) {
    const wc = s.split(/\s+/).filter(Boolean).length;
    if (wc > 48) {
      issues.push(`OVERLONG_SPOKEN_SENTENCE (${wc} words; break up into natural spoken breath phrases)`);
      break;
    }
  }
  return issues;
}

const THEME_STOPWORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "into", "over", "after", "about",
  "your", "have", "just", "when", "what", "where", "there", "their", "they", "been", "were",
  "day", "oct", "hrp", "edit", "video", "reel", "story", "recap", "draft", "tight", "refresh",
  "voiceover", "live", "trail", "cut", "scratch", "visual", "pyrenees", "mountain", "mountains",
  "hike", "hiking", "trip", "walk", "walking", "morning", "valley", "ridge", "weather", "rain",
]);

function themeTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !THEME_STOPWORDS.has(w) && !/^\d+$/.test(w))
  );
}

/**
 * Checks whether a proposed emergent story duplicates an already-shipped theme from another day
 * (e.g. re-pitching Day 3's "camera abstraction / Instagram photographer" concept on Day 9).
 */
export function findDuplicateStoryTheme(
  story: { title: string; hookHeadline: string; rationale?: string; draftOutlineOrScript?: string },
  shippedThemes: ShippedStoryTheme[]
): { theme: ShippedStoryTheme; matchedKeywords: string[] } | null {
  if (!shippedThemes.length) return null;
  const candidateTokens = themeTokens(
    `${story.title} ${story.hookHeadline} ${story.rationale ?? ""} ${(story.draftOutlineOrScript ?? "").slice(0, 320)}`
  );
  if (candidateTokens.size < 2) return null;

  for (const theme of shippedThemes) {
    const themeTitleTokens = themeTokens(theme.title);
    const allThemeTokens = new Set([...themeTitleTokens, ...theme.keywords.filter((k) => !THEME_STOPWORDS.has(k))]);
    const matched = [...allThemeTokens].filter((t) => candidateTokens.has(t));
    const titleMatched = [...themeTitleTokens].filter((t) => candidateTokens.has(t));
    if (
      (themeTitleTokens.size >= 2 && titleMatched.length >= 2 && titleMatched.length / themeTitleTokens.size >= 0.6) ||
      matched.length >= 4
    ) {
      return { theme, matchedKeywords: matched };
    }
  }
  return null;
}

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
