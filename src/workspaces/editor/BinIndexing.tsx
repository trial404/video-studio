import React from "react";
import { Zap, RotateCw, ScanSearch } from "lucide-react";
import type { MediaAsset } from "@shared/schema";
import { useStudioStore } from "../../state/useStudioStore";
import { assetStem, useClipIndexStore } from "../../state/useClipIndexStore";

/** Bin-level indexing status: what has been scanned, and one button to scan the rest. */
export const BinIndexingHeader: React.FC = () => {
  const pushToast = useStudioStore((s) => s.pushToast);
  const dir = useClipIndexStore((s) => s.dir);
  const clipIndex = useClipIndexStore((s) => s.clipIndex);
  const filesOnDisk = useClipIndexStore((s) => s.filesOnDisk);
  const activeJob = useClipIndexStore((s) => s.activeIndexJobId);
  const startIndex = useClipIndexStore((s) => s.startIndex);

  if (!dir) {
    return <div className="text-[10px] text-slate-500 mb-2">This episode has no local proxy folder to index.</div>;
  }
  const assets = clipIndex ? Object.values(clipIndex.assets) : [];
  const selects = assets.reduce((n, a) => n + a.cleanShots.length, 0);
  const deadZones = assets.reduce((n, a) => n + a.quarantinedZones.length, 0);
  const shorts = assets.reduce((n, a) => n + a.yapCandidates.length, 0);
  const total = Math.max(filesOnDisk, assets.length);
  const complete = assets.length >= total && total > 0 && clipIndex?.stageBCommitted;

  return (
    <div className="mb-2 rounded-md border border-studio-border bg-studio-bg px-2 py-1.5 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-slate-200">
          Indexed {assets.length}/{total} clips
          {clipIndex && !clipIndex.stageBCommitted && <span className="text-amber-300"> · labels pending</span>}
        </span>
        <button
          disabled={Boolean(activeJob)}
          onClick={async () => {
            try {
              await startIndex();
              pushToast({ text: "Scanning and indexing the bin — progress is in Activity", tone: "info" });
            } catch (err) {
              pushToast({ text: `Couldn't start indexing: ${String(err)}`, tone: "error" });
            }
          }}
          className={`px-2 py-0.5 rounded text-[10px] font-semibold flex items-center gap-1 disabled:opacity-50 ${
            complete ? "border border-studio-border text-slate-300" : "bg-studio-marigold text-black"
          }`}
        >
          {activeJob ? <RotateCw className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />}
          {activeJob ? "Indexing…" : complete ? "Re-scan bin" : "Scan & index bin"}
        </button>
      </div>
      <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[10px]">
          <span className="text-emerald-300">{selects} clean selects</span>
          <span className="text-red-300">{deadZones} dead zones trimmed</span>
          <span className="text-blue-300">{shorts} standalone shorts</span>
      </div>
    </div>
  );
};

const AUDIO_BADGE: Record<string, { label: string; cls: string }> = {
  clean_field_audio: { label: "Clean audio", cls: "text-emerald-300 border-emerald-500/40" },
  clean_speech: { label: "Clean speech", cls: "text-blue-300 border-blue-500/40" },
  wind_contaminated: { label: "Noise / wind", cls: "text-red-300 border-red-500/40" },
};

/** Per-clip segmented bar: green clean selects, red dead zones, blue speech, plus audio + face badges. */
export const ClipAnatomyMiniBar: React.FC<{ clip: MediaAsset }> = ({ clip }) => {
  const pushToast = useStudioStore((s) => s.pushToast);
  const clipIndex = useClipIndexStore((s) => s.clipIndex);
  const openXRay = useClipIndexStore((s) => s.openXRay);
  const startIndex = useClipIndexStore((s) => s.startIndex);
  const activeJob = useClipIndexStore((s) => s.activeIndexJobId);
  const idx = clipIndex?.assets[assetStem(clip.filename)];

  const pct = (s: number) => `${Math.max(0, Math.min(100, (s / (idx?.durationSec || 1)) * 100))}%`;
  const firstShot = idx?.cleanShots[0];
  const audio = firstShot ? AUDIO_BADGE[firstShot.audioClass] : undefined;
  const talking = idx?.cleanShots.some((s) => s.hasTalkingFace);

  return (
    <div className="mt-1.5 space-y-1">
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => openXRay(clip.id)}
          title="Open in source clip X-ray"
          className="relative flex-1 h-2.5 rounded-sm bg-[#1A1D25] overflow-hidden"
        >
          {idx ? (
            <>
              {idx.cleanShots.map((s) => (
                <span key={s.selectId} className="absolute top-0 bottom-0 bg-emerald-500/70" style={{ left: pct(s.cleanInSec), width: pct(s.cleanOutSec - s.cleanInSec) }} />
              ))}
              {idx.yapCandidates.map((y) => (
                <span key={y.yapId} className="absolute bottom-0 h-1 bg-blue-400" style={{ left: pct(y.inSec), width: pct(y.outSec - y.inSec) }} />
              ))}
              {idx.quarantinedZones.map((q, i) => (
                <span key={i} className="absolute top-0 bottom-0 bg-red-500/80" style={{ left: pct(q.startSec), width: pct(q.endSec - q.startSec) }} />
              ))}
            </>
          ) : (
            <span className="absolute inset-0 bg-[repeating-linear-gradient(135deg,#232733_0_4px,#1A1D25_4px_8px)]" />
          )}
        </button>
        <button onClick={() => openXRay(clip.id)} title="Open in source clip X-ray" className="text-slate-400 hover:text-studio-marigold">
          <ScanSearch className="w-3.5 h-3.5" />
        </button>
        <button
          disabled={Boolean(activeJob)}
          title="Index this clip"
          onClick={async () => {
            try {
              await startIndex(clip.filename);
              pushToast({ text: `Indexing ${clip.filename}`, tone: "info" });
            } catch (err) {
              pushToast({ text: String(err), tone: "error" });
            }
          }}
          className="text-slate-400 hover:text-white disabled:opacity-40"
        >
          <RotateCw className="w-3 h-3" />
        </button>
      </div>
      {idx && (
        <div className="flex gap-1">
          {audio && <span className={`text-[9px] px-1 rounded border ${audio.cls}`}>{audio.label}</span>}
          {talking && <span className="text-[9px] px-1 rounded border text-amber-200 border-amber-400/40">Talking face</span>}
        </div>
      )}
    </div>
  );
};
