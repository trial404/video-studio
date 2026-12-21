import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { getExposedStudioTools, executeStudioTool, compactStudioResult } from "./tools";
import { ProjectStore } from "../server/projectStore";

const STUDIO_HOST_URL =
  process.env.VIDEO_STUDIO_URL?.replace(/\/$/, "") || "http://127.0.0.1:8796";

const offlineStore = new ProjectStore({ watchEnabled: false });

async function isHostOnline(): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 450);
  try {
    const res = await fetch(`${STUDIO_HOST_URL}/api/health`, {
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function callToolViaHostOrLocal(
  toolName: string,
  args: Record<string, unknown>
): Promise<unknown> {
  if (await isHostOnline()) {
    const res = await fetch(`${STUDIO_HOST_URL}/api/mcp-rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: toolName, args }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      result?: unknown;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `Host MCP RPC failed (${res.status})`);
    }
    return compactStudioResult(toolName, args, data.result);
  }

  // Offline fallback: mutate project.json atomically on disk + run local PythonBridge
  return executeStudioTool(toolName, args, { store: offlineStore });
}

async function main() {
  const server = new McpServer({
    name: "video-studio",
    version: "1.0.0",
  });

  for (const tool of getExposedStudioTools()) {
    server.tool(
      tool.name,
      tool.description,
      tool.inputShape,
      async (args: Record<string, unknown>) => {
        try {
          const result = await callToolViaHostOrLocal(tool.name, args);
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(result),
              },
            ],
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ ok: false, error: message }, null, 2),
              },
            ],
          };
        }
      }
    );
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`[studio-mcp] fatal: ${String(err)}\n`);
  process.exit(1);
});
