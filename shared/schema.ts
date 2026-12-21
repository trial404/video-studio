import { z } from "zod";
import {
  WgpuClipGradeSchema,
  WgpuOpticalConfigSchema,
  type WgpuClipGrade,
  type WgpuOpticalConfig,
} from "./wgpuSchema.js";

export * from "./wgpuSchema.js";

export const CANONICAL_TRACKS = [
  { id: "V3_TITLES", name: "V3 Titles", kind: "title" },
  { id: "V2_OVERLAY", name: "V2 Overlay", kind: "overlay" },
  { id: "S1_SUBS", name: "S1 Subtitles", kind: "subtitles" },
  { id: "V1_MAIN", name: "V1 Main", kind: "video" },
  { id: "A1_LIVE", name: "A1 Live Audio", kind: "audio_live" },
  { id: "A2_VO", name: "A2 Voiceover", kind: "audio_vo" },
  { id: "A3_MUSIC", name: "A3 Music", kind: "audio_music" },
  { id: "A4_SFX", name: "A4 SFX & Air", kind: "audio_sfx" },
] as const;

export const TrackIdSchema = z.enum([
  "V3_TITLES",
  "V2_OVERLAY",
  "V1_MAIN",
  "S1_SUBS",
  "A1_LIVE",
  "A2_VO",
  "A3_MUSIC",
  "A4_SFX",
  "A5_SFX",
  "A6_SFX",
  "A7_SFX",
  "A8_SFX",
]);
export type TrackId = z.infer<typeof TrackIdSchema>;

export const TrackKindSchema = z.enum([
  "title",
  "overlay",
  "video",
  "subtitles",
  "audio_live",
  "audio_vo",
  "audio_music",
  "audio_sfx",
]);
export type TrackKind = z.infer<typeof TrackKindSchema>;

export const GpxStatsSchema = z.object({
  distanceKm: z.number().nonnegative(),
  ascentM: z.number().nonnegative(),
  descentM: z.number().nonnegative(),
  minElevM: z.number(),
  maxElevM: z.number(),
  elevProfileNorm: z.array(z.number().min(0).max(1)),
});
export type GpxStats = z.infer<typeof GpxStatsSchema>;

const MediaAssetKindSchema = z.preprocess((val) => {
  if (typeof val !== "string") return val;
  const v = val.trim().toLowerCase();
  if (v === "audio" || v === "voiceover" || v === "speech" || v === "live") return "vo";
  if (v === "image" || v === "still") return "photo";
  return v;
}, z.enum(["video", "photo", "vo", "music", "sfx"]));

export const MediaAssetSchema = z.object({
  id: z.string().min(1),
  kind: MediaAssetKindSchema,
  filename: z.string().min(1),
  proxyPath: z.string().min(1),
  masterPath: z.string().optional(),
  durationFrames: z.number().int().nonnegative().default(0),
  sourceFps: z.number().positive().optional(),
  width: z.number().int().nonnegative().default(0),
  height: z.number().int().nonnegative().default(0),
  rotationDeg: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
  shotLog: z
    .object({
      idx: z.number().int(),
      heroRank: z.number().int().positive().optional(),
      hasVerifiedSpeech: z.boolean(),
      skipFlag: z.boolean().optional(),
      summary: z.string(),
      transcript: z.string(),
    })
    .optional(),
  cache: z
    .object({
      cleanedStemWav: z.string().optional(),
      peaksJson: z.string().optional(),
      depthMattePath: z.string().optional(),
      sam2MattePath: z.string().optional(),
      whisperWordsJson: z.string().optional(),
      beatGridJson: z.string().optional(),
      sourceLufs: z.number().optional(),
      sourceTruePeakDb: z.number().optional(),
    })
    .optional(),
  transcriptWords: z
    .array(z.object({ word: z.string(), start: z.number(), end: z.number() }))
    .optional(),
});
export type MediaAsset = z.infer<typeof MediaAssetSchema>;

export const TransitionTypeSchema = z.enum([
  "whip_pan",
  "camera_grab_whip",
  "zoom_blur_punch",
  "luma_mist_fade",
  "shutter_flash_print",
  "cross_dissolve",
]);
export type TransitionType = z.infer<typeof TransitionTypeSchema>;

export const TransitionSpecSchema = z.object({
  type: TransitionTypeSchema,
  durationInFrames: z.number().int().min(1).max(60),
  direction: z.enum(["left", "right", "up", "down"]).optional(),
  zoomMode: z.enum(["in", "out"]).optional(),
  shutterAngle: z.number().min(0).max(360).optional(),
  bridgeAssetId: z.string().optional(),
  sfxAssetId: z.string().optional(),
  sfxGainDb: z.number().optional(),
});
export type TransitionSpec = z.infer<typeof TransitionSpecSchema>;

export const GradeModeSchema = z.enum(["none", "ref_moody", "alpine_crisp"]);
export type GradeMode = z.infer<typeof GradeModeSchema>;

export const ColorWheelSchema = z.object({
  x: z.number().min(-1).max(1).default(0),
  y: z.number().min(-1).max(1).default(0),
  luma: z.number().min(-1).max(1).default(0),
});
export type ColorWheelValue = z.infer<typeof ColorWheelSchema>;

export const HslBandSchema = z.object({
  hue: z.number().min(-60).max(60).default(0),
  sat: z.number().min(-1).max(1).default(0),
});
export type HslBandValue = z.infer<typeof HslBandSchema>;

export const ToneCurvePointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
export type ToneCurvePoint = z.infer<typeof ToneCurvePointSchema>;

export const ToneCurveSchema = z.object({
  highlights: z.number().min(-1).max(1).default(0),
  lights: z.number().min(-1).max(1).default(0),
  darks: z.number().min(-1).max(1).default(0),
  shadows: z.number().min(-1).max(1).default(0),
  points: z.array(ToneCurvePointSchema).optional(),
});
export type ToneCurveValue = z.infer<typeof ToneCurveSchema>;

export const ClipGradeSchema = z.object({
  shadows: ColorWheelSchema.default({ x: 0, y: 0, luma: 0 }),
  midtones: ColorWheelSchema.default({ x: 0, y: 0, luma: 0 }),
  highlights: ColorWheelSchema.default({ x: 0, y: 0, luma: 0 }),
  master: ColorWheelSchema.default({ x: 0, y: 0, luma: 0 }),
  toneCurve: ToneCurveSchema.default({ highlights: 0, lights: 0, darks: 0, shadows: 0 }),
  hsl: z
    .object({
      red: HslBandSchema.default({ hue: 0, sat: 0 }),
      orange: HslBandSchema.default({ hue: 0, sat: 0 }),
      yellow: HslBandSchema.default({ hue: 0, sat: 0 }),
      green: HslBandSchema.default({ hue: 0, sat: 0 }),
      blue: HslBandSchema.default({ hue: 0, sat: 0 }),
      purple: HslBandSchema.default({ hue: 0, sat: 0 }),
    })
    .default({
      red: { hue: 0, sat: 0 },
      orange: { hue: 0, sat: 0 },
      yellow: { hue: 0, sat: 0 },
      green: { hue: 0, sat: 0 },
      blue: { hue: 0, sat: 0 },
      purple: { hue: 0, sat: 0 },
    }),
  dehaze: z.number().min(-1).max(1).default(0),
  exposure: z.number().min(-2).max(2).default(0),
  contrast: z.number().min(-1).max(1).default(0),
  saturation: z.number().min(-1).max(1).default(0),
  temp: z.number().min(-1).max(1).default(0),
  tint: z.number().min(-1).max(1).default(0),
});
export type ClipGrade = z.infer<typeof ClipGradeSchema>;

export function createDefaultClipGrade(): ClipGrade {
  return {
    shadows: { x: 0, y: 0, luma: 0 },
    midtones: { x: 0, y: 0, luma: 0 },
    highlights: { x: 0, y: 0, luma: 0 },
    master: { x: 0, y: 0, luma: 0 },
    toneCurve: { highlights: 0, lights: 0, darks: 0, shadows: 0 },
    hsl: {
      red: { hue: 0, sat: 0 },
      orange: { hue: 0, sat: 0 },
      yellow: { hue: 0, sat: 0 },
      green: { hue: 0, sat: 0 },
      blue: { hue: 0, sat: 0 },
      purple: { hue: 0, sat: 0 },
    },
    dehaze: 0,
    exposure: 0,
    contrast: 0,
    saturation: 0,
    temp: 0,
    tint: 0,
  };
}

export const OpticalFinishConfigSchema = z.object({
  preset: z.enum(["off", "pure_halation", "chungking_cool", "natural_soft"]).default("off"),
  coolTint: z.number().min(0).max(1.5).default(0.0),
  halationStrength: z.number().min(0).max(1.5).default(1.0),
  softness: z.number().min(0).max(1.5).default(0.95),
  grainStrength: z.number().min(0).max(1.5).default(0.85),
  keepTitlesCrisp: z.boolean().default(true),
});
export type OpticalFinishConfig = z.infer<typeof OpticalFinishConfigSchema>;

export const PoeticHookSchema = z.object({
  words: z.array(z.string()).min(1).max(16),
});
export type PoeticHook = z.infer<typeof PoeticHookSchema>;

export const TransformSchema = z.object({
  scale: z.number().positive(),
  xPct: z.number(),
  yPct: z.number(),
  focalX: z.number().min(0).max(1).optional(),
  focalY: z.number().min(0).max(1).optional(),
});
export type Transform2D = z.infer<typeof TransformSchema>;

export const SpeedRampKeyframeSchema = z.object({
  relFrame: z.number().int().nonnegative(),
  speed: z.number().positive(),
  ease: z.enum(["linear", "easeIn", "easeOut", "easeInOut"]),
});
export type SpeedRampKeyframe = z.infer<typeof SpeedRampKeyframeSchema>;

const BaseTimelineItemSchema = z.object({
  id: z.string().min(1),
  trackId: TrackIdSchema,
  startFrame: z.number().int().nonnegative(),
  durationInFrames: z.number().int().min(1),
  label: z.string().optional(),
  locked: z.boolean().optional(),
  muted: z.boolean().optional(),
  sourceBeatId: z.string().optional(),
  humanLocked: z.boolean().optional(),
  needsChange: z.boolean().optional(),
});

export const KenBurnsSpecSchema = z.object({
  startScale: z.number().positive(),
  endScale: z.number().positive(),
  startXPct: z.number(),
  startYPct: z.number(),
  endXPct: z.number(),
  endYPct: z.number(),
});
export type KenBurnsSpec = z.infer<typeof KenBurnsSpecSchema>;

export const VideoClipItemSchema = BaseTimelineItemSchema.extend({
  type: z.literal("video"),
  assetId: z.string().min(1),
  trimBeforeFrames: z.number().int().nonnegative().default(0),
  playbackRate: z.number().positive().default(1),
  speedRamps: z.array(SpeedRampKeyframeSchema).optional(),
  bakedRampPath: z.string().optional(),
  stabilizedPath: z.string().optional(),
  transform: TransformSchema.default({ scale: 1, xPct: 0, yPct: 0 }),
  kenBurns: KenBurnsSpecSchema.optional(),
  linkedAudioClipId: z.string().optional(),
  transitionIn: TransitionSpecSchema.optional(),
  letterboxAspect: z.number().nonnegative().optional(),
  gradeMode: GradeModeSchema.optional(),
  grade: ClipGradeSchema.optional(),
  wgpuGrade: WgpuClipGradeSchema.optional(),
  poeticHook: PoeticHookSchema.optional(),
  whySelected: z.string().optional(),
});
export type VideoClipItem = z.infer<typeof VideoClipItemSchema>;

export const PhotoClipItemSchema = BaseTimelineItemSchema.extend({
  type: z.literal("photo"),
  assetId: z.string().min(1),
  transform: TransformSchema,
  kenBurns: KenBurnsSpecSchema.optional(),
  transitionIn: TransitionSpecSchema.optional(),
  letterboxAspect: z.number().nonnegative().optional(),
  gradeMode: GradeModeSchema.optional(),
  grade: ClipGradeSchema.optional(),
  wgpuGrade: WgpuClipGradeSchema.optional(),
  poeticHook: PoeticHookSchema.optional(),
  whySelected: z.string().optional(),
});
export type PhotoClipItem = z.infer<typeof PhotoClipItemSchema>;

export const VolumeNodeSchema = z.object({
  id: z.string().min(1),
  relFrame: z.number().int().nonnegative(),
  gain: z.number().min(0).max(1.5),
});
export type VolumeNode = z.infer<typeof VolumeNodeSchema>;

const DspProfileSchema = z.preprocess((val) => {
  if (val === undefined || val === null || val === "") return "raw_sfx";
  if (typeof val === "string") {
    const allowed = ["live_trail_48k", "voiceover_clean", "music_rhodes_bed", "raw_sfx"];
    if (allowed.includes(val)) return val;
    if (val.includes("vo")) return "voiceover_clean";
    if (val.includes("music")) return "music_rhodes_bed";
    if (val.includes("live")) return "live_trail_48k";
    return "raw_sfx";
  }
  return val;
}, z.enum(["live_trail_48k", "voiceover_clean", "music_rhodes_bed", "raw_sfx"]));

export const AudioFxSchema = z.object({
  preset: z.string().optional(),
  lowCutHz: z.number().min(0).max(220).default(0),
  warmthDb: z.number().min(-6).max(6).default(0),
  deMudDb: z.number().min(-6).max(3).default(0),
  clarityDb: z.number().min(-4).max(6).default(0),
  airDb: z.number().min(-4).max(4).default(0),
  compression: z.enum(["off", "light", "broadcast"]).default("off"),
  deEss: z.boolean().default(false),
});
export type AudioFxConfig = z.infer<typeof AudioFxSchema>;

export const AudioClipItemSchema = BaseTimelineItemSchema.extend({
  type: z.literal("audio"),
  assetId: z.string().min(1),
  trimBeforeFrames: z.number().int().nonnegative().default(0),
  gainDb: z.number().default(0),
  fadeInFrames: z.number().int().nonnegative().default(0),
  fadeOutFrames: z.number().int().nonnegative().default(0),
  volumeEnvelope: z.array(VolumeNodeSchema).optional(),
  dspProfile: DspProfileSchema.default("raw_sfx"),
  audioFx: AudioFxSchema.optional(),
  bypassCleanedStem: z.boolean().optional(),
  linkedVideoClipId: z.string().optional(),
});
export type AudioClipItem = z.infer<typeof AudioClipItemSchema>;

export const GraphicClipItemSchema = BaseTimelineItemSchema.extend({
  type: z.literal("graphic"),
  template: z.enum(["bento_collage", "portrait_print_card", "photo_stack_peel", "location_banner", "gpx_stats_card"]),
  assetIds: z.array(z.string()).optional(),
  focalPoints: z.array(z.object({ cx: z.number().min(0).max(1), cy: z.number().min(0).max(1) })).optional(),
  gutterPx: z.number().nonnegative().optional(),
  gutterColor: z.enum(["#FFFFFF", "#0D0E11"]).optional(),
  shutterFlashOnEntry: z.boolean().optional(),
  bottomContrastFeather: z.boolean().optional(),
  bannerText: z.string().optional(),
  statsOverride: z
    .object({
      headline: z.string(),
      metricsLine: z.string(),
      locationLine: z.string(),
    })
    .optional(),
});
export type GraphicClipItem = z.infer<typeof GraphicClipItemSchema>;

export const DepthTitleItemSchema = BaseTimelineItemSchema.extend({
  type: z.literal("depth_title"),
  targetVideoClipId: z.string().min(1),
  maskMode: z.enum(["mountain_depth", "person_sam2", "none"]),
  depthCutoff: z.number().min(0).max(1),
  depthFeather: z.number().min(0).max(0.25),
  invertMask: z.boolean().optional(),
  eyebrow: z.string().optional(),
  headline: z.string(),
  subline: z.string().optional(),
  animation: z.enum(["rise_behind_ridge", "fade_track_wide", "parallax_drift"]),
  typography: z.object({
    fontFamily: z.string(),
    headlineSizePx: z.number().positive(),
    yPercent: z.number().min(0).max(100),
    colorHex: z.string(),
    opacity: z.number().min(0).max(1),
  }),
});
export type DepthTitleItem = z.infer<typeof DepthTitleItemSchema>;

export const SubtitleWordSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  relStartFrame: z.number().int().nonnegative(),
  relEndFrame: z.number().int().nonnegative(),
  emphasis: z.boolean().optional(),
});
export type SubtitleWord = z.infer<typeof SubtitleWordSchema>;

export const SubtitlePhraseItemSchema = BaseTimelineItemSchema.extend({
  type: z.literal("subtitle_phrase"),
  sourceAudioClipId: z.string().optional(),
  words: z.array(SubtitleWordSchema),
});
export type SubtitlePhraseItem = z.infer<typeof SubtitlePhraseItemSchema>;

export const CustomRemotionSceneItemSchema = BaseTimelineItemSchema.extend({
  type: z.literal("remotion_scene"),
  componentId: z.string().min(1),
  props: z.record(z.unknown()).default({}),
  durationInFrames: z.number().int().min(30).max(240),
  renderMode: z.enum(["opaque_v1", "alpha_overlay"]).default("opaque_v1"),
});
export type CustomRemotionSceneItem = z.infer<typeof CustomRemotionSceneItemSchema>;

export const TimelineItemSchema = z.discriminatedUnion("type", [
  VideoClipItemSchema,
  PhotoClipItemSchema,
  AudioClipItemSchema,
  GraphicClipItemSchema,
  DepthTitleItemSchema,
  SubtitlePhraseItemSchema,
  CustomRemotionSceneItemSchema,
]);
export type TimelineItem = z.infer<typeof TimelineItemSchema>;

export const TrackSchema = z.object({
  id: TrackIdSchema,
  name: z.string().min(1),
  kind: TrackKindSchema,
  muted: z.boolean().optional(),
  locked: z.boolean().optional(),
  visible: z.boolean().optional(),
  gainDb: z.number().min(-48).max(24).optional(),
  audioFx: AudioFxSchema.optional(),
  items: z.array(TimelineItemSchema),
});
export type Track = z.infer<typeof TrackSchema>;

export const ReferencePinSchema = z.object({
  id: z.string().min(1),
  refId: z.string().min(1),
  anchorType: z.enum(["seam", "clip", "frame"]),
  targetClipId: z.string().optional(),
  frame: z.number().int().nonnegative(),
  aspect: z.enum([
    "opener",
    "audio-segue",
    "transition",
    "captions",
    "pacing",
    "collage",
    "depth-title",
    "story",
  ]),
  note: z.string(),
});
export type ReferencePin = z.infer<typeof ReferencePinSchema>;

export const SubtitleStyleSchema = z.object({
  preset: z.enum(["alpine_marigold", "karaoke_pill", "minimal_cinema", "kinetic_pop"]),
  fontFamily: z.enum(["Avenir Next", "Inter", "SF Pro Display"]),
  fontSizePx: z.number().positive(),
  activeColorHex: z.string(),
  spokenColorRgba: z.string(),
  upcomingColorRgba: z.string(),
  yPercent: z.number().min(0).max(100),
  maxWidthPercent: z.number().min(10).max(100),
  maxWordsPerPhrase: z.number().int().min(1).max(20),
  glowIntensity: z.number().min(0).max(2),
});
export type SubtitleStyle = z.infer<typeof SubtitleStyleSchema>;

export const AudioMixSchema = z.object({
  targetLufs: z.number(),
  truePeakDb: z.number(),
  musicDuckUnderSpeech: z.number().min(0).max(1),
  airBedAssetId: z.string().optional(),
  airBedGainDb: z.number(),
});
export type AudioMix = z.infer<typeof AudioMixSchema>;

export const GhostPacingSchema = z.object({
  refId: z.string().min(1),
  anchorFrame: z.number().int().nonnegative(),
  visible: z.boolean(),
});
export type GhostPacing = z.infer<typeof GhostPacingSchema>;

export const CoverConfigSchema = z.object({
  sourceAssetId: z.string().optional(),
  sourceFrameOffset: z.number().int().nonnegative().optional(),
  maskCacheKey: z.string().optional(),
  depthCutoff: z.number().min(0).max(1),
  depthFeather: z.number().min(0).max(0.25),
  eyebrowText: z.string(),
  headlineText: z.string(),
  subtitleText: z.string().optional(),
  headlineYPercent: z.number().min(0).max(100),
  headlineScale: z.number().positive(),
  colorHex: z.string(),
});
export type CoverConfig = z.infer<typeof CoverConfigSchema>;

export const EditorialBriefSchema = z.object({
  creativeDirection: z.string(),
  knownFriction: z.string().optional(),
  targetDurationSec: z.number().positive().optional(),
});
export type EditorialBrief = z.infer<typeof EditorialBriefSchema>;

export const EditorialReviewLensSchema = z.enum([
  "hook_and_segue",
  "show_dont_tell",
  "pacing_and_rhythm",
  "visual_continuity",
  "unused_bin_swap",
  "audio_and_foley",
  "graphics_and_retention",
]);
export type EditorialReviewLens = z.infer<typeof EditorialReviewLensSchema>;

export const EditorialReviewSeveritySchema = z.enum(["high_impact", "polish", "experiment"]);
export type EditorialReviewSeverity = z.infer<typeof EditorialReviewSeveritySchema>;

export const EditorialReviewStatusSchema = z.enum(["open", "applied", "dismissed"]);
export type EditorialReviewStatus = z.infer<typeof EditorialReviewStatusSchema>;

export const TimelineAnnotationTagSchema = z.enum([
  "jarring_cut",
  "clipped_word",
  "trim_dead_action",
  "swap_broll",
  "too_slow_or_static",
  "make_collage",
  "audio_too_loud",
  "kill_sfx_or_fx",
  "lock_good",
]);
export type TimelineAnnotationTag = z.infer<typeof TimelineAnnotationTagSchema>;

export const TimelineAnnotationSchema = z.object({
  annotationId: z.string().min(1),
  createdAt: z.string(),
  status: z.enum(["open", "resolved"]).default("open"),
  targetKind: z.enum(["seam", "range", "clip", "canvas_box"]),
  frameRange: z.tuple([z.number().int(), z.number().int()]),
  trackId: z.string().optional(),
  clipId: z.string().optional(),
  sourceBeatId: z.string().optional(),
  canvasBoxPct: z
    .object({
      x: z.number(),
      y: z.number(),
      w: z.number(),
      h: z.number(),
    })
    .optional(),
  tags: z.array(TimelineAnnotationTagSchema),
  note: z.string().default(""),
});
export type TimelineAnnotation = z.infer<typeof TimelineAnnotationSchema>;

export interface EditorialReviewNote {
  id: string;
  createdAtRevision: number;
  lens: EditorialReviewLens;
  severity: EditorialReviewSeverity;
  startFrame: number;
  endFrame: number;
  targetClipIds?: string[];
  headline: string;
  diagnosis: string;
  prescription: string;
  suggestedBinAssetIds?: string[];
  proposedOps?: StudioOp[];
  status: EditorialReviewStatus;
}

export type StudioOp =
  | { op: "insert_item"; trackId?: TrackId; item: TimelineItem }
  | { op: "update_item"; itemId: string; patch: Record<string, unknown> }
  | {
      op: "move_item";
      itemId: string;
      startFrame: number;
      trackId?: TrackId;
      moveLinkedAudio?: boolean;
    }
  | {
      op: "trim_item";
      itemId: string;
      startFrame?: number;
      durationInFrames?: number;
      trimBeforeFrames?: number;
      trimLinkedAudio?: boolean;
    }
  | {
      op: "split_item";
      itemId: string;
      splitFrame: number;
      rightItemId?: string;
      splitLinkedAudio?: boolean;
      rightAudioItemId?: string;
    }
  | { op: "delete_item"; itemId: string; deleteLinkedAudio?: boolean }
  | { op: "ripple_delete_v1"; itemId: string; rippleLinkedAudio?: boolean }
  | { op: "set_transition"; itemId: string; transition: TransitionSpec | null }
  | { op: "unlink_audio"; videoClipId: string; relinkAudioClipId?: string | null }
  | { op: "set_subtitle_style"; patch: Partial<SubtitleStyle> }
  | {
      op: "replace_subtitles";
      items: SubtitlePhraseItem[];
      rangeStartFrame?: number;
      rangeEndFrame?: number;
    }
  | { op: "edit_subtitle_words"; itemId: string; words: SubtitleWord[] }
  | { op: "upsert_asset"; asset: MediaAsset }
  | { op: "remove_asset"; assetId: string }
  | { op: "pin_reference"; pin: ReferencePin; addToPinnedRefs?: boolean }
  | { op: "remove_reference_pin"; pinId: string }
  | { op: "set_ghost_pacing"; ghostPacing: GhostPacing | null }
  | { op: "update_cover"; patch: Partial<CoverConfig> }
  | { op: "update_editorial_brief"; patch: Partial<EditorialBrief> }
  | {
      op: "publish_review_notes";
      notes: EditorialReviewNote[];
      mode?: "replace" | "append" | "merge";
      lastAuditedRevision?: number | null;
      lastAuditPacketPath?: string | null;
    }
  | { op: "set_review_note_status"; noteId: string; status: EditorialReviewStatus }
  | { op: "add_track"; track: { id: TrackId; name: string; kind: TrackKind } }
  | { op: "remove_track"; trackId: TrackId }
  | {
      op: "update_track";
      trackId: TrackId;
      patch: {
        name?: string;
        muted?: boolean | null;
        locked?: boolean | null;
        visible?: boolean | null;
        gainDb?: number | null;
        audioFx?: AudioFxConfig | null;
      };
    }
  | { op: "set_optical_finish"; opticalFinish: OpticalFinishConfig | null }
  | { op: "set_clip_wgpu_grade"; itemId: string; wgpuGrade: WgpuClipGrade | null }
  | { op: "set_wgpu_optical"; wgpuOptical: WgpuOpticalConfig | null };

export const EditorialReviewNoteSchema: z.ZodType<EditorialReviewNote, z.ZodTypeDef, unknown> = z.object({
  id: z.string().min(1),
  createdAtRevision: z.number().int().nonnegative(),
  lens: EditorialReviewLensSchema,
  severity: EditorialReviewSeveritySchema,
  startFrame: z.number().int().nonnegative(),
  endFrame: z.number().int().nonnegative(),
  targetClipIds: z.array(z.string()).optional(),
  headline: z.string().min(1),
  diagnosis: z.string(),
  prescription: z.string(),
  suggestedBinAssetIds: z.array(z.string()).optional(),
  proposedOps: z.lazy(() => z.array(StudioOpSchema)).optional(),
  status: EditorialReviewStatusSchema,
});

export const StudioOpSchema: z.ZodType<StudioOp, z.ZodTypeDef, unknown> = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("insert_item"),
    trackId: TrackIdSchema.optional(),
    item: TimelineItemSchema,
  }),
  z.object({
    op: z.literal("update_item"),
    itemId: z.string().min(1),
    patch: z.record(z.unknown()),
  }),
  z.object({
    op: z.literal("move_item"),
    itemId: z.string().min(1),
    startFrame: z.number().int().nonnegative(),
    trackId: TrackIdSchema.optional(),
    moveLinkedAudio: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("trim_item"),
    itemId: z.string().min(1),
    startFrame: z.number().int().nonnegative().optional(),
    durationInFrames: z.number().int().min(1).optional(),
    trimBeforeFrames: z.number().int().nonnegative().optional(),
    trimLinkedAudio: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("split_item"),
    itemId: z.string().min(1),
    splitFrame: z.number().int().nonnegative(),
    rightItemId: z.string().min(1).optional(),
    splitLinkedAudio: z.boolean().optional(),
    rightAudioItemId: z.string().min(1).optional(),
  }),
  z.object({
    op: z.literal("delete_item"),
    itemId: z.string().min(1),
    deleteLinkedAudio: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("ripple_delete_v1"),
    itemId: z.string().min(1),
    rippleLinkedAudio: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("set_transition"),
    itemId: z.string().min(1),
    transition: TransitionSpecSchema.nullable(),
  }),
  z.object({
    op: z.literal("unlink_audio"),
    videoClipId: z.string().min(1),
    relinkAudioClipId: z.string().min(1).nullable().optional(),
  }),
  z.object({
    op: z.literal("set_subtitle_style"),
    patch: SubtitleStyleSchema.partial(),
  }),
  z.object({
    op: z.literal("replace_subtitles"),
    items: z.array(SubtitlePhraseItemSchema),
    rangeStartFrame: z.number().int().nonnegative().optional(),
    rangeEndFrame: z.number().int().nonnegative().optional(),
  }),
  z.object({
    op: z.literal("edit_subtitle_words"),
    itemId: z.string().min(1),
    words: z.array(SubtitleWordSchema),
  }),
  z.object({
    op: z.literal("upsert_asset"),
    asset: MediaAssetSchema,
  }),
  z.object({
    op: z.literal("remove_asset"),
    assetId: z.string().min(1),
  }),
  z.object({
    op: z.literal("pin_reference"),
    pin: ReferencePinSchema,
    addToPinnedRefs: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("remove_reference_pin"),
    pinId: z.string().min(1),
  }),
  z.object({
    op: z.literal("set_ghost_pacing"),
    ghostPacing: GhostPacingSchema.nullable(),
  }),
  z.object({
    op: z.literal("update_cover"),
    patch: CoverConfigSchema.partial(),
  }),
  z.object({
    op: z.literal("update_editorial_brief"),
    patch: EditorialBriefSchema.partial(),
  }),
  z.object({
    op: z.literal("publish_review_notes"),
    notes: z.array(EditorialReviewNoteSchema),
    mode: z.enum(["replace", "append", "merge"]).optional(),
    lastAuditedRevision: z.number().int().nonnegative().nullable().optional(),
    lastAuditPacketPath: z.string().nullable().optional(),
  }),
  z.object({
    op: z.literal("set_review_note_status"),
    noteId: z.string().min(1),
    status: EditorialReviewStatusSchema,
  }),
  z.object({
    op: z.literal("add_track"),
    track: z.object({
      id: TrackIdSchema,
      name: z.string().min(1),
      kind: TrackKindSchema,
    }),
  }),
  z.object({
    op: z.literal("remove_track"),
    trackId: TrackIdSchema,
  }),
  z.object({
    op: z.literal("update_track"),
    trackId: TrackIdSchema,
    patch: z.object({
      name: z.string().min(1).optional(),
      muted: z.boolean().nullable().optional(),
      locked: z.boolean().nullable().optional(),
      visible: z.boolean().nullable().optional(),
      gainDb: z.number().min(-48).max(24).nullable().optional(),
      audioFx: AudioFxSchema.nullable().optional(),
    }),
  }),
  z.object({
    op: z.literal("set_optical_finish"),
    opticalFinish: OpticalFinishConfigSchema.nullable(),
  }),
  z.object({
    op: z.literal("set_clip_wgpu_grade"),
    itemId: z.string().min(1),
    wgpuGrade: WgpuClipGradeSchema.nullable(),
  }),
  z.object({
    op: z.literal("set_wgpu_optical"),
    wgpuOptical: WgpuOpticalConfigSchema.nullable(),
  }),
]);

export const ConformedClipEntrySchema = z.object({
  conformedPath: z.string().min(1),
  winStartFrame: z.number().int().nonnegative().default(0),
});
export type ConformedClipEntry = z.infer<typeof ConformedClipEntrySchema>;

export const ProjectDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  projectId: z.string().min(1),
  revision: z.number().int().min(1),
  updatedAt: z.string(),
  meta: z.object({
    title: z.string(),
    dayFolder: z.string(),
    rawDayFolder: z.string(),
    editDir: z.string(),
    fps: z.union([z.literal(24), z.literal(30)]),
    width: z.literal(1080),
    height: z.literal(1920),
    gpxStats: GpxStatsSchema.optional(),
    domain: z.enum(["outdoor", "fitness", "reflection", "explainer"]).optional(),
    letterboxAspect: z.number().nonnegative().optional(),
    gradeMode: GradeModeSchema.optional(),
    dualStemTrendingExport: z.boolean().optional(),
    conceptBriefPath: z.string().optional(),
    opticalFinish: OpticalFinishConfigSchema.optional(),
    wgpuOptical: WgpuOpticalConfigSchema.optional(),
    colorStripManifestPath: z.string().optional(),
    gradedClipsByClipId: z.record(z.string(), ConformedClipEntrySchema).optional(),
  }),
  assets: z.record(z.string(), MediaAssetSchema),
  tracks: z.array(TrackSchema),
  subtitleStyle: SubtitleStyleSchema,
  audioMix: AudioMixSchema,
  references: z.object({
    pinnedRefIds: z.array(z.string()),
    ghostPacing: GhostPacingSchema.optional(),
    pins: z.array(ReferencePinSchema),
  }),
  cover: CoverConfigSchema,
  editorialReview: z.object({
    brief: EditorialBriefSchema,
    lastAuditPacketPath: z.string().optional(),
    lastAuditedRevision: z.number().int().nonnegative().optional(),
    notes: z.array(EditorialReviewNoteSchema),
    annotations: z.array(TimelineAnnotationSchema).default([]),
  }),
});

export type ProjectDocument = z.infer<typeof ProjectDocumentSchema>;

export interface FinishClipInfo {
  clipId: string;
  assetId: string;
  filename: string;
  type: "video" | "photo";
  startFrame: number;
  durationInFrames: number;
  trimBeforeFrames: number;
  fps: number;
  sourceKind: "orico_1080p" | "proxy_fallback";
  sourcePath: string;
  framePngPath: string;
  frameUrl: string;
  conformedPath?: string;
  conformedUrl?: string;
  videoUrl?: string;
  letterboxAspect?: number;
  grade?: ClipGrade;
  wgpuGrade?: WgpuClipGrade;
}

export interface FinishConformResult {
  ok: true;
  projectId: string;
  oricoMounted: boolean;
  oricoCount: number;
  proxyFallbackCount: number;
  clips: FinishClipInfo[];
  opticalFinish?: OpticalFinishConfig;
  wgpuOptical?: WgpuOpticalConfig;
}

export interface CreateEmptyProjectParams {
  projectId: string;
  title: string;
  dayFolder: string;
  rawDayFolder: string;
  editDir: string;
  fps?: 24 | 30;
  gpxStats?: GpxStats;
  eyebrowText?: string;
  headlineText?: string;
}

export function createEmptyProject(params: CreateEmptyProjectParams): ProjectDocument {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    projectId: params.projectId,
    revision: 1,
    updatedAt: now,
    meta: {
      title: params.title,
      dayFolder: params.dayFolder,
      rawDayFolder: params.rawDayFolder,
      editDir: params.editDir,
      fps: params.fps ?? 24,
      width: 1080,
      height: 1920,
      ...(params.gpxStats ? { gpxStats: params.gpxStats } : {}),
    },
    assets: {},
    tracks: CANONICAL_TRACKS.map((t) => ({
      id: t.id,
      name: t.name,
      kind: t.kind,
      muted: false,
      locked: false,
      visible: true,
      items: [],
    })),
    subtitleStyle: {
      preset: "alpine_marigold",
      fontFamily: "Avenir Next",
      fontSizePx: 46,
      activeColorHex: "#FFA526",
      spokenColorRgba: "rgba(252,251,248,0.84)",
      upcomingColorRgba: "rgba(252,251,248,0.57)",
      yPercent: 68,
      maxWidthPercent: 80,
      maxWordsPerPhrase: 6,
      glowIntensity: 0.45,
    },
    audioMix: {
      targetLufs: -15.0,
      truePeakDb: -1.2,
      musicDuckUnderSpeech: 0.42,
      airBedGainDb: -26.0,
    },
    references: {
      pinnedRefIds: [],
      pins: [],
    },
    cover: {
      depthCutoff: 0.5,
      depthFeather: 0.04,
      eyebrowText: params.eyebrowText ?? "PYRENEES · HRP",
      headlineText: params.headlineText ?? params.title.toUpperCase(),
      headlineYPercent: 22,
      headlineScale: 1.0,
      colorHex: "#FFFFFF",
    },
    editorialReview: {
      brief: {
        creativeDirection: "",
      },
      notes: [],
      annotations: [],
    },
  };
}
