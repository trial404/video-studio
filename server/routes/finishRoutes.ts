import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../config";
import {
  conformLockedCutForFinish,
  conformSingleClipForFinish,
  ensureVisionMaskerBinary,
  getFinishMattesDir,
  renderFinishPreviewFrame,
  resolveAllowedClipPath,
} from "../finishService";
import { readJsonBody, sendJson, type RouteContext } from "./httpUtils";

const SHADERS_DIR = path.join(REPO_ROOT, "shaders");
const LUTS_DIR = path.join(REPO_ROOT, "luts");

function sendPlainAsset(res: RouteContext["res"], filePath: string): boolean {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
  const buf = fs.readFileSync(filePath);
  res.writeHead(200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-cache",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(buf);
  return true;
}

/** Serves shared `.wgsl` compute shaders and `.cube` LUT library for Tab 3 Chrome WebGPU. */
export async function handleWgpuStaticRoutes(ctx: RouteContext): Promise<boolean> {
  const { res, method, pathname } = ctx;
  if (method !== "GET" && method !== "HEAD") return false;

  if (pathname === "/api/luts") {
    const luts = fs.existsSync(LUTS_DIR)
      ? fs
          .readdirSync(LUTS_DIR)
          .filter((f) => f.toLowerCase().endsWith(".cube") && !f.startsWith("."))
          .sort()
      : [];
    sendJson(res, 200, { ok: true, luts });
    return true;
  }

  if (pathname.startsWith("/shaders/") || pathname.startsWith("/api/wgpu/shaders/")) {
    const base = path.basename(pathname);
    if (!base.endsWith(".wgsl")) {
      sendJson(res, 404, { error: "Shader not found" });
      return true;
    }
    const target = path.join(SHADERS_DIR, base);
    if (!sendPlainAsset(res, target)) {
      sendJson(res, 404, { error: `Shader not found: ${base}` });
    }
    return true;
  }

  if (pathname.startsWith("/luts/") || pathname.startsWith("/api/luts/")) {
    const base = path.basename(pathname);
    if (!base.toLowerCase().endsWith(".cube")) {
      sendJson(res, 404, { error: "LUT not found" });
      return true;
    }
    const target = path.join(LUTS_DIR, base);
    if (!sendPlainAsset(res, target)) {
      sendJson(res, 404, { error: `LUT not found: ${base}` });
    }
    return true;
  }

  return false;
}

/** Handles Tab 3 Color & FX Finish project sub-routes (`finish/conform`, `finish/conform-clip`, `finish/mask`, `finish/preview-frame`). */
export async function handleFinishSubRoutes(
  ctx: RouteContext,
  projectId: string,
  sub: string
): Promise<boolean> {
  const { req, res, method, url } = ctx;

  if (method === "POST" && sub === "finish/conform") {
    const body = await readJsonBody<{ conformSlices?: boolean; stream?: boolean }>(req);
    const wantStream = body.stream === true || url.searchParams.get("stream") === "1";
    if (wantStream) {
      res.writeHead(200, {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache",
        "Access-Control-Allow-Origin": "*",
      });
      try {
        const out = await conformLockedCutForFinish(projectId, {
          conformSlices: body.conformSlices,
          onProgress: (ev) => {
            res.write(JSON.stringify({ type: "progress", ...ev }) + "\n");
          },
        });
        res.write(JSON.stringify({ type: "done", result: out }) + "\n");
      } catch (e: any) {
        res.write(JSON.stringify({ type: "error", error: e?.message || String(e) }) + "\n");
      }
      res.end();
      return true;
    }
    try {
      const out = await conformLockedCutForFinish(projectId, { conformSlices: body.conformSlices });
      sendJson(res, 200, out);
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && sub === "finish/conform-clip") {
    const body = await readJsonBody<{ clipId?: string }>(req);
    if (!body.clipId) {
      sendJson(res, 400, { ok: false, error: "clipId is required" });
      return true;
    }
    try {
      const out = await conformSingleClipForFinish(projectId, body.clipId);
      sendJson(res, 200, out);
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && sub === "finish/mask") {
    const body = await readJsonBody<{
      clipPath?: string;
      mode?: "auto-person" | "click-subject";
      x?: number;
      y?: number;
      startSec?: number;
      maxSec?: number;
      fullClip?: boolean;
    }>(req);

    res.writeHead(200, {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache",
      "Access-Control-Allow-Origin": "*",
    });

    try {
      const clipPath = resolveAllowedClipPath(String(body.clipPath || ""));
      const mode = body.mode === "click-subject" ? "click-subject" : "auto-person";
      const clickX = Number.isFinite(Number(body.x)) ? Math.max(0, Math.min(1, Number(body.x))) : 0.5;
      const clickY = Number.isFinite(Number(body.y)) ? Math.max(0, Math.min(1, Number(body.y))) : 0.5;
      const startSec = Math.max(0, Number(body.startSec || 0));
      const isFull = body.fullClip === true || body.maxSec === 0;
      const maxSec = isFull ? 0 : Math.max(2, Math.min(120, Number(body.maxSec || 15)));

      res.write(JSON.stringify({ event: "status", stage: "Checking Apple Vision ANE masker..." }) + "\n");
      const binPath = await ensureVisionMaskerBinary();
      const mattesDir = getFinishMattesDir(projectId);
      await fs.promises.mkdir(mattesDir, { recursive: true });
      const stem = path.basename(clipPath, path.extname(clipPath)).replace(/[^a-zA-Z0-9._-]/g, "_");
      const tag = mode === "click-subject" ? `subj_${Math.round(clickX * 100)}_${Math.round(clickY * 100)}` : "person";
      const outMatte = path.join(mattesDir, `${stem}_${tag}_${Date.now()}.mp4`);

      const args = [
        "--input", clipPath,
        "--output", outMatte,
        "--mode", mode,
        "--x", String(clickX),
        "--y", String(clickY),
        "--start", String(startSec),
        "--max-sec", String(maxSec),
      ];

      await new Promise<void>((resolve) => {
        const child = spawn(binPath, args, { stdio: ["ignore", "pipe", "pipe"] });
        let lineBuf = "";
        let stderr = "";
        const handleLine = (ln: string) => {
          const t = ln.trim();
          if (!t) return;
          try {
            const obj = JSON.parse(t);
            if (obj.event === "result") {
              obj.mattePath = outMatte;
              obj.matteUrl = `/media?path=${encodeURIComponent(outMatte)}`;
            }
            res.write(JSON.stringify(obj) + "\n");
          } catch {
            // ignore non-json
          }
        };
        child.stdout.on("data", (chunk) => {
          lineBuf += chunk.toString();
          const lines = lineBuf.split("\n");
          lineBuf = lines.pop() || "";
          for (const ln of lines) handleLine(ln);
        });
        child.stderr.on("data", (d) => (stderr += d.toString()));
        child.on("close", (code) => {
          if (lineBuf.trim()) handleLine(lineBuf);
          if (code !== 0) {
            res.write(
              JSON.stringify({ event: "error", ok: false, error: stderr.slice(-400) || `vision_masker exit ${code}` }) +
                "\n"
            );
          }
          resolve();
        });
        child.on("error", (err) => {
          res.write(JSON.stringify({ event: "error", ok: false, error: err.message }) + "\n");
          resolve();
        });
      });
    } catch (e: any) {
      res.write(JSON.stringify({ event: "error", ok: false, error: e?.message || String(e) }) + "\n");
    }
    res.end();
    return true;
  }

  if (method === "POST" && sub === "finish/preview-frame") {
    const body = await readJsonBody<any>(req);
    try {
      const out = await renderFinishPreviewFrame(projectId, body);
      sendJson(res, 200, out);
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  return false;
}
