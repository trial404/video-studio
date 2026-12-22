import { create } from "zustand";
import type { PlayerRef } from "@remotion/player";
import type {
  AudioFxConfig,
  ProjectDocument,
  StudioOp,
  TimelineItem,
  TrackId,
} from "@shared/schema";
import { applyStudioOps } from "@shared/ops";
import type { ReferenceCard, ReferenceIndexEntry } from "@shared/refSchema";

export type WorkspaceTab = "batch" | "editor" | "finish" | "references";
export type SafeZoneMode = "off" | "reels" | "grid34";

export interface ProjectSummary {
  projectId: string;
  title: string;
  dayFolder: string;
  slug?: string;
  editDir?: string;
  projectJsonPath?: string;
  revision?: number;
  updatedAt?: string;
  mtimeMs?: number;
}

export interface AvailableDaySummary {
  dayFolder: string;
  rawDayFolder?: string;
  hasShotLog?: boolean;
  hasManifest?: boolean;
}

export interface SkippedProjectEntry {
  folder: string;
  reason: string;
}

export interface RenderedVideoEntry {
  id: string;
  dayFolder: string;
  slug: string;
  filename: string;
  path: string;
  sizeBytes: number;
  mtimeMs: number;
  hasProjectJson: boolean;
  category: "master" | "proxy" | "trial" | "demo";
}

export type JobStatus = "awaiting_user_input" | "queued" | "running" | "done" | "error" | "cancelled";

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

export interface ComputeTelemetry {
  cpuPct: number;
  ramUsedGb: number;
  ramTotalGb: number;
  activeEngine: ComputeEngineBadge;
  activeJobCount: number;
  activeProcesses?: ActiveProcessEntry[];
  oricoMounted: boolean;
  rawDriveMounted?: boolean;
  rawDriveLabel?: string;
  conformCacheMb: number;
  autoPurgeConformAfterMaster: boolean;
  ts: number;
}

export interface AgentActivityEntry {
  id: string;
  projectId: string;
  revision: number;
  actor: "agent" | "user";
  summary: string;
  tool?: string;
  ts: number;
}

export interface ActiveJobState {
  jobId: string;
  jobType: string;
  pct: number;
  stage: string;
  status: JobStatus;
  error?: string;
  result?: unknown;
}

export interface StudioToast {
  id: string;
  text: string;
  actor?: "user" | "agent" | "system";
  canUndo?: boolean;
  tone?: "info" | "success" | "warning" | "error";
  createdAt: number;
}

export interface HistoryMeta {
  canUndo: boolean;
  canRedo: boolean;
  lastUndoSummary?: string;
  lastUndoActor?: "user" | "agent";
  lastRedoSummary?: string;
  lastRedoActor?: "user" | "agent";
}

interface StudioState {
  activeTab: WorkspaceTab;
  oricoMounted: boolean;
  rawDriveLabel: string;
  sseConnected: boolean;
  loading: boolean;
  error: string | null;

  projects: ProjectSummary[];
  availableDays: AvailableDaySummary[];
  skippedProjects: SkippedProjectEntry[];
  renderedVideos: RenderedVideoEntry[];
  project: ProjectDocument | null;
  history: HistoryMeta;

  // Playback & preview
  currentFrame: number;
  isPlaying: boolean;
  playbackRate: number;
  playerVolume: number;
  playerMuted: boolean;
  loopRange: { startFrame: number; endFrame: number } | null;
  fastPreview: boolean;
  safeZoneMode: SafeZoneMode;
  showRefDrawer: boolean;
  showReviewDrawer: boolean;
  showActivityDrawer: boolean;
  showProjectSidebar: boolean;
  previewBinAssetId: string | null;

  // Selection & timeline UI
  selectedItemId: string | null;
  selectedTrackId: TrackId | null;
  selectedSeamItemId: string | null;
  selectedPinId: string | null;
  selectedReviewNoteId: string | null;
  trimDrawerItemId: string | null;
  timelineRange: { start: number; end: number };
  snapEnabled: boolean;
  lockedItemIds: string[];
  draftTrackGains: Record<string, number>;
  draftAudioFx: Record<string, AudioFxConfig>;
  audioLufsByAssetId: Record<string, { sourceLufs: number; sourceTruePeakDb: number }>;

  // Reference Vault
  references: ReferenceIndexEntry[];
  selectedReference: ReferenceCard | null;

  // Jobs, Compute Telemetry & Agent Activity
  jobs: JobRecord[];
  telemetry: ComputeTelemetry | null;
  cpuHistory: number[];
  agentActivity: AgentActivityEntry[];
  activeJobs: Record<string, ActiveJobState>;
  toasts: StudioToast[];

  // Actions
  setActiveTab: (tab: WorkspaceTab) => void;
  setCurrentFrame: (frame: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  registerPlayerRef: (ref: PlayerRef | null) => void;
  setPlayerVolume: (vol: number) => void;
  setPlayerMuted: (muted: boolean) => void;
  togglePlayback: (e?: React.SyntheticEvent | Event) => void;
  playSync: (e?: React.SyntheticEvent | Event) => void;
  setLoopRange: (range: { startFrame: number; endFrame: number } | null) => void;
  setFastPreview: (fast: boolean) => void;
  cycleSafeZoneMode: () => void;
  setShowRefDrawer: (show: boolean) => void;
  setShowReviewDrawer: (show: boolean) => void;
  setShowActivityDrawer: (show: boolean) => void;
  setShowProjectSidebar: (show: boolean) => void;
  setPreviewBinAssetId: (assetId: string | null) => void;

  selectItem: (itemId: string | null) => void;
  selectTrack: (trackId: TrackId | null) => void;
  selectSeam: (incomingItemId: string | null) => void;
  selectPin: (pinId: string | null) => void;
  selectReviewNote: (noteId: string | null) => void;
  setTrimDrawerItemId: (itemId: string | null) => void;
  setTimelineRange: (updater: { start: number; end: number } | ((prev: { start: number; end: number }) => { start: number; end: number })) => void;
  zoomTimeline: (factor: number) => void;
  setSnapEnabled: (enabled: boolean) => void;
  setDraftTrackGain: (trackId: string, gainDb: number | null) => void;
  setDraftAudioFx: (key: string, fx: AudioFxConfig | null) => void;
  refreshAudioLufs: (projectId?: string) => Promise<void>;

  pushToast: (toast: Omit<StudioToast, "id" | "createdAt">) => void;
  dismissToast: (id: string) => void;

  init: () => Promise<void>;
  refreshHealth: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  loadProject: (projectId: string) => Promise<void>;
  createProject: (params: { dayFolder: string; slug: string; title: string; fps?: 24 | 30 }) => Promise<ProjectDocument | null>;
  applyOps: (ops: StudioOp[], summary?: string) => Promise<boolean>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  lockItems: (itemIds: string[], ttlMs?: number) => Promise<void>;
  runJob: (jobType: string, payload?: Record<string, unknown>) => Promise<unknown>;
  refreshJobs: () => Promise<void>;
  refreshActivity: () => Promise<void>;
  clearFinishedJobs: () => Promise<void>;
  cancelJob: (jobId: string) => Promise<boolean>;
  purgeConformCache: () => Promise<void>;
  setAutoPurgeConform: (enabled: boolean) => Promise<void>;
  revealFile: (filePath: string, action: "open" | "reveal") => Promise<void>;

  refreshReferences: () => Promise<void>;
  loadReferenceDetail: (refId: string) => Promise<ReferenceCard | null>;
  ingestReference: (payload: Record<string, unknown>) => Promise<unknown>;
}

let eventSource: EventSource | null = null;
let reconnectTimer: number | null = null;
let registeredPlayerRef: PlayerRef | null = null;

function extractHistoryMeta(data: Record<string, unknown> | undefined): HistoryMeta | null {
  if (!data) return null;
  const hist = (data.history ?? data) as Record<string, unknown>;
  if (typeof hist.canUndo === "boolean" || typeof hist.canRedo === "boolean") {
    return {
      canUndo: Boolean(hist.canUndo),
      canRedo: Boolean(hist.canRedo),
      lastUndoSummary: typeof hist.lastUndoSummary === "string" ? hist.lastUndoSummary : undefined,
      lastUndoActor: hist.lastUndoActor === "agent" || hist.lastUndoActor === "user" ? hist.lastUndoActor : undefined,
      lastRedoSummary: typeof hist.lastRedoSummary === "string" ? hist.lastRedoSummary : undefined,
      lastRedoActor: hist.lastRedoActor === "agent" || hist.lastRedoActor === "user" ? hist.lastRedoActor : undefined,
    };
  }
  return null;
}

export function getProjectDurationFrames(project: ProjectDocument | null): number {
  if (!project) return 24 * 30;
  let maxEnd = 0;
  for (const track of project.tracks) {
    for (const item of track.items) {
      const end = item.startFrame + item.durationInFrames;
      if (end > maxEnd) maxEnd = end;
    }
  }
  return Math.max(maxEnd, project.meta.fps * 15);
}

export function findItemById(project: ProjectDocument | null, itemId: string | null): TimelineItem | null {
  if (!project || !itemId) return null;
  for (const track of project.tracks) {
    const found = track.items.find((i) => i.id === itemId);
    if (found) return found;
  }
  return null;
}

function postActiveSession(patch: {
  projectId?: string | null;
  activeTab?: string;
  selectedItemId?: string | null;
  currentFrame?: number;
}) {
  if (typeof window === "undefined") return;
  try {
    void fetch("/api/session/active", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => {});
  } catch {
    // ignore network errors during background session sync
  }
}

export const useStudioStore = create<StudioState>((set, get) => ({
  activeTab: "editor",
  oricoMounted: false,
  rawDriveLabel: "Raw Drive",
  sseConnected: false,
  loading: false,
  error: null,

  projects: [],
  availableDays: [],
  skippedProjects: [],
  renderedVideos: [],
  project: null,
  history: { canUndo: false, canRedo: false },

  currentFrame: 0,
  isPlaying: false,
  playbackRate: 1,
  playerVolume: 1,
  playerMuted: false,
  loopRange: null,
  fastPreview: true,
  safeZoneMode: "off",
  showRefDrawer: false,
  showReviewDrawer: false,
  showActivityDrawer: false,
  showProjectSidebar: false,
  previewBinAssetId: null,

  selectedItemId: null,
  selectedTrackId: null,
  selectedSeamItemId: null,
  selectedPinId: null,
  selectedReviewNoteId: null,
  trimDrawerItemId: null,
  timelineRange: { start: 0, end: 24 * 45 },
  snapEnabled: true,
  lockedItemIds: [],
  draftTrackGains: {},
  draftAudioFx: {},
  audioLufsByAssetId: {},

  references: [],
  selectedReference: null,

  jobs: [],
  telemetry: null,
  cpuHistory: [],
  agentActivity: [],
  activeJobs: {},
  toasts: [],

  setActiveTab: (activeTab) => set({ activeTab }),
  setCurrentFrame: (frame) => set({ currentFrame: Math.max(0, Math.round(frame)) }),
  setIsPlaying: (isPlaying) => set({ isPlaying }),
  setPlaybackRate: (playbackRate) => set({ playbackRate }),
  registerPlayerRef: (ref) => {
    registeredPlayerRef = ref;
    if (ref) {
      const { playerMuted, playerVolume } = get();
      ref.setVolume(playerVolume);
      if (playerMuted) ref.mute();
      else ref.unmute();
    }
  },
  setPlayerVolume: (vol) => {
    const clamped = Math.max(0, Math.min(1, vol));
    set({ playerVolume: clamped, ...(clamped > 0 ? { playerMuted: false } : {}) });
    if (registeredPlayerRef) {
      registeredPlayerRef.setVolume(clamped);
      if (clamped > 0) registeredPlayerRef.unmute();
    }
  },
  setPlayerMuted: (muted) => {
    set({ playerMuted: muted });
    if (registeredPlayerRef) {
      if (muted) registeredPlayerRef.mute();
      else {
        registeredPlayerRef.unmute();
        registeredPlayerRef.setVolume(get().playerVolume);
      }
    }
  },
  togglePlayback: (e) => {
    const player = registeredPlayerRef;
    if (player) {
      if (player.isPlaying()) {
        player.pause();
        set({ isPlaying: false });
      } else {
        const { playerMuted, playerVolume } = get();
        if (!playerMuted) {
          player.unmute();
          player.setVolume(playerVolume);
        } else {
          player.mute();
        }
        player.play(e as React.SyntheticEvent | undefined);
        set({ isPlaying: true });
      }
    } else {
      set((s) => ({ isPlaying: !s.isPlaying }));
    }
  },
  playSync: (e) => {
    const player = registeredPlayerRef;
    if (player) {
      const { playerMuted, playerVolume } = get();
      if (!playerMuted) {
        player.unmute();
        player.setVolume(playerVolume);
      } else {
        player.mute();
      }
      if (!player.isPlaying()) {
        player.play(e as React.SyntheticEvent | undefined);
      }
    }
    set({ isPlaying: true });
  },
  setLoopRange: (loopRange) => set({ loopRange }),
  setFastPreview: (fastPreview) => set({ fastPreview }),
  cycleSafeZoneMode: () =>
    set((s) => ({
      safeZoneMode: s.safeZoneMode === "off" ? "reels" : s.safeZoneMode === "reels" ? "grid34" : "off",
    })),
  setShowRefDrawer: (showRefDrawer) => set({ showRefDrawer }),
  setShowReviewDrawer: (showReviewDrawer) => set({ showReviewDrawer }),
  setShowActivityDrawer: (showActivityDrawer) => set({ showActivityDrawer }),
  setShowProjectSidebar: (showProjectSidebar) => set({ showProjectSidebar }),
  setPreviewBinAssetId: (previewBinAssetId) => set({ previewBinAssetId }),

  selectItem: (itemId) => {
    set({
      selectedItemId: itemId,
      selectedTrackId: null,
      selectedSeamItemId: null,
      selectedPinId: null,
    });
    postActiveSession({
      projectId: get().project?.projectId ?? null,
      activeTab: get().activeTab,
      selectedItemId: itemId,
    });
  },
  selectTrack: (trackId) =>
    set({
      selectedTrackId: trackId,
      selectedItemId: null,
      selectedSeamItemId: null,
      selectedPinId: null,
    }),
  selectSeam: (incomingItemId) =>
    set({
      selectedSeamItemId: incomingItemId,
      selectedItemId: null,
      selectedTrackId: null,
      selectedPinId: null,
    }),
  selectPin: (pinId) =>
    set({
      selectedPinId: pinId,
      selectedItemId: null,
      selectedTrackId: null,
      selectedSeamItemId: null,
    }),
  selectReviewNote: (noteId) => set({ selectedReviewNoteId: noteId }),
  setTrimDrawerItemId: (trimDrawerItemId) => set({ trimDrawerItemId }),

  setTimelineRange: (updater) =>
    set((s) => {
      const next = typeof updater === "function" ? updater(s.timelineRange) : updater;
      const start = Math.max(0, Math.round(next.start));
      const minSpan = 48;
      const end = Math.max(start + minSpan, Math.round(next.end));
      return { timelineRange: { start, end } };
    }),

  zoomTimeline: (factor) =>
    set((s) => {
      const { start, end } = s.timelineRange;
      const span = end - start;
      const center = s.currentFrame >= start && s.currentFrame <= end ? s.currentFrame : (start + end) / 2;
      const newSpan = Math.max(72, Math.min(24 * 600, Math.round(span * factor)));
      const ratio = (center - start) / Math.max(1, span);
      const newStart = Math.max(0, Math.round(center - newSpan * ratio));
      return { timelineRange: { start: newStart, end: newStart + newSpan } };
    }),

  setSnapEnabled: (snapEnabled) => set({ snapEnabled }),
  setDraftTrackGain: (trackId, gainDb) =>
    set((s) => {
      if (gainDb === null) {
        if (!(trackId in s.draftTrackGains)) return s;
        const next = { ...s.draftTrackGains };
        delete next[trackId];
        return { draftTrackGains: next };
      }
      return { draftTrackGains: { ...s.draftTrackGains, [trackId]: gainDb } };
    }),
  setDraftAudioFx: (key, fx) =>
    set((s) => {
      if (fx === null) {
        if (!(key in s.draftAudioFx)) return s;
        const next = { ...s.draftAudioFx };
        delete next[key];
        return { draftAudioFx: next };
      }
      return { draftAudioFx: { ...s.draftAudioFx, [key]: fx } };
    }),
  refreshAudioLufs: async (projectId) => {
    const pid = projectId ?? get().project?.projectId;
    if (!pid) return;
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(pid)}/audio-lufs`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        lufsByAssetId?: Record<string, { sourceLufs: number; sourceTruePeakDb: number }>;
      };
      if (data.lufsByAssetId) {
        set({ audioLufsByAssetId: data.lufsByAssetId });
      }
    } catch {
      // non-fatal
    }
  },

  pushToast: (toast) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    set((s) => ({
      toasts: [...s.toasts.slice(-4), { ...toast, id, createdAt: Date.now() }],
    }));
    window.setTimeout(() => {
      get().dismissToast(id);
    }, 6500);
  },

  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  init: async () => {
    set({ loading: true, error: null });
    await Promise.allSettled([
      get().refreshHealth(),
      get().refreshProjects(),
      get().refreshJobs(),
      get().refreshActivity(),
      get().refreshReferences(),
    ]);

    const { projects, project } = get();
    if (!project && projects.length > 0) {
      let savedId: string | null = null;
      try {
        savedId = window.localStorage?.getItem("vs.lastProjectId") || null;
      } catch {
        savedId = null;
      }
      if (!savedId) {
        try {
          const sRes = await fetch("/api/session/active");
          if (sRes.ok) {
            const sData = (await sRes.json()) as { session?: { projectId?: string | null } };
            savedId = sData.session?.projectId ?? null;
          }
        } catch {
          // ignore
        }
      }
      const mostRecent = [...projects].sort((a, b) =>
        String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
      )[0];
      const preferred =
        (savedId ? projects.find((p) => p.projectId === savedId) : undefined) ??
        mostRecent ??
        projects[0];
      await get().loadProject(preferred.projectId);
    }
    set({ loading: false });

    // Connect SSE
    const connectSse = () => {
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
      try {
        const es = new EventSource("/api/events");
        eventSource = es;
        es.onopen = () => set({ sseConnected: true });
        es.onerror = () => {
          set({ sseConnected: false });
          es.close();
          if (reconnectTimer) window.clearTimeout(reconnectTimer);
          reconnectTimer = window.setTimeout(connectSse, 2500);
        };

        const handleEvent = (type: string, raw: string) => {
          try {
            const payload = JSON.parse(raw) as Record<string, unknown>;
            if (type === "project_updated") {
              const activeId = get().project?.projectId;
              const eventProjId =
                (payload.projectId as string | undefined) ??
                (payload.project as ProjectDocument | undefined)?.projectId ??
                activeId ??
                "";
              const actor = (payload.actor as "user" | "agent" | undefined) ?? "user";
              const summary = (payload.summary as string | undefined) ?? "Updated timeline";
              const doc = payload.project as ProjectDocument | undefined;
              const rev = Number(payload.revision ?? doc?.revision ?? 0);

              if (eventProjId) {
                const entry: AgentActivityEntry = {
                  id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  projectId: eventProjId,
                  revision: rev,
                  actor,
                  summary,
                  ts: Date.now(),
                };
                set((s) => ({
                  agentActivity: [entry, ...s.agentActivity].slice(0, 40),
                }));
              }

              if (eventProjId && activeId && eventProjId !== activeId) return;

              const hist = extractHistoryMeta(payload);
              if (doc) {
                set((s) => ({
                  project: doc,
                  history: hist ?? s.history,
                }));
              } else if (activeId) {
                void get().loadProject(activeId);
              }

              if (actor === "agent" && summary) {
                get().pushToast({
                  text: `Agent: ${summary}`,
                  actor: "agent",
                  canUndo: true,
                  tone: "info",
                });
              }
            } else if (type === "job_progress") {
              const jobId = String(payload.jobId ?? payload.jobType ?? "job");
              const jobType = String(payload.jobType ?? "job");
              const pct = Number(payload.pct ?? 0);
              const stage = String(payload.stage ?? "Running…");
              const status =
                (payload.status as JobStatus) ?? (pct >= 100 ? "done" : "running");
              const error = payload.error ? String(payload.error) : undefined;
              const prevJob = get().jobs.find((j) => j.jobId === jobId);

              const mergedRecord: JobRecord = {
                jobId,
                projectId: String(payload.projectId ?? prevJob?.projectId ?? ""),
                jobType,
                label: String(payload.label ?? prevJob?.label ?? jobType),
                status,
                pct,
                stage,
                stages: Array.isArray(payload.stages)
                  ? (payload.stages as JobStageEntry[])
                  : prevJob?.stages ?? [],
                events: Array.isArray(payload.events)
                  ? (payload.events as JobLogEvent[])
                  : prevJob?.events,
                engine: (payload.engine as ComputeEngineBadge) ?? prevJob?.engine ?? "Idle",
                startedAt: String(
                  payload.startedAt ?? prevJob?.startedAt ?? new Date().toISOString()
                ),
                finishedAt:
                  typeof payload.finishedAt === "string"
                    ? payload.finishedAt
                    : prevJob?.finishedAt,
                fps: typeof payload.fps === "number" ? payload.fps : prevJob?.fps,
                etaSec: typeof payload.etaSec === "number" ? payload.etaSec : prevJob?.etaSec,
                outputPath:
                  typeof payload.outputPath === "string"
                    ? payload.outputPath
                    : prevJob?.outputPath,
                result: payload.result !== undefined ? payload.result : prevJob?.result,
                error,
                pid: typeof payload.pid === "number" ? payload.pid : undefined,
              };

              set((s) => {
                const others = s.jobs.filter((j) => j.jobId !== jobId);
                const nextJobs = [mergedRecord, ...others]
                  .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
                  .slice(0, 50);
                return {
                  jobs: nextJobs,
                  activeJobs: {
                    ...s.activeJobs,
                    [jobId]: {
                      jobId,
                      jobType,
                      pct,
                      stage,
                      status,
                      error,
                      result: payload.result,
                    },
                  },
                };
              });

              if (status === "done" && prevJob?.status !== "done") {
                if (jobType === "render-video" || jobType === "produce-day") {
                  void get().refreshProjects();
                } else if (mergedRecord.projectId && mergedRecord.projectId === get().project?.projectId) {
                  void get().loadProject(mergedRecord.projectId);
                }
              }

              if (status === "done" || status === "error" || status === "cancelled") {
                window.setTimeout(() => {
                  set((s) => {
                    const next = { ...s.activeJobs };
                    delete next[jobId];
                    return { activeJobs: next };
                  });
                }, 4000);
              }
            } else if (type === "compute_telemetry") {
              const tel = payload as unknown as ComputeTelemetry;
              set((s) => ({
                telemetry: tel,
                cpuHistory: [...s.cpuHistory, Number(tel.cpuPct ?? 0)].slice(-24),
                oricoMounted: Boolean(tel.rawDriveMounted ?? tel.oricoMounted),
                rawDriveLabel: tel.rawDriveLabel || s.rawDriveLabel,
              }));
            } else if (type === "activity_event") {
              const ev = payload as unknown as AgentActivityEntry;
              if (ev && ev.summary) {
                set((s) => {
                  const deduped = s.agentActivity.filter((a) => a.id !== ev.id);
                  return { agentActivity: [ev, ...deduped].slice(0, 50) };
                });
              }
            } else if (type === "projects_changed") {
              void get().refreshProjects();
            } else if (type === "orico_status") {
              set((s) => ({
                oricoMounted: Boolean(payload.rawDriveMounted ?? payload.oricoMounted ?? payload.mounted),
                rawDriveLabel:
                  typeof payload.rawDriveLabel === "string" && payload.rawDriveLabel
                    ? payload.rawDriveLabel
                    : s.rawDriveLabel,
              }));
            } else if (type === "lock_changed") {
              const items = Array.isArray(payload.lockedItemIds)
                ? (payload.lockedItemIds as string[])
                : Array.isArray(payload.itemIds)
                  ? (payload.itemIds as string[])
                  : [];
              set({ lockedItemIds: items });
            }
          } catch {
            // ignore malformed SSE chunk
          }
        };

        es.addEventListener("project_updated", (e) => handleEvent("project_updated", (e as MessageEvent).data));
        es.addEventListener("projects_changed", (e) => handleEvent("projects_changed", (e as MessageEvent).data));
        es.addEventListener("job_progress", (e) => handleEvent("job_progress", (e as MessageEvent).data));
        es.addEventListener("compute_telemetry", (e) => handleEvent("compute_telemetry", (e as MessageEvent).data));
        es.addEventListener("activity_event", (e) => handleEvent("activity_event", (e as MessageEvent).data));
        es.addEventListener("orico_status", (e) => handleEvent("orico_status", (e as MessageEvent).data));
        es.addEventListener("lock_changed", (e) => handleEvent("lock_changed", (e as MessageEvent).data));
        es.onmessage = (e) => {
          try {
            const parsed = JSON.parse(e.data) as { type?: string };
            if (parsed.type) handleEvent(parsed.type, e.data);
          } catch {
            // ignore heartbeat
          }
        };
      } catch {
        set({ sseConnected: false });
      }
    };
    connectSse();
  },

  refreshHealth: async () => {
    try {
      const res = await fetch("/api/health");
      if (!res.ok) return;
      const data = (await res.json()) as { oricoMounted?: boolean; rawDriveMounted?: boolean; rawDriveLabel?: string };
      set((s) => ({
        oricoMounted: Boolean(data.rawDriveMounted ?? data.oricoMounted),
        rawDriveLabel: data.rawDriveLabel || s.rawDriveLabel,
      }));
    } catch {
      // backend offline
    }
  },

  refreshProjects: async () => {
    try {
      const res = await fetch("/api/projects");
      if (!res.ok) return;
      const data = (await res.json()) as {
        projects?: ProjectSummary[];
        days?: AvailableDaySummary[];
        availableDays?: AvailableDaySummary[];
        skippedProjects?: SkippedProjectEntry[];
        renderedVideos?: RenderedVideoEntry[];
      };
      set({
        projects: Array.isArray(data.projects) ? data.projects : Array.isArray(data) ? (data as unknown as ProjectSummary[]) : [],
        availableDays: Array.isArray(data.days)
          ? data.days
          : Array.isArray(data.availableDays)
            ? data.availableDays
            : [],
        skippedProjects: Array.isArray(data.skippedProjects) ? data.skippedProjects : [],
        renderedVideos: Array.isArray(data.renderedVideos) ? data.renderedVideos : [],
      });
    } catch {
      // ignore
    }
  },

  loadProject: async (projectId) => {
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
      if (!res.ok) throw new Error(`Failed to load project ${projectId}`);
      const data = (await res.json()) as Record<string, unknown>;
      const doc = (data.project ?? data) as ProjectDocument;
      const hist = extractHistoryMeta(data);
      const dur = getProjectDurationFrames(doc);
      const initialEnd = Math.max(doc.meta.fps * 15, Math.min(dur, doc.meta.fps * 35));
      set((s) => ({
        project: doc,
        history: hist ?? s.history,
        currentFrame: 0,
        isPlaying: false,
        loopRange: null,
        selectedItemId: null,
        selectedTrackId: null,
        selectedSeamItemId: null,
        audioLufsByAssetId: {},
        timelineRange: { start: 0, end: initialEnd },
      }));
      try {
        window.localStorage?.setItem("vs.lastProjectId", doc.projectId);
      } catch {
        // ignore storage quota errors
      }
      postActiveSession({
        projectId: doc.projectId,
        activeTab: get().activeTab,
        selectedItemId: null,
        currentFrame: 0,
      });
      void get().refreshAudioLufs(doc.projectId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  createProject: async (params) => {
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(errBody || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as Record<string, unknown>;
      const doc = (data.project ?? data) as ProjectDocument;
      await get().refreshProjects();
      set({
        project: doc,
        currentFrame: 0,
        timelineRange: { start: 0, end: Math.max(doc.meta.fps * 30, getProjectDurationFrames(doc)) },
      });
      get().pushToast({ text: `Created episode "${doc.meta.title}"`, tone: "success" });
      return doc;
    } catch (err) {
      get().pushToast({
        text: `Failed to create project: ${err instanceof Error ? err.message : String(err)}`,
        tone: "error",
      });
      return null;
    }
  },

  applyOps: async (ops, summary) => {
    const { project } = get();
    if (!project || ops.length === 0) return false;

    const prevProject = project;
    // Optimistic local update
    try {
      const { nextDoc } = applyStudioOps(project, ops);
      set({ project: nextDoc });
    } catch (err) {
      get().pushToast({
        text: `Invalid edit: ${err instanceof Error ? err.message : String(err)}`,
        tone: "error",
      });
      return false;
    }

    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project.projectId)}/ops`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseRevision: prevProject.revision,
          actor: "user",
          ops,
          summary,
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        set({ project: prevProject });
        get().pushToast({ text: `Edit rejected: ${text}`, tone: "warning" });
        await get().loadProject(project.projectId);
        return false;
      }
      const data = (await res.json()) as Record<string, unknown>;
      const serverDoc = (data.project ?? data.nextDoc) as ProjectDocument | undefined;
      const hist = extractHistoryMeta(data);
      set((s) => ({
        project: serverDoc ?? s.project,
        history: hist ?? { ...s.history, canUndo: true, lastUndoActor: "user", lastUndoSummary: summary },
      }));
      return true;
    } catch (err) {
      set({ project: prevProject });
      get().pushToast({
        text: `Network error saving edit: ${err instanceof Error ? err.message : String(err)}`,
        tone: "error",
      });
      return false;
    }
  },

  undo: async () => {
    const { project } = get();
    if (!project) return;
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project.projectId)}/undo`, {
        method: "POST",
      });
      if (!res.ok) return;
      const data = (await res.json()) as Record<string, unknown>;
      const doc = (data.project ?? data.nextDoc) as ProjectDocument | undefined;
      const hist = extractHistoryMeta(data);
      if (doc) {
        set((s) => ({ project: doc, history: hist ?? s.history }));
        if (typeof data.summary === "string") {
          get().pushToast({ text: `Undid: ${data.summary}`, tone: "info" });
        }
      }
    } catch {
      // ignore
    }
  },

  redo: async () => {
    const { project } = get();
    if (!project) return;
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project.projectId)}/redo`, {
        method: "POST",
      });
      if (!res.ok) return;
      const data = (await res.json()) as Record<string, unknown>;
      const doc = (data.project ?? data.nextDoc) as ProjectDocument | undefined;
      const hist = extractHistoryMeta(data);
      if (doc) {
        set((s) => ({ project: doc, history: hist ?? s.history }));
        if (typeof data.summary === "string") {
          get().pushToast({ text: `Redid: ${data.summary}`, tone: "info" });
        }
      }
    } catch {
      // ignore
    }
  },

  lockItems: async (itemIds, ttlMs = 4000) => {
    const { project } = get();
    if (!project) return;
    try {
      await fetch(`/api/projects/${encodeURIComponent(project.projectId)}/lock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemIds, ttlMs }),
      });
    } catch {
      // non-fatal
    }
  },

  runJob: async (jobType, payload = {}) => {
    const { project } = get();
    if (!project) {
      get().pushToast({ text: "Load or create an episode first", tone: "warning" });
      return null;
    }
    const localJobId = `${jobType}_${Date.now()}`;
    set((s) => ({
      activeJobs: {
        ...s.activeJobs,
        [localJobId]: { jobId: localJobId, jobType, pct: 5, stage: `Starting ${jobType}…`, status: "running" },
      },
    }));

    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(project.projectId)}/jobs/${encodeURIComponent(jobType)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(String(data.error ?? `Job ${jobType} failed (HTTP ${res.status})`));
      }

      // Async queued background job — hand off cleanly to ActivityDrawer + SSE job_progress
      const inner =
        data.result && typeof data.result === "object"
          ? (data.result as Record<string, unknown>)
          : undefined;
      const queuedStatus = data.status ?? inner?.status;
      const queuedJobId = data.jobId ?? inner?.jobId;
      if (queuedStatus === "queued" && typeof queuedJobId === "string") {
        set((s) => {
          const next = { ...s.activeJobs };
          delete next[localJobId];
          return { activeJobs: next, showActivityDrawer: true };
        });
        void get().refreshJobs();
        return data;
      }

      set((s) => ({
        activeJobs: {
          ...s.activeJobs,
          [localJobId]: {
            jobId: localJobId,
            jobType,
            pct: 100,
            stage: `${jobType} complete`,
            status: "done",
            result: data,
          },
        },
      }));
      window.setTimeout(() => {
        set((s) => {
          const next = { ...s.activeJobs };
          delete next[localJobId];
          return { activeJobs: next };
        });
      }, 3500);
      if (data.project) {
        set({ project: data.project as ProjectDocument });
      }
      get().pushToast({ text: `Completed ${jobType}`, tone: "success" });
      return data;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set((s) => ({
        activeJobs: {
          ...s.activeJobs,
          [localJobId]: {
            jobId: localJobId,
            jobType,
            pct: 100,
            stage: msg,
            status: "error",
            error: msg,
          },
        },
      }));
      get().pushToast({ text: `${jobType} error: ${msg}`, tone: "error" });
      return null;
    }
  },

  refreshJobs: async () => {
    try {
      const res = await fetch("/api/jobs?limit=50");
      if (!res.ok) return;
      const data = (await res.json()) as {
        jobs?: JobRecord[];
        telemetry?: ComputeTelemetry;
      };
      set((s) => ({
        jobs: Array.isArray(data.jobs) ? data.jobs : s.jobs,
        telemetry: data.telemetry ?? s.telemetry,
        cpuHistory:
          data.telemetry !== undefined
            ? [...s.cpuHistory, Number(data.telemetry.cpuPct ?? 0)].slice(-24)
            : s.cpuHistory,
        oricoMounted:
          data.telemetry !== undefined
            ? Boolean(data.telemetry.rawDriveMounted ?? data.telemetry.oricoMounted)
            : s.oricoMounted,
        rawDriveLabel: data.telemetry?.rawDriveLabel || s.rawDriveLabel,
      }));
    } catch {
      // ignore
    }
  },

  refreshActivity: async () => {
    try {
      const res = await fetch("/api/activity?limit=35");
      if (!res.ok) return;
      const data = (await res.json()) as { activity?: AgentActivityEntry[] };
      if (Array.isArray(data.activity)) {
        set({ agentActivity: data.activity });
      }
    } catch {
      // ignore
    }
  },

  clearFinishedJobs: async () => {
    try {
      const res = await fetch("/api/jobs/clear", { method: "POST" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        removedCount?: number;
        jobs?: JobRecord[];
        telemetry?: ComputeTelemetry;
      };
      set((s) => ({
        jobs: Array.isArray(data.jobs) ? data.jobs : s.jobs,
        telemetry: data.telemetry ?? s.telemetry,
      }));
      if (data.removedCount) {
        get().pushToast({
          text: `Cleared ${data.removedCount} finished job${data.removedCount === 1 ? "" : "s"}`,
          tone: "info",
        });
      }
    } catch {
      // ignore
    }
  },

  cancelJob: async (jobId) => {
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: "POST",
      });
      if (!res.ok) return false;
      await get().refreshJobs();
      get().pushToast({ text: "Cancelled job", tone: "warning" });
      return true;
    } catch {
      return false;
    }
  },

  purgeConformCache: async () => {
    try {
      const res = await fetch("/api/system/purge-cache", { method: "POST" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        freedMb?: number;
        deletedCount?: number;
        telemetry?: ComputeTelemetry;
      };
      if (data.telemetry) {
        set({ telemetry: data.telemetry });
      }
      get().pushToast({
        text: `Purged SSD conform cache (${data.freedMb ?? 0} MB freed, ${data.deletedCount ?? 0} files)`,
        tone: "success",
      });
    } catch {
      get().pushToast({ text: "Failed to purge conform cache", tone: "error" });
    }
  },

  setAutoPurgeConform: async (enabled) => {
    try {
      const res = await fetch("/api/system/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoPurgeConformAfterMaster: enabled }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { telemetry?: ComputeTelemetry };
      if (data.telemetry) set({ telemetry: data.telemetry });
    } catch {
      // ignore
    }
  },

  revealFile: async (filePath, action) => {
    try {
      const res = await fetch("/api/system/reveal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: filePath, action }),
      });
      if (!res.ok) {
        get().pushToast({ text: "File not found on disk", tone: "error" });
      }
    } catch {
      get().pushToast({ text: "Failed to open file", tone: "error" });
    }
  },

  refreshReferences: async () => {
    try {
      const res = await fetch("/api/references");
      if (!res.ok) return;
      const data = (await res.json()) as { cards?: ReferenceIndexEntry[] } | ReferenceIndexEntry[];
      const cards = Array.isArray(data) ? data : Array.isArray(data.cards) ? data.cards : [];
      set({ references: cards });
    } catch {
      // ignore
    }
  },

  loadReferenceDetail: async (refId) => {
    try {
      const res = await fetch(`/api/references/${encodeURIComponent(refId)}`);
      if (!res.ok) return null;
      const data = (await res.json()) as { card?: ReferenceCard } | ReferenceCard;
      const card = "card" in data && data.card ? data.card : (data as ReferenceCard);
      set({ selectedReference: card });
      return card;
    } catch {
      return null;
    }
  },

  ingestReference: async (payload) => {
    try {
      const res = await fetch("/api/references/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      await get().refreshReferences();
      get().pushToast({ text: "Reference Craft Card analyzed & saved", tone: "success" });
      return data;
    } catch (err) {
      get().pushToast({
        text: `Reference ingest failed: ${err instanceof Error ? err.message : String(err)}`,
        tone: "error",
      });
      return null;
    }
  },
}));
