import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../config";
import { readJsonBody, sendJson, type RouteContext } from "./httpUtils";

export interface ActiveStudioSession {
  projectId: string | null;
  activeTab?: string;
  selectedItemId?: string | null;
  currentFrame?: number;
  updatedAt: string;
}

const ACTIVE_SESSION_PATH = path.join(REPO_ROOT, "data", "cache", "active_session.json");
const ATTACHMENTS_DIR = path.join(REPO_ROOT, "data", "cache", "prompt_attachments");

export function readActiveSession(): ActiveStudioSession | null {
  if (!fs.existsSync(ACTIVE_SESSION_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(ACTIVE_SESSION_PATH, "utf-8")) as ActiveStudioSession;
  } catch {
    return null;
  }
}

export function writeActiveSession(patch: Partial<ActiveStudioSession>): ActiveStudioSession {
  const prev = readActiveSession();
  const next: ActiveStudioSession = {
    projectId: patch.projectId !== undefined ? patch.projectId : (prev?.projectId ?? null),
    activeTab: patch.activeTab !== undefined ? patch.activeTab : prev?.activeTab,
    selectedItemId: patch.selectedItemId !== undefined ? patch.selectedItemId : prev?.selectedItemId,
    currentFrame: patch.currentFrame !== undefined ? patch.currentFrame : prev?.currentFrame,
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(ACTIVE_SESSION_PATH), { recursive: true });
  const tmp = `${ACTIVE_SESSION_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf-8");
  fs.renameSync(tmp, ACTIVE_SESSION_PATH);
  return next;
}

const DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i;

export function savePromptAttachment(params: {
  projectId?: string;
  dataUrl: string;
  filename?: string;
}): { path: string; filename: string; bytes: number } {
  const m = DATA_URL_RE.exec((params.dataUrl || "").trim());
  if (!m) {
    throw new Error("Unsupported image format. Paste or upload PNG, JPEG, or WebP.");
  }
  const extRaw = m[1].toLowerCase();
  const ext = extRaw === "jpeg" ? "jpg" : extRaw;
  const buf = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
  if (buf.length === 0 || buf.length > 15 * 1024 * 1024) {
    throw new Error("Screenshot must be between 1 byte and 15 MB.");
  }
  const safeProj = (params.projectId || "studio").replace(/[^a-z0-9_-]+/gi, "_").slice(0, 48);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const filename = `${safeProj}_${stamp}_${randomUUID().slice(0, 6)}.${ext}`;
  fs.mkdirSync(ATTACHMENTS_DIR, { recursive: true });
  const outPath = path.join(ATTACHMENTS_DIR, filename);
  fs.writeFileSync(outPath, buf);
  return { path: outPath, filename, bytes: buf.length };
}

export async function handleSessionRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname } = ctx;

  if (method === "GET" && pathname === "/api/session/active") {
    sendJson(res, 200, { ok: true, session: readActiveSession() });
    return true;
  }

  if (method === "POST" && pathname === "/api/session/active") {
    try {
      const body = await readJsonBody<Partial<ActiveStudioSession>>(req);
      const session = writeActiveSession(body);
      sendJson(res, 200, { ok: true, session });
    } catch (e: any) {
      sendJson(res, 400, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/session/attachment") {
    try {
      const body = await readJsonBody<{ projectId?: string; dataUrl: string; filename?: string }>(req);
      const saved = savePromptAttachment(body);
      sendJson(res, 200, { ok: true, ...saved });
    } catch (e: any) {
      sendJson(res, 400, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  return false;
}
