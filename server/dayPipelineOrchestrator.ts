import { ReferenceCardSchema } from "../shared/refSchema";
import { StudioOpSchema, type ProjectDocument } from "../shared/schema";
import { lintProject } from "../shared/editorialLinter";
import { compileImpactBeatTemplate, evaluateReferenceRecipes, type ViralReferenceRecipe } from "./compiler/refTemplateMatcher";
import fs from "node:fs";
import path from "node:path";
import { DayClipIndexSchema, type DayClipIndex } from "../shared/clipIndexSchema";
import { EditScriptSchema, type EditScript } from "../shared/editIrSchema";
import { runEphemeralAgent, type AgentProviderPref } from "./agentRunner";
import { compileNarrativeEdit, compileVoPermutations } from "./compiler/narrativeCompiler";
import { runPreFlightGate } from "./compiler/preFlightGate";
import { compileYapTrialReels } from "./compiler/yapMinerCompiler";
import { jobManager, type JobRecord } from "./jobManager";
import { buildHumanMarkupPacket } from "./markupResolver";
import { HRP_EDITS_ROOT, REFERENCES_ROOT, projectStore } from "./projectStore";
import { runPythonJob } from "./pythonBridge";
import { runStageA, runStageB } from "./indexOrchestrator";
import { buildRenderStages, renderProjectVideo } from "./remotionRenderer";
import { sseBus } from "./sseBus";

export interface ProduceDayRequest {
  dayProxyDir: string;
  voPaths?: string[];
  outline?: string;
  referenceId?: string;
  scorePath?: string;
  domain?: ProjectDocument["meta"]["domain"];
  buckets: {
    narrative: boolean;
    yaps: boolean;
    viralRefs: boolean;
  };
  provider?: AgentProviderPref;
}

export interface ProduceDayPauseState {
  jobId: string;
  status: "awaiting_user_input" | "running" | "done";
  blockers: string[];
  voRetakes: string[];
  planLines: string[];
  resumeResolver?: (payload: ResumeProduceDayPayload) => void;
}

export interface ResumeProduceDayPayload {
  action: "proceed_anyway" | "retry_with_inputs";
  voPaths?: string[];
  scorePath?: string;
}

const activePipelines = new Map<string, ProduceDayPauseState>();

export function getProduceDayState(jobId: string): ProduceDayPauseState | undefined {
  return activePipelines.get(jobId);
}

export function resumeProduceDayPipeline(
  jobId: string,
  payload: ResumeProduceDayPayload
): { ok: boolean; error?: string } {
  const st = activePipelines.get(jobId);
  if (!st || !st.resumeResolver) {
    return { ok: false, error: `No paused produce-day pipeline found for jobId: ${jobId}` };
  }
  const resolver = st.resumeResolver;
  st.resumeResolver = undefined;
  st.status = "running";
  resolver(payload);
  return { ok: true };
}

function daySlugFromProxyDir(dayProxyDir: string): string {
  const base = path.basename(dayProxyDir).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return base.startsWith("day-") ? base : `day-${base || "edit"}`;
}

export function startProduceDayPipeline(req: ProduceDayRequest): JobRecord {
  if (!Object.values(req.buckets).some(Boolean)) throw new Error("Choose at least one output");
  if (req.buckets.viralRefs && (!req.referenceId || !/^[a-zA-Z0-9_-]+$/.test(req.referenceId))) {
    throw new Error("Select a Reference Vault card");
  }
  const domain = req.domain ?? "outdoor";
  const dayName = path.basename(req.dayProxyDir);
  const provider: AgentProviderPref = req.provider ?? "auto";

  const { job } = jobManager.enqueueJob({
    projectId: dayName,
    jobType: "produce-day",
    label: `Produce Batch · ${dayName}`,
    engine: "Apple Silicon MPS",
    stages: [
      { id: "scan", label: "1. Stage-A Clip Scan", status: "pending" },
      { id: "index_b", label: "2. Stage-B Grid Labeler", status: "pending" },
      { id: "preflight", label: "3. VO Audit & Pre-Flight", status: "pending" },
      { id: "compile", label: "4. Compile & Fast-Render", status: "pending" },
      { id: "audit", label: "5. Cold-Viewer Audit", status: "pending" },
    ],
    runner: async (jobCtx) => {
      const editsDayDir = path.join(HRP_EDITS_ROOT, daySlugFromProxyDir(req.dayProxyDir));
      fs.mkdirSync(editsDayDir, { recursive: true });

      // Stages 1-2: shared index pipeline (local Metal scan + batched grid labeling)
      jobCtx.update({ pct: 5, stage: "Stage 1: Scan clips" });
      await runStageA(jobCtx, req.dayProxyDir, { pctStart: 5, pctSpan: 18, stageId: "scan" });
      jobCtx.update({ pct: 26, stage: "Stage 2: Label frame grids" });
      const clipIndex: DayClipIndex = await runStageB(jobCtx, req.dayProxyDir, provider, {
        pctStart: 26,
        pctSpan: 18,
        stageId: "index_b",
      });

      // Stage 3: VO Audit & Pre-Flight Gate
      jobCtx.setStageStatus("preflight", "running", "Auditing VO & drafting EditScript IR");
      jobCtx.update({ pct: 46, stage: "Stage 3: VO Audit & Pre-Flight Gate" });

      let voPaths = req.buckets.narrative ? req.voPaths ?? [] : [];
      const auditVo = async () => {
        const voRetakes: string[] = [];
        for (const vp of voPaths) {
          if (!fs.existsSync(vp)) {
            voRetakes.push(`Missing voice recording: ${vp}`);
            continue;
          }
          const audRes = await runPythonJob<{ retakePushback?: string[] }>({
            script: "vo_polisher.py",
            subcommand: "audit-only",
            args: { inputPath: vp },
            jobType: "vo-audit",
            projectId: dayName,
            signal: jobCtx.signal,
            suppressBroadcast: true,
          });
          if (audRes.retakePushback?.length) {
            voRetakes.push(...audRes.retakePushback.map((r) => `${path.basename(vp)}: ${r}`));
          }
        }

        return voRetakes;
      };
      let voRetakes = await auditVo();
      const outputId = daySlugFromProxyDir(req.dayProxyDir);
      const mainEpisodeId = `${outputId}__main`;
      const mainEditDir = path.join(editsDayDir, mainEpisodeId);
      fs.mkdirSync(mainEditDir, { recursive: true });

      const compactIndex = Object.values(clipIndex.assets).map((a) => ({
        assetId: a.assetId,
        cleanShots: a.cleanShots.map((cs) => ({
          selectId: cs.selectId,
          shotScale: cs.shotScale,
          dur: Number((cs.cleanOutSec - cs.cleanInSec).toFixed(1)),
          hasTalkingFace: cs.hasTalkingFace,
          description: cs.description,
          keywords: cs.keywords,
        })),
      }));

      const irPrompt = [
        domain === "outdoor" ? "Follow .agents/skills/hrp-hiking-producer/SKILL.md." : `Produce a ${domain} edit using shared/editIrSchema.ts.`,
        "Draft a complete EditScript JSON (irVersion: 1) using ONLY selectIds from INPUT DATA.",
        `episodeId="${mainEpisodeId}", dayFolder="${req.dayProxyDir}", editDir="${mainEditDir}", fps=24, lane="lane_1".`,
        req.outline ? `User outline:\n${req.outline}` : "Build a cohesive 3-scene story arc (hook -> progression -> payoff).",
        "Use the supplied voice recording path as voAssetId on all narrated beats if provided.",
        "Return ONLY valid EditScript JSON.",
      ].join("\n");

      const editScript = req.buckets.narrative ? EditScriptSchema.parse(
        (await runEphemeralAgent({
          provider, signal: jobCtx.signal, prompt: irPrompt, stdinPayload: JSON.stringify({ assets: compactIndex, voPaths }),
        })).parsedJson
      ) : undefined;
      if (editScript) {
        editScript.episodeId = mainEpisodeId;
        editScript.dayFolder = req.dayProxyDir;
        editScript.editDir = mainEditDir;
      }
      const fps = editScript?.fps ?? 24;
      let recipe: ViralReferenceRecipe | undefined;
      if (req.buckets.viralRefs && req.referenceId) {
        const cardPath = path.join(REFERENCES_ROOT, "cards", req.referenceId, "ref.json");
        const card = ReferenceCardSchema.parse(JSON.parse(fs.readFileSync(cardPath, "utf8")));
        if (!card.telemetry.cuts.length) throw new Error("Reference has no measured cuts");
        recipe = {
          refId: req.referenceId, title: card.title, dayFolder: req.dayProxyDir, fps,
          editDir: path.join(editsDayDir, "ref_" + req.referenceId),
          mp3Path: req.scorePath,
          slots: card.telemetry.cuts.map(({ relSec, shotDurSec }, i) => ({
            slotId: String(i), beatFrame: Math.round(relSec * fps),
            durationFrames: Math.max(1, Math.round((relSec + shotDurSec) * fps) - Math.round(relSec * fps)),
          })),
        };
      }
      const checkPlan = () => {
        const plan = editScript ? runPreFlightGate(editScript, clipIndex) : { blockers: [], planLines: [] };
        const refs = recipe ? evaluateReferenceRecipes([recipe], clipIndex) : [];
        return { planLines: plan.planLines, blockers: [...plan.blockers, ...voRetakes,
          ...refs.filter(r => r.badge !== "READY").map(r => r.reason)] };
      };
      let preflight = checkPlan();
      while (preflight.blockers.length) {
        const { blockers } = preflight;
        jobCtx.update({ status: "awaiting_user_input", pct: 52, stage: "Awaiting user input (blocker/retake)" });
        jobCtx.setStageStatus("preflight", "running", `${blockers.length} blocker(s) awaiting user`);

        const resolution = await new Promise<ResumeProduceDayPayload>((resolve, reject) => {
          const abort = () => {
            activePipelines.delete(jobCtx.jobId);
            reject(new Error("Batch cancelled"));
          };
          if (jobCtx.signal.aborted) return abort();
          jobCtx.signal.addEventListener("abort", abort, { once: true });
          activePipelines.set(jobCtx.jobId, {
            jobId: jobCtx.jobId,
            status: "awaiting_user_input",
            blockers,
            voRetakes,
            planLines: preflight.planLines,
            resumeResolver: payload => { jobCtx.signal.removeEventListener("abort", abort); resolve(payload); },
          });
          sseBus.broadcast("pipeline_paused", {
            jobId: jobCtx.jobId,
            blockers,
            voRetakes,
            planLines: preflight.planLines,
          });
        });

        if (resolution.action === "retry_with_inputs") {
          if (resolution.voPaths) voPaths = resolution.voPaths;
          if (resolution.scorePath && editScript) editScript.audioDesign.scorePath = resolution.scorePath;
          if (resolution.scorePath && recipe) recipe.mp3Path = resolution.scorePath;
          voRetakes = await auditVo();
          preflight = checkPlan();
        }
        jobCtx.update({ status: "running", pct: 55, stage: "Resuming pipeline" });
        if (resolution.action === "proceed_anyway") {
          voPaths = voPaths.filter(p => fs.existsSync(p));
          break;
        }
      }
      jobCtx.setStageStatus("preflight", "done", preflight.blockers.length ? "User override" : "Pre-Flight passed");

      // Stage 4: Polish VOs + Compile + Batch Fast-Render
      jobCtx.setStageStatus("compile", "running", "Polishing VOs & compiling projects");
      jobCtx.update({ pct: 62, stage: "Stage 4: Compile & Fast-Render" });

      const polishedVos: string[] = [];
      for (const vp of voPaths) {
        const pRes = await runPythonJob<{ outputPath: string }>({
          script: "vo_polisher.py",
          subcommand: "polish",
          args: { inputPath: vp },
          jobType: "vo-polish",
          projectId: dayName,
          signal: jobCtx.signal,
          suppressBroadcast: true,
        });
        polishedVos.push(pRes.outputPath);
      }
      if (editScript && polishedVos.length && !editScript.scenes.some(s => s.beats.some(b => b.voAssetId))) {
        throw new Error("The generated script omitted the supplied voiceover. Retry with VO beats in the outline.");
      }
      if (editScript && polishedVos.length > 0) {
        editScript.voVariants = polishedVos;
        for (const sc of editScript.scenes) {
          for (const b of sc.beats) {
            if (b.voAssetId) b.voAssetId = polishedVos[0];
          }
        }
      }

      const compiledProjects: Array<{ projectId: string; projectJsonPath: string; bucket: string }> = [];
      const save = (project: ProjectDocument, bucket: string) => {
        project.meta.domain = domain;
        jobCtx.signal.throwIfAborted();
        if (fs.existsSync(path.join(project.meta.editDir, "project.json"))) {
          project.projectId += "__" + jobCtx.jobId;
          project.meta.editDir = path.join(editsDayDir, project.projectId);
        }
        fs.mkdirSync(project.meta.editDir, { recursive: true });
        const projectJsonPath = path.join(project.meta.editDir, "project.json");
        fs.writeFileSync(projectJsonPath, JSON.stringify(project, null, 2), { flag: "wx" });
        compiledProjects.push({ projectId: project.projectId, projectJsonPath, bucket });
      };
      if (editScript) {
        const main = compileNarrativeEdit(editScript, clipIndex).project;
        save(main, "narrative");
        fs.writeFileSync(path.join(main.meta.editDir, "edit.ir.json"), JSON.stringify({
          ...editScript, episodeId: main.projectId, editDir: main.meta.editDir,
        }, null, 2));
        if (polishedVos.length > 1) {
          for (const v of compileVoPermutations(editScript, polishedVos, clipIndex)) save(v.project, "vo_variant");
        }
      }
      if (req.buckets.yaps) {
        for (const y of compileYapTrialReels(req.dayProxyDir, editsDayDir, clipIndex, fps)) save(y.project, "yap");
      }
      if (recipe && evaluateReferenceRecipes([recipe], clipIndex)[0].badge === "READY") {
        const { project } = compileImpactBeatTemplate(recipe, clipIndex);
        project.references.pinnedRefIds = [recipe.refId];
        project.projectId = daySlugFromProxyDir(req.dayProxyDir) + "__" + project.projectId;
        save(project, "reference");
      }
      if (!compiledProjects.length) throw new Error("No eligible cuts for the selected outputs");
      const renderedOutputs: Array<{ projectId: string; outputPath: string; bucket: string }> = [];
      for (const [i, cp] of compiledProjects.entries()) {
        jobCtx.signal.throwIfAborted();
        jobCtx.update({ pct: 62 + Math.round(24 * i / compiledProjects.length), stage: `Rendering ${i+1}/${compiledProjects.length} · ${cp.bucket}` });
        const doc = JSON.parse(fs.readFileSync(cp.projectJsonPath, "utf-8"));
        const ren = await renderProjectVideo({
          project: doc,
          projectJsonPath: cp.projectJsonPath,
          mode: "proxy",
          dualStemTrendingExport: cp.bucket === "reference" || editScript?.audioDesign.dualStemTrendingExport,
        });
        if (ren.outputPath) {
          renderedOutputs.push({ projectId: cp.projectId, outputPath: ren.outputPath, bucket: cp.bucket });
        }
      }
      jobCtx.setStageStatus("compile", "done", `Compiled & rendered ${renderedOutputs.length} proxy MP4(s)`);

      // Stage 5: Ephemeral Cold-Viewer Audit on primary proxy
      jobCtx.setStageStatus("audit", "running", "Cold-Viewer multimodal audit");
      jobCtx.update({ pct: 88, stage: "Stage 5: Cold-Viewer Audit" });
      if (renderedOutputs[0]) {
        const audit = await runEphemeralAgent({
          provider,
          signal: jobCtx.signal,
          prompt: `Follow .agents/skills/audit-proxy/SKILL.md. Inspect ${renderedOutputs[0].outputPath} and report any hard craft issues in concise JSON { "status": "PASS"|"FIX", "issues": [] }.`,
        });
        fs.writeFileSync(path.join(path.dirname(compiledProjects[0].projectJsonPath), "proxy-audit.json"), JSON.stringify(audit.parsedJson, null, 2));
      }
      jobCtx.setStageStatus("audit", "done", "Audit complete");

      activePipelines.set(jobCtx.jobId, {
        jobId: jobCtx.jobId,
        status: "done",
        blockers: [],
        voRetakes: [],
        planLines: preflight.planLines,
      });

      return {
        ok: true,
        dayFolder: req.dayProxyDir,
        renderedOutputs,
      };
    },
  });

  return job;
}

export async function runAutoFixMarkups(
  projectId: string,
  provider: AgentProviderPref = "auto"
): Promise<{ ok: boolean; resolvedCount: number; outputPath?: string; lintStatus: string }> {
  const doc = await projectStore.getProject(projectId);
  if (!doc) throw new Error(`Project not found: ${projectId}`);
  const projectJsonPath = await projectStore.getProjectJsonPath(projectId);
  const editDir = path.dirname(projectJsonPath);
  const editIrPath = path.join(editDir, "edit.ir.json");
  const packet = buildHumanMarkupPacket(doc);

  if (packet.annotations.length === 0) {
    return { ok: true, resolvedCount: 0, lintStatus: "PASS" };
  }

  const prompt = [
    "Resolve the open TimelineAnnotation markups in INPUT DATA.",
    "Preserve all humanLockedIds verbatim.",
    "Return ONLY valid JSON: { \"fixes\": [{ \"annotationId\": string, \"ops\": StudioOp[] }] } (using update_item, trim_item, move_item, or delete_item).",
  ].join("\n");

  const agentRes = await runEphemeralAgent({
    provider,
    prompt,
    stdinPayload: JSON.stringify({
      packet,
      timeline: doc.tracks.flatMap(t => t.items.map(item => ({
        id: item.id, trackId: item.trackId, type: item.type, startFrame: item.startFrame,
        durationInFrames: item.durationInFrames, label: item.label,
        trimBeforeFrames: "trimBeforeFrames" in item ? item.trimBeforeFrames : undefined,
      }))),
      hasEditIr: fs.existsSync(editIrPath),
    }),
  });

  const parsed = agentRes.parsedJson as { fixes?: { annotationId: string; ops: unknown[] }[] };
  if (!Array.isArray(parsed?.fixes)) throw new Error("No markup fixes returned");
  const resolved = new Set<string>();
  const ops = parsed.fixes.flatMap(fix => {
    if (!packet.annotations.some(a => a.annotationId === fix.annotationId) || !fix.ops?.length) {
      throw new Error("Invalid markup target or empty edit");
    }
    resolved.add(fix.annotationId);
    return fix.ops.map(raw => {
      const op = StudioOpSchema.parse(raw);
      if (!["update_item", "trim_item", "move_item", "delete_item"].includes(op.op)) {
        throw new Error("Unsupported markup operation");
      }
      return op;
    });
  });
  if (!ops.length) throw new Error("No actionable fixes returned");
  const result = await projectStore.applyOperations(projectId, {
    actor: "agent", ops, baseRevision: doc.revision, resolveMarkupIds: [...resolved],
    summary: `Auto-fixed ${resolved.size} timeline markup(s)`,
  });
  if (!result.ok) throw new Error(result.error ?? "Could not apply fixes");

  const updatedDoc = (await projectStore.getProject(projectId))!;
  const ren = await renderProjectVideo({
    project: updatedDoc,
    projectJsonPath,
    mode: "proxy",
  });

  return {
    ok: true,
    resolvedCount: resolved.size,
    outputPath: ren.outputPath,
    lintStatus: lintProject(updatedDoc).status,
  };
}
