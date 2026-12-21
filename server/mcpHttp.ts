import type { IncomingMessage, ServerResponse } from "node:http";
import { executeStudioTool, listStudioToolsMetadata } from "../mcp/tools";
import { projectStore } from "./projectStore";
import { jobManager } from "./jobManager";

const QUIET_POLL_TOOLS = new Set([
  "studio_get_job_status",
  "studio_list_jobs",
  "studio_list_projects",
  "studio_list_references",
  "studio_get_reference_detail",
  "studio_inspect_workspace",
  "studio_search_library",
]);

function recordMcpToolActivity(
  toolName: string,
  args: Record<string, unknown>,
  result: unknown
): void {
  if (QUIET_POLL_TOOLS.has(toolName)) return;
  // batch_edit_timeline already emits project_updated with exact summary & revision
  if (toolName === "studio_batch_edit_timeline") return;
  const projectId =
    typeof args.projectId === "string"
      ? args.projectId
      : typeof (result as { projectId?: unknown } | null)?.projectId === "string"
        ? String((result as { projectId: string }).projectId)
        : "";
  const rev =
    typeof (result as { revision?: unknown } | null)?.revision === "number"
      ? Number((result as { revision: number }).revision)
      : 0;
  const modeNote = typeof args.mode === "string" ? ` (${args.mode})` : "";
  const cleanName = toolName.replace(/^studio_/, "").replace(/_/g, " ");
  jobManager.recordActivity({
    projectId,
    revision: rev,
    actor: "agent",
    tool: toolName,
    summary: `MCP ${cleanName}${modeNote}`,
  });
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * POST /api/mcp-rpc
 * Body: { tool: string, args?: Record<string, unknown> }
 */
export async function handleMcpRpc(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  try {
    const body = (await readJsonBody(req)) as {
      tool?: string;
      args?: Record<string, unknown>;
    };
    if (!body || typeof body.tool !== "string" || !body.tool.trim()) {
      sendJson(res, 400, { ok: false, error: "Missing 'tool' field" });
      return;
    }

    const result = await executeStudioTool(body.tool.trim(), body.args ?? {}, {
      store: projectStore,
    });
    recordMcpToolActivity(body.tool.trim(), body.args ?? {}, result);
    sendJson(res, 200, { ok: true, tool: body.tool, result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendJson(res, 400, { ok: false, error: msg });
  }
}

/**
 * POST /mcp (Streamable HTTP JSON-RPC 2.0 endpoint)
 */
export async function handleMcpHttp(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  let body: Record<string, unknown>;
  try {
    body = (await readJsonBody(req)) as Record<string, unknown>;
  } catch {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
    return;
  }

  const id = (body.id as string | number | null | undefined) ?? null;
  const method = body.method as string | undefined;
  const params = (body.params as Record<string, unknown> | undefined) ?? {};

  try {
    if (method === "initialize") {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "video-studio-mcp", version: "1.0.0" },
        },
      });
      return;
    }

    if (method === "notifications/initialized" || method === "ping") {
      sendJson(res, 200, { jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      const tools = listStudioToolsMetadata().map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));
      sendJson(res, 200, { jsonrpc: "2.0", id, result: { tools } });
      return;
    }

    if (method === "tools/call") {
      const toolName = String(params.name ?? "");
      const toolArgs = (params.arguments as Record<string, unknown> | undefined) ?? {};
      const result = await executeStudioTool(toolName, toolArgs, {
        store: projectStore,
      });
      recordMcpToolActivity(toolName, toolArgs, result);
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(result) }],
        },
      });
      return;
    }

    sendJson(res, 400, {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method ?? ""}` },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ ok: false, error: msg }) }],
      },
    });
  }
}
