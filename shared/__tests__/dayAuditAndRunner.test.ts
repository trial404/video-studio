import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DayAuditSchema,
  TokenLedgerSchema,
  computeLiveQuotesHash,
  computeRefSlotsHash,
  findDuplicateStoryTheme,
  lintSpokenVoScript,
} from "../dayAuditSchema";
import { runEphemeralAgent } from "../../server/agentRunner";
import { PROXIES_ROOT, RAW_VIDEOS_ROOT } from "../../server/config";
import { discoverDay, isScenicEligible, listSlotCandidates, renderDiscoveredProposal } from "../../server/discoveryEngine";
import { appendTokenLedgerEntry, readTokenLedger, writeDayAudit } from "../../server/dayAuditStore";
import type { CleanShot, IndexedAsset } from "../clipIndexSchema";
import { CollaborativeLensSchema, EditorCraftReadSchema, computeWhySavedHash } from "../refSchema";
import { ClipGradeSchema, createDefaultClipGrade, createEmptyProject } from "../schema";
import { applyStudioOps } from "../ops";

describe("Phase 2 DayAudit contract, token ledger & no-silent-Codex guard", () => {
  it("validates DayAuditSchema and TokenLedgerSchema cleanly", () => {
    const audit = DayAuditSchema.parse({
      dayFolder: "/tmp/day-test",
      auditedByModel: "antigravity-neon",
      daySummary: "Rainy ridge climb + gear unpacking at refuge.",
      keyMoments: ["Gavarnie mist reveal", "Gear review in refuge"],
      emergentStories: [
        {
          conceptId: "gear_review_01",
          category: "standalone_feature",
          title: "Refuge Gear Unpacking & Wet-Weather Review",
          hookHeadline: "Here is what actually survived 6 hours of Pyrenees rain.",
          formatHint: "vo_plus_live",
          estimatedSec: 52,
          rationale: "3 clips show unpacking wet kit at the refuge table.",
          draftOutlineOrScript: "Open on soaked shell -> show dry bag -> honest verdict.",
          sourceAssetIds: ["IMG_6521"],
        },
      ],
      rankedYaps: [
        {
          yapId: "IMG_6627_y01",
          assetId: "IMG_6627",
          rank: 1,
          liveAudioWatchability: 4.5,
          hookLine: "I thought today was flat.",
          corePoint: "Unexpected 600m climb.",
        },
      ],
      tokenUsage: { inputTokens: 32000, outputTokens: 2400, estimated: true },
    });
    expect(audit.emergentStories).toHaveLength(1);
    expect(audit.rankedYaps[0].liveAudioWatchability).toBe(4.5);

    const ledger = TokenLedgerSchema.parse({
      dayFolder: "/tmp/day-test",
      entries: [
        {
          id: "led_1",
          timestamp: new Date().toISOString(),
          phase: "local_m1_prep",
          provider: "apple_silicon_mps",
          model: "Apple Vision + mlx-whisper-turbo",
          inputTokens: 0,
          outputTokens: 0,
          durationSec: 18.4,
        },
      ],
    });
    expect(ledger.entries[0].inputTokens).toBe(0);
  });

  it("hard-blocks silent Codex fallback when provider='auto'", async () => {
    const prev = process.env.VIDEO_STUDIO_AI_PROVIDER;
    delete process.env.VIDEO_STUDIO_AI_PROVIDER;
    try {
      await expect(
        runEphemeralAgent({ provider: "auto", prompt: "return {}" })
      ).rejects.toThrow(/Silent Codex fallback is disabled/i);
    } finally {
      if (prev !== undefined) process.env.VIDEO_STUDIO_AI_PROVIDER = prev;
    }
  });

  it("keeps carved silent sub-atoms inside talking clips eligible while excluding speech bites", () => {
    const talkingAsset: IndexedAsset = {
      assetId: "IMG_6539",
      filename: "IMG_6539.mp4",
      proxyPath: "/tmp/IMG_6539.mp4",
      durationSec: 20,
      quarantinedZones: [],
      cleanShots: [],
      transcriptWords: Array.from({ length: 18 }, (_, i) => ({ word: `w${i}`, start: 10 + i * 0.3, end: 10.2 + i * 0.3 })),
      yapCandidates: [],
      harvestedAudioPaths: [],
      confidenceFlag: "MIXED_SPEECH_AND_BROLL",
    };

    const silentTrailAtom: CleanShot = {
      selectId: "IMG_6539_s01",
      assetId: "IMG_6539",
      cleanInSec: 0,
      visualPeakSec: 3.5,
      cleanOutSec: 7.5,
      shotScale: "pov_walk",
      motionClass: "forward_walk",
      atomRole: "forward_walk_glide",
      maxHoldSec: 2.2,
      panDirection: "forward",
      hasTalkingFace: false,
      hasVisibleWater: false,
      isWalkingShot: true,
      audioClass: "clean_field_audio",
      horizonTiltDeg: 0,
      transients: [],
      description: "Silent trail walk before turn",
      keywords: ["forward_walk"],
      cinematicScore: 72,
      confidenceFlag: "CONFIRMED_SCENIC_BROLL",
    };

    const speechAtom: CleanShot = {
      ...silentTrailAtom,
      selectId: "IMG_6539_s02",
      cleanInSec: 10,
      visualPeakSec: 13,
      cleanOutSec: 18,
      atomRole: "selfie_speech_bite",
      hasTalkingFace: true,
      confidenceFlag: "CONFIRMED_TALKING_CLIP",
    };

    expect(isScenicEligible(talkingAsset, silentTrailAtom)).toBe(true);
    expect(isScenicEligible(talkingAsset, speechAtom)).toBe(false);
  });

  it("omits hardcoded hiking clichés when dayAudit is absent and renders emergent stories once committed", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vs_day_audit_test_"));
    try {
      const dummyMp4 = path.join(tmpDir, "IMG_0001.mp4");
      fs.writeFileSync(dummyMp4, "stub");
      const cacheDir = path.join(tmpDir, "cache");
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(
        path.join(cacheDir, "clip_index.json"),
        JSON.stringify({
          schemaVersion: 1,
          dayFolder: tmpDir,
          scannedAt: new Date().toISOString(),
          stageBCommitted: false,
          assets: {
            IMG_0001: {
              assetId: "IMG_0001",
              filename: "IMG_0001.mp4",
              proxyPath: dummyMp4,
              durationSec: 10,
              quarantinedZones: [],
              cleanShots: [
                {
                  selectId: "IMG_0001_s01",
                  assetId: "IMG_0001",
                  cleanInSec: 0,
                  visualPeakSec: 3,
                  cleanOutSec: 6,
                  shotScale: "wide_scale",
                  motionClass: "locked_living_texture",
                  atomRole: "locked_living",
                  maxHoldSec: 3.0,
                  panDirection: "none",
                  hasTalkingFace: false,
                  hasVisibleWater: false,
                  isWalkingShot: false,
                  audioClass: "clean_field_audio",
                  horizonTiltDeg: 0,
                  transients: [],
                  description: "Locked ridge mist",
                  keywords: ["locked_living"],
                  cinematicScore: 75,
                  confidenceFlag: "CONFIRMED_SCENIC_BROLL",
                },
              ],
              transcriptWords: [],
              yapCandidates: [],
              harvestedAudioPaths: [],
              confidenceFlag: "CONFIRMED_SCENIC_BROLL",
            },
          },
        })
      );

      appendTokenLedgerEntry(tmpDir, {
        phase: "local_m1_prep",
        provider: "apple_silicon_mps",
        model: "Apple Vision + mlx-whisper-turbo",
        inputTokens: 0,
        outputTokens: 0,
        estimated: false,
        durationSec: 12.3,
        summary: "Test local scan",
      });

      const before = discoverDay(tmpDir);
      expect(before.tokenLedger.localPrepRuns).toBe(1);
      expect(before.tokenLedger.totalInputTokens).toBe(0);
      expect(JSON.stringify(before.storyPackages)).not.toContain("Most route anxiety");

      writeDayAudit(tmpDir, {
        dayFolder: tmpDir,
        auditedByModel: "antigravity-neon",
        daySummary: "Test gear unpack day",
        emergentStories: [
          {
            conceptId: "gear_01",
            category: "standalone_feature",
            title: "Gear Unpacking Breakdown",
            hookHeadline: "What actually worked in the rain.",
            formatHint: "vo_plus_live",
            estimatedSec: 48,
            rationale: "Gear clips detected",
            draftOutlineOrScript: "Beat 1 -> Beat 2",
            sourceAssetIds: ["IMG_0001"],
          },
        ],
        tokenUsage: { inputTokens: 12000, outputTokens: 900, estimated: true },
      });

      const after = discoverDay(tmpDir);
      expect(after.dayAudit?.emergentStories[0].title).toBe("Gear Unpacking Breakdown");
      expect(after.storyPackages.some((p) => p.title === "Gear Unpacking Breakdown")).toBe(true);
      expect(readTokenLedger(tmpDir).totalInputTokens).toBe(12000);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Invariant #1: fast_renderer strips color grading & optical finish on proxy/preview_slice modes", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const pyBin = path.join(repoRoot, ".venv", "bin", "python");
    const out = execFileSync(
      pyBin,
      [
        "-c",
        [
          "import json, sys",
          `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, "python"))})`,
          "from fast_renderer import resolve_proxy_safe_finishing",
          "opt = {'preset': 'chungking_v3', 'halation': 0.55}",
          "print(json.dumps({",
          "  'proxy': resolve_proxy_safe_finishing('proxy', 'ref_moody', opt),",
          "  'slice': resolve_proxy_safe_finishing('preview_slice', 'alpine_crisp', opt),",
          "  'master': resolve_proxy_safe_finishing('master', 'ref_moody', opt),",
          "}))",
        ].join("\n"),
      ],
      { encoding: "utf-8" }
    );
    const res = JSON.parse(out.trim());
    expect(res.proxy).toEqual(["none", null]);
    expect(res.slice).toEqual(["none", null]);
    expect(res.master[0]).toBe("ref_moody");
    expect(res.master[1]?.preset).toBe("chungking_v3");
  });

  it("Invariant #2: blocks blind-JS reference rendering when day has no verified AI cast", async () => {
    const oct7 = path.join(PROXIES_ROOT, "oct 7");
    if (!fs.existsSync(path.join(oct7, "cache", "clip_index.json"))) return;
    const board = discoverDay(oct7);
    const uncastRef = board.referenceMatches.find((r) => !r.aiCastReady && r.slots.length > 0);
    if (!uncastRef) return;
    await expect(
      renderDiscoveredProposal({ dir: oct7, kind: "reference", refId: uncastRef.refId })
    ).rejects.toThrow(/Blind-JS reference rendering is disabled/i);
  });

  it("FCPXML v1.10 bridge: mutes V1 on music-only reels, extracts .m4a from video containers, and exports poeticHook titles", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const pyBin = path.join(repoRoot, ".venv", "bin", "python");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-fcpxml-test-"));
    try {
      const dummyMp4 = path.join(tmpDir, "ref_music_src.mp4");
      execFileSync("ffmpeg", [
        "-y", "-v", "error",
        "-f", "lavfi", "-i", "color=c=black:s=160x160:d=1.5:r=30",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.5",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
        dummyMp4,
      ]);

      const projPath = path.join(tmpDir, "project.json");
      fs.writeFileSync(
        projPath,
        JSON.stringify({
          projectId: "test_music_reel",
          revision: 1,
          meta: { title: "Test Music Reel", dayFolder: "/tmp/oct 9", fps: 30, width: 1080, height: 1920 },
          assets: {
            v1_clip: { id: "v1_clip", kind: "video", filename: "v1.mp4", proxyPath: dummyMp4, durationFrames: 45 },
            ref_audio: { id: "ref_audio", kind: "music", filename: "ref_music_src.mp4", proxyPath: dummyMp4, durationFrames: 45 },
          },
          tracks: [
            {
              id: "V1_MAIN",
              items: [
                {
                  id: "slot_1",
                  type: "video",
                  assetId: "v1_clip",
                  startFrame: 0,
                  durationInFrames: 45,
                  trimBeforeFrames: 0,
                  poeticHook: { words: ["Pyrenees", "feels like a", "dream"] },
                },
              ],
            },
            { id: "A1_LIVE", items: [] },
            { id: "A2_VO", items: [] },
            {
              id: "A3_MUSIC",
              items: [
                { id: "m1", type: "audio", assetId: "ref_audio", startFrame: 0, durationInFrames: 45, trimBeforeFrames: 0, gainDb: -1.5 },
              ],
            },
          ],
        })
      );

      const out = execFileSync(
        pyBin,
        [
          path.join(repoRoot, "python", "otio_export.py"),
          "export",
          "--json-args",
          JSON.stringify({ projectPath: projPath, outputDir: tmpDir, basename: "out_test", onlyFcpxml: true }),
        ],
        { encoding: "utf-8" }
      );
      const resultLine = out.trim().split("\n").reverse().find((l) => l.includes('"event": "result"'))!;
      const parsed = JSON.parse(resultLine).data;
      expect(parsed.v1AudioMuted).toBe(true);
      expect(parsed.extractedAudioFiles).toBe(1);
      expect(parsed.poeticHookTitles).toBe(3);

      const xml = fs.readFileSync(parsed.fcpxmlPath, "utf-8");
      expect(xml).toContain('<event name="oct 9">');
      expect(xml).toContain('<adjust-volume amount="-96dB"/>');
      expect(xml).toContain("out_test_audio/ref_audio.m4a");
      expect(xml).toContain("Hook: Pyrenees");
      expect(fs.existsSync(path.join(tmpDir, "out_test_audio", "ref_audio.m4a"))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Slot Swapper lists motion-matched candidates & pure_halation enforces zero color shift", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const pyBin = path.join(repoRoot, ".venv", "bin", "python");
    const optOut = execFileSync(
      pyBin,
      [
        "-c",
        [
          "import json, sys",
          `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, "python"))})`,
          "from optical_film import resolve_optical_params",
          "print(json.dumps(resolve_optical_params({'preset': 'pure_halation'})))",
        ].join("\n"),
      ],
      { encoding: "utf-8" }
    );
    const params = JSON.parse(optOut.trim());
    expect(params.coolTint).toBe(0);
    expect(params.colorShift).toBe(0);
    expect(params.halationStrength).toBeGreaterThan(0.5);
    expect(params.softness).toBeGreaterThan(0.5);

    const oct9 = path.join(PROXIES_ROOT, "oct 9");
    if (!fs.existsSync(path.join(oct9, "cache", "day_audit.json"))) return;
    const cands = listSlotCandidates({ dir: oct9, refId: "ref-20261217-02-nature", slotIndex: 5 });
    expect(cands.slot.slotIndex).toBe(5);
    expect(cands.recommended.length).toBeGreaterThan(0);
    expect(cands.allProxies.length).toBeGreaterThan(10);
  });

  it("Tab 3 Color & FX: ClipGradeSchema, set_optical_finish undo symmetry, and WYSIWYG Python preview-frame shader", () => {
    // 1. Schema + set_optical_finish op & undo
    const defaultGrade = createDefaultClipGrade();
    const parsedGrade = ClipGradeSchema.parse({
      ...defaultGrade,
      shadows: { x: -0.35, y: -0.25, luma: -0.1 },
      master: { x: 0.1, y: 0.05, luma: 0.08 },
      toneCurve: {
        highlights: 0.35,
        lights: 0.15,
        darks: -0.2,
        shadows: -0.15,
        points: [
          { x: 0, y: 0.05 },
          { x: 0.25, y: 0.20 },
          { x: 0.75, y: 0.84 },
          { x: 1, y: 0.96 },
        ],
      },
      dehaze: 0.42,
      hsl: {
        ...defaultGrade.hsl,
        blue: { hue: -12, sat: 0.35 },
      },
    });
    expect(parsedGrade.dehaze).toBeCloseTo(0.42, 4);
    expect(parsedGrade.toneCurve.highlights).toBeCloseTo(0.35, 4);
    expect(parsedGrade.hsl.blue.hue).toBe(-12);

    const doc = createEmptyProject({
      projectId: "test_finish_grade",
      title: "Finish Test",
      dayFolder: "/tmp/day",
      rawDayFolder: path.join(RAW_VIDEOS_ROOT, "oct 9"),
      editDir: "/tmp/edit",
      fps: 30,
    });
    const applied = applyStudioOps(doc, [
      {
        op: "set_optical_finish",
        opticalFinish: {
          preset: "pure_halation",
          coolTint: 0,
          halationStrength: 1.0,
          softness: 0.95,
          grainStrength: 0.85,
          keepTitlesCrisp: true,
        },
      },
    ]);
    expect(applied.nextDoc.meta.opticalFinish?.preset).toBe("pure_halation");
    expect(applied.nextDoc.meta.opticalFinish?.keepTitlesCrisp).toBe(true);
    const undone = applyStudioOps(applied.nextDoc, applied.inverseOps);
    expect(undone.nextDoc.meta.opticalFinish).toBeUndefined();

    // 2. Python optical_film.py per-clip 4-wheel + 6-band HSL + Dehaze + preview-frame CLI
    const repoRoot = path.resolve(__dirname, "../..");
    const pyBin = path.join(repoRoot, ".venv", "bin", "python");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-finish-test-"));
    try {
      const srcPng = path.join(tmpDir, "src.png");
      const outJpg = path.join(tmpDir, "preview.jpg");
      const pyCheck = execFileSync(
        pyBin,
        [
          "-c",
          [
            "import cv2, json, numpy as np, sys",
            `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, "python"))})`,
            "from optical_film import is_identity_grade, apply_clip_grade_bgr",
            "img = np.zeros((160, 90, 3), dtype=np.uint8)",
            "img[:80, :, :] = [210, 140, 70]  # bright alpine sky (BGR)",
            "img[80:, :, :] = [50, 110, 65]   # shadowed pine slope (BGR)",
            `cv2.imwrite(${JSON.stringify(srcPng)}, img)`,
            "assert is_identity_grade(None) is True",
            `assert is_identity_grade(${JSON.stringify(defaultGrade)}) is True`,
            `assert is_identity_grade(${JSON.stringify(parsedGrade)}) is False`,
            `graded = apply_clip_grade_bgr(img, ${JSON.stringify(parsedGrade)})`,
            "diff = float(np.mean(np.abs(graded.astype(np.float32) - img.astype(np.float32))))",
            "print(json.dumps({'diff': diff, 'shape': list(graded.shape)}))",
          ].join("\n"),
        ],
        { encoding: "utf-8" }
      );
      const parsedPy = JSON.parse(pyCheck.trim());
      expect(parsedPy.shape).toEqual([160, 90, 3]);
      expect(parsedPy.diff).toBeGreaterThan(3.0);

      const cliOut = execFileSync(
        pyBin,
        [
          path.join(repoRoot, "python", "optical_film.py"),
          "preview-frame",
          "--json-args",
          JSON.stringify({
            inputPath: srcPng,
            outputPath: outJpg,
            grade: parsedGrade,
            opticalFinish: { preset: "pure_halation", coolTint: 0, halationStrength: 1.0, softness: 0.95, grainStrength: 0.85 },
            maxDim: 320,
          }),
        ],
        { encoding: "utf-8" }
      );
      expect(cliOut).toContain('"event": "result"');
      expect(fs.existsSync(outJpg)).toBe(true);
      expect(fs.statSync(outJpg).size).toBeGreaterThan(500);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Master Export Hard Guard: resolve_true_master_source never uses /hrp-proxies/ when rawDayFolder is stale", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const pyBin = path.join(repoRoot, ".venv", "bin", "python");
    const oct9ProxyDir = path.join(PROXIES_ROOT, "oct 9");
    const oct9ProxyFile = path.join(oct9ProxyDir, "IMG_6827.mp4");
    const oct9MasterFile = path.join(RAW_VIDEOS_ROOT, "oct 9", "IMG_6827.MOV");
    const pyOut = execFileSync(
      pyBin,
      [
        "-c",
        [
          "import json, sys",
          `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, "python"))})`,
          "from fast_renderer import resolve_true_master_source",
          "from common import resolve_raw_media",
          `asset = {'filename': 'IMG_6827.mp4', 'proxyPath': ${JSON.stringify(oct9ProxyFile)}, 'masterPath': '/Volumes/ORICO/hrp/videos/oct 9/IMG_6827.MOV'}`,
          `p = resolve_true_master_source(asset, '/Volumes/ORICO/hrp/videos/oct 9', ${JSON.stringify(oct9ProxyDir)}, False)`,
          "p2 = resolve_raw_media('/Volumes/ORICO/hrp/videos/oct 9', 'IMG_6827.mp4', is_photo=False)",
          "print(json.dumps({'resolved': str(p) if p else None, 'remapped': str(p2) if p2 else None}))",
        ].join("\n"),
      ],
      { encoding: "utf-8" }
    );
    const parsedOut = JSON.parse(pyOut.trim()) as { resolved: string | null; remapped: string | null };
    if (fs.existsSync(oct9MasterFile)) {
      expect(parsedOut.resolved).toBe(oct9MasterFile);
      expect(parsedOut.remapped).toBe(oct9MasterFile);
    } else {
      // Even when external raw drive is unmounted, NEVER silently resolve a 540p file inside /hrp-proxies/
      expect(parsedOut.resolved).toBeNull();
      expect(parsedOut.remapped).toBeNull();
    }
  });

  it("enforces slotsHash & quotesHash verification gates in writeDayAudit when requireSlotVerification is true", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vs_slot_verify_gate_"));
    try {
      const verifyDir = path.join(tmpDir, "cache", "audit_verify");
      fs.mkdirSync(verifyDir, { recursive: true });
      const refId = "ref-test-gate";
      const slots = [
        { slotIndex: 0, selectId: "IMG_6827_s01", assetId: "IMG_6827", sourceInSec: 34.0, sourceOutSec: 35.8 },
      ];
      const quotes = [
        { storyId: "story_01", assetId: "IMG_6814", inSec: 1.0, outSec: 4.0 },
      ];
      const baseAudit = {
        dayFolder: tmpDir,
        auditedByModel: "antigravity-neon",
        daySummary: "Test verified day audit",
        keyMoments: ["Moment 1"],
        emergentStories: [
          {
            conceptId: "story_01",
            anchorRefId: "ref-story-anchor",
            category: "day_recap",
            title: "Test Story",
            hookHeadline: "Test hook",
            formatHint: "vo_plus_live",
            estimatedSec: 45,
            sourceAssetIds: ["IMG_6814"],
            livePunchlineQuotes: [{ assetId: "IMG_6814", inSec: 1.0, outSec: 4.0, quote: "Nice light today." }],
          },
        ],
        rankedYaps: [],
        refRecommendations: [
          {
            refId,
            recommended: true,
            fitScore: 90,
            physicsCompatible: true,
            slotOverrides: slots,
          },
        ],
      };

      // 1. Missing ref verify artifact -> throws SLOT_VERIFICATION_REQUIRED
      expect(() => writeDayAudit(tmpDir, baseAudit, { requireSlotVerification: true, recordLedger: false })).toThrow(
        /SLOT_VERIFICATION_REQUIRED/
      );

      const stripPath = path.join(verifyDir, `${refId}_verify.jpg`);
      fs.writeFileSync(stripPath, "fake-jpg");
      const verifyJsonPath = path.join(verifyDir, `${refId}_verify.json`);

      // 2. physicsPass: false -> throws SLOT_VERIFICATION_REQUIRED
      fs.writeFileSync(
        verifyJsonPath,
        JSON.stringify({
          verifiedAt: new Date().toISOString(),
          slotsHash: computeRefSlotsHash(refId, slots),
          stripPath,
          physicsPass: false,
          warningCount: 0,
        })
      );
      expect(() => writeDayAudit(tmpDir, baseAudit, { requireSlotVerification: true, recordLedger: false })).toThrow(
        /SLOT_VERIFICATION_REQUIRED/
      );

      // 3. Valid ref verify artifact, but missing speech_verify.json for livePunchlineQuotes -> throws SPEECH_VERIFICATION_REQUIRED
      fs.writeFileSync(
        verifyJsonPath,
        JSON.stringify({
          verifiedAt: new Date().toISOString(),
          slotsHash: computeRefSlotsHash(refId, slots),
          stripPath,
          physicsPass: true,
          warningCount: 1,
        })
      );
      expect(() => writeDayAudit(tmpDir, baseAudit, { requireSlotVerification: true, recordLedger: false })).toThrow(
        /SPEECH_VERIFICATION_REQUIRED/
      );

      // 4. Add valid speech_verify.json -> succeeds and stamps rec.verification
      const speechStripPath = path.join(verifyDir, "speech_verify.jpg");
      fs.writeFileSync(speechStripPath, "fake-speech-jpg");
      fs.writeFileSync(
        path.join(verifyDir, "speech_verify.json"),
        JSON.stringify({
          verifiedAt: new Date().toISOString(),
          quotesHash: computeLiveQuotesHash(quotes),
          stripPath: speechStripPath,
          physicsPass: true,
          warningCount: 0,
        })
      );
      const res = writeDayAudit(tmpDir, baseAudit, { requireSlotVerification: true, recordLedger: false });
      expect(res.audit.refRecommendations[0].verification?.slotsHash).toBe(computeRefSlotsHash(refId, slots));
      expect(res.audit.refRecommendations[0].verification?.physicsPass).toBe(true);
      expect(res.audit.refRecommendations[0].verification?.warningCount).toBe(1);

      // 5. Tweak sourceInSec by +0.5s after verification -> stale slotsHash throws SLOT_VERIFICATION_REQUIRED
      const tweaked = structuredClone(baseAudit);
      tweaked.refRecommendations[0].slotOverrides[0].sourceInSec = 34.5;
      expect(() => writeDayAudit(tmpDir, tweaked, { requireSlotVerification: true, recordLedger: false })).toThrow(
        /SLOT_VERIFICATION_REQUIRED/
      );

      // 6. When clip_index.json exists with stageBCommitted=false -> throws STAGE_B_GRID_AUDIT_REQUIRED
      const idxPath = path.join(tmpDir, "cache", "clip_index.json");
      fs.writeFileSync(
        idxPath,
        JSON.stringify({ schemaVersion: 1, dayFolder: tmpDir, scannedAt: new Date().toISOString(), stageBCommitted: false, assets: {} })
      );
      expect(() => writeDayAudit(tmpDir, baseAudit, { requireSlotVerification: true, recordLedger: false })).toThrow(
        /STAGE_B_GRID_AUDIT_REQUIRED/
      );
      fs.writeFileSync(
        idxPath,
        JSON.stringify({ schemaVersion: 1, dayFolder: tmpDir, scannedAt: new Date().toISOString(), stageBCommitted: true, assets: {} })
      );
      expect(writeDayAudit(tmpDir, baseAudit, { requireSlotVerification: true, recordLedger: false }).audit.refRecommendations[0].verification?.physicsPass).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Milestone 3: lintSpokenVoScript passes real Day 2/3 spoken voice, rejects AI slop, and catches duplicate shipped themes", () => {
    const realDay2Vo =
      "Something I've noticed as I've gotten older is how transactional life becomes after your 20s. Everything turns into a schedule or a box to check off. And early on day two, I met another solo hiker doing the Hexatrek.";
    expect(lintSpokenVoScript(realDay2Vo)).toEqual([]);

    const aiSlopVo =
      "It's not just a mountain pass, it's a mirror for the soul — a quiet reminder that stillness costs nothing — and we keep chasing the summit.";
    const issues = lintSpokenVoScript(aiSlopVo);
    expect(issues.some((i) => i.includes("EM_DASH_OVERUSE"))).toBe(true);
    expect(issues.some((i) => i.includes("AI_CONTRAST_FORMULA"))).toBe(true);

    const shipped = [
      {
        projectId: "01-day3-camera-abstraction",
        daySlug: "day-03-oct-07",
        title: "Day 3 — A Photo Is Just an Abstraction",
        summary: "College roommate who chased Instagrammable photos instead of being present.",
        keywords: ["photo", "abstraction", "roommate", "instagram", "camera", "photography"],
      },
    ];
    const dup = findDuplicateStoryTheme(
      {
        title: "The Instagram Photographer Trap",
        hookHeadline: "A photo is just an abstraction of the experience.",
        rationale: "Reminds me of my college roommate chasing Instagram photography.",
      },
      shipped
    );
    expect(dup?.theme.projectId).toBe("01-day3-camera-abstraction");

    const fresh = findDuplicateStoryTheme(
      {
        title: "Fool's Gold in Cirque de Gavarnie",
        hookHeadline: "I broke open rocks as a kid looking for pyrite.",
        rationale: "Picked up flaky marcasite along the limestone switchback.",
      },
      shipped
    );
    expect(fresh).toBeNull();

    // Enforce inside writeDayAudit with checkStoryQuality: true
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vs_story_quality_"));
    try {
      expect(() =>
        writeDayAudit(
          tmpDir,
          {
            dayFolder: tmpDir,
            auditedByModel: "antigravity-neon",
            daySummary: "Test day",
            emergentStories: [
              {
                conceptId: "slop_01",
                anchorRefId: "ref-test",
                category: "standalone_feature",
                title: "Mountain Stillness",
                hookHeadline: "Quiet ridge",
                formatHint: "vo_only",
                estimatedSec: 40,
                draftOutlineOrScript: aiSlopVo,
                beatSheet: [
                  {
                    beatIndex: 0,
                    refBeatRole: "hook",
                    durationSec: 4.0,
                    mode: "vo",
                    lineOrQuote: "Quiet ridge.",
                    assetIds: ["IMG_0001"],
                  },
                ],
              },
            ],
            rankedYaps: [],
            refRecommendations: [],
          },
          { recordLedger: false, checkStoryQuality: true, shippedThemesOverride: shipped }
        )
      ).toThrow(/VO_SLOP_REJECTED/);

      expect(() =>
        writeDayAudit(
          tmpDir,
          {
            dayFolder: tmpDir,
            auditedByModel: "antigravity-neon",
            daySummary: "Test day",
            emergentStories: [
              {
                conceptId: "dup_01",
                anchorRefId: "ref-test",
                category: "standalone_feature",
                title: "Camera Abstraction and Instagram Roommate",
                hookHeadline: "A photo is just an abstraction.",
                formatHint: "vo_only",
                estimatedSec: 40,
                draftOutlineOrScript: realDay2Vo,
              },
            ],
            rankedYaps: [],
            refRecommendations: [],
          },
          { recordLedger: false, checkStoryQuality: true, shippedThemesOverride: shipped }
        )
      ).toThrow(/DUPLICATE_STORY_THEME/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("computeRefSlotsHash matches Python 1:1 with playbackRate slow-mo and BLANK slots", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const pyBin = path.join(repoRoot, ".venv", "bin", "python");
    const slots = [
      { slotIndex: 0, assetId: "IMG_6799", sourceInSec: 1.5, sourceOutSec: 3.1, playbackRate: 0.75 },
      { slotIndex: 1, assetId: "IMG_6827", sourceInSec: 34.0, sourceOutSec: 38.0, playbackRate: 1.0 },
      { slotIndex: 2, unfilled: true, assetId: "", sourceInSec: 0, sourceOutSec: 0 },
    ];
    const tsHash = computeRefSlotsHash("ref-instagram-de4yhptiboo", slots);
    const pyHash = execFileSync(
      pyBin,
      [
        "-c",
        [
          "import json, sys",
          `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, "python"))})`,
          "from verify_audit_slots import compute_ref_slots_hash",
          `print(compute_ref_slots_hash('ref-instagram-de4yhptiboo', json.loads(${JSON.stringify(JSON.stringify(slots))})))`,
        ].join("\n"),
      ],
      { encoding: "utf-8" }
    ).trim();
    expect(tsHash).toBe(pyHash);
    // Backwards-compatible: omitting playbackRate equals playbackRate=1.0
    const tsDefault = computeRefSlotsHash("ref-test", [{ slotIndex: 0, assetId: "IMG_1", sourceInSec: 1, sourceOutSec: 2 }]);
    const tsOne = computeRefSlotsHash("ref-test", [{ slotIndex: 0, assetId: "IMG_1", sourceInSec: 1, sourceOutSec: 2, playbackRate: 1.0 }]);
    expect(tsDefault).toBe(tsOne);
  });

  it("2-Pass Reference Lens: parses editorCraftRead + collaborativeLens and detects whySavedHash staleness", () => {
    const whyV1 = "Still tripod, tiny 5-10% human looking at a vast vista; seated overlooks work great.";
    const whyV2 = "Still tripod, tiny 5-10% human looking at a vast vista; dusk light preferred.";
    const craft = EditorCraftReadSchema.parse({
      summary: "Six locked-off tripod holds synced to lyric phrases.",
      cameraPhysics: "Zero handheld movement.",
      framingAndScale: "Wide mountain landscape, 5-10% human scale.",
      literalElements: "Person draped face-down over foreground boulders.",
    });
    const lens = CollaborativeLensSchema.parse({
      targetSentiment: "Slow contemplative awe with tiny motionless human scale.",
      keepFromCraft: "Locked tripod, 5-10% human scale, 1.8-2.5s lyric holds.",
      demoteAsIncidental: "Face-down comedic pose (seated/standing calm holds substitute cleanly).",
      whatMakesAClipServeThis: "Locked tripod vista with motionless tiny figure facing mountain.",
      whatBreaksTheSentiment: "Handheld wobble or close-up talking face.",
      matchMode: "visual_grammar",
      whySavedHash: computeWhySavedHash(whyV1),
      updatedBy: "ai",
    });
    expect(craft.cameraPhysics).toContain("Zero handheld");
    expect(lens.whySavedHash).toBe(computeWhySavedHash(`  ${whyV1}  `));
    expect(lens.whySavedHash).not.toBe(computeWhySavedHash(whyV2));
  });
});
