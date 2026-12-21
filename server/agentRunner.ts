import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO_ROOT } from "./config";
import { spawn, spawnSync } from "node:child_process";

export type AgentProviderId = "agy" | "codex" | "gemini";
export type AgentProviderPref = "auto" | AgentProviderId;

export interface AgentProviderInfo {
  id: AgentProviderId;
  label: string;
  bin: string | null;
  available: boolean;
  auth: "ready" | "unknown" | "signed-out" | "missing";
}

export interface RunAgentParams {
  provider?: AgentProviderPref;
  prompt: string;
  images?: string[];
  stdinPayload?: string;
  model?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RunAgentResult {
  ok: boolean;
  providerUsed: AgentProviderId;
  rawText: string;
  parsedJson?: unknown;
  attempts: Array<{ provider: AgentProviderId; ok: boolean; error?: string }>;
}

const AGY_APP_BIN = "/Applications/Antigravity.app/Contents/Resources/app/bin/agy";

function resolveBinary(name: string, extraPaths: string[] = []): string | null {
  for (const p of extraPaths) {
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { continue; }
  }
  const res = spawnSync("which", [name], { encoding: "utf-8" });
  if (res.status === 0 && res.stdout.trim()) {
    return res.stdout.trim().split("\n")[0];
  }
  return null;
}

function loginState(id: AgentProviderId, bin: string): "ready" | "signed-out" | "unknown" {
  if (id === "gemini" && (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY)) return "ready";
  const args = id === "codex" ? ["login", "status"] : ["auth", "status"];
  const status = spawnSync(bin, args, { timeout: 2500, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const output = `${status.stdout} ${status.stderr}`;
  if (/not (logged in|authenticated|signed in)|login required|signed out/i.test(output)) return "signed-out";
  if (status.status === 0 && (id === "codex" || /logged in|authenticated|signed in/i.test(output))) return "ready";
  if (id === "codex") return "signed-out";
  if (id === "gemini" && fs.existsSync(path.join(os.homedir(), ".gemini/oauth_creds.json"))) return "ready";
  // Older releases may only report auth failures during a headless call.
  return "unknown";
}

export function detectAgentProviders(): AgentProviderInfo[] {
  const candidates: Array<[AgentProviderId, string, string[]]> = [
    ["agy", "Antigravity CLI", [AGY_APP_BIN]],
    ["codex", "Codex CLI", ["/Applications/Codex.app/Contents/Resources/codex",
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"]],
    ["gemini", "Gemini CLI", []],
  ];
  return candidates.map(([id, label, paths]) => {
    const bin = resolveBinary(id, paths);
    const auth = bin ? loginState(id, bin) : "missing";
    return { id, label, bin, auth, available: auth === "ready" || auth === "unknown" };
  });
}

export function extractJsonFromAgentOutput(raw: string): unknown | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  // 1. Direct JSON parse (or CLI JSON envelope with .response / .result / .text)
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const k of ["response", "result", "text", "content"]) {
        if (typeof parsed[k] === "string") {
          const inner = extractJsonFromAgentOutput(parsed[k] as string);
          if (inner !== undefined) return inner;
        }
      }
    }
    return parsed;
  } catch {
    // continue
  }

  // 2. Markdown ```json ... ``` fence
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1]) {
    try {
      return JSON.parse(fence[1].trim());
    } catch {
      // continue
    }
  }

  // 3. First { ... } or [ ... ] span
  const firstObj = trimmed.indexOf("{");
  const lastObj = trimmed.lastIndexOf("}");
  if (firstObj !== -1 && lastObj > firstObj) {
    try {
      return JSON.parse(trimmed.slice(firstObj, lastObj + 1));
    } catch {
      // ignore
    }
  }
  return undefined;
}

function invokeSingleProvider(
  info: AgentProviderInfo,
  params: RunAgentParams
): Promise<{ ok: boolean; rawText: string; error?: string }> {
  return new Promise((resolve) => {
    if (!info.bin) {
      resolve({ ok: false, rawText: "", error: `${info.id} CLI not installed` });
      return;
    }

    const timeoutMs = params.timeoutMs ?? 180_000;
    const tmpOut = path.join(os.tmpdir(), `vs_agent_${info.id}_${randomUUID()}.txt`);
    const fullStdin = params.stdinPayload
      ? `${params.prompt}\n\n--- INPUT DATA ---\n${params.stdinPayload}`
      : params.prompt;

    let args: string[] = [];
    let stdinData: string | undefined;

    if (info.id === "agy") {
      args = ["-p", params.prompt, "--output-format", "json"];
      stdinData = params.stdinPayload;
    } else if (info.id === "codex") {
      args = [
        "exec",
        "--ephemeral",
        "--skip-git-repo-check",
        "-C",
        REPO_ROOT,
        "--sandbox",
        "read-only",
        "-o",
        tmpOut,
      ];
      if (params.model) {
        args.push("-m", params.model);
      }
      for (const image of params.images ?? []) args.push("--image", image);
      args.push("-");
      stdinData = fullStdin;
    } else {
      args = ["-p", params.prompt, "--output-format", "json"];
      stdinData = params.stdinPayload;
    }

    const child = spawn(info.bin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
      signal: params.signal,
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });

    child.stdin.on("error", () => { /* close event carries the CLI error */ });
    if (stdinData) {
      child.stdin.write(stdinData);
    }
    child.stdin.end();

    child.on("close", (code) => {
      clearTimeout(timer);
      let fileOut = "";
      if (info.id === "codex" && fs.existsSync(tmpOut)) {
        try {
          fileOut = fs.readFileSync(tmpOut, "utf-8");
          fs.unlinkSync(tmpOut);
        } catch {
          // ignore
        }
      }
      const rawText = (fileOut || stdout).trim();
      const envelope = extractJsonFromAgentOutput(rawText) as { error?: unknown } | undefined;
      const denied = /quota exceeded|exhausted your quota|rate limit exceeded|resource_exhausted|usage limit reached/i.test(rawText);
      if (code === 0 && !denied && envelope && typeof envelope === "object" && !envelope.error) {
        resolve({ ok: true, rawText });
      } else {
        const errMsg = (stderr || rawText || `exit ${code}`).slice(-400).trim();
        resolve({ ok: false, rawText, error: errMsg });
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, rawText: "", error: err.message });
    });
  });
}

export async function runEphemeralAgent(params: RunAgentParams): Promise<RunAgentResult> {
  const detected = detectAgentProviders();
  const pref = params.provider ?? "auto";

  let order: AgentProviderInfo[];
  if (pref === "auto") {
    // Hard safety guard: NEVER silently fall back to OpenAI Codex on provider="auto".
    // Only allow Antigravity CLI (`agy`) or an explicitly opted-in VIDEO_STUDIO_AI_PROVIDER.
    const envExplicit = (process.env.VIDEO_STUDIO_AI_PROVIDER || "").trim().toLowerCase() as AgentProviderId | "";
    const allowedIds = new Set<AgentProviderId>(["agy"]);
    if (envExplicit === "agy" || envExplicit === "codex" || envExplicit === "gemini") {
      allowedIds.add(envExplicit);
    }
    order = detected
      .filter((p) => p.available && allowedIds.has(p.id))
      .sort((a, b) => Number(a.auth === "unknown") - Number(b.auth === "unknown"));
  } else {
    order = detected.filter((p) => p.id === pref && p.available);
  }

  if (order.length === 0) {
    if (pref === "auto") {
      throw new Error(
        "Silent Codex fallback is disabled to protect quota. Run 1-pass AI Day Audit via Antigravity MCP (studio_commit_day_audit) or set VIDEO_STUDIO_AI_PROVIDER explicitly."
      );
    }
    throw new Error(
      `No available headless CLI worker for provider="${pref}". Install/auth ${pref}.`
    );
  }

  const attempts: RunAgentResult["attempts"] = [];
  for (const cand of order) {
    params.signal?.throwIfAborted();
    const res = await invokeSingleProvider(cand, params);
    attempts.push({ provider: cand.id, ok: res.ok, error: res.error });
    if (res.ok) {
      return {
        ok: true,
        providerUsed: cand.id,
        rawText: res.rawText,
        parsedJson: extractJsonFromAgentOutput(res.rawText),
        attempts,
      };
    }
  }

  const summary = attempts.map((a) => `${a.provider}: ${a.error}`).join(" | ");
  throw new Error(`All ephemeral CLI workers failed (${summary})`);
}
