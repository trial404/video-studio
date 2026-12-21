import type { WgpuMaskLayer } from "@shared/schema";
import {
  buildMonotoneCurveLut,
  gaussianWeights,
  MAX_MASK_LAYERS,
  MAX_REMAP_SLOTS,
  type ParsedCubeLut,
  type WgpuCombinedParams,
  type WgpuViewState,
} from "./wgpuMath";

export * from "./wgpuMath";

export class WebGpuEffectsEngine {
  canvas: HTMLCanvasElement;
  device: any = null;
  ctx: any = null;
  format = "bgra8unorm";
  width = 0;
  height = 0;
  halfW = 1;
  halfH = 1;
  qtrW = 1;
  qtrH = 1;
  scopeCols = 256;
  scopeRows = 128;
  scopeReading = false;
  lastScopeData: Uint32Array | null = null;
  hasUploadedSource = false;
  adapterLabel = "WebGPU";
  lastGpuError = "";
  lutInfo = { size: 2, dmin: [0, 0, 0] as [number, number, number], dmax: [1, 1, 1] as [number, number, number], loadedKey: "" };

  private pipeUpload: any;
  private pipeUploadMatte: any;
  private pipeGrade: any;
  private pipeMask: any;
  private pipeLut: any;
  private pipeDown: any;
  private pipeGauss: any;
  private pipeExtract: any;
  private pipeComp: any;
  private pipeScope: any;
  private pipeDisplay: any;

  private uUpload: any;
  private uGrade: any;
  private uGradeLayers: any[] = [];
  private bufRemaps: any;
  private bufRemapsLayers: any[] = [];
  private uMasks: any[] = [];
  private uUploadMattes: any[] = [];
  private uLut: any;
  private uOpt: any;
  private uDisplay: any;
  private uScope: any;
  private bufCurve: any;
  private bufCurveIdent: any;
  private bufLut: any;
  private bufScope: any;
  private bufScopeRead: any;
  private zeroScope = new Uint32Array(4 * 256 * 128);

  private matteSizes = Array.from({ length: MAX_MASK_LAYERS }, () => ({ w: 1, h: 1 }));
  private matteTexs: any[] = Array.from({ length: MAX_MASK_LAYERS }, () => null);
  private bufMattes: any[] = [];
  private bgUploadMattes: any[] = Array.from({ length: MAX_MASK_LAYERS }, () => null);

  private srcTex: any;
  private bufRaw: any;
  private bufA: any;
  private bufB: any;
  private bufLayer: any;
  private bufMaskCov: any;
  private bufHalfA: any;
  private bufHalfB: any;
  private bufQtrA: any;
  private bufQtrB: any;

  private uHalfH: any;
  private uHalfV: any;
  private uDownQtr: any;
  private uQtrH: any;
  private uQtrV: any;

  private bgUpload: any;
  private bgGrade: any;
  private bgGradeLayersFromA: any[] = [];
  private bgGradeLayersFromB: any[] = [];
  private bgMasksFromA: any[] = [];
  private bgMasksFromB: any[] = [];
  private bgLutFromA: any;
  private bgLutFromB: any;
  private bgExtractA: any;
  private bgExtractB: any;
  private bgHalfH: any;
  private bgHalfV: any;
  private bgDownQtr: any;
  private bgQtrH: any;
  private bgQtrV: any;
  private bgCompFromA: any;
  private bgCompFromB: any;
  private bgDisplayA: any;
  private bgDisplayB: any;
  private bgScopeA: any;
  private bgScopeB: any;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  async init(): Promise<void> {
    const gpu = (navigator as any).gpu;
    if (!gpu) {
      throw new Error("WebGPU is unavailable in this browser. Open Video Studio in Chrome/Edge on macOS.");
    }
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("No WebGPU GPU adapter found.");
    const info = adapter.info || {};
    this.adapterLabel = info.description || info.architecture || "Apple Silicon WebGPU";
    this.device = await adapter.requestDevice();
    this.device.addEventListener("uncapturederror", (ev: any) => {
      this.lastGpuError = ev?.error?.message || String(ev?.error || "");
      console.error("[WebGPU]", this.lastGpuError);
    });
    this.ctx = this.canvas.getContext("webgpu");
    this.format = gpu.getPreferredCanvasFormat();
    this.ctx.configure({ device: this.device, format: this.format, alphaMode: "opaque" });

    const load = (p: string) =>
      fetch(p).then((r) => {
        if (!r.ok) throw new Error(`Failed loading ${p} (${r.status})`);
        return r.text();
      });
    const [upCode, dispCode, gradeCode, maskCode, upMatteCode, lutCode, blurCode, optCode, scopeCode] =
      await Promise.all([
        load("/api/wgpu/shaders/upload_web.wgsl"),
        load("/api/wgpu/shaders/display_web.wgsl"),
        load("/api/wgpu/shaders/grade.wgsl"),
        load("/api/wgpu/shaders/mask_blend.wgsl"),
        load("/api/wgpu/shaders/upload_matte.wgsl"),
        load("/api/wgpu/shaders/lut3d.wgsl"),
        load("/api/wgpu/shaders/blur.wgsl"),
        load("/api/wgpu/shaders/optical.wgsl"),
        load("/api/wgpu/shaders/scopes.wgsl"),
      ]);

    const compileMod = async (label: string, code: string) => {
      const m = this.device.createShaderModule({ label, code });
      const ci = await m.getCompilationInfo();
      const errs = ci.messages.filter((msg: any) => msg.type === "error");
      if (errs.length) {
        throw new Error(`WGSL compile error in ${label}: ${errs.map((e: any) => `L${e.lineNum}: ${e.message}`).join("; ")}`);
      }
      return m;
    };

    const [modUp, modDisp, modGrade, modMask, modUpMatte, modLut, modBlur, modOpt, modScope] = await Promise.all([
      compileMod("upload_web.wgsl", upCode),
      compileMod("display_web.wgsl", dispCode),
      compileMod("grade.wgsl", gradeCode),
      compileMod("mask_blend.wgsl", maskCode),
      compileMod("upload_matte.wgsl", upMatteCode),
      compileMod("lut3d.wgsl", lutCode),
      compileMod("blur.wgsl", blurCode),
      compileMod("optical.wgsl", optCode),
      compileMod("scopes.wgsl", scopeCode),
    ]);

    this.pipeUpload = this.device.createComputePipeline({ layout: "auto", compute: { module: modUp, entryPoint: "upload_texture" } });
    this.pipeUploadMatte = this.device.createComputePipeline({ layout: "auto", compute: { module: modUpMatte, entryPoint: "upload_matte" } });
    this.pipeGrade = this.device.createComputePipeline({ layout: "auto", compute: { module: modGrade, entryPoint: "main" } });
    this.pipeMask = this.device.createComputePipeline({ layout: "auto", compute: { module: modMask, entryPoint: "main" } });
    this.pipeLut = this.device.createComputePipeline({ layout: "auto", compute: { module: modLut, entryPoint: "main" } });
    this.pipeDown = this.device.createComputePipeline({ layout: "auto", compute: { module: modBlur, entryPoint: "downsample_box" } });
    this.pipeGauss = this.device.createComputePipeline({ layout: "auto", compute: { module: modBlur, entryPoint: "gaussian_1d" } });
    this.pipeExtract = this.device.createComputePipeline({ layout: "auto", compute: { module: modOpt, entryPoint: "extract_linear_half" } });
    this.pipeComp = this.device.createComputePipeline({ layout: "auto", compute: { module: modOpt, entryPoint: "composite_optical" } });
    this.pipeScope = this.device.createComputePipeline({ layout: "auto", compute: { module: modScope, entryPoint: "accumulate" } });
    this.pipeDisplay = this.device.createRenderPipeline({
      layout: "auto",
      vertex: { module: modDisp, entryPoint: "vs_fullscreen" },
      fragment: { module: modDisp, entryPoint: "fs_display", targets: [{ format: this.format }] },
      primitive: { topology: "triangle-list" },
    });

    const BU = (window as any).GPUBufferUsage;
    this.uUpload = this._uBuf(16);
    this.uGrade = this._uBuf(240);
    this.uGradeLayers = Array.from({ length: MAX_MASK_LAYERS }, () => this._uBuf(240));
    this.bufRemaps = this.device.createBuffer({ size: MAX_REMAP_SLOTS * 48, usage: BU.STORAGE | BU.COPY_DST });
    this.bufRemapsLayers = Array.from({ length: MAX_MASK_LAYERS }, () =>
      this.device.createBuffer({ size: MAX_REMAP_SLOTS * 48, usage: BU.STORAGE | BU.COPY_DST })
    );
    this.uMasks = Array.from({ length: MAX_MASK_LAYERS }, () => this._uBuf(80));
    this.uUploadMattes = Array.from({ length: MAX_MASK_LAYERS }, () => this._uBuf(16));
    this.uLut = this._uBuf(64);
    this.uOpt = this._uBuf(112);
    this.uDisplay = this._uBuf(32);
    this.uScope = this._uBuf(16);

    this.bufCurve = this.device.createBuffer({ size: 256 * 4, usage: BU.STORAGE | BU.COPY_DST });
    const identCurve = new Float32Array(256);
    for (let i = 0; i < 256; i++) identCurve[i] = i / 255;
    this.bufCurveIdent = this.device.createBuffer({ size: 256 * 4, usage: BU.STORAGE | BU.COPY_DST });
    this.device.queue.writeBuffer(this.bufCurveIdent, 0, identCurve);

    this.bufMattes = Array.from({ length: MAX_MASK_LAYERS }, () =>
      this.device.createBuffer({ size: 16, usage: BU.STORAGE | BU.COPY_DST })
    );

    const ident = new Float32Array([
      0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1,
      0, 0, 1, 1, 1, 0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1,
    ]);
    this.bufLut = this.device.createBuffer({ size: ident.byteLength, usage: BU.STORAGE | BU.COPY_DST });
    this.device.queue.writeBuffer(this.bufLut, 0, ident);

    const scopeBytes = 4 * this.scopeCols * this.scopeRows * 4;
    this.bufScope = this.device.createBuffer({ size: scopeBytes, usage: BU.STORAGE | BU.COPY_SRC | BU.COPY_DST });
    this.bufScopeRead = this.device.createBuffer({ size: scopeBytes, usage: BU.MAP_READ | BU.COPY_DST });
  }

  private _uBuf(size: number): any {
    const BU = (window as any).GPUBufferUsage;
    return this.device.createBuffer({ size, usage: BU.UNIFORM | BU.COPY_DST });
  }

  private _bg(pipe: any, resources: any[]): any {
    const GPUBuf = (window as any).GPUBuffer;
    return this.device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: resources.map((res, i) => ({
        binding: i,
        resource: GPUBuf && res instanceof GPUBuf ? { buffer: res } : res,
      })),
    });
  }

  private _rebuildMaskBindGroups(slot: number): void {
    if (this.width <= 0) return;
    this.bgMasksFromA[slot] = this._bg(this.pipeMask, [
      this.uMasks[slot], this.bufA, this.bufLayer, this.bufMattes[slot], this.bufB, this.bufMaskCov,
    ]);
    this.bgMasksFromB[slot] = this._bg(this.pipeMask, [
      this.uMasks[slot], this.bufB, this.bufLayer, this.bufMattes[slot], this.bufA, this.bufMaskCov,
    ]);
  }

  setLutData(key: string, parsed: ParsedCubeLut): void {
    if (!this.device) return;
    const BU = (window as any).GPUBufferUsage;
    this.lutInfo = { size: parsed.size, dmin: parsed.dmin, dmax: parsed.dmax, loadedKey: key };
    if (this.bufLut) this.bufLut.destroy();
    this.bufLut = this.device.createBuffer({ size: parsed.data.byteLength, usage: BU.STORAGE | BU.COPY_DST });
    this.device.queue.writeBuffer(this.bufLut, 0, parsed.data);
    if (this.width > 0) {
      this.bgLutFromA = this._bg(this.pipeLut, [this.uLut, this.bufLut, this.bufA, this.bufB]);
      this.bgLutFromB = this._bg(this.pipeLut, [this.uLut, this.bufLut, this.bufB, this.bufA]);
    }
  }

  ensureMatteSize(mw: number, mh: number, slot = 0): void {
    const s = Math.max(0, Math.min(MAX_MASK_LAYERS - 1, slot));
    const cur = this.matteSizes[s];
    if (cur.w === mw && cur.h === mh && this.matteTexs[s]) return;
    const BU = (window as any).GPUBufferUsage;
    const TU = (window as any).GPUTextureUsage;
    this.matteSizes[s] = { w: mw, h: mh };
    if (this.matteTexs[s]) this.matteTexs[s].destroy();
    if (this.bufMattes[s]) this.bufMattes[s].destroy();
    this.matteTexs[s] = this.device.createTexture({
      size: [mw, mh, 1],
      format: "rgba8unorm",
      usage: TU.TEXTURE_BINDING | TU.COPY_DST | TU.RENDER_ATTACHMENT,
    });
    this.bufMattes[s] = this.device.createBuffer({ size: mw * mh * 4, usage: BU.STORAGE | BU.COPY_DST });
    this.device.queue.writeBuffer(this.uUploadMattes[s], 0, new Uint32Array([mw, mh, 0, 0]));
    this.bgUploadMattes[s] = this._bg(this.pipeUploadMatte, [
      this.uUploadMattes[s], this.matteTexs[s].createView(), this.bufMattes[s],
    ]);
    this._rebuildMaskBindGroups(s);
  }

  ensureSize(w: number, h: number): void {
    if (this.width === w && this.height === h) return;
    const BU = (window as any).GPUBufferUsage;
    const TU = (window as any).GPUTextureUsage;
    this.width = w;
    this.height = h;
    this.hasUploadedSource = false;
    this.halfW = Math.max(1, Math.floor(w / 2));
    this.halfH = Math.max(1, Math.floor(h / 2));
    this.qtrW = Math.max(1, Math.floor(this.halfW / 2));
    this.qtrH = Math.max(1, Math.floor(this.halfH / 2));
    this.canvas.width = w;
    this.canvas.height = h;

    for (const obj of [this.srcTex, this.bufRaw, this.bufA, this.bufB, this.bufLayer, this.bufMaskCov, this.bufHalfA, this.bufHalfB, this.bufQtrA, this.bufQtrB]) {
      if (obj) obj.destroy();
    }

    this.srcTex = this.device.createTexture({
      size: [w, h, 1],
      format: "rgba8unorm",
      usage: TU.TEXTURE_BINDING | TU.COPY_DST | TU.RENDER_ATTACHMENT,
    });
    const mkS = (sz: number) => this.device.createBuffer({ size: sz, usage: BU.STORAGE | BU.COPY_SRC });
    this.bufRaw = mkS(w * h * 16);
    this.bufA = mkS(w * h * 16);
    this.bufB = mkS(w * h * 16);
    this.bufLayer = mkS(w * h * 16);
    this.bufMaskCov = mkS(w * h * 4);
    this.bufHalfA = mkS(this.halfW * this.halfH * 16);
    this.bufHalfB = mkS(this.halfW * this.halfH * 16);
    this.bufQtrA = mkS(this.qtrW * this.qtrH * 16);
    this.bufQtrB = mkS(this.qtrW * this.qtrH * 16);

    this.device.queue.writeBuffer(this.uUpload, 0, new Uint32Array([w, h, 0, 0]));
    this.device.queue.writeBuffer(this.uScope, 0, new Uint32Array([w, h, this.scopeCols, this.scopeRows]));

    const mkBlurU = (sw: number, sh: number, dw: number, dh: number, horiz: number, sigma: number, rad: number) => {
      const ab = new ArrayBuffer(96);
      new Uint32Array(ab, 0, 8).set([sw, sh, dw, dh, horiz, rad, 0, 0]);
      new Float32Array(ab, 32, 16).set(gaussianWeights(sigma, rad));
      const b = this._uBuf(96);
      this.device.queue.writeBuffer(b, 0, ab);
      return b;
    };
    this.uHalfH = mkBlurU(this.halfW, this.halfH, this.halfW, this.halfH, 1, 2.2, 6);
    this.uHalfV = mkBlurU(this.halfW, this.halfH, this.halfW, this.halfH, 0, 2.2, 6);
    this.uDownQtr = mkBlurU(this.halfW, this.halfH, this.qtrW, this.qtrH, 0, 1.0, 1);
    this.uQtrH = mkBlurU(this.qtrW, this.qtrH, this.qtrW, this.qtrH, 1, 6.2, 14);
    this.uQtrV = mkBlurU(this.qtrW, this.qtrH, this.qtrW, this.qtrH, 0, 6.2, 14);

    this.bgUpload = this._bg(this.pipeUpload, [this.uUpload, this.srcTex.createView(), this.bufRaw]);
    this.bgGrade = this._bg(this.pipeGrade, [this.uGrade, this.bufRaw, this.bufA, this.bufCurve, this.bufRemaps]);

    for (let i = 0; i < MAX_MASK_LAYERS; i++) {
      this.bgGradeLayersFromA[i] = this._bg(this.pipeGrade, [
        this.uGradeLayers[i], this.bufA, this.bufLayer, this.bufCurveIdent, this.bufRemapsLayers[i],
      ]);
      this.bgGradeLayersFromB[i] = this._bg(this.pipeGrade, [
        this.uGradeLayers[i], this.bufB, this.bufLayer, this.bufCurveIdent, this.bufRemapsLayers[i],
      ]);
      this._rebuildMaskBindGroups(i);
    }

    this.bgLutFromA = this._bg(this.pipeLut, [this.uLut, this.bufLut, this.bufA, this.bufB]);
    this.bgLutFromB = this._bg(this.pipeLut, [this.uLut, this.bufLut, this.bufB, this.bufA]);
    this.bgExtractA = this._bg(this.pipeExtract, [this.uOpt, this.bufA, this.bufHalfA]);
    this.bgExtractB = this._bg(this.pipeExtract, [this.uOpt, this.bufB, this.bufHalfA]);
    this.bgHalfH = this._bg(this.pipeGauss, [this.uHalfH, this.bufHalfA, this.bufHalfB]);
    this.bgHalfV = this._bg(this.pipeGauss, [this.uHalfV, this.bufHalfB, this.bufHalfA]);
    this.bgDownQtr = this._bg(this.pipeDown, [this.uDownQtr, this.bufHalfA, this.bufQtrA]);
    this.bgQtrH = this._bg(this.pipeGauss, [this.uQtrH, this.bufQtrA, this.bufQtrB]);
    this.bgQtrV = this._bg(this.pipeGauss, [this.uQtrV, this.bufQtrB, this.bufQtrA]);
    this.bgCompFromA = this._bg(this.pipeComp, [this.uOpt, this.bufA, this.bufB, this.bufHalfA, this.bufQtrA, this.bufMaskCov]);
    this.bgCompFromB = this._bg(this.pipeComp, [this.uOpt, this.bufB, this.bufA, this.bufHalfA, this.bufQtrA, this.bufMaskCov]);
    this.bgDisplayA = this._bg(this.pipeDisplay, [this.uDisplay, this.bufRaw, this.bufA]);
    this.bgDisplayB = this._bg(this.pipeDisplay, [this.uDisplay, this.bufRaw, this.bufB]);
    this.bgScopeA = this._bg(this.pipeScope, [this.uScope, this.bufA, this.bufScope]);
    this.bgScopeB = this._bg(this.pipeScope, [this.uScope, this.bufB, this.bufScope]);
  }

  private _writeParams(
    params: WgpuCombinedParams,
    activeLayers: WgpuMaskLayer[],
    frameIdx: number,
    viewState: WgpuViewState,
    curTimeSec = 0
  ): { optActive: boolean } {
    const g = params.grade;
    const v4 = (a?: number[]) => [a?.[0] || 0, a?.[1] || 0, a?.[2] || 0, a?.[3] || 0];

    const remaps = (g.remaps || []).slice(0, MAX_REMAP_SLOTS);
    const remapBuf = new Float32Array(MAX_REMAP_SLOTS * 12);
    for (let i = 0; i < remaps.length; i++) {
      const s = remaps[i];
      const targetHue = ((s.targetHue % 360) + 360) % 360;
      remapBuf.set(
        [s.center, s.halfWidth, s.feather, s.minSat, targetHue, s.satShift, s.lumShift, s.enabled ? 1 : 0, s.uniformity, 0, 0, 0],
        i * 12
      );
    }
    this.device.queue.writeBuffer(this.bufRemaps, 0, remapBuf);

    const gab = new ArrayBuffer(240);
    new Uint32Array(gab, 0, 4).set([this.width, this.height, g.enabled ? 1 : 0, 0]);
    new Float32Array(gab, 16, 56).set([
      g.temp, g.tint, g.exposure, g.contrast,
      g.highlights, g.shadows, g.whites, g.blacks,
      g.dehaze, g.vibrance, g.saturation, g.kneeStart,
      ...v4(g.wheels.shadow), ...v4(g.wheels.midtone), ...v4(g.wheels.highlight), ...v4(g.wheels.master),
      ...v4(g.hsl.red), ...v4(g.hsl.orange), ...v4(g.hsl.yellow), ...v4(g.hsl.green), ...v4(g.hsl.blue), ...v4(g.hsl.purple),
      g.isolateSlot || 0, remaps.length, 0, 0,
    ]);
    this.device.queue.writeBuffer(this.uGrade, 0, gab);
    this.device.queue.writeBuffer(this.bufCurve, 0, buildMonotoneCurveLut(g.curvePoints, g.curveRegions));

    const mMap: Record<string, number> = { off: 0, linear: 1, radial: 2, range: 3, ai_matte: 4 };
    let hasAnyMaskCov = false;
    for (let i = 0; i < activeLayers.length; i++) {
      const m = activeLayers[i];
      if (m.protectMtf) hasAnyMaskCov = true;
      const lg = m.layerGrade;
      const layerRemapBuf = new Float32Array(MAX_REMAP_SLOTS * 12);
      let layerRemapCnt = 0;
      if (Math.abs(lg.hueShift || 0) > 1e-4) {
        layerRemapBuf.set([0, 180, 1, 0.05, lg.hueShift, 0, 0, 1, 0, 1, 0, 0], 0);
        layerRemapCnt = 1;
      }
      this.device.queue.writeBuffer(this.bufRemapsLayers[i], 0, layerRemapBuf);

      const lgab = new ArrayBuffer(240);
      new Uint32Array(lgab, 0, 4).set([this.width, this.height, 1, 0]);
      const lgf = new Float32Array(lgab, 16, 56);
      lgf.set([
        lg.temp, lg.tint, lg.exposure, lg.contrast,
        lg.highlights, lg.shadows, lg.whites, lg.blacks,
        lg.dehaze, lg.vibrance, lg.saturation, 1.0,
      ], 0);
      lgf.set(v4(lg.tintWheel), 24);
      lgf.set([0, layerRemapCnt, 0, 0], 52);
      this.device.queue.writeBuffer(this.uGradeLayers[i], 0, lgab);

      const mab = new ArrayBuffer(80);
      const msz = this.matteSizes[i] || { w: 1, h: 1 };
      new Uint32Array(mab, 0, 8).set([
        this.width, this.height, msz.w, msz.h,
        mMap[m.type] || 0, m.invert ? 1 : 0, m.showOverlay ? 1 : 0, m.rangeMode === "hue" ? 1 : 0,
      ]);
      const mStart = m.matteStartSec ?? 0;
      const mDur = m.matteDurationSec ?? 0;
      const outOfMatteWin =
        m.type === "ai_matte" &&
        mStart > 0 &&
        (curTimeSec + 0.001 < mStart || (mDur > 0 && curTimeSec > mStart + mDur + 0.05));
      const effOpacity = outOfMatteWin ? 0 : m.opacity;
      new Float32Array(mab, 32, 12).set([
        m.geom[0], m.geom[1], m.geom[2], m.geom[3],
        m.feather, effOpacity, m.expand, m.satMin,
        i === 0 ? 0 : 1, m.protectMtf ? 1 : 0, 0, 0,
      ]);
      this.device.queue.writeBuffer(this.uMasks[i], 0, mab);
    }

    const lutOn = params.lut.enabled && this.lutInfo.loadedKey ? 1 : 0;
    const lab = new ArrayBuffer(64);
    new Uint32Array(lab, 0, 4).set([this.width, this.height, this.lutInfo.size, lutOn]);
    new Float32Array(lab, 16, 12).set([
      ...this.lutInfo.dmin, 0,
      ...this.lutInfo.dmax, 0,
      params.lut.intensity, 0, 0, 0,
    ]);
    this.device.queue.writeBuffer(this.uLut, 0, lab);

    const o = params.optical;
    let flags = 0;
    if (o.softnessEnabled) flags |= 1;
    if (o.diffusionEnabled) flags |= 2;
    if (o.halationEnabled) flags |= 4;
    if (o.grainEnabled) flags |= 8;
    if (o.coolSplitEnabled) flags |= 16;
    if (o.ghostEnabled) flags |= 32;
    if (o.previewMap) flags |= 64;
    if (hasAnyMaskCov) flags |= 128;

    const oab = new ArrayBuffer(112);
    new Uint32Array(oab, 0, 8).set([
      this.width, this.height, this.halfW, this.halfH,
      this.qtrW, this.qtrH, frameIdx >>> 0, flags,
    ]);
    new Float32Array(oab, 32, 20).set([
      o.softness, o.diffusion, o.diffusionThreshold, o.halation,
      o.halationThreshold, o.halationHue, o.grain, o.coolSplit,
      o.mtfProtect, o.ghostStrength, o.ghostOffset, o.halationSpread,
      o.halationSat, o.ghostAngle, o.ghostMode, o.ghostSpread,
      o.ghostHueA, o.ghostHueB, o.ghostSat, 0,
    ]);
    this.device.queue.writeBuffer(this.uOpt, 0, oab);

    const dab = new ArrayBuffer(32);
    new Uint32Array(dab, 0, 4).set([this.width, this.height, viewState.viewMode, 0]);
    new Float32Array(dab, 16, 4).set([viewState.splitX, viewState.zoom, viewState.panX, viewState.panY]);
    this.device.queue.writeBuffer(this.uDisplay, 0, dab);
    return { optActive: (flags & 127) !== 0 };
  }

  renderSource(
    source: HTMLVideoElement | HTMLImageElement | ImageBitmap,
    params: WgpuCombinedParams,
    frameIdx: number,
    viewState: WgpuViewState,
    computeScopes: boolean,
    matteSources: Map<string, HTMLVideoElement> | null,
    uploadSource: boolean,
    onScopeReady?: (data: Uint32Array) => void
  ): void {
    if (!this.device || !this.ctx) return;
    const w = (source as HTMLVideoElement).videoWidth || (source as HTMLImageElement).naturalWidth || (source as ImageBitmap).width;
    const h = (source as HTMLVideoElement).videoHeight || (source as HTMLImageElement).naturalHeight || (source as ImageBitmap).height;
    if (!w || !h) return;
    this.ensureSize(w, h);

    const doUploadSrc = uploadSource || !this.hasUploadedSource;
    if (doUploadSrc) {
      try {
        this.device.queue.copyExternalImageToTexture({ source }, { texture: this.srcTex }, [w, h]);
        this.hasUploadedSource = true;
      } catch {
        // Video element can emit loadeddata one tick before its decoded VideoFrame GPU resource is ready
        return;
      }
    }

    const activeLayers = (params.masks || [])
      .filter((l) => l && l.enabled && l.type !== "off")
      .slice(0, MAX_MASK_LAYERS);

    const uploadedMatteSlots: number[] = [];
    for (let i = 0; i < activeLayers.length; i++) {
      const layer = activeLayers[i];
      if (layer.type !== "ai_matte" || !matteSources) continue;
      const mSrc = matteSources.get(layer.id);
      if (mSrc && mSrc.readyState >= 2 && mSrc.videoWidth > 0) {
        const mw = mSrc.videoWidth;
        const mh = mSrc.videoHeight;
        const resized = this.matteSizes[i]?.w !== mw || this.matteSizes[i]?.h !== mh || !this.matteTexs[i];
        this.ensureMatteSize(mw, mh, i);
        if (doUploadSrc || resized) {
          try {
            this.device.queue.copyExternalImageToTexture({ source: mSrc }, { texture: this.matteTexs[i] }, [mw, mh]);
            uploadedMatteSlots.push(i);
          } catch {
            // Skip matte upload until decoded VideoFrame is available
          }
        }
      }
    }

    const curTimeSec =
      typeof (source as HTMLVideoElement).currentTime === "number"
        ? (source as HTMLVideoElement).currentTime || 0
        : frameIdx / 30;
    const { optActive } = this._writeParams(params, activeLayers, frameIdx, viewState, curTimeSec);
    const enc = this.device.createCommandEncoder();
    const run2d = (pipe: any, bg: any, tw: number, th: number) => {
      const cp = enc.beginComputePass();
      cp.setPipeline(pipe);
      cp.setBindGroup(0, bg);
      cp.dispatchWorkgroups(Math.ceil(tw / 16), Math.ceil(th / 16), 1);
      cp.end();
    };

    if (doUploadSrc) run2d(this.pipeUpload, this.bgUpload, w, h);
    for (const slot of uploadedMatteSlots) {
      const sz = this.matteSizes[slot];
      run2d(this.pipeUploadMatte, this.bgUploadMattes[slot], sz.w, sz.h);
    }
    run2d(this.pipeGrade, this.bgGrade, w, h);

    let cur: "a" | "b" = "a";
    for (let i = 0; i < activeLayers.length; i++) {
      if (cur === "a") {
        run2d(this.pipeGrade, this.bgGradeLayersFromA[i], w, h);
        run2d(this.pipeMask, this.bgMasksFromA[i], w, h);
        cur = "b";
      } else {
        run2d(this.pipeGrade, this.bgGradeLayersFromB[i], w, h);
        run2d(this.pipeMask, this.bgMasksFromB[i], w, h);
        cur = "a";
      }
    }

    if (cur === "a") {
      run2d(this.pipeLut, this.bgLutFromA, w, h);
      cur = "b";
    } else {
      run2d(this.pipeLut, this.bgLutFromB, w, h);
      cur = "a";
    }

    if (optActive) {
      run2d(this.pipeExtract, cur === "a" ? this.bgExtractA : this.bgExtractB, this.halfW, this.halfH);
      run2d(this.pipeGauss, this.bgHalfH, this.halfW, this.halfH);
      run2d(this.pipeGauss, this.bgHalfV, this.halfW, this.halfH);
      run2d(this.pipeDown, this.bgDownQtr, this.qtrW, this.qtrH);
      run2d(this.pipeGauss, this.bgQtrH, this.qtrW, this.qtrH);
      run2d(this.pipeGauss, this.bgQtrV, this.qtrW, this.qtrH);
      if (cur === "a") {
        run2d(this.pipeComp, this.bgCompFromA, w, h);
        cur = "b";
      } else {
        run2d(this.pipeComp, this.bgCompFromB, w, h);
        cur = "a";
      }
    }

    const doScope = computeScopes && !this.scopeReading;
    if (doScope) {
      this.device.queue.writeBuffer(this.bufScope, 0, this.zeroScope);
      run2d(this.pipeScope, cur === "a" ? this.bgScopeA : this.bgScopeB, Math.ceil(w / 2), Math.ceil(h / 2));
      enc.copyBufferToBuffer(this.bufScope, 0, this.bufScopeRead, 0, this.bufScope.size);
    }

    const rp = enc.beginRenderPass({
      colorAttachments: [
        {
          view: this.ctx.getCurrentTexture().createView(),
          loadOp: "clear",
          storeOp: "store",
          clearValue: { r: 0.04, g: 0.045, b: 0.055, a: 1 },
        },
      ],
    });
    rp.setPipeline(this.pipeDisplay);
    rp.setBindGroup(0, cur === "a" ? this.bgDisplayA : this.bgDisplayB);
    rp.draw(3);
    rp.end();

    this.device.queue.submit([enc.finish()]);

    if (doScope) {
      this.scopeReading = true;
      const MAP_READ = (window as any).GPUMapMode.READ;
      this.bufScopeRead
        .mapAsync(MAP_READ)
        .then(() => {
          this.lastScopeData = new Uint32Array(this.bufScopeRead.getMappedRange().slice(0));
          this.bufScopeRead.unmap();
          this.scopeReading = false;
          if (onScopeReady && this.lastScopeData) onScopeReady(this.lastScopeData);
        })
        .catch(() => {
          this.scopeReading = false;
        });
    }
  }

  destroy(): void {
    try {
      this.device?.destroy?.();
    } catch {
      // ignore
    }
    this.device = null;
    this.ctx = null;
  }
}
