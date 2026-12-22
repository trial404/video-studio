import {
  discoverDay,
  exportDiscoveredProposalToFcpxml,
  generateAiVoScriptsForDay,
  listDayProxies,
  listSlotCandidates,
  openDiscoveredProposalInEditor,
  renderDiscoveredProposal,
  triggerDayIndex,
  updateDiscoveredSlot,
  updateEmergentStoryFeedback,
} from "../discoveryEngine";
import { readDayMemory, readTokenLedger, writeDayAudit, writeDayMemory } from "../dayAuditStore";
import { readJsonBody, sendJson, type RouteContext } from "./httpUtils";

/** Handles Batch Factory / Day Discovery endpoints (`/api/discover-day/*`, `/api/day-proxies`). */
export async function handleDiscoveryRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, url, pathname } = ctx;

  if (method === "GET" && pathname === "/api/discover-day") {
    try {
      sendJson(res, 200, { ok: true, board: discoverDay(url.searchParams.get("dir") || "") });
    } catch (e: any) {
      sendJson(res, 400, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/discover-day/index") {
    const body = await readJsonBody<{ dir: string; force?: boolean }>(req);
    sendJson(res, 200, { ok: true, jobId: triggerDayIndex(body.dir, Boolean(body.force)).jobId });
    return true;
  }

  if (method === "POST" && pathname === "/api/discover-day/ai-scripts") {
    const body = await readJsonBody<{ dir: string }>(req);
    try {
      sendJson(res, 200, { ok: true, variations: await generateAiVoScriptsForDay(body.dir) });
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/discover-day/render") {
    const body = await readJsonBody<any>(req);
    try {
      sendJson(res, 200, { ok: true, ...(await renderDiscoveredProposal(body)) });
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/discover-day/export-fcpxml") {
    const body = await readJsonBody<any>(req);
    try {
      sendJson(res, 200, { ok: true, ...(await exportDiscoveredProposalToFcpxml(body)) });
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/discover-day/slot-candidates") {
    try {
      const dir = url.searchParams.get("dir") || "";
      const refId = url.searchParams.get("refId") || "";
      const slotIndex = Number(url.searchParams.get("slotIndex") || 0);
      const sourceDayDir = url.searchParams.get("sourceDayDir") || undefined;
      sendJson(res, 200, { ok: true, ...listSlotCandidates({ dir, refId, slotIndex, sourceDayDir }) });
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/discover-day/slot") {
    const body = await readJsonBody<any>(req);
    try {
      sendJson(res, 200, { ok: true, ...(await updateDiscoveredSlot(body)) });
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/discover-day/story-update") {
    const body = await readJsonBody<any>(req);
    try {
      sendJson(res, 200, { ok: true, ...updateEmergentStoryFeedback(body) });
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/discover-day/open-in-editor") {
    const body = await readJsonBody<any>(req);
    try {
      const opened = await openDiscoveredProposalInEditor(body);
      sendJson(res, 200, { ok: true, ...opened });
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/day-proxies") {
    const dir = url.searchParams.get("dir") || "";
    sendJson(res, 200, { ok: true, dir, proxies: listDayProxies(dir) });
    return true;
  }

  if (method === "POST" && pathname === "/api/discover-day/audit") {
    const body = await readJsonBody<{ dir: string; audit: Record<string, unknown> }>(req);
    try {
      const resAudit = writeDayAudit(body.dir, body.audit, { requireSlotVerification: true });
      sendJson(res, 200, { ok: true, ...resAudit });
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/discover-day/memory") {
    const body = await readJsonBody<{ dir: string; text: string }>(req);
    if (!body.dir) {
      sendJson(res, 400, { ok: false, error: "dir is required" });
      return true;
    }
    const dayMemory = writeDayMemory(body.dir, body.text ?? "");
    sendJson(res, 200, { ok: true, dayMemory });
    return true;
  }

  if (method === "GET" && pathname === "/api/discover-day/memory") {
    const dir = url.searchParams.get("dir") || "";
    if (!dir) {
      sendJson(res, 400, { ok: false, error: "dir is required" });
      return true;
    }
    sendJson(res, 200, { ok: true, dayMemory: readDayMemory(dir) });
    return true;
  }

  if (method === "GET" && pathname === "/api/discover-day/ledger") {
    const dir = url.searchParams.get("dir") || "";
    if (!dir) {
      sendJson(res, 400, { ok: false, error: "dir is required" });
      return true;
    }
    sendJson(res, 200, { ok: true, ledger: readTokenLedger(dir) });
    return true;
  }

  return false;
}
