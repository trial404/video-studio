import React from "react";
import { createPortal } from "react-dom";
import { Pin } from "lucide-react";
import type { ProjectDocument, TimelineItem } from "@shared/schema";
import { computeHandleMargin, computeJlOffsets } from "@shared/structure";
import { useClipIndexStore } from "../../state/useClipIndexStore";
import { MIN_HANDLE_FRAMES } from "./TimelineEnhancements";

export interface SeamLoupeTarget {
  outgoing: TimelineItem;
  incoming: TimelineItem;
  frame: number;
  rect: { x: number; y: number };
}

/** Two-up outgoing/incoming frame comparison for a cut, with J/L lead/lag and handle margins. */
export const SeamLoupePopover: React.FC<{
  target: SeamLoupeTarget;
  project: ProjectDocument;
  onPin: () => void;
  onHoverChange: (hovered: boolean) => void;
}> = ({ target, project, onPin, onHoverChange }) => {
  const clipIndex = useClipIndexStore((s) => s.clipIndex);
  const fps = project.meta.fps || 24;
  const frameUrl = (it: TimelineItem, edge: "first" | "last") => {
    if (it.type !== "video" && it.type !== "photo") return null;
    const a = project.assets[it.assetId];
    if (!a) return null;
    const trim = it.type === "video" ? it.trimBeforeFrames : 0;
    const rate = it.type === "video" ? it.playbackRate || 1 : 1;
    const f = edge === "first" ? trim : trim + Math.max(0, (it.durationInFrames - 1) * rate);
    return `/api/frame?path=${encodeURIComponent(a.proxyPath)}&t=${(it.type === "video" ? f / fps : 0).toFixed(3)}`;
  };
  const jl = computeJlOffsets(project).find((o) => o.videoItemId === target.incoming.id);
  const outJl = computeJlOffsets(project).find((o) => o.videoItemId === target.outgoing.id);
  const outMargin = target.outgoing.type === "video" ? computeHandleMargin(target.outgoing, project, clipIndex) : null;
  const inMargin = target.incoming.type === "video" ? computeHandleMargin(target.incoming, project, clipIndex) : null;
  const ms = (f: number) => `${f > 0 ? "+" : ""}${Math.round((f * 1000) / fps)} ms`;
  const outUrl = frameUrl(target.outgoing, "last");
  const inUrl = frameUrl(target.incoming, "first");

  return createPortal(
    <div
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      style={{ left: Math.max(8, Math.min(window.innerWidth - 268, target.rect.x - 130)), top: Math.max(8, Math.min(window.innerHeight - 278, target.rect.y - 268)) }}
      className="fixed z-[60] w-[260px] rounded-lg border border-studio-border bg-studio-panel shadow-2xl p-2 text-[10px] text-slate-300"
    >
      <div className="grid grid-cols-2 gap-1.5">
        {[
          ["Outgoing last frame", outUrl],
          ["Incoming first frame", inUrl],
        ].map(([label, url]) => (
          <figure key={label as string} className="space-y-0.5">
            {url ? <img src={url as string} alt={label as string} className="w-full h-[150px] object-contain rounded bg-black" /> : <div className="h-[150px] rounded bg-black/60" />}
            <figcaption className="text-slate-500">{label}</figcaption>
          </figure>
        ))}
      </div>
      <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-0.5 tabular-nums">
        <span>Audio lead (J)</span>
        <span className="text-right text-sky-300">{jl && jl.leadFrames !== 0 ? `${jl.leadFrames}f · ${ms(jl.leadFrames)}` : "none"}</span>
        <span>Audio tail (L)</span>
        <span className="text-right text-sky-300">{outJl && outJl.tailFrames !== 0 ? `${outJl.tailFrames}f · ${ms(outJl.tailFrames)}` : "none"}</span>
        <span>Handles out / in</span>
        <span className={`text-right ${(outMargin && outMargin.tailFrames < MIN_HANDLE_FRAMES) || (inMargin && inMargin.headFrames < MIN_HANDLE_FRAMES) ? "text-amber-300" : ""}`}>
          {outMargin ? `${outMargin.tailFrames}f` : "–"} / {inMargin ? `${inMargin.headFrames}f` : "–"}
        </span>
      </div>
      <button onClick={onPin} className="mt-1.5 w-full flex items-center justify-center gap-1 rounded border border-studio-marigold/60 text-studio-marigold py-1 hover:bg-studio-marigold/10">
        <Pin className="w-3 h-3" /> Mark this cut
      </button>
    </div>,
    document.body
  );
};
