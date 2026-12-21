import { describe, expect, it } from "vitest";
import {
  CANONICAL_TRACKS,
  ProjectDocumentSchema,
  StudioOpSchema,
  createEmptyProject,
  type AudioClipItem,
  type DepthTitleItem,
  type EditorialReviewNote,
  type GraphicClipItem,
  type MediaAsset,
  type PhotoClipItem,
  type ProjectDocument,
  type ReferencePin,
  type StudioOp,
  type SubtitlePhraseItem,
  type VideoClipItem,
} from "../schema.js";
import { ReferenceCardSchema, ReferenceIndexSchema } from "../refSchema.js";
import {
  computeSyncLockedRenderSpans,
  formatTimecode,
  framesToSec,
  secToFrames,
} from "../frameMath.js";
import { applyStudioOps } from "../ops.js";

function makeBaseDoc(): ProjectDocument {
  const doc = createEmptyProject({
    projectId: "day-04-01-main",
    title: "Day 4 — Gavarnie High Route",
    dayFolder: "day-04-oct-08",
    rawDayFolder: "oct 8",
    editDir: "/tmp/video-studio-test/day-04",
    fps: 24,
  });

  const asset1: MediaAsset = {
    id: "vid_IMG_6631",
    kind: "video",
    filename: "IMG_6631.MOV",
    proxyPath: "/tmp/IMG_6631.mp4",
    durationFrames: 240,
    sourceFps: 24,
    width: 540,
    height: 960,
  };
  const asset2: MediaAsset = {
    id: "vid_IMG_6632",
    kind: "video",
    filename: "IMG_6632.MOV",
    proxyPath: "/tmp/IMG_6632.mp4",
    durationFrames: 240,
    sourceFps: 24,
    width: 540,
    height: 960,
  };
  const photo1: MediaAsset = {
    id: "pho_IMG_6667",
    kind: "photo",
    filename: "IMG_6667.JPG",
    proxyPath: "/tmp/IMG_6667.JPG",
    durationFrames: 0,
    width: 1080,
    height: 1920,
  };
  const audio1: MediaAsset = {
    id: "aud_IMG_6631",
    kind: "vo",
    filename: "IMG_6631.wav",
    proxyPath: "/tmp/IMG_6631.wav",
    durationFrames: 240,
    width: 0,
    height: 0,
  };

  doc.assets[asset1.id] = asset1;
  doc.assets[asset2.id] = asset2;
  doc.assets[photo1.id] = photo1;
  doc.assets[audio1.id] = audio1;

  return doc;
}

function stripMeta(doc: ProjectDocument) {
  const { revision: _r, updatedAt: _u, ...rest } = doc;
  return rest;
}

describe("schema & refSchema", () => {
  it("creates a valid empty project with all 8 canonical tracks", () => {
    const doc = makeBaseDoc();
    const parsed = ProjectDocumentSchema.parse(doc);
    expect(parsed.tracks.map((t) => t.id)).toEqual(CANONICAL_TRACKS.map((t) => t.id));
    expect(parsed.tracks).toHaveLength(8);
    expect(parsed.meta.fps).toBe(24);
    expect(parsed.subtitleStyle.activeColorHex).toBe("#FFA526");
  });

  it("validates ReferenceCard and ReferenceIndex schemas", () => {
    const card = ReferenceCardSchema.parse({
      refId: "ref-001-alpine-cold-open",
      createdAt: "2026-12-16T00:00:00Z",
      title: "8s Wet-Trail Cold Open",
      sourceFilename: "Screen_Recording_01.mov",
      inSec: 0,
      outSec: 8,
      durationSec: 8,
      tags: ["opener", "audio-segue"],
      humanNote: "Great J-cut into Rhodes swell",
      telemetry: {
        aspectRatio: "9:16",
        fps: 30,
        cuts: [{ relSec: 0, shotDurSec: 4 }, { relSec: 4, shotDurSec: 4 }],
        avgShotLengthSec: 4,
        pacingCurve: "steady",
        audio: {
          integratedLufs: -15.2,
          speechWindows: [{ startSec: 0.2, endSec: 6.5 }],
          musicEntryRelSec: 4.1,
          voiceMusicOverlapSec: 2.4,
          transientPeaksRelSec: [4.0],
        },
        captions: {
          wordsPerSecond: 2.8,
          transcript: "Morning mist on the ridge",
          words: [{ word: "Morning", startSec: 0.2, endSec: 0.6 }],
        },
        dominantHexPalette: ["#0B0C0F", "#FFA526"],
      },
      files: {
        excerptProxyPath: "/tmp/excerpt.mp4",
        filmstripPath: "/tmp/filmstrip.jpg",
        peaksPath: "/tmp/peaks.json",
      },
    });

    const idx = ReferenceIndexSchema.parse({
      schemaVersion: 1,
      updatedAt: "2026-12-16T00:00:00Z",
      cards: [
        {
          refId: card.refId,
          createdAt: card.createdAt,
          title: card.title,
          durationSec: card.durationSec,
          tags: card.tags,
          humanNote: card.humanNote,
          avgShotLengthSec: card.telemetry.avgShotLengthSec,
          pacingCurve: card.telemetry.pacingCurve,
          dominantHexPalette: card.telemetry.dominantHexPalette,
          cardJsonPath: "/tmp/ref.json",
          excerptProxyPath: card.files.excerptProxyPath,
          filmstripPath: card.files.filmstripPath,
          peaksPath: card.files.peaksPath,
        },
      ],
    });
    expect(idx.cards).toHaveLength(1);
  });
});

describe("frameMath & computeSyncLockedRenderSpans", () => {
  it("converts frames/seconds and formats timecodes cleanly", () => {
    expect(secToFrames(2.5, 24)).toBe(60);
    expect(framesToSec(60, 24)).toBe(2.5);
    expect(formatTimecode(0, 24)).toBe("00:00:00");
    expect(formatTimecode(24 * 65 + 12, 24)).toBe("01:05:12");
    expect(formatTimecode(24 * 3661 + 5, 24)).toBe("01:01:01:05");
  });

  it("keeps downstream startFrames 100% invariant when transitions are added/resized", () => {
    const doc = makeBaseDoc();
    const clipA: VideoClipItem = {
      id: "v1_a",
      type: "video",
      trackId: "V1_MAIN",
      assetId: "vid_IMG_6631",
      startFrame: 0,
      durationInFrames: 48,
      trimBeforeFrames: 12,
      playbackRate: 1,
      transform: { scale: 1, xPct: 0, yPct: 0 },
    };
    const clipB: VideoClipItem = {
      id: "v1_b",
      type: "video",
      trackId: "V1_MAIN",
      assetId: "vid_IMG_6632",
      startFrame: 48,
      durationInFrames: 48,
      trimBeforeFrames: 20,
      playbackRate: 1,
      transform: { scale: 1, xPct: 0, yPct: 0 },
      transitionIn: {
        type: "whip_pan",
        durationInFrames: 6,
        direction: "left",
        shutterAngle: 220,
      },
    };
    const clipC: PhotoClipItem = {
      id: "v1_c",
      type: "photo",
      trackId: "V1_MAIN",
      assetId: "pho_IMG_6667",
      startFrame: 96,
      durationInFrames: 36,
      transform: { scale: 1, xPct: 0, yPct: 0 },
      transitionIn: {
        type: "camera_grab_whip",
        durationInFrames: 8,
        bridgeAssetId: "pho_IMG_6667",
      },
    };

    const spans = computeSyncLockedRenderSpans([clipA, clipB, clipC], doc.assets);
    expect(spans).toHaveLength(3);

    // Downstream timeline startFrames are completely invariant
    expect(spans[0].item.startFrame).toBe(0);
    expect(spans[1].item.startFrame).toBe(48);
    expect(spans[2].item.startFrame).toBe(96);

    // Clip A extends tail by +3 (H = 6/2)
    expect(spans[0].renderFromFrame).toBe(0);
    expect(spans[0].renderDurationFrames).toBe(48 + 3);
    expect(spans[0].effTrimBeforeFrames).toBe(12);
    expect(spans[0].seamTransition).toBeUndefined();

    // Clip B pulls head by -3 and extends tail by +4 (H2 = 8/2)
    expect(spans[1].renderFromFrame).toBe(45);
    expect(spans[1].renderDurationFrames).toBe(48 + 3 + 4);
    expect(spans[1].effTrimBeforeFrames).toBe(17);
    expect(spans[1].seamTransition).toMatchObject({
      fromFrame: 45,
      durationInFrames: 6,
    });

    // Clip C (photo) pulls head by -4
    expect(spans[2].renderFromFrame).toBe(92);
    expect(spans[2].renderDurationFrames).toBe(36 + 4);
    expect(spans[2].effTrimBeforeFrames).toBe(0);
    expect(spans[2].seamTransition).toMatchObject({
      fromFrame: 92,
      durationInFrames: 8,
    });
  });
});

describe("applyStudioOps round-trip via inverseOps", () => {
  function assertRoundTrip(doc: ProjectDocument, ops: StudioOp[]) {
    for (const op of ops) {
      StudioOpSchema.parse(op);
    }
    const { nextDoc, inverseOps } = applyStudioOps(doc, ops);
    expect(nextDoc.revision).toBe(doc.revision + 1);
    ProjectDocumentSchema.parse(nextDoc);

    const { nextDoc: restored } = applyStudioOps(nextDoc, inverseOps);
    expect(stripMeta(restored)).toEqual(stripMeta(doc));
    return nextDoc;
  }

  it("round-trips every StudioOp variant cleanly", () => {
    let doc = makeBaseDoc();

    // 1. insert_item (video + linked audio + graphic + depth title)
    const v1: VideoClipItem = {
      id: "clip_v1",
      type: "video",
      trackId: "V1_MAIN",
      assetId: "vid_IMG_6631",
      startFrame: 0,
      durationInFrames: 96,
      trimBeforeFrames: 10,
      playbackRate: 1,
      transform: { scale: 1, xPct: 0, yPct: 0 },
      linkedAudioClipId: "clip_a1",
    };
    const v2: VideoClipItem = {
      id: "clip_v2",
      type: "video",
      trackId: "V1_MAIN",
      assetId: "vid_IMG_6632",
      startFrame: 96,
      durationInFrames: 48,
      trimBeforeFrames: 12,
      playbackRate: 1,
      transform: { scale: 1, xPct: 0, yPct: 0 },
    };
    const a1: AudioClipItem = {
      id: "clip_a1",
      type: "audio",
      trackId: "A1_LIVE",
      assetId: "aud_IMG_6631",
      startFrame: 0,
      durationInFrames: 96,
      trimBeforeFrames: 10,
      gainDb: 0,
      fadeInFrames: 1,
      fadeOutFrames: 1,
      dspProfile: "live_trail_48k",
      linkedVideoClipId: "clip_v1",
    };
    const g1: GraphicClipItem = {
      id: "gfx_1",
      type: "graphic",
      trackId: "V2_OVERLAY",
      startFrame: 24,
      durationInFrames: 48,
      template: "location_banner",
      bannerText: "CIRQUE DE GAVARNIE",
    };
    const dt1: DepthTitleItem = {
      id: "dt_1",
      type: "depth_title",
      trackId: "V3_TITLES",
      startFrame: 0,
      durationInFrames: 72,
      targetVideoClipId: "clip_v1",
      maskMode: "mountain_depth",
      depthCutoff: 0.48,
      depthFeather: 0.04,
      headline: "DAY 04",
      animation: "rise_behind_ridge",
      typography: {
        fontFamily: "Avenir Next",
        headlineSizePx: 210,
        yPercent: 24,
        colorHex: "#FFFFFF",
        opacity: 1,
      },
    };

    doc = assertRoundTrip(doc, [
      { op: "insert_item", item: v1 },
      { op: "insert_item", item: v2 },
      { op: "insert_item", item: a1 },
      { op: "insert_item", item: g1 },
      { op: "insert_item", item: dt1 },
    ]);

    // 2. update_item
    doc = assertRoundTrip(doc, [
      { op: "update_item", itemId: "dt_1", patch: { depthCutoff: 0.62, headline: "GAVARNIE" } },
    ]);

    // 3. move_item (with linked audio)
    doc = assertRoundTrip(doc, [
      { op: "move_item", itemId: "clip_v1", startFrame: 12, moveLinkedAudio: true },
    ]);
    // Move back to 0 so v1 and v2 abut
    doc = assertRoundTrip(doc, [
      { op: "move_item", itemId: "clip_v1", startFrame: 0, moveLinkedAudio: true },
    ]);

    // 4. trim_item (with linked audio)
    doc = assertRoundTrip(doc, [
      {
        op: "trim_item",
        itemId: "clip_v1",
        durationInFrames: 84,
        trimBeforeFrames: 16,
        trimLinkedAudio: true,
      },
    ]);

    // 5. split_item (with linked audio)
    doc = assertRoundTrip(doc, [
      {
        op: "split_item",
        itemId: "clip_v1",
        splitFrame: 42,
        rightItemId: "clip_v1_part2",
        splitLinkedAudio: true,
        rightAudioItemId: "clip_a1_part2",
      },
    ]);

    // 6. set_transition
    doc = assertRoundTrip(doc, [
      {
        op: "set_transition",
        itemId: "clip_v1_part2",
        transition: { type: "whip_pan", durationInFrames: 6, direction: "left" },
      },
    ]);

    // 7. unlink_audio
    doc = assertRoundTrip(doc, [{ op: "unlink_audio", videoClipId: "clip_v1_part2" }]);

    // 8. delete_item
    doc = assertRoundTrip(doc, [{ op: "delete_item", itemId: "gfx_1" }]);

    // 9. ripple_delete_v1
    doc = assertRoundTrip(doc, [
      { op: "ripple_delete_v1", itemId: "clip_v1", rippleLinkedAudio: true },
    ]);

    // 10. set_subtitle_style
    doc = assertRoundTrip(doc, [
      { op: "set_subtitle_style", patch: { preset: "minimal_cinema", fontSizePx: 50 } },
    ]);

    // 11. replace_subtitles
    const sub1: SubtitlePhraseItem = {
      id: "sub_1",
      type: "subtitle_phrase",
      trackId: "S1_SUBS",
      startFrame: 0,
      durationInFrames: 48,
      words: [
        { id: "w1", text: "Morning", relStartFrame: 0, relEndFrame: 20 },
        { id: "w2", text: "mist", relStartFrame: 20, relEndFrame: 44 },
      ],
    };
    doc = assertRoundTrip(doc, [{ op: "replace_subtitles", items: [sub1] }]);

    // 12. edit_subtitle_words
    doc = assertRoundTrip(doc, [
      {
        op: "edit_subtitle_words",
        itemId: "sub_1",
        words: [
          { id: "w1", text: "Gavarnie", relStartFrame: 0, relEndFrame: 22, emphasis: true },
          { id: "w2", text: "ridge", relStartFrame: 22, relEndFrame: 46 },
        ],
      },
    ]);

    // 13. upsert_asset (new + update)
    const newAsset: MediaAsset = {
      id: "sfx_whoosh",
      kind: "sfx",
      filename: "whoosh.wav",
      proxyPath: "/tmp/whoosh.wav",
      durationFrames: 18,
      width: 0,
      height: 0,
    };
    doc = assertRoundTrip(doc, [{ op: "upsert_asset", asset: newAsset }]);
    doc = assertRoundTrip(doc, [
      { op: "upsert_asset", asset: { ...newAsset, durationFrames: 24 } },
    ]);

    // 14. pin_reference & 15. remove_reference_pin
    const pin: ReferencePin = {
      id: "pin_1",
      refId: "ref-001",
      anchorType: "seam",
      targetClipId: "clip_v2",
      frame: 48,
      aspect: "transition",
      note: "Match whip pan speed",
    };
    doc = assertRoundTrip(doc, [{ op: "pin_reference", pin, addToPinnedRefs: false }]);
    doc = assertRoundTrip(doc, [{ op: "remove_reference_pin", pinId: "pin_1" }]);

    // 16. set_ghost_pacing
    doc = assertRoundTrip(doc, [
      {
        op: "set_ghost_pacing",
        ghostPacing: { refId: "ref-001", anchorFrame: 0, visible: true },
      },
    ]);

    // 17. update_cover
    doc = assertRoundTrip(doc, [
      { op: "update_cover", patch: { headlineText: "DAY 04", depthCutoff: 0.65 } },
    ]);

    // 18. update_editorial_brief
    doc = assertRoundTrip(doc, [
      {
        op: "update_editorial_brief",
        patch: { creativeDirection: "Quiet dread turning into relief", targetDurationSec: 175 },
      },
    ]);

    // 19. publish_review_notes & 20. set_review_note_status
    const note: EditorialReviewNote = {
      id: "note-01",
      createdAtRevision: doc.revision,
      lens: "pacing_and_rhythm",
      severity: "high_impact",
      startFrame: 0,
      endFrame: 48,
      targetClipIds: ["clip_v2"],
      headline: "Opening lingers too long",
      diagnosis: "Static shot holds for 2s past speech end.",
      prescription: "Trim tail by 12 frames.",
      proposedOps: [{ op: "trim_item", itemId: "clip_v2", durationInFrames: 36 }],
      status: "open",
    };
    doc = assertRoundTrip(doc, [
      { op: "publish_review_notes", notes: [note], mode: "replace", lastAuditedRevision: doc.revision },
    ]);
    doc = assertRoundTrip(doc, [
      { op: "set_review_note_status", noteId: "note-01", status: "applied" },
    ]);

    // 21. add_track, update_track, move SFX clip to A5_SFX, remove_track (restoring items on undo)
    doc = assertRoundTrip(doc, [
      {
        op: "add_track",
        track: { id: "A5_SFX", name: "A5 SFX 2", kind: "audio_sfx" },
      },
    ]);
    doc = assertRoundTrip(doc, [
      {
        op: "update_track",
        trackId: "A5_SFX",
        patch: {
          muted: true,
          name: "A5 Wind Layer",
          gainDb: -4.5,
          audioFx: {
            preset: "warm_radio",
            lowCutHz: 80,
            warmthDb: 3,
            deMudDb: -2.5,
            clarityDb: 2,
            airDb: 1.5,
            compression: "broadcast",
            deEss: true,
          },
        },
      },
    ]);
    const sfxItem: AudioClipItem = {
      id: "sfx_layer_1",
      type: "audio",
      trackId: "A4_SFX",
      assetId: "aud_vo",
      startFrame: 0,
      durationInFrames: 24,
      trimBeforeFrames: 0,
      gainDb: -12,
      fadeInFrames: 2,
      fadeOutFrames: 2,
      dspProfile: "raw_sfx",
    };
    doc = assertRoundTrip(doc, [{ op: "insert_item", trackId: "A4_SFX", item: sfxItem }]);
    doc = assertRoundTrip(doc, [
      { op: "move_item", itemId: "sfx_layer_1", startFrame: 6, trackId: "A5_SFX" },
    ]);
    doc = assertRoundTrip(doc, [{ op: "remove_track", trackId: "A5_SFX" }]);
  });
});
