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

export interface WgpuCombinedParams {
  grade: WgpuClipGrade["grade"];
  lut: WgpuClipGrade["lut"];
  masks: WgpuMaskLayer[];
  optical: WgpuOpticalConfig;
}

export interface WgpuViewState {
  viewMode: 0 | 1 | 2; // 0 = graded, 1 = split, 2 = raw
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

export function createRemapSlot(center = 120, overrides: Partial<WgpuRemapSlot> = {}): WgpuRemapSlot {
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
      wheels: {
        ...def.grade.wheels,
        ...(raw.grade?.wheels ?? {}),
      },
      hsl: {
        ...def.grade.hsl,
        ...(raw.grade?.hsl ?? {}),
      },
      curveRegions: {
        ...def.grade.curveRegions,
        ...(raw.grade?.curveRegions ?? {}),
      },
      curvePoints: raw.grade?.curvePoints?.length ? raw.grade.curvePoints : def.grade.curvePoints,
      remaps: Array.isArray(raw.grade?.remaps) ? raw.grade.remaps : [],
    },
    lut: {
      ...def.lut,
      ...(raw.lut ?? {}),
    },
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

/** Fritsch-Carlson monotone cubic spline + 4 Lightroom regions -> 256-entry Float32Array (1:1 with python/wgpu_params.py). */
export function buildMonotoneCurveLut(
  points: Array<[number, number]>,
  regions?: { highlights: number; lights: number; darks: number; shadows: number } | null
): Float32Array {
  const sorted = (points?.length ? points : [[0, 0], [1, 1]] as Array<[number, number]>)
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

export function rgbToHueSat(r: number, g: number, b: number): { hue: number; sat: number; lum: number } {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const d = max - min;
  let hue = 0;
  if (d > 1e-5) {
    if (max === rn) hue = (((gn - bn) / d) % 6) * 60;
    else if (max === gn) hue = ((bn - rn) / d + 2) * 60;
    else hue = ((rn - gn) / d + 4) * 60;
  }
  if (hue < 0) hue += 360;
  const sat = max > 1e-5 ? d / max : 0;
  const lum = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn;
  return { hue: Math.round(hue) % 360, sat, lum };
}

export function hueToHex(hueDeg: number, sat = 0.88, light = 0.54): string {
  const h = (((hueDeg % 360) + 360) % 360) / 360;
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  const f = (t: number) => {
    const tt = ((t % 1) + 1) % 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const hex = (x: number) => Math.round(x * 255).toString(16).padStart(2, "0");
  return `#${hex(f(h + 1 / 3))}${hex(f(h))}${hex(f(h - 1 / 3))}`;
}

export function hexToHue(hex: string): number | null {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return rgbToHueSat(r, g, b).hue;
}

export function drawScopeCanvases(
  data: Uint32Array,
  cols: number,
  rows: number,
  lumaCanvas: HTMLCanvasElement | null,
  paradeCanvas: HTMLCanvasElement | null
): void {
  const plane = cols * rows;
  if (lumaCanvas) {
    const ctx = lumaCanvas.getContext("2d");
    if (ctx) {
      if (lumaCanvas.width !== cols || lumaCanvas.height !== rows) {
        lumaCanvas.width = cols;
        lumaCanvas.height = rows;
      }
      const img = ctx.createImageData(cols, rows);
      const px = img.data;
      const base = 3 * plane;
      for (let y = 0; y < rows; y++) {
        const sy = rows - 1 - y;
        for (let x = 0; x < cols; x++) {
          const cnt = data[base + sy * cols + x];
          const v = Math.min(255, Math.round(Math.log1p(cnt) * 58));
          const o = (y * cols + x) * 4;
          px[o] = Math.round(v * 0.92);
          px[o + 1] = Math.round(v * 0.85);
          px[o + 2] = Math.round(v * 0.55);
          px[o + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    }
  }
  if (paradeCanvas) {
    const ctx = paradeCanvas.getContext("2d");
    if (ctx) {
      const pw = cols;
      if (paradeCanvas.width !== pw || paradeCanvas.height !== rows) {
        paradeCanvas.width = pw;
        paradeCanvas.height = rows;
      }
      const img = ctx.createImageData(pw, rows);
      const px = img.data;
      const seg = Math.floor(pw / 3);
      for (let y = 0; y < rows; y++) {
        const sy = rows - 1 - y;
        for (let c = 0; c < 3; c++) {
          const base = c * plane;
          for (let sx = 0; sx < seg; sx++) {
            const srcX = Math.min(cols - 1, Math.floor((sx / seg) * cols));
            const cnt = data[base + sy * cols + srcX];
            const v = Math.min(255, Math.round(Math.log1p(cnt) * 62));
            const o = (y * pw + c * seg + sx) * 4;
            px[o] = c === 0 ? v : Math.round(v * 0.12);
            px[o + 1] = c === 1 ? v : Math.round(v * 0.14);
            px[o + 2] = c === 2 ? v : Math.round(v * 0.16);
            px[o + 3] = 255;
          }
        }
      }
      ctx.putImageData(img, 0, 0);
    }
  }
}

