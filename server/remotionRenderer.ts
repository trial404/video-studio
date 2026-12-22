import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { bundle } from "@remotion/bundler";
import {
  makeCancelSignal,
  renderMedia,
  renderStill,
  selectComposition,
} from "@remotion/renderer";
import type { ProjectDocument } from "../shared/schema";
import { REPO_ROOT, runPythonJob } from "./pythonBridge";
import { RAW_DRIVE_LABEL, RAW_VOLUME_ROOT } from "./config";
import { isRawDriveMounted } from "./projectStore";
import {
  JobCancelledError,
  jobManager,
  purgeConformCache,
  type JobRunContext,
  type JobStageEntry,
} from "./jobManager";

export const MEDIA_BASE_URL = "http://127.0.0.1:8796";

let cachedServeUrl: string | null = null;
let cachedBundleBuiltAtMs = 0;
let bundleInFlight: Promise<string> | null = null;

function newestMtimeUnder(dir: string): number {
  let newest = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        newest = Math.max(newest, newestMtimeUnder(full));
      } else {
        newest = Math.max(newest, fs.statSync(full).mtimeMs);
      }
    }
  } catch {
    // ignore missing dir
  }
  return newest;
}

async function ensureBundle(
  forceRebundle = false,
  jobCtx?: JobRunContext
): Promise<string> {
  const latestSrcMtime = Math.max(
    newestMtimeUnder(path.resolve(REPO_ROOT, "src/remotion")),
    newestMtimeUnder(path.resolve(REPO_ROOT, "shared"))
  );
  const needsRebuild = forceRebundle || latestSrcMtime > cachedBundleBuiltAtMs;
  if (cachedServeUrl && !needsRebuild) {
    return cachedServeUrl;
  }
  if (bundleInFlight && !needsRebuild) {
    return bundleInFlight;
  }

  const entryPoint = path.resolve(REPO_ROOT, "src/remotion/index.ts");
  const outDir = path.join(REPO_ROOT, "data/cache/bundle");

  bundleInFlight = (async () => {
    try {
      const serveUrl = await bundle({
        entryPoint,
        outDir,
        onProgress: (pct) => {
          jobCtx?.update({
            stage: `Bundling Remotion composition (${pct}%)`,
          });
        },
      });
      cachedServeUrl = serveUrl;
      cachedBundleBuiltAtMs = Date.now();
      return serveUrl;
    } finally {
      bundleInFlight = null;
    }
  })();

  return bundleInFlight;
}

function computeTimelineDurationFrames(project: ProjectDocument): number {
  let maxEnd = 0;
  for (const track of project.tracks) {
    for (const item of track.items) {
      const end = item.startFrame + item.durationInFrames;
      if (end > maxEnd) maxEnd = end;
    }
  }
  return Math.max(maxEnd, project.meta.fps * 2);
}

/**
 * Returns true if the timeline can run through the native FFmpeg + h264_videotoolbox fast path.
 * In proxy / preview_slice modes, NEVER spawn full-timeline Headless Chrome Remotion (16GB M1 guardrail).
 */
export function canUseFastVideoToolboxPath(
  project: ProjectDocument,
  mode: RenderVideoParams["mode"]
): boolean {
  if (mode === "cover_png") return false;
  if (mode === "proxy" || mode === "preview_slice") return true;
  for (const track of project.tracks) {
    if (track.muted || track.visible === false) continue;
    if (track.id === "V2_OVERLAY") {
      const active = track.items.some((it) => !it.muted);
      if (active) return false;
    }
    if (track.id === "V3_TITLES") {
      // Native fast_renderer.py renders static micro-captions (maskMode === "none");
      // only behind-subject depth-masked titles require Remotion Chrome.
      const needsDepthMask = track.items.some(
        (it) => !it.muted && (it.type !== "depth_title" || it.maskMode !== "none")
      );
      if (needsDepthMask) return false;
    }
    if (track.id === "V1_MAIN") {
      for (const item of track.items) {
        if (item.muted) continue;
        if (item.type === "depth_title" || item.type === "graphic" || item.type === "remotion_scene") {
          return false;
        }
        if ((item.type === "video" || item.type === "photo") && item.transitionIn) {
          return false;
        }
      }
    }
  }
  return true;
}

function pruneStaleCacheFiles(maxAgeDays = 7): void {
  const cutoffMs = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  for (const sub of ["scenes", "conform"]) {
    const dir = path.join(REPO_ROOT, "data", "cache", sub);
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const full = path.join(dir, entry.name);
        const st = fs.statSync(full);
        if (st.mtimeMs < cutoffMs) {
          fs.unlinkSync(full);
        }
      }
    } catch {
      // ignore missing cache dir
    }
  }
}

function computeAudioMixHash(
  project: ProjectDocument,
  sliceStartSec?: number,
  sliceEndSec?: number
): string {
  const audioTracks = project.tracks
    .filter((t) => t.kind.startsWith("audio_"))
    .map((t) => ({
      id: t.id,
      muted: Boolean(t.muted),
      gainDb: t.gainDb ?? 0,
      audioFx: t.audioFx ?? null,
      items: t.items.map((it) => {
        const asset = "assetId" in it ? project.assets[it.assetId] : undefined;
        const src =
          asset?.cache?.cleanedStemWav || asset?.masterPath || asset?.proxyPath || "";
        let sig = src;
        if (src) {
          try {
            const st = fs.statSync(src);
            sig = `${src}|${st.size}|${Math.round(st.mtimeMs)}`;
          } catch {
            // missing file signature stays path
          }
        }
        return { it, sig };
      }),
    }));
  const payload = JSON.stringify({
    v: 2,
    fps: project.meta.fps,
    audioMix: project.audioMix,
    audioTracks,
    sliceStartSec: sliceStartSec ?? null,
    sliceEndSec: sliceEndSec ?? null,
  });
  return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 16);
}

export function buildRenderStages(mode: RenderVideoParams["mode"]): JobStageEntry[] {
  if (mode === "cover_png") {
    return [
      { id: "bundle", label: "Prepare CoverStill", status: "pending" },
      { id: "encode", label: "Render 9:16 & 3:4 PNGs", status: "pending" },
    ];
  }
  return [
    { id: "conform", label: "SSD Conform", status: "pending" },
    { id: "audio", label: "Audio Mix", status: "pending" },
    { id: "encode", label: "Video Encode", status: "pending" },
    { id: "finalize", label: "Finalize", status: "pending" },
  ];
}

export interface RenderVideoParams {
  project: ProjectDocument;
  projectJsonPath: string;
  mode: "proxy" | "preview_slice" | "master" | "cover_png";
  startSec?: number;
  endSec?: number;
  outputName?: string;
  allowProxyFallback?: boolean;
  forceRebundle?: boolean;
  forceRemotion?: boolean;
  dualStemTrendingExport?: boolean;
  jobCtx?: JobRunContext;
}

export interface RenderVideoResult {
  mode: RenderVideoParams["mode"];
  engine?: "VideoToolbox GPU" | "Remotion Chrome";
  outputPath?: string;
  cleanStemsOutputPath?: string;
  cover9x16Path?: string;
  cover3x4Path?: string;
  masterMixPath?: string;
  contactStripPath?: string;
  subZoomPath?: string;
  loudness?: Record<string, unknown>;
  durationFrames?: number;
}

interface ConformedClipEntry {
  conformedPath: string;
  winStartFrame: number;
  winDurFrames: number;
  trimOffsetInConformed?: number;
  isHdrTonemapped?: boolean;
  usedMaster?: boolean;
}

export async function renderProjectVideo(
  params: RenderVideoParams
): Promise<RenderVideoResult> {
  const { project, projectJsonPath, mode, jobCtx } = params;
  const rendersDir = path.join(project.meta.editDir, "renders");
  await fs.promises.mkdir(rendersDir, { recursive: true });
  pruneStaleCacheFiles(7);

  const checkCancelled = () => {
    if (jobCtx?.signal.aborted) {
      throw new JobCancelledError(jobCtx.jobId);
    }
  };

  // Cover PNG mode: render 9:16 (1080x1920) and 3:4 (1080x1440) stills via CoverStill
  if (mode === "cover_png") {
    jobCtx?.update({ engine: "Remotion Chrome", pct: 5, stage: "Bundling CoverStill" });
    jobCtx?.setStageStatus("bundle", "running");
    const serveUrl = await ensureBundle(Boolean(params.forceRebundle), jobCtx);
    checkCancelled();
    jobCtx?.setStageStatus("bundle", "done");

    jobCtx?.setStageStatus("encode", "running", "1080x1920 & 1080x1440");
    const baseName =
      params.outputName?.replace(/\.png$/i, "") ||
      `${project.projectId}_rev${project.revision}_cover`;
    const cover9x16Path = path.join(rendersDir, `${baseName}_9x16.png`);
    const cover3x4Path = path.join(rendersDir, `${baseName}_3x4.png`);

    const inputProps9x16: Record<string, unknown> = {
      project,
      mediaBaseUrl: MEDIA_BASE_URL,
      renderMode: isRawDriveMounted() ? "master" : "proxy",
      fastPreview: false,
      masterMixUrl: undefined,
      aspectRatio: "9:16",
    };

    const comp9x16 = await selectComposition({
      serveUrl,
      id: "CoverStill",
      inputProps: inputProps9x16,
    });
    checkCancelled();
    jobCtx?.update({ pct: 45, stage: "Rendering 1080x1920 (9:16) Cover PNG" });
    await renderStill({
      composition: { ...comp9x16, width: 1080, height: 1920 },
      serveUrl,
      output: cover9x16Path,
      inputProps: inputProps9x16,
      imageFormat: "png",
    });

    const inputProps3x4: Record<string, unknown> = {
      ...inputProps9x16,
      aspectRatio: "3:4",
    };
    const comp3x4 = await selectComposition({
      serveUrl,
      id: "CoverStill",
      inputProps: inputProps3x4,
    });
    checkCancelled();
    jobCtx?.update({ pct: 80, stage: "Rendering 1080x1440 (3:4) IG Grid Cover PNG" });
    await renderStill({
      composition: { ...comp3x4, width: 1080, height: 1440 },
      serveUrl,
      output: cover3x4Path,
      inputProps: inputProps3x4,
      imageFormat: "png",
    });

    jobCtx?.setStageStatus("encode", "done");
    return {
      mode,
      engine: "Remotion Chrome",
      outputPath: cover9x16Path,
      cover9x16Path,
      cover3x4Path,
    };
  }

  const renderMode: "proxy" | "master" = mode === "master" ? "master" : "proxy";
  const isProxyOrSlice = mode === "proxy" || mode === "preview_slice";
  const useFastPath = isProxyOrSlice || (!params.forceRemotion && canUseFastVideoToolboxPath(project, mode));
  const engine: "VideoToolbox GPU" | "Remotion Chrome" = useFastPath
    ? "VideoToolbox GPU"
    : "Remotion Chrome";
  jobCtx?.update({ engine, pct: 2, stage: `Preparing ${mode} (${engine})` });

  const renderProject = structuredClone(project);
  let conformedByClipId: Record<string, ConformedClipEntry> = {};

  // Pre-seed conformedByClipId from FCP Color Strip graded clips when present on disk
  const gradedMap = project.meta.gradedClipsByClipId ?? {};
  let gradedReadyCount = 0;
  for (const [clipId, entry] of Object.entries(gradedMap)) {
    if (entry?.conformedPath && fs.existsSync(entry.conformedPath)) {
      conformedByClipId[clipId] = {
        conformedPath: entry.conformedPath,
        winStartFrame: entry.winStartFrame ?? 0,
        winDurFrames: 0,
        usedMaster: true,
      };
      gradedReadyCount++;
    }
  }

  // 1. SSD Conform Stage (master mode)
  // On VideoToolbox fast-path, fast_renderer.py decodes + HDR-tonemaps directly from raw originals (or graded clips) in 1 pass.
  // Only run Stage 1 SSD Conform for the Remotion Chrome fallback path.
  if (renderMode === "master") {
    if (!isRawDriveMounted() && !params.allowProxyFallback && gradedReadyCount === 0) {
      throw new Error(
        `${RAW_VOLUME_ROOT} (${RAW_DRIVE_LABEL}) is not mounted. Mount the ${RAW_DRIVE_LABEL} drive for 1080p Master Export, ingest an FCP Color Strip, or pass allowProxyFallback: true.`
      );
    }
    if (useFastPath) {
      jobCtx?.setStageStatus(
        "conform",
        gradedReadyCount > 0 ? "done" : "skipped",
        gradedReadyCount > 0
          ? `Using ${gradedReadyCount} FCP-graded clips -> VideoToolbox`
          : `Direct 1-pass ${RAW_DRIVE_LABEL} -> VideoToolbox`
      );
    } else {
      jobCtx?.setStageStatus("conform", "running", "Starting 4x parallel SSD staging");
      jobCtx?.update({ pct: 5, stage: `SSD Conform (${RAW_DRIVE_LABEL} -> local SSD)` });

      const conformRes = await runPythonJob<{
        conformedByClipId?: Record<string, ConformedClipEntry>;
        conformedMap?: Record<string, string>;
        segments?: Record<string, string>;
        count?: number;
      }>({
        script: "conform_engine.py",
        subcommand: "conform-timeline",
        args: {
          projectPath: projectJsonPath,
          handleFrames: 16,
          maxWorkers: 2,
          maxCacheGb: 2.0,
          allowProxyFallback: Boolean(params.allowProxyFallback),
        },
        jobType: "conform-timeline",
        projectId: project.projectId,
        signal: jobCtx?.signal,
        suppressBroadcast: Boolean(jobCtx),
        onPid: (pid) => jobCtx?.registerPid(pid),
        onProgress: (ev) => {
          const mappedPct = 5 + Math.round((ev.pct / 100) * 20);
          jobCtx?.setStageStatus("conform", "running", ev.stage);
          jobCtx?.update({ pct: mappedPct, stage: ev.stage });
        },
      });
      checkCancelled();

      if (conformRes.conformedByClipId && Object.keys(conformRes.conformedByClipId).length > 0) {
        conformedByClipId = conformRes.conformedByClipId;
        // Wire EACH clip item to its own SSD conformed segment & adjust trimBeforeFrames to handle offset!
        for (const track of renderProject.tracks) {
          if (track.id !== "V1_MAIN" && track.id !== "V2_OVERLAY") continue;
          for (const item of track.items) {
            if (item.type !== "video") continue;
            const entry = conformedByClipId[item.id];
            if (!entry || !entry.conformedPath || !fs.existsSync(entry.conformedPath)) continue;
            const origAsset = renderProject.assets[item.assetId];
            if (!origAsset) continue;
            const stagedAssetId = `${item.assetId}__ssd_${item.id}`;
            renderProject.assets[stagedAssetId] = {
              ...origAsset,
              id: stagedAssetId,
              masterPath: entry.conformedPath,
              proxyPath: entry.conformedPath,
              durationFrames: entry.winDurFrames,
            };
            item.assetId = stagedAssetId;
            item.trimBeforeFrames =
              typeof entry.trimOffsetInConformed === "number"
                ? Math.max(0, entry.trimOffsetInConformed)
                : Math.max(0, item.trimBeforeFrames - (entry.winStartFrame ?? 0));
          }
        }
        jobCtx?.setStageStatus(
          "conform",
          "done",
          `${Object.keys(conformedByClipId).length} clips staged on SSD`
        );
      } else {
        const legacyMap = conformRes.conformedMap ?? conformRes.segments ?? {};
        for (const [assetId, conformedPath] of Object.entries(legacyMap)) {
          if (renderProject.assets[assetId] && typeof conformedPath === "string") {
            renderProject.assets[assetId].masterPath = conformedPath;
          }
        }
        jobCtx?.setStageStatus("conform", "done", "Complete");
      }
    }
  } else {
    jobCtx?.setStageStatus("conform", "skipped", "Proxy mode (local proxies)");
  }

  // 2. Audio Mix Stage (48kHz flat linear normalization + audio-only hash cache + sliced preview mix)
  let masterMixUrl: string | undefined;
  let masterMixPath: string | undefined;
  let cleanStemsPath: string | undefined;
  let masterMixStartSec = 0;
  const hasAudioItems = renderProject.tracks.some(
    (t) =>
      (t.kind === "audio_live" ||
        t.kind === "audio_vo" ||
        t.kind === "audio_music" ||
        t.kind === "audio_sfx") &&
      !t.muted &&
      t.items.length > 0
  );

  if (hasAudioItems) {
    const useSlicedAudio = useFastPath && mode === "preview_slice";
    const sliceStart = useSlicedAudio ? (params.startSec ?? 0) : undefined;
    const sliceEnd = useSlicedAudio ? (params.endSec ?? 12) : undefined;
    const audioHash = computeAudioMixHash(project, sliceStart, sliceEnd);
    const stemsCacheDir = path.join(REPO_ROOT, "data", "cache", "stems");
    await fs.promises.mkdir(stemsCacheDir, { recursive: true });
    const cachedMixPath = path.join(stemsCacheDir, `mix_${project.projectId}_${audioHash}.wav`);
    const cachedCleanStemsPath = path.join(stemsCacheDir, `mix_${project.projectId}_${audioHash}_clean_stems.wav`);
    const needDualStem = Boolean(params.dualStemTrendingExport);

    if (
      fs.existsSync(cachedMixPath) &&
      fs.statSync(cachedMixPath).size > 1024 &&
      (!needDualStem || (fs.existsSync(cachedCleanStemsPath) && fs.statSync(cachedCleanStemsPath).size > 1024))
    ) {
      masterMixPath = cachedMixPath;
      if (needDualStem) cleanStemsPath = cachedCleanStemsPath;
      masterMixStartSec = sliceStart ?? 0;
      masterMixUrl = `${MEDIA_BASE_URL}/media?path=${encodeURIComponent(masterMixPath)}`;
      jobCtx?.setStageStatus("audio", "done", "Cached 48kHz linear mix");
      jobCtx?.update({ pct: 36, stage: "Audio Mix (instant cache hit)" });
    } else {
      jobCtx?.setStageStatus("audio", "running", "Mixing 48kHz linear WAV (2x parallel)");
      jobCtx?.update({ pct: 24, stage: "Audio Mix (48kHz flat linear)" });
      try {
        const mixRes = await runPythonJob<{
          masterMixWav?: string;
          cleanStemsWav?: string;
          masterMixPath?: string;
          outputPath?: string;
          sliceStartSec?: number;
          appliedLinearGainDb?: number;
        }>({
          script: "audio_engine.py",
          subcommand: "build-master-mix",
          args: {
            projectPath: projectJsonPath,
            outputPath: cachedMixPath,
            dualStemTrendingExport: needDualStem,
            ...(useSlicedAudio ? { startSec: sliceStart, endSec: sliceEnd } : {}),
          },
          jobType: "build-master-mix",
          projectId: project.projectId,
          signal: jobCtx?.signal,
          suppressBroadcast: Boolean(jobCtx),
          onPid: (pid) => jobCtx?.registerPid(pid),
          onProgress: (ev) => {
            const mappedPct = 24 + Math.round((ev.pct / 100) * 14);
            jobCtx?.setStageStatus("audio", "running", ev.stage);
            jobCtx?.update({ pct: mappedPct, stage: ev.stage });
          },
        });
        checkCancelled();
        masterMixPath =
          mixRes.masterMixWav ?? mixRes.masterMixPath ?? mixRes.outputPath ?? cachedMixPath;
        if (needDualStem) {
          cleanStemsPath = mixRes.cleanStemsWav ?? cachedCleanStemsPath;
        }
        masterMixStartSec =
          typeof mixRes.sliceStartSec === "number" ? mixRes.sliceStartSec : (sliceStart ?? 0);
        if (masterMixPath && fs.existsSync(masterMixPath)) {
          masterMixUrl = `${MEDIA_BASE_URL}/media?path=${encodeURIComponent(masterMixPath)}`;
        }
        const gainNote =
          typeof mixRes.appliedLinearGainDb === "number"
            ? ` (${mixRes.appliedLinearGainDb >= 0 ? "+" : ""}${mixRes.appliedLinearGainDb.toFixed(1)} dB flat)`
            : "";
        jobCtx?.setStageStatus("audio", "done", `48kHz linear mix${gainNote}`);
      } catch (err) {
        if (err instanceof JobCancelledError) throw err;
        jobCtx?.setStageStatus("audio", "skipped", "Fallback to inline audio");
      }
    }
  } else {
    jobCtx?.setStageStatus("audio", "skipped", "No audio clips");
  }

  const totalDuration = computeTimelineDurationFrames(renderProject);
  let frameRange: [number, number] | null = null;
  if (mode === "preview_slice") {
    const startFrame = Math.max(0, Math.round((params.startSec ?? 0) * renderProject.meta.fps));
    const endFrame = Math.min(
      totalDuration - 1,
      Math.max(startFrame + 1, Math.round((params.endSec ?? 12) * renderProject.meta.fps) - 1)
    );
    frameRange = [startFrame, endFrame];
  }

  const baseName =
    params.outputName?.replace(/\.mp4$/i, "") ||
    `${project.projectId}_rev${project.revision}_${mode}`;
  const rawOutputPath = path.join(rendersDir, `${baseName}.mp4`);

  // 3. Video Encode Stage — Fast VideoToolbox path OR Remotion Chrome fallback
  if (useFastPath) {
    // Spot-render any remotion_scene items into data/cache/scenes/<hash>.mp4 (concurrency: 2)
    const sceneCacheByItemId: Record<string, string> = {};
    const sceneItems = renderProject.tracks
      .filter((t) => !t.muted && t.visible !== false && (t.id === "V1_MAIN" || t.id === "V2_OVERLAY" || t.id === "V3_TITLES"))
      .flatMap((t) => t.items)
      .filter((it) => !it.muted && it.type === "remotion_scene");

    if (sceneItems.length > 0) {
      const scenesDir = path.join(REPO_ROOT, "data", "cache", "scenes");
      await fs.promises.mkdir(scenesDir, { recursive: true });
      const sw = renderMode === "master" ? renderProject.meta.width : 540;
      const sh = renderMode === "master" ? renderProject.meta.height : 960;
      for (const sc of sceneItems) {
        if (sc.type !== "remotion_scene") continue;
        const keyPayload = JSON.stringify({
          componentId: sc.componentId,
          props: sc.props,
          dur: sc.durationInFrames,
          fps: renderProject.meta.fps,
          sw,
          sh,
        });
        const hash = crypto.createHash("sha256").update(keyPayload).digest("hex").slice(0, 16);
        const cachedMp4 = path.join(scenesDir, `scene_${hash}.mp4`);
        if (!fs.existsSync(cachedMp4) || fs.statSync(cachedMp4).size < 1024) {
          jobCtx?.update({ engine: "Remotion Spot-Scene", stage: `Spot-rendering ${sc.componentId} (cached)` });
          const serveUrl = await ensureBundle(Boolean(params.forceRebundle), jobCtx);
          const spotProps = {
            componentId: sc.componentId,
            props: sc.props,
            project: renderProject,
            mediaBaseUrl: MEDIA_BASE_URL,
            renderMode,
            fps: renderProject.meta.fps,
            width: sw,
            height: sh,
            durationInFrames: sc.durationInFrames,
          };
          const comp = await selectComposition({ serveUrl, id: "SceneSpot", inputProps: spotProps });
          await renderMedia({
            composition: { ...comp, width: sw, height: sh, fps: renderProject.meta.fps, durationInFrames: sc.durationInFrames },
            serveUrl,
            codec: "h264",
            imageFormat: "jpeg",
            concurrency: 2,
            hardwareAcceleration: "if-possible",
            videoBitrate: renderMode === "master" ? "16M" : "4M",
            outputLocation: cachedMp4,
            inputProps: spotProps,
          });
        }
        sceneCacheByItemId[sc.id] = cachedMp4;
      }
    }

    jobCtx?.update({ engine: "VideoToolbox GPU" });
    jobCtx?.setStageStatus("encode", "running", "FFmpeg h264_videotoolbox fast path");
    jobCtx?.update({
      engine: "VideoToolbox GPU",
      pct: 38,
      stage: `3. Video Encode (${mode} via VideoToolbox GPU)`,
    });

    await runPythonJob<{ outputPath?: string; encoder?: string }>({
      script: "fast_renderer.py",
      subcommand: "render-fast",
      args: {
        projectPath: projectJsonPath,
        mode,
        outputPath: rawOutputPath,
        masterMixPath,
        masterMixStartSec,
        allowProxyFallback: Boolean(params.allowProxyFallback),
        conformedByClipId,
        sceneCacheByItemId,
        ...(mode === "preview_slice"
          ? { startSec: params.startSec ?? 0, endSec: params.endSec ?? 12 }
          : {}),
      },
      jobType: "fast-render",
      projectId: project.projectId,
      signal: jobCtx?.signal,
      suppressBroadcast: Boolean(jobCtx),
      onPid: (pid) => jobCtx?.registerPid(pid),
      onProgress: (ev) => {
        const mappedPct = 38 + Math.round((ev.pct / 100) * 50);
        const fpsTxt = ev.fps ? ` · ${ev.fps.toFixed(1)} fps` : "";
        const etaTxt = ev.etaSec !== undefined ? ` · ETA ${ev.etaSec}s` : "";
        jobCtx?.setStageStatus("encode", "running", `${ev.stage}${fpsTxt}${etaTxt}`);
        jobCtx?.update({
          pct: mappedPct,
          stage: ev.stage,
          fps: ev.fps,
          etaSec: ev.etaSec,
        });
      },
    });
    checkCancelled();
    jobCtx?.setStageStatus("encode", "done", "VideoToolbox GPU");
  } else {
    jobCtx?.setStageStatus("encode", "running", "Bundling & rendering via Remotion Chrome (2x)");
    jobCtx?.update({
      engine: "Remotion Chrome",
      pct: 38,
      stage: "Preparing Remotion Chrome (React/WebGL overlays active)",
    });

    const serveUrl = await ensureBundle(Boolean(params.forceRebundle), jobCtx);
    checkCancelled();

    const inputProps: Record<string, unknown> = {
      project: renderProject,
      mediaBaseUrl: MEDIA_BASE_URL,
      renderMode,
      fastPreview: false,
      masterMixUrl,
    };

    const composition = await selectComposition({
      serveUrl,
      id: "Episode",
      inputProps,
    });
    checkCancelled();

    const { cancelSignal, cancel } = makeCancelSignal();
    const onAbort = () => cancel();
    jobCtx?.signal.addEventListener("abort", onAbort, { once: true });

    const encodeFrames = frameRange
      ? frameRange[1] - frameRange[0] + 1
      : totalDuration;
    const tEnc0 = Date.now();

    try {
      await renderMedia({
        composition: {
          ...composition,
          durationInFrames: totalDuration,
          fps: renderProject.meta.fps,
          width: renderProject.meta.width,
          height: renderProject.meta.height,
        },
        serveUrl,
        codec: "h264",
        imageFormat: "jpeg",
        concurrency: 2,
        hardwareAcceleration: "if-possible",
        // NEVER pass crf with hardwareAcceleration: 'if-possible' + codec: 'h264'
        videoBitrate: renderMode === "master" ? "16M" : "4M",
        outputLocation: rawOutputPath,
        inputProps,
        cancelSignal,
        ...(frameRange ? { frameRange } : {}),
        onProgress: ({ progress, renderedFrames }) => {
          const pct = 40 + Math.round(progress * 48);
          const elapsedSec = Math.max(0.2, (Date.now() - tEnc0) / 1000);
          const fpsNow = renderedFrames > 0 ? Math.round((renderedFrames / elapsedSec) * 10) / 10 : undefined;
          const remFrames = Math.max(0, encodeFrames - renderedFrames);
          const etaSec = fpsNow && fpsNow > 0.2 ? Math.round(remFrames / fpsNow) : undefined;
          const detail = `${Math.round(progress * 100)}%${fpsNow ? ` · ${fpsNow} fps` : ""}${etaSec !== undefined ? ` · ETA ${etaSec}s` : ""}`;
          jobCtx?.setStageStatus("encode", "running", detail);
          jobCtx?.update({
            pct,
            stage: `Rendering ${mode} via Remotion (${Math.round(progress * 100)}%)`,
            fps: fpsNow,
            etaSec,
          });
        },
      });
    } finally {
      jobCtx?.signal.removeEventListener("abort", onAbort);
    }
    checkCancelled();
    jobCtx?.setStageStatus("encode", "done", "Remotion Chrome");
  }

  // 4. Finalize Stage (Rec.709 VUI tags, loudness measurement & parallel audit strips)
  jobCtx?.setStageStatus("finalize", "running", "Rec.709 check & audit strips");
  jobCtx?.update({ pct: 90, stage: "Finalizing Rec.709 tags & audit strips", etaSec: 2 });
  let finalRes: Record<string, unknown> = {};
  try {
    finalRes = await runPythonJob<Record<string, unknown>>({
      script: "conform_engine.py",
      subcommand: "finalize-mp4",
      args: {
        inputPath: rawOutputPath,
        outputPath: rawOutputPath,
      },
      jobType: "finalize-mp4",
      projectId: project.projectId,
      signal: jobCtx?.signal,
      suppressBroadcast: Boolean(jobCtx),
      onPid: (pid) => jobCtx?.registerPid(pid),
      onProgress: (ev) => {
        const mappedPct = 90 + Math.round((ev.pct / 100) * 9);
        jobCtx?.setStageStatus("finalize", "running", ev.stage);
        jobCtx?.update({ pct: mappedPct, stage: ev.stage });
      },
    });
    jobCtx?.setStageStatus("finalize", "done", "Rec.709 verified");
  } catch (err) {
    if (err instanceof JobCancelledError) throw err;
    jobCtx?.setStageStatus("finalize", "done", "Skipped metadata strip");
  }

  // Auto-prune conform cache after master export (immediate purge if toggle enabled, else 2 GB LRU)
  if (renderMode === "master") {
    const purgeNow = jobManager.getAutoPurgeConformAfterMaster();
    purgeConformCache(purgeNow ? 0 : 2 * 1024 * 1024 * 1024);
    jobManager.broadcastTelemetry();
  }

  // Dual-Stem Trending Audio mux (<0.5s -c:v copy with A3_MUSIC excluded)
  let cleanStemsOutputPath: string | undefined;
  const primaryOut = (finalRes.outputPath as string | undefined) ?? rawOutputPath;
  if (params.dualStemTrendingExport && cleanStemsPath && fs.existsSync(cleanStemsPath) && fs.existsSync(primaryOut)) {
    cleanStemsOutputPath = primaryOut.replace(/\.mp4$/i, "_clean_stems_only.mp4");
    const mux = spawnSync(
      "ffmpeg",
      [
        "-y", "-v", "error",
        "-i", primaryOut,
        "-i", cleanStemsPath,
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-movflags", "+faststart", "-shortest",
        cleanStemsOutputPath,
      ],
      { stdio: "pipe" }
    );
    if (mux.status !== 0) {
      cleanStemsOutputPath = undefined;
    }
  }

  return {
    mode,
    engine,
    outputPath: primaryOut,
    ...(cleanStemsOutputPath ? { cleanStemsOutputPath } : {}),
    masterMixPath,
    contactStripPath: finalRes.contactStripPath as string | undefined,
    subZoomPath: finalRes.subZoomPath as string | undefined,
    loudness: finalRes.loudness as Record<string, unknown> | undefined,
    durationFrames: frameRange ? frameRange[1] - frameRange[0] + 1 : totalDuration,
  };
}
