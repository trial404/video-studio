import fs from "node:fs";
import path from "node:path";
import { RAW_VIDEOS_ROOT } from "../config";
import type { CleanShot, DayClipIndex, IndexedAsset } from "../../shared/clipIndexSchema";
import { lintProject, type LintReport } from "../../shared/editorialLinter";
import { createEmptyProject, type ProjectDocument, type SubtitleWord } from "../../shared/schema";
import { attachHarvestedAmbienceBed } from "./referenceAudioHelper";

export interface YapReelCompileResult {
  yapId: string;
  project: ProjectDocument;
  lint: LintReport;
}

function collectScenicCutaways(
  index: DayClipIndex,
  excludeAssetId: string,
  preferredAssetIds?: string[]
): Array<{ asset: IndexedAsset; shot: CleanShot; isPreferred: boolean }> {
  const seenSelects = new Set<string>();
  const preferred: Array<{ asset: IndexedAsset; shot: CleanShot; isPreferred: boolean }> = [];
  for (const id of preferredAssetIds ?? []) {
    if (id === excludeAssetId) continue;
    const a = index.assets[id];
    if (!a || !a.proxyPath || !fs.existsSync(a.proxyPath)) continue;
    if (a.mediaType === "still_photo" || /\.(jpg|jpeg|png|webp|heic)$/i.test(a.proxyPath)) continue;
    const best = a.cleanShots.find((sh) => Math.min(sh.cleanOutSec, a.durationSec) - sh.cleanInSec >= 1.5);
    if (best && !seenSelects.has(best.selectId)) {
      seenSelects.add(best.selectId);
      preferred.push({ asset: a, shot: best, isPreferred: true });
    }
  }

  const pool: Array<{ asset: IndexedAsset; shot: CleanShot; score: number }> = [];
  for (const a of Object.values(index.assets)) {
    if (a.assetId === excludeAssetId) continue;
    if (!a.proxyPath || !fs.existsSync(a.proxyPath)) continue;
    if (a.mediaType === "still_photo" || /\.(jpg|jpeg|png|webp|heic)$/i.test(a.proxyPath)) continue;
    for (const sh of a.cleanShots) {
      if (seenSelects.has(sh.selectId)) continue;
      if (sh.hasTalkingFace || sh.visualTier === "SKIP_FILLER" || sh.atomRole === "selfie_speech_bite") continue;
      if (sh.confidenceFlag === "CONFIRMED_TALKING_CLIP" || sh.confidenceFlag === "AMBIGUOUS_SELFIE_CHECK") continue;
      const span = Math.min(sh.cleanOutSec, a.durationSec) - sh.cleanInSec;
      if (span < 1.8) continue;
      pool.push({ asset: a, shot: sh, score: Number(sh.cinematicScore ?? 60) + (sh.visualTier === "HERO" ? 15 : 0) });
    }
  }
  pool.sort((x, y) => y.score - x.score);
  return [...preferred, ...pool.map(({ asset, shot }) => ({ asset, shot, isPreferred: false }))];
}

function subtractTrimsFromWindow(
  winStart: number,
  winEnd: number,
  trims: Array<[number, number]>
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let cur = winStart;
  for (const [t0, t1] of trims) {
    if (t1 <= cur || t0 >= winEnd) continue;
    if (t0 > cur) out.push([cur, Math.min(t0, winEnd)]);
    cur = Math.max(cur, Math.min(t1, winEnd));
  }
  if (winEnd > cur + 0.15) out.push([cur, winEnd]);
  return out;
}

/**
 * Bucket 2 — Trail "Yapping" Compiler (@orenmeetsworld + @mollywood.films spec):
 * - Strips internalTrimRangesSec (ReCut dead air) with alternating punch-in or subtle slow Ken Burns on static talks
 * - Emits frame-accurate S1_SUBS word captions across kept spans
 * - Emits V3_TITLES opening hook card
 * - Inserts V2_OVERLAY scenic B-roll cutaways over splice points / every ~6s
 * - Enables 48kHz speech EQ (live_trail_48k) and yPercent=68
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
      if (rawDur < 5.5 || rawDur > 95) continue;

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
        durationFrames: Math.max(1, Math.round(asset.durationSec * fps)),
        sourceFps: fps,
        width: 540,
        height: 960,
        ...(asset.transcriptWords?.length
          ? {
              transcriptWords: asset.transcriptWords.map((w) => ({
                word: w.word,
                start: w.start,
                end: w.end,
              })),
            }
          : {}),
      };

      const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
      const v2 = doc.tracks.find((t) => t.id === "V2_OVERLAY");
      const v3 = doc.tracks.find((t) => t.id === "V3_TITLES");
      const a1 = doc.tracks.find((t) => t.id === "A1_LIVE")!;
      const s1 = doc.tracks.find((t) => t.id === "S1_SUBS");

      // Build clean ordered sub-segments: supports non-linear keptSpans (cold-open reorder) + silence/editorial trims
      const trims = [...yap.internalTrimRangesSec].sort((a, b) => a[0] - b[0]);
      const baseWindows: Array<[number, number]> = yap.keptSpans?.length
        ? yap.keptSpans.filter(([k0, k1]) => k1 > k0 + 0.25)
        : [[yap.inSec, yap.outSec]];
      const spans: Array<[number, number]> = baseWindows.flatMap(([w0, w1]) => subtractTrimsFromWindow(w0, w1, trims));

      const isStaticTalking = !asset.cleanShots.some((sh) => sh.motionClass === "forward_walk");
      const words = (asset.transcriptWords ?? []).filter((w) => w.word?.trim());
      const cutaways = collectScenicCutaways(index, asset.assetId, yap.brollAssetIds);

      const style = yap.yapStyle;
      const initialFaceHoldF = Math.round((style === "visual_overlay" ? 2.5 : style === "walking_candid" ? 4.5 : 3.5) * fps);
      const spacingF = Math.round((style === "visual_overlay" ? 3.5 : style === "walking_candid" ? 11.0 : 6.0) * fps);
      const tailKeepFaceF = Math.round((style === "visual_overlay" ? 1.2 : style === "walking_candid" ? 2.0 : 1.5) * fps);
      const cutMaxDurF = Math.round((style === "visual_overlay" ? 2.2 : style === "walking_candid" ? 2.0 : 2.5) * fps);

      let tlCursorF = 0;
      let phraseIdx = 0;
      let cutawayIdx = 0;
      let lastCutawayEndF = initialFaceHoldF;
      const spanStartFrames: number[] = [];

      spans.forEach(([s0, s1Sec], segIdx) => {
        const durF = Math.round(s1Sec * fps) - Math.round(s0 * fps);
        if (durF <= 0) return;
        spanStartFrames.push(tlCursorF);
        const trimF = Math.round(s0 * fps);
        const punchScale = segIdx % 2 === 1 ? 1.1 : 1.0;
        const clipId = `v1_${yap.yapId}_${segIdx}`;
        const audioId = `a1_${yap.yapId}_${segIdx}`;

        v1.items.push({
          id: clipId,
          trackId: "V1_MAIN",
          type: "video",
          assetId: asset.assetId,
          startFrame: tlCursorF,
          durationInFrames: durF,
          trimBeforeFrames: trimF,
          playbackRate: 1,
          transform: { scale: punchScale, xPct: 0, yPct: 0 },
          ...(isStaticTalking && durF >= 3 * fps
            ? {
                kenBurns: {
                  startScale: punchScale,
                  endScale: Number((punchScale + 0.06).toFixed(2)),
                  startXPct: 0,
                  startYPct: 0,
                  endXPct: 0,
                  endYPct: 0,
                },
              }
            : {}),
          linkedAudioClipId: audioId,
          whySelected: segIdx === 0 ? "Yap opener (dead air trimmed)" : "Yap continuation (ReCut splice)",
        });

        a1.items.push({
          id: audioId,
          trackId: "A1_LIVE",
          type: "audio",
          assetId: asset.assetId,
          startFrame: tlCursorF,
          durationInFrames: durF,
          trimBeforeFrames: trimF,
          gainDb: 0,
          fadeInFrames: 2,
          fadeOutFrames: 2,
          dspProfile: "live_trail_48k",
          linkedVideoClipId: clipId,
        });

        // Frame-exact S1_SUBS phrases mapped from transcriptWords inside [s0, s1Sec]
        if (s1 && words.length > 0) {
          const segWords = words.filter((w) => w.end > s0 + 0.015 && w.start < s1Sec - 0.015);
          let chunk: typeof segWords = [];
          const flushChunk = () => {
            if (!chunk.length) return;
            const cStartSec = Math.max(s0, chunk[0].start);
            const cEndSec = Math.min(s1Sec, Math.max(cStartSec + 0.25, chunk[chunk.length - 1].end));
            const pStartF = tlCursorF + Math.max(0, Math.round((cStartSec - s0) * fps));
            const pDurF = Math.max(6, Math.round((cEndSec - cStartSec) * fps));
            const subWords: SubtitleWord[] = chunk.map((w, wi) => {
              const rs = Math.max(0, Math.round((Math.max(cStartSec, w.start) - cStartSec) * fps));
              const re = Math.max(rs + 2, Math.min(pDurF, Math.round((Math.min(cEndSec, w.end) - cStartSec) * fps)));
              return { id: `sw_${phraseIdx}_${wi}`, text: w.word.trim(), relStartFrame: rs, relEndFrame: re };
            });
            s1.items.push({
              id: `sub_${yap.yapId}_${phraseIdx++}`,
              trackId: "S1_SUBS",
              type: "subtitle_phrase",
              sourceAudioClipId: audioId,
              startFrame: pStartF,
              durationInFrames: pDurF,
              words: subWords,
            });
            chunk = [];
          };
          for (const w of segWords) {
            chunk.push(w);
            if (chunk.length >= 5 || /[.!?…]$/.test(w.word.trim())) flushChunk();
          }
          flushChunk();
        }

        // Insert visual-proof / scenic B-roll cutaways on V2_OVERLAY (cadence tuned by yapStyle)
        if (v2 && cutaways.length > 0 && durF >= Math.round(2.0 * fps)) {
          const spanEndF = tlCursorF + durF;
          const minCutF = Math.round(1.8 * fps);
          const minGapAfterPrevF = style === "visual_overlay" ? Math.round(2.2 * fps) : Math.round(3.5 * fps);
          let nextCutStartF =
            segIdx > 0 && tlCursorF >= lastCutawayEndF + minGapAfterPrevF
              ? Math.max(0, tlCursorF - Math.min(6, Math.floor(minCutF * 0.2)))
              : Math.max(tlCursorF + initialFaceHoldF, lastCutawayEndF + minGapAfterPrevF);

          while (nextCutStartF + minCutF <= spanEndF - tailKeepFaceF) {
            const pick = cutaways[cutawayIdx % cutaways.length];
            cutawayIdx++;
            if (!doc.assets[pick.asset.assetId]) {
              doc.assets[pick.asset.assetId] = {
                id: pick.asset.assetId,
                filename: pick.asset.filename,
                kind: "video",
                proxyPath: pick.asset.proxyPath,
                durationFrames: Math.max(1, Math.round(pick.asset.durationSec * fps)),
                sourceFps: fps,
                width: 540,
                height: 960,
              };
            }
            const availF = Math.max(15, Math.round((Math.min(pick.shot.cleanOutSec, pick.asset.durationSec) - pick.shot.cleanInSec) * fps));
            const maxHereF = Math.max(minCutF, spanEndF - tailKeepFaceF - nextCutStartF);
            const cutDurF = Math.min(availF, Math.min(maxHereF, cutMaxDurF));
            v2.items.push({
              id: `v2_broll_${yap.yapId}_${cutawayIdx}`,
              trackId: "V2_OVERLAY",
              type: "video",
              assetId: pick.asset.assetId,
              startFrame: nextCutStartF,
              durationInFrames: cutDurF,
              trimBeforeFrames: Math.round(pick.shot.cleanInSec * fps),
              playbackRate: 1,
              transform: { scale: 1, xPct: 0, yPct: 0 },
              whySelected: pick.isPreferred
                ? "Topic-matched visual proof cutaway (Stage C brollAssetIds)"
                : segIdx > 0 && nextCutStartF <= tlCursorF
                  ? "Scenic B-roll cutaway over Yap jump cut"
                  : `Intra-span B-roll cutaway (${style ?? "default"} rhythm)`,
            });
            lastCutawayEndF = nextCutStartF + cutDurF;
            nextCutStartF = lastCutawayEndF + spacingF;
          }
        }

        tlCursorF += durF;
      });

      // Continuous -28 dB harvested field/room-tone bed so ReCut splices never drop into dead digital silence
      attachHarvestedAmbienceBed({
        doc,
        idx: index,
        durationFrames: tlCursorF,
        fps,
        gainDb: -28,
        itemId: `a4_yap_bed_${yap.yapId}`,
      });

      // Opening V3_TITLES hook card (first 2.8s)
      if (v3 && v1.items.length > 0 && yap.hookLine?.trim()) {
        const headline = yap.hookLine.trim().slice(0, 72);
        v3.items.push({
          id: `v3_yap_hook_${yap.yapId}`,
          trackId: "V3_TITLES",
          type: "depth_title",
          targetVideoClipId: v1.items[0].id,
          startFrame: 4,
          durationInFrames: Math.min(Math.max(36, Math.round(2.8 * fps)), Math.max(24, tlCursorF - 6)),
          maskMode: "none",
          depthCutoff: 0.5,
          depthFeather: 0.04,
          headline,
          animation: "fade_track_wide",
          typography: { fontFamily: "Avenir Next", headlineSizePx: 42, yPercent: 22, colorHex: "#F8F6F0", opacity: 0.96 },
          label: `Hook: ${headline.slice(0, 32)}`,
        });
      }

      // Optional V3_TITLES narrative bridge cards when splicing two thoughts without VO
      if (v3 && v1.items.length > 0 && yap.bridgeTitles?.length) {
        yap.bridgeTitles.forEach((bt, bi) => {
          const bStart = spanStartFrames[bt.atSpanIndex];
          if (bStart === undefined || bStart >= tlCursorF - 6) return;
          const targetClip = v1.items[Math.min(bt.atSpanIndex, v1.items.length - 1)];
          const bDur = Math.min(Math.round(2.2 * fps), Math.max(18, tlCursorF - bStart));
          v3.items.push({
            id: `v3_yap_bridge_${yap.yapId}_${bi}`,
            trackId: "V3_TITLES",
            type: "depth_title",
            targetVideoClipId: targetClip.id,
            startFrame: bStart,
            durationInFrames: bDur,
            maskMode: "none",
            depthCutoff: 0.5,
            depthFeather: 0.04,
            headline: bt.text.trim().slice(0, 72),
            animation: "fade_track_wide",
            typography: { fontFamily: "Avenir Next", headlineSizePx: 38, yPercent: 32, colorHex: "#F8F6F0", opacity: 0.96 },
            label: `Bridge: ${bt.text.trim().slice(0, 32)}`,
          });
        });
      }

      const lint = lintProject(doc, { lane: "lane_5", clipIndex: index });
      results.push({ yapId: yap.yapId, project: doc, lint });
    }
  }

  return results;
}
