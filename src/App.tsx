import React, { useEffect, useState } from "react";
import {
  Undo2,
  Redo2,
  Clapperboard,
  Zap,
  HardDrive,
  Download,
  Plus,
  X,
  Wifi,
  WifiOff,
  RefreshCw,
  Library,
  Activity,
  ShieldCheck,
} from "lucide-react";
import { formatTimecode } from "@shared/frameMath";
import {
  findItemById,
  getProjectDurationFrames,
  useStudioStore,
} from "./state/useStudioStore";
import { lintProject } from "@shared/editorialLinter";
import { useClipIndexStore } from "./state/useClipIndexStore";
import { WORKSPACE_TABS } from "./workspaces/registry";
import { ProjectSidebar, ProjectSidebarToggle } from "./components/ProjectSidebar";
import { RendersLibraryModal } from "./components/RendersLibraryModal";
import { ActivityDrawer } from "./components/ActivityDrawer";

export function App() {
  const activeTab = useStudioStore((s) => s.activeTab);
  const oricoMounted = useStudioStore((s) => s.oricoMounted);
  const rawDriveLabel = useStudioStore((s) => s.rawDriveLabel);
  const sseConnected = useStudioStore((s) => s.sseConnected);
  const projects = useStudioStore((s) => s.projects);
  const availableDays = useStudioStore((s) => s.availableDays);
  const skippedProjects = useStudioStore((s) => s.skippedProjects);
  const renderedVideos = useStudioStore((s) => s.renderedVideos);
  const project = useStudioStore((s) => s.project);
  const history = useStudioStore((s) => s.history);
  const fastPreview = useStudioStore((s) => s.fastPreview);
  const showReviewDrawer = useStudioStore((s) => s.showReviewDrawer);
  const showActivityDrawer = useStudioStore((s) => s.showActivityDrawer);
  const showProjectSidebar = useStudioStore((s) => s.showProjectSidebar);
  const jobs = useStudioStore((s) => s.jobs);
  const telemetry = useStudioStore((s) => s.telemetry);
  const toasts = useStudioStore((s) => s.toasts);

  const init = useStudioStore((s) => s.init);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const loadProject = useStudioStore((s) => s.loadProject);
  const refreshProjects = useStudioStore((s) => s.refreshProjects);
  const createProject = useStudioStore((s) => s.createProject);
  const undo = useStudioStore((s) => s.undo);
  const redo = useStudioStore((s) => s.redo);
  const setFastPreview = useStudioStore((s) => s.setFastPreview);
  const setShowReviewDrawer = useStudioStore((s) => s.setShowReviewDrawer);
  const setShowActivityDrawer = useStudioStore((s) => s.setShowActivityDrawer);
  const setShowProjectSidebar = useStudioStore((s) => s.setShowProjectSidebar);
  const runJob = useStudioStore((s) => s.runJob);
  const dismissToast = useStudioStore((s) => s.dismissToast);

  const [showNewModal, setShowNewModal] = useState(false);
  const setRightPanelTab = useClipIndexStore((s) => s.setRightPanelTab);
  const dualStemExport = useClipIndexStore((s) => s.dualStemExport);
  const clipIndexForLint = useClipIndexStore((s) => s.clipIndex);
  const issueCount = React.useMemo(
    () => (project ? lintProject(project, { clipIndex: clipIndexForLint ?? undefined }).issues.length : 0),
    [project, clipIndexForLint]
  );
  const [showRendersModal, setShowRendersModal] = useState(false);
  const [refreshingList, setRefreshingList] = useState(false);
  const [newDayFolder, setNewDayFolder] = useState("");
  const [newSlug, setNewSlug] = useState("main");
  const [newTitle, setNewTitle] = useState("Main Edit");
  const [creating, setCreating] = useState(false);
  const [visitedTabs, setVisitedTabs] = useState<Set<string>>(() => new Set([activeTab]));

  useEffect(() => {
    setVisitedTabs((prev) => (prev.has(activeTab) ? prev : new Set([...prev, activeTab])));
  }, [activeTab]);

  useEffect(() => {
    void init();
  }, [init]);

  // Global NLE Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      const meta = e.metaKey || e.ctrlKey;

      // Cmd+Z / Cmd+Shift+Z work anywhere unless inside text input
      if (meta && e.key.toLowerCase() === "z" && !isInput) {
        e.preventDefault();
        if (e.shiftKey) {
          void useStudioStore.getState().redo();
        } else {
          void useStudioStore.getState().undo();
        }
        return;
      }

      if (isInput) return;

      // Never hijack browser/OS modifier shortcuts (Cmd+R, Ctrl+Shift+R, Cmd+L, Cmd+K, etc.)
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const s = useStudioStore.getState();
      const maxFrame = getProjectDurationFrames(s.project) - 1;

      if (e.code === "Space") {
        e.preventDefault();
        s.togglePlayback(e);
      } else if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        s.setIsPlaying(false);
        s.setPlaybackRate(1);
      } else if (e.key.toLowerCase() === "l") {
        e.preventDefault();
        const nextRate = !s.isPlaying ? 1 : s.playbackRate < 2 ? 2 : s.playbackRate < 4 ? 4 : 1;
        s.setPlaybackRate(nextRate);
        s.playSync(e);
      } else if (e.key.toLowerCase() === "j") {
        e.preventDefault();
        s.setPlaybackRate(-1);
        s.setCurrentFrame(Math.max(0, s.currentFrame - (s.project?.meta.fps ?? 24)));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        s.setIsPlaying(false);
        s.setCurrentFrame(Math.max(0, s.currentFrame - (e.shiftKey ? 10 : 1)));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        s.setIsPlaying(false);
        s.setCurrentFrame(Math.min(maxFrame, s.currentFrame + (e.shiftKey ? 10 : 1)));
      } else if (e.key.toLowerCase() === "b") {
        e.preventDefault();
        if (s.selectedItemId) {
          void s.applyOps(
            [
              {
                op: "split_item",
                itemId: s.selectedItemId,
                splitFrame: s.currentFrame,
                splitLinkedAudio: true,
              },
            ],
            `Split ${s.selectedItemId} at f${s.currentFrame}`
          );
        }
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (!s.selectedItemId || !s.project) return;
        e.preventDefault();
        const item = findItemById(s.project, s.selectedItemId);
        if (!item) return;
        if (e.shiftKey && item.trackId === "V1_MAIN") {
          void s.applyOps(
            [{ op: "ripple_delete_v1", itemId: item.id, rippleLinkedAudio: true }],
            `Ripple-deleted ${item.id}`
          );
        } else {
          void s.applyOps(
            [{ op: "delete_item", itemId: item.id, deleteLinkedAudio: true }],
            `Deleted ${item.id}`
          );
        }
        s.selectItem(null);
      } else if (e.key.toLowerCase() === "u") {
        e.preventDefault();
        if (!s.selectedItemId || !s.project) return;
        const item = findItemById(s.project, s.selectedItemId);
        if (item?.type === "video") {
          void s.applyOps(
            [{ op: "unlink_audio", videoClipId: item.id, relinkAudioClipId: null }],
            `Unlinked audio on ${item.id}`
          );
        }
      } else if (e.key.toLowerCase() === "m") {
        e.preventDefault();
        if (!s.project) return;
        const refId = s.project.references.pinnedRefIds[0] ?? s.references[0]?.refId ?? "ref-note";
        const fps = s.project.meta.fps;
        void s.applyOps(
          [
            {
              op: "pin_reference",
              pin: {
                id: `pin_${Date.now().toString(36)}`,
                refId,
                anchorType: "frame",
                frame: s.currentFrame,
                aspect: "pacing",
                note: `Marker @ ${formatTimecode(s.currentFrame, fps)}`,
              },
              addToPinnedRefs: false,
            },
          ],
          `Dropped marker at ${formatTimecode(s.currentFrame, fps)}`
        );
      } else if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        s.setShowRefDrawer(!s.showRefDrawer);
      } else if (e.key.toLowerCase() === "e") {
        e.preventDefault();
        s.setShowReviewDrawer(!s.showReviewDrawer);
      } else if (meta && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        s.zoomTimeline(0.75);
      } else if (meta && e.key === "-") {
        e.preventDefault();
        s.zoomTimeline(1.33);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const openReviewCount =
    project?.editorialReview.notes.filter((n) => n.status === "open").length ?? 0;

  const handleCreateEpisode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDayFolder.trim() || !newSlug.trim() || !newTitle.trim()) return;
    setCreating(true);
    const created = await createProject({
      dayFolder: newDayFolder.trim(),
      slug: newSlug.trim(),
      title: newTitle.trim(),
    });
    setCreating(false);
    if (created) setShowNewModal(false);
  };

  const navTabs = WORKSPACE_TABS.filter((t) => t.inNavBar);

  const runningJobs = jobs.filter((j) => j.status === "queued" || j.status === "running");
  const primaryActiveJob = runningJobs[0];
  const avgActivePct =
    runningJobs.length > 0
      ? Math.round(
          runningJobs.reduce((acc, j) => acc + Math.max(0, Math.min(100, j.pct)), 0) /
            runningJobs.length
        )
      : 0;
  const ringRadius = 6;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - avgActivePct / 100);

  return (
    <div className="h-screen w-screen bg-studio-bg text-slate-100 flex flex-col overflow-hidden">
      {/* Top Suite Bar (48px fixed) */}
      <header className="h-12 shrink-0 bg-studio-panel border-b border-studio-border px-3 flex items-center justify-between gap-2 select-none whitespace-nowrap overflow-x-auto">
        {/* Left: Episode Switcher + Revision/SSE Pill + Actor-aware Undo/Redo */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1">
            <ProjectSidebarToggle
              activeTitle={project?.meta.title}
              activeDayFolder={project?.meta.dayFolder}
              open={showProjectSidebar}
              onToggle={() => setShowProjectSidebar(!showProjectSidebar)}
            />
          {/* Project domain (drives defaults only; all chrome stays domain-neutral) */}
          {project && (
            <select
              aria-label="Project domain"
              value={project.meta.domain ?? "outdoor"}
              onChange={async (e) => {
                await fetch(`/api/projects/${encodeURIComponent(project.projectId)}/domain`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ domain: e.target.value }),
                });
              }}
              className="h-6 shrink-0 rounded-md border border-studio-border bg-studio-bg px-1.5 text-[10px] text-slate-200"
            >
              <option value="outdoor">Outdoor</option>
              <option value="fitness">Fitness</option>
              <option value="reflection">Reflection</option>
              <option value="explainer">Explainer</option>
            </select>
          )}

            <button
              onClick={async () => {
                setRefreshingList(true);
                await refreshProjects();
                window.setTimeout(() => setRefreshingList(false), 300);
              }}
              title="Refresh Episodes & Renders Library"
              className="p-1.5 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-slate-300 hover:text-studio-marigold"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingList ? "animate-spin text-studio-marigold" : ""}`} />
            </button>
            <button
              onClick={() => setShowRendersModal(true)}
              title="Browse & Play All Rendered MP4 Videos"
              className="px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[11px] text-slate-200 hover:border-studio-marigold flex items-center gap-1"
            >
              <Library className="w-3.5 h-3.5 text-studio-marigold" />
              <span className="hidden lg:inline">Renders</span>
              <span className="text-[10px] font-mono text-slate-400">({renderedVideos.length})</span>
            </button>
            <button
              onClick={() => setActiveTab("batch")}
              title="Preview matches and render one cut"
              className="px-2 py-1 rounded bg-studio-marigold/15 hover:bg-studio-marigold/25 border border-studio-marigold/60 text-[11px] text-studio-marigold font-semibold flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Workbench
            </button>
            <button
              onClick={() => setShowNewModal(true)}
              title="New Episode"
              className="p-1.5 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-slate-300 hover:text-studio-marigold"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Revision & SSE Sync Pill */}
          <div
            className={`inline-flex shrink-0 whitespace-nowrap h-6 items-center gap-1.5 px-2 rounded-md border text-[10px] leading-none tabular-nums ${
              sseConnected
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                : "bg-amber-500/10 border-amber-500/30 text-amber-300"
            }`}
          >
            {sseConnected ? <Wifi className="w-3 h-3 shrink-0" /> : <WifiOff className="w-3 h-3 shrink-0" />}
            <span>Rev {project?.revision ?? 0} ·</span>
            <span className="opacity-70">{sseConnected ? "Synced" : "Reconnecting"}</span>
          </div>

          {/* Actor-aware Undo / Redo */}
          <div className="flex items-center gap-1">
            <button
              onClick={() => void undo()}
              disabled={!history.canUndo}
              title={
                history.lastUndoSummary
                  ? `Undo (${history.lastUndoActor ?? "user"}): ${history.lastUndoSummary}`
                  : "Undo (Cmd+Z)"
              }
              className="px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[11px] text-slate-200 disabled:opacity-35 flex items-center gap-1 max-w-[160px]"
            >
              <Undo2 className="w-3.5 h-3.5 shrink-0" />
              {history.lastUndoActor === "agent" && (
                <span className="text-[10px] text-studio-marigold truncate">Agent</span>
              )}
            </button>
            <button
              onClick={() => void redo()}
              disabled={!history.canRedo}
              title={
                history.lastRedoSummary
                  ? `Redo (${history.lastRedoActor ?? "user"}): ${history.lastRedoSummary}`
                  : "Redo (Cmd+Shift+Z)"
              }
              className="p-1.5 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-slate-200 disabled:opacity-35"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Right: Senior Editor Audit (E), Fast Scrub Toggle, Raw Drive Status, Export Buttons */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => {
              setActiveTab("editor");
              setShowReviewDrawer(!showReviewDrawer);
            }}
            title="Senior Editor Audit Drawer (E)"
            className={`px-2 py-1 rounded border text-[11px] font-medium flex items-center gap-1 transition-colors ${
              showReviewDrawer
                ? "bg-studio-marigold text-black border-studio-marigold"
                : "bg-studio-bg border-studio-border text-slate-200 hover:border-studio-marigold"
            }`}
          >
            <Clapperboard className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Audit</span>
            {openReviewCount > 0 && (
              <span className="px-1 rounded-full bg-studio-ref text-white text-[9px] font-bold">
                {openReviewCount}
              </span>
            )}
          </button>

          <button
            onClick={() => setFastPreview(!fastPreview)}
            title="Toggle Fast Scrub vs Full Motion Blur Preview"
            className={`px-2 py-1 rounded border text-[11px] flex items-center gap-1 ${
              fastPreview
                ? "bg-studio-bg border-studio-border text-slate-300"
                : "bg-studio-vo/20 border-studio-vo text-studio-vo"
            }`}
          >
            <Zap className="w-3 h-3" />
            <span className="hidden xl:inline">{fastPreview ? "Fast Scrub" : "Full Blur"}</span>
          </button>

          <div
            title={
              oricoMounted
                ? `${rawDriveLabel} Drive Mounted — 4K/48kHz Masters Ready`
                : `${rawDriveLabel} Drive Unmounted — Proxy Fallback Mode`
            }
            className={`px-2 py-1 rounded border text-[10px] font-mono flex items-center gap-1 ${
              oricoMounted
                ? "bg-emerald-500/10 border-emerald-500/40 text-emerald-300"
                : "bg-amber-500/10 border-amber-500/40 text-amber-300"
            }`}
          >
            <HardDrive className="w-3 h-3" />
            <span className="hidden lg:inline">{rawDriveLabel}</span>
          </div>

          {/* Active Jobs & Compute Telemetry Pill */}
          <button
            onClick={() => setShowActivityDrawer(!showActivityDrawer)}
            title={
              primaryActiveJob
                ? `${primaryActiveJob.label}: ${Math.round(primaryActiveJob.pct)}% — ${primaryActiveJob.stage}`
                : "Toggle Activity & Compute Telemetry Sidebar"
            }
            className={`px-2 py-1 rounded border text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
              showActivityDrawer
                ? "bg-studio-marigold text-black border-studio-marigold"
                : runningJobs.length > 0
                  ? "bg-studio-marigold/15 border-studio-marigold/60 text-studio-marigold"
                  : "bg-studio-bg border-studio-border text-slate-300 hover:border-studio-marigold"
            }`}
          >
            {runningJobs.length > 0 ? (
              <svg className="w-4 h-4 -rotate-90 shrink-0" viewBox="0 0 16 16">
                <circle
                  cx="8"
                  cy="8"
                  r={ringRadius}
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.25"
                  strokeWidth="2"
                />
                <circle
                  cx="8"
                  cy="8"
                  r={ringRadius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringDashOffset}
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <Activity className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="hidden lg:inline font-mono text-[10px]">
              {runningJobs.length > 0
                ? `${avgActivePct}%${runningJobs.length > 1 ? ` (${runningJobs.length})` : ""}`
                : telemetry
                  ? `${telemetry.cpuPct}%`
                  : "Activity"}
            </span>
          </button>


        </div>
      </header>
        {/* Center: Workspace navigation */}
        <nav className="shrink-0 flex items-center gap-1 bg-studio-bg px-3 py-1 whitespace-nowrap overflow-x-auto border-b border-studio-border">
          {navTabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                aria-current={active ? "page" : undefined}
                onClick={() => setActiveTab(t.id)}
                className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1.5 transition-colors ${
                  active
                    ? "bg-[#1E222B] text-studio-marigold shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {t.icon}
                <span className="inline">{t.label}</span>
              </button>
            );
          })}
          <div className="ml-auto flex items-center gap-2">
          <button
            onClick={() => {
              setActiveTab("editor");
              setShowReviewDrawer(false);
              setRightPanelTab("quality");
            }}
            disabled={!project}
            title="Open the quality checklist"
            className={`px-2 py-1 rounded border text-[11px] flex items-center gap-1 whitespace-nowrap disabled:opacity-40 ${
              issueCount > 0
                ? "border-red-500/50 text-red-300 bg-red-500/10"
                : "border-emerald-500/40 text-emerald-300 bg-emerald-500/10"
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span className="inline">
              Linter Health: {issueCount} {issueCount === 1 ? "Issue" : "Issues"}
            </span>
          </button>

          <div className="flex items-center gap-1 pl-1 border-l border-studio-border">
            <button
              onClick={() => void runJob("render-video", { mode: "cover_png" })}
              disabled={!project}
              title="Export 9:16 + 3:4 Cover PNGs"
              className="px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[11px] text-slate-200 disabled:opacity-40"
            >
              Cover
            </button>
            <button
              onClick={() => void runJob("render-video", { mode: "proxy", dualStemTrendingExport: dualStemExport })}
              disabled={!project}
              title="Render a fast 540p proxy on the GPU (under 8 seconds for most cuts)"
              className="px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[11px] text-slate-200 disabled:opacity-40"
            >
              <Zap className="w-3 h-3 inline -mt-px" /> Fast Proxy (&lt;8s)
            </button>
            <button
              onClick={() => void runJob("render-video", { mode: "master", dualStemTrendingExport: dualStemExport })}
              disabled={!project}
              title={`Render 1080×1920 ${rawDriveLabel} Rec.709 Master MP4`}
              className="px-2.5 py-1 rounded bg-studio-marigold hover:bg-amber-400 text-black font-semibold text-[11px] flex items-center gap-1 disabled:opacity-40"
            >
              <Download className="w-3 h-3" /> Export 1080p
            </button>
          </div>
          </div>
        </nav>

      {/* Left Push-Out Episodes Sidebar + Active Workspace Body + Right Activity & Compute Sidebar */}
      <main className="flex-1 min-h-0 flex overflow-hidden">
        <ProjectSidebar
          projects={projects}
          skippedProjects={skippedProjects}
          activeProjectId={project?.projectId}
          onSelect={(projectId) => void loadProject(projectId)}
          onRefresh={() => void refreshProjects()}
        />
        <div className="flex-1 min-w-0 min-h-0 flex overflow-hidden">
          {WORKSPACE_TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            if (tab.keepMounted) {
              if (!visitedTabs.has(tab.id)) return null;
              return (
                <div
                  key={tab.id}
                  className={isActive ? "flex-1 min-w-0 min-h-0 flex overflow-hidden" : "hidden"}
                >
                  {tab.render(isActive)}
                </div>
              );
            }
            return isActive ? (
              <React.Fragment key={tab.id}>{tab.render(true)}</React.Fragment>
            ) : null;
          })}
        </div>
        <ActivityDrawer />
      </main>

      {/* Rendered Videos Library Modal */}
      <RendersLibraryModal
        open={showRendersModal}
        videos={renderedVideos}
        onClose={() => setShowRendersModal(false)}
        onRefresh={() => void refreshProjects()}
        onOpenProject={(pid) => void loadProject(pid)}
      />

      {/* New Episode Modal */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateEpisode}
            className="w-full max-w-md bg-studio-panel border border-studio-border rounded-lg shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-studio-border flex items-center justify-between">
              <span className="text-sm font-semibold text-white">Create New Episode</span>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <label className="block">
                <span className="text-slate-400">Source folder</span>
                <input
                  type="text"
                  list="available-days"
                  required
                  value={newDayFolder}
                  onChange={(e) => setNewDayFolder(e.target.value)}
                  className="w-full mt-1 bg-studio-bg border border-studio-border rounded px-2.5 py-1.5 text-slate-100 font-mono"
                />
                <datalist id="available-days">
                  {availableDays.map((d) => (
                    <option key={d.dayFolder} value={d.dayFolder} />
                  ))}
                </datalist>
              </label>
              <label className="block">
                <span className="text-slate-400">Episode Folder Slug</span>
                <input
                  type="text"
                  required
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value)}
                  className="w-full mt-1 bg-studio-bg border border-studio-border rounded px-2.5 py-1.5 text-slate-100 font-mono"
                />
              </label>
              <label className="block">
                <span className="text-slate-400">Episode Title</span>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="w-full mt-1 bg-studio-bg border border-studio-border rounded px-2.5 py-1.5 text-slate-100"
                />
              </label>
            </div>
            <div className="px-4 py-3 border-t border-studio-border flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="px-3 py-1.5 rounded bg-studio-bg border border-studio-border text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-4 py-1.5 rounded bg-studio-marigold hover:bg-amber-400 text-black font-semibold text-xs disabled:opacity-50"
              >
                {creating ? "Ingesting…" : "Create & Ingest"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Lightweight Undo & Notification Toasts */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 w-80 space-y-2 pointer-events-none">
          {toasts.map((t) => (
            <div
              key={t.id}
              className="pointer-events-auto bg-studio-panel border border-studio-border rounded-lg px-3 py-2 shadow-xl text-xs flex items-center justify-between gap-2"
            >
              <span className="text-slate-200 truncate">{t.text}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                {t.canUndo && (
                  <button
                    onClick={() => {
                      void undo();
                      dismissToast(t.id);
                    }}
                    className="px-2 py-0.5 rounded bg-studio-marigold text-black font-semibold text-[10px]"
                  >
                    Undo
                  </button>
                )}
                <button onClick={() => dismissToast(t.id)} className="text-slate-500 hover:text-white">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default App;
