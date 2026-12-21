import React, { useRef, useState } from "react";
import {
  CheckCircle2,
  Trash2,
  MessageSquarePlus,
  Play,
  FastForward,
} from "lucide-react";

export interface BatchQueueItem {
  projectId: string;
  title: string;
  bucket: "narrative" | "vo_variant" | "yap" | "ref_template";
  proxyMp4Path: string;
  lintStatus?: "PASS" | "FAIL";
  status: "pending" | "approved" | "discarded";
}

interface BatchReviewQueueProps {
  items: BatchQueueItem[];
  onApprove: (proxyPath: string) => void;
  onDiscard: (proxyPath: string) => void;
  onReview?: (proxyPath: string) => void;
  onMarkup: (projectId: string) => void;
}

export const BatchReviewQueue: React.FC<BatchReviewQueueProps> = ({
  items,
  onApprove,
  onDiscard,
  onMarkup,
  onReview,
}) => {
  const [activeId, setActiveId] = useState<string | null>(
    items[0]?.proxyMp4Path ?? null,
  );
  const [speed15x, setSpeed15x] = useState(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const active = items.find((i) => i.proxyMp4Path === activeId) ?? items[0];

  if (items.length === 0) {
    return (
      <div className="p-4 text-xs text-slate-500 text-center">
        No batch renders queued yet.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 p-3 bg-studio-bg rounded-lg border border-studio-border text-xs">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-studio-marigold uppercase tracking-wider text-[10px]">
          Batch Review Queue (
          {items.filter((i) => i.status === "pending").length} pending)
        </span>
        <button
          onClick={() => {
            const next = !speed15x;
            setSpeed15x(next);
            if (videoRef.current)
              videoRef.current.playbackRate = next ? 1.5 : 1.0;
          }}
          className={`px-2 py-0.5 rounded border text-[10px] font-mono flex items-center gap-1 ${
            speed15x
              ? "bg-studio-marigold/20 border-studio-marigold text-studio-marigold"
              : "bg-studio-panel border-studio-border text-slate-400"
          }`}
        >
          <FastForward className="w-3 h-3" /> {speed15x ? "1.5x" : "1.0x"}
        </button>
      </div>

      {active && (
        <div className="space-y-2">
          <video
            ref={videoRef}
            key={active.proxyMp4Path}
            src={`/media?path=${encodeURIComponent(active.proxyMp4Path)}`}
            controls
            onLoadedMetadata={() => {
              if (videoRef.current)
                videoRef.current.playbackRate = speed15x ? 1.5 : 1.0;
            }}
            className="w-full max-h-[260px] rounded bg-black object-contain"
          />
          {onReview &&
            (active.bucket === "ref_template" ||
              active.bucket === "narrative") && (
              <button
                className="text-studio-marigold underline"
                onClick={() => onReview(active.proxyMp4Path)}
              >
                {active.bucket === "ref_template"
                  ? "Compare side-by-side"
                  : "3. I verified the main cut · Expand to Multi-VO Variants"}
              </button>
            )}
          <div className="flex items-center justify-between gap-2">
            <button
              onClick={() => onApprove(active.proxyMp4Path)}
              className="flex-1 py-1.5 rounded bg-emerald-500/20 border border-emerald-400 text-emerald-200 font-semibold flex items-center justify-center gap-1"
            >
              <CheckCircle2 className="w-3.5 h-3.5" /> Approve
            </button>
            <button
              disabled={!active.projectId}
              onClick={() => onMarkup(active.projectId)}
              className="flex-1 py-1.5 rounded bg-studio-marigold/20 border border-studio-marigold text-studio-marigold font-semibold flex items-center justify-center gap-1"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" /> Markup
            </button>
            <button
              onClick={() => onDiscard(active.proxyMp4Path)}
              className="px-3 py-1.5 rounded bg-red-500/15 border border-red-400/60 text-red-200 flex items-center justify-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" /> Discard
            </button>
          </div>
        </div>
      )}

      <div className="space-y-1 max-h-40 overflow-y-auto">
        {items.map((it) => (
          <button
            key={it.proxyMp4Path}
            onClick={() => setActiveId(it.proxyMp4Path)}
            className={`w-full text-left px-2 py-1.5 rounded border flex items-center justify-between ${
              active?.proxyMp4Path === it.proxyMp4Path
                ? "bg-studio-panel border-studio-marigold text-white"
                : "bg-studio-bg border-studio-border text-slate-300"
            }`}
          >
            <span className="truncate flex items-center gap-1.5">
              <Play className="w-3 h-3 text-studio-marigold shrink-0" />
              <span className="shrink-0 text-[10px] text-slate-400">
                {
                  {
                    narrative: "Narrative",
                    vo_variant: "VO variant",
                    yap: "Short",
                    ref_template: "Reference",
                  }[it.bucket]
                }
              </span>
              <span className="truncate">{it.title}</span>
            </span>
            <span className="text-[10px] font-mono opacity-75">
              {it.status}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};
