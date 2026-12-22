import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readTokenLedger, writeDayAudit } from "../../server/dayAuditStore";
import { RAW_VOLUME_ROOT, REPO_ROOT } from "../../server/config";
import {
  discoverDay,
  openDiscoveredProposalInEditor,
  renderDiscoveredProposal,
  updateDiscoveredSlot,
  updateEmergentStoryFeedback,
} from "../../server/discoveryEngine";
import { jobManager } from "../../server/jobManager";
import {
  FITNESS_EDITS_ROOT,
  HRP_EDITS_ROOT,
  ProjectStore,
  projectStore,
  REFERENCES_ROOT,
} from "../../server/projectStore";
import { resolveProposalPaths, upsertYapProposalProject } from "../../server/proposalSyncService";
import { handleWgpuStaticRoutes, saveUploadedCubeLut } from "../../server/routes/finishRoutes";
import { parseCubeText } from "../../src/workspaces/finish/wgpuMath";
import { lintProject } from "../editorialLinter";
import { resolveDeterministicProposalId, splitDeterministicProjectId } from "../proposalId";
import { createDefaultWgpuClipGrade, createDefaultWgpuOptical } from "../schema";

const SAMPLE_2X2_CUBE = [
  'TITLE "Unit Test Warm Look"',
  "LUT_3D_SIZE 2",
  "DOMAIN_MIN 0.0 0.0 0.0",
  "DOMAIN_MAX 1.0 1.0 1.0",
  "0.02 0.01 0.00",
  "1.00 0.02 0.00",
  "0.02 0.98 0.00",
  "1.00 0.99 0.02",
  "0.00 0.02 0.98",
  "1.00 0.03 0.98",
  "0.02 0.98 1.00",
  "1.00 1.00 1.00",
].join("\n");

describe("Spec #02 — Deterministic Proposal Identity, Tab 1/2/3 Sync & Effects Lab Parity", () => {
  const cleanupPaths: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const p of cleanupPaths.splice(0)) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  });

  function setupSyntheticDayFixture(opts?: { parentSubdir?: string; leafName?: string }) {
    const uid = randomUUID().slice(0, 8);
    const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs_prop_sync_"));
    cleanupPaths.push(rootTmp);

    const dayDir = opts?.parentSubdir
      ? path.join(rootTmp, opts.parentSubdir, opts.leafName || `push-day-${uid}`)
      : path.join(rootTmp, opts?.leafName || `oct-sync-${uid}`);
    fs.mkdirSync(path.join(dayDir, "cache"), { recursive: true });

    const clip1 = path.join(dayDir, "IMG_0001.mp4");
    const clip2 = path.join(dayDir, "IMG_0002.mp4");
    const clip3 = path.join(dayDir, "IMG_0003.mp4");
    const talk1 = path.join(dayDir, "IMG_0010.mp4");
    const photo1 = path.join(dayDir, "IMG_PHOTO_01.jpg");
    for (const f of [clip1, clip2, clip3, talk1, photo1]) {
      fs.writeFileSync(f, "synthetic-media-stub");
    }

    const refId = `ref-test-sync-${uid}`;
    const refDir = path.join(REFERENCES_ROOT, "cards", refId);
    fs.mkdirSync(refDir, { recursive: true });
    cleanupPaths.push(refDir);
    const refExcerpt = path.join(refDir, "excerpt.mp4");
    fs.writeFileSync(refExcerpt, "synthetic-ref-audio");

    fs.writeFileSync(
      path.join(refDir, "ref.json"),
      JSON.stringify(
        {
          refId,
          createdAt: new Date().toISOString(),
          title: "Alpine Hold Test Ref",
          creator: "test",
          sourceFilename: "ref_sample.mp4",
          inSec: 0,
          outSec: 5.5,
          durationSec: 5.5,
          tags: ["opener", "mode-2-visual-music"],
          editMode: "mode_2_visual_music",
          humanNote: "Unit test reference card",
          telemetry: {
            aspectRatio: "9:16",
            fps: 30,
            rotation: 0,
            letterboxAspect: 1.22,
            cuts: [
              { relSec: 0, shotDurSec: 3.5, motion: "locked_living", scale: "wide_scale", transition: "hard_cut" },
              { relSec: 3.5, shotDurSec: 2.0, motion: "push_in", scale: "pov_walk", transition: "hard_cut" },
            ],
            avgShotLengthSec: 2.75,
            pacingCurve: "steady",
            audio: {
              integratedLufs: -14.2,
              speechWindows: [],
              musicEntryRelSec: 0,
              voiceMusicOverlapSec: 0,
              transientPeaksRelSec: [0, 3.5],
            },
            captions: {
              wordsPerSecond: 0,
              transcript: "",
              words: [],
            },
            dominantHexPalette: ["#1D2939", "#F8F6F0"],
          },
          files: {
            excerptProxyPath: refExcerpt,
            filmstripPath: refExcerpt,
            peaksPath: refExcerpt,
          },
        },
        null,
        2
      )
    );

    const words = Array.from({ length: 24 }, (_, i) => ({
      word: i === 23 ? "summit." : `word${i}`,
      start: Number((1.0 + i * 0.65).toFixed(2)),
      end: Number((1.45 + i * 0.65).toFixed(2)),
    }));

    fs.writeFileSync(
      path.join(dayDir, "cache", "clip_index.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          dayFolder: dayDir,
          scannedAt: new Date().toISOString(),
          stageBCommitted: true,
          assets: {
            IMG_0001: {
              assetId: "IMG_0001",
              filename: "IMG_0001.mp4",
              proxyPath: clip1,
              durationSec: 12,
              quarantinedZones: [],
              cleanShots: [
                {
                  selectId: "IMG_0001_s01",
                  assetId: "IMG_0001",
                  cleanInSec: 0.5,
                  visualPeakSec: 2.5,
                  cleanOutSec: 8.0,
                  shotScale: "wide_scale",
                  motionClass: "locked_living_texture",
                  atomRole: "locked_living",
                  visualTier: "HERO",
                  cinematicScore: 84,
                  hasTalkingFace: false,
                  hasVisibleWater: false,
                  isWalkingShot: false,
                  audioClass: "clean_field_audio",
                  horizonTiltDeg: 0,
                  transients: [],
                  description: "Locked ridge view",
                  keywords: ["ridge"],
                },
              ],
              transcriptWords: [],
              yapCandidates: [],
              harvestedAudioPaths: [],
            },
            IMG_0002: {
              assetId: "IMG_0002",
              filename: "IMG_0002.mp4",
              proxyPath: clip2,
              durationSec: 10,
              quarantinedZones: [],
              cleanShots: [
                {
                  selectId: "IMG_0002_s01",
                  assetId: "IMG_0002",
                  cleanInSec: 1.0,
                  visualPeakSec: 3.0,
                  cleanOutSec: 7.0,
                  shotScale: "pov_walk",
                  motionClass: "forward_walk",
                  atomRole: "forward_walk_glide",
                  visualTier: "USABLE",
                  cinematicScore: 76,
                  hasTalkingFace: false,
                  hasVisibleWater: false,
                  isWalkingShot: true,
                  audioClass: "clean_field_audio",
                  horizonTiltDeg: 0,
                  transients: [],
                  description: "Forward trail walk",
                  keywords: ["walk"],
                },
              ],
              transcriptWords: [],
              yapCandidates: [],
              harvestedAudioPaths: [],
            },
            IMG_0003: {
              assetId: "IMG_0003",
              filename: "IMG_0003.mp4",
              proxyPath: clip3,
              durationSec: 14,
              quarantinedZones: [],
              cleanShots: [
                {
                  selectId: "IMG_0003_s01",
                  assetId: "IMG_0003",
                  cleanInSec: 0.0,
                  visualPeakSec: 4.0,
                  cleanOutSec: 9.0,
                  shotScale: "wide_scale",
                  motionClass: "locked_living_texture",
                  atomRole: "locked_living",
                  visualTier: "HERO",
                  cinematicScore: 88,
                  hasTalkingFace: false,
                  hasVisibleWater: true,
                  isWalkingShot: false,
                  audioClass: "clean_field_audio",
                  horizonTiltDeg: 0,
                  transients: [],
                  description: "Lake reflection",
                  keywords: ["lake"],
                },
              ],
              transcriptWords: [],
              yapCandidates: [],
              harvestedAudioPaths: [],
            },
            IMG_0010: {
              assetId: "IMG_0010",
              filename: "IMG_0010.mp4",
              proxyPath: talk1,
              durationSec: 25,
              quarantinedZones: [],
              cleanShots: [
                {
                  selectId: "IMG_0010_s01",
                  assetId: "IMG_0010",
                  cleanInSec: 0.8,
                  visualPeakSec: 8.0,
                  cleanOutSec: 18.0,
                  shotScale: "medium_subject",
                  motionClass: "static_subject",
                  atomRole: "selfie_speech_bite",
                  visualTier: "USABLE",
                  cinematicScore: 68,
                  hasTalkingFace: true,
                  hasVisibleWater: false,
                  isWalkingShot: false,
                  audioClass: "clean_field_audio",
                  horizonTiltDeg: 0,
                  transients: [],
                  description: "Trail monologue",
                  keywords: ["talk"],
                },
              ],
              transcriptWords: words,
              yapCandidates: [
                {
                  yapId: "IMG_0010_y01",
                  assetId: "IMG_0010",
                  inSec: 0.8,
                  outSec: 17.5,
                  hookLine: "Cold wind over the col today.",
                  corePoint: "Pacing the climb before clouds roll in.",
                  internalTrimRangesSec: [],
                  windContaminated: false,
                },
              ],
              harvestedAudioPaths: [],
            },
            IMG_PHOTO_01: {
              assetId: "IMG_PHOTO_01",
              filename: "IMG_PHOTO_01.jpg",
              proxyPath: photo1,
              mediaType: "still_photo",
              durationSec: 3.5,
              quarantinedZones: [],
              cleanShots: [
                {
                  selectId: "IMG_PHOTO_01_s01",
                  assetId: "IMG_PHOTO_01",
                  cleanInSec: 0,
                  visualPeakSec: 0,
                  cleanOutSec: 3.5,
                  shotScale: "wide_scale",
                  motionClass: "still_photo",
                  visualTier: "HERO",
                  cinematicScore: 86,
                  hasTalkingFace: false,
                  hasVisibleWater: false,
                  isWalkingShot: false,
                  audioClass: "clean_field_audio",
                  horizonTiltDeg: 0,
                  transients: [],
                  description: "Summit still frame",
                  keywords: ["still"],
                },
              ],
              transcriptWords: [],
              yapCandidates: [],
              harvestedAudioPaths: [],
            },
          },
        },
        null,
        2
      )
    );

    writeDayAudit(dayDir, {
      dayFolder: dayDir,
      auditedByModel: "antigravity-neon",
      daySummary: "Clear ridge traverse.",
      keyMoments: ["Morning col", "Lake traverse"],
      emergentStories: [
        {
          conceptId: "ridge_recap_01",
          category: "day_recap",
          title: "Ridge Traverse Recap",
          hookHeadline: "Three passes before noon.",
          formatHint: "vo_plus_live",
          estimatedSec: 36,
          rationale: "Strong visual progression.",
          draftOutlineOrScript: "Open on morning col, move across lake.",
          sourceAssetIds: ["IMG_0001", "IMG_0002"],
        },
      ],
      rankedYaps: [],
      refRecommendations: [
        {
          refId,
          recommended: true,
          fitScore: 88,
          physicsCompatible: true,
          reason: "Exact locked intro + walk cut.",
          slotOverrides: [
            {
              slotIndex: 0,
              selectId: "IMG_0001_s01",
              assetId: "IMG_0001",
              proxyPath: clip1,
              sourceDayFolder: dayDir,
              startSec: 0,
              durationSec: 3.5,
              sourceInSec: 1.0,
              sourceOutSec: 4.5,
              roleLabel: "Hero locked intro",
            },
            {
              slotIndex: 1,
              selectId: "IMG_0002_s01",
              assetId: "IMG_0002",
              proxyPath: clip2,
              sourceDayFolder: dayDir,
              startSec: 3.5,
              durationSec: 2.0,
              sourceInSec: 1.5,
              sourceOutSec: 3.5,
              roleLabel: "Forward trail walk",
            },
          ],
        },
      ],
      tokenUsage: { inputTokens: 16500, outputTokens: 1200, estimated: true },
    });

    const refPaths = resolveProposalPaths({ dir: dayDir, kind: "reference", refId });
    cleanupPaths.push(refPaths.groupOutRoot);

    return { dayDir, refId, clip1, clip2, clip3, photo1, refPaths };
  }

  it("Test 1: creates 1 deterministic folder with history.json & clean revision increments across repeated open & render", async () => {
    vi.spyOn(jobManager, "enqueueJob").mockReturnValue({
      job: { jobId: "job_stub_1" } as any,
      promise: Promise.resolve({}),
    });

    const { dayDir, refId, refPaths } = setupSyntheticDayFixture();
    const board = discoverDay(dayDir);
    const yapId = board.minedYaps[0]?.yapId || "IMG_0010_y01";

    // Reference: open -> render -> re-open with hookText + flaggedSlotIndices
    const open1 = await openDiscoveredProposalInEditor({ dir: dayDir, kind: "reference", refId });
    expect(open1.projectId).toBe(refPaths.projectId);
    expect(splitDeterministicProjectId(open1.projectId)).toEqual({
      groupSlug: refPaths.groupSlug,
      proposalSlug: refPaths.proposalSlug,
    });
    expect(open1.project.revision).toBe(1);
    expect(fs.existsSync(path.join(refPaths.editDir, "history.json"))).toBe(true);

    const ren1 = await renderDiscoveredProposal({ dir: dayDir, kind: "reference", refId });
    expect(ren1.jobs[0].projectId).toBe(open1.projectId);

    const open2 = await openDiscoveredProposalInEditor({
      dir: dayDir,
      kind: "reference",
      refId,
      hookText: "High|Alpine|Morning",
      flaggedSlotIndices: [1],
    });
    expect(open2.projectId).toBe(open1.projectId);
    // ren1 was a no-op (kept revision 1), open2 changed hookText + flaggedSlotIndices -> revision 2
    expect(open2.project.revision).toBe(2);

    const v3Hook = open2.project.tracks.find((t) => t.id === "V3_TITLES")?.items.find((i) => i.id === "v3_intro_hook");
    expect(v3Hook && "headline" in v3Hook ? v3Hook.headline : "").toBe("High Alpine Morning");
    const slot2 = open2.project.tracks.find((t) => t.id === "V1_MAIN")?.items[1];
    expect(slot2?.needsChange).toBe(true);

    // Yap: open twice + render -> 1 folder, idempotent read-only open does not bump revision
    const yapOpen1 = await openDiscoveredProposalInEditor({ dir: dayDir, kind: "yap", yapId });
    const yapRen = await renderDiscoveredProposal({ dir: dayDir, kind: "yap", yapId });
    const yapOpen2 = await openDiscoveredProposalInEditor({ dir: dayDir, kind: "yap", yapId });
    expect(yapRen.jobs[0].projectId).toBe(yapOpen1.projectId);
    expect(yapOpen2.projectId).toBe(yapOpen1.projectId);
    expect(yapOpen2.project.revision).toBe(1);

    // Story: open + render with matching title -> 1 folder
    const storyOpen = await openDiscoveredProposalInEditor({
      dir: dayDir,
      kind: "vo_scratch",
      title: "Ridge Traverse Recap",
    });
    const storyRen = await renderDiscoveredProposal({
      dir: dayDir,
      kind: "vo_scratch",
      title: "Ridge Traverse Recap",
    });
    expect(storyRen.jobs[0].projectId).toBe(storyOpen.projectId);

    // Exactly 3 deterministic proposal folders inside groupOutRoot (ref + yap + story — zero randomUUID duplicates)
    const subDirs = fs.readdirSync(refPaths.groupOutRoot).filter((d) => !d.startsWith("."));
    expect(subDirs).toHaveLength(3);
  });

  it("Test 2: projects Tab 2 edits back to Tab 1 discoverDay() and preserves Tab 2 humanLocked + Tab 3 wgpuGrade/wgpuOptical on re-open", async () => {
    const { dayDir, refId, clip3 } = setupSyntheticDayFixture();
    const opened = await openDiscoveredProposalInEditor({ dir: dayDir, kind: "reference", refId });

    // Tab 2 edit on slot_2: swap asset to IMG_0003 at 1.5s (45 frames @ 30fps)
    await projectStore.applyOperations(opened.projectId, {
      actor: "user",
      ops: [
        {
          op: "upsert_asset",
          asset: {
            id: "IMG_0003",
            filename: "IMG_0003.mp4",
            kind: "video",
            proxyPath: clip3,
            durationFrames: 420,
            sourceFps: 30,
            width: 540,
            height: 960,
          },
        },
        {
          op: "update_item",
          itemId: "slot_2",
          patch: { assetId: "IMG_0003", trimBeforeFrames: 45 },
        },
      ],
      summary: "Tab 2 swapped slot 2 to IMG_0003",
    });

    // Tab 3 WebGPU grade with tracked ai_matte on slot_1 + global wgpuOptical
    const customGrade = createDefaultWgpuClipGrade();
    customGrade.grade.exposure = 0.45;
    customGrade.masks = [
      {
        ...createDefaultWgpuClipGrade().masks[0],
        id: "mask_ai_1",
        name: "Person AI (1)",
        type: "ai_matte",
        enabled: true,
        invert: false,
        showOverlay: false,
        protectMtf: true,
        rangeMode: "luma",
        geom: [0.5, 0.5, 0.5, 0.5],
        feather: 0.35,
        opacity: 0.9,
        expand: 0,
        satMin: 0.15,
        mattePath: path.join(dayDir, "matte_person.mp4"),
        matteStartSec: 0,
        matteDurationSec: 3.5,
        layerGrade: {
          temp: 0.1, tint: 0, exposure: 0.3, contrast: 0.1, highlights: 0, shadows: 0,
          whites: 0, blacks: 0, dehaze: 0, vibrance: 0.15, saturation: 0, hueShift: 0, tintWheel: [0, 0, 0, 0],
        },
      },
    ];
    const customOptical = { ...createDefaultWgpuOptical(), halationEnabled: true, halation: 1.1, grainEnabled: true };

    await projectStore.applyOperations(opened.projectId, {
      actor: "user",
      ops: [
        { op: "set_clip_wgpu_grade", itemId: "slot_1", wgpuGrade: customGrade },
        { op: "set_wgpu_optical", wgpuOptical: customOptical },
      ],
      summary: "Tab 3 graded slot_1 + enabled optical halation",
    });

    // Tab 2 -> Tab 1 read projection via discoverDay()
    const projectedBoard = discoverDay(dayDir);
    const projectedMatch = projectedBoard.referenceMatches.find((r) => r.refId === refId)!;
    expect(projectedMatch.linkedProjectId).toBe(opened.projectId);
    expect(projectedMatch.linkedRevision).toBe(3);
    expect(projectedMatch.slots[1].assetId).toBe("IMG_0003");
    expect(projectedMatch.slots[1].sourceInSec).toBe(1.5);
    expect(projectedMatch.slots[1].humanLocked).toBe(true);

    // Re-open from Tab 1 -> non-destructive merge keeps slot_2 edit, slot_1 wgpuGrade+masks, and meta.wgpuOptical
    const reopened = await openDiscoveredProposalInEditor({ dir: dayDir, kind: "reference", refId });
    const v1Items = reopened.project.tracks.find((t) => t.id === "V1_MAIN")!.items;
    const slot1After = v1Items[0];
    const slot2After = v1Items[1];

    expect(slot2After.type).toBe("video");
    if (slot2After.type === "video") {
      expect(slot2After.assetId).toBe("IMG_0003");
      expect(slot2After.trimBeforeFrames).toBe(45);
      expect(slot2After.humanLocked).toBe(true);
    }
    expect(slot1After.type).toBe("video");
    if (slot1After.type === "video") {
      expect(slot1After.wgpuGrade?.grade.exposure).toBeCloseTo(0.45, 4);
      expect(slot1After.wgpuGrade?.masks).toHaveLength(1);
      expect(slot1After.wgpuGrade?.masks[0].type).toBe("ai_matte");
    }
    expect(reopened.project.meta.wgpuOptical?.halationEnabled).toBe(true);
    expect(reopened.project.meta.wgpuOptical?.grainEnabled).toBe(true);
  });

  it("Test 3: syncs Tab 1 slot swap (including video->photo) live into Tab 2 with undo & zero token-ledger inflation", async () => {
    const { dayDir, refId, photo1 } = setupSyntheticDayFixture();
    const ledgerBefore = readTokenLedger(dayDir);
    expect(ledgerBefore.totalInputTokens).toBe(16500);

    const opened = await openDiscoveredProposalInEditor({
      dir: dayDir,
      kind: "reference",
      refId,
      flaggedSlotIndices: [0],
    });
    expect(opened.project.tracks.find((t) => t.id === "V1_MAIN")!.items[0].needsChange).toBe(true);

    await updateDiscoveredSlot({
      dir: dayDir,
      refId,
      slotIndex: 0,
      assetId: "IMG_PHOTO_01",
      proxyPath: photo1,
      sourceInSec: 0,
    });

    updateEmergentStoryFeedback({
      dir: dayDir,
      conceptId: "ridge_recap_01",
      userFeedback: "Tighten the opening line.",
    });

    // Token ledger must NOT inflate on human slot swaps or story feedback edits
    const ledgerAfter = readTokenLedger(dayDir);
    expect(ledgerAfter.totalInputTokens).toBe(ledgerBefore.totalInputTokens);
    expect(ledgerAfter.entries).toHaveLength(ledgerBefore.entries.length);

    // Tab 2 projectStore immediately has photo item on V1_MAIN with humanLocked: true, needsChange: false
    const liveProj = await projectStore.getProject(opened.projectId);
    const slot1Photo = liveProj!.tracks.find((t) => t.id === "V1_MAIN")!.items[0];
    expect(slot1Photo.type).toBe("photo");
    if (slot1Photo.type === "photo") {
      expect(slot1Photo.assetId).toBe("IMG_PHOTO_01");
      expect(slot1Photo.humanLocked).toBe(true);
      expect(slot1Photo.needsChange).toBe(false);
    }

    // Undo restores original video item on slot_1
    const undone = await projectStore.undo(opened.projectId);
    expect(undone.ok).toBe(true);
    const slot1Restored = undone.project!.tracks.find((t) => t.id === "V1_MAIN")!.items[0];
    expect(slot1Restored.type).toBe("video");
    if (slot1Restored.type === "video") {
      expect(slot1Restored.assetId).toBe("IMG_0001");
    }
  });

  it("Test 4: routes training-proxies/push-day under FITNESS_EDITS_ROOT in O(1) while keeping rawDayFolder under RAW_VOLUME_ROOT", async () => {
    const uid = randomUUID().slice(0, 8);
    const { dayDir, refId } = setupSyntheticDayFixture({
      parentSubdir: "training-proxies",
      leafName: `push-day-${uid}`,
    });

    const det = resolveDeterministicProposalId({ dir: dayDir, kind: "reference", refId });
    expect(det.domain).toBe("fitness");
    expect(det.groupSlug).toBe(`push-day-${uid}`);

    const opened = await openDiscoveredProposalInEditor({ dir: dayDir, kind: "reference", refId });
    expect(opened.project.meta.domain).toBe("fitness");
    expect(opened.project.meta.editDir.startsWith(path.join(FITNESS_EDITS_ROOT, `push-day-${uid}`))).toBe(true);
    expect(opened.project.meta.editDir.startsWith(HRP_EDITS_ROOT)).toBe(false);
    expect(opened.project.meta.rawDayFolder.startsWith(RAW_VOLUME_ROOT)).toBe(true);
    expect(opened.project.meta.rawDayFolder).not.toContain("-proxies");

    // Cold ProjectStore resolves in O(1) without scanning all directories
    const coldStore = new ProjectStore({ watchEnabled: false });
    const listSpy = vi.spyOn(coldStore, "listProjectsAndDays");
    const resolvedPath = await coldStore.resolveProjectPath(opened.projectId);
    expect(resolvedPath).toBe(opened.projectJsonPath);
    expect(listSpy).not.toHaveBeenCalled();
  });

  it("Test 5: persists custom .cube LUTs to disk via finishRoutes and prevents SKIP_FILLER scenic eviction", async () => {
    const tmpLutDir = fs.mkdtempSync(path.join(os.tmpdir(), "vs_luts_test_"));
    cleanupPaths.push(tmpLutDir);

    expect(() => saveUploadedCubeLut("../evil.cube", SAMPLE_2X2_CUBE, tmpLutDir)).toThrow();
    expect(() => saveUploadedCubeLut("bad.cube", "LUT_3D_SIZE 4\n0 0 0", tmpLutDir)).toThrow();

    const saved = saveUploadedCubeLut("My Custom Look (1).cube", SAMPLE_2X2_CUBE, tmpLutDir);
    expect(saved.filename).toBe("My_Custom_Look_1.cube");
    expect(saved.size).toBe(2);
    expect(fs.existsSync(saved.path)).toBe(true);
    const reparsed = parseCubeText(fs.readFileSync(saved.path, "utf-8"));
    expect(reparsed.size).toBe(2);

    // Also exercise HTTP POST /api/luts handler end-to-end and clean up the written LUT
    const uniqueLutName = `unit_test_${randomUUID().slice(0, 8)}.cube`;
    const writtenInRepoLuts = path.join(REPO_ROOT, "luts", uniqueLutName);
    cleanupPaths.push(writtenInRepoLuts);

    const reqStream = Readable.from([JSON.stringify({ filename: uniqueLutName, content: SAMPLE_2X2_CUBE })]) as any;
    let resCode = 0;
    let resBody = "";
    const fakeRes: any = {
      writeHead: (code: number) => {
        resCode = code;
      },
      end: (chunk?: string | Buffer) => {
        if (chunk) resBody += chunk.toString();
      },
    };
    const handled = await handleWgpuStaticRoutes({
      req: reqStream,
      res: fakeRes,
      method: "POST",
      url: new URL("http://127.0.0.1:8796/api/luts"),
      pathname: "/api/luts",
    });
    expect(handled).toBe(true);
    expect(resCode).toBe(200);
    expect(JSON.parse(resBody).filename).toBe(uniqueLutName);
    expect(fs.existsSync(writtenInRepoLuts)).toBe(true);

    // Verify Step 3.0 Python hardening: SKIP_FILLER never evicts a clean scenic shot on talking clips
    const pyBin = path.join(REPO_ROOT, ".venv", "bin", "python");
    const pyCheck = execFileSync(
      pyBin,
      [
        "-c",
        [
          "import json, sys",
          `sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, "python"))})`,
          "from clip_heuristics import merge_and_cap_clean_shots",
          "shots = [",
          "  {'selectId':'s1','assetId':'A','cleanInSec':0.0,'cleanOutSec':4.0,'visualPeakSec':2.0,'atomRole':'selfie_speech_bite','motionClass':'static_subject','hasTalkingFace':True,'visualTier':'USABLE','cinematicScore':65},",
          "  {'selectId':'s2','assetId':'A','cleanInSec':4.5,'cleanOutSec':7.5,'visualPeakSec':6.0,'atomRole':'mid_pan_glide','motionClass':'pan_right','hasTalkingFace':False,'visualTier':'USABLE','cinematicScore':74},",
          "  {'selectId':'s3','assetId':'A','cleanInSec':8.0,'cleanOutSec':10.0,'visualPeakSec':9.0,'atomRole':'forward_walk_glide','motionClass':'forward_walk','hasTalkingFace':False,'visualTier':'SKIP_FILLER','cinematicScore':22}",
          "]",
          "kept = merge_and_cap_clean_shots(shots, max_scenic=3)",
          "print(json.dumps([s['selectId'] for s in kept]))",
        ].join("\n"),
      ],
      { encoding: "utf-8" }
    ).trim();
    expect(JSON.parse(pyCheck)).toEqual(["s1", "s2"]);
  });

  it("Test 6 (Milestone 2): enforces audioContract + hardDisqualifiers, idempotent Open in Editor, and unified yapId lookup", async () => {
    const { dayDir, refId } = setupSyntheticDayFixture();
    const refJsonPath = path.join(REFERENCES_ROOT, "cards", refId, "ref.json");
    const refDoc = JSON.parse(fs.readFileSync(refJsonPath, "utf-8"));
    refDoc.audioContract = "platform_native_audio";
    refDoc.telemetry.audio.integratedLufs = -38.5;
    refDoc.humanSpec = {
      whySaved: "Locked alpine calm",
      unifyingLaw: "Zero shaky walk",
      allowableSubstitutions: "Rock-braced hold",
      hardDisqualifiers: "No still photos, no walking shots",
    };
    fs.writeFileSync(refJsonPath, JSON.stringify(refDoc, null, 2));

    // Add a harvested ambient audio file on IMG_0001
    const ambFile = path.join(dayDir, "cache", "amb_wind.wav");
    fs.writeFileSync(ambFile, "RIFF-stub");
    const idxPath = path.join(dayDir, "cache", "clip_index.json");
    const idxDoc = JSON.parse(fs.readFileSync(idxPath, "utf-8"));
    idxDoc.assets.IMG_0001.harvestedAudioPaths = [ambFile];
    fs.writeFileSync(idxPath, JSON.stringify(idxDoc, null, 2));

    const board = discoverDay(dayDir);
    const match = board.referenceMatches.find((r) => r.refId === refId)!;
    expect(match.audioContract).toBe("platform_native_audio");
    expect(match.audioContractNote).toContain("Platform-native");

    // platform_native_audio must NOT attach dirty refVideoPath to A3_MUSIC, and enables dualStemTrendingExport + A4 ambience
    const openedRef = await openDiscoveredProposalInEditor({ dir: dayDir, kind: "reference", refId });
    expect(openedRef.project.tracks.find((t) => t.id === "A3_MUSIC")!.items).toHaveLength(0);
    expect(openedRef.project.meta.dualStemTrendingExport).toBe(true);
    expect(openedRef.project.tracks.find((t) => t.id === "A4_SFX")!.items.some((i) => i.id === "a4_platform_amb")).toBe(true);

    // Idempotent Open in Editor on Story after user edit must NOT bump revision or write
    const openedStory = await openDiscoveredProposalInEditor({
      dir: dayDir,
      kind: "emergent_story",
      storyId: "ridge_recap_01",
      title: "Ridge Traverse Recap",
    });
    await projectStore.applyOperations(openedStory.projectId, {
      actor: "user",
      ops: [{ op: "update_item", itemId: openedStory.project.tracks.find((t) => t.id === "V1_MAIN")!.items[0].id, patch: { humanLocked: true } }],
      summary: "User locked opener",
    });
    const revBefore = (await projectStore.getProject(openedStory.projectId))!.revision;
    const upsertSpy = vi.spyOn(projectStore, "upsertProjectDocument");
    const reopenedStory = await openDiscoveredProposalInEditor({
      dir: dayDir,
      kind: "emergent_story",
      storyId: "ridge_recap_01",
      title: "Ridge Traverse Recap",
    });
    expect(reopenedStory.project.revision).toBe(revBefore);
    expect(upsertSpy).not.toHaveBeenCalled();

    // Headless upsertYapProposalProject without board resolves both IMG_0010_yap_01 and legacy IMG_0010_y01
    upsertSpy.mockRestore();
    const headlessYap = await upsertYapProposalProject({ dir: dayDir, yapId: "IMG_0010_yap_01" });
    expect(headlessYap.project.projectId).toContain("img_0010_yap_01");
    const legacyAliasYap = await upsertYapProposalProject({ dir: dayDir, yapId: "IMG_0010_y01" });
    expect(legacyAliasYap.project.projectId).toBe(headlessYap.project.projectId);
    expect(legacyAliasYap.project.revision).toBe(headlessYap.project.revision);
  });

  it("Test 7 (Milestone 3B): Yap compiler adds intra-span B-roll + transcriptWords + -28dB A4 bed; Story keeps live breakouts with polished VO", async () => {
    const { dayDir } = setupSyntheticDayFixture();
    const ambFile = path.join(dayDir, "cache", "amb_trail.wav");
    fs.writeFileSync(ambFile, "RIFF-stub");
    const idxPath = path.join(dayDir, "cache", "clip_index.json");
    const idxDoc = JSON.parse(fs.readFileSync(idxPath, "utf-8"));
    idxDoc.assets.IMG_0001.harvestedAudioPaths = [ambFile];
    fs.writeFileSync(idxPath, JSON.stringify(idxDoc, null, 2));

    // Single-span ~16.7s Yap (0 internal trims) must still get >=1 intra-span V2_OVERLAY B-roll cutaway, transcriptWords, and -28 dB A4_SFX bed
    const yapBuilt = await upsertYapProposalProject({ dir: dayDir, yapId: "IMG_0010_yap_01" });
    const v2Items = yapBuilt.project.tracks.find((t) => t.id === "V2_OVERLAY")!.items;
    expect(v2Items.length).toBeGreaterThanOrEqual(1);
    expect(yapBuilt.project.assets.IMG_0010?.transcriptWords?.length).toBeGreaterThan(10);
    const yapA4 = yapBuilt.project.tracks.find((t) => t.id === "A4_SFX")!.items;
    expect(yapA4).toHaveLength(1);
    if (yapA4[0].type === "audio") {
      expect(yapA4[0].gainDb).toBe(-28);
    }

    // Story with hasPolishedVo=true AND livePunchlineQuotes must preserve A1_LIVE breakouts + S1_SUBS + -25dB A4_SFX
    const { populateStoryTimeline } = await import("../../server/compiler/storyProposalBuilder");
    const { createEmptyProject } = await import("../schema");
    const doc = createEmptyProject({
      projectId: "test_story_vo_breakout",
      title: "VO + Live Breakout",
      dayFolder: dayDir,
      rawDayFolder: path.join(RAW_VOLUME_ROOT, "videos", path.basename(dayDir)),
      editDir: path.join(dayDir, "cache", "tmp_story"),
      fps: 30,
    });
    const broll = [
      { a: idxDoc.assets.IMG_0001, s: idxDoc.assets.IMG_0001.cleanShots[0] },
      { a: idxDoc.assets.IMG_0002, s: idxDoc.assets.IMG_0002.cleanShots[0] },
    ];
    const built = populateStoryTimeline({
      doc,
      idx: idxDoc,
      broll,
      auditStory: {
        conceptId: "vo_plus_live_01",
        anchorRefId: "ref-story-anchor",
        category: "standalone_feature",
        title: "VO + Live Test",
        hookHeadline: "Cold wind over the col",
        formatHint: "vo_plus_live",
        estimatedSec: 25,
        rationale: "Test breakout preservation",
        draftOutlineOrScript: "Short spoken test.",
        sourceAssetIds: ["IMG_0001", "IMG_0002", "IMG_0010"],
        livePunchlineQuotes: [
          { assetId: "IMG_0010", inSec: 1.0, outSec: 4.5, quote: "word0 word1 word2" },
        ],
      },
      totF: 30 * 20,
      fps: 30,
      hasPolishedVo: true,
      buildAsset: (id, filename, proxyPath, _isStill, durFrames, fps = 30) => ({
        id, filename, kind: "video", proxyPath, durationFrames: durFrames, sourceFps: fps, width: 540, height: 960,
      }),
    });
    expect(built.liveBreakoutWindows).toHaveLength(1);
    expect(doc.tracks.find((t) => t.id === "A1_LIVE")!.items).toHaveLength(1);
    expect(doc.tracks.find((t) => t.id === "S1_SUBS")!.items).toHaveLength(1);
    const storyA4 = doc.tracks.find((t) => t.id === "A4_SFX")!.items;
    expect(storyA4).toHaveLength(1);
    if (storyA4[0].type === "audio") {
      expect(storyA4[0].gainDb).toBe(-25);
    }
  });

  it("Test 8: Section 1B allowManualTemplate unlocks non-AI-cast refs for Populate & Blank Slots while keeping default blind-JS guard", async () => {
    const { dayDir, refId } = setupSyntheticDayFixture();
    // Overwrite day_audit.json so refId is explicitly NOT recommended (aiCastReady === false)
    writeDayAudit(dayDir, {
      dayFolder: dayDir,
      auditedByModel: "test-auditor",
      daySummary: "Audit without ref recommendation.",
      keyMoments: ["Ridge"],
      emergentStories: [],
      rankedYaps: [],
      refRecommendations: [
        { refId, recommended: false, fitScore: 30, physicsCompatible: false, reason: "Missing macro discoveries." },
      ],
    });

    // Without allowManualTemplate, default blind-JS guard still throws
    await expect(
      openDiscoveredProposalInEditor({ dir: dayDir, kind: "reference", refId })
    ).rejects.toThrow(/Blind-JS reference rendering is disabled/i);

    // With blankTemplate: true, opens truly empty timing + music with __blank_slot__ video placeholders (zero blind-JS clip guesses)
    const opened = await openDiscoveredProposalInEditor({
      dir: dayDir,
      kind: "reference",
      refId,
      blankTemplate: true,
    });
    const v1 = opened.project.tracks.find((t) => t.id === "V1_MAIN")!;
    expect(v1.items.length).toBe(2);
    expect(v1.items.every((it) => Boolean(it.needsChange) && it.type === "video" && it.assetId === "__blank_slot__")).toBe(true);
  });

  it("Test 9: Engine A/B/C beatSheet scratch cut emits timed VO guide captions, peak-centered beat assets, and still-photo Ken Burns without duplicate windows", async () => {
    const { dayDir } = setupSyntheticDayFixture();
    writeDayAudit(dayDir, {
      dayFolder: dayDir,
      auditedByModel: "antigravity-neon",
      daySummary: "Clear ridge traverse.",
      keyMoments: ["Morning col", "Lake traverse"],
      emergentStories: [
        {
          conceptId: "ridge_recap_01",
          category: "standalone_feature",
          scriptEngine: "engine_a_escalation",
          title: "Ridge Traverse Recap",
          hookHeadline: "Three passes before noon.",
          formatHint: "vo_plus_live",
          estimatedSec: 18,
          rationale: "Strong visual progression.",
          draftOutlineOrScript: [
            "[GEAR 1 - Quiet trail air]",
            "We started early before the wind picked up along the cold granite ridge.",
            "",
            "[LIVE - IMG_0010] \"word0 word1 word2 word3\"",
            "",
            "By the lake the light softened and the whole valley opened up ahead of us.",
          ].join("\n"),
          beatSheet: [
            {
              beatIndex: 0,
              refBeatRole: "Contradiction hook",
              durationSec: 6.0,
              mode: "vo",
              visualStrategy: "curiosity_gap",
              lineOrQuote: "Fallback hook",
              assetIds: ["IMG_PHOTO_01", "IMG_0001"],
            },
            {
              beatIndex: 1,
              refBeatRole: "Live trail punchline",
              durationSec: 3.5,
              mode: "live_punchline",
              visualStrategy: "live_echo",
              lineOrQuote: "word0 word1 word2 word3",
              assetIds: ["IMG_0010"],
            },
            {
              beatIndex: 2,
              refBeatRole: "Valley payoff",
              durationSec: 6.0,
              mode: "vo",
              visualStrategy: "scenic_breathing",
              lineOrQuote: "Fallback closer",
              assetIds: ["IMG_0003"],
            },
          ],
          sourceAssetIds: ["IMG_PHOTO_01", "IMG_0001", "IMG_0003"],
          livePunchlineQuotes: [
            { assetId: "IMG_0010", inSec: 1.0, outSec: 4.5, quote: "word0 word1 word2 word3" },
          ],
        },
      ],
      rankedYaps: [],
      refRecommendations: [],
    });

    const opened = await openDiscoveredProposalInEditor({
      dir: dayDir,
      kind: "emergent_story",
      storyId: "ridge_recap_01",
    });
    const s1 = opened.project.tracks.find((t) => t.id === "S1_SUBS")!;
    const v1 = opened.project.tracks.find((t) => t.id === "V1_MAIN")!;

    const guidePhrases = s1.items.filter((it) => it.id.startsWith("sub_guide_"));
    const livePhrases = s1.items.filter((it) => it.id.startsWith("sub_live_"));
    expect(guidePhrases.length).toBeGreaterThanOrEqual(2);
    expect(livePhrases).toHaveLength(1);
    const guideText = guidePhrases
      .flatMap((p) => (p.type === "subtitle_phrase" ? p.words.map((w) => w.text) : []))
      .join(" ");
    expect(guideText).toContain("started");
    expect(guideText).toContain("valley");
    expect(guideText).not.toMatch(/\[LIVE|\[GEAR/i);

    const photoItem = v1.items.find((it) => it.type === "photo" && it.assetId === "IMG_PHOTO_01");
    expect(photoItem).toBeDefined();
    if (photoItem?.type === "photo") {
      expect(photoItem.durationInFrames / 30).toBeGreaterThan(2.6);
      expect(photoItem.kenBurns?.endScale).toBe(1.05);
    }

    const lint = lintProject(opened.project);
    expect(lint.issues.filter((i) => i.ruleId === "DUPLICATE_SOURCE_WINDOW")).toHaveLength(0);
  });

  it("Test 10: AI-ranked Yap preserves ReCut dead-air trims and blankTemplate round-trips cleanly through discoverDay overlay", async () => {
    const { dayDir, refId } = setupSyntheticDayFixture();
    // Inject a 2.0s silence gap inside IMG_0010.transcriptWords
    const idxPath = path.join(dayDir, "cache", "clip_index.json");
    const idxDoc = JSON.parse(fs.readFileSync(idxPath, "utf8"));
    const gapWords = [
      ...Array.from({ length: 10 }, (_, i) => ({
        word: `first${i}`,
        start: Number((1.0 + i * 0.5).toFixed(2)),
        end: Number((1.35 + i * 0.5).toFixed(2)),
      })),
      // 2.0s dead-air silence gap between 5.85s and 7.85s
      ...Array.from({ length: 14 }, (_, i) => ({
        word: i === 13 ? "done." : `second${i}`,
        start: Number((7.85 + i * 0.55).toFixed(2)),
        end: Number((8.2 + i * 0.55).toFixed(2)),
      })),
    ];
    idxDoc.assets.IMG_0010.transcriptWords = gapWords;
    fs.writeFileSync(idxPath, JSON.stringify(idxDoc, null, 2));

    writeDayAudit(dayDir, {
      dayFolder: dayDir,
      auditedByModel: "antigravity-neon",
      daySummary: "Audit with ranked yap and non-cast ref.",
      keyMoments: ["Ridge"],
      emergentStories: [],
      rankedYaps: [
        {
          yapId: "IMG_0010_yap_01",
          assetId: "IMG_0010",
          inSec: 0.8,
          outSec: 18.5,
          rank: 1,
          liveAudioWatchability: 4.5,
          hookLine: "Test hook line",
        },
      ],
      refRecommendations: [
        { refId, recommended: false, fitScore: 30, physicsCompatible: false, reason: "Use blank template." },
      ],
    });

    const board1 = discoverDay(dayDir);
    expect(board1.minedYaps[0].internalTrimRangesSec.length).toBeGreaterThanOrEqual(1);
    expect(board1.minedYaps[0].cutDeadAirSec).toBeGreaterThan(1.0);

    const openedYap = await openDiscoveredProposalInEditor({
      dir: dayDir,
      kind: "yap",
      yapId: "IMG_0010_yap_01",
    });
    const yapV1 = openedYap.project.tracks.find((t) => t.id === "V1_MAIN")!;
    expect(yapV1.items.length).toBeGreaterThanOrEqual(2);
    const scales = yapV1.items.map((it) => (it.type === "video" ? it.transform.scale : 1));
    expect(scales).toContain(1.0);
    expect(scales.some((s) => s > 1.05)).toBe(true);

    // Blank template round-trip through discoverDay overlay must never split "__blank_slot__" into "blank_slot__"
    await openDiscoveredProposalInEditor({
      dir: dayDir,
      kind: "reference",
      refId,
      blankTemplate: true,
    });
    const board2 = discoverDay(dayDir);
    const refMatch = board2.referenceMatches.find((r) => r.refId === refId)!;
    expect(refMatch.slots.every((s) => s.unfilled && s.assetId === "")).toBe(true);
    expect(refMatch.matchedSlots).toBe(0);
    expect(refMatch.sampleThumbs).toHaveLength(0);
  });

  it("Test 11: @orenmeetsworld editorial Yap cutting (dropSpans, keptSpans cold-open, brollAssetIds, bridgeTitles) & @susi.ritter day_recap_susi clean audio", async () => {
    const { dayDir } = setupSyntheticDayFixture();
    writeDayAudit(dayDir, {
      dayFolder: dayDir,
      auditedByModel: "antigravity-neon",
      daySummary: "Audit testing editorial yap sculpting and susi recap.",
      keyMoments: ["Ridge"],
      emergentStories: [
        {
          conceptId: "susi_recap_01",
          category: "day_recap",
          scriptEngine: "day_recap_susi",
          title: "Day 4 Recap",
          hookHeadline: "Snow on my tent at freezing.",
          formatHint: "vo_only",
          estimatedSec: 12,
          rationale: "@susi.ritter chronological exposition",
          draftOutlineOrScript: "Day four started with snow on my tent and a long drop into the valley.",
          beatSheet: [
            {
              beatIndex: 0,
              refBeatRole: "Morning tent opener",
              durationSec: 6.0,
              mode: "vo",
              visualStrategy: "b_plot_roadmap",
              lineOrQuote: "Snow on my tent",
              assetIds: ["IMG_0001", "IMG_0002"],
            },
            {
              beatIndex: 1,
              refBeatRole: "Valley drop",
              durationSec: 6.0,
              mode: "vo",
              visualStrategy: "b_plot_roadmap",
              lineOrQuote: "Long drop into the valley",
              assetIds: ["IMG_0003"],
            },
          ],
          sourceAssetIds: ["IMG_0001", "IMG_0002", "IMG_0003"],
        },
      ],
      rankedYaps: [
        {
          yapId: "IMG_0010_yap_01",
          assetId: "IMG_0010",
          inSec: 0.8,
          outSec: 17.5,
          rank: 1,
          liveAudioWatchability: 4.6,
          hookLine: "Instant coffee isn't coffee.",
          corePoint: "Ditching instant coffee for caffeine pills.",
          yapArchetype: "strong_take",
          yapStyle: "visual_overlay",
          dropSpans: [[5.5, 8.5]],
          brollAssetIds: ["IMG_0003"],
          bridgeTitles: [{ atSpanIndex: 1, text: "Here's the actual fix" }],
        },
      ],
      refRecommendations: [],
    });

    // 1. Editorial dropSpans + topic-matched brollAssetIds + V3 bridge title
    const board = discoverDay(dayDir);
    expect(board.minedYaps[0].yapArchetype).toBe("strong_take");
    expect(board.minedYaps[0].yapStyle).toBe("visual_overlay");
    expect(board.minedYaps[0].cutDeadAirSec).toBeGreaterThanOrEqual(2.9);

    const openedYap = await openDiscoveredProposalInEditor({
      dir: dayDir,
      kind: "yap",
      yapId: "IMG_0010_yap_01",
    });
    const yapV1 = openedYap.project.tracks.find((t) => t.id === "V1_MAIN")!;
    const yapV2 = openedYap.project.tracks.find((t) => t.id === "V2_OVERLAY")!;
    const yapV3 = openedYap.project.tracks.find((t) => t.id === "V3_TITLES")!;
    expect(yapV1.items.length).toBeGreaterThanOrEqual(2);
    expect(yapV2.items.length).toBeGreaterThanOrEqual(1);
    expect(yapV2.items[0].type === "video" ? yapV2.items[0].assetId : "").toBe("IMG_0003");
    expect(yapV3.items.some((it) => it.type === "depth_title" && it.headline === "Here's the actual fix")).toBe(true);

    // 2. Non-linear keptSpans cold-open reorder (pull late 14.0-17.0s punchline to 0:00 before 1.0-12.0s body)
    const { compileYapTrialReels } = await import("../../server/compiler/yapMinerCompiler");
    const idxDoc = JSON.parse(fs.readFileSync(path.join(dayDir, "cache", "clip_index.json"), "utf8"));
    idxDoc.assets.IMG_0010.yapCandidates = [
      {
        yapId: "IMG_0010_yap_cold",
        assetId: "IMG_0010",
        inSec: 1.0,
        outSec: 17.0,
        hookLine: "Late hook pulled first.",
        corePoint: "Cold open reorder",
        internalTrimRangesSec: [],
        windContaminated: false,
        yapArchetype: "humor_scenario",
        yapStyle: "walking_candid",
        keptSpans: [
          [14.0, 17.0],
          [1.0, 12.0],
        ],
      },
    ];
    const coldRes = compileYapTrialReels(dayDir, path.join(dayDir, "cache", "cold_out"), idxDoc, 30)[0];
    const coldV1 = coldRes.project.tracks.find((t) => t.id === "V1_MAIN")!;
    expect(coldV1.items.length).toBe(2);
    if (coldV1.items[0].type === "video" && coldV1.items[1].type === "video") {
      expect(coldV1.items[0].trimBeforeFrames).toBe(Math.round(14.0 * 30));
      expect(coldV1.items[1].trimBeforeFrames).toBe(Math.round(1.0 * 30));
    }

    // 3. @susi.ritter day_recap_susi skips A4_SFX ambient noise bed
    const openedRecap = await openDiscoveredProposalInEditor({
      dir: dayDir,
      kind: "emergent_story",
      storyId: "susi_recap_01",
    });
    const recapA4 = openedRecap.project.tracks.find((t) => t.id === "A4_SFX")!;
    expect(recapA4.items).toHaveLength(0);
  });
});
