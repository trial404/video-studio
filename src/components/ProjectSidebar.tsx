import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Film,
  Folder,
  FolderOpen,
  Search,
  Sparkles,
  FlaskConical,
  Check,
  AlertTriangle,
  RefreshCw,
  PanelLeft,
  X,
  Clock,
  ArrowDownUp,
} from "lucide-react";
import {
  useStudioStore,
  type ProjectSummary,
  type SkippedProjectEntry,
} from "../state/useStudioStore";

type ProjectCategory = "main" | "trial" | "draft";
type SortMode = "modified" | "name";

function getSlug(p: ProjectSummary): string {
  return p.slug || p.projectId.split("__")[1] || p.projectId;
}

function getModifiedMs(p: ProjectSummary): number {
  if (typeof p.mtimeMs === "number" && p.mtimeMs > 0) return p.mtimeMs;
  const parsed = p.updatedAt ? Date.parse(p.updatedAt) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatModifiedDate(ms: number): { short: string; full: string } {
  if (!ms) return { short: "Unknown date", full: "Unknown modified date" };
  const d = new Date(ms);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const datePart = `${months[d.getMonth()]} ${d.getDate()}, ${hh}:${mm}`;

  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  let rel = "";
  if (diffSec < 60) rel = "just now";
  else if (diffSec < 3600) rel = `${Math.floor(diffSec / 60)}m ago`;
  else if (diffSec < 86400) rel = `${Math.floor(diffSec / 3600)}h ago`;
  else rel = `${Math.floor(diffSec / 86400)}d ago`;

  return {
    short: `${datePart} · ${rel}`,
    full: `Last modified: ${d.toLocaleString()}`,
  };
}

function classifyProject(p: ProjectSummary): ProjectCategory {
  const slug = getSlug(p).toLowerCase();
  const title = (p.title || "").toLowerCase();
  if (slug.startsWith("trial-") || title.includes("trial")) {
    return "trial";
  }
  if (
    slug.includes("test") ||
    slug.includes("remake") ||
    slug.includes("bayssellance-to-gavarnie") ||
    slug === "01-day4-main" ||
    title.includes("first draft") ||
    title.includes("studio test")
  ) {
    return "draft";
  }
  return "main";
}

function formatDayLabel(dayFolder: string): string {
  const m = /^day-(\d+)-([a-z]{3})-(\d+)$/i.exec(dayFolder);
  if (!m) return dayFolder;
  const mon = m[2].charAt(0).toUpperCase() + m[2].slice(1).toLowerCase();
  return `Day ${m[1]} · ${mon} ${m[3]}`;
}

export const ProjectSidebarToggle: React.FC<{
  activeTitle?: string;
  activeDayFolder?: string;
  open: boolean;
  onToggle: () => void;
}> = ({ activeTitle, activeDayFolder, open, onToggle }) => {
  const dayShort = activeDayFolder ? formatDayLabel(activeDayFolder).split(" · ")[0] : "";
  return (
    <button
      type="button"
      onClick={onToggle}
      title={open ? "Hide Episodes Library sidebar" : "Open Episodes Library sidebar"}
      className={`border rounded px-2.5 py-1 text-xs font-medium flex items-center gap-1.5 max-w-[260px] transition-colors ${
        open
          ? "bg-studio-marigold/15 border-studio-marigold text-white"
          : "bg-studio-bg border-studio-border text-slate-100 hover:border-slate-500"
      }`}
    >
      <PanelLeft
        className={`w-3.5 h-3.5 shrink-0 ${open ? "text-studio-marigold" : "text-slate-400"}`}
      />
      {dayShort && (
        <span className="text-[10px] font-mono px-1 py-0.2 rounded bg-studio-marigold/15 text-studio-marigold shrink-0">
          {dayShort}
        </span>
      )}
      <span className="truncate">{activeTitle || "Episodes Library"}</span>
    </button>
  );
};

export const ProjectSidebar: React.FC<{
  projects: ProjectSummary[];
  skippedProjects?: SkippedProjectEntry[];
  activeProjectId?: string;
  onSelect: (projectId: string) => void;
  onRefresh?: () => void;
}> = ({
  projects,
  skippedProjects = [],
  activeProjectId,
  onSelect,
  onRefresh,
}) => {
  const showProjectSidebar = useStudioStore((s) => s.showProjectSidebar);
  const setShowProjectSidebar = useStudioStore((s) => s.setShowProjectSidebar);
  const revealFile = useStudioStore((s) => s.revealFile);

  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"all" | ProjectCategory>("all");
  const [sortMode, setSortMode] = useState<SortMode>("modified");
  const [collapsedDays, setCollapsedDays] = useState<Record<string, boolean>>({});
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!showProjectSidebar) return;
    onRefresh?.();
    searchInputRef.current?.focus();
  }, [showProjectSidebar]);

  const counts = useMemo(() => {
    let main = 0;
    let trial = 0;
    let draft = 0;
    for (const p of projects) {
      const c = classifyProject(p);
      if (c === "main") main += 1;
      else if (c === "trial") trial += 1;
      else draft += 1;
    }
    return { all: projects.length, main, trial, draft };
  }, [projects]);

  const groupedByDay = useMemo(() => {
    const q = query.trim().toLowerCase();
    const dayMap = new Map<
      string,
      { dayFolder: string; main: ProjectSummary[]; trial: ProjectSummary[]; draft: ProjectSummary[] }
    >();

    for (const p of projects) {
      const cat = classifyProject(p);
      if (categoryFilter !== "all" && cat !== categoryFilter) continue;
      if (
        q &&
        !p.title.toLowerCase().includes(q) &&
        !getSlug(p).toLowerCase().includes(q) &&
        !p.dayFolder.toLowerCase().includes(q)
      ) {
        continue;
      }
      let bucket = dayMap.get(p.dayFolder);
      if (!bucket) {
        bucket = { dayFolder: p.dayFolder, main: [], trial: [], draft: [] };
        dayMap.set(p.dayFolder, bucket);
      }
      bucket[cat].push(p);
    }

    const sortList = (arr: ProjectSummary[]) =>
      sortMode === "modified"
        ? [...arr].sort((a, b) => getModifiedMs(b) - getModifiedMs(a))
        : [...arr].sort((a, b) => getSlug(a).localeCompare(getSlug(b)));

    return Array.from(dayMap.values())
      .sort((a, b) => b.dayFolder.localeCompare(a.dayFolder))
      .map((d) => ({
        ...d,
        main: sortList(d.main),
        trial: sortList(d.trial),
        draft: sortList(d.draft),
      }));
  }, [projects, query, categoryFilter, sortMode]);

  if (!showProjectSidebar) return null;

  const toggleDay = (dayFolder: string) => {
    setCollapsedDays((prev) => ({ ...prev, [dayFolder]: !prev[dayFolder] }));
  };

  const renderRow = (p: ProjectSummary, badge: "main" | "trial" | "draft") => {
    const isActive = p.projectId === activeProjectId;
    const mod = formatModifiedDate(getModifiedMs(p));
    const revealTarget = p.projectJsonPath || p.editDir || "";

    return (
      <div
        key={p.projectId}
        onClick={() => onSelect(p.projectId)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect(p.projectId);
          }
        }}
        className={`group w-full text-left px-2 py-1.5 rounded flex items-start gap-2 transition-colors cursor-pointer ${
          isActive
            ? "bg-studio-marigold/15 border border-studio-marigold/50 text-white"
            : "hover:bg-[#1E2330] border border-transparent text-slate-200"
        }`}
      >
        <span className="shrink-0 mt-0.5">
          {badge === "main" ? (
            <Film className="w-3.5 h-3.5 text-studio-marigold" />
          ) : badge === "trial" ? (
            <Sparkles className="w-3.5 h-3.5 text-sky-400" />
          ) : (
            <FlaskConical className="w-3.5 h-3.5 text-slate-500" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-medium truncate">
              {p.title || getSlug(p)}
            </span>
            {isActive && <Check className="w-3 h-3 text-studio-marigold shrink-0" />}
          </div>
          <div className="text-[10px] text-slate-400 font-mono truncate">
            {getSlug(p)} · r{p.revision ?? 1}
          </div>
          <div
            title={mod.full}
            className="text-[9px] text-slate-500 font-mono flex items-center gap-1 mt-0.5"
          >
            <Clock className="w-2.5 h-2.5 shrink-0 opacity-75" />
            <span className="truncate">{mod.short}</span>
          </div>
        </div>
        {revealTarget && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void revealFile(revealTarget, "reveal");
            }}
            title={`Reveal in Finder: ${revealTarget}`}
            className="shrink-0 p-1 rounded bg-studio-bg/80 hover:bg-studio-marigold/20 border border-studio-border/80 hover:border-studio-marigold/50 text-slate-400 hover:text-studio-marigold transition-colors"
          >
            <FolderOpen className="w-3 h-3" />
          </button>
        )}
      </div>
    );
  };

  return (
    <aside className="w-[356px] shrink-0 bg-[#11131A] border-r border-studio-border flex flex-col min-h-0 select-none">
      {/* Sidebar Header */}
      <div className="h-10 shrink-0 px-3 border-b border-studio-border bg-studio-panel flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <FolderOpen className="w-3.5 h-3.5 text-studio-marigold shrink-0" />
          <span className="text-xs font-semibold text-white truncate">Episodes Library</span>
          <span className="text-[10px] font-mono text-slate-400">({projects.length})</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSortMode((m) => (m === "modified" ? "name" : "modified"))}
            title={
              sortMode === "modified"
                ? "Sorted by most recently modified (click to sort by name)"
                : "Sorted by folder name (click to sort by most recently modified)"
            }
            className="px-1.5 py-0.5 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[9px] font-mono text-slate-300 hover:text-studio-marigold flex items-center gap-1"
          >
            <ArrowDownUp className="w-2.5 h-2.5" />
            {sortMode === "modified" ? "Latest" : "Name"}
          </button>
          {onRefresh && (
            <button
              type="button"
              onClick={() => onRefresh()}
              title="Rescan episodes from disk"
              className="p-1 rounded hover:bg-studio-bg text-slate-400 hover:text-studio-marigold"
            >
              <RefreshCw className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowProjectSidebar(false)}
            title="Close Episodes Library sidebar"
            className="p-1 rounded hover:bg-studio-bg text-slate-400 hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Search + Category Filter Tabs */}
      <div className="p-2.5 border-b border-studio-border space-y-2 bg-[#101218] shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search episodes, day, or folder slug..."
            className="w-full bg-studio-bg border border-studio-border rounded pl-8 pr-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-studio-marigold"
          />
        </div>
        <div className="flex items-center gap-1 text-[10px] flex-wrap">
          {(
            [
              { id: "all", label: `All (${counts.all})` },
              { id: "main", label: `Main (${counts.main})` },
              { id: "trial", label: `Trial (${counts.trial})` },
              { id: "draft", label: `Drafts (${counts.draft})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategoryFilter(tab.id)}
              className={`px-2 py-0.5 rounded font-medium transition-colors ${
                categoryFilter === tab.id
                  ? "bg-studio-marigold text-black"
                  : "bg-studio-bg text-slate-400 hover:text-slate-100 border border-studio-border"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {skippedProjects.length > 0 && (
          <div className="rounded bg-amber-500/10 border border-amber-500/40 px-2 py-1.5 text-[10px] text-amber-200 space-y-0.5">
            <div className="flex items-center gap-1 font-semibold">
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>{skippedProjects.length} malformed project.json skipped:</span>
            </div>
            {skippedProjects.slice(0, 3).map((sp) => (
              <div
                key={sp.folder}
                className="font-mono text-[9px] text-amber-300/90 truncate"
                title={sp.reason}
              >
                {sp.folder}: {sp.reason}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Scrollable Folder Tree */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2">
        {groupedByDay.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            No matching projects.
          </div>
        ) : (
          groupedByDay.map((group) => {
            const isCollapsed = Boolean(collapsedDays[group.dayFolder]) && !query.trim();
            const totalInDay = group.main.length + group.trial.length + group.draft.length;
            return (
              <div
                key={group.dayFolder}
                className="rounded-md border border-studio-border/80 bg-[#0D0F15] overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => toggleDay(group.dayFolder)}
                  className="w-full px-2.5 py-1.5 bg-[#161923] hover:bg-[#1C202D] flex items-center gap-1.5 text-left"
                >
                  {isCollapsed ? (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  <Folder className="w-3.5 h-3.5 text-amber-400/90" />
                  <span className="text-xs font-semibold text-slate-100">
                    {formatDayLabel(group.dayFolder)}
                  </span>
                  <span className="text-[10px] font-mono text-slate-500 ml-1 truncate">
                    {group.dayFolder}
                  </span>
                  <span className="ml-auto text-[10px] font-mono text-slate-400">
                    {totalInDay}
                  </span>
                </button>

                {!isCollapsed && (
                  <div className="p-1.5 space-y-2">
                    {group.main.length > 0 && (
                      <div className="space-y-0.5">
                        <div className="px-2 pt-0.5 text-[9px] font-semibold uppercase tracking-wider text-amber-400/80">
                          Main Episodes ({group.main.length})
                        </div>
                        {group.main.map((p) => renderRow(p, "main"))}
                      </div>
                    )}
                    {group.trial.length > 0 && (
                      <div className="space-y-0.5">
                        <div className="px-2 pt-0.5 text-[9px] font-semibold uppercase tracking-wider text-sky-400/80">
                          Trial Reels ({group.trial.length})
                        </div>
                        {group.trial.map((p) => renderRow(p, "trial"))}
                      </div>
                    )}
                    {group.draft.length > 0 && (
                      <div className="space-y-0.5">
                        <div className="px-2 pt-0.5 text-[9px] font-semibold uppercase tracking-wider text-slate-500">
                          Drafts & Tests ({group.draft.length})
                        </div>
                        {group.draft.map((p) => renderRow(p, "draft"))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
