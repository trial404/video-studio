import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CleanShotSchema, DayClipIndexSchema, type CleanShot, type DayClipIndex, type IndexedAsset } from "../clipIndexSchema";
import { computeLiveQuotesHash, computeRefSlotsHash } from "../dayAuditSchema";
import { ensureGranularSubShots, isScenicEligible } from "../../server/discoveryEngine";

describe("Fast M1 Indexer Heuristics, Junk Rejection & Sub-Shot Stability", () => {
  it("strips IMG_6853 stock 'Thank you.' islands and IMG_6778 4x phrase loops while keeping real speech", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const pyBin = path.join(repoRoot, ".venv", "bin", "python");
    const out = execFileSync(
      pyBin,
      [
        "-c",
        [
          "import json, sys",
          `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, "python"))})`,
          "from clip_heuristics import filter_whisper_words, classify_ground_or_junk_shot, infer_shot_scale, merge_and_cap_clean_shots",
          "img_6853 = [",
          "  {'word': 'Thank', 'start': 7.7, 'end': 9.1}, {'word': 'you.', 'start': 9.1, 'end': 9.1},",
          "  {'word': 'Thank', 'start': 37.02, 'end': 38.42}, {'word': 'you.', 'start': 38.42, 'end': 39.02},",
          "  {'word': 'Thank', 'start': 68.42, 'end': 68.7}, {'word': 'you.', 'start': 68.7, 'end': 68.84},",
          "]",
          "img_6778 = [",
          "  {'word': 'And', 'start': 0, 'end': 0.72}, {'word': \"I'm\", 'start': 0.72, 'end': 0.92}, {'word': 'just', 'start': 0.92, 'end': 2.26}, {'word': 'going', 'start': 2.26, 'end': 2.26}, {'word': 'to...', 'start': 2.26, 'end': 2.28},",
          "  {'word': 'and', 'start': 2.28, 'end': 2.42}, {'word': \"I'm\", 'start': 2.42, 'end': 4.32}, {'word': 'just', 'start': 4.32, 'end': 5.06}, {'word': 'going', 'start': 5.06, 'end': 5.06}, {'word': 'to...', 'start': 5.06, 'end': 5.06},",
          "  {'word': 'and', 'start': 5.06, 'end': 5.06}, {'word': \"I'm\", 'start': 5.06, 'end': 6.92}, {'word': 'just', 'start': 6.92, 'end': 6.92}, {'word': 'going', 'start': 6.92, 'end': 6.96}, {'word': 'to...', 'start': 6.96, 'end': 7.0},",
          "  {'word': 'and', 'start': 7.0, 'end': 7.04}, {'word': \"I'm\", 'start': 7.04, 'end': 7.52}, {'word': 'just', 'start': 7.52, 'end': 7.52}, {'word': 'going', 'start': 7.52, 'end': 7.52}, {'word': 'to...', 'start': 7.52, 'end': 7.52},",
          "]",
          "real_speech = [",
          "  {'word': 'We', 'start': 0.4, 'end': 0.6}, {'word': 'just', 'start': 0.6, 'end': 0.85}, {'word': 'reached', 'start': 0.85, 'end': 1.2},",
          "  {'word': 'the', 'start': 1.2, 'end': 1.35}, {'word': 'col.', 'start': 1.35, 'end': 1.75}, {'word': 'Thank', 'start': 2.1, 'end': 2.4},",
          "  {'word': 'you', 'start': 2.4, 'end': 2.65}, {'word': 'for', 'start': 2.65, 'end': 2.85}, {'word': 'the', 'start': 2.85, 'end': 2.98},",
          "  {'word': 'hot', 'start': 2.98, 'end': 3.25}, {'word': 'coffee', 'start': 3.25, 'end': 3.65}, {'word': 'earlier.', 'start': 3.65, 'end': 4.15},",
          "]",
          "ground_res = classify_ground_or_junk_shot(",
          "  has_face=False, mean_luma=94.7, contrast=56.1, mean_sat=62.7, top_bot_luma_diff=8.9,",
          "  upper_struct_lines=0, top_lap_var=2444.0, bot_lap_var=1257.0, med_mag=7.14, med_top_mag=6.67, med_bot_mag=7.99,",
          "  p90_jerk=3.1, quarantined_ratio=0.66, base_score=77.9,",
          ")",
          "merged = merge_and_cap_clean_shots([",
          "  {'selectId': 's1', 'assetId': 'IMG_0025', 'cleanInSec': 0.25, 'visualPeakSec': 1.5, 'cleanOutSec': 2.6, 'atomRole': 'forward_walk_glide', 'motionClass': 'forward_walk', 'hasTalkingFace': False, 'cinematicScore': 63.1},",
          "  {'selectId': 's2', 'assetId': 'IMG_0025', 'cleanInSec': 2.6, 'visualPeakSec': 3.8, 'cleanOutSec': 5.0, 'atomRole': 'forward_walk_glide', 'motionClass': 'forward_walk', 'hasTalkingFace': False, 'cinematicScore': 64.0},",
          "  {'selectId': 's3', 'assetId': 'IMG_0025', 'cleanInSec': 5.0, 'visualPeakSec': 6.2, 'cleanOutSec': 7.4, 'atomRole': 'forward_walk_glide', 'motionClass': 'forward_walk', 'hasTalkingFace': False, 'cinematicScore': 63.1},",
          "], max_scenic=3)",
          "print(json.dumps({",
          "  'f6853': filter_whisper_words(img_6853, 89.79),",
          "  'f6778': filter_whisper_words(img_6778, 9.62),",
          "  'fRealCount': len(filter_whisper_words(real_speech, 12.0)),",
          "  'ground': list(ground_res),",
          "  'scaleTight': infer_shot_scale({'x': 0.3, 'y': 0.2, 'w': 0.3, 'h': 0.32}, 0.4, 1.2, False, 0.4),",
          "  'scaleWalk': infer_shot_scale(None, 2.2, 1.3, True, 0.35),",
          "  'mergedCount': len(merged),",
          "}))",
        ].join("\n"),
      ],
      { encoding: "utf-8" }
    );
    const parsed = JSON.parse(out.trim());
    expect(parsed.f6853).toEqual([]);
    expect(parsed.f6778).toEqual([]);
    expect(parsed.fRealCount).toBe(12);
    expect(parsed.ground[0]).toBe("SKIP_FILLER");
    expect(parsed.ground[1]).toBe("accidental_ground_plane");
    expect(parsed.ground[2]).toBeLessThanOrEqual(24);
    expect(parsed.scaleTight).toBe("tight_detail");
    expect(parsed.scaleWalk).toBe("pov_walk");
    expect(parsed.mergedCount).toBe(1);
  });

  it("parses junkReason on CleanShotSchema and blocks SKIP_FILLER ground shots in isScenicEligible()", () => {
    const shot = CleanShotSchema.parse({
      selectId: "IMG_6860_s01",
      assetId: "IMG_6860",
      cleanInSec: 0.3,
      visualPeakSec: 1.72,
      cleanOutSec: 1.72,
      shotScale: "wide_scale",
      motionClass: "pan_right",
      atomRole: "mid_pan_glide",
      hasTalkingFace: false,
      hasVisibleWater: false,
      isWalkingShot: false,
      audioClass: "clean_field_audio",
      horizonTiltDeg: 0,
      visualTier: "SKIP_FILLER",
      junkReason: "accidental_ground_plane",
      cinematicScore: 22.0,
      confidenceFlag: "CONFIRMED_SCENIC_BROLL",
    });
    expect(shot.junkReason).toBe("accidental_ground_plane");
    expect(shot.visualTier).toBe("SKIP_FILLER");

    const asset: IndexedAsset = {
      assetId: "IMG_6860",
      filename: "IMG_6860.mp4",
      proxyPath: "/tmp/IMG_6860.mp4",
      durationSec: 6.42,
      quarantinedZones: [],
      cleanShots: [shot],
      yapCandidates: [],
      harvestedAudioPaths: [],
      confidenceFlag: "CONFIRMED_SCENIC_BROLL",
    };
    expect(isScenicEligible(asset, shot)).toBe(false);
  });

  it("ensureGranularSubShots preserves >5.2s atoms with atomRole intact and performs zero disk writes", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vs_granular_guard_"));
    try {
      const cacheIndex = path.join(tmpDir, "cache", "clip_index.json");
      const longAtom: CleanShot = {
        selectId: "IMG_0025_s01",
        assetId: "IMG_0025",
        cleanInSec: 0.25,
        visualPeakSec: 4.8,
        cleanOutSec: 9.6,
        shotScale: "pov_walk",
        motionClass: "forward_walk",
        atomRole: "forward_walk_glide",
        hasTalkingFace: false,
        hasVisibleWater: false,
        isWalkingShot: true,
        audioClass: "clean_field_audio",
        horizonTiltDeg: 0,
        transients: [],
        description: "Single clean walk glide",
        keywords: ["forward_walk", "forward_walk_glide"],
        cinematicScore: 63.1,
        confidenceFlag: "CONFIRMED_SCENIC_BROLL",
      };
      const idx: DayClipIndex = DayClipIndexSchema.parse({
        schemaVersion: 1,
        dayFolder: tmpDir,
        scannedAt: new Date().toISOString(),
        stageBCommitted: false,
        assets: {
          IMG_0025: {
            assetId: "IMG_0025",
            filename: "IMG_0025.mp4",
            proxyPath: path.join(tmpDir, "IMG_0025.mp4"),
            durationSec: 9.92,
            quarantinedZones: [],
            cleanShots: [longAtom],
            yapCandidates: [],
            harvestedAudioPaths: [],
          },
        },
      });

      const out = ensureGranularSubShots(tmpDir, idx);
      expect(out.assets.IMG_0025.cleanShots).toHaveLength(1);
      expect(out.assets.IMG_0025.cleanShots[0].cleanOutSec).toBe(9.6);
      expect(fs.existsSync(cacheIndex)).toBe(false);

      // Legacy pre-atom index fallback splits purely in-memory with zero disk writes
      const legacyShot: CleanShot = { ...longAtom, atomRole: undefined };
      const legacyIdx: DayClipIndex = {
        ...idx,
        assets: {
          IMG_0025: { ...idx.assets.IMG_0025, cleanShots: [legacyShot] },
        },
      };
      const legacyOut = ensureGranularSubShots(tmpDir, legacyIdx);
      expect(legacyOut.assets.IMG_0025.cleanShots.length).toBeGreaterThan(1);
      expect(legacyIdx.assets.IMG_0025.cleanShots).toHaveLength(1);
      expect(fs.existsSync(cacheIndex)).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("matches Python FNV-1a slotsHash & quotesHash bit-for-bit and separates mixed sub-atom windows", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const pyBin = path.join(repoRoot, ".venv", "bin", "python");
    const slots = [
      { slotIndex: 2, assetId: "IMG_6858", sourceInSec: 39.25, sourceOutSec: 41.25 },
      { slotIndex: 0, assetId: "IMG_6827", sourceInSec: 34.0, sourceOutSec: 35.8 },
      { slotIndex: 1, assetId: "IMG_6853", sourceInSec: 12.125, sourceOutSec: 14.5 },
    ];
    const quotes = [
      { storyId: "story_b", assetId: "IMG_6814", inSec: 1.2, outSec: 4.8 },
      { storyId: "story_a", assetId: "IMG_6794", inSec: 0.5, outSec: 3.125 },
    ];
    const tsSlotsHash = computeRefSlotsHash("ref-instagram-dcfhd5utoik", slots);
    const tsQuotesHash = computeLiveQuotesHash(quotes);

    const out = execFileSync(
      pyBin,
      [
        "-c",
        [
          "import json, sys",
          `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, "python"))})`,
          "from verify_audit_slots import compute_ref_slots_hash, compute_live_quotes_hash",
          "from clip_heuristics import classify_ground_or_junk_shot",
          `slots = ${JSON.stringify(slots)}`,
          `quotes = ${JSON.stringify(quotes)}`,
          "early_clean = classify_ground_or_junk_shot(",
          "  has_face=False, mean_luma=120.0, contrast=52.0, mean_sat=68.0, top_bot_luma_diff=64.0,",
          "  upper_struct_lines=1, top_lap_var=420.0, bot_lap_var=1200.0, med_mag=0.35, med_top_mag=0.3, med_bot_mag=0.4,",
          "  p90_jerk=0.8, quarantined_ratio=0.1, base_score=79.5, skin_ratio=0.02",
          ")",
          "late_ground = classify_ground_or_junk_shot(",
          "  has_face=False, mean_luma=95.0, contrast=48.0, mean_sat=34.0, top_bot_luma_diff=9.0,",
          "  upper_struct_lines=0, top_lap_var=2600.0, bot_lap_var=2100.0, med_mag=4.2, med_top_mag=4.0, med_bot_mag=4.4,",
          "  p90_jerk=3.5, quarantined_ratio=0.45, base_score=79.5, skin_ratio=0.0",
          ")",
          "macro_rock = classify_ground_or_junk_shot(",
          "  has_face=False, mean_luma=126.0, contrast=45.0, mean_sat=32.0, top_bot_luma_diff=8.0,",
          "  upper_struct_lines=0, top_lap_var=1600.0, bot_lap_var=1500.0, med_mag=0.35, med_top_mag=0.3, med_bot_mag=0.4,",
          "  p90_jerk=0.7, quarantined_ratio=0.0, base_score=80.6, skin_ratio=0.68",
          ")",
          "print(json.dumps({",
          "  'pySlotsHash': compute_ref_slots_hash('ref-instagram-dcfhd5utoik', slots),",
          "  'pyQuotesHash': compute_live_quotes_hash(quotes),",
          "  'earlyClean': list(early_clean),",
          "  'lateGround': list(late_ground),",
          "  'macroRock': list(macro_rock),",
          "}))",
        ].join("\n"),
      ],
      { encoding: "utf-8" }
    );
    const parsed = JSON.parse(out.trim());
    expect(parsed.pySlotsHash).toBe(tsSlotsHash);
    expect(parsed.pyQuotesHash).toBe(tsQuotesHash);
    expect(parsed.earlyClean[0]).toBeNull();
    expect(parsed.lateGround[0]).toBe("SKIP_FILLER");
    expect(parsed.lateGround[1]).toBe("accidental_ground_plane");
    expect(parsed.lateGround[2]).toBeLessThanOrEqual(22);
    expect(parsed.macroRock[0]).toBeNull();
  });

  it("Milestone 4: batches Apple Vision across 16 clips, queries SQLite FTS5 Media Brain across domains, and prepares/applies gemini-4-hydrogen batch JSONL", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const pyBin = path.join(repoRoot, ".venv", "bin", "python");
    const out = execFileSync(
      pyBin,
      [
        "-c",
        [
          "import json, sys, tempfile",
          "from pathlib import Path",
          `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, "python"))})`,
          `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, "scripts"))})`,
          "import clip_scanner",
          "from media_brain import sync_day_index_to_brain, set_asset_vetting_flags, search_media_brain",
          "from tag_library_batch import prepare_batch_jsonl, apply_batch_results, MODEL_ID, THINKING_LEVEL",
          "assert clip_scanner.VISION_BATCH_CLIPS == 16",
          "with tempfile.TemporaryDirectory(prefix='vs_m4_') as td:",
          "  root = Path(td)",
          "  db = root / 'library.db'",
          "  out_day = root / 'hrp-proxies' / 'oct 9'",
          "  fit_day = root / 'training-proxies' / 'push-day'",
          "  for d in (out_day / 'cache', fit_day / 'cache'): d.mkdir(parents=True, exist_ok=True)",
          "  g1 = out_day / 'cache' / 'g1.jpg'; g1.write_bytes(b'\\xff\\xd8\\xff\\xd9')",
          "  g2 = fit_day / 'cache' / 'g2.jpg'; g2.write_bytes(b'\\xff\\xd8\\xff\\xd9')",
          "  out_doc = {'schemaVersion': 1, 'dayFolder': str(out_day), 'scannedAt': '2026-12-22T00:00:00Z', 'stageBCommitted': False, 'assets': {",
          "    'IMG_01': {'assetId':'IMG_01','filename':'IMG_01.mp4','proxyPath':str(out_day/'IMG_01.mp4'),'durationSec':12.0,'sourceFps':30.0,'transcriptWords':[],'cleanShots':[",
          "      {'selectId':'IMG_01_s01','cleanInSec':1.0,'visualPeakSec':3.0,'cleanOutSec':7.0,'shotScale':'wide_scale','motionClass':'locked_living_texture','visualTier':'HERO','cinematicScore':88,'hasTalkingFace':False,'hasVisibleWater':True,'description':'Limestone cirque waterfall','keywords':['waterfall','gavarnie'],'gridPath':str(g1)}",
          "    ]}",
          "  }}",
          "  fit_doc = {'schemaVersion': 1, 'dayFolder': str(fit_day), 'scannedAt': '2026-12-22T00:00:00Z', 'stageBCommitted': False, 'assets': {",
          "    'GYM_01': {'assetId':'GYM_01','filename':'GYM_01.mp4','proxyPath':str(fit_day/'GYM_01.mp4'),'durationSec':9.0,'sourceFps':60.0,'transcriptWords':[],'cleanShots':[",
          "      {'selectId':'GYM_01_s01','cleanInSec':0.5,'visualPeakSec':2.5,'cleanOutSec':6.5,'shotScale':'medium_subject','motionClass':'static_subject','visualTier':'USABLE','cinematicScore':72,'hasTalkingFace':False,'hasVisibleWater':False,'description':'Weighted pullup set','keywords':['pullup','gym'],'gridPath':str(g2)}",
          "    ]}",
          "  }}",
          "  (out_day/'cache'/'clip_index.json').write_text(json.dumps(out_doc))",
          "  (fit_day/'cache'/'clip_index.json').write_text(json.dumps(fit_doc))",
          "  sync_day_index_to_brain(out_day, out_doc, db_path=db)",
          "  sync_day_index_to_brain(fit_day, fit_doc, db_path=db)",
          "  res_fit = search_media_brain({'query': 'pullup', 'domain': 'fitness'}, db_path=db)",
          "  res_out = search_media_brain({'query': 'waterfall', 'domain': 'outdoor'}, db_path=db)",
          "  # Test rejectedAsset preservation across re-sync",
          "  set_asset_vetting_flags(fit_day, 'GYM_01', rejected_asset=True, db_path=db)",
          "  sync_day_index_to_brain(fit_day, fit_doc, db_path=db)",
          "  res_fit_after_rej = search_media_brain({'query': 'pullup', 'domain': 'fitness'}, db_path=db)",
          "  # Test standalone gemini-4-hydrogen batch prepare + apply (0 spend)",
          "  req_jsonl = root / 'req.jsonl'",
          "  prep = prepare_batch_jsonl(db, req_jsonl, domain='outdoor', limit=10)",
          "  first_req = json.loads(req_jsonl.read_text().splitlines()[0])",
          "  res_jsonl = root / 'res.jsonl'",
          "  res_jsonl.write_text(json.dumps({'key': first_req['key'], 'parsed': {'shotScale': 'wide_scale', 'visualTier': 'HERO', 'hasTalkingFace': False, 'hasVisibleWater': True, 'isWalkingShot': False, 'description': 'Gavarnie cliff waterfall at dawn', 'keywords': ['gavarnie', 'cliff', 'waterfall']}}) + '\\n')",
          "  app = apply_batch_results(res_jsonl, db)",
          "  res_vetted = search_media_brain({'query': 'dawn', 'onlyVetted': True}, db_path=db)",
          "  print(json.dumps({",
          "    'model': MODEL_ID, 'thinking': THINKING_LEVEL,",
          "    'fitHits': res_fit['totalMatches'], 'outHits': res_out['totalMatches'],",
          "    'fitAfterRej': res_fit_after_rej['totalMatches'],",
          "    'prepWritten': prep['requestsWritten'], 'reqModel': first_req['request']['model'],",
          "    'reqThinking': first_req['request']['generation_config']['thinking_config']['thinking_level'],",
          "    'appliedShots': app['updatedShots'], 'vettedHits': res_vetted['totalMatches'],",
          "    'engine': res_vetted['engine']",
          "  }))",
        ].join("\n"),
      ],
      { encoding: "utf-8" }
    );
    const parsed = JSON.parse(out.trim());
    expect(parsed.model).toBe("gemini-4-hydrogen");
    expect(parsed.thinking).toBe("low");
    expect(parsed.fitHits).toBe(1);
    expect(parsed.outHits).toBe(1);
    expect(parsed.fitAfterRej).toBe(0);
    expect(parsed.prepWritten).toBe(1);
    expect(parsed.reqModel).toBe("gemini-4-hydrogen");
    expect(parsed.reqThinking).toBe("low");
    expect(parsed.appliedShots).toBe(1);
    expect(parsed.vettedHits).toBe(1);
    expect(parsed.engine).toBe("sqlite_fts5");
  });
});
