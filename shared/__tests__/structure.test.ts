import { describe, expect, it } from "vitest";
import { createEmptyProject, type ProjectDocument } from "../schema";
import {
  computeHandleMargin,
  computeJlOffsets,
  computeStructureSegments,
  groupSubtitlePhrases,
} from "../structure";

function baseProject(): ProjectDocument {
  const doc = createEmptyProject({
    projectId: "structure-test",
    title: "Structure",
    dayFolder: "/tmp/d",
    rawDayFolder: "/tmp/d",
    editDir: "/tmp/e",
    fps: 24,
  });
  doc.assets["c1"] = { id: "c1", kind: "video", filename: "IMG_1.mp4", proxyPath: "/tmp/IMG_1.mp4", durationFrames: 480, width: 540, height: 960 };
  return doc;
}

describe("structure helpers", () => {
  it("builds hook, scene, and breath segments", () => {
    const doc = baseProject();
    const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
    v1.items.push(
      { id: "v_a", trackId: "V1_MAIN", type: "video", assetId: "c1", startFrame: 0, durationInFrames: 120, trimBeforeFrames: 0, playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 }, sourceBeatId: "b1" },
      { id: "v_b", trackId: "V1_MAIN", type: "video", assetId: "c1", startFrame: 120, durationInFrames: 120, trimBeforeFrames: 130, playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 }, sourceBeatId: "b2" }
    );
    const a2 = doc.tracks.find((t) => t.id === "A2_VO")!;
    a2.items.push(
      { id: "vo1", trackId: "A2_VO", type: "audio", assetId: "c1", startFrame: 0, durationInFrames: 60, trimBeforeFrames: 0, gainDb: 0, fadeInFrames: 0, fadeOutFrames: 0, dspProfile: "voiceover_clean" },
      { id: "vo2", trackId: "A2_VO", type: "audio", assetId: "c1", startFrame: 120, durationInFrames: 60, trimBeforeFrames: 0, gainDb: 0, fadeInFrames: 0, fadeOutFrames: 0, dspProfile: "voiceover_clean" }
    );
    const segs = computeStructureSegments(doc);
    expect(segs[0].kind).toBe("hook");
    expect(segs.some((s) => s.kind === "scene")).toBe(true);
    expect(segs.some((s) => s.kind === "pause")).toBe(true);
  });

  it("reports J/L offsets and handle margins", () => {
    const doc = baseProject();
    doc.tracks.find((t) => t.id === "V1_MAIN")!.items.push({
      id: "v1", trackId: "V1_MAIN", type: "video", assetId: "c1", startFrame: 48, durationInFrames: 96,
      trimBeforeFrames: 40, playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 }, linkedAudioClipId: "a1",
    });
    doc.tracks.find((t) => t.id === "A1_LIVE")!.items.push({
      id: "a1", trackId: "A1_LIVE", type: "audio", assetId: "c1", startFrame: 39, durationInFrames: 117,
      trimBeforeFrames: 31, gainDb: 0, fadeInFrames: 0, fadeOutFrames: 0, dspProfile: "live_trail_48k",
    });
    const jl = computeJlOffsets(doc);
    expect(jl[0].leadFrames).toBe(-9);
    expect(jl[0].tailFrames).toBe(12);
    const v = doc.tracks.find((t) => t.id === "V1_MAIN")!.items[0];
    if (v.type !== "video") throw new Error("expected video");
    expect(computeHandleMargin(v, doc)).toEqual({ headFrames: 40, tailFrames: 344 });
  });

  it("groups short subtitle phrases when zoomed out", () => {
    const items = [0, 20, 40].map((s, i) => ({
      id: `p${i}`, trackId: "S1_SUBS" as const, type: "subtitle_phrase" as const, startFrame: s, durationInFrames: 18,
      words: [{ id: `w${i}`, text: `word${i}`, relStartFrame: 0, relEndFrame: 10 }],
    }));
    expect(groupSubtitlePhrases(items, 0.5)).toHaveLength(1);
    expect(groupSubtitlePhrases(items, 20)).toHaveLength(3);
  });
});
