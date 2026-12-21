import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DayClipIndex } from "../clipIndexSchema";
import { lintProject } from "../editorialLinter";
import { createEmptyProject, type ProjectDocument } from "../schema";

function makeCleanProject(): ProjectDocument {
  const doc = createEmptyProject({
    projectId: "test-clean",
    title: "Clean Test",
    dayFolder: "/tmp/day",
    rawDayFolder: "/tmp/raw",
    editDir: "/tmp/edit",
    fps: 24,
  });
  doc.assets["clip_1"] = {
    id: "clip_1",
    filename: "clip_1.mp4",
    kind: "video",
    proxyPath: "/tmp/clip_1.mp4",
    durationFrames: 240,
    sourceFps: 24,
    width: 540,
    height: 960,
  };
  doc.tracks.find((t) => t.id === "V1_MAIN")!.items.push({
    id: "v1_1",
    trackId: "V1_MAIN",
    type: "video",
    assetId: "clip_1",
    startFrame: 0,
    durationInFrames: 120,
    trimBeforeFrames: 0,
    playbackRate: 1,
    transform: { scale: 1, xPct: 0, yPct: 0 },
  });
  return doc;
}

describe("editorialLinter", () => {
  it("passes on a clean baseline project", () => {
    const res = lintProject(makeCleanProject());
    expect(res.status).toBe("PASS");
    expect(res.failCount).toBe(0);
  });

  it("catches DEAD_STATIC_PHOTO_HOLD, SPEECH_PHONEME_CLIPPED, and SAFE_ZONE_VIOLATION", () => {
    const doc = makeCleanProject();
    doc.subtitleStyle.yPercent = 84;
    doc.assets["photo_1"] = {
      id: "photo_1",
      filename: "photo_1.jpg",
      kind: "photo",
      proxyPath: "/tmp/p.jpg",
      durationFrames: 1,
      sourceFps: 24,
      width: 1080,
      height: 1920,
    };
    doc.assets["vo_1"] = {
      id: "vo_1",
      filename: "vo_1.wav",
      kind: "vo",
      proxyPath: "/tmp/vo_1.wav",
      durationFrames: 240,
      sourceFps: 24,
      width: 0,
      height: 0,
      transcriptWords: [{ word: "already", start: 0.8, end: 1.4 }],
    };
    doc.tracks.find((t) => t.id === "S1_SUBS")!.items.push({
      id: "sub_1",
      trackId: "S1_SUBS",
      type: "subtitle_phrase",
      startFrame: 0,
      durationInFrames: 48,
      words: [{ id: "w1", text: "already", relStartFrame: 0, relEndFrame: 24 }],
    });
    doc.tracks.find((t) => t.id === "V1_MAIN")!.items.push({
      id: "p_1",
      trackId: "V1_MAIN",
      type: "photo",
      assetId: "photo_1",
      startFrame: 120,
      durationInFrames: 120, // 5.0s static photo
      transform: { scale: 1, xPct: 0, yPct: 0 },
    });
    doc.tracks.find((t) => t.id === "A2_VO")!.items.push({
      id: "vo_item_1",
      trackId: "A2_VO",
      type: "audio",
      assetId: "vo_1",
      startFrame: 0,
      durationInFrames: 24, // 1.0s -> cuts right through "already" (0.8..1.4s)
      trimBeforeFrames: 0,
      gainDb: 0,
      fadeInFrames: 0,
      fadeOutFrames: 0,
      dspProfile: "voiceover_clean",
    });

    const res = lintProject(doc);
    const rules = new Set(res.issues.map((i) => i.ruleId));
    expect(res.status).toBe("FAIL");
    expect(rules.has("DEAD_STATIC_PHOTO_HOLD")).toBe(true);
    expect(rules.has("SPEECH_PHONEME_CLIPPED")).toBe(true);
    expect(rules.has("SAFE_ZONE_VIOLATION")).toBe(true);
  });

  it("catches QUARANTINED_ZONE_LEAK, MUTED_TALKING_FACE, and PHANTOM_ENVIRONMENT_SFX via DayClipIndex", () => {
    const doc = makeCleanProject();
    doc.assets["river_sfx"] = {
      id: "river_sfx",
      filename: "river_stream.wav",
      kind: "sfx",
      proxyPath: "/tmp/river.wav",
      durationFrames: 240,
      sourceFps: 24,
      width: 0,
      height: 0,
    };
    doc.tracks.find((t) => t.id === "A4_SFX")!.items.push({
      id: "sfx_water",
      trackId: "A4_SFX",
      type: "audio",
      assetId: "river_sfx",
      startFrame: 0,
      durationInFrames: 72,
      trimBeforeFrames: 0,
      gainDb: -18,
      fadeInFrames: 0,
      fadeOutFrames: 0,
      dspProfile: "raw_sfx",
    });

    const idx: DayClipIndex = {
      schemaVersion: 1,
      dayFolder: "/tmp/day",
      scannedAt: "2026-12-18T00:00:00Z",
      stageBCommitted: true,
      assets: {
        clip_1: {
          assetId: "clip_1",
          filename: "clip_1.mp4",
          proxyPath: "/tmp/clip_1.mp4",
          durationSec: 10,
          quarantinedZones: [{ startSec: 2.0, endSec: 4.0, reason: "tripod_retrieval_walkback" }],
          cleanShots: [
            {
              selectId: "clip_1_s01",
              assetId: "clip_1",
              cleanInSec: 0,
              visualPeakSec: 1.5,
              cleanOutSec: 5.0,
              shotScale: "medium_subject",
              motionClass: "static_subject",
              hasTalkingFace: true,
              hasVisibleWater: false,
              isWalkingShot: false,
              audioClass: "clean_speech",
              horizonTiltDeg: 0,
              transients: [],
              description: "Dry ridge",
              keywords: ["ridge"],
            },
          ],
          yapCandidates: [],
          harvestedAudioPaths: [],
        },
      },
    };

    const res = lintProject(doc, { clipIndex: idx });
    const rules = new Set(res.issues.map((i) => i.ruleId));
    expect(res.status).toBe("FAIL");
    expect(rules.has("QUARANTINED_ZONE_LEAK")).toBe(true);
    expect(rules.has("MUTED_TALKING_FACE")).toBe(true);
    expect(rules.has("PHANTOM_ENVIRONMENT_SFX")).toBe(true);
  });

  it("deterministically fails existing Day 2 and Day 4 project.json fixtures on real defects", async () => {
    const { MEDIA_ROOT } = await import("../../server/config");
    const day2Path = path.join(MEDIA_ROOT, "hrp-edits/day-02-oct-06/06-day2-wall-break-hook-test/project.json");
    const day4Path = path.join(MEDIA_ROOT, "hrp-edits/day-04-oct-08/03-day4-how-to-plan-trip/project.json");

    if (fs.existsSync(day2Path)) {
      const day2 = JSON.parse(fs.readFileSync(day2Path, "utf-8")) as ProjectDocument;
      const r2 = lintProject(day2);
      const rules2 = new Set(r2.issues.map((i) => i.ruleId));
      expect(r2.status).toBe("FAIL");
      expect(rules2.has("SAFE_ZONE_VIOLATION")).toBe(true);
      expect(rules2.has("DUPLICATE_SOURCE_WINDOW")).toBe(true);
    }

    if (fs.existsSync(day4Path)) {
      const day4 = JSON.parse(fs.readFileSync(day4Path, "utf-8")) as ProjectDocument;
      const r4 = lintProject(day4);
      const rules4 = new Set(r4.issues.map((i) => i.ruleId));
      expect(r4.status).toBe("FAIL");
      expect(rules4.has("SAFE_ZONE_VIOLATION")).toBe(true);
      expect(rules4.has("DUPLICATE_SOURCE_WINDOW")).toBe(true);
      expect(rules4.has("VOICE_TO_MUSIC_MASKING")).toBe(true);
    }
  });
});
