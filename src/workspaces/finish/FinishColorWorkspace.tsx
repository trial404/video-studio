import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Copy,
  Download,
  HardDrive,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import {
  createDefaultWgpuClipGrade,
  createDefaultWgpuOptical,
  type FinishConformResult,
  type PhotoClipItem,
  type VideoClipItem,
  type WgpuClipGrade,
  type WgpuMaskLayer,
  type WgpuOpticalConfig,
} from "@shared/schema";
import { useStudioStore } from "../../state/useStudioStore";
import {
  buildLookPreset,
  createMaskLayer,
  createRemapSlot,
  drawScopeCanvas,
  hueShortName,
  isWgpuGradeModified,
  isWgpuOpticalActive,
  MAX_MASK_LAYERS,
  MAX_REMAP_SLOTS,
  normalizeWgpuClipGrade,
  normalizeWgpuOptical,
  parseCubeText,
  rgbToHsv,
  type LookPresetId,
  type WgpuCombinedParams,
  type WgpuViewState,
} from "./wgpuMath";
import { WebGpuEffectsEngine } from "./wgpuEngine";
import { CollapsibleModule } from "./FinishControls";
import { MasksPanel, type MaskJobStatus } from "./MasksPanel";
import { ColorWheelsSection } from "./RingColorWheel";
import { ToneCurveModule } from "./ToneCurveModule";
import { PrimaryGradePanel } from "./PrimaryGradePanel";
import { PieSliceRemapPanel, type EyedropperMode } from "./PieSliceRemapPanel";
import { LutModuleBody, OpticalFilmPanel } from "./OpticalFilmPanel";
import { FinishFullReelPreviewModal } from "./FinishFullReelPreviewModal";

type ModId = "masks" | "wheels" | "curve" | "primary" | "hsl" | "lut" | "optical";

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00.0";
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, "0");
  return `${m}:${s}`;
}

export const FinishColorWorkspace: React.FC<{ isActive: boolean }> = ({ isActive }) => {
  const project = useStudioStore((s) => s.project);
  const rawDriveLabel = useStudioStore((s) => s.rawDriveLabel);
  const selectedItemId = useStudioStore((s) => s.selectedItemId);
  const selectItem = useStudioStore((s) => s.selectItem);
  const applyOps = useStudioStore((s) => s.applyOps);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const runJob = useStudioStore((s) => s.runJob);
  const jobs = useStudioStore((s) => s.jobs);

  const [fullPreviewOpen, setFullPreviewOpen] = useState(false);
  const [fullPreviewJobId, setFullPreviewJobId] = useState<string | null>(null);
  const [fullPreviewPath, setFullPreviewPath] = useState<string | null>(null);
  const [fullPreviewError, setFullPreviewError] = useState<string | null>(null);

  const [conformData, setConformData] = useState<FinishConformResult | null>(null);
  const [conforming, setConforming] = useState(false);
  const [conformProgress, setConformProgress] = useState<{ done: number; total: number; filename: string } | null>(null);
  const [conformError, setConformError] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [clipConforming, setClipConforming] = useState(false);

  const [localClipGrade, setLocalClipGrade] = useState<WgpuClipGrade>(() => createDefaultWgpuClipGrade());
  const [localOptical, setLocalOptical] = useState<WgpuOpticalConfig>(() => createDefaultWgpuOptical());
  const [clipboardGrade, setClipboardGrade] = useState<WgpuClipGrade | null>(null);
  const [availableLuts, setAvailableLuts] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [statusToast, setStatusToast] = useState<string | null>(null);

  // Collapsible rack state (exact Effects Lab modules 0..6)
  const [collapsedMods, setCollapsedMods] = useState<Set<ModId>>(() => new Set());
  const [selectedMaskId, setSelectedMaskId] = useState<string | null>(null);
  const [aiFullClip, setAiFullClip] = useState(true);
  const [activeRemapSlot, setActiveRemapSlot] = useState(0);
  const [eyedropperMode, setEyedropperMode] = useState<EyedropperMode>(null);
  const [maskPickTarget, setMaskPickTarget] = useState(false);
  const [maskJob, setMaskJob] = useState<MaskJobStatus | null>(null);

  // Stage & WebGPU state
  const [gpuReady, setGpuReady] = useState(false);
  const [gpuError, setGpuError] = useState<string | null>(null);
  const [gpuLabel, setGpuLabel] = useState("Initializing WebGPU…");
  const [viewMode, setViewMode] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [baseViewMode, setBaseViewMode] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [splitX, setSplitX] = useState(0.5);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [scopeMode, setScopeMode] = useState<"parade" | "luma">("parade");
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopClip, setLoopClip] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const photoImgRef = useRef<HTMLImageElement | null>(null);
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<WebGpuEffectsEngine | null>(null);
  const matteVideosRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const conformedSigRef = useRef("");
  const saveTimerRef = useRef<number | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const lutCacheRef = useRef<Map<string, ReturnType<typeof parseCubeText>>>(new Map());
  const dragRef = useRef<{ active: boolean; lastX: number; lastY: number }>({ active: false, lastX: 0, lastY: 0 });
  const activeSourceKindRef = useRef<"video" | "photo">("photo");

  const paramsRef = useRef<WgpuCombinedParams>({
    grade: localClipGrade.grade,
    lut: localClipGrade.lut,
    masks: localClipGrade.masks,
    optical: localOptical,
  });
  const viewRef = useRef<WgpuViewState>({ viewMode: 0, splitX: 0.5, zoom: 1, panX: 0, panY: 0 });
  const scopeModeRef = useRef<"parade" | "luma">(scopeMode);

  paramsRef.current = {
    grade: localClipGrade.grade,
    lut: localClipGrade.lut,
    masks: localClipGrade.masks,
    optical: localOptical,
  };
  viewRef.current = { viewMode, splitX, zoom, panX: pan.x, panY: pan.y };
  scopeModeRef.current = scopeMode;

  const showToast = useCallback((msg: string, ms = 3200) => {
    setStatusToast(msg);
    if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
    if (ms > 0) {
      statusTimerRef.current = window.setTimeout(() => setStatusToast(null), ms);
    }
  }, []);

  const toggleMod = (id: ModId) => {
    setCollapsedMods((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const v1Clips = useMemo(() => {
    if (!project) return [];
    const v1 = project.tracks.find((t) => t.id === "V1_MAIN");
    return (v1?.items ?? [])
      .filter((it): it is VideoClipItem | PhotoClipItem => !it.muted && (it.type === "video" || it.type === "photo"))
      .sort((a, b) => a.startFrame - b.startFrame);
  }, [project]);

  const v1CutSignature = useMemo(() => {
    if (!project) return "";
    return `${project.projectId}:${v1Clips
      .map((c) => `${c.id}@${c.startFrame}+${c.durationInFrames}/${c.type === "video" ? c.trimBeforeFrames : 0}`)
      .join("|")}`;
  }, [project, v1Clips]);

  const activeClipInfo = useMemo(
    () => conformData?.clips.find((c) => c.clipId === selectedClipId) ?? conformData?.clips[0] ?? null,
    [conformData, selectedClipId]
  );

  const activeClipIndex = useMemo(() => {
    if (!conformData || !activeClipInfo) return -1;
    return conformData.clips.findIndex((c) => c.clipId === activeClipInfo.clipId);
  }, [conformData, activeClipInfo]);

  // Fetch available .cube LUTs once
  useEffect(() => {
    fetch("/api/luts")
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d?.luts)) setAvailableLuts(d.luts);
      })
      .catch(() => {});
  }, []);

  const syncMatteVideos = useCallback((force = false) => {
    const vid = videoRef.current;
    if (!vid || activeSourceKindRef.current !== "video") return;
    const curT = vid.currentTime || 0;
    for (const layer of paramsRef.current.masks) {
      if (layer.type !== "ai_matte" || !layer.matteUrl) continue;
      const mv = matteVideosRef.current.get(layer.id);
      if (!mv || mv.readyState < 2) continue;
      const startS = layer.matteStartSec || 0;
      const dur = Number.isFinite(mv.duration) && mv.duration > 0 ? mv.duration : (layer.matteDurationSec || 0);
      if (!Number.isFinite(dur) || dur <= 0) continue;
      const targetM = Math.max(0, Math.min(Math.max(0, dur - 0.01), curT - startS));
      if (force || Math.abs((mv.currentTime || 0) - targetM) > 0.035) {
        mv.currentTime = targetM;
      }
      if (!vid.paused && mv.paused) void mv.play().catch(() => {});
      else if (vid.paused && !mv.paused) mv.pause();
    }
  }, []);

  const renderOnce = useCallback(
    (uploadSource: boolean) => {
      const eng = engineRef.current;
      if (!eng || !eng.device) return;
      const vid = videoRef.current;
      const img = photoImgRef.current;
      let source: HTMLVideoElement | HTMLImageElement | null = null;
      if (activeSourceKindRef.current === "video" && vid && vid.readyState >= 2 && vid.videoWidth > 0) {
        source = vid;
      } else if (img && img.complete && img.naturalWidth > 0) {
        source = img;
      }
      if (!source) return;
      if (uploadSource && source instanceof HTMLVideoElement) syncMatteVideos(false);
      const frameIdx = source instanceof HTMLVideoElement ? Math.max(0, Math.round(source.currentTime * 30)) : 0;

      eng.renderSource(
        source,
        paramsRef.current,
        frameIdx,
        viewRef.current,
        true,
        matteVideosRef.current,
        uploadSource,
        (scopeData) => {
          drawScopeCanvas(scopeData, eng.scopeCols, eng.scopeRows, scopeModeRef.current, scopeCanvasRef.current);
        }
      );
    },
    [syncMatteVideos]
  );

  // Init WebGPU once when Tab 3 activates
  useEffect(() => {
    if (!isActive || !canvasRef.current || engineRef.current) return;
    let cancelled = false;
    const eng = new WebGpuEffectsEngine(canvasRef.current);
    engineRef.current = eng;
    eng
      .init()
      .then(() => {
        if (cancelled) return;
        setGpuReady(true);
        setGpuError(null);
        setGpuLabel(`Idle (0% GPU) · ${eng.adapterLabel}`);
        renderOnce(true);
      })
      .catch((err) => {
        if (cancelled) return;
        setGpuError(err?.message || String(err));
        setGpuReady(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isActive, renderOnce]);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
      for (const mv of matteVideosRef.current.values()) {
        mv.pause();
        mv.removeAttribute("src");
        mv.remove();
      }
      matteVideosRef.current.clear();
      engineRef.current?.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isActive && videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
      setIsPlaying(false);
    }
  }, [isActive]);

  // Conform filmstrip thumbnails
  const runConform = useCallback(async () => {
    if (!project) return;
    setConforming(true);
    setConformError(null);
    setConformProgress({ done: 0, total: Math.max(1, v1Clips.length), filename: "Scanning locked cut…" });
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project.projectId)}/finish/conform?stream=1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conformSlices: false, stream: true }),
      });
      if (!res.ok || !res.body) throw new Error(`Conform failed (${res.status})`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let finalResult: FinishConformResult | null = null;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const ln of lines) {
          if (!ln.trim()) continue;
          const ev = JSON.parse(ln);
          if (ev.type === "progress") setConformProgress({ done: ev.done, total: ev.total, filename: ev.filename });
          else if (ev.type === "done") finalResult = ev.result;
          else if (ev.type === "error") throw new Error(ev.error || "Conform failed");
        }
      }
      if (!finalResult) throw new Error("Conform returned no result");
      conformedSigRef.current = v1CutSignature;
      setConformData(finalResult);
      setLocalOptical(normalizeWgpuOptical(finalResult.wgpuOptical ?? project.meta.wgpuOptical));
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
    if (conformedSigRef.current !== v1CutSignature && !conforming) {
      void runConform();
    }
  }, [isActive, project, v1CutSignature, conforming, runConform]);

  useEffect(() => {
    if (!isActive || !selectedClipId) return;
    if (selectedItemId !== selectedClipId) {
      selectItem(selectedClipId);
    }
  }, [isActive, selectedClipId, selectedItemId, selectItem]);

  const fullPreviewJob = useMemo(
    () => (fullPreviewJobId ? jobs.find((j) => j.jobId === fullPreviewJobId) ?? null : null),
    [jobs, fullPreviewJobId]
  );

  useEffect(() => {
    if (!fullPreviewJob) return;
    if (fullPreviewJob.status === "done") {
      const out =
        fullPreviewJob.outputPath ||
        (fullPreviewJob.result as { outputPath?: string } | undefined)?.outputPath ||
        null;
      if (out) setFullPreviewPath(out);
      setFullPreviewError(null);
    } else if (fullPreviewJob.status === "error") {
      setFullPreviewError(fullPreviewJob.error || "1080p full-reel render failed");
    }
  }, [fullPreviewJob?.status, fullPreviewJob?.outputPath, fullPreviewJob?.error]);

  const triggerFullReelPreview = useCallback(async () => {
    if (!project) return;
    if (videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
      setIsPlaying(false);
    }
    setFullPreviewOpen(true);
    setFullPreviewError(null);
    setFullPreviewPath(null);
    try {
      const res = (await runJob("render-video", {
        mode: "master",
        outputName: "finish_preview_1080p.mp4",
        allowProxyFallback: true,
        async: true,
      })) as { jobId?: string; outputPath?: string } | undefined;
      if (res?.jobId) setFullPreviewJobId(res.jobId);
      else if (res?.outputPath) setFullPreviewPath(res.outputPath);
    } catch (e: any) {
      setFullPreviewError(e?.message || String(e));
    }
  }, [project, runJob]);

  // Sync local clip grade & global optical from project.json (handles Clip switch + Undo/Redo)
  useEffect(() => {
    if (!activeClipInfo) return;
    const liveItem = v1Clips.find((c) => c.id === activeClipInfo.clipId);
    const norm = normalizeWgpuClipGrade(liveItem?.wgpuGrade ?? activeClipInfo.wgpuGrade);
    setLocalClipGrade(norm);
    setSelectedMaskId((cur) => (cur && norm.masks.some((m) => m.id === cur) ? cur : norm.masks[0]?.id ?? null));
  }, [activeClipInfo?.clipId, project?.revision]);

  useEffect(() => {
    if (!project) return;
    setLocalOptical(normalizeWgpuOptical(project.meta.wgpuOptical));
  }, [project?.projectId, project?.revision]);

  // Load selected clip (instant frame PNG -> seamless 1080p SDR conformed video)
  useEffect(() => {
    if (!activeClipInfo || !project || !isActive) return;
    let cancelled = false;
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(activeClipInfo.durationInFrames / Math.max(1, activeClipInfo.fps));
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setEyedropperMode(null);
    setMaskPickTarget(false);

    if (videoRef.current) videoRef.current.pause();

    activeSourceKindRef.current = "photo";
    const img = photoImgRef.current;
    if (img) {
      img.crossOrigin = "anonymous";
      img.onload = () => {
        if (!cancelled && activeSourceKindRef.current === "photo") renderOnce(true);
      };
      img.src = activeClipInfo.frameUrl;
    }

    if (activeClipInfo.type !== "video") return;

    const attachVideo = (url: string) => {
      const vid = videoRef.current;
      if (!vid || cancelled) return;
      if (vid.dataset.loadedUrl === url) {
        if (vid.readyState >= 2) {
          activeSourceKindRef.current = "video";
          renderOnce(true);
        }
        return;
      }
      vid.dataset.loadedUrl = url;
      vid.src = url;
      vid.load();
    };

    if (activeClipInfo.conformedUrl) {
      attachVideo(activeClipInfo.conformedUrl);
    } else {
      setClipConforming(true);
      fetch(`/api/projects/${encodeURIComponent(project.projectId)}/finish/conform-clip`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clipId: activeClipInfo.clipId }),
      })
        .then((r) => r.json())
        .then((res) => {
          if (cancelled) return;
          if (res?.ok && res.conformedUrl) {
            setConformData((prev) =>
              prev
                ? {
                    ...prev,
                    clips: prev.clips.map((c) =>
                      c.clipId === activeClipInfo.clipId
                        ? { ...c, conformedPath: res.conformedPath, conformedUrl: res.conformedUrl, videoUrl: res.conformedUrl }
                        : c
                    ),
                  }
                : prev
            );
            attachVideo(res.conformedUrl);
          } else if (activeClipInfo.videoUrl) {
            attachVideo(activeClipInfo.videoUrl);
          }
        })
        .catch(() => {
          if (!cancelled && activeClipInfo.videoUrl) attachVideo(activeClipInfo.videoUrl);
        })
        .finally(() => {
          if (!cancelled) setClipConforming(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [activeClipInfo?.clipId, project?.projectId, isActive, renderOnce]);

  // Load .cube LUT into GPU
  useEffect(() => {
    const lutPath = localClipGrade.lut.path;
    const eng = engineRef.current;
    if (!gpuReady || !eng || !localClipGrade.lut.enabled || !lutPath) return;
    const cached = lutCacheRef.current.get(lutPath);
    if (cached) {
      if (eng.lutInfo.loadedKey !== lutPath) eng.setLutData(lutPath, cached);
      renderOnce(false);
      return;
    }
    fetch(`/api/luts/${encodeURIComponent(lutPath)}`)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`LUT ${r.status}`))))
      .then((txt) => {
        const parsed = parseCubeText(txt);
        lutCacheRef.current.set(lutPath, parsed);
        eng.setLutData(lutPath, parsed);
        renderOnce(false);
      })
      .catch(() => {});
  }, [gpuReady, localClipGrade.lut.enabled, localClipGrade.lut.path, renderOnce]);

  // Manage offscreen AI matte <video> elements
  useEffect(() => {
    const map = matteVideosRef.current;
    const activeIds = new Set<string>();
    for (const m of localClipGrade.masks) {
      if (m.type !== "ai_matte" || !m.matteUrl) continue;
      activeIds.add(m.id);
      const existing = map.get(m.id);
      if (!existing || existing.dataset.srcUrl !== m.matteUrl) {
        const mv = document.createElement("video");
        mv.muted = true;
        mv.playsInline = true;
        mv.loop = true;
        mv.crossOrigin = "anonymous";
        mv.dataset.srcUrl = m.matteUrl;
        mv.style.cssText = "position:fixed;left:-9999px;top:20px;width:2px;height:2px;opacity:0.01;pointer-events:none;";
        mv.addEventListener("loadeddata", () => {
          syncMatteVideos(true);
          renderOnce(true);
        });
        mv.addEventListener("seeked", () => renderOnce(true));
        mv.src = m.matteUrl;
        document.body.appendChild(mv);
        mv.load();
        map.set(m.id, mv);
      }
    }
    for (const [id, mv] of map.entries()) {
      if (!activeIds.has(id)) {
        mv.pause();
        mv.removeAttribute("src");
        mv.remove();
        map.delete(id);
      }
    }
  }, [localClipGrade.masks, renderOnce, syncMatteVideos]);

  // Demand-driven 0%-idle GPU redraw on state change
  useEffect(() => {
    if (!gpuReady || isPlaying) return;
    renderOnce(false);
  }, [gpuReady, isPlaying, localClipGrade, localOptical, viewMode, splitX, zoom, pan, scopeMode, renderOnce]);

  // Playback RAF loop
  useEffect(() => {
    if (!isPlaying || !gpuReady) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      if (gpuReady && engineRef.current) {
        const w = engineRef.current.width || 1080;
        const h = engineRef.current.height || 1920;
        setGpuLabel(`Idle (0% GPU) · ${w}×${h} WebGPU`);
      }
      return;
    }
    let lastTs = performance.now();
    let frameCount = 0;
    const tick = () => {
      const vid = videoRef.current;
      if (!vid || vid.paused) {
        setIsPlaying(false);
        return;
      }
      setCurrentTime(vid.currentTime);
      renderOnce(true);
      frameCount++;
      const now = performance.now();
      if (now - lastTs >= 500) {
        const fps = Math.round((frameCount * 1000) / (now - lastTs));
        setGpuLabel(`Playing · ${fps} fps · ${engineRef.current?.width || 1080}×${engineRef.current?.height || 1920} WebGPU`);
        lastTs = now;
        frameCount = 0;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [isPlaying, gpuReady, renderOnce]);

  // Persistence via reversible StudioOps
  const persistClipGrade = useCallback(
    (clipId: string, next: WgpuClipGrade) => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      setSaving(true);
      saveTimerRef.current = window.setTimeout(async () => {
        try {
          await applyOps(
            [
              {
                op: "set_clip_wgpu_grade",
                itemId: clipId,
                wgpuGrade: isWgpuGradeModified(next) ? next : null,
              },
            ],
            `WebGPU grade on ${clipId}`
          );
          setSavedNotice(true);
          window.setTimeout(() => setSavedNotice(false), 1100);
        } finally {
          setSaving(false);
        }
      }, 180);
    },
    [applyOps]
  );

  const handleClipGradeChange = useCallback(
    (next: WgpuClipGrade, dragging: boolean) => {
      setLocalClipGrade(next);
      if (!dragging && activeClipInfo) {
        persistClipGrade(activeClipInfo.clipId, next);
      }
    },
    [activeClipInfo, persistClipGrade]
  );

  const handleOpticalChange = useCallback(
    (next: WgpuOpticalConfig, dragging: boolean) => {
      setLocalOptical(next);
      if (!dragging) {
        void applyOps(
          [{ op: "set_wgpu_optical", wgpuOptical: isWgpuOpticalActive(next) ? next : null }],
          "Updated WebGPU optical finish"
        );
        setSavedNotice(true);
        window.setTimeout(() => setSavedNotice(false), 1100);
      }
    },
    [applyOps]
  );

  const togglePlay = useCallback(() => {
    const vid = videoRef.current;
    if (!vid || activeSourceKindRef.current !== "video") return;
    if (vid.paused) {
      void vid.play().then(() => {
        syncMatteVideos(true);
        setIsPlaying(true);
      });
    } else {
      vid.pause();
      for (const mv of matteVideosRef.current.values()) mv.pause();
      setIsPlaying(false);
    }
  }, [syncMatteVideos]);

  // Keyboard shortcuts (exact Effects Lab: Alt=Whites Clip, Meta=Blacks Clip, O=Red Overlay, Esc=Cancel Pick, Space=Play)
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (document.activeElement as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Alt") {
        setViewMode(3);
      } else if (e.key === "Meta") {
        setViewMode(4);
      } else if (e.key === "Escape" && (eyedropperMode || maskPickTarget)) {
        setEyedropperMode(null);
        setMaskPickTarget(false);
      } else if (e.key === "o" || e.key === "O") {
        const curMasks = paramsRef.current.masks;
        const target = curMasks.find((m) => m.id === selectedMaskId) ?? curMasks[0];
        if (target) {
          const nextMasks = curMasks.map((m) => (m.id === target.id ? { ...m, showOverlay: !m.showOverlay } : m));
          handleClipGradeChange({ ...localClipGrade, masks: nextMasks }, false);
        }
      } else if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Alt" || e.key === "Meta") {
        setViewMode(baseViewMode);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [isActive, baseViewMode, eyedropperMode, maskPickTarget, selectedMaskId, localClipGrade, handleClipGradeChange, togglePlay]);

  const applyLookPreset = async (id: LookPresetId, label: string) => {
    const preset = buildLookPreset(id);
    const keepMasks = id === "neutral" ? [] : localClipGrade.masks;
    const nextClip: WgpuClipGrade = { ...preset.clip, masks: keepMasks };
    setLocalClipGrade(nextClip);
    setLocalOptical(preset.optical);
    if (activeClipInfo) {
      await applyOps(
        [
          { op: "set_clip_wgpu_grade", itemId: activeClipInfo.clipId, wgpuGrade: isWgpuGradeModified(nextClip) ? nextClip : null },
          { op: "set_wgpu_optical", wgpuOptical: isWgpuOpticalActive(preset.optical) ? preset.optical : null },
        ],
        `Applied look preset: ${label}`
      );
    }
    showToast(`Applied preset: ${label}`);
  };

  const applyGradeToAllClips = async () => {
    if (!v1Clips.length) return;
    const val = isWgpuGradeModified(localClipGrade) ? localClipGrade : null;
    await applyOps(
      v1Clips.map((c) => ({ op: "set_clip_wgpu_grade" as const, itemId: c.id, wgpuGrade: val })),
      `Applied WebGPU grade to all ${v1Clips.length} clips`
    );
    showToast(`Applied clip grade to all ${v1Clips.length} clips`);
  };

  // Run Apple Vision ANE masker (exact Effects Lab streaming progress + auto-append new AI layer)
  const runVisionMask = useCallback(
    async (mode: "auto-person" | "click-subject", x = 0.5, y = 0.5) => {
      if (!project || !activeClipInfo || clipConforming) return;
      if (paramsRef.current.masks.length >= MAX_MASK_LAYERS) {
        showToast(`Maximum ${MAX_MASK_LAYERS} mask layers reached. Delete a layer first.`);
        return;
      }
      const clipPath = activeClipInfo.conformedPath || activeClipInfo.sourcePath;
      const curT = videoRef.current?.currentTime || 0;
      const maxSec = aiFullClip ? 0 : 15;
      const startSec = mode === "click-subject" ? Math.max(0, curT - 0.02) : aiFullClip ? 0 : Math.max(0, curT - 1.5);

      setMaskPickTarget(false);
      setMaskJob({ running: true, stage: "Starting Apple Vision Neural Engine matte tracking…", pct: 4 });
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(project.projectId)}/finish/mask`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clipPath, mode, x, y, startSec, maxSec, fullClip: aiFullClip }),
        });
        if (!res.ok || !res.body) throw new Error(`Mask request failed (${res.status})`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let finalData: any = null;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const ln of lines) {
            if (!ln.trim()) continue;
            const ev = JSON.parse(ln);
            if (ev.event === "status") {
              setMaskJob({ running: true, stage: ev.stage, pct: 6 });
            } else if (ev.event === "progress") {
              setMaskJob({
                running: true,
                stage: `Tracking subject: ${ev.pct}% · ${ev.frame}/${ev.total} frames · ${ev.fps} fps · ${ev.coveragePct}% masked`,
                pct: ev.pct ?? 50,
              });
            } else if (ev.event === "result") {
              finalData = ev;
            } else if (ev.event === "error") {
              throw new Error(ev.error || "Mask generation failed");
            }
          }
        }
        if (!finalData || !finalData.matteUrl) throw new Error("No matte produced");
        if (finalData.maskedFrames === 0) {
          showToast("No subject detected (0% coverage). Scrub to a clear frame or use Luma/Hue Range.", 5000);
          return;
        }
        const curMasks = paramsRef.current.masks;
        const layer: WgpuMaskLayer = createMaskLayer("ai_matte", {
          name: mode === "click-subject" ? `Subject AI (${curMasks.length + 1})` : `Person AI (${curMasks.length + 1})`,
          protectMtf: true,
          showOverlay: true,
          mattePath: finalData.mattePath,
          matteUrl: finalData.matteUrl,
          matteStartSec: finalData.startSec ?? startSec,
          matteDurationSec: finalData.durationSec ?? (aiFullClip ? duration : 15),
        });
        setSelectedMaskId(layer.id);
        handleClipGradeChange(
          { grade: paramsRef.current.grade, lut: paramsRef.current.lut, masks: [...curMasks, layer] },
          false
        );
        showToast(
          `Locked ${layer.name} (${finalData.coveragePct}% area · ${finalData.maskedFrames}/${finalData.frames}f) · Press O to toggle red overlay`,
          5000
        );
      } catch (e: any) {
        setMaskJob({ running: false, stage: "", pct: 0, error: e?.message || String(e) });
        return;
      }
      setMaskJob(null);
    },
    [project, activeClipInfo, clipConforming, aiFullClip, duration, handleClipGradeChange, showToast]
  );

  // Zoom-aware 3x3 pixel eyedropper (exact Effects Lab formula)
  const sampleHsvAtUV = (u: number, v: number) => {
    const src =
      activeSourceKindRef.current === "video" && videoRef.current && videoRef.current.readyState >= 2
        ? videoRef.current
        : photoImgRef.current;
    if (!src) return null;
    const sw = src instanceof HTMLVideoElement ? src.videoWidth : src.naturalWidth;
    const sh = src instanceof HTMLVideoElement ? src.videoHeight : src.naturalHeight;
    if (!sw || !sh) return null;
    const visU = (u - 0.5) / (zoom || 1) + 0.5 - pan.x;
    const visV = (v - 0.5) / (zoom || 1) + 0.5 - pan.y;
    const sx = Math.max(0, Math.min(sw - 3, Math.floor(visU * sw) - 1));
    const sy = Math.max(0, Math.min(sh - 3, Math.floor(visV * sh) - 1));
    const tmp = document.createElement("canvas");
    tmp.width = 1;
    tmp.height = 1;
    const tctx = tmp.getContext("2d", { willReadFrequently: true });
    if (!tctx) return null;
    tctx.drawImage(src, sx, sy, 3, 3, 0, 0, 1, 1);
    const px = tctx.getImageData(0, 0, 1, 1).data;
    return rgbToHsv(px[0], px[1], px[2]);
  };

  // Interactive Stage pointer handler (Eyedropper / Click-Subject / Radial Center / Split Wipe / Zoom Pan)
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    const v = Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)));

    if (eyedropperMode) {
      const mode = eyedropperMode;
      const hsv = sampleHsvAtUV(u, v);
      setEyedropperMode(null);
      if (hsv) {
        const pickedH = Math.round(hsv.h) % 360;
        const pickedMinSat = Math.max(0.05, Math.min(0.28, Number((hsv.s * 0.45).toFixed(2))));
        const remaps = [...localClipGrade.grade.remaps];
        if (mode === "repick" && remaps[activeRemapSlot]) {
          const s = { ...remaps[activeRemapSlot] };
          const wasNeutral = Math.abs(((s.targetHue - s.center + 540) % 360) - 180) < 1;
          s.center = pickedH;
          if (wasNeutral) s.targetHue = pickedH;
          s.minSat = pickedMinSat;
          s.enabled = true;
          remaps[activeRemapSlot] = s;
          showToast(`Updated source to ${pickedH}° ${hueShortName(pickedH)} (Sat ${Math.round(hsv.s * 100)}%)`);
        } else if (remaps.length < MAX_REMAP_SLOTS) {
          remaps.push(createRemapSlot(pickedH, { minSat: pickedMinSat }));
          setActiveRemapSlot(remaps.length - 1);
          showToast(`Added swatch: ${pickedH}° ${hueShortName(pickedH)} (${remaps.length}/${MAX_REMAP_SLOTS})`);
        }
        handleClipGradeChange({ ...localClipGrade, grade: { ...localClipGrade.grade, remaps } }, false);
      }
      return;
    }

    if (maskPickTarget) {
      void runVisionMask("click-subject", u, v);
      return;
    }

    const selLayer = localClipGrade.masks.find((m) => m.id === selectedMaskId) ?? localClipGrade.masks[0];
    if (selLayer?.enabled && selLayer.type === "radial" && viewMode !== 1 && zoom <= 1.01) {
      const nextMasks = localClipGrade.masks.map((m) =>
        m.id === selLayer.id ? { ...m, geom: [u, v, m.geom[2], m.geom[3]] as [number, number, number, number] } : m
      );
      handleClipGradeChange({ ...localClipGrade, masks: nextMasks }, false);
      return;
    }

    dragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (viewMode === 1) {
      setSplitX(Math.max(0.02, Math.min(0.98, u)));
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active || !canvasRef.current) return;
    const r = canvasRef.current.getBoundingClientRect();
    if (viewMode === 1) {
      setSplitX(Math.max(0.02, Math.min(0.98, (e.clientX - r.left) / Math.max(1, r.width))));
    } else if (zoom > 1.01) {
      const dx = (e.clientX - dragRef.current.lastX) / (r.width * zoom);
      const dy = (e.clientY - dragRef.current.lastY) / (r.height * zoom);
      dragRef.current.lastX = e.clientX;
      dragRef.current.lastY = e.clientY;
      setPan((p) => ({ x: p.x + dx, y: p.y + dy }));
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleCubeUpload = async (file: File) => {
    try {
      const rawText = await file.text();
      const parsed = parseCubeText(rawText);
      const safeReqName =
        file.name
          .trim()
          .replace(/\.cube$/i, "")
          .replace(/[^A-Za-z0-9._-]+/g, "_")
          .replace(/^_+|_+$/g, "") || "custom_lut";
      const res = await fetch("/api/luts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: `${safeReqName}.cube`, content: rawText }),
      });
      const resData = await res.json().catch(() => ({}));
      if (!res.ok || !resData?.ok) {
        throw new Error(resData?.error || `Failed to save LUT (${res.status})`);
      }
      const savedName: string = resData.filename || `${safeReqName}.cube`;
      if (Array.isArray(resData.luts)) {
        setAvailableLuts(resData.luts);
      }
      lutCacheRef.current.set(savedName, parsed);
      engineRef.current?.setLutData(savedName, parsed);
      handleClipGradeChange(
        {
          grade: paramsRef.current.grade,
          masks: paramsRef.current.masks,
          lut: { ...paramsRef.current.lut, path: savedName, enabled: true },
        },
        false
      );
      showToast(`Saved & loaded 3D LUT: ${savedName}`);
    } catch (e: any) {
      showToast(`LUT error: ${e?.message || String(e)}`);
    }
  };

  if (!project) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm text-slate-400 bg-studio-bg">
        Open a cut in Editor or Batch Factory to grade and finish in 1080p WebGPU.
      </div>
    );
  }

  const cutDirty = conformedSigRef.current !== "" && conformedSigRef.current !== v1CutSignature;
  const conformPct = conformProgress ? Math.round((conformProgress.done / Math.max(1, conformProgress.total)) * 100) : 0;
  const pickActive = Boolean(eyedropperMode || maskPickTarget);

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#0c0e13] text-slate-100 overflow-hidden">
      {/* Offscreen video (NOT display:none) so Chrome presents hardware GPU VideoFrames cleanly */}
      <video
        ref={videoRef}
        muted
        loop={loopClip}
        playsInline
        crossOrigin="anonymous"
        style={{ position: "fixed", left: -9999, top: 0, width: 2, height: 2, opacity: 0.01, pointerEvents: "none" }}
        onEnded={() => setIsPlaying(false)}
        onLoadedData={(e) => {
          activeSourceKindRef.current = "video";
          const v = e.currentTarget;
          if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration);
          syncMatteVideos(true);
          renderOnce(true);
          if (engineRef.current) setGpuLabel(`Idle (0% GPU) · ${v.videoWidth}×${v.videoHeight} WebGPU`);
        }}
        onCanPlay={() => {
          if (activeSourceKindRef.current === "video") renderOnce(true);
        }}
        onSeeked={() => {
          if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
          syncMatteVideos(true);
          renderOnce(true);
        }}
      />
      <img ref={photoImgRef} alt="" className="hidden" />

      {/* Top Production Bar */}
      <div className="shrink-0 bg-[#13161f] border-b border-[#262c3b] px-3.5 py-2 flex items-center justify-between gap-2.5 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <button
            onClick={() => setActiveTab("editor")}
            className="px-2 py-1 rounded bg-[#191d28] hover:bg-[#222736] border border-[#262c3b] text-[11px] text-slate-300 flex items-center gap-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Editor
          </button>
          <span className="text-xs font-semibold text-white truncate">Color &amp; FX · {project.meta.title}</span>
          <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-400/30 text-[10px] font-mono text-emerald-300">
            {gpuError ? "WebGPU Error" : gpuLabel}
          </span>
          {conformData && (
            <span
              className={`px-2 py-0.5 rounded border text-[10px] font-mono flex items-center gap-1 ${
                conformData.oricoCount > 0 && conformData.proxyFallbackCount === 0
                  ? "bg-emerald-500/10 border-emerald-500/35 text-emerald-300"
                  : "bg-amber-500/10 border-amber-500/35 text-amber-300"
              }`}
            >
              <HardDrive className="w-3 h-3" />
              {conformData.oricoCount}/{conformData.clips.length} {rawDriveLabel} 1080p
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {saving && <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />}
          {savedNotice && (
            <span className="text-[10px] text-emerald-400 font-mono flex items-center gap-0.5">
              <Check className="w-3 h-3" /> Saved
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setClipboardGrade(structuredClone(localClipGrade));
              showToast("Copied clip grade");
            }}
            className="px-2 py-1 rounded bg-[#191d28] border border-[#262c3b] text-[11px] text-slate-300 hover:text-white flex items-center gap-1"
          >
            <Copy className="w-3 h-3" /> Copy
          </button>
          <button
            type="button"
            disabled={!clipboardGrade}
            onClick={() => clipboardGrade && handleClipGradeChange(structuredClone(clipboardGrade), false)}
            className="px-2 py-1 rounded bg-[#191d28] border border-[#262c3b] text-[11px] text-slate-300 hover:text-white disabled:opacity-35 flex items-center gap-1"
          >
            <Clipboard className="w-3 h-3" /> Paste
          </button>
          <button
            type="button"
            onClick={() => void applyGradeToAllClips()}
            className="px-2 py-1 rounded bg-[#191d28] border border-[#262c3b] text-[11px] text-slate-300 hover:border-amber-400 hover:text-amber-300"
          >
            Apply All
          </button>
          <button
            type="button"
            onClick={() => handleClipGradeChange(createDefaultWgpuClipGrade(), false)}
            className="px-2 py-1 rounded bg-[#191d28] border border-[#262c3b] text-[11px] text-slate-400 hover:text-red-300 flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" /> Reset Clip
          </button>
          <button
            onClick={() => void runConform()}
            disabled={conforming}
            className={`px-2 py-1 rounded border text-[11px] font-medium flex items-center gap-1 ${
              cutDirty
                ? "bg-amber-500/20 border-amber-400 text-amber-200"
                : "bg-[#191d28] hover:bg-[#222736] border-[#262c3b] text-slate-200"
            }`}
          >
            {conforming ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
            {conforming ? `${conformPct}%` : "Refresh"}
          </button>
          <button
            type="button"
            onClick={() => void triggerFullReelPreview()}
            className="px-2.5 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/50 text-sky-200 font-semibold text-[11px] flex items-center gap-1"
            title="Render and watch the full graded 1080p reel (with real 60fps slow-mo, grades, optical FX & audio) before exporting"
          >
            <Play className="w-3 h-3" /> Preview Full Reel (1080p)
          </button>
          <button
            onClick={() => void runJob("render-video", { mode: "master" })}
            className="px-3 py-1 rounded bg-amber-400 hover:bg-amber-300 text-black font-semibold text-[11px] flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" /> Export Final 1080×1920 Master
          </button>
        </div>
      </div>

      {/* Horizontal Locked-Cut Filmstrip */}
      <div className="shrink-0 bg-[#101218] border-b border-[#262c3b] px-3.5 py-1.5 flex items-center gap-2 overflow-x-auto">
        {conformError && (
          <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded px-2 py-1 flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" /> {conformError}
          </div>
        )}
        {conformData?.clips.map((c, idx) => {
          const liveItem = v1Clips.find((it) => it.id === c.clipId);
          const graded = isWgpuGradeModified(liveItem?.wgpuGrade ?? c.wgpuGrade);
          const active = activeClipInfo?.clipId === c.clipId;
          return (
            <button
              key={c.clipId}
              onClick={() => setSelectedClipId(c.clipId)}
              className={`shrink-0 w-[86px] rounded-md overflow-hidden border text-left transition-all ${
                active
                  ? "border-amber-400 ring-1 ring-amber-400/60 bg-amber-500/10"
                  : "border-[#262c3b] bg-[#13161f] hover:border-slate-500"
              }`}
            >
              <div className="relative h-12 bg-[#181b23] overflow-hidden">
                <img src={c.frameUrl} alt={c.filename} className="w-full h-full object-cover" />
                <span className="absolute top-0.5 left-0.5 px-1 rounded bg-black/75 text-[9px] font-mono text-white">
                  #{idx + 1}
                </span>
                <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-black/75 text-[9px] font-mono text-slate-200">
                  {(c.durationInFrames / c.fps).toFixed(1)}s
                </span>
                {graded && (
                  <span
                    title="Clip grade active"
                    className="absolute top-1 right-1 w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_6px_#f59e0b]"
                  />
                )}
              </div>
              <div className="px-1 py-0.5 truncate text-[9px] font-mono text-slate-300">{c.filename}</div>
            </button>
          );
        })}
      </div>

      {/* Main Split: Left 60fps WebGPU Stage + Live Scopes | Right 440px Scrollable Modular Rack (0..6) */}
      <div className="flex-1 min-h-0 grid grid-cols-[minmax(360px,1fr)_440px] overflow-hidden">
        {/* LEFT STAGE */}
        <section className="flex flex-col p-2.5 gap-2 min-w-0 min-h-0 overflow-hidden">
          {/* Exact Effects Lab Viewbar */}
          <div className="flex items-center justify-between gap-1.5 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              {/* Clip Prev / Next */}
              <div className="inline-flex items-center bg-[#13161f] border border-[#262c3b] rounded-[7px] p-[2px] gap-1">
                <button
                  disabled={activeClipIndex <= 0}
                  onClick={() => activeClipIndex > 0 && setSelectedClipId(conformData!.clips[activeClipIndex - 1].clipId)}
                  className="p-0.5 rounded text-slate-300 hover:text-white disabled:opacity-30"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono text-[10.5px] text-slate-200 px-1 max-w-[140px] truncate">
                  {activeClipInfo ? `#${activeClipIndex + 1} ${activeClipInfo.filename}` : "No clip"}
                </span>
                <button
                  disabled={!conformData || activeClipIndex >= conformData.clips.length - 1}
                  onClick={() =>
                    conformData &&
                    activeClipIndex < conformData.clips.length - 1 &&
                    setSelectedClipId(conformData.clips[activeClipIndex + 1].clipId)
                  }
                  className="p-0.5 rounded text-slate-300 hover:text-white disabled:opacity-30"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* View Mode Group: Graded | Split Wipe | Raw | Whites Clip | Blacks Clip */}
              <div className="inline-flex bg-[#13161f] border border-[#262c3b] rounded-[7px] p-[2px] gap-[2px]">
                {(
                  [
                    [0, "Graded"],
                    [1, "Split Wipe"],
                    [2, "Raw"],
                    [3, "⌥ Whites Clip"],
                    [4, "⌘ Blacks Clip"],
                  ] as Array<[0 | 1 | 2 | 3 | 4, string]>
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setViewMode(m);
                      setBaseViewMode(m);
                    }}
                    className={`px-2 py-1 rounded-[5px] text-[11px] font-medium whitespace-nowrap ${
                      viewMode === m ? "bg-amber-400 text-black font-semibold" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              {/* Zoom Group */}
              <div className="inline-flex bg-[#13161f] border border-[#262c3b] rounded-[7px] p-[2px] gap-[2px]">
                {[1, 2, 3, 4].map((z) => (
                  <button
                    key={z}
                    type="button"
                    onClick={() => {
                      setZoom(z);
                      if (z === 1) setPan({ x: 0, y: 0 });
                    }}
                    className={`px-2 py-1 rounded-[5px] text-[11px] font-medium ${
                      zoom === z ? "bg-amber-400 text-black font-semibold" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {z === 1 ? "Fit" : `${z}×`}
                  </button>
                ))}
              </div>
            </div>

            {/* Look Preset Chips */}
            <div className="flex items-center gap-1 flex-wrap">
              {(
                [
                  ["neutral", "Neutral"],
                  ["film35", "35mm Pro-Mist + Halation"],
                  ["chungking", "Chungking Cool"],
                  ["alpine", "Alpine Crisp"],
                ] as Array<[LookPresetId, string]>
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => void applyLookPreset(id, lbl)}
                  className="bg-[#191d28] hover:border-sky-400 hover:text-sky-300 text-slate-200 border border-[#262c3b] rounded-full px-2.5 py-0.5 text-[11px] whitespace-nowrap"
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {/* Canvas Wrap */}
          <div
            ref={canvasWrapRef}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
            className={`flex-1 min-h-0 relative bg-[#07080b] border border-[#262c3b] rounded-[10px] flex items-center justify-center overflow-hidden select-none ${
              pickActive ? "cursor-crosshair outline outline-2 outline-amber-400" : viewMode === 1 ? "cursor-ew-resize" : zoom > 1.01 ? "cursor-grab" : ""
            }`}
          >
            {gpuError ? (
              <div className="max-w-xs text-center space-y-2 p-4 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-200">
                <AlertTriangle className="w-5 h-5 mx-auto text-red-400" />
                <div>{gpuError}</div>
              </div>
            ) : (
              <canvas ref={canvasRef} className="max-w-full max-h-full object-contain block" />
            )}

            {clipConforming && (
              <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-md bg-black/85 border border-amber-400/50 text-[11px] text-amber-300 flex items-center gap-1.5 pointer-events-none">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Conforming 1080p clip…
              </div>
            )}
            {statusToast && (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 bg-[#0c0e13]/92 border border-amber-400 text-slate-100 px-3 py-1.5 rounded-lg text-[12px] max-w-[90%] text-center pointer-events-none shadow-lg">
                {statusToast}
              </div>
            )}
          </div>

          {/* Playback + Scrubber */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={activeClipInfo?.type !== "video"}
              onClick={togglePlay}
              className="px-2.5 py-1 rounded-md bg-[#191d28] hover:bg-[#222736] border border-[#262c3b] text-[11px] font-medium text-slate-100 flex items-center gap-1 disabled:opacity-40"
            >
              {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              {isPlaying ? "Pause" : "Play"}
            </button>
            <button
              type="button"
              disabled={activeClipInfo?.type !== "video"}
              onClick={() => setLoopClip((v) => !v)}
              title={loopClip ? "Loop enabled — click for play-once default" : "Play-once default — click to loop clip"}
              className={`px-2 py-1 rounded-md border text-[10px] font-medium disabled:opacity-40 ${
                loopClip
                  ? "bg-sky-500/20 border-sky-400/50 text-sky-200"
                  : "bg-[#191d28] border-[#262c3b] text-slate-400 hover:text-slate-200"
              }`}
            >
              ↻ Loop{loopClip ? " On" : ""}
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(0.1, duration)}
              step={0.01}
              value={currentTime}
              disabled={activeClipInfo?.type !== "video"}
              onChange={(e) => {
                const t = Number(e.target.value);
                setCurrentTime(t);
                if (videoRef.current) videoRef.current.currentTime = t;
              }}
              className="flex-1 accent-amber-400 cursor-pointer"
            />
            <span className="font-mono text-[11px] text-slate-400 whitespace-nowrap">
              {fmtTime(currentTime)} / {fmtTime(duration)}
            </span>
          </div>

          {/* Live GPU Scopes Box (exact Effects Lab 768×128 RGB Parade / Luma Waveform) */}
          <div className="shrink-0 bg-[#13161f] border border-[#262c3b] rounded-lg p-1.5">
            <div className="flex items-center justify-between text-[10px] tracking-wider text-slate-400 mb-1">
              <span>LIVE GPU SCOPES (computed directly from graded pixels)</span>
              <div className="inline-flex bg-[#0c0e13] border border-[#262c3b] rounded-[6px] p-[2px] gap-[2px]">
                {(
                  [
                    ["parade", "RGB Parade"],
                    ["luma", "Luma Waveform"],
                  ] as const
                ).map(([sm, lbl]) => (
                  <button
                    key={sm}
                    type="button"
                    onClick={() => setScopeMode(sm)}
                    className={`px-2 py-0.5 rounded-[4px] text-[10px] font-semibold ${
                      scopeMode === sm ? "bg-amber-400 text-black" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
            <canvas ref={scopeCanvasRef} width={768} height={128} className="w-full h-[96px] block bg-[#07090d] rounded" />
          </div>
        </section>

        {/* RIGHT SCROLLABLE RACK: ALL 7 COLLAPSIBLE EFFECTS LAB MODULES (0 → 6) */}
        <aside className="min-h-0 h-full bg-[#13161f] border-l border-[#262c3b] overflow-y-auto overflow-x-hidden px-3 pt-2.5 pb-7 flex flex-col gap-2.5">
          {/* 0 · Mask Layers (Lightroom Stack) */}
          <CollapsibleModule
            title="0 · Mask Layers (Lightroom Stack)"
            scopeBadge="CLIP"
            collapsed={collapsedMods.has("masks")}
            onToggleCollapse={() => toggleMod("masks")}
            onReset={() => {
              setSelectedMaskId(null);
              setMaskPickTarget(false);
              handleClipGradeChange({ ...localClipGrade, masks: [] }, false);
            }}
          >
            <MasksPanel
              masks={localClipGrade.masks}
              selectedMaskId={selectedMaskId}
              aiFullClip={aiFullClip}
              maskPickTarget={maskPickTarget}
              maskJob={maskJob}
              canRunAiMask={activeClipInfo?.type === "video" && !clipConforming}
              onSelectMask={setSelectedMaskId}
              onSetAiFullClip={setAiFullClip}
              onChange={(nextMasks, d) => handleClipGradeChange({ ...localClipGrade, masks: nextMasks }, d)}
              onRunAutoPerson={() => void runVisionMask("auto-person", 0.5, 0.5)}
              onToggleClickSubject={() => {
                setEyedropperMode(null);
                setMaskPickTarget((v) => !v);
                if (!maskPickTarget) showToast("Click directly on a person or object in the video to track & mask!", 4500);
              }}
            />
          </CollapsibleModule>

          {/* 1 · Color Balance Wheels */}
          <CollapsibleModule
            title="1 · Color Balance Wheels"
            scopeBadge="CLIP"
            collapsed={collapsedMods.has("wheels")}
            onToggleCollapse={() => toggleMod("wheels")}
            enabled={localClipGrade.grade.enabled}
            onToggleEnabled={(en) =>
              handleClipGradeChange({ ...localClipGrade, grade: { ...localClipGrade.grade, enabled: en } }, false)
            }
            onReset={() =>
              handleClipGradeChange(
                { ...localClipGrade, grade: { ...localClipGrade.grade, wheels: createDefaultWgpuClipGrade().grade.wheels } },
                false
              )
            }
          >
            <ColorWheelsSection
              wheels={localClipGrade.grade.wheels}
              onChange={(wheels, d) =>
                handleClipGradeChange({ ...localClipGrade, grade: { ...localClipGrade.grade, wheels } }, d)
              }
            />
          </CollapsibleModule>

          {/* 2 · Tone Curve (Point + Regions) */}
          <CollapsibleModule
            title="2 · Tone Curve (Point + Regions)"
            scopeBadge="CLIP"
            collapsed={collapsedMods.has("curve")}
            onToggleCollapse={() => toggleMod("curve")}
            onReset={() => {
              const def = createDefaultWgpuClipGrade().grade;
              handleClipGradeChange(
                { ...localClipGrade, grade: { ...localClipGrade.grade, curvePoints: def.curvePoints, curveRegions: def.curveRegions } },
                false
              );
            }}
          >
            <ToneCurveModule
              curvePoints={localClipGrade.grade.curvePoints}
              curveRegions={localClipGrade.grade.curveRegions}
              onChange={(curvePoints, curveRegions, d) =>
                handleClipGradeChange(
                  { ...localClipGrade, grade: { ...localClipGrade.grade, curvePoints, curveRegions } },
                  d
                )
              }
            />
          </CollapsibleModule>

          {/* 3 · Dehaze & Core Tone */}
          <CollapsibleModule
            title="3 · Dehaze & Core Tone"
            scopeBadge="CLIP"
            collapsed={collapsedMods.has("primary")}
            onToggleCollapse={() => toggleMod("primary")}
            onReset={() => {
              const d = createDefaultWgpuClipGrade().grade;
              handleClipGradeChange(
                {
                  ...localClipGrade,
                  grade: {
                    ...localClipGrade.grade,
                    temp: d.temp, tint: d.tint, exposure: d.exposure, contrast: d.contrast,
                    dehaze: d.dehaze, highlights: d.highlights, shadows: d.shadows, whites: d.whites,
                    blacks: d.blacks, vibrance: d.vibrance, saturation: d.saturation, kneeStart: d.kneeStart,
                  },
                },
                false
              );
            }}
          >
            <PrimaryGradePanel
              grade={localClipGrade.grade}
              onChange={(grade, d) => handleClipGradeChange({ ...localClipGrade, grade }, d)}
            />
          </CollapsibleModule>

          {/* 4 · Selective Color & Pie-Slice Remapper */}
          <CollapsibleModule
            title="4 · Selective Color & Pie-Slice Remapper"
            scopeBadge="CLIP"
            collapsed={collapsedMods.has("hsl")}
            onToggleCollapse={() => toggleMod("hsl")}
            onReset={() => {
              const def = createDefaultWgpuClipGrade().grade;
              setEyedropperMode(null);
              setActiveRemapSlot(0);
              handleClipGradeChange(
                { ...localClipGrade, grade: { ...localClipGrade.grade, hsl: def.hsl, remaps: [], isolateSlot: 0 } },
                false
              );
            }}
          >
            <PieSliceRemapPanel
              grade={localClipGrade.grade}
              activeSlotIndex={activeRemapSlot}
              eyedropperMode={eyedropperMode}
              onSelectSlot={setActiveRemapSlot}
              onSetEyedropperMode={(m) => {
                setMaskPickTarget(false);
                setEyedropperMode(m);
                if (m === "new") showToast("Eyedropper active: click any color on the video to create a swatch!", 4000);
                else if (m === "repick") showToast("Click on the video to replace the source hue for this swatch.", 4000);
              }}
              onChange={(grade, d) => handleClipGradeChange({ ...localClipGrade, grade }, d)}
            />
          </CollapsibleModule>

          {/* 5 · 3D .cube LUT (Tetrahedral) */}
          <CollapsibleModule
            title="5 · 3D .cube LUT (Tetrahedral)"
            scopeBadge="CLIP"
            collapsed={collapsedMods.has("lut")}
            onToggleCollapse={() => toggleMod("lut")}
            enabled={localClipGrade.lut.enabled}
            onToggleEnabled={(en) =>
              handleClipGradeChange({ ...localClipGrade, lut: { ...localClipGrade.lut, enabled: en } }, false)
            }
            onReset={() =>
              handleClipGradeChange({ ...localClipGrade, lut: createDefaultWgpuClipGrade().lut }, false)
            }
          >
            <LutModuleBody
              availableLuts={availableLuts}
              lut={localClipGrade.lut}
              onChange={(lut, d) => handleClipGradeChange({ ...localClipGrade, lut }, d)}
              onUploadCubeFile={(f) => void handleCubeUpload(f)}
            />
          </CollapsibleModule>

          {/* 6 · Linear-Light Optical Film Stack (WGSL) */}
          <CollapsibleModule
            title="6 · Linear-Light Optical Film Stack (WGSL)"
            scopeBadge="GLOBAL"
            collapsed={collapsedMods.has("optical")}
            onToggleCollapse={() => toggleMod("optical")}
            onReset={() => handleOpticalChange(createDefaultWgpuOptical(), false)}
          >
            <OpticalFilmPanel optical={localOptical} onChange={handleOpticalChange} />
          </CollapsibleModule>
        </aside>
      </div>

      {fullPreviewOpen && (
        <FinishFullReelPreviewModal
          title={project.meta.title}
          rendering={Boolean(
            fullPreviewJob && (fullPreviewJob.status === "queued" || fullPreviewJob.status === "running")
          )}
          pct={fullPreviewJob?.pct ?? 0}
          stage={fullPreviewJob?.stage ?? ""}
          videoPath={fullPreviewPath}
          error={fullPreviewError}
          onRerender={() => void triggerFullReelPreview()}
          onClose={() => setFullPreviewOpen(false)}
        />
      )}
    </div>
  );
};
