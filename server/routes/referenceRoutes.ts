import fs from "node:fs";
import path from "node:path";
import {
  AudioContractSchema,
  CollaborativeLensSchema,
  EditorCraftReadSchema,
  FormatEngineSchema,
  ReferenceCardSchema,
  ReferenceHumanSpecSchema,
  RefSlotSpecSchema,
  computeWhySavedHash,
  type ReferenceCard,
} from "../../shared/refSchema";
import { IG_REFS_ROOT, REFERENCES_ROOT } from "../config";
import { executeStudioTool } from "../../mcp/tools";
import { projectStore } from "../projectStore";
import { runPythonJob } from "../pythonBridge";
import { readJsonBody, sendJson, type RouteContext } from "./httpUtils";

const IG_MANIFEST_PATH = path.join(IG_REFS_ROOT, "_refs_manifest.json");

function atomicWriteJson(target: string, data: unknown): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmp, target);
}

function readVbTranscript(vbPath: string): string {
  if (!vbPath || !fs.existsSync(vbPath)) return "";
  try {
    const raw = fs.readFileSync(vbPath, "utf-8");
    const m = /transcript:\s*\[\s*([\s\S]*?)\s*\]\s*$/m.exec(raw);
    if (!m) return "";
    const text = m[1].trim();
    if (text.startsWith("(no spoken dialogue")) return "";
    return text;
  } catch {
    return "";
  }
}

function loadExistingCardKeyMap(): Map<string, string> {
  const cardsDir = path.join(REFERENCES_ROOT, "cards");
  const byKey = new Map<string, string>();
  if (!fs.existsSync(cardsDir)) return byKey;
  for (const e of fs.readdirSync(cardsDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const p = path.join(cardsDir, e.name, "ref.json");
    if (!fs.existsSync(p)) continue;
    try {
      const card = JSON.parse(fs.readFileSync(p, "utf-8")) as Partial<ReferenceCard>;
      if (card.sourceKey && card.refId) byKey.set(card.sourceKey, card.refId);
      if (card.sourceFilename && card.refId) byKey.set(card.sourceFilename, card.refId);
    } catch {
      // ignore malformed card
    }
  }
  return byKey;
}

function syncIndexEntry(refId: string, card: ReferenceCard): void {
  const indexPath = path.join(REFERENCES_ROOT, "index.json");
  if (!fs.existsSync(indexPath)) return;
  try {
    const idx = JSON.parse(fs.readFileSync(indexPath, "utf-8")) as {
      schemaVersion: number;
      updatedAt: string;
      cards: Array<Record<string, unknown>>;
    };
    const nextCards = (idx.cards || []).map((c) =>
      c.refId === refId
        ? {
            ...c,
            title: card.title,
            creator: card.creator,
            sourceKey: card.sourceKey,
            domains: card.domains,
            formatEngine: card.formatEngine,
            audioContract: card.audioContract,
            humanNote: card.humanNote,
            tags: card.tags,
          }
        : c
    );
    atomicWriteJson(indexPath, {
      ...idx,
      updatedAt: new Date().toISOString(),
      cards: nextCards,
    });
  } catch {
    // ignore index sync failure
  }
}

export function listReferenceInbox() {
  if (!fs.existsSync(IG_MANIFEST_PATH)) return { rootDir: IG_REFS_ROOT, items: [] };
  const raw = JSON.parse(fs.readFileSync(IG_MANIFEST_PATH, "utf-8")) as {
    refs?: Record<string, Record<string, any>>;
  };
  const imported = loadExistingCardKeyMap();
  const items = Object.values(raw.refs || {})
    .filter((entry) => {
      const dur = Number(entry.duration || 0);
      if (dur > 180) return false; // skip long multi-minute tutorials/guides
      const rel = String(entry.relativePath || "");
      return Boolean(rel && fs.existsSync(path.join(IG_REFS_ROOT, rel)));
    })
    .map((entry) => {
      const rel = String(entry.relativePath || "");
      const vbRel = String(entry.vbRelativePath || "");
      const mp4Path = path.join(IG_REFS_ROOT, rel);
      const vbPath = vbRel ? path.join(IG_REFS_ROOT, vbRel) : "";
      const hs = (entry.humanSpec || {}) as Record<string, string>;
      const note = String(entry.note || hs.whySaved || hs.unifyingLaw || "").trim();
      const domains = Array.isArray(entry.domains)
        ? entry.domains.map(String)
        : entry.domain
          ? [String(entry.domain)]
          : [];
      const key = String(entry.key || "");
      const linkedRefId = imported.get(key) || imported.get(String(entry.filename || "")) || undefined;
      return {
        key,
        source: String(entry.source || ""),
        url: String(entry.url || ""),
        creatorHandle: String(entry.creatorHandle || ""),
        title: String(entry.title || key),
        duration: Number(entry.duration || 0),
        domains,
        intents: Array.isArray(entry.intents) ? entry.intents.map(String) : [],
        note,
        mp4Path,
        vbPath,
        transcript: readVbTranscript(vbPath),
        savedAt: String(entry.savedAt || ""),
        alreadyImported: Boolean(linkedRefId),
        linkedRefId,
      };
    })
    .sort((a, b) => Number(a.alreadyImported) - Number(b.alreadyImported) || b.savedAt.localeCompare(a.savedAt));
  return { rootDir: IG_REFS_ROOT, items };
}

export async function importReferenceFromInbox(body: {
  key: string;
  title?: string;
  formatEngine?: string;
  audioContract?: string;
}) {
  const { items } = listReferenceInbox();
  const item = items.find((i) => i.key === body.key);
  if (!item) throw new Error(`Inbox item "${body.key}" not found or exceeds 180s reel cap.`);
  const safeId = `ref-${item.key.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`;
  const niceTitle =
    body.title?.trim() ||
    (item.title && !/^video by /i.test(item.title)
      ? `${item.creatorHandle} · ${item.title}`.slice(0, 72)
      : `${item.creatorHandle} (${item.duration.toFixed(0)}s)`);

  const hasSpeech = item.transcript.split(/\s+/).filter(Boolean).length >= 25;
  const tags = hasSpeech
    ? ["story-arc", "mode-1-story", "captions"]
    : ["pacing", "mode-2-visual-music"];
  await runPythonJob({
    script: "ref_analyzer.py",
    subcommand: "analyze",
    args: {
      sourcePath: item.mp4Path,
      title: niceTitle,
      creator: item.creatorHandle.replace(/^@/, ""),
      tags,
      humanNote: item.note || niceTitle,
      inSec: 0,
      outSec: Math.max(1, item.duration),
      refId: safeId,
    },
    jobType: "ref-analyze",
  });

  const cardPath = path.join(REFERENCES_ROOT, "cards", safeId, "ref.json");
  if (!fs.existsSync(cardPath)) throw new Error(`ref_analyzer did not produce ${cardPath}`);
  const rawCard = JSON.parse(fs.readFileSync(cardPath, "utf-8")) as Record<string, unknown>;
  const parsedFormat = body.formatEngine ? FormatEngineSchema.safeParse(body.formatEngine) : null;
  const parsedAudio = body.audioContract ? AudioContractSchema.safeParse(body.audioContract) : null;

  const updated = ReferenceCardSchema.parse({
    ...rawCard,
    title: niceTitle,
    creator: item.creatorHandle.replace(/^@/, ""),
    tags,
    editMode: hasSpeech ? "mode_1_story" : "mode_2_visual_music",
    sourceKey: item.key,
    sourceUrl: item.url || undefined,
    domains: item.domains,
    intents: item.intents,
    formatEngine: parsedFormat?.success ? parsedFormat.data : undefined,
    audioContract: parsedAudio?.success
      ? parsedAudio.data
      : hasSpeech
        ? "voice_plus_bed"
        : "clean_direct_ref_audio",
    humanNote: item.note || niceTitle,
    humanSpec: ReferenceHumanSpecSchema.parse({
      whySaved: item.note || "",
      unifyingLaw: "",
      allowableSubstitutions: "",
      hardDisqualifiers: "",
    }),
    transcript: item.transcript || undefined,
  });
  atomicWriteJson(cardPath, updated);
  syncIndexEntry(safeId, updated);
  return { refId: safeId, card: updated };
}

export async function handleReferenceRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, url, pathname } = ctx;

  if (method === "GET" && pathname === "/api/references") {
    const tag = url.searchParams.get("tag") || undefined;
    const query = url.searchParams.get("query") || undefined;
    const result = await executeStudioTool(
      "studio_list_references",
      { tag, query },
      { store: projectStore }
    );
    sendJson(res, 200, result);
    return true;
  }

  if (method === "GET" && pathname === "/api/references/inbox") {
    sendJson(res, 200, { ok: true, ...listReferenceInbox() });
    return true;
  }

  if (method === "POST" && pathname === "/api/references/import-inbox") {
    const body = await readJsonBody<{ key: string; title?: string; formatEngine?: string; audioContract?: string }>(req);
    try {
      const resImport = await importReferenceFromInbox(body);
      sendJson(res, 200, { ok: true, ...resImport });
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/references/ingest") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    let sourcePath = body.sourcePath as string | undefined;
    if (!sourcePath && typeof body.fileBase64 === "string" && typeof body.filename === "string") {
      const rawDir = path.join(REFERENCES_ROOT, "raw");
      await fs.promises.mkdir(rawDir, { recursive: true });
      const safeName = path.basename(body.filename).replace(/[^a-zA-Z0-9._-]/g, "_");
      sourcePath = path.join(rawDir, safeName);
      await fs.promises.writeFile(sourcePath, Buffer.from(body.fileBase64, "base64"));
    }
    if (!sourcePath) {
      sendJson(res, 400, { error: "sourcePath (or fileBase64 + filename) is required" });
      return true;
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
    return true;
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
    return true;
  }

  const patchMatch = /^\/api\/references\/([^/]+)$/.exec(pathname);
  if (method === "PATCH" && patchMatch) {
    const refId = decodeURIComponent(patchMatch[1]);
    if (!/^[a-zA-Z0-9_-]+$/.test(refId)) {
      sendJson(res, 400, { ok: false, error: "Invalid refId" });
      return true;
    }
    const cardPath = path.join(REFERENCES_ROOT, "cards", refId, "ref.json");
    if (!fs.existsSync(cardPath)) {
      sendJson(res, 404, { ok: false, error: `Reference ${refId} not found` });
      return true;
    }
    try {
      const body = await readJsonBody<Record<string, unknown>>(req);
      const prev = JSON.parse(fs.readFileSync(cardPath, "utf-8")) as Record<string, unknown>;
      const next = ReferenceCardSchema.parse({
        ...prev,
        ...(typeof body.title === "string" && body.title.trim() ? { title: body.title.trim() } : {}),
        ...(typeof body.creator === "string" ? { creator: body.creator.trim() || undefined } : {}),
        ...(typeof body.humanNote === "string" ? { humanNote: body.humanNote } : {}),
        ...(Array.isArray(body.domains) ? { domains: body.domains.map(String) } : {}),
        ...(body.formatEngine === null
          ? { formatEngine: undefined }
          : typeof body.formatEngine === "string" && body.formatEngine
            ? { formatEngine: FormatEngineSchema.parse(body.formatEngine) }
            : {}),
        ...(body.audioContract === null
          ? { audioContract: undefined }
          : typeof body.audioContract === "string" && body.audioContract
            ? { audioContract: AudioContractSchema.parse(body.audioContract) }
            : {}),
        ...(body.humanSpec && typeof body.humanSpec === "object"
          ? { humanSpec: ReferenceHumanSpecSchema.parse(body.humanSpec) }
          : {}),
        ...(body.editorCraftRead && typeof body.editorCraftRead === "object"
          ? {
              editorCraftRead: EditorCraftReadSchema.parse({
                ...(body.editorCraftRead as Record<string, unknown>),
                analyzedAt: (body.editorCraftRead as Record<string, unknown>).analyzedAt || new Date().toISOString(),
              }),
            }
          : {}),
        ...(body.collaborativeLens && typeof body.collaborativeLens === "object"
          ? {
              collaborativeLens: CollaborativeLensSchema.parse({
                ...(body.collaborativeLens as Record<string, unknown>),
                whySavedHash:
                  (body.collaborativeLens as Record<string, unknown>).whySavedHash ||
                  computeWhySavedHash(
                    String(
                      (body.humanSpec as Record<string, unknown> | undefined)?.whySaved ??
                        (prev.humanSpec as Record<string, unknown> | undefined)?.whySaved ??
                        prev.humanNote ??
                        ""
                    )
                  ),
                updatedAt: new Date().toISOString(),
              }),
            }
          : {}),
        ...(Array.isArray(body.slotSpecs)
          ? { slotSpecs: body.slotSpecs.map((s) => RefSlotSpecSchema.parse(s)) }
          : {}),
      });
      atomicWriteJson(cardPath, next);
      syncIndexEntry(refId, next);
      sendJson(res, 200, { ok: true, card: next });
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  const slotSpecMatch = /^\/api\/references\/([^/]+)\/slot-spec$/.exec(pathname);
  if (method === "POST" && slotSpecMatch) {
    const refId = decodeURIComponent(slotSpecMatch[1]);
    if (!/^[a-zA-Z0-9_-]+$/.test(refId)) {
      sendJson(res, 400, { ok: false, error: "Invalid refId" });
      return true;
    }
    const cardPath = path.join(REFERENCES_ROOT, "cards", refId, "ref.json");
    if (!fs.existsSync(cardPath)) {
      sendJson(res, 404, { ok: false, error: `Reference ${refId} not found` });
      return true;
    }
    try {
      const body = await readJsonBody<Record<string, unknown>>(req);
      const prev = ReferenceCardSchema.parse(JSON.parse(fs.readFileSync(cardPath, "utf-8")));
      const map = new Map((prev.slotSpecs ?? []).map((s) => [s.slotIndex, s]));
      const incoming = Array.isArray(body.slotSpecs) ? body.slotSpecs : [body];
      const nowIso = new Date().toISOString();
      for (const item of incoming) {
        const parsed = RefSlotSpecSchema.parse({
          ...(item as Record<string, unknown>),
          updatedBy: (item as Record<string, unknown>)?.updatedBy ?? "human",
          updatedAt: nowIso,
        });
        map.set(parsed.slotIndex, parsed);
      }
      const next = ReferenceCardSchema.parse({
        ...prev,
        slotSpecs: Array.from(map.values()).sort((a, b) => a.slotIndex - b.slotIndex),
      });
      atomicWriteJson(cardPath, next);
      syncIndexEntry(refId, next);
      sendJson(res, 200, { ok: true, card: next, slotSpecs: next.slotSpecs ?? [] });
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  return false;
}
