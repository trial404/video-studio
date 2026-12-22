import fs from "node:fs";
import path from "node:path";
import type { DayClipIndex } from "../../shared/clipIndexSchema";
import type { AudioContract } from "../../shared/refSchema";
import type { ProjectDocument } from "../../shared/schema";

export function findFirstHarvestedAmbience(idx: DayClipIndex): string | null {
  for (const a of Object.values(idx.assets)) {
    for (const p of a.harvestedAudioPaths ?? []) {
      if (p && fs.existsSync(p)) return p;
    }
  }
  return null;
}

export function attachHarvestedAmbienceBed(params: {
  doc: ProjectDocument;
  idx: DayClipIndex;
  durationFrames: number;
  fps: number;
  gainDb: number;
  itemId?: string;
}): boolean {
  const { doc, idx, durationFrames, fps, gainDb, itemId = "a4_field_amb_bed" } = params;
  if (durationFrames <= 0) return false;
  const ambPath = findFirstHarvestedAmbience(idx);
  if (!ambPath) return false;
  const a4 = doc.tracks.find((t) => t.id === "A4_SFX");
  if (!a4) return false;
  doc.assets.a4_field_amb = {
    id: "a4_field_amb",
    filename: path.basename(ambPath),
    kind: "sfx",
    proxyPath: ambPath,
    durationFrames,
    sourceFps: fps,
    width: 0,
    height: 0,
  };
  a4.items.push({
    id: itemId,
    type: "audio",
    trackId: "A4_SFX",
    assetId: "a4_field_amb",
    startFrame: 0,
    durationInFrames: durationFrames,
    trimBeforeFrames: 0,
    gainDb,
    fadeInFrames: Math.round(fps * 0.25),
    fadeOutFrames: Math.round(fps * 0.4),
    dspProfile: "raw_sfx",
  });
  return true;
}

export function applyReferenceAudioContract(params: {
  doc: ProjectDocument;
  idx: DayClipIndex;
  refVideoPath: string;
  audioContract?: AudioContract;
  refAudioLufs?: number;
  durationFrames: number;
  fps: number;
}): void {
  const { doc, idx, refVideoPath, audioContract, refAudioLufs, durationFrames, fps } = params;
  if (durationFrames <= 0) return;
  const isDirtyScreenRef =
    audioContract !== "clean_direct_ref_audio" &&
    typeof refAudioLufs === "number" &&
    refAudioLufs <= -32;

  if (audioContract === "platform_native_audio" || isDirtyScreenRef) {
    doc.meta.dualStemTrendingExport = true;
    attachHarvestedAmbienceBed({
      doc,
      idx,
      durationFrames,
      fps,
      gainDb: -26,
      itemId: "a4_platform_amb",
    });
    return;
  }

  if (audioContract === "clean_local_track") {
    return;
  }

  if (!fs.existsSync(refVideoPath)) return;
  const refGainDb = audioContract === "voice_plus_bed" ? -18 : -1.5;
  doc.assets.ref_audio = {
    id: "ref_audio",
    filename: path.basename(refVideoPath),
    kind: "music",
    proxyPath: refVideoPath,
    durationFrames,
    sourceFps: fps,
    width: 0,
    height: 0,
  };
  doc.tracks.find((t) => t.id === "A3_MUSIC")?.items.push({
    id: "a3_ref",
    type: "audio",
    trackId: "A3_MUSIC",
    assetId: "ref_audio",
    startFrame: 0,
    durationInFrames: durationFrames,
    trimBeforeFrames: 0,
    gainDb: refGainDb,
    fadeInFrames: 0,
    fadeOutFrames: 12,
    dspProfile: "music_rhodes_bed",
  });
}
