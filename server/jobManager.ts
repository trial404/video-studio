import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sseBus } from "./sseBus";
import { RAW_DRIVE_LABEL } from "./config";
import { isRawDriveMounted } from "./projectStore";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const JOBS_FILE = path.join(REPO_ROOT, "data", "jobs.json");
export const CONFORM_CACHE_DIR = path.join(REPO_ROOT, "data", "cache", "conform");
const MAX_PERSISTED_JOBS = 100;

export type JobStatus = "queued" | "running" | "awaiting_user_input" | "done" | "error" | "cancelled";

export type ComputeEngineBadge =
  | "VideoToolbox GPU"
  | "Remotion Chrome"
  | "Remotion Spot-Scene"
  | "Apple Silicon MPS"
  | "Audio DSP"
  | "Idle";

export interface JobStageEntry {
  id: string;
  label: string;
  status: "pending" | "running" | "done" | "error" | "skipped";
  detail?: string;
}

export interface JobLogEvent {
  ts: number;
  text: string;
}

export interface JobRecord {
  jobId: string;
  projectId: string;
  jobType: string;
  label: string;
  status: JobStatus;
  pct: number;
  stage: string;
  stages: JobStageEntry[];
  events?: JobLogEvent[];
  engine: ComputeEngineBadge;
  startedAt: string;
  finishedAt?: string;
  fps?: number;
  etaSec?: number;
  outputPath?: string;
  result?: unknown;
  error?: string;
  pid?: number;
}

export interface ActiveProcessEntry {
  pid: number;
  label: string;
  cpuPct: number;
}

export interface ActivityFeedEntry {
  id: string;
  projectId: string;
  revision: number;
  actor: "agent" | "user";
  summary: string;
  tool?: string;
  ts: number;
}

export interface ComputeTelemetry {
  cpuPct: number;
  ramUsedGb: number;
  ramTotalGb: number;
  activeEngine: ComputeEngineBadge;
  activeJobCount: number;
  activeProcesses: ActiveProcessEntry[];
  oricoMounted: boolean;
  rawDriveMounted: boolean;
  rawDriveLabel: string;
  conformCacheMb: number;
  autoPurgeConformAfterMaster: boolean;
  ts: number;
}

export interface JobRunContext {
  jobId: string;
  signal: AbortSignal;
  update: (patch: Partial<JobRecord>) => void;
  setStageStatus: (
    stageId: string,
    status: JobStageEntry["status"],
    detail?: string
  ) => void;
  registerPid: (pid: number | undefined) => void;
}

export class JobCancelledError extends Error {
  constructor(jobId: string) {
    super(`Job cancelled: ${jobId}`);
    this.name = "JobCancelledError";
  }
}

interface PersistedJobsStore {
  schemaVersion: 1;
  autoPurgeConformAfterMaster: boolean;
  jobs: JobRecord[];
}

function getCpuTimes(): { idle: number; total: number } {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total +=
      cpu.times.user +
      cpu.times.nice +
      cpu.times.sys +
      cpu.times.irq +
      cpu.times.idle;
  }
  return { idle, total };
}

export function getConformCacheStats(): { bytes: number; fileCount: number } {
  if (!fs.existsSync(CONFORM_CACHE_DIR)) return { bytes: 0, fileCount: 0 };
  let bytes = 0;
  let fileCount = 0;
  try {
    for (const ent of fs.readdirSync(CONFORM_CACHE_DIR, { withFileTypes: true })) {
      if (!ent.isFile() || ent.name.startsWith(".")) continue;
      try {
        const st = fs.statSync(path.join(CONFORM_CACHE_DIR, ent.name));
        bytes += st.size;
        fileCount += 1;
      } catch {
        // ignore race
      }
    }
  } catch {
    // ignore
  }
  return { bytes, fileCount };
}

export function purgeConformCache(maxBytes = 0): { freedBytes: number; remainingBytes: number; deletedCount: number } {
  if (!fs.existsSync(CONFORM_CACHE_DIR)) {
    return { freedBytes: 0, remainingBytes: 0, deletedCount: 0 };
  }
  const files: Array<{ fullPath: string; size: number; mtimeMs: number }> = [];
  for (const ent of fs.readdirSync(CONFORM_CACHE_DIR, { withFileTypes: true })) {
    if (!ent.isFile() || ent.name.startsWith(".")) continue;
    const fullPath = path.join(CONFORM_CACHE_DIR, ent.name);
    try {
      const st = fs.statSync(fullPath);
      files.push({ fullPath, size: st.size, mtimeMs: st.mtimeMs });
    } catch {
      // ignore
    }
  }
  // Oldest first for LRU pruning
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  let freedBytes = 0;
  let deletedCount = 0;
  for (const f of files) {
    if (totalBytes <= maxBytes) break;
    try {
      fs.unlinkSync(f.fullPath);
      totalBytes -= f.size;
      freedBytes += f.size;
      deletedCount += 1;
    } catch {
      // ignore busy file
    }
  }
  return { freedBytes, remainingBytes: Math.max(0, totalBytes), deletedCount };
}

let seq = 0;

class JobManager {
  private jobs = new Map<string, JobRecord>();
  private controllers = new Map<string, AbortController>();
  private activePids = new Map<string, Set<number>>();
  private promises = new Map<string, Promise<unknown>>();
  private persistTimer: NodeJS.Timeout | null = null;
  private telemetryTimer: NodeJS.Timeout | null = null;
  private prevCpu = getCpuTimes();
  private lastCpuPct = 0;
  private lastMacRamUsedGb: number | null = null;
  private activeProcesses: ActiveProcessEntry[] = [];
  private activityFeed: ActivityFeedEntry[] = [];
  private autoPurgeConformAfterMaster = false;

  constructor() {
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(JOBS_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(JOBS_FILE, "utf8")) as PersistedJobsStore;
      this.autoPurgeConformAfterMaster = Boolean(raw.autoPurgeConformAfterMaster);
      const list = Array.isArray(raw.jobs) ? raw.jobs : [];
      for (const j of list.slice(0, MAX_PERSISTED_JOBS)) {
        // Any job left running/queued before server restart is no longer alive
        if (j.status === "running" || j.status === "queued" || j.status === "awaiting_user_input") {
          j.status = "cancelled";
          j.stage = "Interrupted by server restart";
          j.finishedAt = new Date().toISOString();
          j.pid = undefined;
        }
        this.jobs.set(j.jobId, j);
      }
    } catch {
      // ignore corrupt jobs.json
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistSync();
    }, 250);
    this.persistTimer.unref?.();
  }

  private persistSync(): void {
    try {
      fs.mkdirSync(path.dirname(JOBS_FILE), { recursive: true });
      const ordered = this.listJobs().slice(0, MAX_PERSISTED_JOBS);
      const payload: PersistedJobsStore = {
        schemaVersion: 1,
        autoPurgeConformAfterMaster: this.autoPurgeConformAfterMaster,
        jobs: ordered,
      };
      const tmp = `${JOBS_FILE}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", "utf8");
      fs.renameSync(tmp, JOBS_FILE);
    } catch {
      // non-fatal
    }
  }

  getAutoPurgeConformAfterMaster(): boolean {
    return this.autoPurgeConformAfterMaster;
  }

  setAutoPurgeConformAfterMaster(enabled: boolean): void {
    this.autoPurgeConformAfterMaster = Boolean(enabled);
    this.schedulePersist();
    this.broadcastTelemetry();
  }

  listJobs(filter?: {
    projectId?: string;
    status?: JobStatus;
    limit?: number;
  }): JobRecord[] {
    let arr = Array.from(this.jobs.values());
    if (filter?.projectId) {
      arr = arr.filter((j) => j.projectId === filter.projectId);
    }
    if (filter?.status) {
      arr = arr.filter((j) => j.status === filter.status);
    }
    arr.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    if (filter?.limit && filter.limit > 0) {
      arr = arr.slice(0, filter.limit);
    }
    return arr;
  }

  getJob(jobId: string): JobRecord | undefined {
    return this.jobs.get(jobId);
  }

  getJobPromise(jobId: string): Promise<unknown> | undefined {
    return this.promises.get(jobId);
  }

  clearFinishedJobs(): { removedCount: number; remainingCount: number } {
    let removedCount = 0;
    for (const [id, job] of this.jobs.entries()) {
      if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
        this.jobs.delete(id);
        this.controllers.delete(id);
        this.activePids.delete(id);
        this.promises.delete(id);
        removedCount += 1;
      }
    }
    this.schedulePersist();
    this.broadcastTelemetry();
    return { removedCount, remainingCount: this.jobs.size };
  }

  recordActivity(entry: Omit<ActivityFeedEntry, "id" | "ts"> & { ts?: number }): ActivityFeedEntry {
    const full: ActivityFeedEntry = {
      id: `act_${Date.now()}_${++seq}`,
      projectId: entry.projectId,
      revision: entry.revision,
      actor: entry.actor,
      summary: entry.summary,
      ...(entry.tool ? { tool: entry.tool } : {}),
      ts: entry.ts ?? Date.now(),
    };
    this.activityFeed = [full, ...this.activityFeed].slice(0, 80);
    sseBus.broadcast("activity_event", full);
    return full;
  }

  getLiveActivity(projectId?: string, limit = 40): ActivityFeedEntry[] {
    const filtered = projectId
      ? this.activityFeed.filter((e) => !e.projectId || e.projectId === projectId)
      : this.activityFeed;
    return filtered.slice(0, limit);
  }

  private broadcastJob(job: JobRecord): void {
    sseBus.broadcast("job_progress", {
      ...job,
    });
  }

  updateJob(jobId: string, patch: Partial<JobRecord>): JobRecord | undefined {
    const existing = this.jobs.get(jobId);
    if (!existing) return undefined;
    // Never overwrite a cancelled job with running progress
    if (existing.status === "cancelled" && patch.status === "running") {
      return existing;
    }
    let nextEvents = existing.events ? [...existing.events] : [];
    if (patch.stage && patch.stage.trim()) {
      const cleanLine = patch.stage.split("\n")[0].trim().slice(0, 140);
      const lastText = nextEvents.length > 0 ? nextEvents[nextEvents.length - 1].text : "";
      if (cleanLine && cleanLine !== lastText) {
        nextEvents.push({ ts: Date.now(), text: cleanLine });
        if (nextEvents.length > 25) {
          nextEvents = nextEvents.slice(nextEvents.length - 25);
        }
      }
    }
    const updated: JobRecord = {
      ...existing,
      ...patch,
      stages: patch.stages ?? existing.stages,
      events: nextEvents,
    };
    this.jobs.set(jobId, updated);
    this.broadcastJob(updated);
    this.schedulePersist();
    return updated;
  }

  enqueueJob<T>(params: {
    projectId: string;
    jobType: string;
    label?: string;
    engine?: ComputeEngineBadge;
    stages?: JobStageEntry[];
    runner: (ctx: JobRunContext) => Promise<T>;
  }): { job: JobRecord; promise: Promise<T> } {
    const jobId = `job_${params.jobType}_${Date.now()}_${++seq}`;
    const controller = new AbortController();
    this.controllers.set(jobId, controller);
    this.activePids.set(jobId, new Set());

    const job: JobRecord = {
      jobId,
      projectId: params.projectId,
      jobType: params.jobType,
      label: params.label ?? params.jobType,
      status: "queued",
      pct: 0,
      stage: "Queued",
      stages: params.stages ? structuredClone(params.stages) : [],
      events: [{ ts: Date.now(), text: `Queued ${params.label ?? params.jobType}` }],
      engine: params.engine ?? "Idle",
      startedAt: new Date().toISOString(),
    };
    this.jobs.set(jobId, job);
    this.broadcastJob(job);
    this.schedulePersist();

    const ctx: JobRunContext = {
      jobId,
      signal: controller.signal,
      update: (patch) => {
        this.updateJob(jobId, patch);
      },
      setStageStatus: (stageId, status, detail) => {
        const cur = this.jobs.get(jobId);
        if (!cur) return;
        const nextStages = cur.stages.map((st) =>
          st.id === stageId
            ? { ...st, status, ...(detail !== undefined ? { detail } : {}) }
            : st
        );
        this.updateJob(jobId, { stages: nextStages });
      },
      registerPid: (pid) => {
        const set = this.activePids.get(jobId);
        if (set && pid) set.add(pid);
        this.updateJob(jobId, { pid });
      },
    };

    const promise = (async (): Promise<T> => {
      // Yield a microtask so callers returning immediately see "queued" cleanly
      await Promise.resolve();
      if (controller.signal.aborted) {
        throw new JobCancelledError(jobId);
      }
      this.updateJob(jobId, { status: "running", stage: `Starting ${job.label}` });

      try {
        const result = await params.runner(ctx);
        if (controller.signal.aborted || this.jobs.get(jobId)?.status === "cancelled") {
          throw new JobCancelledError(jobId);
        }
        const outObj = result as Record<string, unknown> | null | undefined;
        const outputPath =
          (typeof outObj?.outputPath === "string" ? outObj.outputPath : undefined) ??
          (typeof outObj?.cover9x16Path === "string" ? outObj.cover9x16Path : undefined) ??
          (typeof outObj?.mattePath === "string" ? outObj.mattePath : undefined) ??
          (typeof outObj?.stabilizedPath === "string" ? outObj.stabilizedPath : undefined) ??
          this.jobs.get(jobId)?.outputPath;

        const cur = this.jobs.get(jobId);
        const doneStages = (cur?.stages ?? []).map((st) =>
          st.status === "running" || st.status === "pending"
            ? { ...st, status: "done" as const }
            : st
        );

        this.updateJob(jobId, {
          status: "done",
          pct: 100,
          stage: outputPath ? `Complete: ${path.basename(outputPath)}` : "Complete",
          stages: doneStages,
          outputPath,
          result,
          etaSec: 0,
          finishedAt: new Date().toISOString(),
          pid: undefined,
        });
        // Notify library so RendersLibraryModal picks up newly rendered MP4 immediately
        if (params.jobType === "render-video") {
          sseBus.broadcast("projects_changed", { ts: Date.now() });
        }
        return result;
      } catch (err) {
        if (
          err instanceof JobCancelledError ||
          controller.signal.aborted ||
          this.jobs.get(jobId)?.status === "cancelled"
        ) {
          this.updateJob(jobId, {
            status: "cancelled",
            stage: "Cancelled by user",
            finishedAt: new Date().toISOString(),
            etaSec: undefined,
            pid: undefined,
          });
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        const cur = this.jobs.get(jobId);
        const errStages = (cur?.stages ?? []).map((st) =>
          st.status === "running" ? { ...st, status: "error" as const, detail: msg } : st
        );
        this.updateJob(jobId, {
          status: "error",
          stage: `Failed: ${msg}`,
          stages: errStages,
          error: msg,
          etaSec: undefined,
          finishedAt: new Date().toISOString(),
          pid: undefined,
        });
        throw err;
      } finally {
        this.controllers.delete(jobId);
        this.activePids.delete(jobId);
        this.promises.delete(jobId);
        this.broadcastTelemetry();
      }
    })();

    // Prevent unhandled rejection crashes for background fire-and-forget callers
    promise.catch(() => {});
    this.promises.set(jobId, promise);
    return { job, promise };
  }

  cancelJob(jobId: string): { ok: boolean; job?: JobRecord; error?: string } {
    const job = this.jobs.get(jobId);
    if (!job) return { ok: false, error: `Job not found: ${jobId}` };
    if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
      return { ok: true, job };
    }

    const controller = this.controllers.get(jobId);
    controller?.abort();

    const pids = this.activePids.get(jobId);
    if (pids) {
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGTERM");
          setTimeout(() => {
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              // already exited
            }
          }, 1500).unref?.();
        } catch {
          // already exited
        }
      }
    }

    const updated = this.updateJob(jobId, {
      status: "cancelled",
      stage: "Cancelled by user",
      finishedAt: new Date().toISOString(),
      etaSec: undefined,
      pid: undefined,
    });
    return { ok: true, job: updated };
  }

  private sampleMacRamAsync(): void {
    if (process.platform !== "darwin") return;
    execFile("vm_stat", { timeout: 1500 }, (err, stdout) => {
      if (err || !stdout) return;
      const pageMatch = /page size of (\d+) bytes/i.exec(stdout);
      const pageSize = pageMatch ? Number(pageMatch[1]) : 16384;
      const readPages = (label: string): number => {
        const re = new RegExp(`${label}:\\s+(\\d+)`, "i");
        const m = re.exec(stdout);
        return m ? Number(m[1]) : 0;
      };
      const active = readPages("Pages active");
      const wired = readPages("Pages wired down");
      const compressed = readPages("Pages occupied by compressor");
      const usedBytes = (active + wired + compressed) * pageSize;
      if (usedBytes > 0) {
        this.lastMacRamUsedGb = Math.round((usedBytes / 1024 ** 3) * 10) / 10;
      }
    });
  }

  private sampleActiveProcessesAsync(): void {
    execFile("ps", ["-axo", "pid,%cpu,command"], { timeout: 1500 }, (err, stdout) => {
      if (err || !stdout) return;
      const found: ActiveProcessEntry[] = [];
      for (const rawLine of stdout.split("\n").slice(1)) {
        const m = /^\s*(\d+)\s+([\d.]+)\s+(.+)$/.exec(rawLine);
        if (!m) continue;
        const pid = Number(m[1]);
        const cpuPct = Math.round(Number(m[2]) * 10) / 10;
        const cmd = m[3].trim();
        let label = "";
        if (/\bffmpeg\b/.test(cmd)) {
          if (cmd.includes("h264_videotoolbox")) label = "ffmpeg (VideoToolbox GPU)";
          else if (cmd.includes("libx264")) label = "ffmpeg (x264 CPU)";
          else if (cmd.includes("ebur128") || cmd.includes("alimiter") || cmd.includes("loudnorm"))
            label = "ffmpeg (audio DSP)";
          else label = "ffmpeg";
        } else if (/\bffprobe\b/.test(cmd)) {
          label = "ffprobe";
        } else if (cmd.includes("video-studio/python/")) {
          const sm = /video-studio\/python\/([^\s/]+\.py)/.exec(cmd);
          label = sm ? `python ${sm[1]}` : "python (video-studio)";
        } else if (/chrome-headless-shell|chromium/i.test(cmd) && cpuPct >= 1.0) {
          label = "Remotion Chrome";
        }
        if (label) {
          found.push({ pid, label, cpuPct });
        }
      }
      found.sort((a, b) => b.cpuPct - a.cpuPct);
      this.activeProcesses = found.slice(0, 12);
    });
  }

  getTelemetry(): ComputeTelemetry {
    const curCpu = getCpuTimes();
    const dIdle = curCpu.idle - this.prevCpu.idle;
    const dTotal = curCpu.total - this.prevCpu.total;
    if (dTotal > 0) {
      this.lastCpuPct = Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100)));
      this.prevCpu = curCpu;
    }

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const ramTotalGb = Math.round((totalMem / 1024 ** 3) * 10) / 10;
    const fallbackUsed = Math.round(((totalMem - freeMem) / 1024 ** 3) * 10) / 10;
    const ramUsedGb =
      this.lastMacRamUsedGb !== null
        ? Math.min(ramTotalGb, this.lastMacRamUsedGb)
        : fallbackUsed;

    const running = Array.from(this.jobs.values()).filter(
      (j) => j.status === "running" || j.status === "queued"
    );
    const activeEngine: ComputeEngineBadge =
      running.find((j) => j.engine !== "Idle")?.engine ??
      (this.activeProcesses.some((p) => p.label.includes("VideoToolbox"))
        ? "VideoToolbox GPU"
        : this.activeProcesses.some((p) => p.label.includes("Remotion Chrome"))
          ? "Remotion Chrome"
          : this.activeProcesses.some((p) => p.label.includes("audio"))
            ? "Audio DSP"
            : "Idle");

    const cacheStats = getConformCacheStats();
    const conformCacheMb = Math.round((cacheStats.bytes / (1024 * 1024)) * 10) / 10;

    return {
      cpuPct: this.lastCpuPct,
      ramUsedGb,
      ramTotalGb,
      activeEngine,
      activeJobCount: running.length,
      activeProcesses: this.activeProcesses,
      oricoMounted: isRawDriveMounted(),
      rawDriveMounted: isRawDriveMounted(),
      rawDriveLabel: RAW_DRIVE_LABEL,
      conformCacheMb,
      autoPurgeConformAfterMaster: this.autoPurgeConformAfterMaster,
      ts: Date.now(),
    };
  }

  broadcastTelemetry(): void {
    sseBus.broadcast("compute_telemetry", this.getTelemetry());
  }

  startTelemetryLoop(intervalMs = 2000): void {
    if (this.telemetryTimer) return;
    this.sampleMacRamAsync();
    this.sampleActiveProcessesAsync();
    this.telemetryTimer = setInterval(() => {
      this.sampleMacRamAsync();
      this.sampleActiveProcessesAsync();
      this.broadcastTelemetry();
    }, intervalMs);
    this.telemetryTimer.unref?.();
  }

  stop(): void {
    if (this.telemetryTimer) {
      clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
    this.persistSync();
  }
}

export const jobManager = new JobManager();
