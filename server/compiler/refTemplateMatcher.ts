import fs from "node:fs";
import path from "node:path";
import type { CleanShot, DayClipIndex, IndexedAsset, ShotScale } from "../../shared/clipIndexSchema";
import { lintProject, type LintReport } from "../../shared/editorialLinter";
import { createEmptyProject, type ProjectDocument } from "../../shared/schema";

export interface RefSlotSpec {
  slotId: string;
  requiredScale?: ShotScale;
  beatFrame: number;
  durationFrames: number;
  impactOffsetFrames?: number; // Back-time shot so visualPeakSec lands on beatFrame ±0f!
  keywords?: string[];
}

export interface ViralReferenceRecipe {
  refId: string;
  title: string;
  dayFolder: string;
  editDir: string;
  fps?: 24 | 30;
  mp3Path?: string;
  slots: RefSlotSpec[];
}

export interface RefFeasibilityEntry {
  refId: string;
  title: string;
  badge: "READY" | "NEEDS_MP3" | "INSUFFICIENT_FOOTAGE";
  matchedSlots: number;
  totalSlots: number;
  reason: string;
}

export interface RefCompileResult {
  refId: string;
  project: ProjectDocument;
  lint: LintReport;
  dualStemTrendingExport: boolean;
}

function matchShotForSlot(
  slot: RefSlotSpec,
  index: DayClipIndex,
  fps: number,
  usedSelectIds: Set<string>
): { asset: IndexedAsset; shot: CleanShot } | undefined {
  const candidates: Array<{ asset: IndexedAsset; shot: CleanShot; score: number }> = [];
  const kws = (slot.keywords ?? []).map((k) => k.toLowerCase());
  for (const asset of Object.values(index.assets)) {
    for (const shot of asset.cleanShots) {
      if (usedSelectIds.has(shot.selectId)) continue;
      if (shot.hasTalkingFace || (slot.requiredScale && slot.requiredScale !== shot.shotScale)) continue;
      if (Math.floor(shot.cleanOutSec * fps) - Math.ceil(shot.cleanInSec * fps) < slot.durationFrames) continue;
      if (asset.quarantinedZones.some(q => q.startSec < shot.cleanOutSec && q.endSec > shot.cleanInSec)) continue;
      let score = 0;
      if (!slot.requiredScale || shot.shotScale === slot.requiredScale) score += 3;
      const hay = `${shot.description} ${shot.keywords.join(" ")}`.toLowerCase();
      score += kws.reduce((s, k) => s + (hay.includes(k) ? 2 : 0), 0);
      candidates.push({ asset, shot, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0];
}

export function evaluateReferenceRecipes(
  recipes: ViralReferenceRecipe[],
  index: DayClipIndex
): RefFeasibilityEntry[] {
  return recipes.map((r) => {
    const used = new Set<string>();
    let matched = 0;
    for (const slot of r.slots) {
      const m = matchShotForSlot(slot, index, r.fps ?? 24, used);
      if (m) {
        used.add(m.shot.selectId);
        matched++;
      }
    }
    if (r.mp3Path && !fs.existsSync(r.mp3Path)) {
      return {
        refId: r.refId,
        title: r.title,
        badge: "NEEDS_MP3",
        matchedSlots: matched,
        totalSlots: r.slots.length,
        reason: `Missing audio: ${path.basename(r.mp3Path)}`,
      };
    }
    if (matched < r.slots.length) {
      return {
        refId: r.refId,
        title: r.title,
        badge: "INSUFFICIENT_FOOTAGE",
        matchedSlots: matched,
        totalSlots: r.slots.length,
        reason: `Matched ${matched}/${r.slots.length} required shot slots`,
      };
    }
    return {
      refId: r.refId,
      title: r.title,
      badge: "READY",
      matchedSlots: matched,
      totalSlots: r.slots.length,
      reason: "All shot slots & audio satisfied",
    };
  });
}

export function compileImpactBeatTemplate(
  recipe: ViralReferenceRecipe,
  index: DayClipIndex
): RefCompileResult {
  const fps = recipe.fps ?? 24;
  const doc = createEmptyProject({
    projectId: `ref_${recipe.refId}`,
    title: recipe.title,
    dayFolder: recipe.dayFolder,
    rawDayFolder: recipe.dayFolder,
    editDir: recipe.editDir,
    fps,
  });
  doc.subtitleStyle.yPercent = 68;
  doc.audioMix.targetLufs = -14.0;

  const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
  const a3 = doc.tracks.find((t) => t.id === "A3_MUSIC")!;
  const used = new Set<string>();
  const sortedSlots = [...recipe.slots].sort((a, b) => a.beatFrame - b.beatFrame);

  let cursorF = 0;
  for (const slot of sortedSlots) {
    const match = matchShotForSlot(slot, index, fps, used);
    if (!match) continue;
    used.add(match.shot.selectId);

    if (!doc.assets[match.asset.assetId]) {
      doc.assets[match.asset.assetId] = {
        id: match.asset.assetId,
        filename: match.asset.filename,
        kind: "video",
        proxyPath: match.asset.proxyPath,
        durationFrames: Math.round(match.asset.durationSec * fps),
        sourceFps: fps,
        width: 540,
        height: 960,
      };
    }

    // Back-time impact_beat_lock: align visualPeakSec to beatFrame +/- 0 frames
    const peakF = Math.round(match.shot.visualPeakSec * fps);
    const impactOffsetF = slot.impactOffsetFrames ?? Math.floor(slot.durationFrames / 2);
    const cleanInF = Math.ceil(match.shot.cleanInSec * fps);
    const durF = slot.durationFrames;
    const lastStart = Math.floor(match.shot.cleanOutSec * fps) - durF;
    const trimBeforeFrames = Math.min(lastStart, Math.max(cleanInF, peakF - impactOffsetF));

    v1.items.push({
      id: `v1_${slot.slotId}`,
      trackId: "V1_MAIN",
      type: "video",
      assetId: match.asset.assetId,
      startFrame: cursorF,
      durationInFrames: durF,
      trimBeforeFrames,
      playbackRate: 1,
      transform: { scale: 1, xPct: 0, yPct: 0 },
      sourceBeatId: slot.slotId,
    });
    cursorF += durF;
  }

  if (recipe.mp3Path && fs.existsSync(recipe.mp3Path) && cursorF > 0) {
    const aid = `ref_mp3_${recipe.refId}`;
    doc.assets[aid] = {
      id: aid,
      filename: path.basename(recipe.mp3Path),
      kind: "music",
      proxyPath: recipe.mp3Path,
      durationFrames: cursorF,
      sourceFps: fps,
      width: 0,
      height: 0,
    };
    a3.items.push({
      id: `a3_${recipe.refId}`,
      trackId: "A3_MUSIC",
      type: "audio",
      assetId: aid,
      startFrame: 0,
      durationInFrames: cursorF,
      trimBeforeFrames: 0,
      gainDb: -4,
      fadeInFrames: 0,
      fadeOutFrames: Math.round(fps * 0.5),
      dspProfile: "music_rhodes_bed",
    });
  }

  const lint = lintProject(doc, { lane: "lane_3", clipIndex: index });
  return {
    refId: recipe.refId,
    project: doc,
    lint,
    dualStemTrendingExport: true,
  };
}
