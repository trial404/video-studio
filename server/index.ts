import { handleDiscoveryRoutes } from "./routes/discoveryRoutes";
import { handleFinishSubRoutes, handleWgpuStaticRoutes } from "./routes/finishRoutes";
import { readJsonBody, sendJson } from "./routes/httpUtils";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { z } from "zod";
import os from "node:os";
import { StudioOpSchema, TimelineAnnotationSchema, type AudioClipItem, type MediaAsset } from "../shared/schema";
import { buildHumanMarkupPacket } from "./markupResolver";
import { createHash, randomUUID } from "node:crypto";
import {
  applyClipIndexOverride,
  listVideoFiles,
  readClipIndex,
  startIndexJob,
  type ClipIndexOverride,
} from "./indexOrchestrator";
import { detectAgentProviders, type AgentProviderPref } from "./agentRunner";
import {
  runAutoFixMarkups,
} from "./dayPipelineOrchestrator";
import { secToFrames } from "../shared/frameMath";
import {
  REFERENCES_ROOT,
  isOricoMounted,
  projectStore,
} from "./projectStore";
import { sseBus } from "./sseBus";
import { ALLOWED_REVEAL_ROOTS, PROXIES_ROOT } from "./config";
import { handleMediaRequest } from "./mediaServer";
import { REPO_ROOT, runPythonJob } from "./pythonBridge";
import { jobManager, purgeConformCache, type JobStatus } from "./jobManager";
import { handleMcpHttp, handleMcpRpc } from "./mcpHttp";
import { executeStudioTool } from "../mcp/tools";

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 8796);
const DIST_DIR = path.join(REPO_ROOT, "dist");

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

async function serveStaticFile(
  res: ServerResponse,
  pathname: string
): Promise<boolean> {
  if (!fs.existsSync(DIST_DIR)) return false;

  const cleanPath = pathname === "/" ? "/index.html" : pathname;
  const candidate = path.resolve(DIST_DIR, "." + cleanPath);
  if (!candidate.startsWith(DIST_DIR)) return false;

  let target = candidate;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    // SPA fallback for client routes
    if (!pathname.startsWith("/api/") && !pathname.startsWith("/media")) {
      const indexHtml = path.join(DIST_DIR, "index.html");
      if (fs.existsSync(indexHtml)) {
        target = indexHtml;
      } else {
        return false;
      }
    } else {
      return false;
    }
  }

  const ext = path.extname(target).toLowerCase();
  const contentType = STATIC_MIME[ext] ?? "application/octet-stream";
  const stat = await fs.promises.stat(target);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": stat.size,
    "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
  });
  fs.createReadStream(target).pipe(res);
  return true;
}

async function handleJobRoute(
  projectId: string,
  jobType: string,
  body: Record<string, unknown>
): Promise<unknown> {
  const ctx = { store: projectStore };

  switch (jobType) {
    case "ingest-day": {
      const doc = await projectStore.getProject(projectId);
      if (!doc) throw new Error(`Project not found: ${projectId}`);
      const ingestRes = await runPythonJob<{
        rawDayFolder?: string;
        gpxStats?: any;
        assets?: Record<string, MediaAsset>;
        summary?: Record<string, unknown>;
      }>({
        script: "day_ingest.py",
        subcommand: "ingest",
        args: {
          dayFolder: (body.dayFolder as string) ?? doc.meta.dayFolder,
          rawDayFolder: (body.rawDayFolder as string) ?? doc.meta.rawDayFolder,
          fps: doc.meta.fps,
        },
        jobType: "ingest-day",
        projectId: doc.projectId,
      });
      const updated = await projectStore.mergeDayIngest(
        doc.projectId,
        {
          rawDayFolder: ingestRes.rawDayFolder,
          gpxStats: ingestRes.gpxStats,
          assets: ingestRes.assets,
        },
        "user"
      );
      return { ok: true, project: updated, summary: ingestRes.summary };
    }

    case "isolate-voice": {
      const doc = await projectStore.getProject(projectId);
      if (!doc) throw new Error(`Project not found: ${projectId}`);
      const assetIds: string[] = Array.isArray(body.assetIds)
        ? body.assetIds.map(String)
        : body.assetId
          ? [String(body.assetId)]
          : [];
      const uniqueIds = Array.from(new Set(assetIds));
      if (uniqueIds.length === 0) throw new Error("assetId or assetIds is required");

      const ops: any[] = [];
      const methods: string[] = [];
      for (const aid of uniqueIds) {
        const asset = doc.assets[aid];
        if (!asset) continue;
        const isoRes = await runPythonJob<{
          cleanedStemWav?: string;
          peaksJson?: string;
          method?: string;
        }>({
          script: "audio_engine.py",
          subcommand: "isolate-voice",
          args: {
            masterPath: asset.masterPath,
            proxyPath: asset.proxyPath,
            rawDayFolder: doc.meta.rawDayFolder,
            filename: asset.filename,
            strength: typeof body.strength === "number" ? body.strength : 0.7,
            force: Boolean(body.force),
          },
          jobType: "isolate-voice",
          projectId: doc.projectId,
        });
        if (isoRes.method) methods.push(isoRes.method);
        if (isoRes.cleanedStemWav) {
          ops.push({
            op: "upsert_asset",
            asset: {
              ...asset,
              cache: {
                ...(asset.cache ?? {}),
                cleanedStemWav: isoRes.cleanedStemWav,
                ...(isoRes.peaksJson ? { peaksJson: isoRes.peaksJson } : {}),
              },
            },
          });
          // Clear bypassCleanedStem on any clip using this asset so isolation is audible immediately
          for (const tr of doc.tracks) {
            for (const it of tr.items) {
              if (it.type === "audio" && it.assetId === aid && it.bypassCleanedStem) {
                ops.push({ op: "update_item", itemId: it.id, patch: { bypassCleanedStem: false } });
              }
            }
          }
        }
      }
      if (ops.length > 0) {
        const applied = await projectStore.applyOperations(doc.projectId, {
          actor: "user",
          ops,
          summary: `Isolated voice on ${uniqueIds.length} stem${uniqueIds.length === 1 ? "" : "s"}`,
        });
        return { ok: true, method: methods[0] ?? "studio_48k_isolate", project: applied.project };
      }
      return { ok: true, method: methods[0] ?? "studio_48k_isolate" };
    }

    case "prepare-stem":
      return executeStudioTool(
        "studio_ingest_and_sync_audio",
        {
          projectId,
          assetId: body.assetId,
          sourcePath: body.sourcePath,
          dspProfile: body.dspProfile,
          transcribe: body.transcribe ?? false,
          force: body.force,
        },
        ctx
      );

    case "transcribe-words":
      return executeStudioTool(
        "studio_generate_subtitles",
        {
          projectId,
          rangeStartFrame: body.rangeStartFrame,
          rangeEndFrame: body.rangeEndFrame,
          stylePatch: body.stylePatch,
          audioClipIds: body.audioClipIds,
        },
        ctx
      );

    case "build-master-mix": {
      const doc = await projectStore.getProject(projectId);
      if (!doc) throw new Error(`Project not found: ${projectId}`);
      const projectJsonPath = await projectStore.getProjectJsonPath(doc.projectId);
      const outPath =
        (body.outputPath as string | undefined) ??
        path.join(
          doc.meta.editDir,
          "renders",
          `${doc.projectId}_rev${doc.revision}_master_mix_48k.wav`
        );
      return runPythonJob({
        script: "audio_engine.py",
        subcommand: "build-master-mix",
        args: { projectPath: projectJsonPath, outputPath: outPath },
        jobType: "build-master-mix",
        projectId: doc.projectId,
      });
    }

    case "generate-mask":
      return executeStudioTool(
        "studio_generate_depth_mask",
        {
          projectId,
          assetId: body.assetId,
          mode: body.mode ?? "depth-still",
          modelVariant: body.modelVariant,
          trimBeforeFrames: body.trimBeforeFrames,
          durationInFrames: body.durationInFrames,
          points: body.points,
          force: body.force,
          async: body.async ?? true,
        },
        ctx
      );

    case "bake-ramp":
      return executeStudioTool(
        "studio_bake_speed_ramp",
        {
          projectId,
          itemId: body.itemId ?? body.clipId,
          speedRamps: body.speedRamps ?? body.keyframes,
          force: body.force,
        },
        ctx
      );

    case "stabilize":
      return executeStudioTool(
        "studio_stabilize_clip",
        {
          projectId,
          itemId: body.itemId ?? body.clipId,
          smoothRadius: body.smoothRadius,
          borderZoom: body.borderZoom,
          useMaster: body.useMaster,
          force: body.force,
          async: body.async ?? true,
        },
        ctx
      );

    case "beat-grid":
      return executeStudioTool(
        "studio_detect_beats",
        {
          projectId,
          assetId: body.assetId,
          force: body.force,
        },
        ctx
      );

    case "snap-cuts-to-beats":
      return executeStudioTool(
        "studio_snap_cuts_to_beats",
        {
          projectId,
          assetId: body.assetId,
          anchor: body.anchor,
          maxShiftFrames: body.maxShiftFrames,
        },
        ctx
      );

    case "editorial-audit":
      return executeStudioTool(
        "studio_prepare_editorial_audit",
        { projectId },
        ctx
      );

    case "render-video":
      return executeStudioTool(
        "studio_render_video",
        {
          projectId,
          mode: (body.mode as any) ?? "proxy",
          startSec: typeof body.startSec === "number" ? body.startSec : undefined,
          endSec: typeof body.endSec === "number" ? body.endSec : undefined,
          outputName: typeof body.outputName === "string" ? body.outputName : undefined,
          allowProxyFallback: Boolean(body.allowProxyFallback),
          forceRemotion: Boolean(body.forceRemotion),
          dualStemTrendingExport: Boolean(body.dualStemTrendingExport),
          async: body.async ?? true,
        },
        ctx
      );

    case "export-otio":
      return executeStudioTool(
        "studio_export_fcpxml",
        {
          projectId,
          mode: "full_timeline",
          preferOriginals: true,
        },
        ctx
      );

    case "export-color-strip":
      return executeStudioTool(
        "studio_export_fcpxml",
        {
          projectId,
          mode: "color_strip",
          preferOriginals: body.preferOriginals !== false,
          handleFrames: typeof body.handleFrames === "number" ? body.handleFrames : 15,
          libraryPath: typeof body.libraryPath === "string" ? body.libraryPath : undefined,
          openInFcp: Boolean(body.openInFcp),
        },
        ctx
      );

    case "ingest-color-strip":
      return executeStudioTool(
        "studio_export_fcpxml",
        {
          projectId,
          mode: "ingest_color_strip",
          gradedVideoPath: typeof body.gradedVideoPath === "string" ? body.gradedVideoPath : undefined,
          manifestPath: typeof body.manifestPath === "string" ? body.manifestPath : undefined,
        },
        ctx
      );

    default:
      throw new Error(`Unsupported jobType: ${jobType}`);
  }
}

async function router(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Handle CORS preflight for local dev (:8797 -> :8796)
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Range",
    });
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const pathname = url.pathname;
  const method = req.method || "GET";

  try {
    // Health
    if (method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        oricoMounted: isOricoMounted(),
      });
      return;
    }

    // SSE stream
    if (method === "GET" && pathname === "/api/events") {
      const projectId = url.searchParams.get("projectId") || undefined;
      sseBus.addClient(res, projectId);
      return;
    }

    // Byte-Range Media server
    if ((method === "GET" || method === "HEAD") && pathname === "/media") {
      await handleMediaRequest(req, res, url.searchParams.get("path"));
      return;
    }

    // Shared WGSL compute shaders & .cube LUT library
    if (await handleWgpuStaticRoutes({ req, res, method, url, pathname })) {
      return;
    }

    // MCP endpoints
    if (method === "POST" && pathname === "/api/mcp-rpc") {
      await handleMcpRpc(req, res);
      return;
    }
    if (method === "POST" && pathname === "/mcp") {
      await handleMcpHttp(req, res);
      return;
    }

    // Persistent Async Jobs & Compute Telemetry endpoints
    if (method === "GET" && pathname === "/api/jobs") {
      const projectId = url.searchParams.get("projectId") || undefined;
      const statusParam = url.searchParams.get("status") as JobStatus | null;
      const limitParam = Number(url.searchParams.get("limit") || 50);
      sendJson(res, 200, {
        jobs: jobManager.listJobs({
          projectId,
          status: statusParam ?? undefined,
          limit: Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 50,
        }),
        telemetry: jobManager.getTelemetry(),
      });
      return;
    }

    if (method === "POST" && pathname === "/api/jobs/clear") {
      const resClear = jobManager.clearFinishedJobs();
      sendJson(res, 200, {
        ok: true,
        ...resClear,
        jobs: jobManager.listJobs({ limit: 50 }),
        telemetry: jobManager.getTelemetry(),
      });
      return;
    }

    if (method === "GET" && pathname === "/api/activity") {
      const projectId = url.searchParams.get("projectId") || undefined;
      const limitParam = Number(url.searchParams.get("limit") || 35);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(80, limitParam) : 35;
      const histEntries = await projectStore.getRecentHistoryEntries(projectId, limit);
      const liveEntries = jobManager.getLiveActivity(projectId, limit);
      const seen = new Set<string>();
      const merged = [...liveEntries, ...histEntries]
        .sort((a, b) => b.ts - a.ts)
        .filter((e) => {
          const key = `${e.projectId}|${e.revision}|${e.summary}|${Math.floor(e.ts / 2000)}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .slice(0, limit);
      sendJson(res, 200, { activity: merged });
      return;
    }

    const jobCancelMatch = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(pathname);
    if (method === "POST" && jobCancelMatch) {
      const jId = decodeURIComponent(jobCancelMatch[1]);
      const result = jobManager.cancelJob(jId);
      sendJson(res, result.ok ? 200 : 404, result);
      return;
    }

    const jobSingleMatch = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
    if (method === "GET" && jobSingleMatch) {
      const jId = decodeURIComponent(jobSingleMatch[1]);
      const job = jobManager.getJob(jId);
      if (!job) {
        sendJson(res, 404, { error: `Job not found: ${jId}` });
        return;
      }
      sendJson(res, 200, { job });
      return;
    }

    if (method === "GET" && pathname === "/api/system/telemetry") {
      sendJson(res, 200, jobManager.getTelemetry());
      return;
    }

    if (method === "POST" && pathname === "/api/system/purge-cache") {
      const stats = purgeConformCache(0);
      jobManager.broadcastTelemetry();
      sendJson(res, 200, {
        ok: true,
        freedMb: Math.round((stats.freedBytes / (1024 * 1024)) * 10) / 10,
        deletedCount: stats.deletedCount,
        telemetry: jobManager.getTelemetry(),
      });
      return;
    }

    if (method === "POST" && pathname === "/api/system/settings") {
      const body = await readJsonBody<{ autoPurgeConformAfterMaster?: boolean }>(req);
      if (typeof body.autoPurgeConformAfterMaster === "boolean") {
        jobManager.setAutoPurgeConformAfterMaster(body.autoPurgeConformAfterMaster);
      }
      sendJson(res, 200, { ok: true, telemetry: jobManager.getTelemetry() });
      return;
    }

    if (method === "POST" && pathname === "/api/system/reveal") {
      const body = await readJsonBody<{ path?: string; action?: "open" | "reveal" }>(req);
      const targetPath = body.path ? path.resolve(body.path) : "";
      const allowedRoots = ALLOWED_REVEAL_ROOTS;
      if (
        !targetPath ||
        !allowedRoots.some((r) => targetPath.startsWith(r)) ||
        !fs.existsSync(targetPath)
      ) {
        sendJson(res, 400, { ok: false, error: "Invalid or missing file path" });
        return;
      }
      const openArgs = body.action === "open" ? [targetPath] : ["-R", targetPath];
      const child = spawn("open", openArgs, { detached: true, stdio: "ignore" });
      child.unref();
      sendJson(res, 200, { ok: true, path: targetPath, action: body.action ?? "reveal" });
      return;
    }

    // Projects list & create
    if (method === "GET" && pathname === "/api/projects") {
      const data = await projectStore.listProjectsAndDays();
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/api/projects") {
      const body = await readJsonBody<{
        dayFolder?: string;
        slug?: string;
        title?: string;
        fps?: 24 | 30;
        reingest?: boolean;
      }>(req);
      if (!body.dayFolder || !body.slug) {
        sendJson(res, 400, { error: "dayFolder and slug are required" });
        return;
      }
      const createdRes = await executeStudioTool(
        "studio_create_or_load_project",
        {
          dayFolder: body.dayFolder,
          slug: body.slug,
          title: body.title,
          fps: body.fps,
          reingest: body.reingest,
        },
        { store: projectStore }
      );
      const doc = await projectStore.getProject(
        (createdRes as { projectId: string }).projectId
      );
      const undoInfo = doc ? await projectStore.getUndoInfo(doc.projectId) : undefined;
      sendJson(res, 200, {
        ...(createdRes as Record<string, unknown>),
        project: doc,
        undoInfo,
      });
      return;
    }

    if (method === "GET" && pathname === "/api/agent-providers") {
      sendJson(res, 200, { ok: true, providers: detectAgentProviders() });
      return;
    }

    if (method === "GET" && pathname === "/api/hrp-days") {
      const proxiesRoot = PROXIES_ROOT;
      const days: Array<{ name: string; path: string; clipCount: number; indexed:boolean; stageBCommitted: boolean }> = [];
      try {
        for (const entry of fs.readdirSync(proxiesRoot, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
          const full = path.join(proxiesRoot, entry.name);
          const clipCount = fs
            .readdirSync(full)
            .filter((f) => /\.(mp4|mov|m4v)$/i.test(f) && !f.startsWith(".")).length;
          let stageBCommitted = false;
          try {
            const idx = JSON.parse(fs.readFileSync(path.join(full, "cache", "clip_index.json"), "utf-8"));
            stageBCommitted = Boolean(idx.stageBCommitted);
          } catch {
            // not scanned yet
          }
          days.push({ indexed:fs.existsSync(path.join(full,"cache","clip_index.json")), name: entry.name, path: full, clipCount, stageBCommitted });
        }
      } catch {
        // ignore missing root
      }
      days.sort((a, b) => b.name.localeCompare(a.name));
      sendJson(res, 200, { ok: true, days });
      return;
    }

    if (method === "GET" && pathname === "/api/clip-index") {
      const dir = url.searchParams.get("dir") || "";
      if (!dir) {
        sendJson(res, 400, { ok: false, error: "dir is required" });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        dir,
        clipIndex: readClipIndex(dir),
        filesOnDisk: listVideoFiles(dir).length,
      });
      return;
    }

    if (method === "POST" && (pathname === "/api/index-folder" || pathname === "/api/index-clip")) {
      const body = await readJsonBody<{
        dir?: string;
        filename?: string;
        provider?: AgentProviderPref;
        force?: boolean;
      }>(req);
      if (!body.dir) {
        sendJson(res, 400, { ok: false, error: "dir is required" });
        return;
      }
      if (pathname === "/api/index-clip" && !body.filename) {
        sendJson(res, 400, { ok: false, error: "filename is required to index one clip" });
        return;
      }
      const job = startIndexJob({
        dir: body.dir,
        provider: body.provider ?? "auto",
        force: body.force,
        ...(pathname === "/api/index-clip" ? { onlyFiles: [body.filename as string] } : {}),
      });
      sendJson(res, 200, { ok: true, job });
      return;
    }

    if (method === "POST" && pathname === "/api/clip-index/override") {
      const body = await readJsonBody<{ dir?: string; override?: ClipIndexOverride }>(req);
      if (!body.dir || !body.override) {
        sendJson(res, 400, { ok: false, error: "dir and override are required" });
        return;
      }
      const clipIndex = applyClipIndexOverride(body.dir, body.override);
      sendJson(res, 200, { ok: true, clipIndex });
      return;
    }

    if (method === "GET" && pathname === "/api/frame") {
      const src = url.searchParams.get("path") || "";
      const t = Math.max(0, Number(url.searchParams.get("t") || 0));
      if (!src || !fs.existsSync(src)) {
        sendJson(res, 404, { ok: false, error: "Source file not found" });
        return;
      }
      const framesDir = path.join(REPO_ROOT, "data", "cache", "frames");
      await fs.promises.mkdir(framesDir, { recursive: true });
      const key = createHash("sha1").update(`${src}|${t.toFixed(3)}`).digest("hex").slice(0, 16);
      const outJpg = path.join(framesDir, `${key}.jpg`);
      if (!fs.existsSync(outJpg)) {
        const isStill = /\.(jpg|jpeg|png|webp|heic)$/i.test(src);
        const ffArgs = isStill
          ? ["-y", "-v", "error", "-i", src, "-frames:v", "1", "-vf", "scale=240:-2", "-q:v", "4", outJpg]
          : ["-y", "-v", "error", "-ss", t.toFixed(3), "-i", src, "-frames:v", "1", "-vf", "scale=240:-2", "-q:v", "4", outJpg];
        await new Promise<void>((resolve) => {
          const ff = spawn("ffmpeg", ffArgs);
          ff.on("close", () => resolve());
          ff.on("error", () => resolve());
        });
      }
      if (!fs.existsSync(outJpg)) {
        sendJson(res, 500, { ok: false, error: "Frame extraction failed" });
        return;
      }
      res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "max-age=86400" });
      fs.createReadStream(outJpg).pipe(res);
      return;
    }

    if (method === "POST" && pathname === "/api/voice-takes") {
      const ext = path.extname(url.searchParams.get("name") ?? "").toLowerCase();
      if (![".wav", ".m4a", ".mp3"].includes(ext)) {
        sendJson(res, 400, { error: "Choose WAV, M4A or MP3 audio" });
        return;
      }
      const dir = path.join(REPO_ROOT, "data", "cache", "voice-takes");
      await fs.promises.mkdir(dir, { recursive: true });
      const file = path.join(dir, randomUUID() + ext);
      const handle = await fs.promises.open(file, "wx");
      try {
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 256 * 1024 * 1024) throw new Error("Audio exceeds 256 MB");
          await handle.writeFile(chunk);
        }
        if (!bytes) throw new Error("Empty recording");
      } catch (error) {
        await fs.promises.unlink(file);
        throw error;
      } finally {
        await handle.close();
      }
      sendJson(res, 200, { path: file });
      return;
    }

    if (await handleDiscoveryRoutes({ req, res, method, url, pathname })) {
      return;
    }
    const deep=/^\/api\/references\/([\w-]+)\/deep$/.exec(pathname);
    if(method==="POST" && deep){
      const {rotation}=z.object({rotation:z.number().int().min(0).max(270).multipleOf(90).optional()}).parse(await readJsonBody(req));
      const result=await runPythonJob({script:"ref_analyzer.py",subcommand:"deep",args:{refId:deep[1],rotation},jobType:"ref-analyze"});
      sendJson(res,200,{result});
      return;
    }

    // Transcribe push-to-talk markup note using short-lived mlx_whisper subprocess
    if (method === "POST" && pathname === "/api/transcribe-note") {
      const body = await readJsonBody<{ audioBase64?: string; ext?: string }>(req);
      if (!body.audioBase64) {
        sendJson(res, 400, { ok: false, error: "audioBase64 is required" });
        return;
      }
      const ext = (body.ext || "webm").replace(/[^a-z0-9]/gi, "");
      const tmpAudio = path.join(os.tmpdir(), `vs_note_${Date.now()}.${ext}`);
      await fs.promises.writeFile(tmpAudio, Buffer.from(body.audioBase64, "base64"));
      const pyBin = path.join(REPO_ROOT, ".venv", "bin", "python");
      const code =
        "import json, sys, mlx_whisper; " +
        "res = mlx_whisper.transcribe(sys.argv[1]); " +
        "print(json.dumps({'text': (res.get('text') or '').strip()}))";
      const text = await new Promise<string>((resolve, reject) => {
        const child = spawn(pyBin, ["-c", code, tmpAudio], { stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        let err = "";
        child.stdout.on("data", (d) => (out += d.toString()));
        child.stderr.on("data", (d) => (err += d.toString()));
        child.on("close", (rc) => {
          fs.promises.unlink(tmpAudio).catch(() => {});
          if (rc === 0 && out.trim()) {
            try {
              const parsed = JSON.parse(out.trim().split("\n").pop() || "{}") as { text?: string };
              resolve(parsed.text || "");
              return;
            } catch {
              // fall through
            }
          }
          reject(new Error(err.slice(-300) || `mlx_whisper exited with ${rc}`));
        });
      });
      sendJson(res, 200, { ok: true, text });
      return;
    }

    // Project sub-routes: /api/projects/:id[/...]
    const projMatch = /^\/api\/projects\/([^/]+)(?:\/(.*))?$/.exec(pathname);
    if (projMatch) {
      const projectId = decodeURIComponent(projMatch[1]);
      const sub = projMatch[2] || "";

      if (method === "GET" && sub === "") {
        const doc = await projectStore.getProject(projectId);
        if (!doc) {
          sendJson(res, 404, { error: `Project not found: ${projectId}` });
          return;
        }
        const undoInfo = await projectStore.getUndoInfo(doc.projectId);
        const lockedItemIds = sseBus.getLockedItems(doc.projectId);
        sendJson(res, 200, { project: doc, undoInfo, lockedItemIds });
        return;
      }

      if (method === "POST" && sub === "ops") {
        const body = await readJsonBody<{
          baseRevision?: number;
          actor?: "user" | "agent";
          ops?: unknown[];
          summary?: string;
        }>(req);
        const ops = z.array(StudioOpSchema).parse(body.ops ?? []);
        const result = await projectStore.applyOperations(projectId, {
          baseRevision: body.baseRevision,
          actor: body.actor === "agent" ? "agent" : "user",
          ops,
          summary: body.summary,
        });
        sendJson(res, result.conflict ? 409 : result.ok ? 200 : 400, result);
        return;
      }

      if (method === "POST" && sub === "undo") {
        const body = await readJsonBody<{ actor?: "user" | "agent" }>(req);
        const result = await projectStore.undo(
          projectId,
          body.actor === "agent" ? "agent" : "user"
        );
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (method === "GET" && sub === "markup-packet") {
        const doc = await projectStore.getProject(projectId);
        if (!doc) {
          sendJson(res, 404, { error: `Project not found: ${projectId}` });
          return;
        }
        sendJson(res, 200, { ok: true, packet: buildHumanMarkupPacket(doc) });
        return;
      }

      if (method === "POST" && sub === "annotations") {
        const body = await readJsonBody<{
          action?: "add" | "resolve" | "delete";
          annotation?: unknown;
          annotationId?: string;
        }>(req);
        const action = body.action ?? "add";
        const result = await projectStore.mutateAnnotations(projectId, (doc) => {
          const list = doc.editorialReview.annotations ?? [];
          if (action === "add") {
            const ann = TimelineAnnotationSchema.parse(body.annotation);
            list.push(ann);
            if (ann.tags.includes("lock_good") && ann.clipId) {
              for (const tr of doc.tracks) {
                const it = tr.items.find((i) => i.id === ann.clipId);
                if (it) it.humanLocked = true;
              }
            }
          } else if (action === "resolve" && body.annotationId) {
            const target = list.find((a) => a.annotationId === body.annotationId);
            if (target) target.status = "resolved";
          } else if (action === "delete" && body.annotationId) {
            doc.editorialReview.annotations = list.filter((a) => a.annotationId !== body.annotationId);
            return;
          }
          doc.editorialReview.annotations = list;
        });
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (method === "POST" && sub === "domain") {
        const body = await readJsonBody<{ domain?: string }>(req);
        const allowed = ["outdoor", "fitness", "reflection", "explainer"] as const;
        const domain = allowed.find((d) => d === body.domain);
        if (!domain) {
          sendJson(res, 400, { ok: false, error: `domain must be one of ${allowed.join(", ")}` });
          return;
        }
        const r = await projectStore.mutateAnnotations(projectId, (d) => {
          d.meta.domain = domain;
        });
        sendJson(res, r.ok ? 200 : 400, r);
        return;
      }

      if (method === "POST" && sub === "auto-fix-markups") {
        const body = await readJsonBody<{ provider?: AgentProviderPref }>(req);
        const out = await runAutoFixMarkups(projectId, body.provider ?? "auto");
        sendJson(res, 200, out);
        return;
      }

      if (method === "POST" && sub === "redo") {
        const body = await readJsonBody<{ actor?: "user" | "agent" }>(req);
        const result = await projectStore.redo(
          projectId,
          body.actor === "agent" ? "agent" : "user"
        );
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (method === "GET" && sub === "audio-lufs") {
        const doc = await projectStore.getProject(projectId);
        if (!doc) {
          sendJson(res, 404, { error: `Project not found: ${projectId}` });
          return;
        }
        const seen = new Set<string>();
        const audioAssets: Array<{ assetId: string; path: string }> = [];
        for (const tr of doc.tracks) {
          if (!tr.kind.startsWith("audio_")) continue;
          for (const it of tr.items) {
            if (it.type !== "audio" || seen.has(it.assetId)) continue;
            seen.add(it.assetId);
            const asset = doc.assets[it.assetId];
            if (!asset) continue;
            const p =
              asset.cache?.cleanedStemWav ||
              (asset.masterPath && fs.existsSync(asset.masterPath) ? asset.masterPath : undefined) ||
              asset.proxyPath;
            if (p && fs.existsSync(p)) {
              audioAssets.push({ assetId: asset.id, path: p });
            }
          }
        }
        if (audioAssets.length === 0) {
          sendJson(res, 200, { lufsByAssetId: {} });
          return;
        }
        const lufsRes = await runPythonJob<{ lufsByAssetId?: Record<string, { sourceLufs: number; sourceTruePeakDb: number }> }>({
          script: "audio_engine.py",
          subcommand: "measure-lufs",
          args: { assets: audioAssets },
          jobType: "measure-lufs",
          projectId: doc.projectId,
          suppressBroadcast: true,
        });
        sendJson(res, 200, { lufsByAssetId: lufsRes.lufsByAssetId ?? {} });
        return;
      }

      if (method === "POST" && sub === "lock") {
        const body = await readJsonBody<{
          itemIds?: string[];
          ttlMs?: number;
        }>(req);
        const lockedItemIds = sseBus.acquireLocks(
          projectId,
          Array.isArray(body.itemIds) ? body.itemIds : [],
          typeof body.ttlMs === "number" ? body.ttlMs : 4000,
          "user"
        );
        sendJson(res, 200, { ok: true, projectId, lockedItemIds });
        return;
      }

      if (await handleFinishSubRoutes({ req, res, method, url, pathname }, projectId, sub)) {
        return;
      }

      const jobMatch = /^jobs\/([^/]+)$/.exec(sub);
      if (method === "POST" && jobMatch) {
        const jobType = decodeURIComponent(jobMatch[1]);
        const body = await readJsonBody<Record<string, unknown>>(req);
        const result = await handleJobRoute(projectId, jobType, body);
        const resObj =
          result && typeof result === "object" ? (result as Record<string, unknown>) : {};
        sendJson(res, 200, {
          ok: true,
          jobType,
          ...(typeof resObj.jobId === "string" ? { jobId: resObj.jobId } : {}),
          ...(typeof resObj.status === "string" ? { status: resObj.status } : {}),
          result,
        });
        return;
      }
    }

    // Reference Vault
    if (method === "GET" && pathname === "/api/references") {
      const tag = url.searchParams.get("tag") || undefined;
      const query = url.searchParams.get("query") || undefined;
      const result = await executeStudioTool(
        "studio_list_references",
        { tag, query },
        { store: projectStore }
      );
      sendJson(res, 200, result);
      return;
    }

    const refDetailMatch = /^\/api\/references\/([^/]+)$/.exec(pathname);
    if (method === "GET" && refDetailMatch && refDetailMatch[1] !== "ingest") {
      const refId = decodeURIComponent(refDetailMatch[1]);
      const result = await executeStudioTool(
        "studio_get_reference_detail",
        { refId },
        { store: projectStore }
      );
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && pathname === "/api/references/ingest") {
      const body = await readJsonBody<Record<string, unknown>>(req);
      let sourcePath = body.sourcePath as string | undefined;

      // Optional base64 file upload into media/video/references/raw/
      if (!sourcePath && typeof body.fileBase64 === "string" && typeof body.filename === "string") {
        const rawDir = path.join(REFERENCES_ROOT, "raw");
        await fs.promises.mkdir(rawDir, { recursive: true });
        const safeName = path.basename(body.filename).replace(/[^a-zA-Z0-9._-]/g, "_");
        sourcePath = path.join(rawDir, safeName);
        await fs.promises.writeFile(sourcePath, Buffer.from(body.fileBase64, "base64"));
      }

      if (!sourcePath) {
        sendJson(res, 400, { error: "sourcePath (or fileBase64 + filename) is required" });
        return;
      }

      const result = await runPythonJob({
        script: "ref_analyzer.py",
        subcommand: "analyze",
        args: {
          sourcePath,
          title: body.title,
          creator: body.creator,
          tags: body.tags,
          humanNote: body.humanNote,
          inSec: body.inSec,
          outSec: body.outSec,
          refId: body.refId,
        },
        jobType: "ref-analyze",
      });
      sendJson(res, 200, { ok: true, result });
      return;
    }

    // Static dist serving
    if (method === "GET" || method === "HEAD") {
      const served = await serveStaticFile(res, pathname);
      if (served) return;
    }

    sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendJson(res, 500, { ok: false, error: msg });
  }
}

// Monitor ORICO mount state transitions and broadcast over SSE
let lastOricoMounted = isOricoMounted();
const oricoMonitor = setInterval(() => {
  const current = isOricoMounted();
  if (current !== lastOricoMounted) {
    lastOricoMounted = current;
    sseBus.broadcast("orico_status", { oricoMounted: current });
  }
}, 5000);
oricoMonitor.unref?.();

const server = http.createServer((req, res) => {
  void router(req, res);
});

server.listen(PORT, HOST, () => {
  projectStore.startLibraryWatcher();
  jobManager.startTelemetryLoop(2000);
  console.log(`[video-studio] server listening on http://${HOST}:${PORT}/`);
});

process.on("SIGINT", async () => {
  jobManager.stop();
  await projectStore.close();
  server.close(() => process.exit(0));
});
process.on("SIGTERM", async () => {
  jobManager.stop();
  await projectStore.close();
  server.close(() => process.exit(0));
});
