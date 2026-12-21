import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Copy,
  Download,
  Eye,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  SplitSquareHorizontal,
  ZoomIn,
  ZoomOut,
  AlertTriangle,
} from "lucide-react";
import {
  createDefaultClipGrade,
  type ClipGrade,
  type OpticalFinishConfig,
  type PhotoClipItem,
  type VideoClipItem,
} from "@shared/schema";
import { useStudioStore } from "../../state/useStudioStore";
import { ColorWheelControl } from "./ColorWheelControl";
import { evalCombinedToneCurveY, ToneCurveControl } from "./ToneCurveControl";
import type { FinishClipInfo, FinishConformResult } from "../../../server/finishService";

const DEFAULT_OPTICAL: OpticalFinishConfig = {
  preset: "off",
  coolTint: 0.0,
  halationStrength: 0.0,
  softness: 0.0,
  grainStrength: 0.0,
  keepTitlesCrisp: true,
};

const HSL_BANDS: Array<{
  key: keyof ClipGrade["hsl"];
  label: string;
  baseHue: number;
  swatch: string;
}> = [
  { key: "red", label: "Red", baseHue: 0, swatch: "#ff453a" },
  { key: "orange", label: "Orange", baseHue: 30, swatch: "#ff9f0a" },
  { key: "yellow", label: "Yellow", baseHue: 60, swatch: "#ffd60a" },
  { key: "green", label: "Green", baseHue: 120, swatch: "#32d74b" },
  { key: "blue", label: "Blue / Cyan", baseHue: 215, swatch: "#32ade6" },
  { key: "purple", label: "Purple / Mag", baseHue: 290, swatch: "#bf5af2" },
];

function hueGradientCss(baseHue: number): string {
  const stops: string[] = [];
  for (let i = 0; i <= 6; i++) {
    const offset = -60 + i * 20;
    const h = (baseHue + offset + 360) % 360;
    stops.push(`hsl(${h}, 92%, 54%) ${Math.round((i / 6) * 100)}%`);
  }
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

function satGradientCss(baseHue: number, hueOffset: number): string {
  const shiftedHue = (baseHue + hueOffset + 360) % 360;
  return `linear-gradient(to right, #4a4f5c 0%, hsl(${shiftedHue}, 50%, 50%) 50%, hsl(${shiftedHue}, 95%, 54%) 100%)`;
}

function isGradeModified(g?: ClipGrade | null): boolean {
  if (!g) return false;
  const eps = 0.004;
  if (
    Math.abs(g.dehaze) > eps ||
    Math.abs(g.exposure) > eps ||
    Math.abs(g.contrast) > eps ||
    Math.abs(g.saturation) > eps ||
    Math.abs(g.temp) > eps ||
    Math.abs(g.tint) > eps
  ) {
    return true;
  }
  for (const w of [g.shadows, g.midtones, g.highlights, g.master]) {
    if (Math.abs(w.x) > eps || Math.abs(w.y) > eps || Math.abs(w.luma) > eps) return true;
  }
  if (g.toneCurve) {
    if (
      Math.abs(g.toneCurve.highlights) > eps ||
      Math.abs(g.toneCurve.lights) > eps ||
      Math.abs(g.toneCurve.darks) > eps ||
      Math.abs(g.toneCurve.shadows) > eps
    ) {
      return true;
    }
    if (g.toneCurve.points?.some((p) => Math.abs(p.y - p.x) > 0.003)) {
      return true;
    }
  }
  for (const b of Object.values(g.hsl)) {
    if (Math.abs(b.hue) > 0.2 || Math.abs(b.sat) > eps) return true;
  }
  return false;
}

function normalizeGrade(raw?: Partial<ClipGrade> | null): ClipGrade {
  const def = createDefaultClipGrade();
  if (!raw) return def;
  return {
    shadows: { ...def.shadows, ...(raw.shadows ?? {}) },
    midtones: { ...def.midtones, ...(raw.midtones ?? {}) },
    highlights: { ...def.highlights, ...(raw.highlights ?? {}) },
    master: { ...def.master, ...(raw.master ?? {}) },
    toneCurve: { ...def.toneCurve, ...(raw.toneCurve ?? {}) },
    hsl: {
      red: { ...def.hsl.red, ...(raw.hsl?.red ?? {}) },
      orange: { ...def.hsl.orange, ...(raw.hsl?.orange ?? {}) },
      yellow: { ...def.hsl.yellow, ...(raw.hsl?.yellow ?? {}) },
      green: { ...def.hsl.green, ...(raw.hsl?.green ?? {}) },
      blue: { ...def.hsl.blue, ...(raw.hsl?.blue ?? {}) },
      purple: { ...def.hsl.purple, ...(raw.hsl?.purple ?? {}) },
    },
    dehaze: raw.dehaze ?? 0,
    exposure: raw.exposure ?? 0,
    contrast: raw.contrast ?? 0,
    saturation: raw.saturation ?? 0,
    temp: raw.temp ?? 0,
    tint: raw.tint ?? 0,
  };
}

function GradientSlider({
  label,
  value,
  min,
  max,
  step = 0.01,
  display,
  trackGradient,
  showCenterTick = true,
  accentLabel = false,
  onInteract,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  display?: string;
  trackGradient?: string;
  showCenterTick?: boolean;
  accentLabel?: boolean;
  onInteract?: (active: boolean) => void;
  onChange: (val: number, isDragging: boolean) => void;
}) {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  const neutral = min < 0 ? 0 : min;
  const modified = Math.abs(value - neutral) > 0.004;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className={accentLabel ? "font-semibold text-studio-marigold" : "text-slate-300"}>{label}</span>
        <span className={`font-mono text-[10px] ${modified ? "text-studio-marigold" : "text-slate-500"}`}>
          {display ?? `${value >= 0 ? "+" : ""}${Math.round(value * 100)}`}
        </span>
      </div>
      <div className="relative h-4 flex items-center">
        <div
          className="w-full h-2 rounded-full border border-white/10 shadow-inner"
          style={{
            background:
              trackGradient ??
              "linear-gradient(to right, #1f2430 0%, #3a4152 50%, #647087 100%)",
          }}
        />
        {showCenterTick && min < 0 && max > 0 && (
          <div className="pointer-events-none absolute left-1/2 top-0.5 bottom-0.5 w-px bg-white/40" />
        )}
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onDoubleClick={() => onChange(neutral, false)}
          onPointerDown={() => onInteract?.(true)}
          onChange={(e) => {
            onInteract?.(true);
            onChange(Number(e.target.value), true);
          }}
          onPointerUp={(e) => {
            onInteract?.(false);
            onChange(Number((e.target as HTMLInputElement).value), false);
          }}
          onKeyUp={(e) => {
            onInteract?.(false);
            onChange(Number((e.target as HTMLInputElement).value), false);
          }}
          className="absolute inset-0 w-full opacity-0 cursor-pointer"
        />
        <div
          style={{ left: `${pct}%` }}
          className="pointer-events-none absolute -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-[#0D0E11] shadow-[0_0_6px_rgba(0,0,0,0.85)]"
        />
      </div>
    </div>
  );
}

type WheelViewTab = "3-way" | "master" | "shadows" | "midtones" | "highlights";

export const FinishColorWorkspace: React.FC<{ isActive: boolean }> = ({ isActive }) => {
  const project = useStudioStore((s) => s.project);
  const selectedItemId = useStudioStore((s) => s.selectedItemId);
  const applyOps = useStudioStore((s) => s.applyOps);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const runJob = useStudioStore((s) => s.runJob);

  const [conformData, setConformData] = useState<FinishConformResult | null>(null);
  const [conforming, setConforming] = useState(false);
  const [conformProgress, setConformProgress] = useState<{ done: number; total: number; filename: string } | null>(
    null
  );
  const [conformError, setConformError] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [wheelTab, setWheelTab] = useState<WheelViewTab>("3-way");
  const [localGrade, setLocalGrade] = useState<ClipGrade>(createDefaultClipGrade);
  const [localOptical, setLocalOptical] = useState<OpticalFinishConfig>(DEFAULT_OPTICAL);
  const [copiedGrade, setCopiedGrade] = useState<ClipGrade | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewMs, setPreviewMs] = useState<number | null>(null);
  const [imgLoading, setImgLoading] = useState(false);
  const [compareMode, setCompareMode] = useState<"graded" | "split" | "raw">("graded");
  const [splitPct, setSplitPct] = useState(50);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Preview Zoom & Pan state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  // Lightroom Option/Cmd Clipping Mask state (Pure Whites & Pure Blacks)
  const [modifierHeld, setModifierHeld] = useState(false);
  const [activeToneSlider, setActiveToneSlider] = useState<"whites" | "blacks" | null>(null);
  const [pinnedClipMask, setPinnedClipMask] = useState<"off" | "whites" | "blacks">("off");
  const clipCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rawImgRef = useRef<HTMLImageElement | null>(null);
  const gradedImgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => setModifierHeld(e.altKey || e.metaKey);
    const onBlur = () => setModifierHeld(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const effectiveClipMask: "off" | "whites" | "blacks" =
    modifierHeld && activeToneSlider
      ? activeToneSlider
      : pinnedClipMask;

  const conformedSignatureRef = useRef<string>("");
  const previewSeqRef = useRef(0);
  const previewTimerRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  const v1Clips = useMemo(() => {
    const v1 = project?.tracks.find((t) => t.id === "V1_MAIN");
    return (v1?.items ?? [])
      .filter((it): it is VideoClipItem | PhotoClipItem => !it.muted && (it.type === "video" || it.type === "photo"))
      .sort((a, b) => a.startFrame - b.startFrame);
  }, [project]);

  const v1CutSignature = useMemo(() => {
    if (!project) return "";
    return (
      project.projectId +
      "::" +
      v1Clips
        .map(
          (c) =>
            `${c.id}:${c.assetId}:${c.type === "video" ? c.trimBeforeFrames : 0}:${c.durationInFrames}:${c.letterboxAspect ?? ""}`
        )
        .join("|")
    );
  }, [project, v1Clips]);

  const runConform = useCallback(async () => {
    if (!project) return;
    setConforming(true);
    setConformError(null);
    setConformProgress({ done: 0, total: Math.max(1, v1Clips.length), filename: "Starting 1080p conform…" });
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(project.projectId)}/finish/conform?stream=1`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conformSlices: false, stream: true }),
        }
      );
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || res.statusText);
      }

      let finalResult: FinishConformResult | null = null;
      if (res.body) {
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const msg = JSON.parse(trimmed);
            if (msg.type === "progress") {
              setConformProgress({ done: msg.done, total: msg.total, filename: msg.filename });
            } else if (msg.type === "error") {
              throw new Error(msg.error || "Conform failed");
            } else if (msg.type === "done") {
              finalResult = msg.result as FinishConformResult;
            }
          }
        }
      } else {
        finalResult = (await res.json()) as FinishConformResult;
      }

      if (!finalResult) throw new Error("Conform finished without returning clips.");
      setConformData(finalResult);
      conformedSignatureRef.current = v1CutSignature;
      const optSrc = finalResult.opticalFinish ?? project.meta.opticalFinish;
      setLocalOptical(optSrc ? { ...DEFAULT_OPTICAL, ...optSrc } : DEFAULT_OPTICAL);

      const preferred =
        (selectedClipId && finalResult.clips.find((c) => c.clipId === selectedClipId)?.clipId) ||
        (selectedItemId && finalResult.clips.find((c) => c.clipId === selectedItemId)?.clipId) ||
        finalResult.clips[0]?.clipId ||
        null;
      setSelectedClipId(preferred);
    } catch (e: any) {
      setConformError(e?.message || String(e));
    } finally {
      setConforming(false);
      setConformProgress(null);
    }
  }, [project, v1Clips.length, v1CutSignature, selectedClipId, selectedItemId]);

  useEffect(() => {
    if (!isActive || !project) return;
    if (conformedSignatureRef.current !== v1CutSignature && !conforming) {
      void runConform();
    }
  }, [isActive, project, v1CutSignature, conforming, runConform]);

  const activeClipInfo = useMemo(
    () => conformData?.clips.find((c) => c.clipId === selectedClipId) ?? conformData?.clips[0] ?? null,
    [conformData, selectedClipId]
  );

  // Render live 60fps Lightroom Clipping Mask directly onto HTML5 canvas overlay
  useEffect(() => {
    if (effectiveClipMask === "off") return;
    const canvas = clipCanvasRef.current;
    const srcImg = isDragging ? rawImgRef.current : (gradedImgRef.current ?? rawImgRef.current);
    if (!canvas || !srcImg || !srcImg.complete || srcImg.naturalWidth === 0) return;

    const maxH = 640;
    const scale = Math.min(1, maxH / srcImg.naturalHeight);
    const cw = Math.max(1, Math.round(srcImg.naturalWidth * scale));
    const ch = Math.max(1, Math.round(srcImg.naturalHeight * scale));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(srcImg, 0, 0, cw, ch);
    const imgData = ctx.getImageData(0, 0, cw, ch);
    const d = imgData.data;

    const lut = new Uint8Array(256);
    if (isDragging) {
      const expMult = Math.pow(2, localGrade.exposure * 0.75);
      const contrMult = 1 + localGrade.contrast * 0.65;
      const mLuma = localGrade.master.luma * 0.28;
      for (let i = 0; i < 256; i++) {
        let v = (i / 255) * expMult;
        v = (v - 0.5) * contrMult + 0.5;
        v = Math.max(0, Math.min(1, v));
        v = evalCombinedToneCurveY(v, localGrade.toneCurve);
        v = Math.max(0, Math.min(1, v + mLuma));
        lut[i] = Math.round(v * 255);
      }
    } else {
      for (let i = 0; i < 256; i++) lut[i] = i;
    }

    if (effectiveClipMask === "whites") {
      for (let i = 0; i < d.length; i += 4) {
        const r = lut[d[i]];
        const g = lut[d[i + 1]];
        const b = lut[d[i + 2]];
        d[i] = r >= 251 ? 255 : 0;
        d[i + 1] = g >= 251 ? 255 : 0;
        d[i + 2] = b >= 251 ? 255 : 0;
        d[i + 3] = 255;
      }
    } else {
      for (let i = 0; i < d.length; i += 4) {
        const r = lut[d[i]];
        const g = lut[d[i + 1]];
        const b = lut[d[i + 2]];
        const cr = r <= 4;
        const cg = g <= 4;
        const cb = b <= 4;
        if (!cr && !cg && !cb) {
          d[i] = 255;
          d[i + 1] = 255;
          d[i + 2] = 255;
        } else if (cr && cg && cb) {
          d[i] = 0;
          d[i + 1] = 0;
          d[i + 2] = 0;
        } else {
          d[i] = cr ? 0 : 255;
          d[i + 1] = cg ? 0 : 255;
          d[i + 2] = cb ? 0 : 255;
        }
        d[i + 3] = 255;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }, [effectiveClipMask, isDragging, localGrade, previewUrl, activeClipInfo?.frameUrl]);

  const activeClipIndex = useMemo(() => {
    if (!conformData || !activeClipInfo) return -1;
    return conformData.clips.findIndex((c) => c.clipId === activeClipInfo.clipId);
  }, [conformData, activeClipInfo]);

  useEffect(() => {
    if (!activeClipInfo) return;
    const liveItem = v1Clips.find((c) => c.id === activeClipInfo.clipId);
    setLocalGrade(normalizeGrade(liveItem?.grade ?? activeClipInfo.grade));
    setPreviewUrl(null);
    setImgLoading(true);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [activeClipInfo?.clipId]);

  useEffect(() => {
    if (!project) return;
    setLocalOptical(project.meta.opticalFinish ? { ...DEFAULT_OPTICAL, ...project.meta.opticalFinish } : DEFAULT_OPTICAL);
  }, [project?.projectId]);

  const isZoomed = zoom > 1.05;

  const requestShaderPreview = useCallback(
    async (clip: FinishClipInfo, grade: ClipGrade, optical: OpticalFinishConfig) => {
      if (!project) return;
      const hasOptical =
        optical.preset !== "off" &&
        (optical.halationStrength > 0.01 ||
          optical.softness > 0.01 ||
          optical.grainStrength > 0.01 ||
          optical.coolTint > 0.01);
      const needsShader = isGradeModified(grade) || hasOptical;
      if (!needsShader) {
        setPreviewUrl(clip.frameUrl);
        setPreviewMs(0);
        setPreviewLoading(false);
        return;
      }
      const seq = ++previewSeqRef.current;
      setPreviewLoading(true);
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(project.projectId)}/finish/preview-frame`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clipId: clip.clipId,
            framePngPath: clip.framePngPath,
            grade,
            opticalFinish: hasOptical ? optical : { ...optical, preset: "off" },
            maxDim: isZoomed ? 1920 : 1280,
          }),
        });
        const data = await res.json();
        if (seq !== previewSeqRef.current) return;
        if (res.ok && data.previewUrl) {
          setPreviewUrl(data.previewUrl);
          setPreviewMs(typeof data.elapsedMs === "number" ? data.elapsedMs : null);
        }
      } catch {
        // retain previous preview
      } finally {
        if (seq === previewSeqRef.current) setPreviewLoading(false);
      }
    },
    [project, isZoomed]
  );

  useEffect(() => {
    if (!isActive || !activeClipInfo || isDragging) return;
    if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
    previewTimerRef.current = window.setTimeout(() => {
      void requestShaderPreview(activeClipInfo, localGrade, localOptical);
    }, 90);
    return () => {
      if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
    };
  }, [isActive, activeClipInfo, localGrade, localOptical, isDragging, isZoomed, requestShaderPreview]);

  const persistClipGrade = useCallback(
    (clipId: string, nextGrade: ClipGrade) => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      setSaving(true);
      saveTimerRef.current = window.setTimeout(async () => {
        try {
          await applyOps(
            [
              {
                op: "update_item",
                itemId: clipId,
                patch: { grade: isGradeModified(nextGrade) ? nextGrade : undefined },
              },
            ],
            `Color grade on ${clipId}`
          );
          setSavedNotice(true);
          window.setTimeout(() => setSavedNotice(false), 1200);
        } finally {
          setSaving(false);
        }
      }, 220);
    },
    [applyOps]
  );

  const handleGradeChange = (nextGrade: ClipGrade, dragging: boolean) => {
    setIsDragging(dragging);
    setLocalGrade(nextGrade);
    if (!dragging && activeClipInfo) {
      persistClipGrade(activeClipInfo.clipId, nextGrade);
    }
  };

  const handleOpticalChange = (nextOptical: OpticalFinishConfig, dragging: boolean) => {
    const anyActive =
      nextOptical.halationStrength > 0.01 ||
      nextOptical.softness > 0.01 ||
      nextOptical.grainStrength > 0.01 ||
      nextOptical.coolTint > 0.01;
    const normalized: OpticalFinishConfig = {
      ...nextOptical,
      preset: !anyActive
        ? "off"
        : nextOptical.preset === "off"
          ? "pure_halation"
          : nextOptical.preset,
    };
    setIsDragging(dragging);
    setLocalOptical(normalized);
    if (!dragging) {
      void applyOps(
        [{ op: "set_optical_finish", opticalFinish: normalized }],
        `Optical finish: ${normalized.preset}`
      );
    }
  };

  const applyToAllClips = async () => {
    if (!v1Clips.length) return;
    const gradeVal = isGradeModified(localGrade) ? localGrade : undefined;
    await applyOps(
      v1Clips.map((c) => ({
        op: "update_item" as const,
        itemId: c.id,
        patch: { grade: gradeVal },
      })),
      `Applied color grade to all ${v1Clips.length} clips`
    );
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1200);
  };

  const dragCssFilter = useMemo(() => {
    if (!isDragging) return undefined;
    const bright = Math.max(
      0.25,
      Math.min(
        2.2,
        Math.pow(2, localGrade.exposure * 0.55) +
          localGrade.master.luma * 0.35 +
          (localGrade.toneCurve.lights + localGrade.toneCurve.highlights) * 0.12
      )
    );
    const contr = Math.max(
      0.4,
      Math.min(
        2.0,
        1 +
          localGrade.contrast * 0.55 +
          localGrade.dehaze * 0.25 +
          (localGrade.toneCurve.highlights - localGrade.toneCurve.shadows) * 0.2
      )
    );
    const sat = Math.max(0, Math.min(2.2, 1 + localGrade.saturation + localGrade.dehaze * 0.14));
    const sepia = Math.max(0, localGrade.temp * 0.28);
    const hueDeg = localGrade.tint * 18 + localGrade.master.y * 12;
    return `brightness(${bright.toFixed(3)}) contrast(${contr.toFixed(3)}) saturate(${sat.toFixed(3)}) sepia(${sepia.toFixed(3)}) hue-rotate(${hueDeg.toFixed(1)}deg)`;
  }, [isDragging, localGrade]);

  if (!project) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm text-slate-400 bg-studio-bg">
        Open a cut in Editor or Batch Factory to grade and finish in 1080p.
      </div>
    );
  }

  const cutDirty = conformedSignatureRef.current !== "" && conformedSignatureRef.current !== v1CutSignature;
  const shownAfterUrl = previewUrl || activeClipInfo?.frameUrl || "";
  const conformPct = conformProgress
    ? Math.round((conformProgress.done / Math.max(1, conformProgress.total)) * 100)
    : 0;

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-studio-bg text-slate-100 overflow-hidden">
      {/* Top Action Bar */}
      <div className="shrink-0 bg-studio-panel border-b border-studio-border px-4 py-2 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={() => setActiveTab("editor")}
            className="px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[11px] text-slate-300 flex items-center gap-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Editor
          </button>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-white truncate">
              Color &amp; FX Finish · {project.meta.title}
            </div>
            <div className="text-[10px] text-slate-400">
              Native 1080×1920 finishing — proxies stay untouched; grades &amp; halation render on master export only.
            </div>
          </div>
          {conformData && (
            <span
              className={`px-2 py-0.5 rounded border text-[10px] font-mono flex items-center gap-1 ${
                conformData.oricoCount > 0 && conformData.proxyFallbackCount === 0
                  ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                  : "bg-amber-500/15 border-amber-500/40 text-amber-300"
              }`}
            >
              <HardDrive className="w-3 h-3" />
              {conformData.oricoCount}/{conformData.clips.length} ORICO 1080p
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => void runConform()}
            disabled={conforming}
            className={`px-2.5 py-1.5 rounded border text-[11px] font-medium flex items-center gap-1.5 ${
              cutDirty
                ? "bg-amber-500/20 border-amber-400 text-amber-200"
                : "bg-studio-bg hover:bg-[#1E222B] border-studio-border text-slate-200"
            }`}
          >
            {conforming ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            {conforming ? `Conforming ${conformPct}%…` : cutDirty ? "Re-Conform Changed Cut" : "Conform 1080p Frames"}
          </button>
          <button
            onClick={() => void runJob("render-video", { mode: "master" })}
            className="px-3 py-1.5 rounded bg-studio-marigold hover:bg-amber-400 text-black font-semibold text-[11px] flex items-center gap-1.5 shadow-sm"
          >
            <Download className="w-3.5 h-3.5" /> Export Final 1080×1920 Master
          </button>
        </div>
      </div>

      {/* Live Conform Progress Bar (visible whenever conforming 1080p frames) */}
      {conforming && conformProgress && (
        <div className="shrink-0 bg-[#12151E] border-b border-studio-marigold/40 px-4 py-2 space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-studio-marigold font-medium flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Conforming native 1080×1920 frames from ORICO ({conformProgress.done}/{conformProgress.total}) ·{" "}
              <span className="font-mono text-slate-300">{conformProgress.filename}</span>
            </span>
            <span className="font-mono text-studio-marigold font-bold">{conformPct}%</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-studio-bg overflow-hidden">
            <div
              style={{ width: `${Math.max(4, conformPct)}%` }}
              className="h-full bg-studio-marigold transition-all duration-150"
            />
          </div>
        </div>
      )}

      {/* Horizontal Locked-Cut Filmstrip */}
      <div className="shrink-0 bg-[#101218] border-b border-studio-border px-4 py-2 flex items-center gap-2 overflow-x-auto">
        {conformError && (
          <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded px-2.5 py-1">
            Conform failed: {conformError}
          </div>
        )}
        {conformData?.clips.map((c, idx) => {
          const liveItem = v1Clips.find((it) => it.id === c.clipId);
          const graded = isGradeModified(liveItem?.grade ?? c.grade);
          const active = activeClipInfo?.clipId === c.clipId;
          return (
            <button
              key={c.clipId}
              onClick={() => setSelectedClipId(c.clipId)}
              className={`shrink-0 w-24 rounded-md overflow-hidden border text-left transition-all ${
                active
                  ? "border-studio-marigold ring-1 ring-studio-marigold/60 bg-studio-marigold/10"
                  : "border-studio-border bg-studio-panel hover:border-slate-500"
              }`}
            >
              <div className="relative h-14 bg-[#181B23] overflow-hidden">
                <img src={c.frameUrl} alt={c.filename} className="w-full h-full object-cover" />
                <span className="absolute top-1 left-1 px-1 rounded bg-black/75 text-[9px] font-mono text-white">
                  #{idx + 1}
                </span>
                <span className="absolute bottom-1 right-1 px-1 rounded bg-black/75 text-[9px] font-mono text-slate-200">
                  {(c.durationInFrames / c.fps).toFixed(1)}s
                </span>
                {graded && (
                  <span
                    title="Custom color grade active"
                    className="absolute top-1 right-1 w-2 h-2 rounded-full bg-studio-marigold shadow-[0_0_6px_#FFA526]"
                  />
                )}
              </div>
              <div className="px-1.5 py-1 truncate text-[9px] font-mono text-slate-300">{c.filename}</div>
            </button>
          );
        })}
      </div>

      {/* Main Split: Left Live 1080p WYSIWYG Preview | Right Lightroom Color Controls */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left: 1080x1920 Frame Viewer */}
        <div className="w-[40%] min-w-[330px] max-w-[520px] shrink-0 border-r border-studio-border bg-[#090A0D] flex flex-col">
          <div className="px-3 py-2 border-b border-studio-border flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1 min-w-0">
              <button
                disabled={activeClipIndex <= 0}
                onClick={() => activeClipIndex > 0 && setSelectedClipId(conformData!.clips[activeClipIndex - 1].clipId)}
                className="p-1 rounded bg-studio-panel border border-studio-border text-slate-300 disabled:opacity-30 hover:text-white"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono text-slate-200 px-1 truncate">
                {activeClipInfo
                  ? `#${activeClipIndex + 1}/${conformData?.clips.length ?? 0} · ${activeClipInfo.filename}`
                  : "No clip"}
              </span>
              <button
                disabled={!conformData || activeClipIndex >= conformData.clips.length - 1}
                onClick={() =>
                  conformData &&
                  activeClipIndex < conformData.clips.length - 1 &&
                  setSelectedClipId(conformData.clips[activeClipIndex + 1].clipId)
                }
                className="p-1 rounded bg-studio-panel border border-studio-border text-slate-300 disabled:opacity-30 hover:text-white"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {(
                [
                  { id: "graded", label: "Graded", icon: <Sparkles className="w-3 h-3" /> },
                  { id: "split", label: "Split", icon: <SplitSquareHorizontal className="w-3 h-3" /> },
                  { id: "raw", label: "Raw", icon: <Eye className="w-3 h-3" /> },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  onClick={() => setCompareMode(m.id)}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium flex items-center gap-1 border ${
                    compareMode === m.id
                      ? "bg-studio-marigold text-black border-studio-marigold"
                      : "bg-studio-panel border-studio-border text-slate-300 hover:text-white"
                  }`}
                >
                  {m.icon}
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Viewer Controls Row 2: Zoom (Fit / 2x / 3x / 4x) + Lightroom Clipping Mask Toggle */}
          <div className="px-3 py-1.5 border-b border-studio-border bg-[#0E1016] flex items-center justify-between gap-2 text-[10px]">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  const next = Math.max(1, Math.round((zoom - 0.5) * 10) / 10);
                  setZoom(next);
                  if (next <= 1) setPan({ x: 0, y: 0 });
                }}
                disabled={zoom <= 1}
                title="Zoom Out"
                className="p-1 rounded bg-studio-panel border border-studio-border text-slate-300 disabled:opacity-30 hover:text-white"
              >
                <ZoomOut className="w-3 h-3" />
              </button>
              {([1, 2, 3, 4] as const).map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => {
                    setZoom(z);
                    if (z === 1) setPan({ x: 0, y: 0 });
                  }}
                  className={`px-1.5 py-0.5 rounded font-mono border ${
                    Math.abs(zoom - z) < 0.15
                      ? "bg-studio-marigold text-black border-studio-marigold font-bold"
                      : "bg-studio-panel border-studio-border text-slate-300 hover:text-white"
                  }`}
                >
                  {z === 1 ? "Fit" : `${z}×`}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(5, Math.round((z + 0.5) * 10) / 10))}
                disabled={zoom >= 5}
                title="Zoom In (or scroll wheel on image)"
                className="p-1 rounded bg-studio-panel border border-studio-border text-slate-300 disabled:opacity-30 hover:text-white"
              >
                <ZoomIn className="w-3 h-3" />
              </button>
            </div>

            <div className="flex items-center gap-1" title="Hold Option (⌥) while dragging Highlights/Shadows/Exposure, or pin clipping mask here">
              <AlertTriangle className="w-3 h-3 text-slate-400" />
              {(
                [
                  ["off", "Clip Off"],
                  ["whites", "Whites"],
                  ["blacks", "Blacks"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPinnedClipMask(id)}
                  className={`px-1.5 py-0.5 rounded border ${
                    effectiveClipMask === id && id !== "off"
                      ? id === "whites"
                        ? "bg-rose-500 text-white border-rose-400 font-semibold"
                        : "bg-sky-500 text-black border-sky-300 font-semibold"
                      : pinnedClipMask === id
                        ? "bg-[#222633] text-slate-200 border-slate-500"
                        : "bg-studio-panel border-studio-border text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 min-h-0 flex flex-col items-center justify-center p-3 gap-2 overflow-hidden">
            {activeClipInfo ? (
              <>
                <div
                  onWheel={(e) => {
                    e.preventDefault();
                    const delta = e.deltaY < 0 ? 0.35 : -0.35;
                    setZoom((prev) => {
                      const next = Math.max(1, Math.min(5, Math.round((prev + delta) * 100) / 100));
                      if (next <= 1) setPan({ x: 0, y: 0 });
                      return next;
                    });
                  }}
                  onDoubleClick={() => {
                    if (zoom > 1.05) {
                      setZoom(1);
                      setPan({ x: 0, y: 0 });
                    } else {
                      setZoom(2.5);
                    }
                  }}
                  onPointerDown={(e) => {
                    if (zoom <= 1.05 || e.button !== 0) return;
                    e.preventDefault();
                    panDragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
                    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    if (!panDragRef.current) return;
                    const dx = e.clientX - panDragRef.current.startX;
                    const dy = e.clientY - panDragRef.current.startY;
                    setPan({ x: panDragRef.current.origX + dx, y: panDragRef.current.origY + dy });
                  }}
                  onPointerUp={(e) => {
                    if (!panDragRef.current) return;
                    panDragRef.current = null;
                    try {
                      (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
                    } catch {
                      // ignore
                    }
                  }}
                  className={`relative flex-1 min-h-0 max-h-full aspect-[9/16] bg-black rounded-lg overflow-hidden border border-studio-border shadow-2xl select-none ${
                    zoom > 1.05 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"
                  }`}
                >
                  {imgLoading && (
                    <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/70 text-xs text-slate-300">
                      <Loader2 className="w-5 h-5 animate-spin text-studio-marigold" />
                      <span>Loading 1080p frame…</span>
                    </div>
                  )}

                  {/* Zoomable & Pannable Inner Stage */}
                  <div
                    style={{
                      transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                      transformOrigin: "center center",
                    }}
                    className="absolute inset-0 w-full h-full transition-transform duration-75"
                  >
                    <img
                      ref={rawImgRef}
                      crossOrigin="anonymous"
                      src={activeClipInfo.frameUrl}
                      alt="Raw 1080p frame"
                      onLoad={() => setImgLoading(false)}
                      onError={() => setImgLoading(false)}
                      className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                    />

                    {compareMode !== "raw" && shownAfterUrl && (
                      <img
                        ref={gradedImgRef}
                        crossOrigin="anonymous"
                        src={shownAfterUrl}
                        alt="Graded 1080p frame"
                        onLoad={() => setImgLoading(false)}
                        style={{
                          filter: dragCssFilter,
                          clipPath: compareMode === "split" ? `inset(0 0 0 ${splitPct}%)` : undefined,
                        }}
                        className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                      />
                    )}

                    {/* Lightroom Live Clipping Mask Overlay (Pure Whites on Black / Pure Blacks on White) */}
                    {effectiveClipMask !== "off" && (
                      <canvas
                        ref={clipCanvasRef}
                        className="absolute inset-0 w-full h-full object-contain pointer-events-none z-10"
                      />
                    )}
                  </div>

                  {compareMode === "split" && effectiveClipMask === "off" && (
                    <>
                      <div
                        style={{ left: `${splitPct}%` }}
                        className="pointer-events-none absolute inset-y-0 w-0.5 bg-studio-marigold shadow-[0_0_8px_#000] z-10"
                      />
                      <span className="pointer-events-none absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 text-[9px] font-mono text-slate-200 z-10">
                        RAW 1080p
                      </span>
                      <span className="pointer-events-none absolute top-2 right-2 px-1.5 py-0.5 rounded bg-studio-marigold/90 text-[9px] font-mono font-semibold text-black z-10">
                        GRADED + FX
                      </span>
                    </>
                  )}

                  {effectiveClipMask !== "off" && (
                    <span
                      className={`pointer-events-none absolute top-2 left-2 z-20 px-2 py-0.5 rounded text-[10px] font-bold shadow ${
                        effectiveClipMask === "whites"
                          ? "bg-rose-600 text-white"
                          : "bg-sky-500 text-black"
                      }`}
                    >
                      {effectiveClipMask === "whites"
                        ? "CLIPPING MASK · PURE WHITES (≥251)"
                        : "CLIPPING MASK · PURE BLACKS (≤4)"}
                    </span>
                  )}

                  <div className="absolute bottom-2 left-2 right-2 z-20 flex items-center justify-between pointer-events-none">
                    <span className="px-2 py-0.5 rounded bg-black/75 border border-white/10 text-[9px] font-mono text-slate-200 flex items-center gap-1.5">
                      {previewLoading && <Loader2 className="w-2.5 h-2.5 animate-spin text-studio-marigold" />}
                      {isDragging
                        ? "Live drag preview…"
                        : previewLoading
                          ? `Rendering ${zoom > 1.05 ? "full 1920p" : "1080p"} shader…`
                          : previewMs !== null && previewMs > 0
                            ? `Exact Shader · ${previewMs}ms`
                            : "Raw 1080p Frame"}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-black/75 text-[9px] font-mono text-slate-300">
                      {zoom > 1.05 ? `${zoom.toFixed(1)}× · Drag to Pan` : activeClipInfo.sourceKind === "orico_1080p" ? "ORICO" : "PROXY"}
                    </span>
                  </div>
                </div>

                {/* Split Wipe Slider underneath so zooming & panning never fight the split bar */}
                {compareMode === "split" && (
                  <div className="w-full max-w-[320px] flex items-center gap-2 text-[10px] text-slate-400">
                    <span className="font-mono shrink-0">Raw</span>
                    <input
                      type="range"
                      min={5}
                      max={95}
                      value={splitPct}
                      onChange={(e) => setSplitPct(Number(e.target.value))}
                      className="flex-1 h-1.5 accent-studio-marigold cursor-ew-resize"
                    />
                    <span className="font-mono text-studio-marigold shrink-0">Graded</span>
                  </div>
                )}
              </>
            ) : (
              <div className="text-xs text-slate-500">
                {conforming ? "Conforming 1080p frames…" : "Click Conform 1080p Frames above to load clips."}
              </div>
            )}
          </div>
        </div>

        {/* Right: Color Balance (Lightroom/DxO Wheels) + Tone Curve + Dehaze + Gradient HSL + Always-Visible Halation */}
        <div className="flex-1 min-w-0 overflow-y-auto p-4 space-y-5">
          {/* Per-Clip Action Header */}
          <div className="flex items-center justify-between gap-2 flex-wrap border-b border-studio-border pb-3">
            <div>
              <div className="text-xs font-semibold text-white">
                Per-Clip Color Grade {activeClipInfo ? `· ${activeClipInfo.filename}` : ""}
              </div>
              <div className="text-[10px] text-slate-400">
                Double-click any wheel or slider to reset to neutral. Auto-saves to project.json.
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {saving && (
                <span className="text-[10px] text-slate-400 flex items-center gap-1 mr-1">
                  <Loader2 className="w-3 h-3 animate-spin" /> Saving
                </span>
              )}
              {savedNotice && !saving && (
                <span className="text-[10px] text-emerald-300 flex items-center gap-1 mr-1">
                  <Check className="w-3 h-3" /> Saved
                </span>
              )}
              <button
                onClick={() => setCopiedGrade(structuredClone(localGrade))}
                className="px-2 py-1 rounded bg-studio-panel hover:bg-[#1E222B] border border-studio-border text-[10px] text-slate-200 flex items-center gap-1"
              >
                <Copy className="w-3 h-3" /> Copy
              </button>
              <button
                disabled={!copiedGrade}
                onClick={() => copiedGrade && handleGradeChange(structuredClone(copiedGrade), false)}
                className="px-2 py-1 rounded bg-studio-panel hover:bg-[#1E222B] border border-studio-border text-[10px] text-slate-200 disabled:opacity-35 flex items-center gap-1"
              >
                <Clipboard className="w-3 h-3" /> Paste
              </button>
              <button
                onClick={() => void applyToAllClips()}
                className="px-2 py-1 rounded bg-studio-panel hover:bg-[#1E222B] border border-studio-border text-[10px] text-slate-200"
              >
                Apply to All ({v1Clips.length})
              </button>
              <button
                onClick={() => handleGradeChange(createDefaultClipGrade(), false)}
                className="px-2 py-1 rounded bg-studio-panel hover:bg-red-500/15 border border-studio-border hover:border-red-500/40 text-[10px] text-slate-300 hover:text-red-300 flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" /> Reset
              </button>
            </div>
          </div>

          {/* 1. Color Balance (Lightroom / Capture One Style Wheels with Master | 3-Way | Shadow | Midtone | Highlight Tabs) */}
          <section className="bg-studio-panel/75 border border-studio-border rounded-lg p-3 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                1 · Color Balance
              </h3>
              <div className="inline-flex items-center rounded-md bg-studio-bg border border-studio-border p-0.5 text-[10px]">
                {(
                  [
                    ["master", "Master"],
                    ["3-way", "3-Way"],
                    ["shadows", "Shadow"],
                    ["midtones", "Midtone"],
                    ["highlights", "Highlight"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => setWheelTab(id)}
                    className={`px-2.5 py-1 rounded font-medium transition-colors ${
                      wheelTab === id
                        ? "bg-[#262A35] text-white shadow-sm"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {wheelTab === "3-way" ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                <ColorWheelControl
                  label="Shadow"
                  value={localGrade.shadows}
                  onChange={(v, d) => handleGradeChange({ ...localGrade, shadows: v }, d)}
                />
                <ColorWheelControl
                  label="Midtone"
                  value={localGrade.midtones}
                  onChange={(v, d) => handleGradeChange({ ...localGrade, midtones: v }, d)}
                />
                <ColorWheelControl
                  label="Highlight"
                  value={localGrade.highlights}
                  onChange={(v, d) => handleGradeChange({ ...localGrade, highlights: v }, d)}
                />
              </div>
            ) : (
              <div className="max-w-[240px] mx-auto">
                <ColorWheelControl
                  size={140}
                  label={
                    wheelTab === "master"
                      ? "Master (Overall Color Shift)"
                      : wheelTab === "shadows"
                        ? "Shadow"
                        : wheelTab === "midtones"
                          ? "Midtone"
                          : "Highlight"
                  }
                  value={localGrade[wheelTab]}
                  onChange={(v, d) => handleGradeChange({ ...localGrade, [wheelTab]: v }, d)}
                />
              </div>
            )}
          </section>

          {/* 2. Tone Curve (Interactive Point Curve + Highlights/Lights/Darks/Shadows + Option Clipping Mask) */}
          <ToneCurveControl
            value={localGrade.toneCurve}
            onRegionInteract={(region) => {
              if (!region) setActiveToneSlider(null);
              else if (region === "highlights" || region === "lights") setActiveToneSlider("whites");
              else setActiveToneSlider("blacks");
            }}
            onChange={(tc, d) => handleGradeChange({ ...localGrade, toneCurve: tc }, d)}
          />

          {/* 3. Dehaze + Core Tone & White Balance */}
          <section className="bg-studio-panel/75 border border-studio-border rounded-lg p-3 space-y-2.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
              3 · Dehaze &amp; Core Tone
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-3">
              <GradientSlider
                label="Dehaze (Cut Alpine Haze / Add Mist)"
                value={localGrade.dehaze}
                min={-1}
                max={1}
                accentLabel
                trackGradient="linear-gradient(to right, #9aa4b4 0%, #3a4152 50%, #111827 100%)"
                onInteract={(a) => setActiveToneSlider(a ? "blacks" : null)}
                onChange={(v, d) => handleGradeChange({ ...localGrade, dehaze: v }, d)}
              />
              <GradientSlider
                label="Exposure"
                value={localGrade.exposure}
                min={-2}
                max={2}
                display={`${localGrade.exposure >= 0 ? "+" : ""}${localGrade.exposure.toFixed(2)} EV`}
                trackGradient="linear-gradient(to right, #0f1116 0%, #565d6d 50%, #f1f5f9 100%)"
                onInteract={(a) => setActiveToneSlider(a ? "whites" : null)}
                onChange={(v, d) => handleGradeChange({ ...localGrade, exposure: v }, d)}
              />
              <GradientSlider
                label="Contrast"
                value={localGrade.contrast}
                min={-1}
                max={1}
                trackGradient="linear-gradient(to right, #646b78 0%, #3d4350 50%, #090b10 100%)"
                onChange={(v, d) => handleGradeChange({ ...localGrade, contrast: v }, d)}
              />
              <GradientSlider
                label="Saturation"
                value={localGrade.saturation}
                min={-1}
                max={1}
                trackGradient="linear-gradient(to right, #525763 0%, #7d8594 45%, #f59e0b 75%, #ef4444 100%)"
                onChange={(v, d) => handleGradeChange({ ...localGrade, saturation: v }, d)}
              />
              <GradientSlider
                label="Temperature"
                value={localGrade.temp}
                min={-1}
                max={1}
                trackGradient="linear-gradient(to right, #38bdf8 0%, #cbd5e1 50%, #fbbf24 100%)"
                onChange={(v, d) => handleGradeChange({ ...localGrade, temp: v }, d)}
              />
              <GradientSlider
                label="Tint"
                value={localGrade.tint}
                min={-1}
                max={1}
                trackGradient="linear-gradient(to right, #34d399 0%, #cbd5e1 50%, #e879f9 100%)"
                onChange={(v, d) => handleGradeChange({ ...localGrade, tint: v }, d)}
              />
            </div>
          </section>

          {/* 4. Selective 6-Color HSL with Live Hue Gradient & Hue-Linked Saturation Preview */}
          <section className="bg-studio-panel/75 border border-studio-border rounded-lg p-3 space-y-2.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
              4 · Selective Color HSL (Live Color Shift Preview)
            </h3>
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-2.5">
              {HSL_BANDS.map((band) => {
                const val = localGrade.hsl[band.key];
                const shiftedHue = (band.baseHue + val.hue + 360) % 360;
                const updateBand = (patch: Partial<{ hue: number; sat: number }>, d: boolean) =>
                  handleGradeChange(
                    {
                      ...localGrade,
                      hsl: { ...localGrade.hsl, [band.key]: { ...val, ...patch } },
                    },
                    d
                  );
                return (
                  <div
                    key={band.key}
                    className="bg-[#16181F] border border-studio-border/90 rounded-md px-3 py-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-slate-200 flex items-center gap-1.5">
                        <span
                          className="w-2.5 h-2.5 rounded-full inline-block border border-white/25"
                          style={{ backgroundColor: `hsl(${shiftedHue}, 90%, 54%)` }}
                        />
                        {band.label}
                      </span>
                      {(Math.abs(val.hue) > 0.2 || Math.abs(val.sat) > 0.004) && (
                        <button
                          onClick={() => updateBand({ hue: 0, sat: 0 }, false)}
                          className="text-[9px] text-slate-400 hover:text-studio-marigold"
                        >
                          Reset
                        </button>
                      )}
                    </div>
                    <div className="space-y-2">
                      <GradientSlider
                        label="Hue"
                        value={val.hue}
                        min={-60}
                        max={60}
                        step={1}
                        display={`${val.hue >= 0 ? "+" : ""}${Math.round(val.hue)}°`}
                        trackGradient={hueGradientCss(band.baseHue)}
                        onChange={(v, d) => updateBand({ hue: v }, d)}
                      />
                      <GradientSlider
                        label="Saturation"
                        value={val.sat}
                        min={-1}
                        max={1}
                        trackGradient={satGradientCss(band.baseHue, val.hue)}
                        onChange={(v, d) => updateBand({ sat: v }, d)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 5. Halation & Optical Film Glow (Always-Visible Intensity Sliders + Quick Presets) */}
          <section className="bg-studio-panel/90 border border-studio-marigold/30 rounded-lg p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-studio-marigold flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" /> 5 · Halation &amp; Optical Film Glow (Project-Wide)
                </h3>
                <p className="text-[10px] text-slate-400">
                  Drag any slider directly to dial highlight halation, T1.3 lens softness, and organic film grain on top of your grades.
                </p>
              </div>
              <label className="flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={localOptical.keepTitlesCrisp ?? true}
                  onChange={(e) =>
                    handleOpticalChange({ ...localOptical, keepTitlesCrisp: e.target.checked }, false)
                  }
                  className="accent-studio-marigold"
                />
                Keep Titles Crisp Over Glow
              </label>
            </div>

            {/* 1-Click Quick-Start Presets */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              {(
                [
                  {
                    id: "off",
                    label: "Off (Reset FX)",
                    desc: "Zero glow · pure graded Rec.709",
                    defaults: { coolTint: 0, softness: 0, halationStrength: 0, grainStrength: 0 },
                  },
                  {
                    id: "pure_halation",
                    label: "Pure Halation",
                    desc: "Zero color shift · glow + T1.3",
                    defaults: { coolTint: 0.0, softness: 0.95, halationStrength: 1.0, grainStrength: 0.85 },
                  },
                  {
                    id: "natural_soft",
                    label: "Natural Soft",
                    desc: "Subtle cool shadow + bloom",
                    defaults: { coolTint: 0.35, softness: 0.85, halationStrength: 0.8, grainStrength: 0.65 },
                  },
                  {
                    id: "chungking_cool",
                    label: "Chungking Cool",
                    desc: "Cyan mist + strong 35mm glow",
                    defaults: { coolTint: 1.0, softness: 1.0, halationStrength: 1.0, grainStrength: 0.9 },
                  },
                ] as const
              ).map((p) => {
                const active = localOptical.preset === p.id;
                return (
                  <button
                    key={p.id}
                    onClick={() =>
                      handleOpticalChange(
                        {
                          ...localOptical,
                          ...p.defaults,
                          preset: p.id,
                        },
                        false
                      )
                    }
                    className={`p-2 rounded-md border text-left transition-colors ${
                      active
                        ? "bg-studio-marigold/15 border-studio-marigold text-white"
                        : "bg-studio-bg border-studio-border text-slate-300 hover:border-slate-500"
                    }`}
                  >
                    <div className="text-[11px] font-semibold">{p.label}</div>
                    <div className="text-[9px] text-slate-400 mt-0.5">{p.desc}</div>
                  </button>
                );
              })}
            </div>

            {/* Always-Visible Continuous Sliders */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-3 pt-1">
              <GradientSlider
                label="Halation / Deep Glow Strength"
                value={localOptical.halationStrength}
                min={0}
                max={1.5}
                showCenterTick={false}
                accentLabel
                display={`${Math.round(localOptical.halationStrength * 100)}%`}
                trackGradient="linear-gradient(to right, #1e222b 0%, #b45309 60%, #fde68a 100%)"
                onChange={(v, d) => handleOpticalChange({ ...localOptical, halationStrength: v }, d)}
              />
              <GradientSlider
                label="T1.3 Lens Softness (Melt Sharpness)"
                value={localOptical.softness}
                min={0}
                max={1.5}
                showCenterTick={false}
                display={`${Math.round(localOptical.softness * 100)}%`}
                trackGradient="linear-gradient(to right, #1e222b 0%, #64748b 65%, #e2e8f0 100%)"
                onChange={(v, d) => handleOpticalChange({ ...localOptical, softness: v }, d)}
              />
              <GradientSlider
                label="Organic 35mm Film Grain"
                value={localOptical.grainStrength}
                min={0}
                max={1.5}
                showCenterTick={false}
                display={`${Math.round(localOptical.grainStrength * 100)}%`}
                trackGradient="linear-gradient(to right, #1e222b 0%, #525866 65%, #cbd5e1 100%)"
                onChange={(v, d) => handleOpticalChange({ ...localOptical, grainStrength: v }, d)}
              />
              <GradientSlider
                label="Cool Atmospheric Shadow Tint"
                value={localOptical.coolTint}
                min={0}
                max={1.5}
                showCenterTick={false}
                display={`${Math.round(localOptical.coolTint * 100)}%`}
                trackGradient="linear-gradient(to right, #1e222b 0%, #0284c7 65%, #7dd3fc 100%)"
                onChange={(v, d) =>
                  handleOpticalChange(
                    {
                      ...localOptical,
                      coolTint: v,
                      preset: v > 0.05 && localOptical.preset === "pure_halation" ? "natural_soft" : localOptical.preset,
                    },
                    d
                  )
                }
              />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
