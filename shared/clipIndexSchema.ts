import { z } from "zod";

export const QuarantineReasonSchema = z.enum([
  "tripod_setup_empty",
  "tripod_retrieval_walkback",
  "camera_stop_tilt",
  "camera_grab_jerk",
  "pan_reversal",
  "false_start",
  "subject_frame_exit",
  "wrist_flip_blur",
  "pinch_zoom_stutter",
  "ai_visual_discard",
]);
export type QuarantineReason = z.infer<typeof QuarantineReasonSchema>;

export const QuarantinedZoneSchema = z.object({
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  reason: QuarantineReasonSchema,
  confidence: z.number().min(0).max(1).optional(),
  detail: z.string().optional(),
});
export type QuarantinedZone = z.infer<typeof QuarantinedZoneSchema>;

export const ShotScaleSchema = z.enum([
  "tight_detail",
  "pov_walk",
  "medium_subject",
  "wide_scale",
]);
export type ShotScale = z.infer<typeof ShotScaleSchema>;

export const MotionClassSchema = z.enum([
  "locked_living_texture",
  "walk_through_static",
  "still_photo",
  "forward_walk",
  "pan_left",
  "pan_right",
  "tilt_up_reveal",
  "static_subject",
]);
export type MotionClass = z.infer<typeof MotionClassSchema>;

export const AudioClassSchema = z.enum([
  "clean_field_audio",
  "clean_speech",
  "wind_contaminated",
]);
export type AudioClass = z.infer<typeof AudioClassSchema>;

export const TransientKindSchema = z.enum([
  "footstep",
  "pole_clack",
  "cowbell",
  "shutter_click",
]);
export type TransientKind = z.infer<typeof TransientKindSchema>;

export const AudioTransientSchema = z.object({
  sec: z.number().nonnegative(),
  kind: TransientKindSchema,
});
export type AudioTransient = z.infer<typeof AudioTransientSchema>;

export const GpxPointTagSchema = z.object({
  altitudeM: z.number(),
  kmProgress: z.number(),
  placeLabel: z.string().optional(),
});
export type GpxPointTag = z.infer<typeof GpxPointTagSchema>;

export const CleanShotSchema = z.object({
  selectId: z.string().min(1),
  assetId: z.string().min(1),
  cleanInSec: z.number().nonnegative(),
  visualPeakSec: z.number().nonnegative(),
  cleanOutSec: z.number().nonnegative(),
  shotScale: ShotScaleSchema,
  motionClass: MotionClassSchema,
  hasTalkingFace: z.boolean(),
  hasVisibleWater: z.boolean(),
  isWalkingShot: z.boolean(),
  audioClass: AudioClassSchema,
  horizonTiltDeg: z.number(),
  transients: z.array(AudioTransientSchema).default([]),
  pairedPhotoAssetId: z.string().optional(),
  gpx: GpxPointTagSchema.optional(),
  gridPath: z.string().optional(),
  description: z.string().default(""),
  keywords: z.array(z.string()).default([]),
  mediaType: z.enum(["video_clip", "still_photo"]).optional(),
  focalX: z.number().min(0).max(1).optional(),
  focalY: z.number().min(0).max(1).optional(),
  topThirdBrightness: z.enum(["dark", "medium", "bright_fog_sky"]).optional(),
  visualTier: z.enum(["HERO", "USABLE", "SKIP_FILLER"]).optional(),
  spatialFeel: z.enum([
    "wide_expanse",
    "telephoto_compressed",
    "human_tiny_in_vastness",
    "intimate_macro",
    "walking_selfie",
    "forest_canopy",
    "water_detail",
    "other",
  ]).optional(),
  experientialVibes: z.array(z.string()).optional(),
  humanNote: z.string().optional(),
  junkReason: z.enum([
    "accidental_ground_plane",
    "lens_blocked_or_dark",
    "blown_out_whiteout",
    "extreme_shake",
  ]).optional(),
  cinematicScore: z.number().optional(),
  confidenceFlag: z.string().optional(),
  atomRole: z.enum([
    "locked_living",
    "walk_through_static",
    "forward_walk_glide",
    "mid_pan_glide",
    "silent_human_reaction",
    "selfie_speech_bite",
    "casual_photo",
    "whip_exit",
  ]).optional(),
  maxHoldSec: z.number().nonnegative().optional(),
  panDirection: z.enum(["none", "left", "right", "up", "down", "forward"]).optional(),
  faceBox: z.object({
    x: z.number(),
    y: z.number(),
    w: z.number(),
    h: z.number(),
  }).optional(),
  keyframePath: z.string().optional(),
  liveAudioWatchability: z.number().min(0).max(5).optional(),
  transcriptFactValue: z.number().min(0).max(5).optional(),
});
export type CleanShot = z.infer<typeof CleanShotSchema>;

export const YapCandidateSchema = z.object({
  yapId: z.string().min(1),
  assetId: z.string().min(1),
  inSec: z.number().nonnegative(),
  outSec: z.number().nonnegative(),
  hookLine: z.string(),
  corePoint: z.string(),
  internalTrimRangesSec: z.array(z.tuple([z.number().nonnegative(), z.number().nonnegative()])).default([]),
  windContaminated: z.boolean(),
  yapArchetype: z
    .enum(["strong_take", "strong_take_education", "small_epiphany", "humor_scenario", "story_time"])
    .optional(),
  yapStyle: z.enum(["walking_candid", "visual_overlay"]).optional(),
  keptSpans: z.array(z.tuple([z.number().nonnegative(), z.number().positive()])).optional(),
  brollAssetIds: z.array(z.string().min(1)).optional(),
  bridgeTitles: z.array(z.object({ atSpanIndex: z.number().int().nonnegative(), text: z.string().min(1).max(72) })).optional(),
});
export type YapCandidate = z.infer<typeof YapCandidateSchema>;

export const IndexedAssetSchema = z.object({
  assetId: z.string().min(1),
  filename: z.string().min(1),
  proxyPath: z.string(),
  durationSec: z.number().nonnegative(),
  quarantinedZones: z.array(QuarantinedZoneSchema).default([]),
  cleanShots: z.array(CleanShotSchema).default([]),
  transcriptWords: z.array(z.object({word:z.string(),start:z.number(),end:z.number()})).optional(),
  yapCandidates: z.array(YapCandidateSchema).default([]),
  audioPeaks: z.array(z.number()).optional(),
  harvestedAudioPaths: z.array(z.string()).default([]),
  mediaType: z.enum(["video_clip", "still_photo"]).optional(),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  sourceFps: z.number().positive().optional(),
  nativeFps: z.number().positive().optional(),
  confidenceFlag: z.string().optional(),
});
export type IndexedAsset = z.infer<typeof IndexedAssetSchema>;

export const DayClipIndexSchema = z.object({
  schemaVersion: z.literal(1),
  dayFolder: z.string().min(1),
  scannedAt: z.string(),
  stageBCommitted: z.boolean().default(false),
  dayPaletteSummary: z.string().optional(),
  assets: z.record(z.string(), IndexedAssetSchema),
  layer1Health: z.record(z.unknown()).optional(),
  handoffReport: z.record(z.unknown()).optional(),
});
export type DayClipIndex = z.infer<typeof DayClipIndexSchema>;
