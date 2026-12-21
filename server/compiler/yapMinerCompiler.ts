import path from "node:path";
import { RAW_VIDEOS_ROOT } from "../config";
import type { DayClipIndex } from "../../shared/clipIndexSchema";
import { lintProject, type LintReport } from "../../shared/editorialLinter";
import { createEmptyProject, type ProjectDocument } from "../../shared/schema";

export interface YapReelCompileResult {
  yapId: string;
  project: ProjectDocument;
  lint: LintReport;
}

/**
 * Bucket 3 — Trail "Yapping" Batch Miner Compiler:
 * Compiles yapCandidates[] from clip_index.json into standalone 20-55s Trial Reels,
 * stripping internalTrimRangesSec (with 1.0x -> 1.12x punch-in crops to hide splices),
 * enabling 48kHz voice isolation on wind_contaminated clips, and enforcing yPercent=68.
 */
export function compileYapTrialReels(
  dayFolder: string,
  editsRootDir: string,
  index: DayClipIndex,
  fps: 24 | 30 = 24
): YapReelCompileResult[] {
  const results: YapReelCompileResult[] = [];

  for (const asset of Object.values(index.assets)) {
    for (const yap of asset.yapCandidates) {
      const rawDur = yap.outSec - yap.inSec;
      if (rawDur < 12 || rawDur > 75) continue;

      const episodeId = `yap_${yap.yapId}`;
      const editDir = path.join(editsRootDir, episodeId);
      const doc = createEmptyProject({
        projectId: episodeId,
        title: yap.hookLine || yap.yapId,
        dayFolder,
        rawDayFolder: path.join(RAW_VIDEOS_ROOT, path.basename(dayFolder)),
        editDir,
        fps,
      });

      doc.audioMix.targetLufs = -14.0;
      doc.subtitleStyle.yPercent = 68;
      doc.assets[asset.assetId] = {
        id: asset.assetId,
        filename: asset.filename,
        kind: "video",
        proxyPath: asset.proxyPath,
        durationFrames: Math.round(asset.durationSec * fps),
        sourceFps: fps,
        width: 540,
        height: 960,
      };

      const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
      const a1 = doc.tracks.find((t) => t.id === "A1_LIVE")!;

      // Build clean sub-segments excluding internalTrimRangesSec
      const trims = [...yap.internalTrimRangesSec].sort((a, b) => a[0] - b[0]);
      const spans: Array<[number, number]> = [];
      let cur = yap.inSec;
      for (const [t0, t1] of trims) {
        if (t0 > cur) spans.push([cur, Math.min(t0, yap.outSec)]);
        cur = Math.max(cur, t1);
      }
      if (yap.outSec > cur) spans.push([cur, yap.outSec]);

      let tlCursorF = 0;
      spans.forEach(([s0, s1], segIdx) => {
        const durF = Math.round(s1 * fps) - Math.round(s0 * fps);
        if (durF <= 0) return;
        const trimF = Math.round(s0 * fps);
        const punchScale = segIdx % 2 === 1 ? 1.12 : 1.0;

        v1.items.push({
          id: `v1_${yap.yapId}_${segIdx}`,
          trackId: "V1_MAIN",
          type: "video",
          assetId: asset.assetId,
          startFrame: tlCursorF,
          durationInFrames: durF,
          trimBeforeFrames: trimF,
          playbackRate: 1,
          transform: { scale: punchScale, xPct: 0, yPct: 0 },
          linkedAudioClipId: `a1_${yap.yapId}_${segIdx}`,
        });

        a1.items.push({
          id: `a1_${yap.yapId}_${segIdx}`,
          trackId: "A1_LIVE",
          type: "audio",
          assetId: asset.assetId,
          startFrame: tlCursorF,
          durationInFrames: durF,
          trimBeforeFrames: trimF,
          gainDb: 0,
          fadeInFrames: 2,
          fadeOutFrames: 2,
          dspProfile: yap.windContaminated ? "live_trail_48k" : "raw_sfx",
          linkedVideoClipId: `v1_${yap.yapId}_${segIdx}`,
        });

        tlCursorF += durF;
      });

      const lint = lintProject(doc, { lane: "lane_5", clipIndex: index });
      results.push({ yapId: yap.yapId, project: doc, lint });
    }
  }

  return results;
}
