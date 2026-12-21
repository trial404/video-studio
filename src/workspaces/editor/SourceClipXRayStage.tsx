import React, { useEffect, useRef, useState } from "react";
import { Repeat2, Play, Pause, Plus } from "lucide-react";
import type { MediaAsset, StudioOp } from "@shared/schema";
import { findItemById, useStudioStore } from "../../state/useStudioStore";
import { assetStem, deriveBinDir, useClipIndexStore } from "../../state/useClipIndexStore";

function fmt(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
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

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [curSec, setCurSec] = useState(0);
  const [liveDur, setLiveDur] = useState(0);
  const [playing, setPlaying] = useState(false);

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

  useEffect(() => {
    setCurSec(xrayExternal?.suggestedInSec ?? 0);
    setLiveDur(0);
    setPlaying(false);
  }, [xrayAssetId, xrayExternal?.proxyPath]);

  const seek = (sec: number) => {
    const clamped = Math.max(0, Math.min(duration, sec));
    if (videoRef.current) videoRef.current.currentTime = clamped;
    setCurSec(clamped);
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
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
    const clampedIn = isStill ? 0 : Math.max(0, Math.min(curSec, Math.max(0, duration - slotDurSec)));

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
    const clampedIn = isStill ? 0 : Math.max(0, Math.min(curSec, Math.max(0, duration - durFrames / fps)));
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

  const maxInSec = Math.max(0, duration - slotDurSec);
  const clampedCur = Math.min(curSec, maxInSec);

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
        {selectedV1 && (
          <span className="text-[10px] font-mono text-studio-marigold">
            Target Slot: {selectedV1.label || selectedV1.id} ({slotDurSec.toFixed(2)}s locked)
          </span>
        )}
      </div>

      {/* Full-Height Video / Photo Stage (zero anatomy clutter!) */}
      <div className="flex-1 min-h-0 flex items-center justify-center bg-black p-2 overflow-hidden">
        {asset.kind === "photo" ? (
          <img
            src={`/media?path=${encodeURIComponent(asset.proxyPath)}`}
            alt={asset.filename}
            className="h-full max-h-full max-w-full object-contain rounded"
          />
        ) : (
          <video
            ref={videoRef}
            key={asset.proxyPath}
            src={`/media?path=${encodeURIComponent(asset.proxyPath)}`}
            controls
            playsInline
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onLoadedMetadata={(e) => {
              if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0.1) {
                setLiveDur(e.currentTarget.duration);
              }
              e.currentTarget.currentTime = curSec;
            }}
            onTimeUpdate={(e) => setCurSec(e.currentTarget.currentTime)}
            className="h-full max-h-full max-w-full object-contain rounded"
          />
        )}
      </div>

      {/* Bottom Slip & Swap Action Bar */}
      <div className="shrink-0 px-3 py-2 border-t border-studio-border bg-[#141821] flex flex-wrap items-center gap-3 text-xs">
        {asset.kind !== "photo" && (
          <button
            type="button"
            onClick={togglePlay}
            className="p-1.5 rounded bg-studio-bg border border-studio-border text-slate-200 hover:border-studio-marigold"
            title={playing ? "Pause" : "Play"}
          >
            {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          </button>
        )}

        <div className="flex items-center gap-2.5 flex-1 min-w-[200px]">
          <span className="text-[11px] text-slate-200 shrink-0 font-mono">
            {asset.kind === "photo"
              ? `Still · ${slotDurSec.toFixed(2)}s`
              : `In ${clampedCur.toFixed(2)}s → ${(clampedCur + slotDurSec).toFixed(2)}s`}
          </span>
          {asset.kind !== "photo" && (
            <input
              type="range"
              min={0}
              max={Number(maxInSec.toFixed(2))}
              step={0.05}
              value={clampedCur}
              onChange={(e) => seek(Number(e.target.value))}
              className="flex-1 accent-amber-400 cursor-pointer"
            />
          )}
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
  );
};
