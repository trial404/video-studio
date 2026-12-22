import React, { useEffect, useState } from "react";
import {
  Activity,
  Cpu,
  HardDrive,
  Trash2,
  X,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Ban,
  Clock,
  FolderOpen,
  Play,
  RefreshCw,
  Bot,
  User,
  SkipForward,
  Circle,
  ChevronDown,
  ChevronRight,
  Terminal,
} from "lucide-react";
import {
  useStudioStore,
  type ComputeEngineBadge,
  type JobRecord,
  type JobStageEntry,
} from "../state/useStudioStore";

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem.toString().padStart(2, "0")}s`;
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  return d.toTimeString().slice(0, 8);
}

function formatRelativeTime(ts: number, now: number): string {
  const diff = Math.max(0, Math.round((now - ts) / 1000));
  if (diff < 5) return "just now";
  if (diff < 60) return `${diff}s ago`;
  const m = Math.floor(diff / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function summarizeError(err: string): string {
  const lines = err
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return "Unknown error";
  // Prefer the final exception line from a Python traceback
  return lines[lines.length - 1].slice(0, 140);
}

function engineBadgeStyle(engine: ComputeEngineBadge): string {
  switch (engine) {
    case "VideoToolbox GPU":
      return "bg-emerald-500/15 border-emerald-500/40 text-emerald-300";
    case "Remotion Chrome":
      return "bg-amber-500/15 border-amber-500/40 text-amber-300";
    case "Remotion Spot-Scene":
      return "bg-fuchsia-500/15 border-fuchsia-500/40 text-fuchsia-300";
    case "Apple Silicon MPS":
      return "bg-violet-500/15 border-violet-500/40 text-violet-300";
    case "Audio DSP":
      return "bg-sky-500/15 border-sky-500/40 text-sky-300";
    default:
      return "bg-slate-800/70 border-slate-700 text-slate-400";
  }
}

function CpuSparkline({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const pts = values.map((v, i) => {
    const x = (i / Math.max(1, values.length - 1)) * 100;
    const y = 100 - Math.max(4, Math.min(100, v));
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="w-16 h-4 shrink-0 opacity-90"
      aria-label="Live CPU sparkline"
    >
      <polyline
        points={pts.join(" ")}
        fill="none"
        stroke="#38BDF8"
        strokeWidth="6"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

function StageRow({ stage, index }: { stage: JobStageEntry; index: number }) {
  // Strip any legacy leading "1. " prefix so stages never double-number
  const cleanLabel = stage.label.replace(/^\d+\.\s*/, "");
  return (
    <div className="flex items-center justify-between gap-2 text-[10px]">
      <div className="flex items-center gap-1.5 min-w-0">
        {stage.status === "done" && (
          <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
        )}
        {stage.status === "running" && (
          <Loader2 className="w-3 h-3 text-studio-marigold animate-spin shrink-0" />
        )}
        {stage.status === "error" && (
          <AlertCircle className="w-3 h-3 text-red-400 shrink-0" />
        )}
        {stage.status === "skipped" && (
          <SkipForward className="w-3 h-3 text-slate-500 shrink-0" />
        )}
        {stage.status === "pending" && (
          <Circle className="w-2.5 h-2.5 text-slate-600 shrink-0 ml-0.5" />
        )}
        <span
          className={`truncate ${
            stage.status === "running"
              ? "text-white font-medium"
              : stage.status === "done"
                ? "text-slate-300"
                : stage.status === "error"
                  ? "text-red-300"
                  : "text-slate-500"
          }`}
        >
          {index + 1}. {cleanLabel}
        </span>
      </div>
      {stage.detail && (
        <span
          title={stage.detail}
          className="font-mono text-[9px] text-slate-400 shrink-0 max-w-[135px] truncate"
        >
          {stage.detail.split("\n")[0]}
        </span>
      )}
    </div>
  );
}

function JobCard({
  job,
  now,
  onCancel,
  onOpen,
  onReveal,
}: {
  job: JobRecord;
  now: number;
  onCancel: () => void;
  onOpen: (p: string) => void;
  onReveal: (p: string) => void;
}) {
  const isActive = job.status === "awaiting_user_input" || job.status === "queued" || job.status === "running";
  const [showLog, setShowLog] = useState(isActive);
  const [showTraceback, setShowTraceback] = useState(false);

  const startedMs = Date.parse(job.startedAt) || now;
  const endMs = job.finishedAt ? Date.parse(job.finishedAt) || now : now;
  const elapsedSec = Math.max(0, (endMs - startedMs) / 1000);
  const shortProj = job.projectId.includes("__")
    ? job.projectId.split("__").slice(1).join("__")
    : job.projectId;
  const events = job.events ?? [];

  return (
    <div
      className={`rounded-md border p-2.5 space-y-2 ${
        isActive
          ? "bg-[#151822] border-studio-marigold/50"
          : job.status === "error"
            ? "bg-[#181216] border-red-500/35"
            : job.status === "cancelled"
              ? "bg-[#14161D] border-slate-700/70 opacity-80"
              : "bg-[#12151E] border-studio-border"
      }`}
    >
      {/* Top Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            {isActive && (
              <Loader2 className="w-3.5 h-3.5 text-studio-marigold animate-spin shrink-0" />
            )}
            {job.status === "done" && (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            )}
            {job.status === "error" && (
              <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
            )}
            {job.status === "cancelled" && (
              <Ban className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}
            <span className="text-[11px] font-semibold text-slate-100 truncate">
              {job.label || job.jobType}
            </span>
          </div>
          {job.status === "awaiting_user_input" && (
            <button className="text-xs text-studio-marigold underline" onClick={() => { useStudioStore.getState().setShowActivityDrawer(false); useStudioStore.getState().setActiveTab("batch"); }}>
              Open workbench
            </button>
          )}
          {shortProj && (
            <div className="text-[10px] font-mono text-slate-500 truncate mt-0.5">
              {shortProj}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`px-1.5 py-0.5 rounded border text-[9px] font-mono ${engineBadgeStyle(
              job.engine
            )}`}
          >
            {job.engine}
          </span>
          {isActive && (
            <button
              type="button"
              onClick={onCancel}
              title="Cancel running job"
              className="px-1.5 py-0.5 rounded bg-red-500/15 hover:bg-red-500/30 border border-red-500/40 text-red-300 text-[9px] font-medium"
            >
              Cancel
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar & Metrics */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px] font-mono">
          <span
            className="text-slate-300 truncate max-w-[205px]"
            title={job.stage.split("\n")[0]}
          >
            {job.status === "error" && job.error
              ? summarizeError(job.error)
              : job.stage.split("\n")[0]}
          </span>
          <span className="text-studio-marigold shrink-0">{Math.round(job.pct)}%</span>
        </div>
        <div className="h-1.5 bg-studio-bg rounded-full overflow-hidden">
          <div
            style={{ width: `${Math.max(isActive ? 3 : 0, Math.min(100, job.pct))}%` }}
            className={`h-full transition-all duration-300 ${
              job.status === "error"
                ? "bg-red-500"
                : job.status === "cancelled"
                  ? "bg-slate-500"
                  : job.status === "done"
                    ? "bg-emerald-400"
                    : "bg-studio-marigold"
            }`}
          />
        </div>
        <div className="flex items-center justify-between text-[9px] font-mono text-slate-400">
          <span className="flex items-center gap-1">
            <Clock className="w-2.5 h-2.5" />
            {formatDuration(elapsedSec)}
          </span>
          <div className="flex items-center gap-2">
            {typeof job.fps === "number" && job.fps > 0 && (
              <span className="text-emerald-300">{job.fps.toFixed(1)} fps</span>
            )}
            {isActive && typeof job.etaSec === "number" && job.etaSec > 0 && (
              <span className="text-amber-300">ETA {formatDuration(job.etaSec)}</span>
            )}
          </div>
        </div>
      </div>

      {/* Step-by-Step Stages Breakdown */}
      {job.stages && job.stages.length > 0 && (
        <div className="pt-1.5 border-t border-studio-border/60 space-y-1">
          {job.stages.map((st, idx) => (
            <StageRow key={st.id} stage={st} index={idx} />
          ))}
        </div>
      )}

      {/* Expandable Live Event Log */}
      {events.length > 0 && (
        <div className="pt-1 border-t border-studio-border/50">
          <button
            type="button"
            onClick={() => setShowLog(!showLog)}
            className="flex items-center gap-1 text-[9px] font-mono text-slate-400 hover:text-slate-200"
          >
            {showLog ? (
              <ChevronDown className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3 h-3" />
            )}
            <Terminal className="w-2.5 h-2.5" />
            <span>Live Log ({events.length})</span>
          </button>
          {showLog && (
            <div className="mt-1 max-h-24 overflow-y-auto rounded bg-[#0A0C10] border border-studio-border/60 px-2 py-1 space-y-0.5 font-mono text-[9px] select-text">
              {events.slice(-12).map((ev, i) => (
                <div key={`${ev.ts}_${i}`} className="flex gap-1.5 text-slate-300 leading-tight">
                  <span className="text-slate-500 shrink-0">{formatClock(ev.ts)}</span>
                  <span className="truncate">{ev.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Collapsible Error Detail */}
      {job.status === "error" && job.error && (
        <div className="text-[10px] text-red-300 bg-red-950/35 border border-red-500/30 rounded px-2 py-1 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-mono text-[9px]">{summarizeError(job.error)}</span>
            {job.error.includes("\n") && (
              <button
                type="button"
                onClick={() => setShowTraceback(!showTraceback)}
                className="text-[9px] text-red-200 underline shrink-0"
              >
                {showTraceback ? "Hide" : "Traceback"}
              </button>
            )}
          </div>
          {showTraceback && (
            <pre className="text-[9px] font-mono text-red-200/90 whitespace-pre-wrap break-words max-h-36 overflow-y-auto pt-1 border-t border-red-500/20 select-text">
              {job.error}
            </pre>
          )}
        </div>
      )}

      {/* Completed Output Actions */}
      {job.status === "done" && job.outputPath && (
        <div className="pt-1.5 border-t border-studio-border/60 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onOpen(job.outputPath!)}
            title={`Open ${job.outputPath}`}
            className="flex-1 px-2 py-1 rounded bg-studio-marigold/15 hover:bg-studio-marigold/25 border border-studio-marigold/40 text-studio-marigold text-[10px] font-medium flex items-center justify-center gap-1"
          >
            <Play className="w-3 h-3" /> Open MP4
          </button>
          <button
            type="button"
            onClick={() => onReveal(job.outputPath!)}
            title={`Reveal ${job.outputPath} in Finder`}
            className="flex-1 px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-slate-200 text-[10px] font-medium flex items-center justify-center gap-1"
          >
            <FolderOpen className="w-3 h-3" /> Finder
          </button>
        </div>
      )}
    </div>
  );
}

export const ActivityDrawer: React.FC = () => {
  const showActivityDrawer = useStudioStore((s) => s.showActivityDrawer);
  const setShowActivityDrawer = useStudioStore((s) => s.setShowActivityDrawer);
  const jobs = useStudioStore((s) => s.jobs);
  const telemetry = useStudioStore((s) => s.telemetry);
  const cpuHistory = useStudioStore((s) => s.cpuHistory);
  const oricoMounted = useStudioStore((s) => s.oricoMounted);
  const rawDriveLabel = useStudioStore((s) => s.rawDriveLabel);
  const agentActivity = useStudioStore((s) => s.agentActivity);
  const refreshJobs = useStudioStore((s) => s.refreshJobs);
  const refreshActivity = useStudioStore((s) => s.refreshActivity);
  const clearFinishedJobs = useStudioStore((s) => s.clearFinishedJobs);
  const cancelJob = useStudioStore((s) => s.cancelJob);
  const purgeConformCache = useStudioStore((s) => s.purgeConformCache);
  const setAutoPurgeConform = useStudioStore((s) => s.setAutoPurgeConform);
  const revealFile = useStudioStore((s) => s.revealFile);

  const [now, setNow] = useState(() => Date.now());
  const [purging, setPurging] = useState(false);

  const hasActiveJobs = jobs.some((j) => j.status === "queued" || j.status === "running");
  const finishedJobCount = jobs.filter(
    (j) => j.status === "done" || j.status === "error" || j.status === "cancelled"
  ).length;

  useEffect(() => {
    if (!showActivityDrawer) return;
    void refreshJobs();
    void refreshActivity();
  }, [showActivityDrawer, refreshJobs, refreshActivity]);

  useEffect(() => {
    if (!showActivityDrawer) return;
    const id = window.setInterval(() => setNow(Date.now()), hasActiveJobs ? 1000 : 5000);
    return () => window.clearInterval(id);
  }, [showActivityDrawer, hasActiveJobs]);

  if (!showActivityDrawer) return null;

  const cpuPct = telemetry?.cpuPct ?? 0;
  const ramUsedGb = telemetry?.ramUsedGb ?? 0;
  const ramTotalGb = telemetry?.ramTotalGb ?? 16;
  const ramPct = ramTotalGb > 0 ? Math.min(100, Math.round((ramUsedGb / ramTotalGb) * 100)) : 0;
  const activeEngine: ComputeEngineBadge = telemetry?.activeEngine ?? "Idle";
  const activeProcesses = telemetry?.activeProcesses ?? [];
  const conformCacheMb = telemetry?.conformCacheMb ?? 0;
  const autoPurge = telemetry?.autoPurgeConformAfterMaster ?? false;

  const handlePurge = async () => {
    setPurging(true);
    await purgeConformCache();
    setPurging(false);
  };

  return (
    <aside className="w-[356px] shrink-0 bg-[#11131A] border-l border-studio-border flex flex-col min-h-0 select-none">
      {/* Drawer Header */}
      <div className="h-10 shrink-0 px-3 border-b border-studio-border flex items-center justify-between gap-2 bg-studio-panel">
        <div className="flex items-center gap-1.5">
          <Activity className="w-3.5 h-3.5 text-studio-marigold" />
          <span className="text-xs font-semibold text-white">Activity & Compute</span>
          {hasActiveJobs && (
            <span className="px-1.5 py-0.2 rounded-full bg-studio-marigold/20 text-studio-marigold border border-studio-marigold/40 text-[9px] font-mono">
              {jobs.filter((j) => j.status === "queued" || j.status === "running").length} active
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              void refreshJobs();
              void refreshActivity();
            }}
            title="Refresh jobs, telemetry & activity"
            className="p-1 rounded hover:bg-studio-bg text-slate-400 hover:text-white"
          >
            <RefreshCw className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setShowActivityDrawer(false)}
            title="Close Activity sidebar"
            className="p-1 rounded hover:bg-studio-bg text-slate-400 hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-4">
        {/* 1. Compute Telemetry Card */}
        <section className="rounded-lg bg-studio-panel border border-studio-border p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
              <Cpu className="w-3 h-3" /> Compute Telemetry
            </span>
            <span
              className={`px-1.5 py-0.5 rounded border text-[9px] font-mono ${engineBadgeStyle(
                activeEngine
              )}`}
            >
              {activeEngine}
            </span>
          </div>

          {/* CPU Bar + Live 48s Sparkline */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] font-mono gap-2">
              <span className="text-slate-400">CPU</span>
              <div className="flex items-center gap-2">
                <CpuSparkline values={cpuHistory} />
                <span className={cpuPct >= 85 ? "text-amber-300" : "text-slate-200"}>
                  {cpuPct}%
                </span>
              </div>
            </div>
            <div className="h-1.5 bg-studio-bg rounded-full overflow-hidden">
              <div
                style={{ width: `${Math.min(100, Math.max(2, cpuPct))}%` }}
                className={`h-full transition-all duration-500 ${
                  cpuPct >= 85 ? "bg-amber-400" : "bg-sky-400"
                }`}
              />
            </div>
          </div>

          {/* RAM Bar */}
          <div className="space-y-1">
            <div className="flex justify-between text-[10px] font-mono">
              <span className="text-slate-400">RAM</span>
              <span className="text-slate-200">
                {ramUsedGb.toFixed(1)} / {ramTotalGb.toFixed(0)} GB
              </span>
            </div>
            <div className="h-1.5 bg-studio-bg rounded-full overflow-hidden">
              <div
                style={{ width: `${ramPct}%` }}
                className={`h-full transition-all duration-500 ${
                  ramPct >= 88 ? "bg-red-400" : "bg-violet-400"
                }`}
              />
            </div>
          </div>

          {/* Live Active Media / ML Workers */}
          <div className="pt-2 border-t border-studio-border/70 space-y-1">
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-slate-400">Active Workers</span>
              <span className="font-mono text-[9px] text-slate-500">
                {activeProcesses.length > 0 ? `${activeProcesses.length} running` : "Idle"}
              </span>
            </div>
            {activeProcesses.length > 0 ? (
              <div className="space-y-0.5 max-h-20 overflow-y-auto">
                {activeProcesses.slice(0, 6).map((proc) => (
                  <div
                    key={proc.pid}
                    className="flex items-center justify-between text-[9px] font-mono bg-[#0C0E14] rounded px-1.5 py-0.5 border border-studio-border/50"
                  >
                    <span className="text-emerald-300 truncate">{proc.label}</span>
                    <span className="text-slate-400 shrink-0 ml-2">
                      {proc.cpuPct.toFixed(0)}% · #{proc.pid}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[9px] font-mono text-slate-500">
                No ffmpeg / Python / Chrome render workers active
              </div>
            )}
          </div>

          {/* External Raw Drive + SSD Conform Cache */}
          <div className="pt-2 border-t border-studio-border/70 space-y-2">
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-slate-400 flex items-center gap-1">
                <HardDrive className="w-3 h-3" /> {rawDriveLabel} Drive
              </span>
              <span
                className={`font-mono px-1.5 py-0.5 rounded ${
                  oricoMounted
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-amber-500/15 text-amber-300"
                }`}
              >
                {oricoMounted ? "Mounted (4K Ready)" : "Unmounted (Proxy)"}
              </span>
            </div>

            <div className="flex items-center justify-between text-[10px] gap-2">
              <div className="text-slate-400">
                SSD Conform Cache:{" "}
                <span className="font-mono text-slate-200">
                  {conformCacheMb.toFixed(1)} MB
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handlePurge()}
                disabled={purging || conformCacheMb === 0}
                className="px-2 py-0.5 rounded bg-studio-bg hover:bg-red-500/15 border border-studio-border hover:border-red-500/40 text-slate-300 hover:text-red-300 text-[10px] flex items-center gap-1 disabled:opacity-40"
              >
                <Trash2 className="w-2.5 h-2.5" />
                {purging ? "Purging…" : "Purge Cache"}
              </button>
            </div>

            <label className="flex items-center gap-1.5 text-[10px] text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={autoPurge}
                onChange={(e) => void setAutoPurgeConform(e.target.checked)}
                className="accent-studio-marigold rounded"
              />
              <span>Auto-purge conform staging after master export</span>
            </label>
          </div>
        </section>

        {/* 2. Jobs Queue & History */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Render & ML Jobs ({jobs.length})
            </span>
            {finishedJobCount > 0 && (
              <button
                type="button"
                onClick={() => void clearFinishedJobs()}
                title="Remove completed, cancelled, and failed jobs from list"
                className="text-[9px] px-1.5 py-0.5 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-slate-400 hover:text-slate-200"
              >
                Clear finished ({finishedJobCount})
              </button>
            )}
          </div>

          {jobs.length === 0 ? (
            <div className="rounded-md bg-studio-panel/60 border border-studio-border/60 p-3 text-[11px] text-slate-500 text-center">
              No background renders or ML jobs yet.
            </div>
          ) : (
            <div className="space-y-2">
              {jobs.slice(0, 15).map((job) => (
                <JobCard
                  key={job.jobId}
                  job={job}
                  now={now}
                  onCancel={() => void cancelJob(job.jobId)}
                  onOpen={(p) => void revealFile(p, "open")}
                  onReveal={(p) => void revealFile(p, "reveal")}
                />
              ))}
            </div>
          )}
        </section>

        {/* 3. Live Agent & Timeline Revision Activity */}
        <section className="space-y-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Agent & Edit Activity ({agentActivity.length})
          </span>

          {agentActivity.length === 0 ? (
            <div className="rounded-md bg-studio-panel/60 border border-studio-border/60 p-3 text-[11px] text-slate-500 text-center">
              Live MCP edits and timeline revisions appear here in real time.
            </div>
          ) : (
            <div className="space-y-1.5">
              {agentActivity.slice(0, 25).map((ev) => {
                const shortProj = ev.projectId.includes("__")
                  ? ev.projectId.split("__").slice(1).join("__")
                  : ev.projectId;
                return (
                  <div
                    key={ev.id}
                    className="rounded bg-studio-panel/80 border border-studio-border/70 px-2.5 py-1.5 text-[10px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1 font-semibold">
                        {ev.actor === "agent" ? (
                          <Bot className="w-3 h-3 text-studio-marigold" />
                        ) : (
                          <User className="w-3 h-3 text-sky-400" />
                        )}
                        <span
                          className={
                            ev.actor === "agent" ? "text-studio-marigold" : "text-sky-300"
                          }
                        >
                          {ev.actor === "agent" ? "Agent" : "You"}
                        </span>
                        {ev.revision > 0 && (
                          <span className="font-mono text-slate-500">Rev {ev.revision}</span>
                        )}
                      </span>
                      <span className="font-mono text-[9px] text-slate-500">
                        {formatRelativeTime(ev.ts, now)}
                      </span>
                    </div>
                    <div className="text-slate-200 mt-0.5 leading-snug break-words">
                      {ev.summary}
                    </div>
                    {shortProj && (
                      <div className="text-[9px] font-mono text-slate-500 truncate mt-0.5">
                        {shortProj}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
};
