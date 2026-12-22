import fs from "node:fs";
import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import {
  ProjectDocumentSchema,
  createEmptyProject,
  type GpxStats,
  type MediaAsset,
  type ProjectDocument,
  type StudioOp,
  type TimelineAnnotation,
} from "../shared/schema";
import { applyStudioOps } from "../shared/ops";
import { splitDeterministicProjectId } from "../shared/proposalId";
import { sseBus } from "./sseBus";
import { MEDIA_ROOT, REFERENCES_ROOT, RAW_VOLUME_ROOT } from "./config";

export { MEDIA_ROOT, REFERENCES_ROOT };
export const HRP_EDITS_ROOT = path.join(MEDIA_ROOT, "hrp-edits");
export const CONCEPT_REELS_ROOT = path.join(MEDIA_ROOT, "concept-reels");
export const FITNESS_EDITS_ROOT = path.join(MEDIA_ROOT, "fitness-edits");
export const CURIOSITY_EDITS_ROOT = path.join(MEDIA_ROOT, "curiosity-edits");
export const PAPER_EXPLAINERS_ROOT = path.join(MEDIA_ROOT, "paper-explainers");

export interface ProjectDomainRoot {
  domain:
    | "nature_travel"
    | "concept_reels"
    | "fitness_training"
    | "curiosity_reflections"
    | "paper_explainers";
  rootDir: string;
  groupFolder: string;
  nestedByGroup: boolean;
}

export const PROJECT_DOMAIN_ROOTS: ProjectDomainRoot[] = [
  { domain: "nature_travel", rootDir: HRP_EDITS_ROOT, groupFolder: "hrp-edits", nestedByGroup: true },
  { domain: "concept_reels", rootDir: CONCEPT_REELS_ROOT, groupFolder: "concept-reels", nestedByGroup: false },
  { domain: "fitness_training", rootDir: FITNESS_EDITS_ROOT, groupFolder: "fitness-edits", nestedByGroup: false },
  { domain: "curiosity_reflections", rootDir: CURIOSITY_EDITS_ROOT, groupFolder: "curiosity-edits", nestedByGroup: false },
  { domain: "paper_explainers", rootDir: PAPER_EXPLAINERS_ROOT, groupFolder: "paper-explainers", nestedByGroup: false },
];

export const RAW_ROOT = RAW_VOLUME_ROOT;
export const ORICO_ROOT = RAW_ROOT;
export const MAX_HISTORY_ENTRIES = 100;

export interface HistoryEntry {
  revision: number;
  actor: "user" | "agent";
  summary: string;
  timestamp: string;
  ops: StudioOp[];
  inverseOps: StudioOp[];
}

export interface HistoryFile {
  schemaVersion: 1;
  cursor: number;
  entries: HistoryEntry[];
}

export interface UndoInfo {
  canUndo: boolean;
  canRedo: boolean;
  undoSummary?: string;
  undoActor?: "user" | "agent";
  redoSummary?: string;
  redoActor?: "user" | "agent";
}

export interface ProjectSummary {
  projectId: string;
  title: string;
  domain?: string;
  dayFolder: string;
  slug: string;
  editDir: string;
  projectJsonPath?: string;
  revision: number;
  updatedAt: string;
  mtimeMs?: number;
  fps: number;
  assetCount: number;
  clipCount: number;
}

export interface RawDaySummary {
  dayFolder: string;
  rawDayFolder: string;
  hasShotLog: boolean;
  hasManifest: boolean;
  hasGpx: boolean;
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

export interface ApplyOpsRequest {
  baseRevision?: number;
  resolveMarkupIds?: string[];
  actor: "user" | "agent";
  ops: StudioOp[];
  summary?: string;
}

export interface ApplyOpsResponse {
  ok: boolean;
  conflict?: boolean;
  lockedItemIds?: string[];
  currentRevision?: number;
  revision?: number;
  summary?: string;
  project?: ProjectDocument;
  undoInfo?: UndoInfo;
  error?: string;
}

function deriveRawDayFolder(dayFolder: string): string {
  // e.g. "day-04-oct-08" -> "oct 8", "day-01-oct-05" -> "oct 5"
  const match = /([a-z]{3})-0?(\d{1,2})$/i.exec(dayFolder.trim());
  if (match) {
    return `${match[1].toLowerCase()} ${Number.parseInt(match[2], 10)}`;
  }
  return dayFolder;
}

function extractTouchedItemIds(ops: StudioOp[]): string[] {
  const ids = new Set<string>();
  for (const op of ops) {
    switch (op.op) {
      case "insert_item":
        ids.add(op.item.id);
        break;
      case "update_item":
      case "move_item":
      case "trim_item":
      case "split_item":
      case "delete_item":
      case "ripple_delete_v1":
      case "set_transition":
      case "edit_subtitle_words":
        ids.add(op.itemId);
        break;
      case "unlink_audio":
        ids.add(op.videoClipId);
        if (op.relinkAudioClipId) ids.add(op.relinkAudioClipId);
        break;
      default:
        break;
    }
  }
  return Array.from(ids);
}

export function isRawDriveMounted(): boolean {
  try {
    return fs.existsSync(RAW_ROOT) && fs.statSync(RAW_ROOT).isDirectory();
  } catch {
    return false;
  }
}

export const isOricoMounted = isRawDriveMounted;

export class ProjectStore {
  private cache = new Map<string, ProjectDocument>();
  private pathById = new Map<string, string>(); // projectId -> project.json absPath
  private mutexes = new Map<string, Promise<unknown>>();
  private selfWriteUntil = new Map<string, number>();
  private watchers = new Map<string, FSWatcher>();
  private libraryWatcher: FSWatcher | null = null;
  private libraryBroadcastTimer: NodeJS.Timeout | null = null;
  private watchEnabled: boolean;

  constructor(opts?: { watchEnabled?: boolean }) {
    this.watchEnabled = opts?.watchEnabled ?? true;
  }

  startLibraryWatcher(): void {
    if (!this.watchEnabled || this.libraryWatcher) return;
    try {
      const watchRoots = PROJECT_DOMAIN_ROOTS.map((d) => d.rootDir).filter((p) => fs.existsSync(p));
      if (watchRoots.length === 0) return;
      const watcher = chokidar.watch(watchRoots, {
        ignoreInitial: true,
        depth: 3,
        ignored: (p: string) =>
          p.includes("/_work") ||
          p.includes("/_proxy_work") ||
          p.includes("/_audit") ||
          p.includes("/_clip_ambience") ||
          p.includes("/_live_clean") ||
          p.includes("/_vo_clean") ||
          p.includes("/proxies/") ||
          p.endsWith(".DS_Store") ||
          p.includes(".tmp."),
        awaitWriteFinish: { stabilityThreshold: 250, pollInterval: 80 },
      });
      const trigger = (changedPath: string) => {
        const lower = changedPath.toLowerCase();
        if (!lower.endsWith("project.json") && !lower.endsWith(".mp4") && !lower.endsWith(".mov")) {
          return;
        }
        if (this.libraryBroadcastTimer) clearTimeout(this.libraryBroadcastTimer);
        this.libraryBroadcastTimer = setTimeout(() => {
          this.libraryBroadcastTimer = null;
          sseBus.broadcast("projects_changed", { ts: Date.now() });
        }, 300);
      };
      watcher.on("add", trigger);
      watcher.on("change", trigger);
      watcher.on("unlink", trigger);
      this.libraryWatcher = watcher;
    } catch (err) {
      console.warn("[video-studio] Failed to start library watcher:", err);
    }
  }

  async atomicWriteJson(filePath: string, data: unknown): Promise<void> {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    const payload = JSON.stringify(data, null, 2) + "\n";
    this.selfWriteUntil.set(filePath, Date.now() + 1200);
    await fs.promises.writeFile(tmpPath, payload, "utf8");
    await fs.promises.rename(tmpPath, filePath);
    this.selfWriteUntil.set(filePath, Date.now() + 1000);
  }

  private enqueue<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.mutexes.get(projectId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.mutexes.set(
      projectId,
      next.catch(() => {})
    );
    return next;
  }

  private ensureWatcher(projectId: string, projectJsonPath: string): void {
    if (!this.watchEnabled || this.watchers.has(projectId)) return;
    const watcher = chokidar.watch(projectJsonPath, {
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
    });
    watcher.on("change", async () => {
      const suppressUntil = this.selfWriteUntil.get(projectJsonPath) ?? 0;
      if (Date.now() < suppressUntil) return;
      try {
        const raw = await fs.promises.readFile(projectJsonPath, "utf8");
        const parsed = ProjectDocumentSchema.parse(JSON.parse(raw));
        this.cache.set(projectId, parsed);
        const undoInfo = await this.getUndoInfo(projectId);
        sseBus.broadcast(
          "project_updated",
          {
            projectId,
            revision: parsed.revision,
            actor: "agent",
            summary: "External project.json update",
            project: parsed,
            undoInfo,
          },
          projectId
        );
      } catch {
        // Ignore transient invalid JSON during external write
      }
    });
    this.watchers.set(projectId, watcher);
  }

  async listProjectsAndDays(): Promise<{
    projects: ProjectSummary[];
    days: RawDaySummary[];
    skippedProjects: SkippedProjectEntry[];
    renderedVideos: RenderedVideoEntry[];
  }> {
    const projects: ProjectSummary[] = [];
    const days: RawDaySummary[] = [];
    const skippedProjects: SkippedProjectEntry[] = [];
    const renderedVideos: RenderedVideoEntry[] = [];

    let dayEntries: fs.Dirent[];
    try {
      dayEntries = await fs.promises.readdir(HRP_EDITS_ROOT, {
        withFileTypes: true,
      });
    } catch {
      return { projects, days, skippedProjects, renderedVideos };
    }

    const classifyRender = (slug: string, filename: string): RenderedVideoEntry["category"] => {
      const s = slug.toLowerCase();
      const f = filename.toLowerCase();
      if (s.startsWith("trial-") || f.includes("trial")) return "trial";
      if (f.includes("fullres") || f.includes("master") || f.includes("1080x1920")) return "master";
      if (f.includes("proxy") || f.includes("540x960")) return "proxy";
      return "demo";
    };

    const collectMp4s = async (
      dirPath: string,
      dayFolder: string,
      slug: string,
      hasProjectJson: boolean
    ) => {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (!ent.isFile() || ent.name.startsWith(".")) continue;
        const lower = ent.name.toLowerCase();
        if (!lower.endsWith(".mp4") && !lower.endsWith(".mov")) continue;
        const fullPath = path.join(dirPath, ent.name);
        try {
          const st = await fs.promises.stat(fullPath);
          if (st.size < 10_000) continue;
          renderedVideos.push({
            id: `${dayFolder}__${slug}__${ent.name}`,
            dayFolder,
            slug,
            filename: ent.name,
            path: fullPath,
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs,
            hasProjectJson,
            category: classifyRender(slug, ent.name),
          });
        } catch {
          // ignore unreadable file
        }
      }
    };

    const registerProjectFolder = async (
      subDir: string,
      groupLabel: string,
      slug: string,
      domain: string
    ) => {
      const projectJsonPath = path.join(subDir, "project.json");
      const hasJson = fs.existsSync(projectJsonPath);

      // Scan rendered MP4s in both the folder root and renders/ subfolder
      await collectMp4s(subDir, groupLabel, slug, hasJson);
      const rendersSub = path.join(subDir, "renders");
      if (fs.existsSync(rendersSub)) {
        await collectMp4s(rendersSub, groupLabel, slug, hasJson);
      }

      if (!hasJson) return;
      try {
        const [raw, st] = await Promise.all([
          fs.promises.readFile(projectJsonPath, "utf8"),
          fs.promises.stat(projectJsonPath),
        ]);
        const parsed = ProjectDocumentSchema.parse(JSON.parse(raw));
        this.pathById.set(parsed.projectId, projectJsonPath);
        const clipCount = parsed.tracks.reduce(
          (sum, t) => sum + t.items.length,
          0
        );
        projects.push({
          projectId: parsed.projectId,
          title: parsed.meta.title,
          domain,
          dayFolder: parsed.meta.dayFolder || groupLabel,
          slug,
          editDir: parsed.meta.editDir,
          projectJsonPath,
          revision: parsed.revision,
          updatedAt: parsed.updatedAt,
          mtimeMs: st.mtimeMs,
          fps: parsed.meta.fps,
          assetCount: Object.keys(parsed.assets).length,
          clipCount,
        });
      } catch (err: unknown) {
        const issues = (err as { issues?: Array<{ path: Array<string | number>; message: string }> })?.issues;
        const reason = issues
          ? issues
              .slice(0, 2)
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join(" | ")
          : err instanceof Error
            ? err.message
            : String(err);
        console.warn(`[video-studio] Skipped project.json ${groupLabel}/${slug}: ${reason}`);
        skippedProjects.push({
          folder: `${groupLabel}/${slug}`,
          reason,
        });
      }
    };

    for (const dayEnt of dayEntries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!dayEnt.isDirectory() || !dayEnt.name.startsWith("day-")) continue;
      const dayDir = path.join(HRP_EDITS_ROOT, dayEnt.name);
      days.push({
        dayFolder: dayEnt.name,
        rawDayFolder: deriveRawDayFolder(dayEnt.name),
        hasShotLog: fs.existsSync(path.join(dayDir, "SHOT_LOG.md")),
        hasManifest: fs.existsSync(path.join(dayDir, "_audit", "manifest.json")),
        hasGpx: fs.existsSync(path.join(dayDir, "_audit", "gpx_stats.json")),
      });

      let subEntries: fs.Dirent[];
      try {
        subEntries = await fs.promises.readdir(dayDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const sub of subEntries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!sub.isDirectory() || sub.name.startsWith("_") || sub.name.startsWith(".")) {
          continue;
        }
        await registerProjectFolder(path.join(dayDir, sub.name), dayEnt.name, sub.name, "nature_travel");
      }
    }

    // Scan all non-HRP domain roots (concept-reels, fitness-edits, curiosity-edits, paper-explainers)
    for (const dom of PROJECT_DOMAIN_ROOTS) {
      if (dom.nestedByGroup) continue;
      if (!fs.existsSync(dom.rootDir)) continue;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dom.rootDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!ent.isDirectory() || ent.name.startsWith("_") || ent.name.startsWith(".")) continue;
        const childDir = path.join(dom.rootDir, ent.name);
        if (fs.existsSync(path.join(childDir, "project.json"))) {
          await registerProjectFolder(childDir, dom.groupFolder, ent.name, dom.domain);
        } else {
          // Support optional 1-level grouping inside a domain root (e.g. fitness-edits/2026-q4/01-squat/)
          let nested: fs.Dirent[];
          try {
            nested = await fs.promises.readdir(childDir, { withFileTypes: true });
          } catch {
            continue;
          }
          for (const sub of nested.sort((a, b) => a.name.localeCompare(b.name))) {
            if (!sub.isDirectory() || sub.name.startsWith("_") || sub.name.startsWith(".")) continue;
            await registerProjectFolder(
              path.join(childDir, sub.name),
              `${dom.groupFolder}/${ent.name}`,
              sub.name,
              dom.domain
            );
          }
        }
      }
    }

    renderedVideos.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return { projects, days, skippedProjects, renderedVideos };
  }

  async resolveProjectPath(projectId: string): Promise<string | null> {
    const cached = this.pathById.get(projectId);
    if (cached && fs.existsSync(cached)) return cached;

    // Direct path support
    if (projectId.endsWith("project.json") && fs.existsSync(projectId)) {
      return projectId;
    }

    // O(1) deterministic "<group>/<slug>" or "<groupSlug>__<proposalSlug>" lookup across all domain roots
    const slashParts = projectId.includes("/") ? projectId.split("/") : null;
    const detSplit = !slashParts ? splitDeterministicProjectId(projectId) : null;
    const pair: [string, string] | null =
      slashParts && slashParts.length === 2
        ? [slashParts[0], slashParts[1]]
        : detSplit
          ? [detSplit.groupSlug, detSplit.proposalSlug]
          : null;
    if (pair) {
      const [group, slug] = pair;
      const domainMatch = PROJECT_DOMAIN_ROOTS.find((d) => d.groupFolder === group);
      const candidates = domainMatch
        ? [path.join(domainMatch.rootDir, slug, "project.json")]
        : PROJECT_DOMAIN_ROOTS.map((d) => path.join(d.rootDir, group, slug, "project.json"));
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          this.pathById.set(projectId, candidate);
          return candidate;
        }
      }
    }

    // Also try direct slug match inside flat domain roots in O(1)
    for (const dom of PROJECT_DOMAIN_ROOTS) {
      if (dom.nestedByGroup) continue;
      const candidate = path.join(dom.rootDir, path.basename(projectId), "project.json");
      if (fs.existsSync(candidate)) {
        this.pathById.set(projectId, candidate);
        return candidate;
      }
    }

    // Fallback: refresh index from disk for legacy non-deterministic projectIds
    await this.listProjectsAndDays();
    const found = this.pathById.get(projectId);
    if (found && fs.existsSync(found)) return found;

    return null;
  }

  peekProjectSync(projectId: string, expectedJsonPath?: string): ProjectDocument | null {
    const knownPath = this.pathById.get(projectId) || expectedJsonPath;
    const warm = this.cache.get(projectId);
    if (warm) {
      if (!knownPath || fs.existsSync(knownPath)) return warm;
      this.cache.delete(projectId);
      this.pathById.delete(projectId);
      return null;
    }
    if (!knownPath || !fs.existsSync(knownPath)) return null;
    try {
      const raw = fs.readFileSync(knownPath, "utf8");
      const parsed = ProjectDocumentSchema.parse(JSON.parse(raw));
      this.cache.set(parsed.projectId, parsed);
      this.pathById.set(parsed.projectId, knownPath);
      return parsed;
    } catch {
      return null;
    }
  }

  async upsertProjectDocument(
    doc: ProjectDocument,
    opts?: { summary?: string; actor?: "user" | "agent" }
  ): Promise<{ project: ProjectDocument; projectJsonPath: string; created: boolean }> {
    const parsed = ProjectDocumentSchema.parse(doc);
    return this.enqueue(parsed.projectId, async () => {
      const editDir = parsed.meta.editDir;
      const projectJsonPath = path.join(editDir, "project.json");
      const created = !fs.existsSync(projectJsonPath);
      await fs.promises.mkdir(path.join(editDir, "audio"), { recursive: true });
      await fs.promises.mkdir(path.join(editDir, "renders"), { recursive: true });

      const toSave: ProjectDocument = {
        ...parsed,
        updatedAt: new Date().toISOString(),
      };
      await this.atomicWriteJson(projectJsonPath, toSave);

      const historyPath = path.join(editDir, "history.json");
      if (!fs.existsSync(historyPath)) {
        const emptyHistory: HistoryFile = { schemaVersion: 1, cursor: 0, entries: [] };
        await this.atomicWriteJson(historyPath, emptyHistory);
      }

      this.cache.set(toSave.projectId, toSave);
      this.pathById.set(toSave.projectId, projectJsonPath);
      this.ensureWatcher(toSave.projectId, projectJsonPath);

      const undoInfo = await this.getUndoInfo(toSave.projectId);
      const actor = opts?.actor ?? "agent";
      const summary =
        opts?.summary?.trim() || (created ? `Created ${toSave.meta.title}` : `Updated ${toSave.meta.title}`);
      sseBus.broadcast(
        "project_updated",
        {
          projectId: toSave.projectId,
          revision: toSave.revision,
          actor,
          summary,
          project: toSave,
          undoInfo,
        },
        toSave.projectId
      );
      if (created) {
        sseBus.broadcast("projects_changed", { ts: Date.now() });
      }
      return { project: toSave, projectJsonPath, created };
    });
  }

  async getProject(projectId: string): Promise<ProjectDocument | null> {
    const projectJsonPath = await this.resolveProjectPath(projectId);
    if (!projectJsonPath) return null;

    const raw = await fs.promises.readFile(projectJsonPath, "utf8");
    const parsed = ProjectDocumentSchema.parse(JSON.parse(raw));
    this.cache.set(parsed.projectId, parsed);
    this.pathById.set(parsed.projectId, projectJsonPath);
    this.ensureWatcher(parsed.projectId, projectJsonPath);
    return parsed;
  }

  async getProjectJsonPath(projectId: string): Promise<string> {
    const p = await this.resolveProjectPath(projectId);
    if (!p) {
      throw new Error(`Project not found: ${projectId}`);
    }
    return p;
  }

  async createOrLoadProject(params: {
    dayFolder: string;
    slug: string;
    title?: string;
    fps?: 24 | 30;
    rawDayFolder?: string;
    gpxStats?: GpxStats;
    domainRoot?: "hrp-edits" | "concept-reels" | "fitness-edits" | "curiosity-edits" | "paper-explainers";
  }): Promise<{ project: ProjectDocument; created: boolean; projectJsonPath: string }> {
    const safeDay = path.basename(params.dayFolder.trim());
    const safeSlug = path.basename(params.slug.trim());
    if (!safeDay || !safeSlug) {
      throw new Error("dayFolder and slug are required");
    }

    const dom = PROJECT_DOMAIN_ROOTS.find((d) => d.groupFolder === params.domainRoot);
    const editDir =
      dom && !dom.nestedByGroup
        ? path.join(dom.rootDir, safeSlug)
        : path.join(dom?.rootDir ?? HRP_EDITS_ROOT, safeDay, safeSlug);
    const projectJsonPath = path.join(editDir, "project.json");

    await fs.promises.mkdir(path.join(editDir, "audio"), { recursive: true });
    await fs.promises.mkdir(path.join(editDir, "renders"), { recursive: true });

    if (fs.existsSync(projectJsonPath)) {
      const raw = await fs.promises.readFile(projectJsonPath, "utf8");
      const existing = ProjectDocumentSchema.parse(JSON.parse(raw));
      this.cache.set(existing.projectId, existing);
      this.pathById.set(existing.projectId, projectJsonPath);
      this.ensureWatcher(existing.projectId, projectJsonPath);
      return { project: existing, created: false, projectJsonPath };
    }

    const projectId = `${safeDay}__${safeSlug}`;
    const rawDayFolder = params.rawDayFolder ?? deriveRawDayFolder(safeDay);
    const dayNumMatch = /day-0?(\d+)/i.exec(safeDay);
    const headlineText = dayNumMatch
      ? `DAY ${dayNumMatch[1].padStart(2, "0")}`
      : safeSlug.toUpperCase();

    const doc = createEmptyProject({
      projectId,
      title: params.title?.trim() || `${safeDay} — ${safeSlug}`,
      dayFolder: safeDay,
      rawDayFolder,
      editDir,
      fps: params.fps ?? 24,
      gpxStats: params.gpxStats,
      headlineText,
    });

    await this.atomicWriteJson(projectJsonPath, doc);
    const historyPath = path.join(editDir, "history.json");
    if (!fs.existsSync(historyPath)) {
      const emptyHistory: HistoryFile = { schemaVersion: 1, cursor: 0, entries: [] };
      await this.atomicWriteJson(historyPath, emptyHistory);
    }

    this.cache.set(doc.projectId, doc);
    this.pathById.set(doc.projectId, projectJsonPath);
    this.ensureWatcher(doc.projectId, projectJsonPath);

    return { project: doc, created: true, projectJsonPath };
  }

  private async readHistory(editDir: string): Promise<HistoryFile> {
    const historyPath = path.join(editDir, "history.json");
    try {
      const raw = await fs.promises.readFile(historyPath, "utf8");
      const parsed = JSON.parse(raw) as HistoryFile;
      if (parsed && Array.isArray(parsed.entries)) {
        const cursor = Math.max(0, Math.min(parsed.cursor ?? parsed.entries.length, parsed.entries.length));
        return { schemaVersion: 1, cursor, entries: parsed.entries };
      }
    } catch {
      // Fresh history
    }
    return { schemaVersion: 1, cursor: 0, entries: [] };
  }

  private computeUndoInfo(history: HistoryFile): UndoInfo {
    const undoEntry = history.cursor > 0 ? history.entries[history.cursor - 1] : undefined;
    const redoEntry =
      history.cursor < history.entries.length
        ? history.entries[history.cursor]
        : undefined;
    return {
      canUndo: Boolean(undoEntry),
      canRedo: Boolean(redoEntry),
      undoSummary: undoEntry?.summary,
      undoActor: undoEntry?.actor,
      redoSummary: redoEntry?.summary,
      redoActor: redoEntry?.actor,
    };
  }

  async getUndoInfo(projectId: string): Promise<UndoInfo> {
    const projectJsonPath = await this.resolveProjectPath(projectId);
    if (!projectJsonPath) return { canUndo: false, canRedo: false };
    const history = await this.readHistory(path.dirname(projectJsonPath));
    return this.computeUndoInfo(history);
  }

  async mutateAnnotations(
    projectId: string,
    mutator: (doc: ProjectDocument) => void
  ): Promise<{ ok: boolean; revision?: number; annotations?: TimelineAnnotation[]; error?: string }> {
    return this.enqueue(projectId, async () => {
      const doc = await this.getProject(projectId);
      if (!doc) return { ok: false, error: `Project not found: ${projectId}` };
      const projectJsonPath = await this.getProjectJsonPath(doc.projectId);
      const nextDoc = structuredClone(doc);
      if (!nextDoc.editorialReview.annotations) {
        nextDoc.editorialReview.annotations = [];
      }
      mutator(nextDoc);
      nextDoc.revision = doc.revision + 1;
      nextDoc.updatedAt = new Date().toISOString();
      await this.atomicWriteJson(projectJsonPath, nextDoc);
      this.cache.set(doc.projectId, nextDoc);
      sseBus.broadcast("project_updated", {
        projectId: doc.projectId,
        revision: nextDoc.revision,
        actor: "user",
        summary: "Updated timeline markup annotations",
        project: nextDoc,
      });
      return {
        ok: true,
        revision: nextDoc.revision,
        annotations: nextDoc.editorialReview.annotations,
      };
    });
  }

  async applyOperations(
    projectId: string,
    req: ApplyOpsRequest
  ): Promise<ApplyOpsResponse> {
    return this.enqueue(projectId, async () => {
      const doc = await this.getProject(projectId);
      if (!doc) {
        return { ok: false, error: `Project not found: ${projectId}` };
      }
      const projectJsonPath = await this.getProjectJsonPath(doc.projectId);

      if (req.resolveMarkupIds && req.baseRevision !== doc.revision) {
        return { ok: false, conflict: true, error: "Episode changed while fixing markups. Retry." };
      }
      // Active drag-lock check for agent edits
      if (req.actor === "agent") {
        const touched = extractTouchedItemIds(req.ops);
        if (touched.length > 0) {
          const lockResult = await sseBus.waitForUnlock(doc.projectId, touched, 1500);
          if (!lockResult.unlocked) {
            return {
              ok: false,
              conflict: true,
              lockedItemIds: lockResult.lockedItemIds,
              currentRevision: doc.revision,
              error: `Items currently locked by user drag: ${lockResult.lockedItemIds.join(", ")}`,
            };
          }
        }
      }

      const { nextDoc, inverseOps, summary: derivedSummary } = applyStudioOps(
        doc,
        req.ops
      );
      if (req.resolveMarkupIds) {
        const before = doc.tracks.flatMap(t => t.items);
        const after = nextDoc.tracks.flatMap(t => t.items);
        for (const item of before.filter(i => i.humanLocked)) {
          if (JSON.stringify(item) !== JSON.stringify(after.find(i => i.id === item.id))) {
            throw new Error("Cannot change a human-locked clip");
          }
        }
        if (JSON.stringify(doc.tracks) === JSON.stringify(nextDoc.tracks)) throw new Error("No timeline changes");
        for (const id of req.resolveMarkupIds) {
          const pin = nextDoc.editorialReview.annotations?.find(a => a.annotationId === id);
          if (!pin || pin.status !== "open") throw new Error("Markup changed. Retry.");
          pin.status = "resolved";
        }
        ProjectDocumentSchema.parse(nextDoc);
      }
      if (req.actor === "user") {
        const touchedIds = new Set(extractTouchedItemIds(req.ops));
        if (touchedIds.size > 0) {
          for (const tr of nextDoc.tracks) {
            for (const item of tr.items) {
              if (touchedIds.has(item.id) && item.humanLocked === undefined) {
                item.humanLocked = true;
              }
            }
          }
        }
      }
      const finalSummary = req.summary?.trim() || derivedSummary;

      await this.atomicWriteJson(projectJsonPath, nextDoc);
      this.cache.set(doc.projectId, nextDoc);

      const editDir = path.dirname(projectJsonPath);
      const history = await this.readHistory(editDir);
      const kept = history.entries.slice(0, history.cursor);
      kept.push({
        revision: nextDoc.revision,
        actor: req.actor,
        summary: finalSummary,
        timestamp: nextDoc.updatedAt,
        ops: req.ops,
        inverseOps,
      });

      const trimmed =
        kept.length > MAX_HISTORY_ENTRIES
          ? kept.slice(kept.length - MAX_HISTORY_ENTRIES)
          : kept;
      const nextHistory: HistoryFile = {
        schemaVersion: 1,
        cursor: trimmed.length,
        entries: trimmed,
      };
      await this.atomicWriteJson(path.join(editDir, "history.json"), nextHistory);

      const undoInfo = this.computeUndoInfo(nextHistory);
      sseBus.broadcast(
        "project_updated",
        {
          projectId: doc.projectId,
          revision: nextDoc.revision,
          actor: req.actor,
          summary: finalSummary,
          project: nextDoc,
          undoInfo,
        },
        doc.projectId
      );

      return {
        ok: true,
        revision: nextDoc.revision,
        summary: finalSummary,
        project: nextDoc,
        undoInfo,
      };
    });
  }

  async undo(
    projectId: string,
    actor: "user" | "agent" = "user"
  ): Promise<ApplyOpsResponse> {
    return this.enqueue(projectId, async () => {
      const doc = await this.getProject(projectId);
      if (!doc) {
        return { ok: false, error: `Project not found: ${projectId}` };
      }
      const projectJsonPath = await this.getProjectJsonPath(doc.projectId);
      const editDir = path.dirname(projectJsonPath);
      const history = await this.readHistory(editDir);

      if (history.cursor <= 0) {
        return {
          ok: false,
          error: "Nothing to undo",
          revision: doc.revision,
          project: doc,
          undoInfo: this.computeUndoInfo(history),
        };
      }

      const entry = history.entries[history.cursor - 1];
      const { nextDoc } = applyStudioOps(doc, entry.inverseOps);
      history.cursor -= 1;

      await this.atomicWriteJson(projectJsonPath, nextDoc);
      await this.atomicWriteJson(path.join(editDir, "history.json"), history);
      this.cache.set(doc.projectId, nextDoc);

      const undoInfo = this.computeUndoInfo(history);
      const summary = `Undid: ${entry.summary}`;
      sseBus.broadcast(
        "project_updated",
        {
          projectId: doc.projectId,
          revision: nextDoc.revision,
          actor,
          summary,
          project: nextDoc,
          undoInfo,
        },
        doc.projectId
      );

      return {
        ok: true,
        revision: nextDoc.revision,
        summary,
        project: nextDoc,
        undoInfo,
      };
    });
  }

  async redo(
    projectId: string,
    actor: "user" | "agent" = "user"
  ): Promise<ApplyOpsResponse> {
    return this.enqueue(projectId, async () => {
      const doc = await this.getProject(projectId);
      if (!doc) {
        return { ok: false, error: `Project not found: ${projectId}` };
      }
      const projectJsonPath = await this.getProjectJsonPath(doc.projectId);
      const editDir = path.dirname(projectJsonPath);
      const history = await this.readHistory(editDir);

      if (history.cursor >= history.entries.length) {
        return {
          ok: false,
          error: "Nothing to redo",
          revision: doc.revision,
          project: doc,
          undoInfo: this.computeUndoInfo(history),
        };
      }

      const entry = history.entries[history.cursor];
      const { nextDoc } = applyStudioOps(doc, entry.ops);
      history.cursor += 1;

      await this.atomicWriteJson(projectJsonPath, nextDoc);
      await this.atomicWriteJson(path.join(editDir, "history.json"), history);
      this.cache.set(doc.projectId, nextDoc);

      const undoInfo = this.computeUndoInfo(history);
      const summary = `Redid: ${entry.summary}`;
      sseBus.broadcast(
        "project_updated",
        {
          projectId: doc.projectId,
          revision: nextDoc.revision,
          actor,
          summary,
          project: nextDoc,
          undoInfo,
        },
        doc.projectId
      );

      return {
        ok: true,
        revision: nextDoc.revision,
        summary,
        project: nextDoc,
        undoInfo,
      };
    });
  }

  /**
   * Merges ingested day metadata (assets + gpxStats + rawDayFolder) into a project
   * without clobbering existing cached stem/mask paths.
   */
  async mergeDayIngest(
    projectId: string,
    ingestData: {
      rawDayFolder?: string;
      gpxStats?: GpxStats;
      assets?: Record<string, MediaAsset>;
    },
    actor: "user" | "agent" = "agent"
  ): Promise<ProjectDocument> {
    return this.enqueue(projectId, async () => {
      const doc = await this.getProject(projectId);
      if (!doc) throw new Error(`Project not found: ${projectId}`);
      const projectJsonPath = await this.getProjectJsonPath(doc.projectId);

      const nextDoc = structuredClone(doc);
      if (ingestData.rawDayFolder) {
        nextDoc.meta.rawDayFolder = ingestData.rawDayFolder;
      }
      if (ingestData.gpxStats) {
        nextDoc.meta.gpxStats = ingestData.gpxStats;
        const km = ingestData.gpxStats.distanceKm.toFixed(1);
        const asc = Math.round(ingestData.gpxStats.ascentM);
        if (nextDoc.cover.eyebrowText === "PYRENEES · HRP") {
          nextDoc.cover.eyebrowText = `${km} KM  /  +${asc} M  /  PYRENEES`;
        }
      }
      if (ingestData.assets) {
        for (const [id, incoming] of Object.entries(ingestData.assets)) {
          const prev = nextDoc.assets[id];
          nextDoc.assets[id] = {
            ...incoming,
            cache: {
              ...(prev?.cache ?? {}),
              ...(incoming.cache ?? {}),
            },
          };
        }
      }

      nextDoc.revision = doc.revision + 1;
      nextDoc.updatedAt = new Date().toISOString();
      await this.atomicWriteJson(projectJsonPath, nextDoc);
      this.cache.set(doc.projectId, nextDoc);

      const undoInfo = await this.getUndoInfo(doc.projectId);
      sseBus.broadcast(
        "project_updated",
        {
          projectId: doc.projectId,
          revision: nextDoc.revision,
          actor,
          summary: `Ingested ${Object.keys(ingestData.assets ?? {}).length} day assets`,
          project: nextDoc,
          undoInfo,
        },
        doc.projectId
      );
      return nextDoc;
    });
  }

  async getRecentHistoryEntries(
    projectId?: string,
    limit = 35
  ): Promise<
    Array<{
      id: string;
      projectId: string;
      revision: number;
      actor: "agent" | "user";
      summary: string;
      ts: number;
    }>
  > {
    const out: Array<{
      id: string;
      projectId: string;
      revision: number;
      actor: "agent" | "user";
      summary: string;
      ts: number;
    }> = [];

    const readProjectHist = async (pid: string, projectJsonPath: string) => {
      const hist = await this.readHistory(path.dirname(projectJsonPath));
      const slice = hist.entries.slice(-Math.min(limit, 30));
      for (const e of slice) {
        const ts = Date.parse(e.timestamp) || Date.now();
        out.push({
          id: `hist_${pid}_${e.revision}_${ts}`,
          projectId: pid,
          revision: e.revision,
          actor: e.actor === "agent" ? "agent" : "user",
          summary: e.summary || "Timeline edit",
          ts,
        });
      }
    };

    if (projectId) {
      const pPath = await this.resolveProjectPath(projectId);
      if (pPath) {
        await readProjectHist(projectId, pPath);
      }
    } else {
      const listed = await this.listProjectsAndDays();
      const recent = [...listed.projects]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 6);
      for (const p of recent) {
        await readProjectHist(p.projectId, path.join(p.editDir, "project.json"));
      }
    }

    out.sort((a, b) => b.ts - a.ts);
    return out.slice(0, limit);
  }

  async close(): Promise<void> {
    if (this.libraryBroadcastTimer) {
      clearTimeout(this.libraryBroadcastTimer);
      this.libraryBroadcastTimer = null;
    }
    if (this.libraryWatcher) {
      await this.libraryWatcher.close();
      this.libraryWatcher = null;
    }
    for (const watcher of this.watchers.values()) {
      await watcher.close();
    }
    this.watchers.clear();
  }
}

export const projectStore = new ProjectStore({ watchEnabled: true });
