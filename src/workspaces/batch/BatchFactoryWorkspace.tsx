import React, { useEffect, useRef, useState } from "react";
import type { DayDiscoveryBoard, DiscoveredRefMatch, DiscoveredYap } from "../../../server/discoveryEngine";
import { useStudioStore } from "../../state/useStudioStore";
import { deriveBinDir } from "../../state/useClipIndexStore";
import { BatchReviewQueue, type BatchQueueItem } from "../editor/BatchReviewQueue";
import { resolveMediaUrl } from "../../utils/mediaUrl";
import { turnStyle } from "../references/Blueprint";
import { DayMemoryPanel } from "./DayMemoryPanel";
import { ReferenceCatalogSection } from "./ReferenceCatalogSection";
import { SlotGlassBoxRow } from "./SlotGlassBoxRow";

type DayInfo = { name: string; path: string; clipCount: number; indexed: boolean };
type RenderedItem = BatchQueueItem & { jobId: string; video?: string; rotation?: number };
const QUEUE_KEY = "studio.discovery.renders.v1";

async function api<T = any>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body !== undefined ? { method: "POST", body: body instanceof File ? body : JSON.stringify(body) } : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data as T;
}

function Thumb({
  p,
  t,
  rot,
  badge,
  onClick,
}: {
  p: string;
  t: number;
  rot?: number;
  badge?: string;
  onClick?: () => void;
}) {
  const isStill = /\.(jpg|jpeg|png|webp|heic)$/i.test(p);
  const frameUrl = `/api/frame?path=${encodeURIComponent(p)}&t=${isStill ? "0.00" : Math.max(0, t).toFixed(2)}`;
  const inner = (
    <div
      style={{ position: "relative", width: 64, height: 96, overflow: "hidden", flexShrink: 0 }}
      className={`relative bg-black rounded border ${onClick ? "border-studio-marigold/70 hover:border-studio-marigold cursor-pointer group" : "border-studio-border"}`}
    >
      <img alt="" loading="lazy" className="w-full h-full object-cover" style={turnStyle(rot)} src={frameUrl} />
      {badge && (
        <span className="absolute bottom-1 left-1 px-1 py-0.5 rounded bg-black/75 text-[9px] font-semibold text-white">
          {badge}
        </span>
      )}
      {onClick && (
        <span className="absolute inset-0 flex items-center justify-center bg-black/30 group-hover:bg-black/15 transition-colors">
          <span className="w-6 h-6 rounded-full bg-black/75 border border-studio-marigold text-studio-marigold flex items-center justify-center text-[10px] pl-0.5">
            ▶
          </span>
        </span>
      )}
    </div>
  );
  return onClick ? (
    <button type="button" onClick={onClick} title="Preview Reference Video Upright" className="shrink-0">
      {inner}
    </button>
  ) : (
    inner
  );
}

function ReferencePreviewModal({
  refMatch,
  renderedProxyPath,
  flaggedSlots,
  onToggleFlag,
  busy,
  onClose,
  onOpenEditor,
  onRenderProxy,
  onOpenFcp,
}: {
  refMatch: DiscoveredRefMatch;
  renderedProxyPath?: string;
  flaggedSlots: number[];
  onToggleFlag: (slotIndex: number) => void;
  busy: boolean;
  onClose: () => void;
  onOpenEditor: (slotIndex?: number) => void;
  onRenderProxy: () => void;
  onOpenFcp: () => void;
}) {
  const refVid = useRef<HTMLVideoElement>(null);
  const rightVid = useRef<HTMLVideoElement>(null);
  const [activeSlotIdx, setActiveSlotIdx] = useState<number>(0);
  const [refPlaying, setRefPlaying] = useState(false);
  const [loopPreview, setLoopPreview] = useState(false);

  const activeSlot = refMatch.slots[activeSlotIdx] ?? refMatch.slots[0];
  const flaggedSet = new Set(flaggedSlots);

  // Sync the right-side preview (either rendered proxy MP4 or live active slot video) with refVid
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const a = refVid.current;
      const b = rightVid.current;
      if (a) {
        const t = a.currentTime;
        // Find which slot corresponds to current reference timestamp
        const matchedIdx = refMatch.slots.findIndex((s) => t >= s.startSec - 0.02 && t < s.startSec + s.durationSec);
        if (matchedIdx !== -1 && matchedIdx !== activeSlotIdx) {
          setActiveSlotIdx(matchedIdx);
        }
        if (b && renderedProxyPath) {
          if (!a.seeking && !b.seeking && Math.abs(b.currentTime - t) > 0.08) {
            b.currentTime = t;
          }
          if (!a.paused && b.paused) void b.play().catch(() => {});
          if (a.paused && !b.paused) b.pause();
        } else if (b && activeSlot && activeSlot.mediaType !== "still_photo") {
          const desired = Math.max(0, activeSlot.sourceInSec + Math.max(0, t - activeSlot.startSec));
          if (!a.seeking && !b.seeking && Math.abs(b.currentTime - desired) > 0.22) {
            b.currentTime = desired;
          }
          if (!a.paused && b.paused) void b.play().catch(() => {});
          if (a.paused && !b.paused) b.pause();
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [refMatch.slots, activeSlotIdx, activeSlot, renderedProxyPath]);

  const jumpToSlot = (slotIdx: number) => {
    const slot = refMatch.slots[slotIdx];
    if (!slot) return;
    setActiveSlotIdx(slotIdx);
    if (refVid.current) {
      refVid.current.currentTime = Math.max(0, slot.startSec);
    }
    if (rightVid.current) {
      if (renderedProxyPath) {
        rightVid.current.currentTime = Math.max(0, slot.startSec);
      } else if (slot.mediaType !== "still_photo") {
        rightVid.current.currentTime = Math.max(0, slot.sourceInSec);
      }
    }
  };

  return (
    <div className="rounded-xl border border-studio-marigold bg-studio-panel p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-studio-marigold font-bold">
            Side-by-Side Preview · {refMatch.matchedSlots}/{refMatch.totalSlots} Cuts · {refMatch.uniqueAssetsUsed} Unique Clips
          </div>
          <div className="text-sm font-bold text-white">
            {refMatch.title} <span className="text-slate-400 font-normal">· {refMatch.pacingSummary}</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLoopPreview((v) => !v)}
            title={loopPreview ? "Loop enabled — click for play-once default" : "Play-once default — click to loop preview"}
            className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium ${
              loopPreview
                ? "bg-sky-500/20 border-sky-400/60 text-sky-200"
                : "bg-studio-bg border-studio-border text-slate-300 hover:border-studio-marigold"
            }`}
          >
            ↻ Loop{loopPreview ? " On" : ""}
          </button>
          <button
            disabled={busy || refMatch.slots.length === 0}
            onClick={() => onOpenEditor(activeSlotIdx)}
            className="px-3 py-1.5 rounded-lg bg-studio-marigold text-black font-bold disabled:opacity-40"
          >
            ✎ Open in Editor to Swap / Slip →
          </button>
          {!renderedProxyPath && (
            <button
              disabled={busy || refMatch.slots.length === 0}
              onClick={onRenderProxy}
              className="px-2.5 py-1.5 rounded-lg bg-studio-bg border border-studio-border text-slate-200 hover:border-studio-marigold disabled:opacity-40"
            >
              ▶ Render Smooth Proxy MP4
            </button>
          )}
          <button
            disabled={busy || refMatch.slots.length === 0}
            onClick={onOpenFcp}
            className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/50 text-emerald-200 font-semibold hover:bg-emerald-500/30 disabled:opacity-40"
          >
            🎬 .fcpxml
          </button>
          <button
            onClick={onClose}
            className="px-2.5 py-1.5 rounded-lg bg-studio-bg border border-studio-border text-slate-200 hover:border-studio-marigold"
          >
            Close
          </button>
        </div>
      </div>

      {/* Synchronized 2-Column Side-by-Side Preview: Left Reference | Right Our Matched Edit */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="relative h-[300px] bg-black rounded-lg border border-studio-border flex items-center justify-center overflow-hidden">
          <span className="pointer-events-none absolute top-2 left-2 z-10 px-2 py-0.5 rounded bg-black/80 border border-white/10 text-[10px] font-semibold text-slate-200">
            Reference ({refMatch.title})
          </span>
          <video
            ref={refVid}
            key={refMatch.refVideoPath}
            controls
            autoPlay
            loop={loopPreview}
            playsInline
            onPlay={() => setRefPlaying(true)}
            onPause={() => setRefPlaying(false)}
            onEnded={() => {
              setRefPlaying(false);
              if (rightVid.current && !rightVid.current.paused) rightVid.current.pause();
            }}
            style={turnStyle(refMatch.rotation)}
            className="max-h-[300px] max-w-full object-contain"
            src={resolveMediaUrl(refMatch.refVideoPath)}
          />
        </div>

        <div className="relative h-[300px] bg-black rounded-lg border border-studio-marigold/60 flex items-center justify-center overflow-hidden">
          <span className="pointer-events-none absolute top-2 left-2 z-10 px-2 py-0.5 rounded bg-black/80 border border-studio-marigold/40 text-[10px] font-semibold text-studio-marigold">
            {renderedProxyPath
              ? `Your Rendered Proxy · Slot #${activeSlotIdx + 1}`
              : activeSlot?.unfilled || !activeSlot?.proxyPath
                ? `BLANK SLOT · #${(activeSlot?.slotIndex ?? activeSlotIdx) + 1} (${activeSlot?.roleLabel || "Needs manual / cross-day clip"})`
                : activeSlot
                  ? `Your Matched Cut · #${activeSlot.slotIndex + 1} ${activeSlot.filename} (${activeSlot.sourceInSec.toFixed(1)}–${activeSlot.sourceOutSec.toFixed(1)}s)`
                  : "Your Matched Cut"}
          </span>
          {renderedProxyPath ? (
            <video
              ref={rightVid}
              key={renderedProxyPath}
              muted
              loop={loopPreview}
              playsInline
              className="max-h-[300px] max-w-full object-contain"
              src={resolveMediaUrl(renderedProxyPath)}
            />
          ) : activeSlot?.unfilled || !activeSlot?.proxyPath ? (
            <div className="p-6 text-center space-y-1.5 max-w-xs">
              <div className="text-xs font-bold uppercase tracking-wider text-violet-300">Blank Slot (Honest Gap)</div>
              <div className="text-[11px] text-slate-300">
                {activeSlot?.whyLeftBlank || activeSlot?.reason || "No genuine match in this day's footage — swap in Editor."}
              </div>
            </div>
          ) : activeSlot?.mediaType === "still_photo" ? (
            <img
              key={activeSlot.proxyPath}
              src={resolveMediaUrl(activeSlot.proxyPath)}
              alt={activeSlot.filename}
              className="max-h-[300px] max-w-full object-contain"
            />
          ) : activeSlot ? (
            <video
              ref={rightVid}
              key={`${activeSlot.slotIndex}_${activeSlot.proxyPath}`}
              muted
              playsInline
              onLoadedMetadata={(e) => {
                e.currentTarget.currentTime = Math.max(0, activeSlot.sourceInSec);
                if (refPlaying) void e.currentTarget.play().catch(() => {});
              }}
              className="max-h-[300px] max-w-full object-contain"
              src={resolveMediaUrl(activeSlot.proxyPath)}
            />
          ) : (
            <div className="text-xs text-slate-400">No matched clip for this slot.</div>
          )}
        </div>
      </div>

      {/* Horizontal row of all used clips — click to seek preview, checkbox or right-click to Flag to Change */}
      <div className="space-y-1.5 pt-1 border-t border-studio-border">
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300 flex-wrap">
          <span className="font-semibold">
            All {refMatch.slots.length} Clips Used (Click to Seek · Check or Right-Click to Flag to Change in Editor)
          </span>
          <div className="flex items-center gap-2">
            {flaggedSlots.length > 0 && (
              <span className="px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/50 text-rose-200 text-[10px] font-bold">
                ⚑ {flaggedSlots.length} Flagged to Change
              </span>
            )}
            <span className="text-slate-400 font-mono">{refMatch.fitScore}% AI Fit</span>
          </div>
        </div>
        <div className="flex items-stretch gap-1.5 overflow-x-auto pb-1">
          {refMatch.slots.map((s) => {
            const isBlank = Boolean(s.unfilled || !s.proxyPath);
            const isStill = s.mediaType === "still_photo";
            const isActive = s.slotIndex === activeSlotIdx;
            const isFlagged = flaggedSet.has(s.slotIndex) || isBlank;
            const frameUrl = !isBlank
              ? `/api/frame?path=${encodeURIComponent(s.keyframePath || s.proxyPath)}&t=${
                  s.keyframePath || isStill ? "0.00" : (s.sourceInSec + s.durationSec * 0.5).toFixed(2)
                }`
              : "";
            return (
              <div
                key={s.slotIndex}
                onClick={() => jumpToSlot(s.slotIndex)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onToggleFlag(s.slotIndex);
                }}
                title={`Slot #${s.slotIndex + 1} (${s.durationSec.toFixed(2)}s) · ${isBlank ? "BLANK SLOT" : s.filename} — Click to seek preview · Right-click or check box to flag for replacement in Editor`}
                className={`shrink-0 w-[108px] text-left rounded-lg border p-1 space-y-1 transition-colors cursor-pointer select-none ${
                  isFlagged
                    ? isActive
                      ? "border-rose-400 ring-2 ring-rose-400/70 bg-rose-500/25"
                      : "border-rose-500/80 bg-rose-500/15"
                    : isActive
                      ? "border-studio-marigold ring-1 ring-studio-marigold/60 bg-studio-marigold/15"
                      : "border-studio-border hover:border-slate-400 bg-studio-bg/90"
                }`}
              >
                <div className="relative h-14 w-full bg-black rounded overflow-hidden">
                  {isBlank ? (
                    <div className="w-full h-full bg-violet-950/60 flex items-center justify-center text-[9px] font-bold text-violet-200">
                      BLANK
                    </div>
                  ) : (
                    <img alt={s.filename} loading="lazy" src={frameUrl} className="w-full h-full object-cover" />
                  )}
                  <span className="absolute top-0.5 left-0.5 px-1 rounded bg-black/80 text-[9px] font-bold text-white">
                    #{s.slotIndex + 1}
                  </span>
                  <label
                    onClick={(e) => e.stopPropagation()}
                    title="Flag this clip to replace in Editor"
                    className="absolute top-0.5 right-0.5 flex items-center gap-0.5 px-1 py-0.5 rounded bg-black/80 hover:bg-black cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={isFlagged}
                      onChange={() => onToggleFlag(s.slotIndex)}
                      className="w-2.5 h-2.5 accent-rose-500 cursor-pointer"
                    />
                  </label>
                  {isFlagged && (
                    <span className="absolute bottom-0.5 left-0.5 px-1 rounded bg-rose-600 text-[8px] font-bold text-white">
                      CHANGE
                    </span>
                  )}
                  <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-black/80 text-[8px] font-mono text-slate-200">
                    {s.durationSec.toFixed(1)}s
                  </span>
                </div>
                <div className="text-[9px] font-mono text-slate-100 truncate">{s.filename}</div>
                <div className="text-[8px] text-slate-400 truncate">
                  {isStill ? "Still" : `${s.sourceInSec.toFixed(1)}–${s.sourceOutSec.toFixed(1)}s`}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function SyncCompare({ item, onClose }: { item: RenderedItem; onClose: () => void }) {
  const left = useRef<HTMLVideoElement>(null);
  const right = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let raf = 0;
    const sync = () => {
      const a = left.current, b = right.current;
      if (a && b && !a.seeking && !b.seeking && Math.abs(a.currentTime - b.currentTime) > 1 / 24) a.currentTime = b.currentTime;
      raf = requestAnimationFrame(sync);
    };
    sync();
    return () => cancelAnimationFrame(raf);
  }, [item]);
  return (
    <div className="rounded-xl border border-studio-marigold bg-studio-panel p-4 space-y-3">
      <div className="flex items-center justify-between">
        <strong className="text-studio-marigold text-sm">Side-by-Side Reference Sync · {item.title}</strong>
        <button onClick={onClose} className="px-2.5 py-1 rounded bg-studio-bg border border-studio-border">Close</button>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div style={{ position: "relative", height: 420, overflow: "hidden" }} className="relative bg-black rounded flex items-center justify-center">
          <video ref={left} muted style={turnStyle(item.rotation)} className="max-h-[420px] object-contain" src={resolveMediaUrl(item.video!)} />
        </div>
        <div style={{ position: "relative", height: 420, overflow: "hidden" }} className="relative bg-black rounded flex items-center justify-center">
          <video ref={right} controls autoPlay className="max-h-[420px] object-contain" src={resolveMediaUrl(item.proxyMp4Path)}
            onPlay={() => { if (left.current && right.current) { left.current.currentTime = right.current.currentTime; void left.current.play(); } }}
            onPause={() => left.current?.pause()}
            onSeeking={() => { if (left.current && right.current) left.current.currentTime = right.current.currentTime; }} />
        </div>
      </div>
    </div>
  );
}

export function BatchFactoryWorkspace() {
  const defaultBin = useStudioStore((s) => deriveBinDir(s.project));
  const activeTab = useStudioStore((s) => s.activeTab);
  const mainRef = useRef<HTMLElement>(null);
  const previewAnchorRef = useRef<HTMLDivElement>(null);
  const [days, setDays] = useState<DayInfo[]>([]);
  const [dir, setDir] = useState("");
  const [board, setBoard] = useState<DayDiscoveryBoard | null>(null);
  const [framingMode, setFramingMode] = useState<"auto_ref" | "cinema_5_4" | "cinema_4_3" | "full_9_16">("auto_ref");
  const [hookText, setHookText] = useState("");
  const [inspectRefId, setInspectRefId] = useState<string | null>(null);
  const [previewRefId, setPreviewRefId] = useState<string | null>(null);
  const [previewYapId, setPreviewYapId] = useState<string | null>(null);
  const [flaggedSlotsByRef, setFlaggedSlotsByRef] = useState<Record<string, number[]>>({});
  const toggleFlagSlot = (refId: string, slotIdx: number) => {
    setFlaggedSlotsByRef((prev) => {
      const cur = new Set(prev[refId] ?? []);
      if (cur.has(slotIdx)) cur.delete(slotIdx);
      else cur.add(slotIdx);
      return { ...prev, [refId]: Array.from(cur).sort((a, b) => a - b) };
    });
  };
  const [storyDrafts, setStoryDrafts] = useState<Record<string, { sec: number; script: string; feedback: string; saved?: string }>>({});
  const [showLedger, setShowLedger] = useState(false);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [fcpToast, setFcpToast] = useState<{ title: string; fcpxmlPath: string; openedInFcp: boolean } | null>(null);
  const [renders, setRenders] = useState<RenderedItem[]>(() => JSON.parse(sessionStorage.getItem(QUEUE_KEY) ?? "[]"));
  const [compare, setCompare] = useState<RenderedItem | null>(null);

  const saveRenders = (next: RenderedItem[]) => {
    sessionStorage.setItem(QUEUE_KEY, JSON.stringify(next));
    setRenders(next);
  };

  const stopAllMedia = () => {
    const root = mainRef.current;
    if (root) {
      root.querySelectorAll("video, audio").forEach((el) => {
        try {
          (el as HTMLMediaElement).pause();
        } catch {
          // ignore
        }
      });
    }
    setPreviewRefId(null);
    setCompare(null);
    setPreviewYapId(null);
  };

  // Stop any playing Batch Factory preview audio immediately when leaving the tab
  useEffect(() => {
    if (activeTab !== "batch") {
      stopAllMedia();
    }
  }, [activeTab]);

  const openPreview = (refId: string) => {
    setPreviewRefId(refId);
    requestAnimationFrame(() => {
      previewAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };
  useEffect(() => {
    if (!previewRefId && !compare) return;
    const id = requestAnimationFrame(() => {
      previewAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return () => cancelAnimationFrame(id);
  }, [previewRefId, compare]);

  async function loadBoard(d: string) {
    if (!d) return;
    setErr(""); setBusy("Matching clips & transcripts against all 20 Vault References…");
    try {
      const { board: b } = await api<{ board: DayDiscoveryBoard }>(`/api/discover-day?dir=${encodeURIComponent(d)}`);
      setBoard(b);
    } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  }

  useEffect(() => {
    api<{ days: DayInfo[] }>("/api/hrp-days").then(({ days: list }) => {
      setDays(list);
      const init = list.find((d) => d.path === defaultBin && d.indexed)?.path || list.find((d) => d.indexed)?.path || list[0]?.path || "";
      setDir(init);
      if (init) void loadBoard(init);
    }).catch((e) => setErr(e.message));
  }, []);

  async function runRender(payload: Record<string, unknown>, label: string) {
    setErr(""); setBusy(`Compiling & fast-rendering ${label}…`);
    try {
      const { jobs } = await api<{ jobs: any[] }>("/api/discover-day/render", { dir, ...payload });
      const doneItems: RenderedItem[] = [];
      for (const j of jobs) {
        for (;;) {
          await new Promise((r) => setTimeout(r, 800));
          const { job } = await api<{ job: any }>(`/api/jobs/${j.jobId}`);
          if (job.status === "error" || job.status === "cancelled") throw new Error(job.error || "Render error");
          if (job.status === "done") {
            if (job.outputPath) doneItems.push({ jobId: j.jobId, projectId: j.projectId, title: j.title, bucket: j.bucket, proxyMp4Path: job.outputPath, status: "pending", video: j.refVideoPath, rotation: j.rotation });
            break;
          }
          setBusy(`Rendering ${j.title} · ${job.pct ?? 0}%…`);
        }
      }
      if (doneItems.length) {
        saveRenders([...doneItems, ...renders]);
        if (doneItems[0].video) setCompare(doneItems[0]);
        void useStudioStore.getState().refreshProjects();
      }
    } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  }

  async function openInEditor(payload: Record<string, unknown>, label: string, selectSlotIndex?: number) {
    stopAllMedia();
    setErr("");
    setBusy(`Opening ${label} in Editor…`);
    try {
      const res = await api<{ projectId: string }>("/api/discover-day/open-in-editor", { dir, ...payload });
      const st = useStudioStore.getState();
      await st.refreshProjects();
      await st.loadProject(res.projectId);
      if (typeof selectSlotIndex === "number") {
        const slotId = `slot_${selectSlotIndex + 1}`;
        st.selectItem(slotId);
        const loaded = useStudioStore.getState().project;
        const v1 = loaded?.tracks.find((t) => t.id === "V1_MAIN");
        const found = v1?.items.find((it) => it.id === slotId);
        if (found) st.setCurrentFrame(found.startFrame);
      }
      st.setActiveTab("editor");
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function exportToFcp(payload: Record<string, unknown>, label: string) {
    setErr("");
    setFcpToast(null);
    setBusy(`Exporting FCPXML v1.10 & opening ${label} in Final Cut Pro…`);
    try {
      const res = await api<{ fcpxmlPath: string; openedInFcp: boolean; title: string }>("/api/discover-day/export-fcpxml", {
        dir,
        openInFcp: true,
        ...payload,
      });
      setFcpToast({ title: res.title || label, fcpxmlPath: res.fcpxmlPath, openedInFcp: Boolean(res.openedInFcp) });
      void useStudioStore.getState().refreshProjects();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function scanFolder(force = false) {
    setErr(""); setBusy("Running 100% local M1 scan (30fps atoms, Apple Vision faces, 1-load Whisper, 5 Dailies — 0 AI tokens)…");
    try {
      const { jobId } = await api<{ jobId: string }>("/api/discover-day/index", { dir, force });
      for (;;) {
        await new Promise((r) => setTimeout(r, 1200));
        const { job } = await api<{ job: any }>(`/api/jobs/${jobId}`);
        if (job.status === "error" || job.status === "cancelled") throw new Error(job.error || "Scan failed");
        if (job.status === "done") break;
        setBusy(`${job.stage || "Scanning"} (${job.pct ?? 0}%)…`);
      }
      await loadBoard(dir);
    } catch (e: any) { setErr(e.message); setBusy(""); }
  }

  const aiReadyRefs = (board?.referenceMatches ?? []).filter((r) => r.aiCastReady);
  const otherVaultRefs = (board?.referenceMatches ?? []).filter((r) => !r.aiCastReady);
  const previewRef = previewRefId ? (board?.referenceMatches.find((r) => r.refId === previewRefId) ?? null) : null;
  const aiRankedYaps = (board?.minedYaps ?? []).filter((y) => typeof y.aiRank === "number");
  const shownRefs = aiReadyRefs;
  const emergentPkgs = board?.storyPackages.filter((p) => p.kind === "emergent_story") ?? [];
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const hr = (board?.handoffReport ?? null) as Record<string, any> | null;
  const hrChecks = (hr?.checks ?? {}) as Record<string, boolean>;
  const hrWhisper = (hr?.whisper ?? {}) as Record<string, any>;
  const hrStatus = String(hr?.status || "");
  const fmtTok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

  return (
    <main ref={mainRef} className="flex-1 min-w-0 overflow-auto bg-studio-bg text-slate-100 text-xs p-5 space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-studio-border bg-studio-panel p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-studio-marigold font-bold">Day Discovery & Producer Board</div>
            <div className="text-slate-400">Phase 1 runs 100% locally on Apple Silicon (0 AI tokens). Phase 2 AI Day Audit is tracked below.</div>
          </div>
          <select value={dir} disabled={!!busy} onChange={(e) => { setDir(e.target.value); void loadBoard(e.target.value); }}
            className="bg-studio-bg border border-studio-marigold/60 rounded-lg px-3 py-2 text-sm font-semibold">
            {days.map((d) => <option key={d.path} value={d.path}>{d.name} ({d.clipCount} clips{d.indexed ? " · Indexed" : " · Needs Scan"})</option>)}
          </select>
          <button disabled={!dir || !!busy} onClick={() => scanFolder(Boolean(board?.indexed))} className="px-3 py-2 rounded-lg bg-studio-bg border border-studio-border hover:border-studio-marigold">
            {board?.indexed ? "↻ Re-Scan Local M1 (0 Tokens)" : "⚡ Scan Local M1 (0 Tokens)"}
          </button>
        </div>
        {board?.indexed && (
          <div className="flex flex-wrap gap-2 items-center">
            <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">{board.cleanSubShotCount} Scenic Atoms</span>
            {board.stillCount > 0 && (
              <span className="px-2.5 py-1 rounded-full bg-violet-500/15 text-violet-300 border border-violet-500/30">{board.stillCount} Stills</span>
            )}
            <span className="px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">{aiReadyRefs.length} AI-Cast Refs</span>
            <span className="px-2.5 py-1 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30">{aiRankedYaps.length} AI Yaps</span>
            <button
              type="button"
              onClick={() => setShowLedger((v) => !v)}
              className="px-2.5 py-1 rounded-full bg-slate-800 text-slate-200 border border-studio-border hover:border-studio-marigold font-mono text-[11px]"
            >
              AI Spend: {fmtTok(board.tokenLedger.totalInputTokens)} in / {fmtTok(board.tokenLedger.totalOutputTokens)} out ({board.tokenLedger.entries.length})
            </button>
          </div>
        )}
      </header>

      {board?.indexed && (
        <div className="rounded-xl border border-studio-border bg-studio-panel/80 px-4 py-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold uppercase tracking-wider text-slate-300">Phase 1 Local M1 Prep (0 AI Tokens):</span>
              <span className="px-2 py-0.5 rounded bg-studio-bg border border-studio-border text-slate-200">
                Locked {board.atomStats.lockedLiving} · Walk-Thru {board.atomStats.walkThroughStatic} · Forward {board.atomStats.forwardWalk} · Mid-Pan {board.atomStats.midPan} · Silent Human {board.atomStats.silentHuman} · Voice {board.atomStats.talkingBites}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {hr && (
                <>
                  <span className={`px-2 py-0.5 rounded font-bold border ${hrStatus === "PASS" ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40" : hrStatus === "FAIL" ? "bg-rose-500/15 text-rose-300 border-rose-500/40" : "bg-amber-500/15 text-amber-300 border-amber-500/40"}`}>
                    Handoff: {hrStatus || "READY"}
                  </span>
                  <span className={`px-2 py-0.5 rounded border ${hrChecks.whisperOk ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30" : "bg-rose-500/10 text-rose-300 border-rose-500/30"}`}>
                    Whisper: {hrWhisper.totalWithTranscripts ?? 0} clips
                  </span>
                  <span className={`px-2 py-0.5 rounded border ${hrChecks.faceDetectorOk ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30" : "bg-amber-500/10 text-amber-300 border-amber-500/30"}`}>
                    Faces: {String(hr.faceDetector || "n/a")}
                  </span>
                  <span className={`px-2 py-0.5 rounded border ${hrChecks.zeroPanLeakInLocked !== false ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30" : "bg-rose-500/10 text-rose-300 border-rose-500/30"}`}>
                    Pan Leaks: {Number(hr.lockedPanLeakCount ?? 0)}
                  </span>
                  <span className={`px-2 py-0.5 rounded border ${hr.dailiesBuilt ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30" : "bg-slate-800 text-slate-400 border-studio-border"}`}>
                    5 Dailies: {hr.dailiesBuilt ? "Built" : "Pending"}
                  </span>
                </>
              )}
            </div>
          </div>
          {Array.isArray(hr?.warnings) && hr.warnings.length > 0 && (
            <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded px-2.5 py-1.5">
              {hr.warnings.join(" · ")}
            </div>
          )}
          {showLedger && (
            <div className="border-t border-studio-border pt-2 space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                Compute &amp; AI Token Ledger ({board.tokenLedger.localPrepRuns} local M1 runs · {fmtTok(board.tokenLedger.totalInputTokens)} in / {fmtTok(board.tokenLedger.totalOutputTokens)} out)
              </div>
              {board.tokenLedger.entries.length === 0 ? (
                <div className="text-slate-500 text-[11px]">No runs logged yet. Local M1 scans log 0 AI tokens; Antigravity Day Audits log their exact/estimated spend here.</div>
              ) : (
                <div className="max-h-40 overflow-auto space-y-1 font-mono text-[11px]">
                  {[...board.tokenLedger.entries].reverse().map((e) => (
                    <div key={e.id} className="flex flex-wrap justify-between gap-2 bg-studio-bg/70 px-2 py-1 rounded">
                      <span className="text-slate-400">{new Date(e.timestamp).toLocaleTimeString()}</span>
                      <span className="text-studio-marigold">{e.phase}</span>
                      <span className="text-slate-300">{e.provider} · {e.model}</span>
                      <span className={e.inputTokens === 0 && e.outputTokens === 0 ? "text-emerald-300" : "text-sky-300"}>
                        {e.inputTokens === 0 && e.outputTokens === 0 ? "0 tokens (local)" : `${fmtTok(e.inputTokens)} in / ${fmtTok(e.outputTokens)} out${e.estimated ? " ~est" : ""}`}
                      </span>
                      <span className="text-slate-400 truncate max-w-xs">{e.summary}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {board?.indexed && (
        <DayMemoryPanel
          dir={dir}
          dayFolder={board.dayFolder}
          dayMemory={board.dayMemory}
          chronologicalStrip={board.chronologicalStrip}
          onSaved={(nextMemory) => setBoard((prev) => (prev ? { ...prev, dayMemory: nextMemory } : prev))}
          onError={setErr}
        />
      )}

      {busy && <div className="rounded-lg border border-studio-marigold/50 bg-studio-marigold/10 px-4 py-2.5 text-studio-marigold font-semibold">⚡ {busy}</div>}
      {err && <div className="rounded-lg border border-rose-500/50 bg-rose-500/10 px-4 py-2.5 text-rose-300">{err}</div>}
      {fcpToast && (
        <div className="rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-4 py-2.5 text-emerald-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong>🎬 {fcpToast.openedInFcp ? "Opened in Final Cut Pro" : "Exported FCPXML v1.10"}:</strong>{" "}
            <span className="font-mono text-[11px]">{fcpToast.fcpxmlPath}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void api("/api/system/reveal", { path: fcpToast.fcpxmlPath, action: "reveal" })}
              className="px-2.5 py-1 rounded bg-studio-bg border border-emerald-500/40 text-emerald-200 hover:border-emerald-300"
            >
              Reveal in Finder
            </button>
            <button
              type="button"
              onClick={() => setFcpToast(null)}
              className="px-2 py-1 rounded bg-studio-bg border border-studio-border text-slate-300"
            >
              ✕
            </button>
          </div>
        </div>
      )}
      <div ref={previewAnchorRef} className="scroll-mt-4" />
      {previewRef && (
        <ReferencePreviewModal
          refMatch={previewRef}
          renderedProxyPath={
            renders.find((r) => r.video === previewRef.refVideoPath || r.title.includes(previewRef.title))?.proxyMp4Path
          }
          flaggedSlots={flaggedSlotsByRef[previewRef.refId] ?? []}
          onToggleFlag={(slotIdx) => toggleFlagSlot(previewRef.refId, slotIdx)}
          busy={!!busy}
          onClose={() => setPreviewRefId(null)}
          onOpenEditor={(slotIdx) => {
            const target = previewRef;
            const flagged = flaggedSlotsByRef[target.refId] ?? [];
            const startSlot = flagged.length > 0 ? flagged[0] : slotIdx;
            void openInEditor(
              {
                kind: "reference",
                refId: target.refId,
                framingMode,
                hookText,
                flaggedSlotIndices: flagged,
                blankTemplate: !target.aiCastReady,
              },
              target.title,
              startSlot
            );
          }}
          onRenderProxy={() => {
            const target = previewRef;
            void runRender({ kind: "reference", refId: target.refId, framingMode, hookText, allowManualTemplate: !target.aiCastReady }, target.title);
          }}
          onOpenFcp={() => {
            const target = previewRef;
            void exportToFcp({ kind: "reference", refId: target.refId, framingMode, hookText, allowManualTemplate: !target.aiCastReady }, target.title);
          }}
        />
      )}
      {compare?.video && <SyncCompare item={compare} onClose={() => setCompare(null)} />}

      {renders.length > 0 && (
        <BatchReviewQueue items={renders}
          onApprove={(p) => saveRenders(renders.map((r) => (r.proxyMp4Path === p ? { ...r, status: "approved" } : r)))}
          onDiscard={(p) => saveRenders(renders.filter((r) => r.proxyMp4Path !== p))}
          onReview={(p) => { const f = renders.find((r) => r.proxyMp4Path === p); if (f?.video) setCompare(f); }}
          onMarkup={(id) => { stopAllMedia(); const st = useStudioStore.getState(); void st.loadProject(id); st.setActiveTab("editor"); }} />
      )}

      {board && !board.indexed && (
        <div className="rounded-xl border border-studio-border bg-studio-panel p-8 text-center space-y-3">
          <div className="text-sm font-semibold">{board.dayName} ({board.rawClipCount} clips) is not indexed yet.</div>
          <button disabled={!!busy} onClick={() => scanFolder(false)} className="px-4 py-2 rounded-lg bg-studio-marigold text-black font-bold">⚡ Scan & Index {board.dayName}</button>
        </div>
      )}

      {board?.indexed && !board.dayAudit && (
        <div className="rounded-xl border border-amber-500/40 bg-studio-panel p-6 space-y-3">
          <div className="text-[10px] uppercase tracking-wider text-amber-300 font-bold">
            Phase 1 Complete · Awaiting Phase 2 Multimodal AI Audit
          </div>
          <div className="text-sm font-bold text-white">
            Nothing shown yet for {board.dayName} (blind-JS guesses disabled)
          </div>
          <p className="text-slate-300 max-w-2xl leading-relaxed">
            Local M1 prep built the compact AI-handoff Dailies and transcripts at 0 AI tokens. Batch Factory stays clean until AI audits those Dailies against your stored Reference Blueprints and commits verified casts, Yaps, and emergent stories via <code className="text-studio-marigold">studio_commit_day_audit</code>.
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                const prompt = `Audit ${board.dayName} in Video Studio using its Phase 1 Dailies and stored Reference Blueprints, explain why each clip was chosen, and commit via studio_commit_day_audit.`;
                void navigator.clipboard?.writeText(prompt);
                setCopiedPrompt(true);
                setTimeout(() => setCopiedPrompt(false), 2000);
              }}
              className="px-3.5 py-2 rounded-lg bg-studio-marigold text-black font-semibold"
            >
              {copiedPrompt ? "✓ Copied Audit Prompt for Chat" : `Copy AI Audit Prompt for ${board.dayName}`}
            </button>
          </div>
          <ReferenceCatalogSection
            refs={board.referenceMatches}
            dayName={board.dayName}
            busy={!!busy}
            onPreview={(refId) => openPreview(refId)}
            onOpenBlankTemplate={(ref) =>
              void openInEditor(
                {
                  kind: "reference",
                  refId: ref.refId,
                  framingMode,
                  hookText,
                  blankTemplate: true,
                },
                `${ref.title} (Blank Template)`,
                0
              )
            }
          />
        </div>
      )}

      {board?.indexed && board.dayAudit && (
        <>
          {/* 1. AI-AUDITED & CAST REFERENCE MATCHES ONLY (ZERO BLIND-JS CARDS) */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold">1. AI-Cast Reference Reels ({aiReadyRefs.length} Verified Against Stored Blueprints)</h3>
                <p className="text-slate-400">Only references explicitly cast by AI from {board.dayName}&apos;s Dailies appear here — click &ldquo;Preview All Cuts&rdquo; or &ldquo;Slots&rdquo; to inspect why every clip was chosen.</p>
              </div>
              <div className="flex gap-2">
                {aiReadyRefs.length >= 2 && (
                  <button disabled={!!busy} onClick={async () => { for (const r of aiReadyRefs.slice(0, 3)) await runRender({ kind: "reference", refId: r.refId, framingMode, gradeMode: "none", hookText }, r.title); }}
                    className="px-3 py-1.5 rounded-lg bg-studio-marigold text-black font-semibold">⚡ Render Top {Math.min(3, aiReadyRefs.length)} AI-Cast Matches</button>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-studio-border bg-studio-panel p-2.5">
              <label className="flex items-center gap-1.5 text-slate-300">
                Framing:
                <select value={framingMode} onChange={(e) => setFramingMode(e.target.value as any)} className="bg-studio-bg border border-studio-border rounded px-2 py-1 text-white">
                  <option value="auto_ref">Match Reference (Letterbox + Focal Crop)</option>
                  <option value="cinema_5_4">Force Cinema 5:4 Black Bars</option>
                  <option value="cinema_4_3">Force Cinema 4:3 Black Bars</option>
                  <option value="full_9_16">Full-Bleed 9:16 Vertical</option>
                </select>
              </label>
              <span className="px-2.5 py-1 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[11px] font-medium">
                Proxies: Raw Ungraded Rec.709 Locked (Grade/FX on Final 1080p Only)
              </span>
              <label className="flex items-center gap-1.5 text-slate-300 flex-1 min-w-[220px]">
                Optional Intro Hook:
                <input value={hookText} onChange={(e) => setHookText(e.target.value)} placeholder="Empty = off (or Word 1 | Word 2)" className="flex-1 bg-studio-bg border border-studio-border rounded px-2 py-1 text-white" />
              </label>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {shownRefs.map((ref: DiscoveredRefMatch) => (
                <div key={ref.refId} className="rounded-xl border border-studio-border bg-studio-panel p-3.5 space-y-3 flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="flex justify-between gap-2 items-start">
                      <div>
                        <div className="font-semibold text-sm">{ref.title}</div>
                        <div className="text-[11px] text-slate-400">{ref.pacingSummary}</div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span
                          className={`px-2 py-0.5 rounded border font-bold ${
                            ref.partialCast
                              ? "bg-violet-500/20 text-violet-200 border-violet-400/50"
                              : ref.fitBadge === "NEEDS_STAGE_B"
                                ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
                                : "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                          }`}
                        >
                          {ref.partialCast
                            ? `Partial · ${ref.filledSlots ?? ref.matchedSlots}/${ref.totalSlots} AI · ${ref.blankSlots ?? 0} Blank`
                            : ref.stageBVerified
                              ? `${ref.fitScore}% AI Fit · ${ref.matchedSlots}/${ref.totalSlots}`
                              : `~${ref.fitScore}% Pacing · ${ref.matchedSlots}/${ref.totalSlots}`}
                        </span>
                        {ref.criticReviewed && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-400/40 text-sky-200 text-[9px] font-semibold">
                            ✓ Critic + Paired Ref
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 overflow-x-auto">
                      <Thumb
                        p={ref.refVideoPath}
                        t={0.5}
                        rot={ref.rotation}
                        badge="REF"
                        onClick={() => openPreview(ref.refId)}
                      />
                      <span className="text-slate-500">→</span>
                      {ref.sampleThumbs.map((t, k) => (
                        <Thumb
                          key={k}
                          p={t.path}
                          t={t.sec}
                          badge={t.mediaType === "still_photo" ? "IMG" : undefined}
                        />
                      ))}
                    </div>
                    {inspectRefId === ref.refId && (
                      <div className="max-h-96 overflow-auto border-t border-studio-border pt-2 space-y-2 text-[11px] text-slate-300">
                        {ref.aiReason && (
                          <div className="text-[10px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded px-2 py-1">
                            {ref.aiReason}
                          </div>
                        )}
                        {ref.slots.map((s) => (
                          <SlotGlassBoxRow
                            key={s.slotIndex}
                            dayFolder={dir}
                            refId={ref.refId}
                            refVideoPath={ref.refVideoPath}
                            refRotation={ref.rotation}
                            slot={s}
                            onSaved={() => void loadBoard(dir)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <button
                        onClick={() => setPreviewRefId(previewRefId === ref.refId ? null : ref.refId)}
                        className="px-2.5 py-2 rounded-lg bg-studio-bg border border-studio-border text-slate-200 font-semibold hover:border-studio-marigold"
                      >
                        ▶ Preview ({ref.totalSlots})
                      </button>
                      <button
                        onClick={() => setInspectRefId(inspectRefId === ref.refId ? null : ref.refId)}
                        className="px-2 py-2 rounded-lg bg-studio-bg border border-studio-border text-slate-300 hover:border-studio-marigold"
                        title="Inspect AI rationale for each slot"
                      >
                        Slots
                      </button>
                      <button
                        disabled={!!busy || !ref.aiCastReady}
                        onClick={() => openInEditor({ kind: "reference", refId: ref.refId, framingMode, hookText }, ref.title, 0)}
                        className="flex-1 py-2 rounded-lg bg-studio-marigold text-black font-bold disabled:opacity-40"
                      >
                        ✎ Open in Editor →
                      </button>
                      <button
                        disabled={!!busy || !ref.aiCastReady}
                        title="Optional: export directly as FCPXML v1.10"
                        onClick={() => exportToFcp({ kind: "reference", refId: ref.refId, framingMode, hookText }, ref.title)}
                        className="px-2.5 py-2 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 font-semibold hover:bg-emerald-500/25 disabled:opacity-40"
                      >
                        FCP
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <ReferenceCatalogSection
              refs={otherVaultRefs}
              dayName={board.dayName}
              busy={!!busy}
              onPreview={(refId) => openPreview(refId)}
              onOpenBlankTemplate={(ref) =>
                void openInEditor(
                  {
                    kind: "reference",
                    refId: ref.refId,
                    framingMode,
                    hookText,
                    blankTemplate: true,
                  },
                  `${ref.title} (Blank Template)`,
                  0
                )
              }
            />
          </section>

          {/* 2. AI-CURATED YAPPING SHORTS */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold">2. AI-Curated &quot;Yapping&quot; Shorts ({aiRankedYaps.length} Ranked From Transcripts)</h3>
                <p className="text-slate-400">Only spoken takes audited and ranked by AI appear here, with selection rationale.</p>
              </div>
              {aiRankedYaps.length > 1 && (
                <button disabled={!!busy} onClick={async () => { for (const y of aiRankedYaps) await runRender({ kind: "yap", yapId: y.yapId }, y.hookLine); }}
                  className="px-3 py-1.5 rounded-lg bg-sky-400 text-black font-semibold">⚡ Render All {aiRankedYaps.length} Shorts</button>
              )}
            </div>
            {aiRankedYaps.length === 0 ? (
              <div className="rounded-lg border border-studio-border bg-studio-panel p-4 text-slate-400">No AI-ranked Yap shorts selected for this day.</div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {aiRankedYaps.map((y: DiscoveredYap) => (
                  <div key={y.yapId} className="rounded-xl border border-studio-border bg-studio-panel p-3.5 space-y-2.5 flex flex-col justify-between">
                    <div className="space-y-1.5">
                      <div className="flex justify-between gap-2">
                        <strong className="text-sm text-white">#{y.aiRank} · &ldquo;{y.hookLine}&rdquo;</strong>
                        <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 font-mono shrink-0">
                          {y.rawDurationSec}s → {y.tightenedDurationSec}s
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400">{y.filename} · cut {y.cutDeadAirSec}s dead air{y.windContaminated ? " · 48kHz wind isolation" : ""}</div>
                      {y.aiReason && <div className="text-[11px] text-emerald-300">{y.aiReason}</div>}
                      <div className="max-h-20 overflow-auto text-[11px] leading-relaxed text-slate-300 bg-studio-bg/70 p-2 rounded">
                        {y.previewWords.map((w, k) => (
                          <span key={k} className={w.removed ? "line-through text-rose-400/80 " : ""}>{w.word} </span>
                        ))}
                      </div>
                      {previewYapId === y.yapId && (
                        <div className="rounded-lg overflow-hidden bg-black border border-sky-500/40 flex items-center justify-center">
                          <video
                            key={`${y.yapId}_${y.inSec}`}
                            controls
                            autoPlay
                            playsInline
                            className="max-h-64 max-w-full object-contain"
                            src={resolveMediaUrl(y.proxyPath)}
                            onLoadedMetadata={(e) => {
                              e.currentTarget.currentTime = Math.max(0, y.inSec);
                            }}
                          />
                        </div>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setPreviewYapId(previewYapId === y.yapId ? null : y.yapId)}
                        className="px-2.5 py-2 rounded-lg bg-studio-bg border border-studio-border text-slate-200 font-semibold hover:border-sky-400"
                      >
                        {previewYapId === y.yapId ? "■ Hide" : "▶ Play"}
                      </button>
                      <button disabled={!!busy} onClick={() => openInEditor({ kind: "yap", yapId: y.yapId }, y.hookLine)}
                        className="flex-1 py-2 rounded-lg bg-studio-marigold text-black font-bold disabled:opacity-40">✎ Open in Editor →</button>
                      <button
                        disabled={!!busy}
                        onClick={() => exportToFcp({ kind: "yap", yapId: y.yapId }, y.hookLine)}
                        className="px-3 py-2 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 font-semibold hover:bg-emerald-500/25 disabled:opacity-40"
                      >
                        FCP
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 3. DAY RECAP & EMERGENT STANDALONE VIDEOS */}
          <section className="space-y-3">
            <h3 className="text-sm font-bold">3. AI-Discovered Day Recap &amp; Emergent Standalone Videos ({board.dayName})</h3>
            {board.dayAudit && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                    1-Pass AI Day Audit · {board.dayAudit.auditedByModel}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {board.dayAudit.emergentStories.length} emergent stories discovered
                  </span>
                </div>
                <div className="text-slate-100 text-xs">{board.dayAudit.daySummary}</div>
                {board.dayAudit.keyMoments.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {board.dayAudit.keyMoments.map((m, idx) => (
                      <span key={idx} className="px-2 py-0.5 rounded bg-studio-bg/80 border border-studio-border text-[11px] text-slate-300">
                        {m}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {emergentPkgs.length > 0 && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {emergentPkgs.map((pkg) => {
                  const auditStory = board.dayAudit?.emergentStories.find((s) => s.conceptId === pkg.storyId);
                  const draft = storyDrafts[pkg.storyId] ?? {
                    sec: pkg.estimatedSec,
                    script: pkg.variations[0]?.scriptText || "",
                    feedback: auditStory?.userFeedback || "",
                  };
                  const setDraft = (patch: Partial<typeof draft>) =>
                    setStoryDrafts((prev) => ({ ...prev, [pkg.storyId]: { ...draft, ...patch, saved: undefined } }));
                  return (
                    <div key={pkg.storyId} className="rounded-xl border border-studio-border bg-studio-panel p-4 space-y-3 flex flex-col justify-between">
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="px-2 py-0.5 rounded bg-studio-marigold/20 text-studio-marigold font-bold text-[10px]">
                            {pkg.badge}{pkg.formatHint ? ` · ${pkg.formatHint.replace(/_/g, " ")}` : ""}
                          </span>
                          <div className="flex items-center gap-1">
                            {[60, 90, 120].map((secOpt) => (
                              <button
                                key={secOpt}
                                type="button"
                                onClick={() => setDraft({ sec: secOpt })}
                                className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                                  draft.sec === secOpt
                                    ? "bg-studio-marigold text-black border-studio-marigold font-bold"
                                    : "bg-studio-bg border-studio-border text-slate-300"
                                }`}
                              >
                                {secOpt}s
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="text-sm font-bold text-white">{pkg.title}</div>
                        <p className="text-slate-400">{pkg.angleSummary}</p>
                        {auditStory?.anchorRefId && (
                          <div className="rounded border border-studio-border bg-studio-bg px-3 py-2 space-y-1">
                            <div className="text-[11px] font-medium text-studio-marigold">
                              VO reference · <code>{auditStory.anchorRefId}</code>
                            </div>
                            {auditStory.anchorRefNotes && (
                              <p className="text-xs leading-relaxed text-slate-300">{auditStory.anchorRefNotes}</p>
                            )}
                          </div>
                        )}
                        <textarea
                          value={draft.script}
                          onChange={(e) => setDraft({ script: e.target.value })}
                          rows={6}
                          className="w-full text-[11px] bg-studio-bg border border-studio-border rounded p-2.5 text-slate-200 font-sans leading-relaxed"
                        />
                        <input
                          value={draft.feedback}
                          onChange={(e) => setDraft({ feedback: e.target.value })}
                          placeholder="Steering note (e.g. Expand to 90s, open with Gavarnie wind clip, cut camp rant)…"
                          className="w-full text-[11px] bg-studio-bg border border-studio-border rounded px-2.5 py-1.5 text-white"
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const res = await api<{ board: DayDiscoveryBoard }>("/api/discover-day/story-update", {
                                dir,
                                conceptId: pkg.storyId,
                                estimatedSec: draft.sec,
                                draftOutlineOrScript: draft.script,
                                userFeedback: draft.feedback,
                              });
                              setBoard(res.board);
                              setStoryDrafts((prev) => ({ ...prev, [pkg.storyId]: { ...draft, saved: "Saved to day_audit.json" } }));
                            } catch (e: any) {
                              setErr(e.message);
                            }
                          }}
                          className="px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 font-semibold hover:bg-emerald-500/30"
                        >
                          {draft.saved ? "✓ Saved" : "Save Target & Notes"}
                        </button>
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() => openInEditor({ kind: "emergent_story", storyId: pkg.storyId, scriptText: draft.script, title: pkg.title }, pkg.title)}
                          className="px-3 py-1.5 rounded-lg bg-studio-marigold text-black font-bold disabled:opacity-40"
                        >
                          ✎ Open in Editor ({draft.sec}s) →
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const prompt = `Revise "${pkg.title}" (${board.dayName}) to ~${draft.sec}s using my steering note: "${draft.feedback || "expand to full narrative arc"}" and update day_audit.json.`;
                            void navigator.clipboard?.writeText(prompt);
                            setStoryDrafts((prev) => ({ ...prev, [pkg.storyId]: { ...draft, saved: "Copied revision prompt" } }));
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-studio-bg border border-studio-border text-slate-300 hover:border-studio-marigold"
                        >
                          Copy AI Revision Prompt
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </main>
  );
}
