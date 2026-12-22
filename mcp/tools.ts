import { zodToJsonSchema } from "zod-to-json-schema";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  EditorialReviewNoteSchema,
  SpeedRampKeyframeSchema,
  StudioOpSchema,
  SubtitleStyleSchema,
  SubtitleWordSchema,
  TransitionSpecSchema,
  type AudioClipItem,
  type DepthTitleItem,
  type EditorialReviewNote,
  type GpxStats,
  type GraphicClipItem,
  type MediaAsset,
  type ProjectDocument,
  type StudioOp,
  type SubtitlePhraseItem,
  type VideoClipItem,
} from "../shared/schema";
import { ReferenceCardSchema, ReferenceIndexSchema } from "../shared/refSchema";
import { DayClipIndexSchema } from "../shared/clipIndexSchema";
import { DayAuditSchema } from "../shared/dayAuditSchema";
import { appendTokenLedgerEntry, dayAuditPathFor, writeDayAudit } from "../server/dayAuditStore";
import { EditScriptSchema } from "../shared/editIrSchema";
import { buildHumanMarkupPacket } from "../server/markupResolver";
import { runPreFlightGate } from "../server/compiler/preFlightGate";
import {
  compileNarrativeEdit,
  compileVoPermutations,
  mergeClipIndices,
} from "../server/compiler/narrativeCompiler";
import { compileYapTrialReels } from "../server/compiler/yapMinerCompiler";
import { formatTimecode, secToFrames } from "../shared/frameMath";
import { RAW_DRIVE_LABEL } from "../server/config";
import { readActiveSession } from "../server/routes/sessionRoutes";
import {
  ProjectStore,
  REFERENCES_ROOT,
  isRawDriveMounted,
} from "../server/projectStore";
import { runPythonJob } from "../server/pythonBridge";
import {
  buildRenderStages,
  canUseFastVideoToolboxPath,
  renderProjectVideo,
} from "../server/remotionRenderer";
import { jobManager } from "../server/jobManager";

export interface ToolExecutionContext {
  store: ProjectStore;
}

export interface StudioToolDef<TShape extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  inputShape: TShape;
  execute: (
    args: z.infer<z.ZodObject<TShape>>,
    ctx: ToolExecutionContext
  ) => Promise<unknown>;
}

const SEVEN_LENS_RUBRIC = {
  instruction:
    "Before critiquing, visually inspect audit_seams.jpg and audit_storyboard.jpg via read_file. Skip generic praise. Evaluate the cut across all 7 Senior Editor Lenses and publish discrete, actionable EditorialReviewNote cards via studio_publish_review_notes (with proposedOps where deterministic):",
  lenses: [
    {
      lens: "hook_and_segue",
      focus:
        "0:00–0:15: Does the live opener earn curiosity immediately, and does the bridge from live trail audio into music + VO breathe naturally (J/L overlap, room-tone continuity, segue sentence) instead of hard-dropping into an essay?",
    },
    {
      lens: "show_dont_tell",
      focus:
        "Redundant double-explanations where VO narrates the literal action an adjacent live clip or visual already makes obvious, or heavy-handed thesis lines that should be cut so the moment lands on its own.",
    },
    {
      lens: "pacing_and_rhythm",
      focus:
        "Where visual energy stalls (>5.5s static B-roll flatlines), and conversely where a human reaction, joke, or photo beat is cut too tightly with zero breathing room.",
    },
    {
      lens: "visual_continuity",
      focus:
        "Harsh exposure/cloud jumps across seams (audit_seams.jpg), out-of-chronology scenery reversals, horizon jump cuts, or kinetic action seams begging for whip_pan / camera_grab_whip / luma_mist_fade.",
    },
    {
      lens: "unused_bin_swap",
      focus:
        "Specific unplaced clips or 48MP stills from SHOT_LOG.md carrying stronger personality, facial reaction, or narrative payoff than generic B-roll filler currently on V1/V2.",
    },
    {
      lens: "audio_and_foley",
      focus:
        "Clipped word tails (<80ms), awkward breath pauses (>0.48s), missing tactile foley (shutter click, wind swell, footsteps), or music ducking/entry mistiming.",
    },
    {
      lens: "graphics_and_retention",
      focus:
        "High-leverage placements for a depth-masked location/day title, multi-photo bento collage, or GPX elevation progress anchor to re-engage the eye mid-video without clutter.",
    },
  ],
};

function findAssetByIdOrFilename(
  doc: ProjectDocument,
  ref: string
): MediaAsset | undefined {
  if (doc.assets[ref]) return doc.assets[ref];
  const lower = ref.toLowerCase();
  return Object.values(doc.assets).find(
    (a) =>
      a.filename.toLowerCase() === lower ||
      path.basename(a.proxyPath).toLowerCase() === lower ||
      (a.masterPath && path.basename(a.masterPath).toLowerCase() === lower)
  );
}

function findItemById(doc: ProjectDocument, itemId: string) {
  for (const track of doc.tracks) {
    const item = track.items.find((i) => i.id === itemId);
    if (item) return { track, item };
  }
  return null;
}

function defineTool<TShape extends z.ZodRawShape>(
  def: StudioToolDef<TShape>
): StudioToolDef<TShape> {
  return def;
}

export const STUDIO_TOOLS: StudioToolDef<any>[] = [
  // 2. studio_create_or_load_project
  defineTool({
    name: "studio_create_or_load_project",
    description:
      "Creates a new episode project.json (auto-ingesting SHOT_LOG.md, _audit/manifest.json, photos, and GPX stats via day_ingest.py) or loads an existing episode.",
    inputShape: {
      dayFolder: z.string().min(1).describe("e.g. 'day-04-oct-08'"),
      slug: z.string().min(1).describe("Episode folder slug, e.g. '01-day4-main'"),
      title: z.string().optional().describe("Human-readable episode title"),
      fps: z.union([z.literal(24), z.literal(30)]).optional(),
      reingest: z
        .boolean()
        .optional()
        .describe("Force re-running day_ingest.py even if project already exists"),
    },
    execute: async (args, { store }) => {
      const { project, created, projectJsonPath } = await store.createOrLoadProject({
        dayFolder: args.dayFolder,
        slug: args.slug,
        title: args.title,
        fps: args.fps,
      });

      let finalProject = project;
      let ingestSummary: Record<string, unknown> | undefined;

      if (created || args.reingest || Object.keys(project.assets).length === 0) {
        const ingestRes = await runPythonJob<{
          rawDayFolder?: string;
          gpxStats?: GpxStats;
          assets?: Record<string, MediaAsset>;
          summary?: Record<string, unknown>;
        }>({
          script: "day_ingest.py",
          subcommand: "ingest",
          args: {
            dayFolder: project.meta.dayFolder,
            rawDayFolder: project.meta.rawDayFolder,
            fps: project.meta.fps,
          },
          jobType: "ingest-day",
          projectId: project.projectId,
        });

        finalProject = await store.mergeDayIngest(
          project.projectId,
          {
            rawDayFolder: ingestRes.rawDayFolder,
            gpxStats: ingestRes.gpxStats,
            assets: ingestRes.assets,
          },
          "agent"
        );
        ingestSummary = ingestRes.summary;
      }

      const assetsArr = Object.values(finalProject.assets);
      return {
        created,
        projectId: finalProject.projectId,
        projectJsonPath,
        revision: finalProject.revision,
        meta: finalProject.meta,
        assetCounts: {
          total: assetsArr.length,
          video: assetsArr.filter((a) => a.kind === "video").length,
          photo: assetsArr.filter((a) => a.kind === "photo").length,
          audio: assetsArr.filter(
            (a) => a.kind === "vo" || a.kind === "music" || a.kind === "sfx"
          ).length,
          heroClips: assetsArr.filter((a) => a.shotLog?.heroRank != null).length,
          skipped: assetsArr.filter((a) => a.shotLog?.skipFlag).length,
        },
        ingestSummary,
      };
    },
  }),

  // 7. studio_bake_speed_ramp
  defineTool({
    name: "studio_bake_speed_ramp",
    description:
      "Attaches speed-ramp keyframes to a video clip and bakes a smooth frame-blended H.264 clip via conform_engine.py bake-ramp.",
    inputShape: {
      projectId: z.string().min(1),
      itemId: z.string().min(1),
      speedRamps: z.array(SpeedRampKeyframeSchema).min(2),
      force: z.boolean().optional(),
    },
    execute: async (args, { store }) => {
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);
      const loc = findItemById(doc, args.itemId);
      if (!loc || loc.item.type !== "video") {
        throw new Error(`Video clip not found: ${args.itemId}`);
      }
      const clip = loc.item as VideoClipItem;
      const asset = doc.assets[clip.assetId];
      if (!asset) throw new Error(`Asset not found: ${clip.assetId}`);

      const sourcePath =
        asset.masterPath && fs.existsSync(asset.masterPath)
          ? asset.masterPath
          : asset.proxyPath;

      const bakeRes = await runPythonJob<{
        bakedRampPath?: string;
        outputPath?: string;
      }>({
        script: "conform_engine.py",
        subcommand: "bake-ramp",
        args: {
          sourcePath,
          speedRamps: args.speedRamps,
          fps: doc.meta.fps,
          trimBeforeFrames: clip.trimBeforeFrames,
          durationInFrames: clip.durationInFrames,
          force: Boolean(args.force),
        },
        jobType: "bake-ramp",
        projectId: doc.projectId,
      });

      const bakedRampPath = bakeRes.bakedRampPath ?? bakeRes.outputPath;
      const res = await store.applyOperations(doc.projectId, {
        actor: "agent",
        ops: [
          {
            op: "update_item",
            itemId: clip.id,
            patch: {
              speedRamps: args.speedRamps,
              ...(bakedRampPath ? { bakedRampPath } : {}),
            },
          },
        ],
        summary: `Baked speed ramp on ${clip.id}`,
      });

      return {
        ok: res.ok,
        revision: res.revision,
        bakedRampPath,
        bakeResult: bakeRes,
      };
    },
  }),

  // 8. studio_ingest_and_sync_audio
  defineTool({
    name: "studio_ingest_and_sync_audio",
    description:
      "Extracts & cleans 48 kHz live trail audio (from full-res raw drive master first, proxy fallback) or imports a VO .wav, generates peaks.json, and optionally transcribes word-level timestamps via mlx_whisper.",
    inputShape: {
      projectId: z.string().min(1),
      assetId: z
        .string()
        .optional()
        .describe("Asset ID or filename (e.g. 'vid_IMG_6629' or 'IMG_6629.MOV')"),
      sourcePath: z
        .string()
        .optional()
        .describe("Optional absolute path to an external VO .wav/.m4a file"),
      dspProfile: z
        .enum(["live_trail_48k", "voiceover_clean", "music_rhodes_bed", "raw_sfx"])
        .optional(),
      transcribe: z
        .boolean()
        .optional()
        .describe("Run mlx_whisper word transcription after stem DSP (default true)"),
      force: z.boolean().optional(),
    },
    execute: async (args, { store }) => {
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);

      let asset: MediaAsset | undefined;
      if (args.assetId) {
        asset = findAssetByIdOrFilename(doc, args.assetId);
      }

      if (!asset && args.sourcePath) {
        const filename = path.basename(args.sourcePath);
        const newId = `vo_${path.basename(filename, path.extname(filename)).replace(/[^a-zA-Z0-9_-]/g, "_")}`;
        asset = {
          id: newId,
          kind: "vo",
          filename,
          proxyPath: args.sourcePath,
          masterPath: args.sourcePath,
          durationFrames: doc.meta.fps * 10,
          width: 0,
          height: 0,
        };
      }

      if (!asset) {
        throw new Error(
          `Asset not found for assetId=${args.assetId ?? ""} sourcePath=${args.sourcePath ?? ""}`
        );
      }

      const dspProfile =
        args.dspProfile ??
        (asset.kind === "vo" ? "voiceover_clean" : "live_trail_48k");

      const stemRes = await runPythonJob<{
        cleanedStemWav?: string;
        peaksJson?: string;
        durationSec?: number;
        isMasterAudio?: boolean;
      }>({
        script: "audio_engine.py",
        subcommand: "prepare-stem",
        args: {
          masterPath: asset.masterPath,
          proxyPath: asset.proxyPath,
          rawDayFolder: doc.meta.rawDayFolder,
          filename: asset.filename,
          dspProfile,
          force: Boolean(args.force),
        },
        jobType: "prepare-stem",
        projectId: doc.projectId,
      });

      let whisperRes:
        | {
            whisperWordsJson?: string;
            words?: unknown[];
            phrases?: SubtitlePhraseItem[];
          }
        | undefined;

      const shouldTranscribe =
        args.transcribe !== false &&
        (asset.kind === "vo" || asset.shotLog?.hasVerifiedSpeech !== false);

      if (shouldTranscribe && stemRes.cleanedStemWav) {
        whisperRes = await runPythonJob<{
          whisperWordsJson?: string;
          words?: unknown[];
          phrases?: SubtitlePhraseItem[];
        }>({
          script: "audio_engine.py",
          subcommand: "transcribe-words",
          args: {
            audioPath: stemRes.cleanedStemWav,
            fps: doc.meta.fps,
            maxWordsPerPhrase: doc.subtitleStyle.maxWordsPerPhrase,
            force: Boolean(args.force),
          },
          jobType: "transcribe-words",
          projectId: doc.projectId,
        });
      }

      const updatedAsset: MediaAsset = {
        ...asset,
        ...(stemRes.durationSec && asset.kind === "vo"
          ? { durationFrames: secToFrames(stemRes.durationSec, doc.meta.fps) }
          : {}),
        cache: {
          ...(asset.cache ?? {}),
          ...(stemRes.cleanedStemWav ? { cleanedStemWav: stemRes.cleanedStemWav } : {}),
          ...(stemRes.peaksJson ? { peaksJson: stemRes.peaksJson } : {}),
          ...(whisperRes?.whisperWordsJson
            ? { whisperWordsJson: whisperRes.whisperWordsJson }
            : {}),
        },
      };

      const opRes = await store.applyOperations(doc.projectId, {
        actor: "agent",
        ops: [{ op: "upsert_asset", asset: updatedAsset }],
        summary: `Prepared ${dspProfile} stem for ${asset.filename}`,
      });

      return {
        ok: opRes.ok,
        revision: opRes.revision,
        assetId: updatedAsset.id,
        filename: updatedAsset.filename,
        isMasterAudio: stemRes.isMasterAudio,
        cleanedStemWav: stemRes.cleanedStemWav,
        peaksJson: stemRes.peaksJson,
        whisperWordsJson: whisperRes?.whisperWordsJson,
        wordCount: whisperRes?.words?.length ?? 0,
      };
    },
  }),

  // 9. studio_generate_subtitles
  defineTool({
    name: "studio_generate_subtitles",
    description:
      "Generates or replaces S1_SUBS word-highlighted subtitle phrases from verified-speech A1_LIVE / A2_VO clips (or explicit phrases), and optionally updates global subtitleStyle.",
    inputShape: {
      projectId: z.string().min(1),
      rangeStartFrame: z.number().int().nonnegative().optional(),
      rangeEndFrame: z.number().int().nonnegative().optional(),
      stylePatch: SubtitleStyleSchema.partial().optional(),
      audioClipIds: z.array(z.string()).optional(),
    },
    execute: async (args, { store }) => {
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);

      const ops: StudioOp[] = [];
      if (args.stylePatch) {
        ops.push({ op: "set_subtitle_style", patch: args.stylePatch });
      }

      const speechTracks = doc.tracks.filter(
        (t) => t.id === "A1_LIVE" || t.id === "A2_VO"
      );
      const audioClips = speechTracks
        .flatMap((t) => t.items)
        .filter((i): i is Extract<typeof i, { type: "audio" }> => i.type === "audio")
        .filter((clip) => {
          if (args.audioClipIds && !args.audioClipIds.includes(clip.id)) return false;
          if (args.rangeStartFrame !== undefined && clip.startFrame + clip.durationInFrames <= args.rangeStartFrame) {
            return false;
          }
          if (args.rangeEndFrame !== undefined && clip.startFrame >= args.rangeEndFrame) {
            return false;
          }
          const asset = doc.assets[clip.assetId];
          if (!asset) return false;
          // Guard: never subtitle Whisper-hallucinated wind-only clips
          if (asset.shotLog && !asset.shotLog.hasVerifiedSpeech) return false;
          return true;
        });

      const allPhrases: SubtitlePhraseItem[] = [];
      const fps = doc.meta.fps;

      for (const clip of audioClips) {
        const asset = doc.assets[clip.assetId];
        if (!asset) continue;

        let audioPath = asset.cache?.cleanedStemWav;
        if (!audioPath || !fs.existsSync(audioPath)) {
          const stemRes = await runPythonJob<{ cleanedStemWav?: string }>({
            script: "audio_engine.py",
            subcommand: "prepare-stem",
            args: {
              masterPath: asset.masterPath,
              proxyPath: asset.proxyPath,
              rawDayFolder: doc.meta.rawDayFolder,
              filename: asset.filename,
              dspProfile: clip.dspProfile,
            },
            jobType: "prepare-stem",
            projectId: doc.projectId,
          });
          audioPath = stemRes.cleanedStemWav;
        }
        if (!audioPath) continue;

        const trRes = await runPythonJob<{
          phrases?: SubtitlePhraseItem[];
        }>({
          script: "audio_engine.py",
          subcommand: "transcribe-words",
          args: {
            audioPath,
            fps,
            timelineOffsetFrames: clip.startFrame - clip.trimBeforeFrames,
            sourceAudioClipId: clip.id,
            maxWordsPerPhrase: doc.subtitleStyle.maxWordsPerPhrase,
          },
          jobType: "transcribe-words",
          projectId: doc.projectId,
        });

        const clipEnd = clip.startFrame + clip.durationInFrames;
        for (const p of trRes.phrases ?? []) {
          // Keep phrases falling inside this clip's active timeline window
          if (p.startFrame + p.durationInFrames <= clip.startFrame || p.startFrame >= clipEnd) {
            continue;
          }
          allPhrases.push({
            ...p,
            trackId: "S1_SUBS",
            sourceAudioClipId: clip.id,
          });
        }
      }

      if (allPhrases.length > 0 || !args.stylePatch) {
        ops.push({
          op: "replace_subtitles",
          items: allPhrases,
          rangeStartFrame: args.rangeStartFrame,
          rangeEndFrame: args.rangeEndFrame,
        });
      }

      if (ops.length === 0) {
        return { ok: true, revision: doc.revision, phraseCount: 0 };
      }

      const res = await store.applyOperations(doc.projectId, {
        actor: "agent",
        ops,
        summary: `Generated ${allPhrases.length} subtitle phrases`,
      });
      return {
        ok: res.ok,
        revision: res.revision,
        phraseCount: allPhrases.length,
        summary: res.summary,
      };
    },
  }),

  // 11. studio_generate_depth_mask
  defineTool({
    name: "studio_generate_depth_mask",
    description:
      "Runs local Apple Silicon MPS mask_engine.py (depth-still, depth-video, sam2-video, or cutout-still) and attaches the cached grayscale matte path to the asset.",
    inputShape: {
      projectId: z.string().min(1),
      assetId: z
        .string()
        .min(1)
        .describe("Asset ID or filename (e.g. 'pho_IMG_6667' or 'IMG_6667.JPG')"),
      mode: z.enum(["depth-still", "depth-video", "sam2-video", "cutout-still"]),
      modelVariant: z.enum(["small", "base", "large"]).optional(),
      trimBeforeFrames: z.number().int().nonnegative().optional(),
      durationInFrames: z.number().int().positive().optional(),
      points: z
        .array(
          z.object({
            x: z.number().min(0).max(1),
            y: z.number().min(0).max(1),
            label: z.union([z.literal(0), z.literal(1)]),
          })
        )
        .optional(),
      force: z.boolean().optional(),
      async: z
        .boolean()
        .optional()
        .default(true)
        .describe("Run asynchronously in background job manager (default true) so chat isn't blocked"),
    },
    execute: async (args, { store }) => {
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);
      const asset = findAssetByIdOrFilename(doc, args.assetId);
      if (!asset) throw new Error(`Asset not found: ${args.assetId}`);

      const sourcePath =
        asset.masterPath && fs.existsSync(asset.masterPath)
          ? asset.masterPath
          : asset.proxyPath;

      const { job, promise } = jobManager.enqueueJob({
        projectId: doc.projectId,
        jobType: "generate-mask",
        label: `Depth Mask (${args.mode}) · ${asset.filename}`,
        engine: "Apple Silicon MPS",
        stages: [
          { id: "infer", label: `MPS ${args.mode}`, status: "pending" },
          { id: "attach", label: "Attach Matte to Project", status: "pending" },
        ],
        runner: async (jobCtx) => {
          jobCtx.setStageStatus("infer", "running", asset.filename);
          const maskRes = await runPythonJob<{
            maskPath?: string;
            depthMattePath?: string;
            sam2MattePath?: string;
            cutoutPath?: string;
            outputPath?: string;
          }>({
            script: "mask_engine.py",
            subcommand: args.mode,
            args: {
              sourcePath,
              modelVariant: args.modelVariant ?? "small",
              fps: doc.meta.fps,
              trimBeforeFrames: args.trimBeforeFrames ?? 0,
              durationInFrames:
                args.durationInFrames ?? Math.min(asset.durationFrames || 96, 120),
              ...(args.points ? { points: args.points } : {}),
              force: Boolean(args.force),
            },
            jobType: "generate-mask",
            projectId: doc.projectId,
            signal: jobCtx.signal,
            suppressBroadcast: true,
            onPid: (pid) => jobCtx.registerPid(pid),
            onProgress: (ev) => {
              jobCtx.setStageStatus("infer", "running", ev.stage);
              jobCtx.update({ pct: Math.round(ev.pct * 0.9), stage: ev.stage });
            },
          });
          jobCtx.setStageStatus("infer", "done");

          jobCtx.setStageStatus("attach", "running");
          const mattePath =
            maskRes.depthMattePath ??
            maskRes.sam2MattePath ??
            maskRes.maskPath ??
            maskRes.cutoutPath ??
            maskRes.outputPath;

          const latest = (await store.getProject(doc.projectId)) ?? doc;
          const latestAsset = latest.assets[asset.id] ?? asset;
          const updatedAsset: MediaAsset = {
            ...latestAsset,
            cache: {
              ...(latestAsset.cache ?? {}),
              ...(args.mode === "sam2-video"
                ? { sam2MattePath: mattePath }
                : { depthMattePath: mattePath }),
            },
          };

          const res = await store.applyOperations(doc.projectId, {
            actor: "agent",
            ops: [{ op: "upsert_asset", asset: updatedAsset }],
            summary: `Generated ${args.mode} mask for ${asset.filename}`,
          });
          jobCtx.setStageStatus("attach", "done");

          return {
            ok: res.ok,
            revision: res.revision,
            assetId: asset.id,
            mode: args.mode,
            mattePath,
            outputPath: mattePath,
            maskResult: maskRes,
          };
        },
      });

      if (args.async !== false) {
        return {
          jobId: job.jobId,
          status: job.status,
          engine: job.engine,
          projectId: doc.projectId,
          message: "Depth mask job queued in background. Poll studio_get_job_status(jobId) to check progress.",
        };
      }
      return promise;
    },
  }),

  // 14. studio_list_references
  defineTool({
    name: "studio_list_references",
    description:
      "Queries the canonical Reference Vault (media/video/references/index.json) by tag or text query.",
    inputShape: {
      tag: z.string().optional(),
      query: z.string().optional(),
    },
    execute: async (args) => {
      const indexPath = path.join(REFERENCES_ROOT, "index.json");
      if (!fs.existsSync(indexPath)) {
        return { count: 0, cards: [] };
      }
      const raw = await fs.promises.readFile(indexPath, "utf8");
      const parsed = ReferenceIndexSchema.parse(JSON.parse(raw));
      let cards = parsed.cards;
      if (args.tag) {
        cards = cards.filter((c) => c.tags.includes(args.tag as any));
      }
      if (args.query) {
        const q = args.query.toLowerCase();
        cards = cards.filter(
          (c) =>
            c.title.toLowerCase().includes(q) ||
            c.humanNote.toLowerCase().includes(q) ||
            (c.creator ?? "").toLowerCase().includes(q)
        );
      }
      return { count: cards.length, cards };
    },
  }),

  // 15. studio_get_reference_detail
  defineTool({
    name: "studio_get_reference_detail",
    description:
      "Returns full ref.json telemetry (cut cadence, voice/music overlap, transcript, palette) + filmstripPath for visual inspection via read_file.",
    inputShape: {
      refId: z.string().min(1),
    },
    execute: async (args) => {
      const cardPath = path.join(REFERENCES_ROOT, "cards", args.refId, "ref.json");
      if (!fs.existsSync(cardPath)) {
        throw new Error(`Reference card not found: ${args.refId}`);
      }
      const raw = await fs.promises.readFile(cardPath, "utf8");
      const card = ReferenceCardSchema.parse(JSON.parse(raw));
      return { card, filmstripPath: card.files.filmstripPath };
    },
  }),

  // 16. studio_prepare_editorial_audit
  defineTool({
    name: "studio_prepare_editorial_audit",
    description:
      "Runs editorial_audit.py on the active project revision and returns the Senior Editor Audit Packet (interleaved LIVE/VO script, seam continuity/chronology/word-clip flags, unused SHOT_LOG.md hero selects, audit_seams.jpg & audit_storyboard.jpg paths) plus the binding 7-Lens Senior Editor Rubric.",
    inputShape: {
      projectId: z.string().min(1),
    },
    execute: async (args, { store }) => {
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);
      const projectJsonPath = await store.getProjectJsonPath(doc.projectId);

      const packet = await runPythonJob<Record<string, unknown>>({
        script: "editorial_audit.py",
        subcommand: "prepare",
        args: { projectPath: projectJsonPath },
        jobType: "editorial-audit",
        projectId: doc.projectId,
      });

      const auditReportPath =
        (packet.auditReportPath as string | undefined) ??
        (packet.packetPath as string | undefined);

      if (auditReportPath) {
        await store.applyOperations(doc.projectId, {
          actor: "agent",
          ops: [
            {
              op: "publish_review_notes",
              notes: doc.editorialReview.notes,
              mode: "replace",
              lastAuditedRevision: doc.revision,
              lastAuditPacketPath: auditReportPath,
            },
          ],
          summary: `Prepared editorial audit packet for rev ${doc.revision}`,
        });
      }

      return {
        projectId: doc.projectId,
        revision: doc.revision,
        editorialBrief: doc.editorialReview.brief,
        rubric: SEVEN_LENS_RUBRIC,
        packet,
      };
    },
  }),

  // 17. studio_publish_review_notes
  defineTool({
    name: "studio_publish_review_notes",
    description:
      "Publishes structured, timecode-anchored EditorialReviewNote cards (with optional 1-click proposedOps) into project.editorialReview.notes, lighting up timeline markers via SSE.",
    inputShape: {
      projectId: z.string().min(1),
      notes: z.array(EditorialReviewNoteSchema),
      mode: z.enum(["replace", "append", "merge"]).optional(),
    },
    execute: async (args, { store }) => {
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);

      const normalizedNotes: EditorialReviewNote[] = args.notes.map((n, idx) => ({
        ...n,
        id: n.id || `note-${String(idx + 1).padStart(2, "0")}`,
        createdAtRevision: n.createdAtRevision || doc.revision,
        status: n.status || "open",
      }));

      const res = await store.applyOperations(doc.projectId, {
        actor: "agent",
        ops: [
          {
            op: "publish_review_notes",
            notes: normalizedNotes,
            mode: args.mode ?? "replace",
            lastAuditedRevision: doc.revision,
          },
        ],
        summary: `Published ${normalizedNotes.length} senior editor review notes`,
      });

      return {
        ok: res.ok,
        revision: res.revision,
        noteCount: normalizedNotes.length,
        summary: res.summary,
      };
    },
  }),

  // 19. studio_render_video
  defineTool({
    name: "studio_render_video",
    description:
      "Renders proxy MP4, range-scoped preview_slice (startSec..endSec), cover_png (1080x1920 + 1080x1440 PNGs), or 1080x1920 full-res raw-drive master MP4 with Rec.709 VUI tags & audit strips. Runs asynchronously by default (returns jobId immediately) using VideoToolbox GPU fast-path for straight-cut timelines or Remotion Chrome for WebGL/React overlays.",
    inputShape: {
      projectId: z.string().min(1),
      mode: z.enum(["proxy", "preview_slice", "master", "cover_png"]),
      startSec: z.number().nonnegative().optional(),
      endSec: z.number().positive().optional(),
      outputName: z.string().optional(),
      allowProxyFallback: z.boolean().optional(),
      forceRebundle: z.boolean().optional(),
      forceRemotion: z.boolean().optional(),
      dualStemTrendingExport: z.boolean().optional().default(false),
      async: z
        .boolean()
        .optional()
        .default(true)
        .describe("Run asynchronously in background job manager (default true) so chat isn't blocked"),
    },
    execute: async (args, { store }) => {
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);
      const projectJsonPath = await store.getProjectJsonPath(doc.projectId);

      const useFast = !args.forceRemotion && canUseFastVideoToolboxPath(doc, args.mode);
      const engine = useFast ? "VideoToolbox GPU" : "Remotion Chrome";

      const { job, promise } = jobManager.enqueueJob({
        projectId: doc.projectId,
        jobType: "render-video",
        label: `Render ${args.mode} · ${doc.meta.title || doc.projectId}`,
        engine,
        stages: buildRenderStages(args.mode),
        runner: (jobCtx) =>
          renderProjectVideo({
            project: doc,
            projectJsonPath,
            mode: args.mode,
            startSec: args.startSec,
            endSec: args.endSec,
            outputName: args.outputName,
            allowProxyFallback: args.allowProxyFallback,
            forceRebundle: args.forceRebundle,
            forceRemotion: args.forceRemotion,
            dualStemTrendingExport: args.dualStemTrendingExport,
            jobCtx,
          }),
      });

      if (args.async !== false) {
        return {
          jobId: job.jobId,
          status: job.status,
          engine: job.engine,
          mode: args.mode,
          projectId: doc.projectId,
          message: `Render (${args.mode} via ${engine}) queued in background. Poll studio_get_job_status(jobId) or watch the Activity sidebar.`,
        };
      }
      return promise;
    },
  }),

  // 21. studio_stabilize_clip
  defineTool({
    name: "studio_stabilize_clip",
    description:
      "Runs 2-pass OpenCV optical-flow trajectory stabilization on a V1/V2 video clip window so subtle animated zoom/pan never amplifies handheld shake, and attaches stabilizedPath to the clip.",
    inputShape: {
      projectId: z.string().min(1),
      itemId: z.string().min(1),
      smoothRadius: z.number().int().min(3).max(45).optional(),
      borderZoom: z.number().min(1.02).max(1.18).optional(),
      useMaster: z.boolean().optional(),
      force: z.boolean().optional(),
      async: z
        .boolean()
        .optional()
        .default(true)
        .describe("Run asynchronously in background job manager (default true) so chat isn't blocked"),
    },
    execute: async (args, { store }) => {
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);
      const loc = findItemById(doc, args.itemId);
      if (!loc || loc.item.type !== "video") {
        throw new Error(`Video clip not found: ${args.itemId}`);
      }
      const clip = loc.item as VideoClipItem;
      const asset = doc.assets[clip.assetId];
      if (!asset) throw new Error(`Asset not found: ${clip.assetId}`);

      const sourcePath =
        args.useMaster && asset.masterPath && fs.existsSync(asset.masterPath)
          ? asset.masterPath
          : asset.proxyPath;

      const { job, promise } = jobManager.enqueueJob({
        projectId: doc.projectId,
        jobType: "stabilize",
        label: `Stabilize · ${asset.filename}`,
        engine: "VideoToolbox GPU",
        stages: [
          { id: "analyze", label: "Optical-Flow Stabilize", status: "pending" },
          { id: "attach", label: "Attach Stabilized Clip", status: "pending" },
        ],
        runner: async (jobCtx) => {
          jobCtx.setStageStatus("analyze", "running", asset.filename);
          const stabRes = await runPythonJob<{
            stabilizedPath: string;
            cacheKey: string;
            borderZoom: number;
            smoothRadius: number;
            durationInFrames: number;
            cached: boolean;
          }>({
            script: "conform_engine.py",
            subcommand: "stabilize",
            args: {
              sourcePath,
              fps: doc.meta.fps,
              trimBeforeFrames: clip.trimBeforeFrames,
              durationInFrames: clip.durationInFrames,
              smoothRadius: args.smoothRadius ?? 15,
              borderZoom: args.borderZoom ?? 1.06,
              force: Boolean(args.force),
            },
            jobType: "stabilize",
            projectId: doc.projectId,
            signal: jobCtx.signal,
            suppressBroadcast: true,
            onPid: (pid) => jobCtx.registerPid(pid),
            onProgress: (ev) => {
              jobCtx.setStageStatus("analyze", "running", ev.stage);
              jobCtx.update({ pct: Math.round(ev.pct * 0.9), stage: ev.stage });
            },
          });
          jobCtx.setStageStatus("analyze", "done");

          jobCtx.setStageStatus("attach", "running");
          const res = await store.applyOperations(doc.projectId, {
            actor: "agent",
            ops: [
              {
                op: "update_item",
                itemId: clip.id,
                patch: { stabilizedPath: stabRes.stabilizedPath },
              },
            ],
            summary: `Stabilized ${clip.id} (radius=${stabRes.smoothRadius}, borderZoom=${stabRes.borderZoom})`,
          });
          jobCtx.setStageStatus("attach", "done");

          return {
            ok: res.ok,
            revision: res.revision,
            outputPath: stabRes.stabilizedPath,
            ...stabRes,
          };
        },
      });

      if (args.async !== false) {
        return {
          jobId: job.jobId,
          status: job.status,
          engine: job.engine,
          projectId: doc.projectId,
          message: "Stabilization job queued in background. Poll studio_get_job_status(jobId) to check completion.",
        };
      }
      return promise;
    },
  }),

  // 22. studio_detect_beats
  defineTool({
    name: "studio_detect_beats",
    description:
      "Detects BPM, beat frames, downbeat frames, and strong musical transients for an audio asset (defaults to the first A3_MUSIC clip) and caches beatGridJson on the asset for Mode 2 beat-locked cutting.",
    inputShape: {
      projectId: z.string().min(1),
      assetId: z.string().optional(),
      force: z.boolean().optional(),
    },
    execute: async (args, { store }) => {
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);

      let targetAssetId = args.assetId;
      let offsetSec = 0;
      if (!targetAssetId) {
        const musicTrack = doc.tracks.find((t) => t.id === "A3_MUSIC");
        const firstMusic = musicTrack?.items.find((it) => it.type === "audio") as
          | AudioClipItem
          | undefined;
        if (!firstMusic) {
          throw new Error("No assetId provided and no audio clip found on A3_MUSIC.");
        }
        targetAssetId = firstMusic.assetId;
        offsetSec = firstMusic.trimBeforeFrames / doc.meta.fps;
      }

      const asset = doc.assets[targetAssetId!];
      if (!asset) throw new Error(`Audio asset not found: ${targetAssetId}`);
      const sourcePath =
        asset.masterPath && fs.existsSync(asset.masterPath)
          ? asset.masterPath
          : asset.proxyPath;

      const grid = await runPythonJob<{
        bpm: number | null;
        fps: number;
        durationSec: number;
        beatTimesSec: number[];
        beatFrames: number[];
        downbeatTimesSec: number[];
        downbeatFrames: number[];
        transientTimesSec: number[];
        transientFrames: number[];
        beatGridJson: string;
        cached: boolean;
      }>({
        script: "audio_engine.py",
        subcommand: "beat-grid",
        args: {
          sourcePath,
          fps: doc.meta.fps,
          offsetSec,
          force: Boolean(args.force),
        },
        jobType: "beat-grid",
        projectId: doc.projectId,
      });

      const updatedAsset: MediaAsset = {
        ...asset,
        cache: {
          ...(asset.cache ?? {}),
          beatGridJson: grid.beatGridJson,
        },
      };
      const res = await store.applyOperations(doc.projectId, {
        actor: "agent",
        ops: [{ op: "upsert_asset", asset: updatedAsset }],
        summary: `Cached beat grid for ${asset.filename} (${grid.bpm ?? "?"} BPM, ${grid.beatFrames.length} beats)`,
      });

      return {
        ok: res.ok,
        revision: res.revision,
        assetId: targetAssetId,
        bpm: grid.bpm,
        beatCount: grid.beatFrames.length,
        downbeatCount: grid.downbeatFrames.length,
        beatFrames: grid.beatFrames,
        downbeatFrames: grid.downbeatFrames,
        transientFrames: grid.transientFrames,
        beatGridJson: grid.beatGridJson,
      };
    },
  }),

  // 23. studio_snap_cuts_to_beats
  defineTool({
    name: "studio_snap_cuts_to_beats",
    description:
      "Snaps contiguous V1_MAIN cut boundaries to the nearest musical beat, downbeat, or transient from A3_MUSIC (auto-detecting beats if not cached) in a single atomic, undoable revision.",
    inputShape: {
      projectId: z.string().min(1),
      assetId: z.string().optional(),
      anchor: z.enum(["beats", "downbeats", "transients"]).optional(),
      maxShiftFrames: z.number().int().min(1).max(36).optional(),
    },
    execute: async (args, { store }) => {
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);

      const musicTrack = doc.tracks.find((t) => t.id === "A3_MUSIC");
      const firstMusic = musicTrack?.items.find((it) => it.type === "audio") as
        | AudioClipItem
        | undefined;
      const musicStartFrame = firstMusic?.startFrame ?? 0;
      const targetAssetId = args.assetId ?? firstMusic?.assetId;
      if (!targetAssetId) {
        throw new Error("No music asset found on A3_MUSIC to snap cuts to.");
      }
      const asset = doc.assets[targetAssetId!];
      if (!asset) throw new Error(`Music asset not found: ${targetAssetId}`);

      let gridData: {
        bpm?: number | null;
        beatFrames?: number[];
        downbeatFrames?: number[];
        transientFrames?: number[];
      };
      if (asset.cache?.beatGridJson && fs.existsSync(asset.cache.beatGridJson)) {
        gridData = JSON.parse(fs.readFileSync(asset.cache.beatGridJson, "utf8"));
      } else {
        const sourcePath =
          asset.masterPath && fs.existsSync(asset.masterPath)
            ? asset.masterPath
            : asset.proxyPath;
        gridData = await runPythonJob({
          script: "audio_engine.py",
          subcommand: "beat-grid",
          args: {
            sourcePath,
            fps: doc.meta.fps,
            offsetSec: (firstMusic?.trimBeforeFrames ?? 0) / doc.meta.fps,
          },
          jobType: "beat-grid",
          projectId: doc.projectId,
        });
      }

      const mode = args.anchor ?? "beats";
      const rawGrid =
        mode === "downbeats"
          ? gridData.downbeatFrames ?? []
          : mode === "transients"
            ? gridData.transientFrames ?? []
            : gridData.beatFrames ?? [];
      const timelineGrid = rawGrid.map((f) => f + musicStartFrame);
      if (timelineGrid.length === 0) {
        return { ok: false, error: "No beat anchors detected on track.", snappedCount: 0 };
      }

      const v1Track = doc.tracks.find((t) => t.id === "V1_MAIN");
      const v1Items = [...(v1Track?.items ?? [])]
        .filter((it) => it.type === "video" || it.type === "photo")
        .sort((a, b) => a.startFrame - b.startFrame);
      if (v1Items.length < 2) {
        return { ok: true, snappedCount: 0, message: "Need at least 2 V1 clips to snap cuts." };
      }

      const maxShift = args.maxShiftFrames ?? 8;
      const minClipFrames = Math.max(4, Math.round(doc.meta.fps * 0.2));

      // Compute snapped cut boundaries between consecutive V1 clips
      const boundaries: number[] = v1Items.map((it) => it.startFrame);
      boundaries.push(v1Items[v1Items.length - 1].startFrame + v1Items[v1Items.length - 1].durationInFrames);

      let snappedCount = 0;
      const changes: Array<{ clipId: string; oldStart: number; newStart: number; deltaFrames: number }> = [];

      for (let i = 1; i < v1Items.length; i++) {
        const origCut = boundaries[i];
        let bestBeat = origCut;
        let bestDist = maxShift + 1;
        for (const bf of timelineGrid) {
          const dist = Math.abs(bf - origCut);
          if (dist <= maxShift && dist < bestDist) {
            bestDist = dist;
            bestBeat = bf;
          }
        }
        if (bestBeat !== origCut) {
          const prevStart = boundaries[i - 1];
          const nextEnd = boundaries[i + 1];
          if (bestBeat - prevStart >= minClipFrames && nextEnd - bestBeat >= minClipFrames) {
            boundaries[i] = bestBeat;
            snappedCount += 1;
            changes.push({
              clipId: v1Items[i].id,
              oldStart: origCut,
              newStart: bestBeat,
              deltaFrames: bestBeat - origCut,
            });
          }
        }
      }

      if (snappedCount === 0) {
        return {
          ok: true,
          snappedCount: 0,
          bpm: gridData.bpm ?? null,
          message: `All cuts were already on-beat or beyond ±${maxShift}f tolerance.`,
        };
      }

      const ops: StudioOp[] = [];
      for (let i = 0; i < v1Items.length; i++) {
        const it = v1Items[i];
        const newStart = boundaries[i];
        const newDur = boundaries[i + 1] - newStart;
        if (newStart !== it.startFrame || newDur !== it.durationInFrames) {
          const startDelta = newStart - it.startFrame;
          const trimBefore =
            it.type === "video"
              ? Math.max(0, it.trimBeforeFrames + startDelta)
              : undefined;
          ops.push({
            op: "trim_item",
            itemId: it.id,
            startFrame: newStart,
            durationInFrames: newDur,
            ...(trimBefore !== undefined ? { trimBeforeFrames: trimBefore } : {}),
            trimLinkedAudio: false,
          });
        }
      }

      const res = await store.applyOperations(doc.projectId, {
        actor: "agent",
        ops,
        summary: `Snapped ${snappedCount} V1 cut(s) to ${mode} (${gridData.bpm ?? "?"} BPM)`,
      });

      return {
        ok: res.ok,
        revision: res.revision,
        bpm: gridData.bpm ?? null,
        anchor: mode,
        snappedCount,
        changes,
      };
    },
  }),

  // 24. studio_get_job_status
  defineTool({
    name: "studio_get_job_status",
    description:
      "Returns the live status, stage breakdown, pct, fps, etaSec, outputPath, and result/error for an async background Video Studio job.",
    inputShape: {
      jobId: z.string().min(1),
    },
    execute: async (args) => {
      const job = jobManager.getJob(args.jobId);
      if (!job) {
        throw new Error(`Job not found: ${args.jobId}`);
      }
      return {
        ok: true,
        job,
        telemetry: jobManager.getTelemetry(),
      };
    },
  }),

  // 29. studio_pull_human_markup
  defineTool({
    name: "studio_pull_human_markup",
    description:
      "Returns unresolved TimelineAnnotation[] markups enriched with server-computed resolvedContext (trailing/incoming transcriptWords, overlappingAudio, sourceBeatId, humanLockedIds).",
    inputShape: {
      projectId: z.string().min(1),
    },
    execute: async (args, { store }) => {
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);
      return buildHumanMarkupPacket(doc);
    },
  }),

  // 30. studio_audit_and_polish_vo
  defineTool({
    name: "studio_audit_and_polish_vo",
    description:
      "Runs vo_polisher.py (audit-only or polish) to return retake pushback list or produce a human-cadence -14 LUFS .wav with room-tone continuity and breath preservation.",
    inputShape: {
      inputPath: z.string().min(1),
      outputPath: z.string().optional(),
      mode: z.enum(["audit-only", "polish"]).default("polish"),
      paragraphBreaksSec: z.array(z.number()).optional(),
    },
    execute: async (args) => {
      return runPythonJob<Record<string, unknown>>({
        script: "vo_polisher.py",
        subcommand: args.mode,
        args: {
          inputPath: args.inputPath,
          ...(args.outputPath ? { outputPath: args.outputPath } : {}),
          ...(args.paragraphBreaksSec ? { paragraphBreaksSec: args.paragraphBreaksSec } : {}),
        },
        jobType: "vo-polish",
        projectId: path.basename(args.inputPath, path.extname(args.inputPath)),
      });
    },
  }),

  // =========================================================================
  // Canonical AI-First Editorial Compiler MCP Tools (Domain-Agnostic Surface)
  // =========================================================================

  // A1. studio_inspect_workspace
  defineTool({
    name: "studio_inspect_workspace",
    description:
      "Unified read-only inspection tool: lists projects/days, inspects a compact project timeline/beats summary (when projectId is given), or lists/reads Reference Vault blueprints (when includeReferences or refId is given).",
    inputShape: {
      projectId: z.string().optional().describe("Optional projectId to inspect compact timeline, tracks, and unresolved markups"),
      includeReferences: z.boolean().optional().default(false),
      refId: z.string().optional().describe("Optional Reference Vault card ID to inspect in detail"),
    },
    execute: async (args, { store }) => {
      const mounted = isRawDriveMounted();
      const activeSession = readActiveSession();
      const out: Record<string, unknown> = {
        oricoMounted: mounted,
        rawDriveMounted: mounted,
        rawDriveLabel: RAW_DRIVE_LABEL,
        ...(activeSession ? { activeSession } : {}),
      };
      if (args.projectId) {
        const doc = await store.getProject(args.projectId);
        if (!doc) throw new Error(`Project not found: ${args.projectId}`);
        const fps = doc.meta.fps;
        const trackSummaries = doc.tracks.map((tr) => ({
          id: tr.id,
          kind: tr.kind,
          itemCount: tr.items.length,
          items: tr.items.slice(0, 60).map((it) => ({
            id: it.id,
            type: it.type,
            startSec: Number((it.startFrame / fps).toFixed(2)),
            durSec: Number((it.durationInFrames / fps).toFixed(2)),
            sourceBeatId: it.sourceBeatId,
            humanLocked: Boolean(it.humanLocked),
            label: it.label,
            ...("assetId" in it ? { assetId: it.assetId } : {}),
            ...("whySelected" in it && it.whySelected ? { whySelected: it.whySelected } : {}),
          })),
        }));
        out.project = {
          projectId: doc.projectId,
          revision: doc.revision,
          meta: doc.meta,
          assetCount: Object.keys(doc.assets).length,
          openAnnotationCount: (doc.editorialReview.annotations ?? []).filter((a) => a.status === "open").length,
          tracks: trackSummaries,
        };
      } else {
        const { projects, days } = await store.listProjectsAndDays();
        out.totalProjects = projects.length;
        out.projects = projects;
        out.days = days;
      }
      if (args.refId) {
        const cardPath = path.join(REFERENCES_ROOT, "cards", args.refId, "ref.json");
        if (!fs.existsSync(cardPath)) throw new Error(`Reference card not found: ${args.refId}`);
        out.reference = ReferenceCardSchema.parse(JSON.parse(fs.readFileSync(cardPath, "utf-8")));
      } else if (args.includeReferences) {
        const idxPath = path.join(REFERENCES_ROOT, "index.json");
        if (fs.existsSync(idxPath)) {
          out.references = ReferenceIndexSchema.parse(JSON.parse(fs.readFileSync(idxPath, "utf-8")));
        } else {
          out.references = { refs: [] };
        }
      }
      return out;
    },
  }),

  // A2. studio_scan_media
  defineTool({
    name: "studio_scan_media",
    description:
      "Runs 100% local Apple Silicon MPS media prep (0 AI tokens): 30-FPS phone-native sub-atoms, Apple Vision face detection, single-load Whisper, spatial keyframes, 5 motion-grouped Dailies, and handoff_report.json.",
    inputShape: {
      dayFolder: z.string().min(1),
      photosFolder: z.string().optional().describe("Optional extra folder of still photos (e.g., Canon/iPhone stills) to index alongside videos"),
      includeStills: z.boolean().optional().default(true),
      skipWhisper: z.boolean().optional().default(false),
      buildDailies: z.boolean().optional().default(true),
      async: z.boolean().optional().default(true),
    },
    execute: async (args) => {
      const { job, promise } = jobManager.enqueueJob({
        projectId: path.basename(args.dayFolder),
        jobType: "scan-day",
        label: `Local M1 Prep (0 tokens) · ${path.basename(args.dayFolder)}`,
        engine: "Apple Silicon MPS",
        runner: async (jobCtx) => {
          const t0 = Date.now();
          const scanRes = await runPythonJob<Record<string, unknown>>({
            script: "clip_scanner.py",
            subcommand: "scan-day",
            args: {
              dayFolder: args.dayFolder,
              includeStills: args.includeStills !== false,
              skipWhisper: Boolean(args.skipWhisper),
              ...(args.photosFolder ? { photosFolder: args.photosFolder } : {}),
            },
            jobType: "scan-day",
            projectId: path.basename(args.dayFolder),
            signal: jobCtx.signal,
            suppressBroadcast: true,
            onPid: (pid) => jobCtx.registerPid(pid),
          });
          let dailiesRes: Record<string, unknown> | null = null;
          if (args.buildDailies !== false) {
            dailiesRes = await runPythonJob<Record<string, unknown>>({
              script: "dailies_builder.py",
              subcommand: "build-dailies",
              args: {
                dayFolder: args.dayFolder,
                ...(args.photosFolder ? { photosFolder: args.photosFolder } : {}),
                force: true,
              },
              jobType: "build-dailies",
              projectId: path.basename(args.dayFolder),
              signal: jobCtx.signal,
              suppressBroadcast: true,
              onPid: (pid) => jobCtx.registerPid(pid),
            });
          }
          const durationSec = Math.round(((Date.now() - t0) / 1000) * 10) / 10;
          appendTokenLedgerEntry(args.dayFolder, {
            phase: "local_m1_prep",
            provider: "apple_silicon_mps",
            model: "Apple Vision + mlx-whisper-turbo",
            inputTokens: 0,
            outputTokens: 0,
            estimated: false,
            durationSec,
            summary: `MCP local M1 scan + ${dailiesRes ? "5 Dailies" : "no Dailies"} (0 AI tokens)`,
          });
          return { ...scanRes, dailiesBuilt: Boolean(dailiesRes), llmTokensUsed: 0, durationSec };
        },
      });
      if (args.async !== false) {
        return { ok: true, jobId: job.jobId, status: job.status, dayFolder: args.dayFolder };
      }
      return promise;
    },
  }),

  // A2b. studio_commit_day_audit
  defineTool({
    name: "studio_commit_day_audit",
    description:
      "Validates and commits a 1-pass AI Day Audit (emergent standalone videos, Day Recap, ranked Yap shorts, physics-checked Reference picks, and token usage) to <dayFolder>/cache/day_audit.json and logs exact/estimated token spend into token_ledger.json.",
    inputShape: {
      dayFolder: z.string().min(1),
      audit: z.record(z.unknown()),
    },
    execute: async (args) => {
      const { audit, ledger } = writeDayAudit(args.dayFolder, args.audit, { requireSlotVerification: true });
      return {
        ok: true,
        dayAuditPath: dayAuditPathFor(args.dayFolder),
        emergentStoryCount: audit.emergentStories.length,
        rankedYapCount: audit.rankedYaps.length,
        refRecommendationCount: audit.refRecommendations.length,
        tokenLedger: {
          totalInputTokens: ledger.totalInputTokens,
          totalOutputTokens: ledger.totalOutputTokens,
          localPrepRuns: ledger.localPrepRuns,
        },
      };
    },
  }),

  // A3. studio_commit_media_index
  defineTool({
    name: "studio_commit_media_index",
    description:
      "Validates and commits Stage-B full-clip AI grid audit updates (cleanInSec/cleanOutSec hero windows, visualPeakSec, visualTier, shotScale, description, keywords, discardZones) into <dayFolder>/cache/clip_index.json (stageBCommitted=true) and syncs data/library.db.",
    inputShape: {
      dayFolder: z.string().min(1),
      dayPaletteSummary: z.string().optional(),
      clipIndex: z.record(z.unknown()).optional(),
      updates: z
        .array(
          z.object({
            assetId: z.string().min(1),
            selectId: z.string().optional(),
            visualTier: z.enum(["HERO", "USABLE", "SKIP_FILLER"]).optional(),
            shotScale: z.enum(["tight_detail", "pov_walk", "medium_subject", "wide_scale"]).optional(),
            spatialFeel: z
              .enum([
                "wide_expanse",
                "telephoto_compressed",
                "human_tiny_in_vastness",
                "intimate_macro",
                "walking_selfie",
                "forest_canopy",
                "water_detail",
                "other",
              ])
              .optional(),
            experientialVibes: z.array(z.string()).optional(),
            hasTalkingFace: z.boolean().optional(),
            hasVisibleWater: z.boolean().optional(),
            isWalkingShot: z.boolean().optional(),
            cleanInSec: z.number().nonnegative().optional(),
            cleanOutSec: z.number().nonnegative().optional(),
            visualPeakSec: z.number().nonnegative().optional(),
            description: z.string().optional(),
            keywords: z.array(z.string()).optional(),
            discardZones: z
              .array(z.object({ startSec: z.number().nonnegative(), endSec: z.number().nonnegative(), reason: z.string() }))
              .optional(),
          })
        )
        .optional(),
    },
    execute: async (args) => {
      const outPath = path.join(args.dayFolder, "cache", "clip_index.json");
      let baseIndex: Record<string, unknown>;
      if (args.clipIndex) {
        baseIndex = { ...args.clipIndex };
      } else {
        if (!fs.existsSync(outPath)) {
          throw new Error(`clip_index.json not found at ${outPath}. Run studio_scan_media first.`);
        }
        baseIndex = JSON.parse(fs.readFileSync(outPath, "utf-8")) as Record<string, unknown>;
      }

      const parsed = DayClipIndexSchema.parse({
        ...baseIndex,
        dayFolder: args.dayFolder,
        stageBCommitted: true,
        ...(args.dayPaletteSummary?.trim() ? { dayPaletteSummary: args.dayPaletteSummary.trim() } : {}),
      });

      let updatedAssets = 0;
      if (args.updates?.length) {
        for (const upd of args.updates) {
          const asset = parsed.assets[upd.assetId];
          if (!asset) continue;
          const targetShot =
            (upd.selectId ? asset.cleanShots.find((s) => s.selectId === upd.selectId) : undefined) ??
            asset.cleanShots[0];
          if (targetShot) {
            if (upd.visualTier) {
              targetShot.visualTier = upd.visualTier;
              targetShot.cinematicScore =
                upd.visualTier === "HERO" ? 90 : upd.visualTier === "USABLE" ? 68 : 20;
            }
            if (upd.shotScale) targetShot.shotScale = upd.shotScale;
            if (upd.spatialFeel) targetShot.spatialFeel = upd.spatialFeel;
            if (upd.experientialVibes?.length) {
              targetShot.experientialVibes = upd.experientialVibes.map((v) => v.trim().toLowerCase()).filter(Boolean);
            }
            if (typeof upd.hasTalkingFace === "boolean") {
              targetShot.hasTalkingFace = upd.hasTalkingFace;
              if (upd.hasTalkingFace) {
                targetShot.confidenceFlag = "CONFIRMED_TALKING_CLIP";
                asset.confidenceFlag = "CONFIRMED_TALKING_CLIP";
              } else if (asset.confidenceFlag !== "MIXED_SPEECH_AND_BROLL") {
                targetShot.confidenceFlag = "CONFIRMED_SCENIC_BROLL";
              }
            }
            if (typeof upd.hasVisibleWater === "boolean") targetShot.hasVisibleWater = upd.hasVisibleWater;
            if (typeof upd.isWalkingShot === "boolean") targetShot.isWalkingShot = upd.isWalkingShot;
            if (typeof upd.cleanInSec === "number" && typeof upd.cleanOutSec === "number" && upd.cleanOutSec > upd.cleanInSec + 0.3) {
              const cIn = Math.max(0, Math.min(asset.durationSec, upd.cleanInSec));
              const cOut = Math.max(cIn + 0.3, Math.min(asset.durationSec, upd.cleanOutSec));
              targetShot.cleanInSec = Number(cIn.toFixed(2));
              targetShot.cleanOutSec = Number(cOut.toFixed(2));
            }
            if (typeof upd.visualPeakSec === "number") {
              targetShot.visualPeakSec = Number(
                Math.max(targetShot.cleanInSec, Math.min(targetShot.cleanOutSec, upd.visualPeakSec)).toFixed(2)
              );
            }
            if (upd.description?.trim()) targetShot.description = upd.description.trim();
            if (upd.keywords?.length) targetShot.keywords = upd.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
          }
          if (upd.discardZones?.length) {
            for (const dz of upd.discardZones) {
              if (dz.endSec > dz.startSec + 0.1) {
                asset.quarantinedZones.push({
                  startSec: Number(dz.startSec.toFixed(2)),
                  endSec: Number(dz.endSec.toFixed(2)),
                  reason: "ai_visual_discard",
                  confidence: 0.95,
                  detail: dz.reason,
                });
              }
            }
          }
          updatedAssets++;
        }
      }

      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      const tmp = `${outPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(parsed, null, 2), "utf-8");
      fs.renameSync(tmp, outPath);

      try {
        await runPythonJob({
          script: "media_brain.py",
          subcommand: "sync",
          args: { roots: [args.dayFolder] },
          jobType: "search-library",
          projectId: path.basename(args.dayFolder),
          suppressBroadcast: true,
        });
      } catch {
        // non-fatal if SQLite brain is temporarily locked
      }

      return {
        ok: true,
        clipIndexPath: outPath,
        assetCount: Object.keys(parsed.assets).length,
        updatedAssets,
        stageBCommitted: true,
      };
    },
  }),

  // A4. studio_search_library
  defineTool({
    name: "studio_search_library",
    description:
      "Cross-library semantic & metadata search across ALL indexed day/training folders (videos AND stills). Use for Idea-First / ConceptBrief reels that pull B-roll across multiple days or domains.",
    inputShape: {
      query: z.string().optional().describe("Space-separated search terms matched against descriptions, keywords, day names, and transcripts"),
      roots: z.array(z.string()).optional().describe("Optional root directories to scan for */cache/clip_index.json (defaults to hrp-proxies + training-proxies)"),
      mediaType: z.enum(["video_clip", "still_photo"]).optional(),
      shotScale: z.enum(["tight_detail", "pov_walk", "medium_subject", "wide_scale"]).optional(),
      hasTalkingFace: z.boolean().optional(),
      hasVisibleWater: z.boolean().optional(),
      minDurationSec: z.number().nonnegative().optional(),
      excludeAssetIds: z.array(z.string()).optional(),
      dedupeByAsset: z.boolean().optional().default(true).describe("Keep only the highest-scoring select per assetId so results span diverse clips (default: true)"),
      limit: z.number().int().min(1).max(100).optional().default(20),
    },
    execute: async (args) => {
      return runPythonJob<Record<string, unknown>>({
        script: "clip_scanner.py",
        subcommand: "search-library",
        args: { ...args },
        jobType: "search-library",
        projectId: "library",
        suppressBroadcast: true,
      });
    },
  }),

  // A5. studio_preflight_plan
  defineTool({
    name: "studio_preflight_plan",
    description:
      "Domain-agnostic Pre-Flight Producer Gate on an EditScript IR + optional single or multi-folder clip_index.json. Returns compact Beat-to-Clip plan or BLOCKED_NEEDS_USER_INPUT when required footage, stills, or audio assets are missing.",
    inputShape: {
      editIrPath: z.string().min(1),
      clipIndexPath: z.string().min(1).optional(),
      clipIndexPaths: z.array(z.string().min(1)).optional(),
    },
    execute: async (args) => {
      const ir = EditScriptSchema.parse(JSON.parse(fs.readFileSync(args.editIrPath, "utf-8")));
      const paths = [
        ...(args.clipIndexPath ? [args.clipIndexPath] : []),
        ...(args.clipIndexPaths ?? []),
      ];
      const indices = paths.map((p) => DayClipIndexSchema.parse(JSON.parse(fs.readFileSync(p, "utf-8"))));
      const idx = mergeClipIndices(indices);
      return runPreFlightGate(ir, idx);
    },
  }),

  // A6. studio_compile_edit
  defineTool({
    name: "studio_compile_edit",
    description:
      "Primary AI-First Compiler: lowers declarative edit.ir.json (single-day, Reference Blueprint with stills, or cross-library ConceptBrief with external foils/VO) + optional clip_index.json(s) into project.json bytecode (preserving humanLocked items), runs editorialLinter, and optionally compiles VO permutations + Yap Trial Reels.",
    inputShape: {
      editIrPath: z.string().min(1),
      clipIndexPath: z.string().min(1).optional(),
      clipIndexPaths: z.array(z.string().min(1)).optional(),
      compileYaps: z.boolean().optional().default(false),
    },
    execute: async (args, { store }) => {
      const ir = EditScriptSchema.parse(JSON.parse(fs.readFileSync(args.editIrPath, "utf-8")));
      const paths = [
        ...(args.clipIndexPath ? [args.clipIndexPath] : []),
        ...(args.clipIndexPaths ?? []),
      ];
      const indices = paths.map((p) => DayClipIndexSchema.parse(JSON.parse(fs.readFileSync(p, "utf-8"))));
      const idx = mergeClipIndices(indices);
      const existing = await store.getProject(ir.episodeId);
      const res = compileNarrativeEdit(ir, idx, { existingProject: existing ?? undefined });
      fs.mkdirSync(res.project.meta.editDir, { recursive: true });
      const outJson = path.join(res.project.meta.editDir, "project.json");
      fs.writeFileSync(outJson, JSON.stringify(res.project, null, 2), "utf-8");

      const variantSummaries: Array<{ projectId: string; lintStatus: string; failCount: number }> = [];
      if (ir.voVariants && ir.voVariants.length > 0 && idx) {
        const variants = compileVoPermutations(ir, ir.voVariants, idx);
        for (const v of variants) {
          fs.mkdirSync(v.project.meta.editDir, { recursive: true });
          fs.writeFileSync(path.join(v.project.meta.editDir, "project.json"), JSON.stringify(v.project, null, 2), "utf-8");
          variantSummaries.push({ projectId: v.project.projectId, lintStatus: v.lint.status, failCount: v.lint.failCount });
        }
      }

      const yapSummaries: Array<{ yapId: string; lintStatus: string; failCount: number }> = [];
      if (args.compileYaps && idx) {
        const yaps = compileYapTrialReels(ir.dayFolder, path.dirname(ir.editDir), idx, ir.fps);
        for (const y of yaps) {
          fs.mkdirSync(y.project.meta.editDir, { recursive: true });
          fs.writeFileSync(path.join(y.project.meta.editDir, "project.json"), JSON.stringify(y.project, null, 2), "utf-8");
          yapSummaries.push({ yapId: y.yapId, lintStatus: y.lint.status, failCount: y.lint.failCount });
        }
      }

      return {
        ok: true,
        projectId: res.project.projectId,
        projectJsonPath: outJson,
        lintStatus: res.lint.status,
        failCount: res.lint.failCount,
        warnCount: res.lint.warnCount,
        issues: res.lint.issues,
        variants: variantSummaries,
        yaps: yapSummaries,
      };
    },
  }),

  // A7. studio_patch_edit
  defineTool({
    name: "studio_patch_edit",
    description:
      "Semantically patches a beat in edit.ir.json (preserving humanLocked items), recompiles project.json, and optionally marks an annotationId resolved.",
    inputShape: {
      editIrPath: z.string().min(1),
      clipIndexPath: z.string().min(1).optional(),
      clipIndexPaths: z.array(z.string().min(1)).optional(),
      beatId: z.string().min(1),
      beatPatch: z.record(z.unknown()),
      resolveAnnotationId: z.string().optional(),
    },
    execute: async (args, { store }) => {
      const rawIr = JSON.parse(fs.readFileSync(args.editIrPath, "utf-8")) as Record<string, unknown>;
      const ir = EditScriptSchema.parse(rawIr);
      let patched = false;
      for (const scene of ir.scenes) {
        for (let i = 0; i < scene.beats.length; i++) {
          if (scene.beats[i].beatId === args.beatId) {
            scene.beats[i] = { ...scene.beats[i], ...(args.beatPatch as Record<string, unknown>) } as typeof scene.beats[number];
            patched = true;
          }
        }
      }
      if (!patched) throw new Error(`Beat not found in edit.ir.json: ${args.beatId}`);
      fs.writeFileSync(args.editIrPath, JSON.stringify(ir, null, 2), "utf-8");

      const paths = [
        ...(args.clipIndexPath ? [args.clipIndexPath] : []),
        ...(args.clipIndexPaths ?? []),
      ];
      const indices = paths.map((p) => DayClipIndexSchema.parse(JSON.parse(fs.readFileSync(p, "utf-8"))));
      const idx = mergeClipIndices(indices);
      const existing = await store.getProject(ir.episodeId);
      const res = compileNarrativeEdit(ir, idx, { existingProject: existing ?? undefined });
      if (args.resolveAnnotationId) {
        for (const a of res.project.editorialReview.annotations ?? []) {
          if (a.annotationId === args.resolveAnnotationId) a.status = "resolved";
        }
      }
      const outJson = path.join(res.project.meta.editDir, "project.json");
      fs.writeFileSync(outJson, JSON.stringify(res.project, null, 2), "utf-8");
      return {
        ok: true,
        projectId: res.project.projectId,
        beatId: args.beatId,
        lintStatus: res.lint.status,
        failCount: res.lint.failCount,
      };
    },
  }),

  // A8. studio_export_fcpxml
  defineTool({
    name: "studio_export_fcpxml",
    description:
      "Final Cut Pro 1080p bridge: supports (1) full timeline FCPXML v1.10 exit hatch (mode='full_timeline'), (2) FCP Color Strip export for manual per-clip color grading with +15f handles (mode='color_strip'), and (3) ingesting a single graded color strip export back into project.json (mode='ingest_color_strip').",
    inputShape: {
      projectId: z.string().min(1),
      mode: z
        .enum(["full_timeline", "color_strip", "ingest_color_strip"])
        .optional()
        .default("full_timeline"),
      preferOriginals: z
        .boolean()
        .optional()
        .default(true)
        .describe("Relink to masterPath 1080p originals when present on disk; falls back cleanly to proxyPath"),
      handleFrames: z.number().int().min(0).max(60).optional().default(15),
      libraryPath: z.string().optional().describe("Optional .fcpbundle path to target directly in color_strip mode"),
      gradedVideoPath: z.string().optional().describe("Path to FCP exported graded strip (.mov/.mp4) for ingest_color_strip"),
      manifestPath: z.string().optional().describe("Optional override path to color_strip_manifest.json"),
      openInFcp: z.boolean().optional().default(false),
    },
    execute: async (args, { store }) => {
      const pj = await store.getProjectJsonPath(args.projectId);
      const doc = await store.getProject(args.projectId);
      if (!doc) throw new Error(`Project not found: ${args.projectId}`);
      const exportDir = path.join(doc.meta.editDir, "exports");
      fs.mkdirSync(exportDir, { recursive: true });

      const subcommand =
        args.mode === "color_strip"
          ? "export-color-strip"
          : args.mode === "ingest_color_strip"
            ? "ingest-color-strip"
            : "export";

      const res = await runPythonJob<Record<string, unknown>>({
        script: "otio_export.py",
        subcommand,
        args: {
          projectJsonPath: pj,
          outputDir: exportDir,
          preferOriginals: args.preferOriginals !== false,
          handleFrames: args.handleFrames ?? 15,
          ...(args.libraryPath ? { libraryPath: args.libraryPath } : {}),
          ...(args.gradedVideoPath ? { gradedVideoPath: args.gradedVideoPath } : {}),
          ...(args.manifestPath ? { manifestPath: args.manifestPath } : {}),
        },
        jobType: subcommand,
        projectId: args.projectId,
      });

      if (args.openInFcp && typeof res.fcpxmlPath === "string" && fs.existsSync(res.fcpxmlPath)) {
        const { spawn } = await import("node:child_process");
        spawn("open", ["-a", "Final Cut Pro", res.fcpxmlPath], { detached: true, stdio: "ignore" }).unref();
      }

      return { ok: true, projectId: args.projectId, mode: args.mode ?? "full_timeline", ...res };
    },
  }),
];

/** Canonical domain-agnostic AI-First MCP surface (14 tools vs. 34 legacy NLE tools). */
export const AI_FIRST_TOOL_NAMES = new Set<string>([
  "studio_inspect_workspace",
  "studio_scan_media",
  "studio_commit_media_index",
  "studio_commit_day_audit",
  "studio_search_library",
  "studio_audit_and_polish_vo",
  "studio_preflight_plan",
  "studio_compile_edit",
  "studio_patch_edit",
  "studio_pull_human_markup",
  "studio_prepare_editorial_audit",
  "studio_render_video",
  "studio_export_fcpxml",
  "studio_get_job_status",
]);

export function getExposedStudioTools(): StudioToolDef<any>[] {
  return STUDIO_TOOLS.filter((t) => AI_FIRST_TOOL_NAMES.has(t.name));
}

const TOOL_MAP = new Map<string, StudioToolDef<any>>(
  STUDIO_TOOLS.map((t) => [t.name, t])
);

export function listStudioToolsMetadata() {
  return getExposedStudioTools().map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: zodToJsonSchema(z.object(t.inputShape)),
  }));
}

export async function executeStudioTool(
  toolName: string,
  rawArgs: unknown,
  ctx: ToolExecutionContext
): Promise<unknown> {
  const tool = TOOL_MAP.get(toolName);
  if (!tool) {
    throw new Error(`Unknown studio MCP tool: ${toolName}`);
  }
  const schema = z.object(tool.inputShape);
  const parsedArgs = schema.parse(rawArgs ?? {});
  const result = await tool.execute(parsedArgs, ctx);
  return compactStudioResult(toolName, parsedArgs, result);
}

/** Keep raw documents out of nested job results, including those from older hosts. */
export function compactStudioResult(name: string, args: Record<string, unknown>, value: unknown): unknown {
  if (Array.isArray(value)) return value.map(entry => compactStudioResult(name, args, entry));
  if (!value || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(source)) {
    if (key === "transcriptWords" && !(name === "studio_get_day_media_bin" && source.id === args.assetId && args.assetId)) {
      continue;
    }
    if (key === "tracks" && Array.isArray(entry) && name !== "studio_get_timeline_context" && name !== "studio_inspect_workspace") {
      output.trackCount = entry.length;
      continue;
    }
    output[key] = compactStudioResult(name, args, entry);
  }
  if (name === "studio_list_projects" && Array.isArray(source.projects)) output.total = source.projects.length;
  return output;
}
