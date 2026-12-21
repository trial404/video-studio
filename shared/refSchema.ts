import { z } from "zod";

export const ReferenceTagSchema = z.enum([
  "opener",
  "audio-segue",
  "transition",
  "captions",
  "pacing",
  "collage",
  "depth-title",
  "color",
  "story-arc",
  "mode-1-story",
  "mode-2-visual-music",
  "camera-motion",
  "beat-sync",
]);
export type ReferenceTag = z.infer<typeof ReferenceTagSchema>;

export const EditModeSchema = z.enum([
  "mode_1_story",
  "mode_2_visual_music",
  "hybrid",
]);
export type EditMode = z.infer<typeof EditModeSchema>;

export const MotionStyleSchema = z.enum([
  "static",
  "subtle_push_pull",
  "pan_plus_zoom",
  "pan_only",
  "dynamic_handheld",
]);
export type MotionStyle = z.infer<typeof MotionStyleSchema>;

export const PacingCurveSchema = z.enum([
  "accelerating",
  "decelerating",
  "steady",
  "hook_burst_then_calm",
]);
export type PacingCurve = z.infer<typeof PacingCurveSchema>;

export const ReferenceCardSchema = z.object({
  refId: z.string().min(1),
  createdAt: z.string(),
  title: z.string().min(1),
  creator: z.string().optional(),
  sourceFilename: z.string().min(1),
  inSec: z.number().nonnegative(),
  outSec: z.number().positive(),
  durationSec: z.number().positive(),
  tags: z.array(ReferenceTagSchema),
  editMode: EditModeSchema.optional(),
  humanNote: z.string(),
  telemetry: z.object({
    aspectRatio: z.string(),
    fps: z.number().positive(),
    rotation: z.number().optional(),
    letterboxAspect: z.number().nonnegative().optional(),
    frameCount: z.number().optional(),
    phases: z.array(z.object({ kind:z.string(), startSec:z.number(), endSec:z.number(), count:z.number() })).optional(),
    cuts: z.array(
      z.object({
        startFrame: z.number().optional(),
        frames: z.number().optional(),
        transition: z.string().optional(),
        trigger: z.string().optional(),
        nearestTransientDeltaMs: z.number().nullable().optional(),
        motion: z.string().optional(),
        vector: z.array(z.number()).optional(),
        scale: z.string().optional(),
        stems: z.object({voice:z.boolean(), music:z.boolean(), ambience:z.boolean()}).optional(),
        relSec: z.number().nonnegative(),
        shotDurSec: z.number().nonnegative(),
      })
    ),
    avgShotLengthSec: z.number().nonnegative(),
    pacingCurve: PacingCurveSchema,
    audio: z.object({
      onset: z.array(z.number()).optional(),
      transients: z.array(z.object({sec:z.number(),kind:z.string()})).optional(),
      drops: z.array(z.object({sec:z.number(),kind:z.string()})).optional(),
      integratedLufs: z.number(),
      speechWindows: z.array(
        z.object({
          startSec: z.number().nonnegative(),
          endSec: z.number().nonnegative(),
        })
      ),
      musicEntryRelSec: z.number().nullable(),
      voiceMusicOverlapSec: z.number().nonnegative(),
      transientPeaksRelSec: z.array(z.number().nonnegative()),
      bpm: z.number().positive().nullable().optional(),
      beatTimesSec: z.array(z.number().nonnegative()).optional(),
      cutBeatSyncPct: z.number().min(0).max(100).optional(),
    }),
    motion: z
      .object({
        medianScalePctPerSec: z.number().nonnegative(),
        medianPanPctPerSec: z.number().nonnegative(),
        hasSubtleZoom: z.boolean(),
        motionStyle: MotionStyleSchema,
      })
      .optional(),
    captions: z.object({
      wordsPerSecond: z.number().nonnegative(),
      transcript: z.string(),
      words: z.array(
        z.object({
          word: z.string(),
          startSec: z.number().nonnegative(),
          endSec: z.number().nonnegative(),
        })
      ),
    }),
    dominantHexPalette: z.array(z.string()),
  }),
  files: z.object({
    excerptProxyPath: z.string(),
    filmstripPath: z.string(),
    peaksPath: z.string(),
  }),
});

export type ReferenceCard = z.infer<typeof ReferenceCardSchema>;

export const ReferenceIndexEntrySchema = z.object({
  rotation: z.number().optional(),
  refId: z.string().min(1),
  createdAt: z.string(),
  title: z.string().min(1),
  creator: z.string().optional(),
  durationSec: z.number().positive(),
  tags: z.array(ReferenceTagSchema),
  editMode: EditModeSchema.optional(),
  humanNote: z.string(),
  avgShotLengthSec: z.number().nonnegative(),
  pacingCurve: PacingCurveSchema,
  bpm: z.number().positive().nullable().optional(),
  cutBeatSyncPct: z.number().min(0).max(100).optional(),
  motionStyle: MotionStyleSchema.optional(),
  dominantHexPalette: z.array(z.string()),
  cardJsonPath: z.string(),
  excerptProxyPath: z.string(),
  filmstripPath: z.string(),
  peaksPath: z.string(),
});

export type ReferenceIndexEntry = z.infer<typeof ReferenceIndexEntrySchema>;

export const ReferenceIndexSchema = z.object({
  schemaVersion: z.literal(1),
  updatedAt: z.string(),
  cards: z.array(ReferenceIndexEntrySchema),
});

export type ReferenceIndex = z.infer<typeof ReferenceIndexSchema>;
