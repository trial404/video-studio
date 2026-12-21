import { describe, expect, it } from "vitest";
import { compactStudioResult, listStudioToolsMetadata } from "../../mcp/tools";
import { compileNarrativeEdit } from "../../server/compiler/narrativeCompiler";
import { compileImpactBeatTemplate, evaluateReferenceRecipes } from "../../server/compiler/refTemplateMatcher";
import { ProjectStore } from "../../server/projectStore";
import { canUseFastVideoToolboxPath } from "../../server/remotionRenderer";
import { DayClipIndexSchema } from "../clipIndexSchema";
import { EditScriptSchema } from "../editIrSchema";
import { lintProject } from "../editorialLinter";
import { ProjectDocumentSchema, createEmptyProject } from "../schema";

describe("MCP payloads", () => {
  it("preserves complete lists past both former output limits", () => {
    const projects = Array.from({ length: 25 }, (_, id) => ({ id, title: "x".repeat(200) + "\n" }));
    const result = compactStudioResult("studio_list_projects", {}, { projects });
    expect(JSON.parse(JSON.stringify(result))).toEqual({ total: 25, projects });
  });

  it("keeps nested raw documents out of job summaries and allows a requested transcript", () => {
    const asset = { id: "clip", transcriptWords: [{ word: "Hello" }] };
    const job = { result: { tracks: [{ items: [asset] }], asset } };
    expect(compactStudioResult("studio_get_job_status", {}, job)).toEqual({
      result: { trackCount: 1, asset: { id: "clip" } },
    });
    expect(compactStudioResult("studio_get_day_media_bin", { assetId: "clip" }, asset)).toEqual(asset);
  });
});

describe("reference cut cadence", () => {
  const index = DayClipIndexSchema.parse({
    schemaVersion: 1, dayFolder: "source", scannedAt: "test",
    assets: { clip: {
      assetId: "clip", filename: "clip.mp4", proxyPath: "clip.mp4", durationSec: 5,
      cleanShots: [{
        assetId: "clip", selectId: "clip_s01", cleanInSec: 1, cleanOutSec: 2, visualPeakSec: 2,
        hasVisibleWater: false, hasTalkingFace: false, isWalkingShot: false, horizonTiltDeg: 0,
        audioClass: "clean_field_audio", motionClass: "static_subject", shotScale: "wide_scale",
        description: "Wide shot", keywords: [],
      }],
    } },
  });
  const recipe = { refId: "sample", title: "Sample", dayFolder: "source", editDir: "edit",
    slots: [{ slotId: "intro", beatFrame: 0, durationFrames: 6 }] };

  it("honors six-frame cuts and clamps late peaks to the clean window", () => {
    const { project } = compileImpactBeatTemplate(recipe, index);
    expect(project.tracks.find(t => t.id === "V1_MAIN")?.items[0]).toMatchObject({
      durationInFrames: 6, trimBeforeFrames: 42,
    });
  });
  it("blocks a slot longer than the clean window", () => {
    const long = { ...recipe, slots: [{ ...recipe.slots[0], durationFrames: 25 }] };
    expect(evaluateReferenceRecipes([long], index)[0].badge).toBe("INSUFFICIENT_FOOTAGE");
  });
});

describe("AI-First Phase 1 contracts", () => {
  it("preserves letterboxAspect, gradeMode, focalX/Y, poeticHook, and whySelected through Zod parse", () => {
    const base = createEmptyProject({
      projectId: "zod-roundtrip-test",
      title: "Roundtrip",
      dayFolder: "day-04-oct-08",
      rawDayFolder: "oct 8",
      editDir: "/tmp/zod-roundtrip-test",
      fps: 30,
    });
    base.meta.letterboxAspect = 1.25;
    base.meta.gradeMode = "ref_moody";
    base.meta.dualStemTrendingExport = true;
    base.tracks.find((t) => t.id === "V1_MAIN")!.items.push({
      id: "v1_01",
      type: "video",
      trackId: "V1_MAIN",
      assetId: "IMG_0001",
      startFrame: 0,
      durationInFrames: 90,
      trimBeforeFrames: 0,
      playbackRate: 0.5,
      transform: { scale: 1.35, xPct: 0, yPct: 0, focalX: 0.42, focalY: 0.38 },
      letterboxAspect: 1.25,
      gradeMode: "ref_moody",
      poeticHook: { words: ["Pyrenees", "feels", "unreal"] },
      whySelected: "Dark wet cliff keeps white serif hook legible",
    });

    const parsed = ProjectDocumentSchema.parse(base);
    expect(parsed.meta.letterboxAspect).toBe(1.25);
    expect(parsed.meta.gradeMode).toBe("ref_moody");
    expect(parsed.meta.dualStemTrendingExport).toBe(true);
    const v1 = parsed.tracks.find((t) => t.id === "V1_MAIN")!.items[0];
    if (v1.type !== "video") throw new Error("expected video");
    expect(v1.playbackRate).toBe(0.5);
    expect(v1.transform.focalX).toBe(0.42);
    expect(v1.transform.focalY).toBe(0.38);
    expect(v1.poeticHook?.words).toEqual(["Pyrenees", "feels", "unreal"]);
    expect(v1.whySelected).toContain("Dark wet cliff");
  });

  it("exposes strictly the slim AI-First domain-agnostic MCP tool surface by default", () => {
    const names = listStudioToolsMetadata().map((t) => t.name);
    expect(names.length).toBe(14);
    expect(names).toContain("studio_inspect_workspace");
    expect(names).toContain("studio_commit_day_audit");
    expect(names).toContain("studio_search_library");
    expect(names).toContain("studio_compile_edit");
    expect(names).toContain("studio_export_fcpxml");
    expect(names).not.toContain("studio_batch_edit_timeline");
    expect(names).not.toContain("studio_compile_hiking_edit");
  });
});

describe("Block 1 domain-agnostic Content Factory", () => {
  it("compiles Reference Blueprint (mixed videos + stills + V3_TITLES micro-caption + opticalFinish) natively", () => {
    const idx = DayClipIndexSchema.parse({
      schemaVersion: 1,
      dayFolder: "/tmp/day",
      scannedAt: "2026-12-20",
      assets: {
        vid01: {
          assetId: "vid01",
          filename: "vid01.mp4",
          proxyPath: "/tmp/vid01.mp4",
          mediaType: "video_clip",
          durationSec: 6,
          cleanShots: [{
            assetId: "vid01",
            selectId: "vid01_s01",
            cleanInSec: 0.5,
            cleanOutSec: 5.5,
            visualPeakSec: 2.5,
            hasVisibleWater: false,
            hasTalkingFace: false,
            isWalkingShot: false,
            horizonTiltDeg: 0,
            audioClass: "clean_field_audio",
            motionClass: "pan_left",
            shotScale: "wide_scale",
            description: "Misty peaks",
            keywords: ["mist"],
          }],
        },
        photo01: {
          assetId: "photo01",
          filename: "IMG_001.JPG",
          proxyPath: "/tmp/IMG_001.JPG",
          mediaType: "still_photo",
          durationSec: 0,
          cleanShots: [{
            assetId: "photo01",
            selectId: "photo01_still",
            cleanInSec: 0,
            cleanOutSec: 0,
            visualPeakSec: 0,
            hasVisibleWater: false,
            hasTalkingFace: false,
            isWalkingShot: false,
            horizonTiltDeg: 0,
            audioClass: "clean_field_audio",
            motionClass: "still_photo",
            shotScale: "tight_detail",
            description: "Canon still",
            keywords: ["still"],
          }],
        },
      },
    });

    const ir = EditScriptSchema.parse({
      irVersion: 1,
      episodeId: "proof-a-compiled-test",
      title: "Ref #17 Compiled Test",
      domain: "outdoor",
      dayFolder: "day-03-oct-07",
      editDir: "/tmp/proof-a-compiled-test",
      fps: 30,
      lane: "lane_3",
      referenceId: "ref_17",
      opticalFinish: { preset: "chungking_cool", coolTint: 0.85, halationStrength: 1.0, softness: 1.0, grainStrength: 0.85 },
      microTitle: { text: "the art of pausing for a while", startSec: 0, endSec: 3.0, yPercent: 48, fontSizePx: 54, colorHex: "#FFFFFF" },
      audioDesign: { biomeBed: "none", dualStemTrendingExport: true },
      scenes: [
        {
          sceneId: "drift",
          purpose: "hook",
          beats: [
            {
              beatId: "b_drift",
              kind: "rhythmic_texture_burst",
              shots: [
                { selectId: "vid01_s01", durationFrames: 60 },
                { selectId: "photo01_still", durationFrames: 6 },
              ],
            },
          ],
        },
      ],
    });

    const res = compileNarrativeEdit(ir, idx);
    expect(res.lint.status).toBe("PASS");
    const v1 = res.project.tracks.find((t) => t.id === "V1_MAIN")!;
    expect(v1.items.length).toBe(2);
    expect(v1.items[0].type).toBe("video");
    expect(v1.items[1].type).toBe("photo");
    expect(v1.items[1].durationInFrames).toBe(6);
    const v3 = res.project.tracks.find((t) => t.id === "V3_TITLES")!;
    expect(v3.items.length).toBe(1);
    expect(res.project.meta.opticalFinish?.preset).toBe("chungking_cool");
    // Static maskMode='none' micro-caption stays on VideoToolbox fast path even in master mode!
    expect(canUseFastVideoToolboxPath(res.project, "master")).toBe(true);
    // Survives strict Zod round-trip
    const reparsed = ProjectDocumentSchema.parse(res.project);
    expect(reparsed.meta.opticalFinish?.coolTint).toBe(0.85);
  });

  it("compiles cross-library ConceptBrief (Lane 8B external foil + VO montage) with zero clip_index.json", () => {
    const ir = EditScriptSchema.parse({
      irVersion: 1,
      episodeId: "concept-reels__01-test",
      title: "Real Life vs AI Backgrounds",
      domain: "reflection",
      dayFolder: "concept-reels",
      editDir: "/tmp/concept-reels-test",
      fps: 30,
      lane: "lane_8b",
      conceptBriefPath: "/tmp/concept_brief.json",
      audioDesign: { biomeBed: "indoor_room_tone", dualStemTrendingExport: false },
      scenes: [
        {
          sceneId: "foil",
          purpose: "hook",
          beats: [
            {
              beatId: "b_foil",
              kind: "external_foil_clip",
              shots: [
                {
                  assetId: "foil_ai",
                  assetPath: "/tmp/foil.mp4",
                  inSec: 8.25,
                  durationSec: 3.8,
                  includeAudio: true,
                },
              ],
            },
          ],
        },
        {
          sceneId: "payoff",
          purpose: "payoff",
          beats: [
            {
              beatId: "b_real",
              kind: "concept_vo_montage",
              voAssetId: "david_vo",
              voPath: "/tmp/david_vo.wav",
              voStartOffsetSec: 0.27,
              voDurationSec: 7.0,
              shots: [
                { assetId: "trail_1", assetPath: "/tmp/trail_1.mp4", inSec: 16.0, durationSec: 3.5 },
                { assetId: "trail_2", assetPath: "/tmp/trail_2.mp4", inSec: 38.6, durationSec: 3.8 },
              ],
            },
          ],
        },
      ],
    });

    const res = compileNarrativeEdit(ir);
    expect(res.lint.status).toBe("PASS");
    expect(res.project.meta.domain).toBe("reflection");
    expect(res.project.tracks.find((t) => t.id === "V1_MAIN")!.items.length).toBe(3);
    expect(res.project.tracks.find((t) => t.id === "A1_LIVE")!.items.length).toBe(1);
    expect(res.project.tracks.find((t) => t.id === "A2_VO")!.items.length).toBe(1);
  });

  it("flags VISUAL_PEAK_CHOPPED and SAME_SCALE_JUMP_CUT across Lanes 1-9", () => {
    const idx = DayClipIndexSchema.parse({
      schemaVersion: 1,
      dayFolder: "/tmp/gym",
      scannedAt: "2026-12-20",
      assets: {
        g1: {
          assetId: "g1",
          filename: "g1.mp4",
          proxyPath: "/tmp/g1.mp4",
          durationSec: 10,
          cleanShots: [{
            assetId: "g1",
            selectId: "g1_s1",
            cleanInSec: 0,
            cleanOutSec: 8,
            visualPeakSec: 4.5,
            hasVisibleWater: false,
            hasTalkingFace: true,
            isWalkingShot: false,
            horizonTiltDeg: 0,
            audioClass: "clean_speech",
            motionClass: "static_subject",
            shotScale: "medium_subject",
            description: "Gym talk 1",
            keywords: ["gym"],
          }],
        },
        g2: {
          assetId: "g2",
          filename: "g2.mp4",
          proxyPath: "/tmp/g2.mp4",
          durationSec: 10,
          cleanShots: [{
            assetId: "g2",
            selectId: "g2_s1",
            cleanInSec: 0,
            cleanOutSec: 8,
            visualPeakSec: 1.0,
            hasVisibleWater: false,
            hasTalkingFace: true,
            isWalkingShot: false,
            horizonTiltDeg: 0,
            audioClass: "clean_speech",
            motionClass: "static_subject",
            shotScale: "medium_subject",
            description: "Gym talk 2",
            keywords: ["gym"],
          }],
        },
      },
    });

    const proj = createEmptyProject({
      projectId: "fitness-lint-test",
      title: "Fitness Lint",
      dayFolder: "fitness-edits",
      rawDayFolder: "gym",
      editDir: "/tmp/fitness-lint-test",
      fps: 30,
    });
    proj.assets.g1 = { id: "g1", filename: "g1.mp4", kind: "video", proxyPath: "/tmp/g1.mp4", durationFrames: 300, width: 540, height: 960 };
    proj.assets.g2 = { id: "g2", filename: "g2.mp4", kind: "video", proxyPath: "/tmp/g2.mp4", durationFrames: 300, width: 540, height: 960 };
    proj.tracks.find((t) => t.id === "V1_MAIN")!.items.push(
      { id: "v1", trackId: "V1_MAIN", type: "video", assetId: "g1", startFrame: 0, durationInFrames: 120, trimBeforeFrames: 0, playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 } },
      { id: "v2", trackId: "V1_MAIN", type: "video", assetId: "g2", startFrame: 120, durationInFrames: 90, trimBeforeFrames: 0, playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 } }
    );
    proj.tracks.find((t) => t.id === "A1_LIVE")!.items.push(
      { id: "a1", trackId: "A1_LIVE", type: "audio", assetId: "g1", startFrame: 0, durationInFrames: 120, trimBeforeFrames: 0, gainDb: 0, fadeInFrames: 2, fadeOutFrames: 2, dspProfile: "raw_sfx" },
      { id: "a2", trackId: "A1_LIVE", type: "audio", assetId: "g2", startFrame: 120, durationInFrames: 90, trimBeforeFrames: 0, gainDb: 0, fadeInFrames: 2, fadeOutFrames: 2, dspProfile: "raw_sfx" }
    );

    const report = lintProject(proj, { lane: "lane_6", clipIndex: idx });
    const rules = report.issues.map((i) => i.ruleId);
    expect(rules).toContain("VISUAL_PEAK_CHOPPED");
    expect(rules).toContain("SAME_SCALE_JUMP_CUT");
  });

  it("discovers non-HRP domain projects (media/concept-reels) via multi-root ProjectStore", async () => {
    const store = new ProjectStore();
    const { projects } = await store.listProjectsAndDays();
    const proofB = projects.find((p) => p.domain === "concept_reels" || p.slug === "01-real-life-vs-ai-backgrounds");
    expect(proofB).toBeDefined();
    expect(proofB?.domain).toBe("concept_reels");
  });
});
