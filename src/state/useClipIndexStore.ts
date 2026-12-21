import { create } from "zustand";
import type { CleanShot, DayClipIndex } from "@shared/clipIndexSchema";
import type { ProjectDocument } from "@shared/schema";

export type CenterStageMode = "program" | "xray";
export type RightPanelTab = "quality" | "script" | "audio";

export type ClipIndexOverridePayload =
  | { action: "unquarantine"; assetId: string; zoneIndex: number }
  | { action: "update_shot"; selectId: string; patch: Partial<CleanShot> }
  | { action: "insert_select"; assetId: string; atSec: number; durationSec?: number };

export interface ExternalBinPreview {
  assetId: string;
  filename: string;
  proxyPath: string;
  sourceDayFolder?: string;
  durationSec: number;
  mediaType: "video_clip" | "still_photo";
  suggestedInSec?: number;
}

interface ClipIndexState {
  dir: string | null;
  clipIndex: DayClipIndex | null;
  filesOnDisk: number;
  loading: boolean;
  activeIndexJobId: string | null;
  centerStageMode: CenterStageMode;
  xrayAssetId: string | null;
  xrayExternal: ExternalBinPreview | null;
  rightPanelTab: RightPanelTab;
  dualStemExport: boolean;

  setCenterStageMode: (m: CenterStageMode) => void;
  openXRay: (assetId: string) => void;
  openExternalBinItem: (item: ExternalBinPreview) => void;
  setRightPanelTab: (t: RightPanelTab) => void;
  setDualStemExport: (v: boolean) => void;
  loadForProject: (project: ProjectDocument | null) => Promise<void>;
  reload: () => Promise<void>;
  startIndex: (filename?: string) => Promise<string | null>;
  override: (payload: ClipIndexOverridePayload) => Promise<void>;
}

/** The bin folder is the directory that holds most of the project's video proxies. */
export function deriveBinDir(project: ProjectDocument | null): string | null {
  if (!project) return null;
  const counts = new Map<string, number>();
  for (const a of Object.values(project.assets)) {
    if (a.kind !== "video" || !a.proxyPath) continue;
    const dir = a.proxyPath.replace(/\/[^/]+$/, "");
    if (dir.startsWith("/Volumes/")) continue;
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestN = 0;
  for (const [d, n] of counts) {
    if (n > bestN) {
      best = d;
      bestN = n;
    }
  }
  return best;
}

export function assetStem(filename: string): string {
  return filename.replace(/\.[^.]+$/, "");
}

async function waitForJob(jobId: string, onDone: () => Promise<void>): Promise<void> {
  for (let i = 0; i < 900; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`).then((r) => r.json());
      const status = res?.job?.status ?? res?.status;
      if (status === "done" || status === "error" || status === "cancelled") {
        await onDone();
        return;
      }
    } catch {
      // keep polling
    }
  }
}

export const useClipIndexStore = create<ClipIndexState>((set, get) => ({
  dir: null,
  clipIndex: null,
  filesOnDisk: 0,
  loading: false,
  activeIndexJobId: null,
  centerStageMode: "program",
  xrayAssetId: null,
  xrayExternal: null,
  rightPanelTab: "audio",
  dualStemExport: typeof window !== "undefined" && window.localStorage?.getItem("vs.dualStem") === "1",

  setCenterStageMode: (centerStageMode) => set({ centerStageMode }),
  openXRay: (xrayAssetId) => set({ xrayAssetId, xrayExternal: null, centerStageMode: "xray" }),
  openExternalBinItem: (xrayExternal) => set({ xrayExternal, xrayAssetId: null, centerStageMode: "xray" }),
  setRightPanelTab: (rightPanelTab) => set({ rightPanelTab }),
  setDualStemExport: (v) => {
    window.localStorage?.setItem("vs.dualStem", v ? "1" : "0");
    set({ dualStemExport: v });
  },

  loadForProject: async (project) => {
    const dir = deriveBinDir(project);
    set({ dir });
    if (!dir) {
      set({ clipIndex: null, filesOnDisk: 0 });
      return;
    }
    await get().reload();
  },

  reload: async () => {
    const dir = get().dir;
    if (!dir) return;
    set({ loading: true });
    try {
      const res = await fetch(`/api/clip-index?dir=${encodeURIComponent(dir)}`).then((r) => r.json());
      if (get().dir !== dir) return;
      set({ clipIndex: res.clipIndex ?? null, filesOnDisk: res.filesOnDisk ?? 0 });
    } finally {
      set({ loading: false });
    }
  },

  startIndex: async (filename) => {
    const dir = get().dir;
    if (!dir) return null;
    const resp = await fetch(filename ? "/api/index-clip" : "/api/index-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dir, force: !filename && !!get().clipIndex?.stageBCommitted, provider: "auto", ...(filename ? { filename } : {}) }),
    });
    const data = (await resp.json()) as { ok?: boolean; job?: { jobId: string }; error?: string };
    if (!resp.ok || !data.job) throw new Error(data.error || `HTTP ${resp.status}`);
    set({ activeIndexJobId: data.job.jobId });
    void waitForJob(data.job.jobId, async () => {
      set({ activeIndexJobId: null });
      await get().reload();
    });
    return data.job.jobId;
  },

  override: async (payload) => {
    const dir = get().dir;
    if (!dir) return;
    const resp = await fetch("/api/clip-index/override", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dir, override: payload }),
    });
    const data = (await resp.json()) as { clipIndex?: DayClipIndex; error?: string };
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    if (data.clipIndex) set({ clipIndex: data.clipIndex });
  },

}));
