import { z } from "zod";
import { OpticalFinishConfigSchema } from "./schema";

export const StyleLaneSchema = z.enum([
  "lane_1",
  "lane_2",
  "lane_3",
  "lane_4",
  "lane_5",
  "lane_6",
  "lane_7",
  "lane_8a",
  "lane_8b",
  "lane_8c",
  "lane_9a",
  "lane_9b",
]);
export type StyleLane = z.infer<typeof StyleLaneSchema>;

// Backwards-compatible aliases
export const HikingLaneSchema = StyleLaneSchema;
export type HikingLane = StyleLane;

export const AmbienceBedSchema = z.enum([
  "none",
  "alpine_quiet_air",
  "meadow_breeze",
  "rain_tent",
  "forest_calm",
  "indoor_room_tone",
  "gym_ambience",
  "city_street",
]);
export type AmbienceBed = z.infer<typeof AmbienceBedSchema>;

export const BiomeBedSchema = AmbienceBedSchema;
export type BiomeBed = AmbienceBed;

export const EditorialBeatKindSchema = z.enum([
  "kuleshov_vo_sequence",
  "live_breakout_jl",
  "match_cut_handoff",
  "rhythmic_texture_burst",
  "impact_beat_lock",
  "sonic_negative_space",
  "photo_reveal_or_stack",
  "external_foil_clip",
  "concept_vo_montage",
  "remotion_scene",
]);
export type EditorialBeatKind = z.infer<typeof EditorialBeatKindSchema>;

export const BeatShotRefSchema = z.object({
  selectId: z.string().min(1).optional(),
  assetId: z.string().min(1).optional(),
  assetPath: z.string().min(1).optional(),
  masterPath: z.string().min(1).optional(),
  kind: z.enum(["video", "photo"]).optional(),
  inSec: z.number().nonnegative().optional(),
  durationSec: z.number().positive().optional(),
  durationFrames: z.number().int().positive().optional(),
  playbackRate: z.number().positive().optional(),
  includeAudio: z.boolean().optional(),
  audioGainDb: z.number().min(-48).max(12).optional(),
  anchorMode: z.enum(["peak", "start", "impact"]).default("peak"),
  kenBurns: z.enum(["none", "subtle_push_in", "subtle_pull_out"]).default("none"),
  whySelected: z.string().optional(),
});
export type BeatShotRef = z.infer<typeof BeatShotRefSchema>;

export const EditorialBeatSchema = z.object({
  beatId: z.string().min(1),
  kind: EditorialBeatKindSchema,
  humanLocked: z.boolean().optional(),
  spokenLine: z.string().optional(),
  voAssetId: z.string().optional(),
  voPath: z.string().optional(),
  voInSec: z.number().nonnegative().optional(),
  voDurationSec: z.number().positive().optional(),
  voStartOffsetSec: z.number().nonnegative().optional(),
  speechAnchor: z
    .union([
      z.object({ firstWord: z.string(), lastWord: z.string() }),
      z.object({ timeRangeSec: z.tuple([z.number().nonnegative(), z.number().positive()]) }),
    ])
    .optional(),
  shots: z.array(BeatShotRefSchema).default([]),
  photoAssetIds: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
  targetDurationSec: z.number().positive().optional(),
  jlPreLapFrames: z.number().int().min(0).max(36).default(8),
  sfxAssetId: z.string().optional(),
  remotionComponentId: z.string().optional(),
  remotionProps: z.record(z.unknown()).optional(),
});
export type EditorialBeat = z.infer<typeof EditorialBeatSchema>;

export const StorySceneSchema = z.object({
  sceneId: z.string().min(1),
  purpose: z.enum(["hook", "setup", "progression", "turn", "payoff", "outro"]),
  breathAfterSec: z.number().min(0).max(4).optional(),
  beats: z.array(EditorialBeatSchema).min(1),
});
export type StoryScene = z.infer<typeof StorySceneSchema>;

export const MicroTitleSpecSchema = z.object({
  text: z.string().min(1),
  startSec: z.number().nonnegative().optional(),
  endSec: z.number().positive().optional(),
  yPercent: z.number().min(5).max(95).default(48),
  fontSizePx: z.number().positive().default(54),
  colorHex: z.string().default("#FFFFFF"),
});
export type MicroTitleSpec = z.infer<typeof MicroTitleSpecSchema>;

export const EditScriptSchema = z.object({
  irVersion: z.literal(1),
  episodeId: z.string().min(1),
  title: z.string().optional(),
  domain: z.enum(["outdoor", "fitness", "reflection", "explainer"]).default("outdoor"),
  dayFolder: z.string().min(1),
  rawDayFolder: z.string().default(""),
  editDir: z.string().min(1),
  fps: z.union([z.literal(24), z.literal(30)]).default(24),
  lane: StyleLaneSchema.default("lane_1"),
  referenceId: z.string().optional(),
  conceptBriefPath: z.string().optional(),
  exclusivityPoolId: z.string().optional(),
  letterboxAspect: z.number().nonnegative().optional(),
  opticalFinish: OpticalFinishConfigSchema.optional(),
  microTitle: MicroTitleSpecSchema.optional(),
  audioDesign: z.object({
    scoreAssetId: z.string().optional(),
    scorePath: z.string().optional(),
    scoreGainDb: z.number().min(-48).max(6).optional(),
    biomeBed: AmbienceBedSchema.default("alpine_quiet_air"),
    biomeBedPath: z.string().optional(),
    biomeBedGainDb: z.number().min(-48).max(0).optional(),
    dualStemTrendingExport: z.boolean().default(false),
  }),
  scenes: z.array(StorySceneSchema).min(1),
  voVariants: z.array(z.string()).optional(),
});
export type EditScript = z.infer<typeof EditScriptSchema>;
