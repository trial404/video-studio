import fs from "node:fs";
import path from "node:path";
import { DayClipIndexSchema, type CleanShot, type DayClipIndex } from "../shared/clipIndexSchema";
import { runEphemeralAgent, type AgentProviderPref } from "./agentRunner";
import { compileYapTrialReels } from "./compiler/yapMinerCompiler";
import { appendTokenLedgerEntry } from "./dayAuditStore";
import { jobManager, type JobRecord, type JobRunContext } from "./jobManager";
import { HRP_EDITS_ROOT, ORICO_ROOT } from "./projectStore";
import { runPythonJob } from "./pythonBridge";
import { buildRenderStages, renderProjectVideo } from "./remotionRenderer";

const VIDEO_RE = /\.(mp4|mov|m4v)$/i;

export function clipIndexPathFor(dir: string): string {
  return path.join(dir, "cache", "clip_index.json");
}

export function readClipIndex(dir: string): DayClipIndex | null {
  const p = clipIndexPathFor(dir);
  if (!fs.existsSync(p)) return null;
  try {
    return DayClipIndexSchema.parse(JSON.parse(fs.readFileSync(p, "utf-8")));
  } catch {
    return null;
  }
}

function writeClipIndex(dir: string, idx: DayClipIndex): void {
  const p = clipIndexPathFor(dir);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const pending = p + ".pending";
  fs.writeFileSync(pending, JSON.stringify(DayClipIndexSchema.parse(idx)), "utf-8");
  fs.renameSync(pending, p);
}

export function listVideoFiles(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => VIDEO_RE.test(f) && !f.startsWith("."));
  } catch {
    return [];
  }
}

function resolvePhotosFolder(dir: string): string | undefined {
  const localPhotos = path.join(dir, "photos");
  if (fs.existsSync(localPhotos) && fs.statSync(localPhotos).isDirectory()) {
    return localPhotos;
  }
  const dayName = path.basename(dir);
  const oricoPhotos = path.join(ORICO_ROOT, "videos", dayName, "photos");
  if (fs.existsSync(oricoPhotos) && fs.statSync(oricoPhotos).isDirectory()) {
    return oricoPhotos;
  }
  return undefined;
}

/** Stage A: local Python scan (runs in the server process, outside any CLI sandbox, so Metal/mlx works). */
export async function runStageA(
  jobCtx: JobRunContext,
  dir: string,
  opts: { onlyFiles?: string[]; force?: boolean; pctStart: number; pctSpan: number; stageId: string }
): Promise<boolean> {
  jobCtx.setStageStatus(opts.stageId, "running", "Checking existing index");
  const existing = readClipIndex(dir);
  const onDisk = listVideoFiles(dir);
  if (!onDisk.length) throw new Error("No video proxies in this folder");
  if (opts.onlyFiles?.some(f => !onDisk.includes(f))) throw new Error("Clip missing from source folder");
  const photosFolder = resolvePhotosFolder(dir);
  const existingVideoIds = existing
    ? Object.values(existing.assets)
        .filter((a) => a.mediaType !== "still_photo")
        .map((a) => a.assetId)
    : [];
  const hasWhisperTranscripts = existing
    ? Object.values(existing.assets).some((a) => (a.transcriptWords?.length ?? 0) > 0)
    : false;
  const rawWarnings = (existing?.layer1Health as { warnings?: unknown } | undefined)?.warnings;
  const whisperFailedPreviously =
    Array.isArray(rawWarnings) && rawWarnings.some((w) => String(w).includes("WHISPER_SILENT_FAILURE"));
  const needsScan =
    opts.force ||
    Boolean(opts.onlyFiles?.length) ||
    !existing ||
    whisperFailedPreviously ||
    (!hasWhisperTranscripts && existingVideoIds.length >= 6) ||
    existingVideoIds.length !== onDisk.length ||
    onDisk.some((f) => !existing.assets[path.parse(f).name]);

  if (!needsScan) {
    jobCtx.setStageStatus(opts.stageId, "skipped", "Index already matches files");
    return false;
  }

  await runPythonJob({
    script: "clip_scanner.py",
    subcommand: "scan-day",
    args: {
      dayFolder: dir,
      includeStills: true,
      ...(photosFolder ? { photosFolder } : {}),
      skipWhisper: false,
      ...(opts.onlyFiles?.length ? { onlyFiles: opts.onlyFiles } : {}),
    },
    jobType: "scan-day",
    projectId: path.basename(dir),
    signal: jobCtx.signal,
    suppressBroadcast: true,
    onPid: (pid) => jobCtx.registerPid(pid),
    onProgress: (ev) => {
      jobCtx.setStageStatus(opts.stageId, "running", ev.stage);
      jobCtx.update({ pct: opts.pctStart + Math.round((ev.pct / 100) * opts.pctSpan), stage: ev.stage });
    },
  });
  jobCtx.setStageStatus(opts.stageId, "done", opts.onlyFiles?.length ? `Re-scanned ${opts.onlyFiles.length}` : "Scanned videos + stills");
  return true;
}

/** Stage B: label 4x4 grids & stills in batches of 6 via an ephemeral headless CLI worker. */
export async function runStageB(
  jobCtx: JobRunContext,
  dir: string,
  provider: AgentProviderPref,
  opts: { onlyAssetIds?: string[]; pctStart: number; pctSpan: number; stageId: string }
): Promise<DayClipIndex> {
  const idx = readClipIndex(dir);
  if (!idx) throw new Error(`No clip_index.json in ${dir} — run the scan first.`);
  const initialIndex = JSON.stringify(idx);
  if (idx.stageBCommitted && !opts.onlyAssetIds?.length) {
    jobCtx.setStageStatus(opts.stageId, "skipped", "Labels already committed");
    return idx;
  }

  const targets = Object.values(idx.assets).filter(
    (a) => !opts.onlyAssetIds?.length || opts.onlyAssetIds.includes(a.assetId)
  );
  const batchSize = 6;
  const batches = Math.max(1, Math.ceil(targets.length / batchSize));
  for (let i = 0; i < targets.length; i += batchSize) {
    jobCtx.signal.throwIfAborted();
    const batch = targets.slice(i, i + batchSize);
    const bNum = i / batchSize + 1;
    jobCtx.setStageStatus(opts.stageId, "running", `Labeling batch ${bNum}/${batches}`);
    jobCtx.update({
      pct: opts.pctStart + Math.round((bNum / batches) * opts.pctSpan),
      stage: `AI visual labeling ${bNum}/${batches}`,
    });
    const imagePaths = batch
      .flatMap((a) =>
        a.cleanShots.map((cs) => {
          if (cs.gridPath && fs.existsSync(cs.gridPath)) return cs.gridPath;
          if (a.mediaType === "still_photo" && a.proxyPath && fs.existsSync(a.proxyPath)) return a.proxyPath;
          return null;
        })
      )
      .filter((p): p is string => Boolean(p));

    if (imagePaths.length === 0) {
      continue;
    }
    const prompt = [
      "Follow .agents/skills/index-day/SKILL.md.",
      `Inspect these 4x4 contact grids and still photos: ${imagePaths.join(", ")}.`,
      "IMPORTANT: Accurately flag hasTalkingFace=true whenever the person is speaking to camera / selfie talking head (even if muted/ambiguous), and classify visualTier strictly as HERO (cinematic/memorable), USABLE (clean B-roll), or SKIP_FILLER (shaky/blurry/boring/pocket/adjusting camera).",
      'Return ONLY JSON: { "updates": [ { "selectId": string, "shotScale": "tight_detail"|"pov_walk"|"medium_subject"|"wide_scale", "hasTalkingFace": boolean, "visualTier": "HERO"|"USABLE"|"SKIP_FILLER", "hasVisibleWater": boolean, "isWalkingShot": boolean, "visualPeakSec": number, "description": string, "keywords": string[] } ], "yaps": [ { "yapId": string, "hookLine": string, "corePoint": string } ] }.',
    ].join("\n");

    let parsed: { updates?: Array<Record<string, unknown>>; yaps?: Array<Record<string, unknown>> } | undefined;
    try {
      const res = await runEphemeralAgent({
        provider,
        images: imagePaths,
        signal: jobCtx.signal,
        prompt,
        stdinPayload: JSON.stringify(
          batch.map((a) => ({
            assetId: a.assetId,
            mediaType: a.mediaType ?? "video_clip",
            confidenceFlag: a.confidenceFlag,
            transcriptSample: (a.transcriptWords ?? []).slice(0, 12).map((w) => w.word).join(" "),
            cleanShots: a.cleanShots.map((cs) => ({
              selectId: cs.selectId,
              cleanInSec: cs.cleanInSec,
              cleanOutSec: cs.cleanOutSec,
              imagePath: cs.gridPath || (a.mediaType === "still_photo" ? a.proxyPath : undefined),
            })),
            yapCandidates: a.yapCandidates.map((y) => ({ yapId: y.yapId, hookLine: y.hookLine })),
          }))
        ),
      });
      parsed = res.parsedJson as typeof parsed;
    } catch (err) {
      jobCtx.setStageStatus(opts.stageId, "error", String(err).slice(0, 160));
      throw err;
    }

    if (!Array.isArray(parsed?.updates) || parsed.updates.length === 0) {
      throw new Error("Incomplete grid labels. Index remains pending.");
    }
    for (const upd of parsed.updates) {
      for (const asset of batch) {
        const shot = asset.cleanShots.find((cs) => cs.selectId === upd.selectId);
        if (!shot) continue;
        if (typeof upd.shotScale === "string") shot.shotScale = upd.shotScale as CleanShot["shotScale"];
        if (typeof upd.hasTalkingFace === "boolean") {
          shot.hasTalkingFace = upd.hasTalkingFace;
          shot.confidenceFlag = upd.hasTalkingFace ? "CONFIRMED_TALKING_CLIP" : "CONFIRMED_BROLL";
          asset.confidenceFlag = upd.hasTalkingFace ? "CONFIRMED_TALKING_CLIP" : "CONFIRMED_BROLL";
        }
        if (upd.visualTier === "HERO" || upd.visualTier === "USABLE" || upd.visualTier === "SKIP_FILLER") {
          shot.visualTier = upd.visualTier;
          shot.cinematicScore = upd.visualTier === "HERO" ? 90 : upd.visualTier === "USABLE" ? 65 : 22;
        }
        if (typeof upd.hasVisibleWater === "boolean") shot.hasVisibleWater = upd.hasVisibleWater;
        if (typeof upd.isWalkingShot === "boolean") shot.isWalkingShot = upd.isWalkingShot;
        if (typeof upd.visualPeakSec === "number") {
          shot.visualPeakSec =
            asset.mediaType === "still_photo"
              ? 0
              : Math.min(shot.cleanOutSec, Math.max(shot.cleanInSec, upd.visualPeakSec));
        }
        if (typeof upd.description === "string" && upd.description.trim()) shot.description = upd.description.trim();
        if (Array.isArray(upd.keywords)) shot.keywords = upd.keywords.map(String);
      }
    }
    for (const y of parsed?.yaps ?? []) {
      for (const asset of batch) {
        const yap = asset.yapCandidates.find((c) => c.yapId === y.yapId);
        if (!yap) continue;
        if (typeof y.hookLine === "string") yap.hookLine = y.hookLine;
        if (typeof y.corePoint === "string") yap.corePoint = y.corePoint;
      }
    }
  }

  jobCtx.signal.throwIfAborted();
  const current = readClipIndex(dir);
  if (!current || JSON.stringify(current) !== initialIndex) throw new Error("Scan changed during labeling. Retry.");
  idx.stageBCommitted = Object.values(idx.assets).every((a) => a.cleanShots.every((s) => s.description.trim()));
  writeClipIndex(dir, idx);
  jobCtx.setStageStatus(opts.stageId, "done", `${targets.length} assets labeled`);
  return idx;
}

/** Stage A2: build 5 motion/human-grouped 0-token native .mp4 Dailies + update handoff gate. */
export async function runDailiesBuild(
  jobCtx: JobRunContext,
  dir: string,
  opts: { force?: boolean; pctStart: number; pctSpan: number; stageId: string }
): Promise<Record<string, unknown>> {
  jobCtx.setStageStatus(opts.stageId, "running", "Building 5 motion-grouped Dailies (0 AI tokens)");
  const photosFolder = resolvePhotosFolder(dir);
  const res = await runPythonJob<Record<string, unknown>>({
    script: "dailies_builder.py",
    subcommand: "build-dailies",
    args: {
      dayFolder: dir,
      ...(photosFolder ? { photosFolder } : {}),
      force: Boolean(opts.force),
    },
    jobType: "build-dailies",
    projectId: path.basename(dir),
    signal: jobCtx.signal,
    suppressBroadcast: true,
    onPid: (pid) => jobCtx.registerPid(pid),
    onProgress: (ev) => {
      jobCtx.setStageStatus(opts.stageId, "running", ev.stage);
      jobCtx.update({ pct: opts.pctStart + Math.round((ev.pct / 100) * opts.pctSpan), stage: ev.stage });
    },
  });
  jobCtx.setStageStatus(opts.stageId, "done", "5 Dailies & handoff gate ready (0 tokens)");
  return res;
}

export function startIndexJob(params: {
  dir: string;
  provider?: AgentProviderPref;
  onlyFiles?: string[];
  force?: boolean;
}): JobRecord {
  const label = params.onlyFiles?.length
    ? `Local M1 scan · ${params.onlyFiles.join(", ")}`
    : `Local M1 prep (0 tokens) · ${path.basename(params.dir)}`;
  const { job } = jobManager.enqueueJob({
    projectId: path.basename(params.dir),
    jobType: params.onlyFiles?.length ? "index-clip" : "index-folder",
    label,
    engine: "Apple Silicon MPS",
    stages: [
      { id: "scan", label: "Local M1 scan (30fps atoms, Apple Vision, 1-load Whisper)", status: "pending" },
      { id: "dailies", label: "Build 5 motion-grouped Dailies & handoff gate", status: "pending" },
    ],
    runner: async (jobCtx) => {
      const t0 = Date.now();
      await runStageA(jobCtx, params.dir, {
        onlyFiles: params.onlyFiles,
        force: params.force,
        pctStart: 3,
        pctSpan: 62,
        stageId: "scan",
      });
      await runDailiesBuild(jobCtx, params.dir, {
        force: true,
        pctStart: 67,
        pctSpan: 31,
        stageId: "dailies",
      });
      const idx = readClipIndex(params.dir);
      const durationSec = Math.round(((Date.now() - t0) / 1000) * 10) / 10;
      appendTokenLedgerEntry(params.dir, {
        phase: "local_m1_prep",
        provider: "apple_silicon_mps",
        model: "Apple Vision + mlx-whisper-turbo",
        inputTokens: 0,
        outputTokens: 0,
        estimated: false,
        durationSec,
        summary: `Scanned ${Object.keys(idx?.assets ?? {}).length} assets & built 5 Dailies locally (0 AI tokens)`,
      });
      return {
        ok: true,
        clipIndexPath: clipIndexPathFor(params.dir),
        assetCount: Object.keys(idx?.assets ?? {}).length,
        llmTokensUsed: 0,
        durationSec,
      };
    },
  });
  return job;
}

export type ClipIndexOverride =
  | { action: "unquarantine"; assetId: string; zoneIndex: number }
  | { action: "update_shot"; selectId: string; patch: Partial<CleanShot> }
  | { action: "insert_select"; assetId: string; atSec: number; durationSec?: number };

export function applyClipIndexOverride(dir: string, ov: ClipIndexOverride): DayClipIndex {
  const idx = readClipIndex(dir);
  if (!idx) throw new Error(`No clip_index.json in ${dir}`);

  if (ov.action === "unquarantine") {
    const a = idx.assets[ov.assetId];
    if (!a) throw new Error(`Asset not in index: ${ov.assetId}`);
    a.quarantinedZones.splice(ov.zoneIndex, 1);
  } else if (ov.action === "update_shot") {
    const allowed: Array<keyof CleanShot> = [
      "shotScale",
      "hasTalkingFace",
      "hasVisibleWater",
      "isWalkingShot",
      "visualPeakSec",
      "cleanInSec",
      "cleanOutSec",
      "description",
      "keywords",
    ];
    let found = false;
    for (const a of Object.values(idx.assets)) {
      const shot = a.cleanShots.find((s) => s.selectId === ov.selectId);
      if (!shot) continue;
      for (const k of allowed) {
        if (k in ov.patch) (shot as Record<string, unknown>)[k] = (ov.patch as Record<string, unknown>)[k];
      }
      if (shot.cleanInSec >= shot.cleanOutSec || shot.cleanOutSec > a.durationSec) throw new Error("Invalid select bounds");
      shot.visualPeakSec = Math.max(shot.cleanInSec, Math.min(shot.cleanOutSec, shot.visualPeakSec));
      found = true;
    }
    if (!found) throw new Error(`Select not found: ${ov.selectId}`);
  } else if (ov.action === "insert_select") {
    const a = idx.assets[ov.assetId];
    if (!a) throw new Error(`Asset not in index: ${ov.assetId}`);
    const dur = ov.durationSec ?? 2.5;
    const inSec = Math.max(0, Math.min(a.durationSec - 0.5, ov.atSec - dur / 2));
    const outSec = Math.min(a.durationSec, inSec + dur);
    const base = a.cleanShots[0];
    const nextNum = a.cleanShots.length + 1;
    a.cleanShots.push({
      selectId: `${a.assetId}_s${String(nextNum).padStart(2, "0")}`,
      assetId: a.assetId,
      cleanInSec: Number(inSec.toFixed(2)),
      visualPeakSec: Number(ov.atSec.toFixed(2)),
      cleanOutSec: Number(outSec.toFixed(2)),
      shotScale: base?.shotScale ?? "wide_scale",
      motionClass: base?.motionClass ?? "static_subject",
      hasTalkingFace: base?.hasTalkingFace ?? false,
      hasVisibleWater: base?.hasVisibleWater ?? false,
      isWalkingShot: base?.isWalkingShot ?? false,
      audioClass: base?.audioClass ?? "clean_field_audio",
      horizonTiltDeg: base?.horizonTiltDeg ?? 0,
      transients: [],
      ...(base?.gridPath ? { gridPath: base.gridPath } : {}),
      description: "Manual select",
      keywords: [],
    });
  }

  writeClipIndex(dir, idx);
  return idx;
}

export function startRenderShortJob(dir: string, yapId: string): JobRecord {
  const idx = readClipIndex(dir);
  if (!idx) throw new Error(`No clip_index.json in ${dir}`);
  const slug = path.basename(dir).toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const editsRoot = path.join(HRP_EDITS_ROOT, slug.startsWith("day-") ? slug : "day-" + slug);
  const all = compileYapTrialReels(dir, editsRoot, idx, 24);
  const match = all.find((y) => y.yapId === yapId);
  if (!match) throw new Error(`Short candidate ${yapId} is outside 12–75s or not in the index.`);

  if (fs.existsSync(path.join(match.project.meta.editDir, "project.json"))) {
    match.project.projectId += "__" + Date.now();
    match.project.meta.editDir = path.join(editsRoot, match.project.projectId);
  }
  fs.mkdirSync(match.project.meta.editDir, { recursive: true });
  const projectJsonPath = path.join(match.project.meta.editDir, "project.json");
  fs.writeFileSync(projectJsonPath, JSON.stringify(match.project, null, 2), "utf-8");

  const { job } = jobManager.enqueueJob({
    projectId: match.project.projectId,
    jobType: "render-video",
    label: `Render short · ${yapId}`,
    engine: "VideoToolbox GPU",
    stages: buildRenderStages("proxy"),
    runner: (jobCtx) =>
      renderProjectVideo({ project: match.project, projectJsonPath, mode: "proxy", jobCtx }),
  });
  return job;
}
