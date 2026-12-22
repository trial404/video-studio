import React, { useEffect, useRef, useState } from "react";
import { Repeat2, Play, Pause, Plus, Scissors, Film } from "lucide-react";
import type { MediaAsset, StudioOp } from "@shared/schema";
import { findItemById, useStudioStore } from "../../state/useStudioStore";
import { assetStem, deriveBinDir, useClipIndexStore } from "../../state/useClipIndexStore";

function fmt(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, "0")}`;
}

export const SourceClipXRayStage: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const selectedItemId = useStudioStore((s) => s.selectedItemId);
  const applyOps = useStudioStore((s) => s.applyOps);
  const pushToast = useStudioStore((s) => s.pushToast);
  const xrayAssetId = useClipIndexStore((s) => s.xrayAssetId);
  const xrayExternal = useClipIndexStore((s) => s.xrayExternal);
  const setCenterStageMode = useClipIndexStore((s) => s.setCenterStageMode);
  const clipIndex = useClipIndexStore((s) => s.clipIndex);
  const reloadClipIndex = useClipIndexStore((s) => s.reload);

  const [editingAiRead, setEditingAiRead] = useState(false);
  const [aiTier, setAiTier] = useState<"HERO" | "USABLE" | "SKIP_FILLER">("USABLE");
  const [aiSpatial, setAiSpatial] = useState("");
  const [aiHumanNote, setAiHumanNote] = useState("");
  const [savingAiRead, setSavingAiRead] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fullTrackRef = useRef<HTMLDivElement | null>(null);
  const cutTrackRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{ active: boolean; grabOffsetSec: number }>({ active: false, grabOffsetSec: 0 });

  const [sliceInSec, setSliceInSec] = useState(0);
  const [curSec, setCurSec] = useState(0);
  const [liveDur, setLiveDur] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [previewMode, setPreviewMode] = useState<"full" | "cut">("full");
  const [loopPreview, setLoopPreview] = useState(false);

  const fps = project?.meta.fps || 30;
  const projectAsset = xrayAssetId && project ? project.assets[xrayAssetId] : undefined;
  const asset =
    projectAsset ??
    (xrayExternal
      ? {
          id: xrayExternal.assetId,
          filename: xrayExternal.filename,
          proxyPath: xrayExternal.proxyPath,
          kind: xrayExternal.mediaType === "still_photo" ? ("photo" as const) : ("video" as const),
          durationFrames: Math.round(xrayExternal.durationSec * fps),
          sourceFps: fps,
        }
      : undefined);

  const idxAsset = asset ? clipIndex?.assets[assetStem(asset.filename)] : undefined;
  const primaryShot = idxAsset?.cleanShots?.[0];
  const binDir = xrayExternal?.sourceDayFolder || deriveBinDir(project);
  const duration =
    liveDur ||
    idxAsset?.durationSec ||
    (asset ? asset.durationFrames / (project?.meta.fps || asset.sourceFps || 30) : 0) ||
    1;

  const selectedFound = selectedItemId ? findItemById(project, selectedItemId) : null;
  const selectedV1 =
    selectedFound?.trackId === "V1_MAIN" &&
    (selectedFound.type === "video" || selectedFound.type === "photo")
      ? selectedFound
      : null;
  const slotDurSec = selectedV1 ? selectedV1.durationInFrames / fps : 1.5;

  const maxInSec = Math.max(0, duration - slotDurSec);
  const clampedSliceIn = Math.max(0, Math.min(sliceInSec, maxInSec));
  const sliceOutSec = Math.min(duration, clampedSliceIn + slotDurSec);

  useEffect(() => {
    const start = xrayExternal?.suggestedInSec ?? 0;
    setSliceInSec(start);
    setCurSec(start);
    setLiveDur(0);
    setPlaying(false);
    setPreviewMode("full");
    setEditingAiRead(false);
    setAiTier((primaryShot?.visualTier as "HERO" | "USABLE" | "SKIP_FILLER") || "USABLE");
    setAiSpatial(primaryShot?.spatialFeel || "");
    setAiHumanNote(primaryShot?.humanNote || "");
  }, [xrayAssetId, xrayExternal?.proxyPath, primaryShot?.visualTier, primaryShot?.spatialFeel, primaryShot?.humanNote]);

  const saveAiReadOverride = async () => {
    if (!idxAsset || !binDir) return;
    setSavingAiRead(true);
    try {
      const res = await fetch("/api/clip-index/note", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dir: binDir,
          assetId: idxAsset.assetId,
          selectId: primaryShot?.selectId,
          visualTier: aiTier,
          spatialFeel: aiSpatial,
          humanNote: aiHumanNote.trim(),
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error || res.statusText);
      await reloadClipIndex();
      setEditingAiRead(false);
      pushToast({ text: `Saved AI read override for ${idxAsset.assetId}`, tone: "success" });
    } catch (e: any) {
      pushToast({ text: `Failed saving clip read: ${e.message}`, tone: "error" });
    } finally {
      setSavingAiRead(false);
    }
  };

  const seekVideo = (sec: number) => {
    const clamped = Math.max(0, Math.min(duration, sec));
    if (videoRef.current) videoRef.current.currentTime = clamped;
    setCurSec(clamped);
  };

  const setWindowIn = (nextIn: number) => {
    const clamped = Math.max(0, Math.min(maxInSec, nextIn));
    setSliceInSec(clamped);
    seekVideo(clamped);
  };

  const enterCutLoopPreview = (autoPlay = true) => {
    setPreviewMode("cut");
    seekVideo(clampedSliceIn);
    if (autoPlay && videoRef.current) {
      void videoRef.current.play().catch(() => {});
    }
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (previewMode === "cut" && (v.currentTime < clampedSliceIn || v.currentTime >= sliceOutSec - 0.04)) {
        v.currentTime = clampedSliceIn;
      }
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  };

  const handleVideoClick = () => {
    if (asset?.kind === "photo") return;
    if (previewMode === "full") {
      enterCutLoopPreview(true);
    } else {
      togglePlay();
    }
  };

  const secFromClientX = (el: HTMLDivElement | null, clientX: number, rangeStart: number, rangeDur: number) => {
    if (!el || rangeDur <= 0) return rangeStart;
    const rect = el.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return rangeStart + frac * rangeDur;
  };

  const handleFullTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (asset?.kind === "photo") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const hitSec = secFromClientX(fullTrackRef.current, e.clientX, 0, duration);
    const insideSlice = hitSec >= clampedSliceIn && hitSec <= sliceOutSec;
    const grabOffsetSec = insideSlice ? hitSec - clampedSliceIn : Math.min(slotDurSec * 0.5, hitSec);
    dragStateRef.current = { active: true, grabOffsetSec };
    setPreviewMode("full");
    setWindowIn(insideSlice ? clampedSliceIn : hitSec - slotDurSec * 0.5);
  };

  const handleFullTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active) return;
    const hitSec = secFromClientX(fullTrackRef.current, e.clientX, 0, duration);
    setWindowIn(hitSec - dragStateRef.current.grabOffsetSec);
  };

  const handleFullTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active) return;
    dragStateRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleCutTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (asset?.kind === "photo") return;
    const cutLen = Math.max(0.05, sliceOutSec - clampedSliceIn);
    const targetSec = secFromClientX(cutTrackRef.current, e.clientX, clampedSliceIn, cutLen);
    setPreviewMode("cut");
    seekVideo(targetSec);
  };

  const ensureAssetOp = (): { docAssetId: string; op?: StudioOp } => {
    if (!project || !asset) return { docAssetId: "" };
    const defaultDir = deriveBinDir(project) || project.meta.dayFolder || "";
    const isCrossDay = Boolean(xrayExternal?.sourceDayFolder && xrayExternal.sourceDayFolder !== defaultDir);
    const dayTag = (xrayExternal?.sourceDayFolder?.split("/").pop() || "day").replace(/[^a-z0-9]+/gi, "_");
    const docAssetId = isCrossDay ? `${dayTag}__${asset.id}` : asset.id;
    const isStill = asset.kind === "photo";
    if (!project.assets[docAssetId]) {
      const newAsset: MediaAsset = isStill
        ? {
            id: docAssetId,
            filename: asset.filename,
            kind: "photo",
            proxyPath: asset.proxyPath,
            masterPath: asset.proxyPath,
            durationFrames: 1,
            width: 1080,
            height: 1920,
          }
        : {
            id: docAssetId,
            filename: asset.filename,
            kind: "video",
            proxyPath: asset.proxyPath,
            durationFrames: Math.max(Math.round(slotDurSec * fps), Math.round(duration * fps)),
            sourceFps: fps,
            width: 540,
            height: 960,
          };
      return { docAssetId, op: { op: "upsert_asset", asset: newAsset } };
    }
    return { docAssetId };
  };

  const swapCurrentIntoSelectedSlot = async () => {
    if (!project || !selectedV1 || !asset) return;
    const { docAssetId, op: upsertOp } = ensureAssetOp();
    const isStill = asset.kind === "photo";
    const clampedIn = isStill ? 0 : clampedSliceIn;

    const ops: StudioOp[] = [];
    if (upsertOp) ops.push(upsertOp);
    ops.push({
      op: "update_item",
      itemId: selectedV1.id,
      patch: isStill
        ? { assetId: docAssetId, label: asset.filename, needsChange: false }
        : { assetId: docAssetId, trimBeforeFrames: Math.round(clampedIn * fps), label: asset.filename, needsChange: false },
    });
    const ok = await applyOps(ops, `Swapped ${selectedV1.id} → ${asset.filename} @ ${clampedIn.toFixed(2)}s`);
    if (ok) {
      pushToast({
        text: `Swapped slot → ${asset.filename} @ ${clampedIn.toFixed(2)}s (kept ${slotDurSec.toFixed(2)}s beat)`,
        tone: "success",
      });
      setCenterStageMode("program");
    }
  };

  const appendToV1Main = async () => {
    if (!project || !asset) return;
    const { docAssetId, op: upsertOp } = ensureAssetOp();
    const isStill = asset.kind === "photo";
    const v1 = project.tracks.find((t) => t.id === "V1_MAIN");
    const endFrame = (v1?.items ?? []).reduce((m, it) => Math.max(m, it.startFrame + it.durationInFrames), 0);
    const durFrames = Math.max(Math.round(1.5 * fps), Math.round(Math.min(3.0, duration) * fps));
    const clampedIn = isStill ? 0 : Math.max(0, Math.min(clampedSliceIn, Math.max(0, duration - durFrames / fps)));
    const uid = `clip_${Date.now().toString(36)}`;
    const ops: StudioOp[] = [];
    if (upsertOp) ops.push(upsertOp);
    ops.push({
      op: "insert_item",
      trackId: "V1_MAIN",
      item: isStill
        ? {
            id: uid,
            type: "photo",
            trackId: "V1_MAIN",
            assetId: docAssetId,
            startFrame: endFrame,
            durationInFrames: durFrames,
            label: asset.filename,
            transform: { scale: 1, xPct: 0, yPct: 0 },
          }
        : {
            id: uid,
            type: "video",
            trackId: "V1_MAIN",
            assetId: docAssetId,
            startFrame: endFrame,
            durationInFrames: durFrames,
            trimBeforeFrames: Math.round(clampedIn * fps),
            playbackRate: 1,
            label: asset.filename,
            transform: { scale: 1, xPct: 0, yPct: 0 },
          },
    });
    const ok = await applyOps(ops, `Added ${asset.filename} to V1 Main`);
    if (ok) {
      pushToast({ text: `Added ${asset.filename} to V1 Main`, tone: "success" });
      setCenterStageMode("program");
    }
  };

  if (!asset) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm text-slate-400 px-8 text-center bg-black/50">
        Click any clip in the Media Bin on the left to preview &amp; scrub it here, then swap it into your selected timeline slot.
      </div>
    );
  }

  const sliceLeftPct = (clampedSliceIn / Math.max(0.01, duration)) * 100;
  const sliceWidthPct = Math.min(100 - sliceLeftPct, Math.max(2.5, ((sliceOutSec - clampedSliceIn) / Math.max(0.01, duration)) * 100));
  const playheadPct = Math.max(0, Math.min(100, (curSec / Math.max(0.01, duration)) * 100));
  const cutProgressPct = Math.max(
    0,
    Math.min(100, ((curSec - clampedSliceIn) / Math.max(0.05, sliceOutSec - clampedSliceIn)) * 100)
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[#090A0D]">
      {/* Slim Header */}
      <div className="h-8 shrink-0 px-3 flex items-center justify-between gap-2 border-b border-studio-border bg-studio-panel/80">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-slate-100 truncate">{asset.filename}</span>
          <span className="text-[10px] font-mono text-slate-400">
            {fmt(curSec)} / {fmt(duration)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {asset.kind !== "photo" && (
            <div className="flex items-center rounded border border-studio-border bg-studio-bg p-0.5 text-[10px]">
              <button
                type="button"
                onClick={() => setPreviewMode("full")}
                className={`px-2 py-0.5 rounded flex items-center gap-1 font-medium ${
                  previewMode === "full" ? "bg-[#242A36] text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Film className="w-3 h-3" />
                Full Clip ({duration.toFixed(1)}s)
              </button>
              <button
                type="button"
                onClick={() => enterCutLoopPreview(true)}
                className={`px-2 py-0.5 rounded flex items-center gap-1 font-semibold ${
                  previewMode === "cut" ? "bg-studio-marigold text-black" : "text-amber-300 hover:text-amber-200"
                }`}
              >
                <Scissors className="w-3 h-3" />
                Cut Preview ({slotDurSec.toFixed(2)}s{loopPreview ? " Loop" : ""})
              </button>
              <button
                type="button"
                onClick={() => setLoopPreview((v) => !v)}
                title={loopPreview ? "Loop enabled — click for play-once default" : "Play-once default — click to enable loop"}
                className={`px-2 py-0.5 rounded font-medium ${
                  loopPreview ? "bg-sky-500/25 text-sky-200 border border-sky-400/50" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                ↻ Loop{loopPreview ? " On" : ""}
              </button>
            </div>
          )}
          {selectedV1 && (
            <span className="text-[10px] font-mono text-studio-marigold hidden md:inline">
              Slot: {selectedV1.label || selectedV1.id} ({slotDurSec.toFixed(2)}s)
            </span>
          )}
        </div>
      </div>

      {/* Compact Stage-B AI Read & Inline Steering Bar */}
      {primaryShot && (
        <div className="shrink-0 px-3 py-1.5 border-b border-studio-border/70 bg-studio-bg/90 text-[10px] space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span
                className={`px-1.5 py-0.5 rounded font-bold border ${
                  primaryShot.visualTier === "HERO"
                    ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                    : primaryShot.visualTier === "SKIP_FILLER"
                      ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
                      : "bg-sky-500/15 text-sky-300 border-sky-500/30"
                }`}
              >
                {primaryShot.visualTier || "USABLE"}
              </span>
              {primaryShot.spatialFeel && (
                <span className="px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-200 border border-violet-400/30">
                  {primaryShot.spatialFeel.replace(/_/g, " ")}
                </span>
              )}
              <span className="font-mono text-slate-400">
                Clean {primaryShot.cleanInSec.toFixed(1)}–{primaryShot.cleanOutSec.toFixed(1)}s
                {(idxAsset?.quarantinedZones?.length ?? 0) > 0
                  ? ` · ${idxAsset!.quarantinedZones.length} discard zone(s)`
                  : ""}
              </span>
              <span className="text-slate-200 truncate max-w-xl" title={primaryShot.description}>
                {primaryShot.description || "No Stage-B description yet."}
              </span>
              {primaryShot.humanNote && (
                <span className="text-sky-300 font-medium">· Note: {primaryShot.humanNote}</span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setEditingAiRead((v) => !v)}
              className="px-2 py-0.5 rounded bg-studio-panel border border-studio-border text-slate-300 hover:border-studio-marigold shrink-0"
            >
              {editingAiRead ? "Close" : "✎ Fix AI Read"}
            </button>
          </div>
          {editingAiRead && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-studio-border/60">
              <select
                value={aiTier}
                onChange={(e) => setAiTier(e.target.value as any)}
                className="bg-studio-panel border border-studio-border rounded px-2 py-1 text-[10px] text-white"
              >
                <option value="HERO">HERO</option>
                <option value="USABLE">USABLE</option>
                <option value="SKIP_FILLER">SKIP_FILLER</option>
              </select>
              <select
                value={aiSpatial}
                onChange={(e) => setAiSpatial(e.target.value)}
                className="bg-studio-panel border border-studio-border rounded px-2 py-1 text-[10px] text-white"
              >
                <option value="">Spatial feel (auto)</option>
                <option value="wide_expanse">wide expanse</option>
                <option value="telephoto_compressed">telephoto compressed</option>
                <option value="human_tiny_in_vastness">human tiny in vastness</option>
                <option value="intimate_macro">intimate macro</option>
                <option value="walking_selfie">walking selfie</option>
                <option value="forest_canopy">forest canopy</option>
                <option value="water_detail">water detail</option>
                <option value="other">other</option>
              </select>
              <input
                value={aiHumanNote}
                onChange={(e) => setAiHumanNote(e.target.value)}
                placeholder="Correction note (e.g., telephoto pan too fast for slow intros)…"
                className="flex-1 min-w-[200px] bg-studio-panel border border-studio-border rounded px-2 py-1 text-[10px] text-white"
              />
              <button
                type="button"
                disabled={savingAiRead}
                onClick={() => void saveAiReadOverride()}
                className="px-2.5 py-1 rounded bg-studio-marigold text-black font-bold text-[10px] disabled:opacity-40"
              >
                {savingAiRead ? "Saving…" : "Save to Index"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Full-Height Video / Photo Stage (click video to preview exact cut slice loop) */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center bg-black p-2 overflow-hidden">
        {asset.kind === "photo" ? (
          <img
            src={`/media?path=${encodeURIComponent(asset.proxyPath)}`}
            alt={asset.filename}
            className="h-full max-h-full max-w-full object-contain rounded"
          />
        ) : (
          <>
            <video
              ref={videoRef}
              key={asset.proxyPath}
              src={`/media?path=${encodeURIComponent(asset.proxyPath)}`}
              loop={previewMode === "full" && loopPreview}
              playsInline
              onClick={handleVideoClick}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onLoadedMetadata={(e) => {
                if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0.1) {
                  setLiveDur(e.currentTarget.duration);
                }
                e.currentTarget.currentTime = clampedSliceIn;
              }}
              onTimeUpdate={(e) => {
                const v = e.currentTarget;
                if (previewMode === "cut" && !v.paused && v.currentTime >= sliceOutSec - 0.03) {
                  if (loopPreview) {
                    v.currentTime = clampedSliceIn;
                    setCurSec(clampedSliceIn);
                  } else {
                    v.pause();
                    v.currentTime = clampedSliceIn;
                    setCurSec(clampedSliceIn);
                    setPlaying(false);
                  }
                  return;
                }
                setCurSec(v.currentTime);
              }}
              className="h-full max-h-full max-w-full object-contain rounded cursor-pointer select-none"
              title={
                previewMode === "cut"
                  ? "Click to pause/play cut preview"
                  : `Click video to preview the exact ${slotDurSec.toFixed(2)}s cut slice`
              }
            />
            <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-black/75 border border-studio-border/80 text-[10px] font-mono text-slate-200 flex items-center gap-1.5">
              {previewMode === "cut" ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                  {loopPreview ? "CUT LOOP" : "CUT PREVIEW"} · {clampedSliceIn.toFixed(2)}s → {sliceOutSec.toFixed(2)}s ({slotDurSec.toFixed(2)}s)
                </>
              ) : (
                <>Click video to preview the {slotDurSec.toFixed(2)}s orange cut slice{loopPreview ? " (Loop On)" : ""}</>
              )}
            </div>
          </>
        )}
      </div>

      {/* Dual-Track Slip & Swap Control Deck */}
      <div className="shrink-0 px-3 py-2.5 border-t border-studio-border bg-[#141821] space-y-2 text-xs">
        {asset.kind !== "photo" && (
          <div className="space-y-1.5">
            {/* Row 1: Cut-Slice Zoomed Timeline (exact window to be swapped) */}
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => (previewMode === "cut" ? togglePlay() : enterCutLoopPreview(true))}
                className={`px-2 py-1 rounded border text-[10px] font-semibold flex items-center gap-1 shrink-0 ${
                  previewMode === "cut"
                    ? "bg-studio-marigold text-black border-studio-marigold"
                    : "bg-studio-bg border-studio-border text-amber-300 hover:border-studio-marigold"
                }`}
                title="Loop only the selected cut slice"
              >
                {previewMode === "cut" && playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                Cut ({slotDurSec.toFixed(2)}s)
              </button>
              <div
                ref={cutTrackRef}
                onPointerDown={handleCutTrackPointerDown}
                className="relative flex-1 h-4 rounded bg-[#0B0D12] border border-amber-500/40 overflow-hidden cursor-pointer select-none"
                title="Scrub inside just the selected cut window"
              >
                <div
                  className="absolute inset-y-0 left-0 bg-amber-400/35"
                  style={{ width: `${cutProgressPct}%` }}
                />
                <div
                  className="absolute inset-y-0 w-0.5 bg-white shadow"
                  style={{ left: `${cutProgressPct}%` }}
                />
                <div className="relative z-10 h-full px-2 flex items-center justify-between text-[9px] font-mono text-amber-200/90 pointer-events-none">
                  <span>In {clampedSliceIn.toFixed(2)}s</span>
                  <span>Selected Cut Window</span>
                  <span>Out {sliceOutSec.toFixed(2)}s</span>
                </div>
              </div>
            </div>

            {/* Row 2: Full-Clip Timeline with Draggable Orange Slice Window */}
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setPreviewMode("full");
                  togglePlay();
                }}
                className={`px-2 py-1 rounded border text-[10px] font-semibold flex items-center gap-1 shrink-0 ${
                  previewMode === "full" && playing
                    ? "bg-slate-200 text-black border-slate-200"
                    : "bg-studio-bg border-studio-border text-slate-200 hover:border-studio-marigold"
                }`}
                title="Play full clip"
              >
                {previewMode === "full" && playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                Full ({duration.toFixed(1)}s)
              </button>

              <div
                ref={fullTrackRef}
                onPointerDown={handleFullTrackPointerDown}
                onPointerMove={handleFullTrackPointerMove}
                onPointerUp={handleFullTrackPointerUp}
                onPointerCancel={handleFullTrackPointerUp}
                className="relative flex-1 h-8 rounded-md bg-[#0B0D12] border border-studio-border overflow-hidden cursor-ew-resize select-none"
                title="Drag the orange slice box across the full clip to choose which exact section swaps into the slot"
              >
                {/* Subtle quarter ticks */}
                {[25, 50, 75].map((pct) => (
                  <div
                    key={pct}
                    className="absolute inset-y-0 w-px bg-slate-800 pointer-events-none"
                    style={{ left: `${pct}%` }}
                  />
                ))}

                {/* Highlighted Orange Cut Slice Window */}
                <div
                  className="absolute inset-y-0.5 rounded bg-amber-400/30 border-2 border-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.3)] flex items-center justify-center pointer-events-none"
                  style={{ left: `${sliceLeftPct}%`, width: `${sliceWidthPct}%` }}
                >
                  <span className="px-1 rounded bg-amber-400 text-black text-[9px] font-bold font-mono leading-tight truncate">
                    {slotDurSec.toFixed(2)}s
                  </span>
                </div>

                {/* Live Playhead Needle */}
                <div
                  className="absolute inset-y-0 w-0.5 bg-white shadow-[0_0_6px_rgba(255,255,255,0.9)] pointer-events-none"
                  style={{ left: `${playheadPct}%` }}
                />

                <div className="absolute bottom-0.5 left-1.5 text-[9px] font-mono text-slate-500 pointer-events-none">
                  0:00
                </div>
                <div className="absolute bottom-0.5 right-1.5 text-[9px] font-mono text-slate-500 pointer-events-none">
                  {fmt(duration)}
                </div>
              </div>

              {selectedV1 ? (
                <button
                  type="button"
                  onClick={() => void swapCurrentIntoSelectedSlot()}
                  className="px-3 py-1.5 rounded-lg bg-studio-marigold hover:bg-amber-400 text-black font-bold text-[11px] flex items-center gap-1.5 shrink-0"
                >
                  <Repeat2 className="w-3.5 h-3.5" />
                  Swap Into Selected Slot (Keep {slotDurSec.toFixed(2)}s)
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void appendToV1Main()}
                  className="px-3 py-1.5 rounded-lg bg-studio-marigold hover:bg-amber-400 text-black font-bold text-[11px] flex items-center gap-1.5 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add to V1 Main
                </button>
              )}
            </div>
          </div>
        )}

        {asset.kind === "photo" && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-[11px] text-slate-300 font-mono">
              Still Photo · {slotDurSec.toFixed(2)}s beat
            </span>
            {selectedV1 ? (
              <button
                type="button"
                onClick={() => void swapCurrentIntoSelectedSlot()}
                className="px-3 py-1.5 rounded-lg bg-studio-marigold hover:bg-amber-400 text-black font-bold text-[11px] flex items-center gap-1.5 shrink-0"
              >
                <Repeat2 className="w-3.5 h-3.5" />
                Swap Into Selected Slot (Keep {slotDurSec.toFixed(2)}s)
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void appendToV1Main()}
                className="px-3 py-1.5 rounded-lg bg-studio-marigold hover:bg-amber-400 text-black font-bold text-[11px] flex items-center gap-1.5 shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Add to V1 Main
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
