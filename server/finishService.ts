import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  ClipGrade,
  FinishClipInfo,
  FinishConformResult,
  MediaAsset,
  OpticalFinishConfig,
  PhotoClipItem,
  ProjectDocument,
  VideoClipItem,
} from "../shared/schema";
import { isRawDriveMounted, projectStore } from "./projectStore";
import { ALLOWED_MEDIA_ROOTS, RAW_VIDEOS_ROOT, REPO_ROOT } from "./config";

export type { FinishClipInfo, FinishConformResult };

const FINISH_CACHE_ROOT = path.join(REPO_ROOT, "data", "cache", "finish");
const VISION_MASKER_SWIFT = path.join(REPO_ROOT, "python", "vision_masker.swift");
const VISION_MASKER_BIN = path.join(REPO_ROOT, "data", "cache", "vision_masker");
const HDR_TRANSFERS = new Set(["arib-std-b67", "smpte2084"]);
const HDR_TONEMAP_VF =
  "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv";

function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function inferDayNameFromProxy(proxyPath: string): string | null {
  const m = /\/hrp-proxies\/([^/]+)\//i.exec(proxyPath);
  return m ? m[1] : null;
}

function resolveRawOriginal(
  doc: ProjectDocument,
  asset: MediaAsset,
  isPhoto: boolean
): { path: string; sourceKind: "orico_1080p" | "proxy_fallback" } {
  if (asset.masterPath && fs.existsSync(asset.masterPath) && !asset.masterPath.startsWith("/Volumes/ORICO/")) {
    return { path: asset.masterPath, sourceKind: "orico_1080p" };
  }

  const candidateDirs: string[] = [];
  const inferredDay = inferDayNameFromProxy(asset.proxyPath || "");
  if (inferredDay) candidateDirs.push(path.join(RAW_VIDEOS_ROOT, inferredDay));
  if (doc.meta.rawDayFolder) {
    if (doc.meta.rawDayFolder.startsWith("/Volumes/ORICO/")) {
      candidateDirs.push(path.join(RAW_VIDEOS_ROOT, path.basename(doc.meta.rawDayFolder)));
    } else {
      candidateDirs.push(doc.meta.rawDayFolder);
    }
  }
  if (doc.meta.dayFolder) candidateDirs.push(path.join(RAW_VIDEOS_ROOT, path.basename(doc.meta.dayFolder)));
  if (asset.masterPath && asset.masterPath.startsWith("/Volumes/ORICO/")) {
    candidateDirs.push(path.join(RAW_VIDEOS_ROOT, path.basename(path.dirname(asset.masterPath))));
  }

  const stem = path.parse(asset.filename || path.basename(asset.proxyPath || "")).name;
  const exts = isPhoto
    ? [".HEIC", ".heic", ".JPG", ".jpg", ".JPEG", ".jpeg", ".PNG", ".png"]
    : [".MOV", ".mov", ".MP4", ".mp4", ".M4V", ".m4v"];

  for (const dir of candidateDirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    for (const ext of exts) {
      const cand = path.join(dir, stem + ext);
      if (fs.existsSync(cand)) {
        return { path: cand, sourceKind: "orico_1080p" };
      }
    }
  }

  return { path: asset.proxyPath, sourceKind: "proxy_fallback" };
}

function runSpawn(bin: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr.slice(-400) || `${bin} exited with code ${code}`));
    });
  });
}

function buildCropVf(
  item: VideoClipItem | PhotoClipItem,
  doc: ProjectDocument,
  width: number,
  height: number
): string {
  const trf = item.transform ?? { scale: 1, xPct: 0, yPct: 0 };
  const staticScale = Math.max(1.0, Number(trf.scale ?? 1.0));
  const focalX = Math.min(1, Math.max(0, Number(trf.focalX ?? 0.5)));
  const focalY = Math.min(1, Math.max(0, Number(trf.focalY ?? 0.45)));
  const lbAspect = Number(item.letterboxAspect ?? doc.meta.letterboxAspect ?? 0);

  if (lbAspect > 0.7 && height > width) {
    const winW = width;
    const winH = Math.max(200, Math.min(height - 40, Math.round(width / lbAspect / 2) * 2));
    const effScale = Math.max(1.22, staticScale);
    const sw = Math.round((winW * effScale) / 2) * 2;
    const padY = Math.floor((height - winH) / 2);
    return (
      `scale=${sw}:${winH}:force_original_aspect_ratio=increase:flags=lanczos,` +
      `crop=${winW}:${winH}:trunc((iw-${winW})*${focalX.toFixed(3)}):trunc((ih-${winH})*${focalY.toFixed(3)}),` +
      `pad=${width}:${height}:0:${padY}:color=black,setsar=1`
    );
  }
  if (staticScale > 1.005) {
    const sw = Math.round((width * staticScale) / 2) * 2;
    const sh = Math.round((height * staticScale) / 2) * 2;
    return (
      `scale=${sw}:${sh}:force_original_aspect_ratio=increase:flags=lanczos,` +
      `crop=${width}:${height}:trunc((iw-${width})*${focalX.toFixed(3)}):trunc((ih-${height})*${focalY.toFixed(3)}),setsar=1`
    );
  }
  return (
    `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,` +
    `crop=${width}:${height}:trunc((iw-${width})*${focalX.toFixed(3)}):trunc((ih-${height})*${focalY.toFixed(3)}),setsar=1`
  );
}

async function probeIsHdr(filePath: string): Promise<boolean> {
  try {
    const { stdout } = await runSpawn("ffprobe", [
      "-v", "error", "-select_streams", "v:0",
      "-show_entries", "stream=color_transfer",
      "-of", "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    return HDR_TRANSFERS.has(stdout.trim().toLowerCase());
  } catch {
    return false;
  }
}

async function encodeSliceMp4(
  sourcePath: string,
  outPath: string,
  startSec: number,
  durSec: number,
  fps: number,
  vf: string,
  isHdr: boolean,
  playbackRate = 1.0
): Promise<void> {
  const rate = Number.isFinite(playbackRate) && playbackRate > 0.1 ? playbackRate : 1.0;
  const srcDurSec = durSec * rate;
  const ptsPrefix = Math.abs(rate - 1.0) > 0.005 ? `setpts=PTS/${rate.toFixed(5)},` : "";
  const fullVf = isHdr
    ? `${ptsPrefix}fps=${fps},${HDR_TONEMAP_VF},${vf},format=yuv420p`
    : `${ptsPrefix}fps=${fps},${vf},format=yuv420p`;
  const baseArgs = [
    "-y", "-v", "error",
    "-ss", startSec.toFixed(4),
    "-t", (srcDurSec + 0.15).toFixed(4),
    "-i", sourcePath,
    "-t", durSec.toFixed(4),
    "-an",
    "-vf", fullVf,
  ];
  await runSpawn("ffmpeg", [
    ...baseArgs,
    "-c:v", "h264_videotoolbox", "-b:v", "14M", "-allow_sw", "1",
    "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
    "-movflags", "+faststart",
    outPath,
  ]).catch(async () => {
    await runSpawn("ffmpeg", [
      ...baseArgs,
      "-c:v", "libx264", "-preset", "veryfast", "-b:v", "14M",
      "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
      "-movflags", "+faststart",
      outPath,
    ]);
  });
}

async function runPool<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function next(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, () => next()));
  return results;
}

export async function conformLockedCutForFinish(
  projectId: string,
  options?: {
    conformSlices?: boolean;
    onProgress?: (ev: { done: number; total: number; filename: string; clipId: string }) => void;
  }
): Promise<FinishConformResult> {
  const doc = await projectStore.getProject(projectId);
  if (!doc) throw new Error(`Project not found: ${projectId}`);

  const v1 = doc.tracks.find((t) => t.id === "V1_MAIN");
  const items = (v1?.items ?? [])
    .filter((it): it is VideoClipItem | PhotoClipItem => !it.muted && (it.type === "video" || it.type === "photo"))
    .sort((a, b) => a.startFrame - b.startFrame);

  const projCacheDir = path.join(FINISH_CACHE_ROOT, safeId(doc.projectId));
  await fs.promises.mkdir(projCacheDir, { recursive: true });

  const fps = doc.meta.fps || 30;
  const width = doc.meta.width || 1080;
  const height = doc.meta.height || 1920;
  const conformSlices = options?.conformSlices === true;
  let completedCount = 0;
  const totalCount = items.length;

  const clips = await runPool(items, 4, async (item): Promise<FinishClipInfo> => {
    const asset = doc.assets[item.assetId];
    if (!asset) {
      throw new Error(`Missing asset ${item.assetId} for clip ${item.id}`);
    }
    const isPhoto = item.type === "photo";
    const resolved = resolveRawOriginal(doc, asset, isPhoto);
    const stat = fs.existsSync(resolved.path) ? fs.statSync(resolved.path) : null;
    const trimBefore = item.type === "video" ? item.trimBeforeFrames ?? 0 : 0;
    const playbackRate = item.type === "video" ? (item.playbackRate ?? 1.0) : 1.0;
    const midSec = (trimBefore + Math.floor(item.durationInFrames * 0.5 * playbackRate)) / fps;
    const vf = buildCropVf(item, doc, width, height);

    const isHdr = isPhoto ? false : await probeIsHdr(resolved.path);
    const frameVf = isHdr ? `${HDR_TONEMAP_VF},${vf}` : vf;

    const hash = createHash("sha1")
      .update(
        JSON.stringify({
          src: resolved.path,
          mtime: stat?.mtimeMs ?? 0,
          trimBefore,
          dur: item.durationInFrames,
          playbackRate,
          vf,
          fps,
          isHdr,
        })
      )
      .digest("hex")
      .slice(0, 10);

    const baseName = `${safeId(item.id)}_${hash}`;
    const framePngPath = path.join(projCacheDir, `${baseName}_frame.png`);

    if (!fs.existsSync(framePngPath) || fs.statSync(framePngPath).size < 1024) {
      if (isPhoto) {
        await runSpawn("ffmpeg", [
          "-y",
          "-v",
          "error",
          "-i",
          resolved.path,
          "-vf",
          vf,
          "-frames:v",
          "1",
          framePngPath,
        ]);
      } else {
        await runSpawn("ffmpeg", [
          "-y",
          "-v",
          "error",
          "-ss",
          Math.max(0, midSec).toFixed(3),
          "-i",
          resolved.path,
          "-vf",
          frameVf,
          "-frames:v",
          "1",
          framePngPath,
        ]);
      }
    }

    const sliceCandidate = path.join(projCacheDir, `${baseName}.mp4`);
    let conformedPath: string | undefined =
      !isPhoto && fs.existsSync(sliceCandidate) && fs.statSync(sliceCandidate).size >= 2048
        ? sliceCandidate
        : undefined;
    if (conformSlices && !isPhoto && !conformedPath) {
      const startSec = trimBefore / fps;
      const durSec = item.durationInFrames / fps;
      await encodeSliceMp4(resolved.path, sliceCandidate, startSec, durSec, fps, vf, isHdr, playbackRate);
      conformedPath = sliceCandidate;
    }

    completedCount += 1;
    options?.onProgress?.({
      done: completedCount,
      total: totalCount,
      filename: asset.filename,
      clipId: item.id,
    });

    const conformedUrl = conformedPath ? `/media?path=${encodeURIComponent(conformedPath)}` : undefined;
    const videoUrl = isPhoto
      ? undefined
      : conformedUrl ?? `/media?path=${encodeURIComponent(resolved.path)}`;

    return {
      clipId: item.id,
      assetId: item.assetId,
      filename: asset.filename,
      type: item.type,
      startFrame: item.startFrame,
      durationInFrames: item.durationInFrames,
      trimBeforeFrames: trimBefore,
      fps,
      sourceKind: resolved.sourceKind,
      sourcePath: resolved.path,
      framePngPath,
      frameUrl: `/media?path=${encodeURIComponent(framePngPath)}`,
      conformedPath,
      conformedUrl,
      videoUrl,
      letterboxAspect: item.letterboxAspect ?? doc.meta.letterboxAspect,
      grade: item.grade,
      wgpuGrade: item.wgpuGrade,
    };
  });

  return {
    ok: true,
    projectId: doc.projectId,
    oricoMounted: isRawDriveMounted(),
    oricoCount: clips.filter((c) => c.sourceKind === "orico_1080p").length,
    proxyFallbackCount: clips.filter((c) => c.sourceKind === "proxy_fallback").length,
    clips,
    opticalFinish: doc.meta.opticalFinish,
    wgpuOptical: doc.meta.wgpuOptical,
  };
}

/** Conform a single video clip's trimmed 1080p Rec.709 H.264 slice on-demand for live 60fps WebGPU grading. */
export async function conformSingleClipForFinish(
  projectId: string,
  clipId: string
): Promise<{ ok: true; clipId: string; conformedPath: string; conformedUrl: string; videoUrl: string; cached: boolean }> {
  const doc = await projectStore.getProject(projectId);
  if (!doc) throw new Error(`Project not found: ${projectId}`);
  const v1 = doc.tracks.find((t) => t.id === "V1_MAIN");
  const item = (v1?.items ?? []).find(
    (it): it is VideoClipItem => it.id === clipId && it.type === "video"
  );
  if (!item) throw new Error(`Video clip not found on V1_MAIN: ${clipId}`);
  const asset = doc.assets[item.assetId];
  if (!asset) throw new Error(`Asset missing: ${item.assetId}`);

  const projCacheDir = path.join(FINISH_CACHE_ROOT, safeId(doc.projectId));
  await fs.promises.mkdir(projCacheDir, { recursive: true });
  const fps = doc.meta.fps || 30;
  const width = doc.meta.width || 1080;
  const height = doc.meta.height || 1920;
  const resolved = resolveRawOriginal(doc, asset, false);
  const stat = fs.existsSync(resolved.path) ? fs.statSync(resolved.path) : null;
  const trimBefore = item.trimBeforeFrames ?? 0;
  const playbackRate = item.playbackRate ?? 1.0;
  const vf = buildCropVf(item, doc, width, height);
  const isHdr = await probeIsHdr(resolved.path);

  const hash = createHash("sha1")
    .update(
      JSON.stringify({
        src: resolved.path,
        mtime: stat?.mtimeMs ?? 0,
        trimBefore,
        dur: item.durationInFrames,
        playbackRate,
        vf,
        fps,
        isHdr,
      })
    )
    .digest("hex")
    .slice(0, 10);

  const conformedPath = path.join(projCacheDir, `${safeId(item.id)}_${hash}.mp4`);
  const cached = fs.existsSync(conformedPath) && fs.statSync(conformedPath).size >= 2048;
  if (!cached) {
    const startSec = trimBefore / fps;
    const durSec = item.durationInFrames / fps;
    await encodeSliceMp4(resolved.path, conformedPath, startSec, durSec, fps, vf, isHdr, playbackRate);
  }
  const conformedUrl = `/media?path=${encodeURIComponent(conformedPath)}`;
  return { ok: true, clipId, conformedPath, conformedUrl, videoUrl: conformedUrl, cached };
}

let visionCompilePromise: Promise<string> | null = null;

/** Lazily compiles python/vision_masker.swift into data/cache/vision_masker. */
export async function ensureVisionMaskerBinary(): Promise<string> {
  if (!fs.existsSync(VISION_MASKER_SWIFT)) {
    throw new Error("Missing python/vision_masker.swift source");
  }
  const needsBuild =
    !fs.existsSync(VISION_MASKER_BIN) ||
    fs.statSync(VISION_MASKER_BIN).mtimeMs < fs.statSync(VISION_MASKER_SWIFT).mtimeMs;
  if (!needsBuild) return VISION_MASKER_BIN;
  if (!visionCompilePromise) {
    visionCompilePromise = (async () => {
      await fs.promises.mkdir(path.dirname(VISION_MASKER_BIN), { recursive: true });
      await runSpawn("swiftc", ["-O", VISION_MASKER_SWIFT, "-o", VISION_MASKER_BIN]);
      return VISION_MASKER_BIN;
    })().finally(() => {
      visionCompilePromise = null;
    });
  }
  return visionCompilePromise;
}

export function resolveAllowedClipPath(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  const allowed = ALLOWED_MEDIA_ROOTS.map((r) => path.resolve(r));
  if (!allowed.some((root) => resolved === root || resolved.startsWith(root + path.sep))) {
    throw new Error("clipPath outside allowed media roots");
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`clipPath not found: ${resolved}`);
  }
  return resolved;
}

export function getFinishMattesDir(projectId: string): string {
  return path.join(FINISH_CACHE_ROOT, safeId(projectId), "mattes");
}

export async function renderFinishPreviewFrame(
  projectId: string,
  body: {
    clipId: string;
    framePngPath: string;
    grade?: ClipGrade | null;
    opticalFinish?: OpticalFinishConfig | null;
    maxDim?: number;
  }
): Promise<{ ok: true; previewUrl: string; outputPath: string; elapsedMs: number }> {
  const t0 = Date.now();
  const resolvedInput = path.resolve(body.framePngPath);
  if (!resolvedInput.startsWith(FINISH_CACHE_ROOT) || !fs.existsSync(resolvedInput)) {
    throw new Error(`Invalid or missing finish frame PNG: ${body.framePngPath}`);
  }

  const projCacheDir = path.join(FINISH_CACHE_ROOT, safeId(projectId));
  await fs.promises.mkdir(projCacheDir, { recursive: true });
  const outputPath = path.join(projCacheDir, `${safeId(body.clipId)}_preview.jpg`);

  const pyBin = fs.existsSync(path.join(REPO_ROOT, ".venv", "bin", "python"))
    ? path.join(REPO_ROOT, ".venv", "bin", "python")
    : "python3";
  const scriptPath = path.join(REPO_ROOT, "python", "optical_film.py");
  const jsonArgs = JSON.stringify({
    inputPath: resolvedInput,
    outputPath,
    grade: body.grade ?? null,
    opticalFinish: body.opticalFinish ?? null,
    maxDim: body.maxDim ?? 1280,
  });

  await runSpawn(pyBin, [scriptPath, "preview-frame", "--json-args", jsonArgs]);
  return {
    ok: true,
    outputPath,
    previewUrl: `/media?path=${encodeURIComponent(outputPath)}&v=${Date.now()}`,
    elapsedMs: Date.now() - t0,
  };
}
