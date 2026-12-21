import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ClipGrade, MediaAsset, OpticalFinishConfig, PhotoClipItem, ProjectDocument, VideoClipItem } from "../shared/schema";
import { isOricoMounted, projectStore } from "./projectStore";
import { RAW_VIDEOS_ROOT, REPO_ROOT } from "./config";

const ORICO_VIDEOS_ROOT = RAW_VIDEOS_ROOT;
const FINISH_CACHE_ROOT = path.join(REPO_ROOT, "data", "cache", "finish");

export interface FinishClipInfo {
  clipId: string;
  assetId: string;
  filename: string;
  type: "video" | "photo";
  startFrame: number;
  durationInFrames: number;
  trimBeforeFrames: number;
  fps: number;
  sourceKind: "orico_1080p" | "proxy_fallback";
  sourcePath: string;
  framePngPath: string;
  frameUrl: string;
  conformedPath?: string;
  letterboxAspect?: number;
  grade?: ClipGrade;
}

export interface FinishConformResult {
  ok: true;
  projectId: string;
  oricoMounted: boolean;
  oricoCount: number;
  proxyFallbackCount: number;
  clips: FinishClipInfo[];
  opticalFinish?: OpticalFinishConfig;
}

function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function inferDayNameFromProxy(proxyPath: string): string | null {
  const m = /\/hrp-proxies\/([^/]+)\//i.exec(proxyPath);
  return m ? m[1] : null;
}

function resolveOricoOriginal(
  doc: ProjectDocument,
  asset: MediaAsset,
  isPhoto: boolean
): { path: string; sourceKind: "orico_1080p" | "proxy_fallback" } {
  if (asset.masterPath && fs.existsSync(asset.masterPath)) {
    return { path: asset.masterPath, sourceKind: "orico_1080p" };
  }

  const candidateDirs: string[] = [];
  const inferredDay = inferDayNameFromProxy(asset.proxyPath || "");
  if (inferredDay) candidateDirs.push(path.join(ORICO_VIDEOS_ROOT, inferredDay));
  if (doc.meta.rawDayFolder) candidateDirs.push(doc.meta.rawDayFolder);
  if (doc.meta.dayFolder) candidateDirs.push(path.join(ORICO_VIDEOS_ROOT, path.basename(doc.meta.dayFolder)));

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
    const resolved = resolveOricoOriginal(doc, asset, isPhoto);
    const stat = fs.existsSync(resolved.path) ? fs.statSync(resolved.path) : null;
    const trimBefore = item.type === "video" ? item.trimBeforeFrames ?? 0 : 0;
    const midSec = (trimBefore + Math.floor(item.durationInFrames * 0.5)) / fps;
    const vf = buildCropVf(item, doc, width, height);

    const hash = createHash("sha1")
      .update(
        JSON.stringify({
          src: resolved.path,
          mtime: stat?.mtimeMs ?? 0,
          trimBefore,
          dur: item.durationInFrames,
          vf,
          fps,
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
          vf,
          "-frames:v",
          "1",
          framePngPath,
        ]);
      }
    }

    let conformedPath: string | undefined;
    if (conformSlices && !isPhoto) {
      conformedPath = path.join(projCacheDir, `${baseName}.mp4`);
      if (!fs.existsSync(conformedPath) || fs.statSync(conformedPath).size < 2048) {
        const startSec = trimBefore / fps;
        const durSec = item.durationInFrames / fps;
        await runSpawn("ffmpeg", [
          "-y",
          "-v",
          "error",
          "-ss",
          startSec.toFixed(4),
          "-t",
          (durSec + 0.15).toFixed(4),
          "-i",
          resolved.path,
          "-t",
          durSec.toFixed(4),
          "-an",
          "-vf",
          `fps=${fps},${vf},format=yuv420p`,
          "-c:v",
          "h264_videotoolbox",
          "-b:v",
          "14M",
          "-movflags",
          "+faststart",
          conformedPath,
        ]).catch(async () => {
          await runSpawn("ffmpeg", [
            "-y",
            "-v",
            "error",
            "-ss",
            startSec.toFixed(4),
            "-t",
            (durSec + 0.15).toFixed(4),
            "-i",
            resolved.path,
            "-t",
            durSec.toFixed(4),
            "-an",
            "-vf",
            `fps=${fps},${vf},format=yuv420p`,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-b:v",
            "14M",
            "-movflags",
            "+faststart",
            conformedPath!,
          ]);
        });
      }
    }

    completedCount += 1;
    options?.onProgress?.({
      done: completedCount,
      total: totalCount,
      filename: asset.filename,
      clipId: item.id,
    });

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
      letterboxAspect: item.letterboxAspect ?? doc.meta.letterboxAspect,
      grade: item.grade,
    };
  });

  return {
    ok: true,
    projectId: doc.projectId,
    oricoMounted: isOricoMounted(),
    oricoCount: clips.filter((c) => c.sourceKind === "orico_1080p").length,
    proxyFallbackCount: clips.filter((c) => c.sourceKind === "proxy_fallback").length,
    clips,
    opticalFinish: doc.meta.opticalFinish,
  };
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
