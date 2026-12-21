import React, { useEffect, useMemo, useState } from "react";
import {
  Film,
  Folder,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  X,
  ExternalLink,
} from "lucide-react";
import type { RenderedVideoEntry } from "../state/useStudioStore";

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatDayLabel(dayFolder: string): string {
  const m = /^day-(\d+)-([a-z]{3})-(\d+)$/i.exec(dayFolder);
  if (!m) return dayFolder;
  const mon = m[2].charAt(0).toUpperCase() + m[2].slice(1).toLowerCase();
  return `Day ${m[1]} · ${mon} ${m[3]}`;
}

export interface RendersLibraryModalProps {
  open: boolean;
  videos: RenderedVideoEntry[];
  onClose: () => void;
  onRefresh: () => void;
  onOpenProject?: (projectId: string) => void;
}

export const RendersLibraryModal: React.FC<RendersLibraryModalProps> = ({
  open,
  videos,
  onClose,
  onRefresh,
  onOpenProject,
}) => {
  const [query, setQuery] = useState("");
  const [catFilter, setCatFilter] = useState<"all" | RenderedVideoEntry["category"]>("all");
  const [selected, setSelected] = useState<RenderedVideoEntry | null>(null);

  useEffect(() => {
    if (!open) return;
    onRefresh();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, onRefresh]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return videos.filter((v) => {
      if (catFilter !== "all" && v.category !== catFilter) return false;
      if (
        q &&
        !v.filename.toLowerCase().includes(q) &&
        !v.slug.toLowerCase().includes(q) &&
        !v.dayFolder.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [videos, query, catFilter]);

  const groupedByDay = useMemo(() => {
    const map = new Map<string, RenderedVideoEntry[]>();
    for (const v of filtered) {
      const list = map.get(v.dayFolder) ?? [];
      list.push(v);
      map.set(v.dayFolder, list);
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [filtered]);

  const activeVideo = selected ?? filtered[0] ?? null;

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[82vh] bg-[#12141B] border border-studio-border rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-studio-border bg-[#0E1016] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Film className="w-4 h-4 text-studio-marigold" />
            <span className="text-sm font-semibold text-white">
              Rendered Video Library ({videos.length})
            </span>
            <span className="text-[11px] text-slate-400 hidden sm:inline">
              All exported MP4s across Days 1–4 (including non-timeline renders)
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onRefresh}
              title="Refresh rendered videos"
              className="px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-xs text-slate-300 hover:text-white flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" /> Rescan
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded text-slate-400 hover:text-white hover:bg-[#1E222B]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Left list + Right vertical player */}
        <div className="flex-1 min-h-0 flex">
          {/* Left pane */}
          <div className="w-[54%] border-r border-studio-border flex flex-col min-h-0">
            <div className="p-2.5 border-b border-studio-border bg-[#0F1118] space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter by day, slug, or filename..."
                  className="w-full bg-studio-bg border border-studio-border rounded pl-8 pr-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-studio-marigold"
                />
              </div>
              <div className="flex items-center gap-1 text-[11px] flex-wrap">
                {(
                  [
                    { id: "all", label: `All (${videos.length})` },
                    { id: "master", label: "Masters" },
                    { id: "proxy", label: "Proxies" },
                    { id: "trial", label: "Trials" },
                    { id: "demo", label: "Tests / Clips" },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setCatFilter(t.id)}
                    className={`px-2 py-0.5 rounded font-medium transition-colors ${
                      catFilter === t.id
                        ? "bg-studio-marigold text-black"
                        : "bg-studio-bg text-slate-400 hover:text-slate-100 border border-studio-border"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-2.5">
              {groupedByDay.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  No matching rendered videos found.
                </div>
              ) : (
                groupedByDay.map(([dayFolder, items]) => (
                  <div
                    key={dayFolder}
                    className="rounded-md border border-studio-border/80 bg-[#0D0F15] overflow-hidden"
                  >
                    <div className="px-2.5 py-1.5 bg-[#161923] flex items-center gap-1.5">
                      <Folder className="w-3.5 h-3.5 text-amber-400/90" />
                      <span className="text-xs font-semibold text-slate-100">
                        {formatDayLabel(dayFolder)}
                      </span>
                      <span className="ml-auto text-[10px] font-mono text-slate-400">
                        {items.length}
                      </span>
                    </div>
                    <div className="p-1 space-y-0.5">
                      {items.map((v) => {
                        const isActive = activeVideo?.id === v.id;
                        return (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() => setSelected(v)}
                            className={`w-full text-left px-2.5 py-1.5 rounded flex items-center gap-2 transition-colors ${
                              isActive
                                ? "bg-studio-marigold/15 border border-studio-marigold/50 text-white"
                                : "hover:bg-[#1E2330] border border-transparent text-slate-200"
                            }`}
                          >
                            {v.category === "trial" ? (
                              <Sparkles className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                            ) : (
                              <Play className="w-3.5 h-3.5 text-studio-marigold shrink-0" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-medium truncate">{v.filename}</div>
                              <div className="text-[10px] text-slate-400 font-mono truncate">
                                {v.slug} · {formatBytes(v.sizeBytes)}
                              </div>
                            </div>
                            <span className="text-[9px] uppercase font-mono px-1.5 py-0.5 rounded bg-studio-bg border border-studio-border text-slate-400 shrink-0">
                              {v.category}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Right pane: Inline Vertical Player */}
          <div className="flex-1 flex flex-col bg-[#090B10] p-4 min-h-0">
            {activeVideo ? (
              <>
                <div className="flex-1 min-h-0 flex items-center justify-center">
                  <video
                    key={activeVideo.path}
                    src={`/media?path=${encodeURIComponent(activeVideo.path)}`}
                    controls
                    playsInline
                    className="max-h-full max-w-full rounded-lg border border-studio-border bg-black shadow-xl"
                  />
                </div>
                <div className="mt-3 pt-3 border-t border-studio-border/80 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-white truncate">{activeVideo.filename}</div>
                    <div className="text-[10px] font-mono text-slate-400 truncate">
                      {activeVideo.dayFolder}/{activeVideo.slug} · {formatBytes(activeVideo.sizeBytes)}
                    </div>
                  </div>
                  {activeVideo.hasProjectJson && onOpenProject && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenProject(`${activeVideo.dayFolder}__${activeVideo.slug}`);
                        onClose();
                      }}
                      className="px-2.5 py-1.5 rounded bg-studio-marigold hover:bg-amber-400 text-black font-semibold text-[11px] flex items-center gap-1 shrink-0"
                    >
                      <ExternalLink className="w-3 h-3" /> Open Timeline
                    </button>
                  )}
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
                Select a video to preview
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
