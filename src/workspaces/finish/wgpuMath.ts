import {
  createDefaultWgpuClipGrade,
  createDefaultWgpuMaskLayerGrade,
  createDefaultWgpuOptical,
  type WgpuClipGrade,
  type WgpuMaskLayer,
  type WgpuOpticalConfig,
  type WgpuRemapSlot,
} from "@shared/schema";

export const MAX_MASK_LAYERS = 4;
export const MAX_REMAP_SLOTS = 10;

export const RAINBOW_360 =
  "linear-gradient(to right, #ff3b30 0%, #ffcc00 17%, #34c759 33%, #32ade6 50%, #007aff 67%, #af52de 83%, #ff3b30 100%)";

export interface WgpuCombinedParams {
  grade: WgpuClipGrade["grade"];
  lut: WgpuClipGrade["lut"];
  masks: WgpuMaskLayer[];
  optical: WgpuOpticalConfig;
}

export interface WgpuViewState {
  viewMode: 0 | 1 | 2 | 3 | 4; // 0=Graded, 1=Split Wipe, 2=Raw, 3=Whites Clip (Alt), 4=Blacks Clip (Meta)
  splitX: number;
  zoom: number;
  panX: number;
  panY: number;
}

export interface ParsedCubeLut {
  size: number;
  dmin: [number, number, number];
  dmax: [number, number, number];
  data: Float32Array;
}

export function createRemapSlot(center = 90, overrides: Partial<WgpuRemapSlot> = {}): WgpuRemapSlot {
  const c = ((Math.round(center) % 360) + 360) % 360;
  return {
    id: `remap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    enabled: true,
    center: c,
    targetHue: c,
    halfWidth: 32,
    feather: 18,
    minSat: 0.14,
    uniformity: 0.85,
    satShift: 0,
    lumShift: 0,
    ...overrides,
  };
}

export function createMaskLayer(
  type: WgpuMaskLayer["type"] = "linear",
  overrides: Partial<WgpuMaskLayer> = {}
): WgpuMaskLayer {
  const defaults: Record<
    string,
    { name: string; protectMtf: boolean; geom: [number, number, number, number]; feather: number; rangeMode?: "luma" | "hue" }
  > = {
    linear: { name: "Sky Gradient", protectMtf: false, geom: [0.5, 0.0, 0.5, 0.44], feather: 0.45 },
    radial: { name: "Radial Spot", protectMtf: false, geom: [0.5, 0.55, 0.3, 0.24], feather: 0.45 },
    range: { name: "Luma / Hue Range", protectMtf: false, rangeMode: "luma", geom: [0.62, 1.0, 210, 35], feather: 0.45 },
    ai_matte: { name: "Subject AI", protectMtf: true, geom: [0.5, 0.0, 0.5, 0.44], feather: 0.35 },
  };
  const base = defaults[type] ?? defaults.linear;
  return {
    id: `mask_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: base.name,
    enabled: true,
    type,
    invert: false,
    showOverlay: false,
    protectMtf: base.protectMtf,
    rangeMode: base.rangeMode ?? "luma",
    geom: [...base.geom] as [number, number, number, number],
    feather: base.feather,
    opacity: 1,
    expand: 0,
    satMin: 0.15,
    mattePath: "",
    matteUrl: "",
    matteStartSec: 0,
    matteDurationSec: 0,
    ...overrides,
    layerGrade: {
      ...createDefaultWgpuMaskLayerGrade(),
      ...(overrides.layerGrade ?? {}),
    },
  };
}

export function normalizeWgpuClipGrade(raw?: Partial<WgpuClipGrade> | null): WgpuClipGrade {
  const def = createDefaultWgpuClipGrade();
  if (!raw) return def;
  return {
    grade: {
      ...def.grade,
      ...(raw.grade ?? {}),
      wheels: { ...def.grade.wheels, ...(raw.grade?.wheels ?? {}) },
      hsl: { ...def.grade.hsl, ...(raw.grade?.hsl ?? {}) },
      curveRegions: { ...def.grade.curveRegions, ...(raw.grade?.curveRegions ?? {}) },
      curvePoints: raw.grade?.curvePoints?.length ? raw.grade.curvePoints : def.grade.curvePoints,
      remaps: Array.isArray(raw.grade?.remaps) ? raw.grade.remaps : [],
    },
    lut: { ...def.lut, ...(raw.lut ?? {}) },
    masks: Array.isArray(raw.masks) ? raw.masks : [],
  };
}

export function normalizeWgpuOptical(raw?: Partial<WgpuOpticalConfig> | null): WgpuOpticalConfig {
  const def = createDefaultWgpuOptical();
  return raw ? { ...def, ...raw } : def;
}

export function isWgpuGradeModified(clip?: WgpuClipGrade | null): boolean {
  if (!clip) return false;
  if (clip.lut?.enabled && clip.lut.path) return true;
  if (clip.masks?.some((m) => m.enabled && m.type !== "off")) return true;
  const g = clip.grade;
  if (!g || !g.enabled) return false;
  const eps = 0.004;
  if (
    Math.abs(g.temp) > eps || Math.abs(g.tint) > eps || Math.abs(g.exposure) > eps ||
    Math.abs(g.contrast) > eps || Math.abs(g.highlights) > eps || Math.abs(g.shadows) > eps ||
    Math.abs(g.whites) > eps || Math.abs(g.blacks) > eps || Math.abs(g.dehaze) > eps ||
    Math.abs(g.vibrance) > eps || Math.abs(g.saturation) > eps || Math.abs(g.kneeStart - 0.9) > 0.01
  ) {
    return true;
  }
  for (const w of Object.values(g.wheels)) {
    if (w.some((v) => Math.abs(v) > eps)) return true;
  }
  for (const h of Object.values(g.hsl)) {
    if (h.some((v) => Math.abs(v) > eps)) return true;
  }
  if (Object.values(g.curveRegions).some((v) => Math.abs(v) > eps)) return true;
  if (g.curvePoints.length !== 2 || g.curvePoints.some(([x, y]) => Math.abs(x - y) > 0.004)) return true;
  if (g.remaps.some((r) => r.enabled)) return true;
  return false;
}

export function isWgpuOpticalActive(opt?: WgpuOpticalConfig | null): boolean {
  if (!opt) return false;
  return Boolean(
    opt.softnessEnabled || opt.diffusionEnabled || opt.halationEnabled ||
    opt.ghostEnabled || opt.grainEnabled || opt.coolSplitEnabled
  );
}

/** Exact Effects Lab Capture One / DxO Ring Wheel RGB <-> Polar conversions (matches grade.wgsl). */
export function wheelRgbToXY(arr?: [number, number, number, number] | number[]): { x: number; y: number } {
  const r = arr?.[0] ?? 0;
  const g = arr?.[1] ?? 0;
  const b = arr?.[2] ?? 0;
  const x = Math.max(-1, Math.min(1, (r - 0.5 * (g + b)) / 0.975));
  const y = Math.max(-1, Math.min(1, ((g - b) * 0.8660254) / 0.975));
  return { x, y };
}

export function polarToWheelRgb(deg: number, mag: number): [number, number, number] {
  const rad = ((((deg % 360) + 360) % 360) * Math.PI) / 180;
  const scale = Math.max(0, Math.min(1, mag)) * 0.65;
  return [
    Math.cos(rad) * scale,
    Math.cos(rad - (2 * Math.PI) / 3) * scale,
    Math.cos(rad + (2 * Math.PI) / 3) * scale,
  ];
}

export function hueGradientCss(baseHue: number): string {
  const stops: string[] = [];
  for (let i = 0; i <= 6; i++) {
    const h = (baseHue - 60 + i * 20 + 360) % 360;
    stops.push(`hsl(${h}, 92%, 54%) ${Math.round((i / 6) * 100)}%`);
  }
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

export function satGradientCss(baseHue: number, hueOffset: number): string {
  const shifted = (((baseHue + hueOffset) % 360) + 360) % 360;
  return `linear-gradient(to right, #4a4f5c 0%, hsl(${Math.round(shifted)}, 50%, 50%) 50%, hsl(${Math.round(shifted)}, 95%, 54%) 100%)`;
}

export function rgbToHsv(r255: number, g255: number, b255: number): { h: number; s: number; v: number } {
  const r = r255 / 255;
  const g = g255 / 255;
  const b = b255 / 255;
  const cmax = Math.max(r, g, b);
  const cmin = Math.min(r, g, b);
  const d = cmax - cmin;
  let h = 0;
  if (d > 1e-6) {
    if (cmax === r) h = ((((g - b) / d) % 6) + 6) % 6;
    else if (cmax === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  const s = cmax > 1e-6 ? d / cmax : 0;
  return { h, s, v: cmax };
}

export function hslToHex(hDeg: number, sFrac: number, lFrac = 0.52): string {
  const h = ((hDeg % 360) + 360) % 360;
  const s = Math.max(0, Math.min(1, sFrac));
  const c = (1 - Math.abs(2 * lFrac - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = lFrac - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const hex2 = (n: number) => Math.round(Math.max(0, Math.min(255, (n + m) * 255))).toString(16).padStart(2, "0");
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`.toUpperCase();
}

export function hexToHueSat(hex: string): { deg: number; mag: number } | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  let h = 0;
  if (d > 1e-5) {
    if (mx === r) h = ((((g - b) / d) % 6) + 6) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  const l = (mx + mn) / 2;
  const s = d > 1e-5 ? d / (1 - Math.abs(2 * l - 1)) : 0;
  return { deg: h, mag: Math.min(1, s) };
}

export function hueShortName(deg: number): string {
  const h = ((deg % 360) + 360) % 360;
  if (h < 20 || h >= 342) return "Red";
  if (h < 46) return "Orange";
  if (h < 72) return "Yellow";
  if (h < 158) return "Green";
  if (h < 200) return "Cyan";
  if (h < 252) return "Blue";
  if (h < 296) return "Purple";
  return "Pink";
}

/** Fritsch-Carlson monotone cubic spline + 4 Lightroom regions -> 256-entry Float32Array (1:1 with python/wgpu_params.py). */
export function buildMonotoneCurveLut(
  points: Array<[number, number]>,
  regions?: { highlights: number; lights: number; darks: number; shadows: number } | null
): Float32Array {
  const sorted = (points?.length ? points : ([[0, 0], [1, 1]] as Array<[number, number]>))
    .map(([x, y]): [number, number] => [Math.max(0, Math.min(1, Number(x))), Math.max(0, Math.min(1, Number(y)))])
    .sort((a, b) => a[0] - b[0]);
  const clean: Array<[number, number]> = [];
  for (const pt of sorted) {
    if (!clean.length || pt[0] - clean[clean.length - 1][0] > 1e-4) clean.push(pt);
  }
  const lut = new Float32Array(256);
  if (clean.length < 2) {
    for (let i = 0; i < 256; i++) lut[i] = i / 255;
    return lut;
  }
  const n = clean.length;
  const xs = clean.map((p) => p[0]);
  const ys = clean.map((p) => p[1]);
  const dx: number[] = [];
  const sec: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(xs[i + 1] - xs[i]);
    sec.push((ys[i + 1] - ys[i]) / Math.max(dx[i], 1e-6));
  }
  const m = new Array<number>(n).fill(0);
  m[0] = sec[0];
  m[n - 1] = sec[n - 2];
  for (let i = 1; i < n - 1; i++) {
    m[i] = sec[i - 1] * sec[i] <= 0 ? 0 : (sec[i - 1] + sec[i]) * 0.5;
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(sec[i]) < 1e-6) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / sec[i];
      const b = m[i + 1] / sec[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const t = 3 / h;
        m[i] = t * a * sec[i];
        m[i + 1] = t * b * sec[i];
      }
    }
  }
  let seg = 0;
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    if (x <= xs[0]) { lut[i] = ys[0]; continue; }
    if (x >= xs[n - 1]) { lut[i] = ys[n - 1]; continue; }
    while (seg < n - 2 && x > xs[seg + 1]) seg++;
    const h = Math.max(dx[seg], 1e-6);
    const t = (x - xs[seg]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    let val =
      (2 * t3 - 3 * t2 + 1) * ys[seg] +
      (t3 - 2 * t2 + t) * h * m[seg] +
      (-2 * t3 + 3 * t2) * ys[seg + 1] +
      (t3 - t2) * h * m[seg + 1];
    if (regions) {
      val +=
        (regions.shadows || 0) * 0.22 * Math.exp(-(((x - 0.12) / 0.15) ** 2)) +
        (regions.darks || 0) * 0.22 * Math.exp(-(((x - 0.34) / 0.17) ** 2)) +
        (regions.lights || 0) * 0.22 * Math.exp(-(((x - 0.66) / 0.17) ** 2)) +
        (regions.highlights || 0) * 0.22 * Math.exp(-(((x - 0.88) / 0.15) ** 2));
    }
    lut[i] = Math.max(0, Math.min(1, val));
  }
  return lut;
}

export function gaussianWeights(sigma: number, radius: number): Float32Array {
  const r = Math.max(1, Math.min(15, radius));
  const raw: number[] = [];
  for (let k = 0; k <= r; k++) raw.push(Math.exp(-0.5 * (k / Math.max(sigma, 0.1)) ** 2));
  let norm = raw[0];
  for (let k = 1; k < raw.length; k++) norm += 2 * raw[k];
  const out = new Float32Array(16);
  for (let k = 0; k < raw.length; k++) out[k] = raw[k] / norm;
  return out;
}

export function parseCubeText(text: string): ParsedCubeLut {
  let size = 0;
  let dmin: [number, number, number] = [0, 0, 0];
  let dmax: [number, number, number] = [1, 1, 1];
  const vals: number[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const head = parts[0].toUpperCase();
    if (head === "TITLE") continue;
    if (head === "LUT_3D_SIZE" && parts.length >= 2) { size = parseInt(parts[1], 10); continue; }
    if (head === "DOMAIN_MIN" && parts.length >= 4) {
      dmin = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
      continue;
    }
    if (head === "DOMAIN_MAX" && parts.length >= 4) {
      dmax = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
      continue;
    }
    if (parts.length >= 3) {
      const r = Number(parts[0]), g = Number(parts[1]), b = Number(parts[2]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        vals.push(r, g, b, 1.0);
      }
    }
  }
  if (size < 2 || vals.length < size * size * size * 4) {
    throw new Error(`Invalid .cube LUT (size=${size}, entries=${vals.length / 4})`);
  }
  return { size, dmin, dmax, data: new Float32Array(vals.slice(0, size * size * size * 4)) };
}

/** Exact Effects Lab GPU Scope Renderer (plane 0 = Luma, planes 1..3 = R/G/B, 25/50/75% graticule). */
export function drawScopeCanvas(
  data: Uint32Array,
  cols: number,
  rows: number,
  mode: "parade" | "luma",
  canvas: HTMLCanvasElement | null
): void {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const cw = cols * 3;
  const ch = rows;
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const plane = cols * rows;
  const img = ctx.createImageData(cw, ch);
  const d = img.data;

  for (const frac of [0.25, 0.5, 0.75]) {
    const gy = Math.floor((1 - frac) * (ch - 1));
    for (let x = 0; x < cw; x++) {
      const o = (gy * cw + x) * 4;
      d[o] = 35; d[o + 1] = 42; d[o + 2] = 56; d[o + 3] = 255;
    }
  }

  if (mode === "luma") {
    for (let r = 0; r < rows; r++) {
      const y = rows - 1 - r;
      for (let c = 0; c < cols; c++) {
        const cnt = data[r * cols + c];
        if (!cnt) continue;
        const lum = Math.min(255, Math.floor(Math.log1p(cnt) * 62));
        const x0 = c * 3;
        for (let k = 0; k < 3; k++) {
          const o = (y * cw + x0 + k) * 4;
          d[o] = Math.min(255, Math.floor(lum * 0.85));
          d[o + 1] = lum;
          d[o + 2] = Math.min(255, Math.floor(lum * 0.92));
          d[o + 3] = 255;
        }
      }
    }
  } else {
    const colors: Array<[number, number, number]> = [
      [1.0, 0.28, 0.25],
      [0.24, 0.95, 0.42],
      [0.25, 0.62, 1.0],
    ];
    for (let chIdx = 0; chIdx < 3; chIdx++) {
      const base = (chIdx + 1) * plane;
      const colOffset = chIdx * cols;
      const [cr, cg, cb] = colors[chIdx];
      for (let r = 0; r < rows; r++) {
        const y = rows - 1 - r;
        for (let c = 0; c < cols; c++) {
          const cnt = data[base + r * cols + c];
          if (!cnt) continue;
          const v = Math.min(255, Math.floor(Math.log1p(cnt) * 66));
          const o = (y * cw + colOffset + c) * 4;
          d[o] = Math.min(255, Math.floor(v * cr));
          d[o + 1] = Math.min(255, Math.floor(v * cg));
          d[o + 2] = Math.min(255, Math.floor(v * cb));
          d[o + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

export type LookPresetId = "neutral" | "film35" | "chungking" | "alpine";

export function buildLookPreset(id: LookPresetId): { clip: WgpuClipGrade; optical: WgpuOpticalConfig } {
  const clip = createDefaultWgpuClipGrade();
  const optical = createDefaultWgpuOptical();
  if (id === "neutral") return { clip, optical };
  if (id === "film35") {
    clip.grade.contrast = 0.1;
    clip.grade.highlights = -0.1;
    clip.grade.shadows = -0.06;
    clip.grade.vibrance = 0.12;
    clip.grade.kneeStart = 0.86;
    Object.assign(optical, {
      softnessEnabled: true, softness: 0.35, mtfProtect: 0.9,
      diffusionEnabled: true, diffusion: 0.44, diffusionThreshold: 0.32,
      halationEnabled: true, halation: 0.95, halationThreshold: 0.54, halationHue: 10, halationSat: 0.94, halationSpread: 0.72,
      ghostEnabled: true, ghostStrength: 0.45, ghostOffset: 7.0, ghostAngle: 15, ghostMode: 0 as const, ghostSpread: 0.45,
      grainEnabled: true, grain: 0.34,
    });
    return { clip, optical };
  }
  if (id === "chungking") {
    clip.grade.temp = -0.08;
    clip.grade.contrast = 0.14;
    clip.grade.highlights = -0.08;
    clip.grade.shadows = -0.06;
    clip.grade.kneeStart = 0.85;
    clip.lut = { enabled: true, path: "kodak_2383_cool.cube", intensity: 0.55 };
    Object.assign(optical, {
      softnessEnabled: true, softness: 0.52, mtfProtect: 0.9,
      diffusionEnabled: true, diffusion: 0.55, diffusionThreshold: 0.3,
      halationEnabled: true, halation: 1.25, halationThreshold: 0.5, halationHue: 195, halationSat: 0.9, halationSpread: 0.8,
      ghostEnabled: true, ghostStrength: 0.75, ghostOffset: 10.0, ghostAngle: 12, ghostMode: 0 as const, ghostSpread: 0.5,
      coolSplitEnabled: true, coolSplit: 0.55,
      grainEnabled: true, grain: 0.36,
    });
    return { clip, optical };
  }
  clip.grade.dehaze = 0.2;
  clip.grade.contrast = 0.12;
  clip.grade.vibrance = 0.14;
  clip.grade.kneeStart = 0.88;
  clip.lut = { enabled: true, path: "fuji_alpine_chrome.cube", intensity: 0.6 };
  Object.assign(optical, {
    softnessEnabled: true, softness: 0.18,
    halationEnabled: true, halation: 0.35, halationThreshold: 0.66, halationHue: 22, halationSat: 0.85,
    grainEnabled: true, grain: 0.2,
  });
  return { clip, optical };
}
