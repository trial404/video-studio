import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Copy,
  Download,
  Eye,
  Film,
  HardDrive,
  Layers,
  Loader2,
  Pause,
  Pipette,
  Play,
  RefreshCw,
  RotateCcw,
  Sliders,
  Sparkles,
  SplitSquareHorizontal,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  createDefaultWgpuClipGrade,
  type FinishClipInfo,
  type FinishConformResult,
  type PhotoClipItem,
  type VideoClipItem,
  type WgpuClipGrade,
  type WgpuMaskLayer,
  type WgpuOpticalConfig,
} from "@shared/schema";
import { useStudioStore } from "../../state/useStudioStore";
import {
  createRemapSlot,
  drawScopeCanvases,
  isWgpuGradeModified,
  isWgpuOpticalActive,
  normalizeWgpuClipGrade,
  normalizeWgpuOptical,
  parseCubeText,
  rgbToHueSat,
  WebGpuEffectsEngine,
  type WgpuCombinedParams,
  type WgpuViewState,
} from "./wgpuEngine";
import { PrimaryGradePanel } from "./PrimaryGradePanel";
import { PieSliceRemapPanel } from "./PieSliceRemapPanel";
import { MasksPanel, type MaskJobStatus } from "./MasksPanel";
import { OpticalFilmPanel } from "./OpticalFilmPanel";

type RackTab = "primary" | "remap" | "masks" | "film";

export const FinishColorWorkspace: React.FC<{ isActive: boolean }> = ({ isActive }) => {
  const project = useStudioStore((s) => s.project);
  const selectedItemId = useStudioStore((s) => s.selectedItemId);
  const applyOps = useStudioStore((s) => s.applyOps);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const runJob = useStudioStore((s) => s.runJob);

  const [conformData, setConformData] = useState<FinishConformResult | null>(null);
  const [conforming, setConforming] = useState(false);
  const [conformProgress, setConformProgress] = useState<{ done: number; total: number; filename: string } | null>(null);
  const [conformError, setConformError] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [clipConforming, setClipConforming] = useState(false);

  const [rackTab, setRackTab] = useState<RackTab>("primary");
  const [localClipGrade, setLocalClipGrade] = useState<WgpuClipGrade>(() => createDefaultWgpuClipGrade());
  const [localOptical, setLocalOptical] = useState<WgpuOpticalConfig>(() => normalizeWgpuOptical(null));
  const [clipboardGrade, setClipboardGrade] = useState<WgpuClipGrade | null>(null);
  const [availableLuts, setAvailableLuts] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Viewer & WebGPU runtime state
  const [gpuReady, setGpuReady] = useState(false);
  const [gpuError, setGpuError] = useState<string | null>(null);
  const [gpuLabel, setGpuLabel] = useState("Initializing WebGPU…");
  const [compareMode, setCompareMode] = useState<"graded" | "split" | "raw">("graded");
  const [splitX, setSplitX] = useState(0.5);
  const [zoom, setZoom] = useState(1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [showScopes, setShowScopes] = useState(true);
  const [eyedropperActive, setEyedropperActive] = useState(false);
  const [clickSubjectLayerId, setClickSubjectLayerId] = useState<string | null>(null);
  const [maskJob, setMaskJob] = useState<MaskJobStatus | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const photoImgRef = useRef<HTMLImageElement | null>(null);
  const lumaScopeRef = useRef<HTMLCanvasElement | null>(null);
  const paradeScopeRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<WebGpuEffectsEngine | null>(null);
  const matteVideosRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const conformedSigRef = useRef("");
  const saveTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const frameIdxRef = useRef(0);
  const lutCacheRef = useRef<Map<string, ReturnType<typeof parseCubeText>>>(new Map());

  const paramsRef = useRef<WgpuCombinedParams>({
    grade: localClipGrade.grade,
    lut: localClipGrade.lut,
    masks: localClipGrade.masks,
    optical: localOptical,
  });
  const viewRef = useRef<WgpuViewState>({ viewMode: 0, splitX: 0.5, zoom: 1, panX: 0, panY: 0 });
  const showScopesRef = useRef(showScopes);
  const activeSourceKindRef = useRef<"video" | "photo">("photo");

  paramsRef.current = {
    grade: localClipGrade.grade,
    lut: localClipGrade.lut,
    masks: localClipGrade.masks,
    optical: localOptical,
  };
  viewRef.current = {
    viewMode: compareMode === "graded" ? 0 : compareMode === "split" ? 1 : 2,
    splitX,
    zoom,
    panX: 0,
    panY: 0,
  };
  showScopesRef.current = showScopes;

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

  // Render one frame through WebGPU (demand-driven: 0% GPU when paused!)
  const renderOnce = useCallback((uploadSource: boolean) => {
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

    const frameIdx =
      source instanceof HTMLVideoElement
        ? Math.max(0, Math.round(source.currentTime * 30))
        : frameIdxRef.current;

    // Sync AI matte video times when paused/seeking
    if (uploadSource && source instanceof HTMLVideoElement) {
      for (const mv of matteVideosRef.current.values()) {
        if (mv.readyState >= 2 && Math.abs(mv.currentTime - source.currentTime) > 0.05) {
          mv.currentTime = Math.min(mv.duration || source.currentTime, source.currentTime);
        }
      }
    }

    eng.renderSource(
      source,
      paramsRef.current,
      frameIdx,
      viewRef.current,
      showScopesRef.current,
      matteVideosRef.current,
      uploadSource,
      (scopeData) => {
        if (showScopesRef.current) {
          drawScopeCanvases(scopeData, eng.scopeCols, eng.scopeRows, lumaScopeRef.current, paradeScopeRef.current);
        }
      }
    );
  }, []);

  // Initialize WebGPU engine once when tab becomes active and canvas mounts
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

  // Cleanup GPU device only on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      engineRef.current?.destroy();
      engineRef.current = null;
    };
  }, []);

  // Pause video automatically if user switches away from Tab 3 (strict 0% idle GPU)
  useEffect(() => {
    if (!isActive && videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
      setIsPlaying(false);
    }
  }, [isActive]);

  // Conform cut filmstrip (fast midpoint thumbnails; individual clips conform 1080p video on demand)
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
          if (ev.type === "progress") {
            setConformProgress({ done: ev.done, total: ev.total, filename: ev.filename });
          } else if (ev.type === "done") {
            finalResult = ev.result;
          } else if (ev.type === "error") {
            throw new Error(ev.error || "Conform failed");
          }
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

  // Sync local grade/optical when clip selection OR Undo/Redo revision changes
  useEffect(() => {
    if (!activeClipInfo) return;
    const liveItem = v1Clips.find((c) => c.id === activeClipInfo.clipId);
    setLocalClipGrade(normalizeWgpuClipGrade(liveItem?.wgpuGrade ?? activeClipInfo.wgpuGrade));
  }, [activeClipInfo?.clipId, project?.revision]);

  useEffect(() => {
    if (!project) return;
    setLocalOptical(normalizeWgpuOptical(project.meta.wgpuOptical));
  }, [project?.projectId, project?.revision]);

  // Load selected clip: show midpoint image immediately, then conform 1080p SDR slice on demand for live 60fps video!
  useEffect(() => {
    if (!activeClipInfo || !project || !isActive) return;
    let cancelled = false;
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(activeClipInfo.durationInFrames / Math.max(1, activeClipInfo.fps));
    setZoom(1);
    setEyedropperActive(false);
    setClickSubjectLayerId(null);

    if (videoRef.current) {
      videoRef.current.pause();
    }

    // Immediate crisp fallback image while video loads/conforms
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

  // Load .cube LUT into GPU whenever selected LUT path changes
  useEffect(() => {
    const lutPath = localClipGrade.lut.path;
    const eng = engineRef.current;
    if (!gpuReady || !eng || !localClipGrade.lut.enabled || !lutPath) return;
    const cached = lutCacheRef.current.get(lutPath);
    if (cached) {
      if (eng.lutInfo.loadedKey !== lutPath) {
        eng.setLutData(lutPath, cached);
      }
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

  // Load AI matte videos for any ai_matte layers on the active clip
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
        mv.src = m.matteUrl;
        mv.addEventListener("loadeddata", () => renderOnce(true));
        mv.load();
        map.set(m.id, mv);
      }
    }
    for (const [id, mv] of map.entries()) {
      if (!activeIds.has(id)) {
        mv.pause();
        mv.removeAttribute("src");
        map.delete(id);
      }
    }
  }, [localClipGrade.masks, renderOnce]);

  // Re-render ONCE whenever params/view change while paused (zero idle GPU!)
  useEffect(() => {
    if (!gpuReady || isPlaying) return;
    renderOnce(false);
  }, [gpuReady, isPlaying, localClipGrade, localOptical, compareMode, splitX, zoom, showScopes, renderOnce]);

  // Playback RAF loop (runs ONLY while <video> is actively playing)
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

  // Persistence helpers via reversible StudioOps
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

  const handleClipGradeChange = (next: WgpuClipGrade, dragging: boolean) => {
    setLocalClipGrade(next);
    if (!dragging && activeClipInfo) {
      persistClipGrade(activeClipInfo.clipId, next);
    }
  };

  const handleOpticalChange = (next: WgpuOpticalConfig, dragging: boolean) => {
    setLocalOptical(next);
    if (!dragging) {
      void applyOps(
        [{ op: "set_wgpu_optical", wgpuOptical: isWgpuOpticalActive(next) ? next : null }],
        "Updated WebGPU optical finish"
      );
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 1100);
    }
  };

  const applyGradeToAllClips = async () => {
    if (!v1Clips.length) return;
    const val = isWgpuGradeModified(localClipGrade) ? localClipGrade : null;
    await applyOps(
      v1Clips.map((c) => ({ op: "set_clip_wgpu_grade" as const, itemId: c.id, wgpuGrade: val })),
      `Applied WebGPU grade to all ${v1Clips.length} clips`
    );
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1200);
  };

  // Run Apple Vision ANE masker (auto-person or click-subject) with live NDJSON streaming
  const runVisionMask = useCallback(
    async (layerId: string, mode: "auto-person" | "click-subject", x = 0.5, y = 0.5) => {
      if (!project || !activeClipInfo) return;
      const clipPath = activeClipInfo.conformedPath || activeClipInfo.sourcePath;
      setMaskJob({ running: true, stage: `Starting Apple Vision ANE (${mode})…`, pct: 4 });
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(project.projectId)}/finish/mask`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clipPath,
            mode,
            x,
            y,
            startSec: 0,
            fullClip: Boolean(activeClipInfo.conformedPath),
            maxSec: activeClipInfo.conformedPath ? 0 : Math.ceil(activeClipInfo.durationInFrames / Math.max(1, activeClipInfo.fps)),
          }),
        });
        if (!res.ok || !res.body) throw new Error(`Mask request failed (${res.status})`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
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
              setMaskJob({ running: true, stage: ev.stage, pct: 8 });
            } else if (ev.event === "progress") {
              setMaskJob({
                running: true,
                stage: `Tracking ${mode} (${ev.frame}/${ev.total} frames · ${ev.coveragePct}% cov)`,
                pct: ev.pct ?? 50,
                fps: ev.fps,
              });
            } else if (ev.event === "result" && ev.ok) {
              setMaskJob(null);
              const nextMasks: WgpuMaskLayer[] = paramsRef.current.masks.map((m) =>
                m.id === layerId
                  ? { ...m, type: "ai_matte", enabled: true, mattePath: ev.mattePath, matteUrl: ev.matteUrl }
                  : m
              );
              const nextClipGrade: WgpuClipGrade = { ...localClipGrade, masks: nextMasks };
              handleClipGradeChange(nextClipGrade, false);
            } else if (ev.event === "error") {
              setMaskJob({ running: false, stage: "", pct: 0, error: ev.error || "Vision masker failed" });
            }
          }
        }
      } catch (e: any) {
        setMaskJob({ running: false, stage: "", pct: 0, error: e?.message || String(e) });
      }
    },
    [project, activeClipInfo, localClipGrade]
  );

  // Canvas click handler for Eyedropper & Click-Subject
  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));

    if (clickSubjectLayerId) {
      const targetLayer = clickSubjectLayerId;
      setClickSubjectLayerId(null);
      void runVisionMask(targetLayer, "click-subject", nx, ny);
      return;
    }

    if (eyedropperActive) {
      const src =
        activeSourceKindRef.current === "video" && videoRef.current && videoRef.current.readyState >= 2
          ? videoRef.current
          : photoImgRef.current;
      if (!src) return;
      const sw = src instanceof HTMLVideoElement ? src.videoWidth : src.naturalWidth;
      const sh = src instanceof HTMLVideoElement ? src.videoHeight : src.naturalHeight;
      if (!sw || !sh) return;
      const tmp = document.createElement("canvas");
      tmp.width = 1;
      tmp.height = 1;
      const tctx = tmp.getContext("2d");
      if (!tctx) return;
      tctx.drawImage(src, Math.floor(nx * (sw - 1)), Math.floor(ny * (sh - 1)), 1, 1, 0, 0, 1, 1);
      const px = tctx.getImageData(0, 0, 1, 1).data;
      const { hue } = rgbToHueSat(px[0], px[1], px[2]);
      const nextRemaps = [...localClipGrade.grade.remaps, createRemapSlot(hue)].slice(0, 10);
      setEyedropperActive(false);
      handleClipGradeChange({ ...localClipGrade, grade: { ...localClipGrade.grade, remaps: nextRemaps } }, false);
    }
  };

  const togglePlay = () => {
    const vid = videoRef.current;
    if (!vid || activeSourceKindRef.current !== "video") return;
    if (vid.paused) {
      void vid.play().then(() => {
        for (const mv of matteVideosRef.current.values()) {
          mv.currentTime = vid.currentTime;
          void mv.play().catch(() => {});
        }
        setIsPlaying(true);
      });
    } else {
      vid.pause();
      for (const mv of matteVideosRef.current.values()) mv.pause();
      setIsPlaying(false);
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

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-studio-bg text-slate-100 overflow-hidden">
      {/* Hidden media elements feeding WebGPU textures */}
      <video
        ref={videoRef}
        muted
        loop
        playsInline
        crossOrigin="anonymous"
        className="hidden"
        onLoadedData={(e) => {
          activeSourceKindRef.current = "video";
          const v = e.currentTarget;
          if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration);
          renderOnce(true);
          if (engineRef.current) {
            setGpuLabel(`Idle (0% GPU) · ${v.videoWidth}×${v.videoHeight} WebGPU`);
          }
        }}
        onCanPlay={() => {
          if (activeSourceKindRef.current === "video") renderOnce(true);
        }}
        onSeeked={() => {
          if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
          renderOnce(true);
        }}
      />
      <img ref={photoImgRef} alt="" className="hidden" />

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
            <div className="text-xs font-semibold text-white truncate flex items-center gap-2">
              Color &amp; FX Finish · {project.meta.title}
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-[9px] font-mono text-emerald-300">
                {gpuError ? "WebGPU Error" : gpuLabel}
              </span>
            </div>
            <div className="text-[10px] text-slate-400">
              Live 1080×1920 WebGPU Metal shaders — proxies stay untouched; grades &amp; film finish bake strictly on Master Export.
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
            {conforming ? `Conforming ${conformPct}%…` : cutDirty ? "Re-Conform Cut" : "Refresh Cut"}
          </button>
          <button
            onClick={() => void runJob("render-video", { mode: "master" })}
            className="px-3 py-1.5 rounded bg-studio-marigold hover:bg-amber-400 text-black font-semibold text-[11px] flex items-center gap-1.5 shadow-sm"
          >
            <Download className="w-3.5 h-3.5" /> Export Final 1080×1920 Master
          </button>
        </div>
      </div>

      {/* Horizontal Locked-Cut Filmstrip */}
      <div className="shrink-0 bg-[#101218] border-b border-studio-border px-4 py-2 flex items-center gap-2 overflow-x-auto">
        {conformError && (
          <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded px-2.5 py-1 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5" /> Conform failed: {conformError}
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
                    title="WebGPU color grade active"
                    className="absolute top-1 right-1 w-2 h-2 rounded-full bg-studio-marigold shadow-[0_0_6px_#FFA526]"
                  />
                )}
              </div>
              <div className="px-1.5 py-1 truncate text-[9px] font-mono text-slate-300">{c.filename}</div>
            </button>
          );
        })}
      </div>

      {/* Main Split: Left Live WebGPU Canvas & Scopes | Right Modular Control Rack */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left: WebGPU Canvas Viewer */}
        <div className="w-[42%] min-w-[350px] max-w-[540px] shrink-0 border-r border-studio-border bg-[#090A0D] flex flex-col">
          {/* Clip Nav & Compare Modes */}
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
                {activeClipInfo ? `#${activeClipIndex + 1}/${conformData?.clips.length ?? 0} · ${activeClipInfo.filename}` : "No clip"}
              </span>
              <button
                disabled={!conformData || activeClipIndex >= conformData.clips.length - 1}
                onClick={() =>
                  conformData && activeClipIndex < conformData.clips.length - 1 && setSelectedClipId(conformData.clips[activeClipIndex + 1].clipId)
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
                  {m.icon} {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Live WebGPU Canvas Container */}
          <div className="flex-1 min-h-0 relative flex items-center justify-center p-2 overflow-hidden">
            {gpuError ? (
              <div className="max-w-xs text-center space-y-2 p-4 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-200">
                <AlertTriangle className="w-5 h-5 mx-auto text-red-400" />
                <div>{gpuError}</div>
              </div>
            ) : (
              <div className="relative h-full max-w-full aspect-[9/16] flex items-center justify-center">
                <canvas
                  ref={canvasRef}
                  onClick={handleCanvasClick}
                  className={`max-h-full max-w-full w-auto h-full rounded border border-studio-border bg-black ${
                    eyedropperActive || clickSubjectLayerId ? "cursor-crosshair ring-2 ring-studio-marigold" : ""
                  }`}
                />
                {compareMode === "split" && (
                  <input
                    type="range"
                    min={0.05}
                    max={0.95}
                    step={0.005}
                    value={splitX}
                    onChange={(e) => setSplitX(Number(e.target.value))}
                    aria-label="Split compare slider"
                    className="absolute inset-x-0 bottom-3 mx-4 accent-amber-400"
                  />
                )}
                {clipConforming && (
                  <div className="absolute top-2 left-2 px-2 py-1 rounded bg-black/80 border border-studio-marigold/40 text-[10px] text-studio-marigold flex items-center gap-1.5">
                    <Loader2 className="w-3 h-3 animate-spin" /> Conforming 1080p clip…
                  </div>
                )}
                {(eyedropperActive || clickSubjectLayerId) && (
                  <div className="absolute top-2 inset-x-2 text-center px-2 py-1 rounded bg-studio-marigold text-black text-[10px] font-semibold shadow">
                    {clickSubjectLayerId
                      ? "Click the subject to track with Apple Vision ANE"
                      : "Click any color on the frame to sample a Pie-Slice swatch"}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Transport + Zoom + Scope Toggle */}
          <div className="shrink-0 px-3 py-2 border-t border-studio-border bg-studio-panel/60 space-y-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={activeClipInfo?.type !== "video"}
                onClick={togglePlay}
                className="p-1.5 rounded bg-studio-bg border border-studio-border text-slate-200 hover:border-studio-marigold disabled:opacity-35"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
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
                className="flex-1 accent-amber-400"
              />
              <span className="text-[10px] font-mono text-slate-400 w-16 text-right">
                {currentTime.toFixed(1)}s/{duration.toFixed(1)}s
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => (z > 1.05 ? 1 : 2))}
                title="Toggle 2× Zoom"
                className="p-1 rounded bg-studio-bg border border-studio-border text-slate-300 hover:text-white"
              >
                {zoom > 1.05 ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => setShowScopes((s) => !s)}
                title="Toggle GPU Scopes"
                className={`p-1 rounded border ${
                  showScopes ? "bg-studio-marigold/20 border-studio-marigold text-studio-marigold" : "bg-studio-bg border-studio-border text-slate-400"
                }`}
              >
                <Activity className="w-3.5 h-3.5" />
              </button>
            </div>

            {showScopes && (
              <div className="grid grid-cols-2 gap-2">
                <div className="bg-black border border-studio-border rounded p-1">
                  <div className="text-[8px] font-mono uppercase text-slate-500 px-1">Luma Waveform</div>
                  <canvas ref={lumaScopeRef} className="w-full h-16 block" />
                </div>
                <div className="bg-black border border-studio-border rounded p-1">
                  <div className="text-[8px] font-mono uppercase text-slate-500 px-1">RGB Parade</div>
                  <canvas ref={paradeScopeRef} className="w-full h-16 block" />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: Modular 4-Tab Control Rack */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          {/* Rack Sub-Tab Bar & Clip Grade Actions */}
          <div className="shrink-0 px-4 py-2 border-b border-studio-border bg-studio-panel/60 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: "primary", label: "Primary & Curve", icon: <Sliders className="w-3.5 h-3.5" /> },
                  { id: "remap", label: `Color Remap (${localClipGrade.grade.remaps.length})`, icon: <Pipette className="w-3.5 h-3.5" /> },
                  { id: "masks", label: `Masks (${localClipGrade.masks.length})`, icon: <Layers className="w-3.5 h-3.5" /> },
                  { id: "film", label: "LUT & Optical Film", icon: <Film className="w-3.5 h-3.5" /> },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setRackTab(t.id)}
                  className={`px-2.5 py-1.5 rounded text-[11px] font-medium flex items-center gap-1.5 border ${
                    rackTab === t.id
                      ? "bg-studio-marigold text-black border-studio-marigold"
                      : "bg-studio-bg border-studio-border text-slate-300 hover:text-white"
                  }`}
                >
                  {t.icon} {t.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 text-[10px]">
              {saving && <Loader2 className="w-3 h-3 animate-spin text-studio-marigold" />}
              {savedNotice && (
                <span className="text-emerald-400 flex items-center gap-0.5 font-mono">
                  <Check className="w-3 h-3" /> Saved
                </span>
              )}
              <button
                type="button"
                onClick={() => setClipboardGrade(structuredClone(localClipGrade))}
                className="px-2 py-1 rounded bg-studio-bg border border-studio-border text-slate-300 hover:text-white flex items-center gap-1"
              >
                <Copy className="w-3 h-3" /> Copy
              </button>
              <button
                type="button"
                disabled={!clipboardGrade}
                onClick={() => clipboardGrade && handleClipGradeChange(structuredClone(clipboardGrade), false)}
                className="px-2 py-1 rounded bg-studio-bg border border-studio-border text-slate-300 hover:text-white disabled:opacity-35 flex items-center gap-1"
              >
                <Clipboard className="w-3 h-3" /> Paste
              </button>
              <button
                type="button"
                onClick={() => void applyGradeToAllClips()}
                className="px-2 py-1 rounded bg-studio-bg border border-studio-border text-slate-300 hover:border-studio-marigold/60 hover:text-studio-marigold"
              >
                Apply All
              </button>
              <button
                type="button"
                onClick={() => handleClipGradeChange(createDefaultWgpuClipGrade(), false)}
                className="px-2 py-1 rounded bg-studio-bg border border-studio-border text-slate-400 hover:text-red-300 flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" /> Reset Clip
              </button>
            </div>
          </div>

          {/* Active Rack Panel */}
          <div className="flex-1 min-h-0 overflow-y-auto p-4">
            {rackTab === "primary" && (
              <PrimaryGradePanel
                grade={localClipGrade.grade}
                onChange={(nextGrade, d) => handleClipGradeChange({ ...localClipGrade, grade: nextGrade }, d)}
              />
            )}
            {rackTab === "remap" && (
              <PieSliceRemapPanel
                grade={localClipGrade.grade}
                eyedropperActive={eyedropperActive}
                onToggleEyedropper={() => {
                  setClickSubjectLayerId(null);
                  setEyedropperActive((v) => !v);
                }}
                onChange={(nextGrade, d) => handleClipGradeChange({ ...localClipGrade, grade: nextGrade }, d)}
              />
            )}
            {rackTab === "masks" && (
              <MasksPanel
                masks={localClipGrade.masks}
                clickSubjectActive={Boolean(clickSubjectLayerId)}
                maskJob={maskJob}
                canRunAiMask={activeClipInfo?.type === "video"}
                onChange={(nextMasks, d) => handleClipGradeChange({ ...localClipGrade, masks: nextMasks }, d)}
                onRunAutoPerson={(layerId) => void runVisionMask(layerId, "auto-person")}
                onToggleClickSubject={(layerId) => {
                  setEyedropperActive(false);
                  setClickSubjectLayerId((cur) => (cur === layerId ? null : layerId));
                }}
              />
            )}
            {rackTab === "film" && (
              <OpticalFilmPanel
                availableLuts={availableLuts}
                lut={localClipGrade.lut}
                optical={localOptical}
                onLutChange={(nextLut, d) => handleClipGradeChange({ ...localClipGrade, lut: nextLut }, d)}
                onOpticalChange={handleOpticalChange}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
