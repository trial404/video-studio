import fs from "node:fs";
import type { CleanShot, DayClipIndex } from "../../shared/clipIndexSchema";
import type { EditScript } from "../../shared/editIrSchema";

export interface PreFlightResult {
  status: "READY" | "BLOCKED_NEEDS_USER_INPUT";
  planLines: string[];
  blockers: string[];
  referenceMatrix: Array<{ refId: string; status: "READY" | "NEEDS_MP3" | "INSUFFICIENT_FOOTAGE"; reason: string }>;
}

function findShotBySelectId(index: DayClipIndex, selectId: string): CleanShot | undefined {
  for (const asset of Object.values(index.assets)) {
    const found = asset.cleanShots.find((s) => s.selectId === selectId);
    if (found) return found;
  }
  return undefined;
}

function hasKeywordMatch(index: DayClipIndex, keywords: string[]): boolean {
  if (keywords.length === 0) return false;
  const kwLower = keywords.map((k) => k.toLowerCase());
  for (const asset of Object.values(index.assets)) {
    for (const cs of asset.cleanShots) {
      const hay = `${cs.description} ${cs.keywords.join(" ")}`.toLowerCase();
      if (kwLower.some((k) => hay.includes(k))) return true;
    }
  }
  return false;
}

/**
 * Produces a <=20-line readable Beat-to-Clip plan and hard-stops with
 * BLOCKED_NEEDS_USER_INPUT if any >5s beat has zero matching footage/photos
 * or a required music MP3 is missing. Never silently invents placeholders.
 */
export function runPreFlightGate(
  script: EditScript,
  index?: DayClipIndex,
  refSpecs: Array<{ refId: string; mp3Path?: string; minShots?: number }> = []
): PreFlightResult {
  const planLines: string[] = [];
  const blockers: string[] = [];

  for (const scene of script.scenes) {
    for (const beat of scene.beats) {
      const resolvedShots = beat.shots
        .map((s) => (s.selectId && index ? findShotBySelectId(index, s.selectId) : undefined))
        .filter((s): s is CleanShot => Boolean(s));
      const directShots = beat.shots.filter((s) => Boolean(s.assetPath));
      for (const ds of directShots) {
        if (ds.assetPath && !fs.existsSync(ds.assetPath)) {
          blockers.push(`Beat "${beat.beatId}" references missing media file: ${ds.assetPath}`);
        }
      }
      if (beat.voPath && !fs.existsSync(beat.voPath)) {
        blockers.push(`Beat "${beat.beatId}" references missing VO file: ${beat.voPath}`);
      }
      const hasPhotos = beat.photoAssetIds.length > 0;
      const hasKeywordFit = index ? hasKeywordMatch(index, beat.keywords) : false;
      const shotCount = resolvedShots.length + directShots.length;
      const dur = beat.targetDurationSec ?? (shotCount * 2.2 || 3.0);

      if (
        dur > 5.0 &&
        shotCount === 0 &&
        !hasPhotos &&
        !hasKeywordFit &&
        beat.kind !== "remotion_scene"
      ) {
        blockers.push(
          `Beat "${beat.beatId}" (${dur.toFixed(1)}s, scene ${scene.sceneId}) has zero matching cleanShots/photos/external clips`
        );
      }

      if (planLines.length < 20) {
        const shotSummary =
          beat.shots.map((s) => s.selectId || (s.assetPath ? s.assetPath.split("/").pop() : "shot")).join("+") ||
          beat.kind;
        const line = beat.spokenLine
          ? `"${beat.spokenLine.slice(0, 48)}" -> ${shotSummary} (${dur.toFixed(1)}s, ${script.audioDesign.biomeBed})`
          : `[${scene.purpose}] ${beat.beatId} -> ${shotSummary} (${dur.toFixed(1)}s)`;
        planLines.push(line);
      }
    }
  }

  if (script.audioDesign.scorePath && !fs.existsSync(script.audioDesign.scorePath)) {
    blockers.push(`Missing score audio file: ${script.audioDesign.scorePath}`);
  }
  if (script.audioDesign.biomeBedPath && !fs.existsSync(script.audioDesign.biomeBedPath)) {
    blockers.push(`Missing ambience bed file: ${script.audioDesign.biomeBedPath}`);
  }

  const totalCleanShots = index
    ? Object.values(index.assets).reduce((sum, a) => sum + a.cleanShots.length, 0)
    : 0;

  const referenceMatrix = refSpecs.map((r) => {
    if (r.mp3Path && !fs.existsSync(r.mp3Path)) {
      return { refId: r.refId, status: "NEEDS_MP3" as const, reason: `Missing ${r.mp3Path}` };
    }
    if (r.minShots && totalCleanShots < r.minShots) {
      return {
        refId: r.refId,
        status: "INSUFFICIENT_FOOTAGE" as const,
        reason: `Need ${r.minShots} cleanShots, have ${totalCleanShots}`,
      };
    }
    return { refId: r.refId, status: "READY" as const, reason: "All slots & audio satisfied" };
  });

  return {
    status: blockers.length > 0 ? "BLOCKED_NEEDS_USER_INPUT" : "READY",
    planLines: planLines.slice(0, 20),
    blockers,
    referenceMatrix,
  };
}
