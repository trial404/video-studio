import { z } from "zod";

const Vec4Schema = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
const CurvePointTupleSchema = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);

export const WgpuRemapSlotSchema = z.object({
  id: z.string().optional(),
  label: z.string().optional(),
  enabled: z.boolean().default(true),
  center: z.number().min(0).max(360).default(120),
  targetHue: z.number().min(0).max(360).default(120),
  halfWidth: z.number().min(4).max(180).default(32),
  feather: z.number().min(0).max(90).default(18),
  minSat: z.number().min(0).max(1).default(0.14),
  uniformity: z.number().min(0).max(1).default(0.85),
  satShift: z.number().min(-1).max(1).default(0),
  lumShift: z.number().min(-1).max(1).default(0),
});
export type WgpuRemapSlot = z.infer<typeof WgpuRemapSlotSchema>;

export const WgpuMaskLayerGradeSchema = z.object({
  temp: z.number().min(-1).max(1).default(0),
  tint: z.number().min(-1).max(1).default(0),
  exposure: z.number().min(-3).max(3).default(0),
  contrast: z.number().min(-1).max(1).default(0),
  highlights: z.number().min(-1).max(1).default(0),
  shadows: z.number().min(-1).max(1).default(0),
  whites: z.number().min(-1).max(1).default(0),
  blacks: z.number().min(-1).max(1).default(0),
  dehaze: z.number().min(-1).max(1).default(0),
  vibrance: z.number().min(-1).max(1).default(0),
  saturation: z.number().min(-1).max(1).default(0),
  hueShift: z.number().min(-180).max(180).default(0),
  tintWheel: Vec4Schema.default([0, 0, 0, 0]),
});
export type WgpuMaskLayerGrade = z.infer<typeof WgpuMaskLayerGradeSchema>;

export const WgpuMaskLayerSchema = z.object({
  id: z.string().min(1),
  name: z.string().default("Mask"),
  type: z.enum(["off", "linear", "radial", "range", "ai_matte"]).default("linear"),
  enabled: z.boolean().default(true),
  invert: z.boolean().default(false),
  showOverlay: z.boolean().default(false),
  protectMtf: z.boolean().default(true),
  rangeMode: z.enum(["luma", "hue"]).default("luma"),
  geom: Vec4Schema.default([0.5, 0.0, 0.5, 0.44]),
  feather: z.number().min(0.01).max(1.5).default(0.45),
  opacity: z.number().min(0).max(1).default(1),
  expand: z.number().min(-1).max(1).default(0),
  satMin: z.number().min(0).max(1).default(0.15),
  mattePath: z.string().default(""),
  matteUrl: z.string().optional(),
  matteStartSec: z.number().optional(),
  matteDurationSec: z.number().optional(),
  layerGrade: WgpuMaskLayerGradeSchema.default({}),
});
export type WgpuMaskLayer = z.infer<typeof WgpuMaskLayerSchema>;

export const WgpuLutConfigSchema = z.object({
  enabled: z.boolean().default(false),
  path: z.string().default(""),
  intensity: z.number().min(0).max(1).default(0.75),
});
export type WgpuLutConfig = z.infer<typeof WgpuLutConfigSchema>;

export const WgpuGradeParamsSchema = z.object({
  enabled: z.boolean().default(true),
  temp: z.number().min(-1).max(1).default(0),
  tint: z.number().min(-1).max(1).default(0),
  exposure: z.number().min(-3).max(3).default(0),
  contrast: z.number().min(-1).max(1).default(0),
  highlights: z.number().min(-1).max(1).default(0),
  shadows: z.number().min(-1).max(1).default(0),
  whites: z.number().min(-1).max(1).default(0),
  blacks: z.number().min(-1).max(1).default(0),
  dehaze: z.number().min(-1).max(1).default(0),
  vibrance: z.number().min(-1).max(1).default(0),
  saturation: z.number().min(-1).max(1).default(0),
  kneeStart: z.number().min(0.5).max(1).default(0.9),
  wheels: z
    .object({
      shadow: Vec4Schema.default([0, 0, 0, 0]),
      midtone: Vec4Schema.default([0, 0, 0, 0]),
      highlight: Vec4Schema.default([0, 0, 0, 0]),
      master: Vec4Schema.default([0, 0, 0, 0]),
    })
    .default({}),
  hsl: z
    .object({
      red: Vec3Schema.default([0, 0, 0]),
      orange: Vec3Schema.default([0, 0, 0]),
      yellow: Vec3Schema.default([0, 0, 0]),
      green: Vec3Schema.default([0, 0, 0]),
      blue: Vec3Schema.default([0, 0, 0]),
      purple: Vec3Schema.default([0, 0, 0]),
    })
    .default({}),
  curvePoints: z.array(CurvePointTupleSchema).min(2).default([
    [0, 0],
    [1, 1],
  ]),
  curveRegions: z
    .object({
      highlights: z.number().min(-1).max(1).default(0),
      lights: z.number().min(-1).max(1).default(0),
      darks: z.number().min(-1).max(1).default(0),
      shadows: z.number().min(-1).max(1).default(0),
    })
    .default({}),
  isolateSlot: z.number().int().min(0).max(10).default(0),
  remaps: z.array(WgpuRemapSlotSchema).max(10).default([]),
});
export type WgpuGradeParams = z.infer<typeof WgpuGradeParamsSchema>;

/** Per-clip WebGPU grading bundle (stored optionally on VideoClipItem / PhotoClipItem). */
export const WgpuClipGradeSchema = z.object({
  grade: WgpuGradeParamsSchema.default({}),
  lut: WgpuLutConfigSchema.default({}),
  masks: z.array(WgpuMaskLayerSchema).max(4).default([]),
});
export type WgpuClipGrade = z.infer<typeof WgpuClipGradeSchema>;

/** Global post-concat WebGPU optical film finish (stored optionally on ProjectDocument.meta). */
export const WgpuOpticalConfigSchema = z.object({
  softnessEnabled: z.boolean().default(false),
  softness: z.number().min(0).max(1.5).default(0.35),
  mtfProtect: z.number().min(0).max(1).default(0.85),
  diffusionEnabled: z.boolean().default(false),
  diffusion: z.number().min(0).max(1.5).default(0.45),
  diffusionThreshold: z.number().min(0).max(1).default(0.35),
  halationEnabled: z.boolean().default(false),
  halation: z.number().min(0).max(2).default(0.85),
  halationThreshold: z.number().min(0).max(1).default(0.55),
  halationHue: z.number().min(0).max(360).default(10),
  halationSat: z.number().min(0).max(1).default(0.92),
  halationSpread: z.number().min(0).max(1).default(0.65),
  ghostEnabled: z.boolean().default(false),
  ghostStrength: z.number().min(0).max(2).default(0.55),
  ghostOffset: z.number().min(0).max(40).default(8),
  ghostAngle: z.number().min(-180).max(360).default(15),
  ghostMode: z.union([z.literal(0), z.literal(1), z.literal(2)]).default(0),
  ghostSpread: z.number().min(0).max(1).default(0.45),
  ghostHueA: z.number().min(0).max(360).default(345),
  ghostHueB: z.number().min(0).max(360).default(188),
  ghostSat: z.number().min(0).max(1).default(0.92),
  previewMap: z.boolean().default(false),
  grainEnabled: z.boolean().default(false),
  grain: z.number().min(0).max(1.5).default(0.35),
  coolSplitEnabled: z.boolean().default(false),
  coolSplit: z.number().min(0).max(1.5).default(0.35),
  keepTitlesCrisp: z.boolean().default(true),
});
export type WgpuOpticalConfig = z.infer<typeof WgpuOpticalConfigSchema>;

export function createDefaultWgpuMaskLayerGrade(): WgpuMaskLayerGrade {
  return WgpuMaskLayerGradeSchema.parse({});
}

export function createDefaultWgpuClipGrade(): WgpuClipGrade {
  return WgpuClipGradeSchema.parse({});
}

export function createDefaultWgpuOptical(): WgpuOpticalConfig {
  return WgpuOpticalConfigSchema.parse({});
}


