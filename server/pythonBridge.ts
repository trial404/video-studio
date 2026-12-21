import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sseBus } from "./sseBus";
import { JobCancelledError } from "./jobManager";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..");
export const PYTHON_BIN = path.join(REPO_ROOT, ".venv", "bin", "python");

export interface JobProgressEvent {
  jobId: string;
  projectId?: string;
  jobType: string;
  pct: number;
  stage: string;
  status: "running" | "done" | "error";
  fps?: number;
  etaSec?: number;
  error?: string;
}

export interface RunPythonOptions {
  script: string; // e.g. "day_ingest.py"
  subcommand?: string; // e.g. "prepare-stem"
  args?: Record<string, unknown>;
  jobType: string;
  projectId?: string;
  jobId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  suppressBroadcast?: boolean;
  onPid?: (pid: number | undefined) => void;
  onProgress?: (ev: {
    pct: number;
    stage: string;
    fps?: number;
    etaSec?: number;
    extra?: Record<string, unknown>;
  }) => void;
}

let jobSeq = 0;

export function nextJobId(jobType: string): string {
  return `job_${jobType}_${Date.now()}_${++jobSeq}`;
}

export async function runPythonJob<T = Record<string, unknown>>(
  opts: RunPythonOptions
): Promise<T> {
  const jobId = opts.jobId ?? nextJobId(opts.jobType);
  const scriptPath = path.join(REPO_ROOT, "python", opts.script);
  const jsonPayload = JSON.stringify(opts.args ?? {});

  const cliArgs: string[] = [scriptPath];
  if (opts.subcommand) {
    cliArgs.push(opts.subcommand);
  }
  const useStdin = jsonPayload.length > 60_000;
  if (!useStdin) {
    cliArgs.push("--json-args", jsonPayload);
  }

  if (!opts.suppressBroadcast) {
    sseBus.broadcast(
      "job_progress",
      {
        jobId,
        projectId: opts.projectId,
        jobType: opts.jobType,
        pct: 0,
        stage: `Starting ${opts.jobType}`,
        status: "running",
      } satisfies JobProgressEvent,
      opts.projectId
    );
  }

  return new Promise<T>((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new JobCancelledError(jobId));
      return;
    }

    const child = spawn(PYTHON_BIN, cliArgs, {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PYTORCH_ENABLE_MPS_FALLBACK: "1",
        PYTHONUNBUFFERED: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    opts.onPid?.(child.pid);

    let cancelled = false;
    const onAbort = () => {
      cancelled = true;
      try {
        child.kill("SIGTERM");
        setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // already dead
          }
        }, 1200).unref?.();
      } catch {
        // already dead
      }
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    if (useStdin) {
      child.stdin.write(jsonPayload);
    }
    child.stdin.end();

    let stdoutBuf = "";
    let stderrBuf = "";
    let resultData: unknown = undefined;
    let hasResult = false;
    let lastJsonObj: unknown = undefined;
    let reportedError: string | null = null;
    let timedOut = false;

    let timer: NodeJS.Timeout | null = null;
    if (opts.timeoutMs && opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, opts.timeoutMs);
    }

    const processLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        lastJsonObj = parsed;
        if (parsed.event === "progress") {
          const pct = typeof parsed.pct === "number" ? parsed.pct : 0;
          const stage = typeof parsed.stage === "string" ? parsed.stage : opts.jobType;
          const fps = typeof parsed.fps === "number" ? parsed.fps : undefined;
          const etaSec = typeof parsed.etaSec === "number" ? parsed.etaSec : undefined;
          opts.onProgress?.({ pct, stage, fps, etaSec, extra: parsed });
          if (!opts.suppressBroadcast) {
            sseBus.broadcast(
              "job_progress",
              {
                jobId,
                projectId: opts.projectId,
                jobType: opts.jobType,
                pct,
                stage,
                status: "running",
                ...(fps !== undefined ? { fps } : {}),
                ...(etaSec !== undefined ? { etaSec } : {}),
              } satisfies JobProgressEvent,
              opts.projectId
            );
          }
        } else if (parsed.event === "result") {
          resultData = parsed.data;
          hasResult = true;
        } else if (parsed.event === "error") {
          reportedError =
            typeof parsed.message === "string"
              ? parsed.message
              : JSON.stringify(parsed);
        }
      } catch {
        // Non-JSON log line on stdout; ignore
      }
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      let idx: number;
      while ((idx = stdoutBuf.indexOf("\n")) >= 0) {
        const line = stdoutBuf.slice(0, idx);
        stdoutBuf = stdoutBuf.slice(idx + 1);
        processLine(line);
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (!opts.suppressBroadcast) {
        sseBus.broadcast(
          "job_progress",
          {
            jobId,
            projectId: opts.projectId,
            jobType: opts.jobType,
            pct: 100,
            stage: `Failed: ${err.message}`,
            status: "error",
            error: err.message,
          } satisfies JobProgressEvent,
          opts.projectId
        );
      }
      reject(err);
    });

    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (stdoutBuf.trim()) {
        processLine(stdoutBuf);
      }

      if (cancelled || opts.signal?.aborted) {
        reject(new JobCancelledError(jobId));
        return;
      }

      if (timedOut) {
        const msg = `Python job ${opts.jobType} timed out after ${opts.timeoutMs}ms`;
        if (!opts.suppressBroadcast) {
          sseBus.broadcast(
            "job_progress",
            {
              jobId,
              projectId: opts.projectId,
              jobType: opts.jobType,
              pct: 100,
              stage: msg,
              status: "error",
              error: msg,
            } satisfies JobProgressEvent,
            opts.projectId
          );
        }
        reject(new Error(msg));
        return;
      }

      if (code !== 0 || reportedError) {
        const errMsg =
          reportedError ||
          stderrBuf.trim().slice(-1500) ||
          `Python script ${opts.script} exited with code ${code}`;
        if (!opts.suppressBroadcast) {
          sseBus.broadcast(
            "job_progress",
            {
              jobId,
              projectId: opts.projectId,
              jobType: opts.jobType,
              pct: 100,
              stage: `Failed: ${opts.jobType}`,
              status: "error",
              error: errMsg,
            } satisfies JobProgressEvent,
            opts.projectId
          );
        }
        reject(new Error(errMsg));
        return;
      }

      if (!opts.suppressBroadcast) {
        sseBus.broadcast(
          "job_progress",
          {
            jobId,
            projectId: opts.projectId,
            jobType: opts.jobType,
            pct: 100,
            stage: `Completed ${opts.jobType}`,
            status: "done",
          } satisfies JobProgressEvent,
          opts.projectId
        );
      }

      resolve((hasResult ? resultData : lastJsonObj ?? {}) as T);
    });
  });
}
