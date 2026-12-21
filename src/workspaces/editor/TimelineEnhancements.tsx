import React, { useEffect, useMemo, useState } from "react";

import { useTimelineContext } from "dnd-timeline";
import { Lock } from "lucide-react";
import type { MediaAsset, ProjectDocument, TimelineItem, VideoClipItem } from "@shared/schema";
import {
  computeHandleMargin,
  computeJlOffsets,
  computeStructureSegments,
  groupSubtitlePhrases,
  type StructureKind,
} from "@shared/structure";
import { useStudioStore } from "../../state/useStudioStore";
import { assetStem, useClipIndexStore } from "../../state/useClipIndexStore";

export const MIN_HANDLE_FRAMES = 8;

const STRUCTURE_STYLE: Record<StructureKind, string> = {
  hook: "bg-studio-marigold/25 text-studio-marigold border-studio-marigold/50",
  scene: "bg-sky-500/10 text-sky-200 border-sky-400/30",
  pause: "bg-emerald-500/15 text-emerald-200 border-emerald-400/40",
  demo: "bg-fuchsia-500/15 text-fuchsia-200 border-fuchsia-400/40",
};

/** Thin structure & pacing ribbon above the tracks. Pauses render as a lower overlay so scenes stay legible. */
export const StructureRibbon: React.FC<{ sidebarWidth: number }> = ({ sidebarWidth }) => {
  const project = useStudioStore((s) => s.project);
  const setCurrentFrame = useStudioStore((s) => s.setCurrentFrame);
  const { range, valueToPixels } = useTimelineContext();
  const segs = useMemo(() => (project ? computeStructureSegments(project) : []), [project]);
  if (!project || segs.length === 0) return null;
  return (
    <div className="sticky top-7 z-20 flex h-5 border-b border-studio-border bg-[#0D0F14] select-none">
      <div style={{ width: sidebarWidth }} className="shrink-0 border-r border-studio-border px-2 flex items-center text-[9px] text-slate-500">
        Structure
      </div>
      <div className="relative flex-1 overflow-hidden">
        {segs.map((s, i) => {
          if (s.endFrame < range.start || s.startFrame > range.end) return null;
          const left = valueToPixels(s.startFrame - range.start);
          const width = Math.max(2, valueToPixels(s.endFrame - s.startFrame));
          const isPause = s.kind === "pause";
          return (
            <button
              key={`${s.kind}_${i}`}
              onClick={() => setCurrentFrame(s.startFrame)}
              title={`${s.label} (${((s.endFrame - s.startFrame) / project.meta.fps).toFixed(1)}s)`}
              style={{ left, width }}
              className={`absolute rounded-sm border text-[9px] px-1 truncate text-left ${STRUCTURE_STYLE[s.kind]} ${
                isPause ? "inset-y-0 z-10 bg-emerald-950" : "top-0.5 bottom-0.5"
              }`}
            >
              {width > 34 ? s.label.toUpperCase() : ""}
            </button>
          );
        })}
      </div>
    </div>
  );
};

function roleOf(item: TimelineItem, hasLive: boolean): { label: string; color: string } | null {
  if (!item.trackId.startsWith("V")) return null;
  if (item.type === "remotion_scene") return { label: "Remotion Scene", color: "#FFA526" };
  if (item.type === "photo" || item.type === "graphic") return { label: "Photo/Stack", color: "#A78BFA" };
  if (item.type === "video") return hasLive ? { label: "Live sync", color: "#38BDF8" } : { label: "B-roll", color: "#94A3B8" };
  return null;
}

/** Inner content for a clip card: thumbnail, title, source range, handles, J/L badges, lock. */
export const ClipCardDetails: React.FC<{
  item: TimelineItem;
  asset?: MediaAsset;
  fps: number;
  clipHeightPx: number;
  hasActiveLiveAudio: boolean;
  selected: boolean;
  fallbackLabel: string;
}> = ({ item, asset, fps, clipHeightPx, hasActiveLiveAudio, selected, fallbackLabel }) => {
  const project = useStudioStore((s) => s.project);
  const clipIndex = useClipIndexStore((s) => s.clipIndex);
  const { valueToPixels } = useTimelineContext();
  const widthPx = valueToPixels(item.durationInFrames);
  const role = roleOf(item, hasActiveLiveAudio);

  const jl = useMemo(
    () => (project && item.type === "video" ? computeJlOffsets(project).find((o) => o.videoItemId === item.id) : undefined),
    [project, item]
  );
  const margin = useMemo(
    () => (project && item.type === "video" ? computeHandleMargin(item as VideoClipItem, project, clipIndex) : null),
    [project, item, clipIndex]
  );

  const isVisual = item.type === "video" || item.type === "photo";
  const trim = item.type === "video" ? item.trimBeforeFrames : 0;
  const rate = item.type === "video" ? item.playbackRate || 1 : 1;
  const inSec = trim / fps;
  const outSec = (trim + item.durationInFrames * rate) / fps;

  const select =
    item.type === "video" && asset && clipIndex
      ? clipIndex.assets[assetStem(asset.filename)]?.cleanShots.find(
          (cs) => inSec < cs.cleanOutSec && outSec > cs.cleanInSec
        )
      : undefined;
  const label = asset ? item.label?.replace(asset.filename, "").trim().replace(/^\((.+)\)$/, "$1") : item.label;
  const summary = asset?.shotLog?.summary;
  const title = select?.description || label || (summary && !/^\d+:\d+/.test(summary) ? summary : undefined) || role?.label || fallbackLabel;
  const showThumb = isVisual && asset && widthPx > 90 && clipHeightPx >= 28;
  const twoLines = isVisual && clipHeightPx >= 30 && widthPx > 70;

  return (
    <>
      {role && <div className="absolute left-0 top-0 bottom-0 w-1" style={{ backgroundColor: selected ? "#FFA526" : role.color }} />}

      {showThumb && (
        <img
          src={`/api/frame?path=${encodeURIComponent(asset!.proxyPath)}&t=${(item.type === "video" ? inSec : 0).toFixed(2)}`}
          alt=""
          loading="lazy"
          className="relative z-10 h-[calc(100%-6px)] aspect-[9/16] object-cover rounded-[2px] ml-1 mr-1 shrink-0 bg-black"
        />
      )}

      <div className={`relative z-10 min-w-0 flex-1 pl-1 ${twoLines ? "flex flex-col justify-center leading-tight" : ""}`}>
        <span className={`truncate block ${selected ? "font-bold text-white" : "font-medium text-slate-100"}`}>{title}</span>
        {twoLines && (
          <span className="truncate block text-[9px] text-slate-400 tabular-nums">
            {asset?.filename ?? item.id} [{inSec.toFixed(1)}s → {outSec.toFixed(1)}s]
          </span>
        )}
      </div>

      {(role || item.humanLocked) && widthPx > 60 && (
        <span className="ml-auto shrink-0 relative z-10 flex items-center gap-1 pr-1">
          {role && widthPx > 120 && <span className="text-[9px] px-1 rounded" style={{ color: role.color, backgroundColor: `${role.color}22` }}>{role.label}</span>}
          {item.humanLocked && <Lock className="w-3 h-3 text-emerald-300" aria-label="Locked by you" />}
        </span>
      )}

      {/* Handle margin ghosts: amber when fewer than 8 usable frames remain before a dead zone or file edge */}
      {margin && (
        <>
          <div
            title={`${margin.headFrames}f head handle`}
            className={`absolute left-[4px] top-0 bottom-0 w-[3px] z-20 ${margin.headFrames < MIN_HANDLE_FRAMES ? "bg-amber-400" : "bg-white/15"}`}
          />
          <div
            title={`${margin.tailFrames}f tail handle`}
            className={`absolute right-0 top-0 bottom-0 w-[3px] z-20 ${margin.tailFrames < MIN_HANDLE_FRAMES ? "bg-amber-400" : "bg-white/15"}`}
          />
        </>
      )}

      {jl && (jl.leadFrames !== 0 || jl.tailFrames !== 0) && (
        <span className="absolute -bottom-px left-1.5 right-1.5 z-30 flex justify-between pointer-events-none">
          {jl.leadFrames !== 0 ? (
            <span className="text-[8px] px-0.5 rounded-sm bg-sky-500/80 text-black font-semibold">
              {jl.leadFrames < 0 ? `J ${jl.leadFrames}f` : `+${jl.leadFrames}f`}
            </span>
          ) : (
            <span />
          )}
          {jl.tailFrames !== 0 && (
            <span className="text-[8px] px-0.5 rounded-sm bg-sky-500/80 text-black font-semibold">
              {jl.tailFrames > 0 ? `L +${jl.tailFrames}f` : `${jl.tailFrames}f`}
            </span>
          )}
        </span>
      )}
    </>
  );
};

/** Word pills inside a subtitle phrase, only drawn when zoomed in enough to read them. */
export const SubtitleWordPills: React.FC<{ item: TimelineItem; fallback: string }> = ({ item, fallback }) => {
  const { valueToPixels } = useTimelineContext();
  if (item.type !== "subtitle_phrase") return null;
  const pxPerFrame = valueToPixels(1);
  const avgWordPx = (item.durationInFrames * pxPerFrame) / Math.max(1, item.words.length);
  if (avgWordPx < 34) return <span className="truncate relative z-10 pl-1 text-slate-100">{fallback}</span>;
  return (
    <div className="absolute inset-0 z-10">
      {item.words.map((w) => (
        <span
          key={w.id}
          title={`${w.text} (${w.relStartFrame}–${w.relEndFrame}f)`}
          style={{ left: w.relStartFrame * pxPerFrame + 2, width: Math.max(8, (w.relEndFrame - w.relStartFrame) * pxPerFrame - 2) }}
          className={`absolute top-1 bottom-1 rounded-sm px-0.5 text-[9px] truncate ${w.emphasis ? "bg-studio-marigold/60 text-black" : "bg-white/10 text-slate-100"}`}
        >
          {w.text}
        </span>
      ))}
    </div>
  );
};

/** At overview zoom, merge short phrases into readable bars (click selects the first phrase). */
export const SubtitleGroupBars: React.FC<{
  items: TimelineItem[];
  rowHeight: number;
  onSelect: (id: string, frame: number) => void;
}> = ({ items, rowHeight, onSelect }) => {
  const { valueToPixels, range } = useTimelineContext();
  const groups = groupSubtitlePhrases(items, valueToPixels(1));
  return (
    <>
      {groups.map((g) => {
        if (g.endFrame < range.start || g.startFrame > range.end) return null;
        return (
          <button
            key={g.itemIds[0]}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(g.itemIds[0], g.startFrame);
            }}
            title={g.text}
            style={{ left: valueToPixels(g.startFrame - range.start), width: Math.max(4, valueToPixels(g.endFrame - g.startFrame)), top: 3, height: rowHeight - 6 }}
            className="absolute rounded border border-studio-marigold/60 bg-studio-marigold/15 text-[10px] text-slate-100 px-1 truncate text-left"
          >
            {valueToPixels(g.endFrame - g.startFrame) > 30 ? g.text : ""}
          </button>
        );
      })}
    </>
  );
};

export function shouldGroupSubtitles(items: TimelineItem[], pxPerFrame: number): boolean {
  const phrases = items.filter((i) => i.type === "subtitle_phrase");
  if (phrases.length === 0) return false;
  const avgPx = (phrases.reduce((n, p) => n + p.durationInFrames, 0) / phrases.length) * pxPerFrame;
  return avgPx < 70;
}

/** Diagonal hatch showing the exact transition overlap at a cut. */
export const TransitionHatch: React.FC<{ frame: number; durationFrames: number; label: string }> = ({ frame, durationFrames, label }) => {
  const { valueToPixels, range } = useTimelineContext();
  const half = durationFrames / 2;
  const left = valueToPixels(frame - half - range.start);
  const width = Math.max(3, valueToPixels(durationFrames));
  return (
    <div
      title={`${label}: ${durationFrames}f`}
      style={{ left, width }}
      className="pointer-events-none absolute top-0 bottom-0 z-20 bg-[repeating-linear-gradient(135deg,rgba(255,165,38,0.45)_0_3px,transparent_3px_7px)] border-x border-studio-marigold/60"
    >
      {width > 20 && <span className="absolute -top-0.5 left-0.5 text-[8px] text-studio-marigold">{durationFrames}f {label}</span>}
    </div>
  );
};

/** Beat ticks for music clips, read from the asset's cached beat grid when one exists. */
const beatCache = new Map<string, number[]>();
export const BeatTicks: React.FC<{ item: TimelineItem; asset?: MediaAsset; fps: number }> = ({ item, asset, fps }) => {
  const { valueToPixels } = useTimelineContext();
  const path = asset?.cache?.beatGridJson;
  const [beats, setBeats] = useState<number[]>(() => (path ? beatCache.get(path) ?? [] : []));
  useEffect(() => {
    if (!path || beatCache.has(path)) {
      setBeats(path ? beatCache.get(path) ?? [] : []);
      return;
    }
    void fetch(`/media?path=${encodeURIComponent(path)}`)
      .then((r) => r.json())
      .then((d: { beats?: number[]; beatTimesSec?: number[]; beatsSec?: number[] }) => {
        const arr = d.beatTimesSec ?? d.beatsSec ?? d.beats ?? [];
        beatCache.set(path, arr);
        setBeats(arr);
      })
      .catch(() => beatCache.set(path, []));
  }, [path]);
  if (item.type !== "audio" || beats.length === 0) return null;
  const trimSec = item.trimBeforeFrames / fps;
  const durSec = item.durationInFrames / fps;
  return (
    <>
      {beats
        .filter((b) => b >= trimSec && b <= trimSec + durSec)
        .map((b, i) => (
          <div key={i} className="pointer-events-none absolute bottom-0 h-1.5 w-px bg-emerald-300/80 z-20" style={{ left: valueToPixels((b - trimSec) * fps) }} />
        ))}
    </>
  );
};

