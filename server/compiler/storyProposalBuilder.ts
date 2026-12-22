import fs from "node:fs";
import type { CleanShot, DayClipIndex, IndexedAsset } from "../../shared/clipIndexSchema";
import type { EmergentStoryConcept } from "../../shared/dayAuditSchema";
import type { MediaAsset, ProjectDocument, Track } from "../../shared/schema";
import { runPythonJob } from "../pythonBridge";
import { attachHarvestedAmbienceBed } from "./referenceAudioHelper";

const IMAGE_RE = /\.(jpg|jpeg|png|webp|heic)$/i;

export interface BrollCandidate {
  a: IndexedAsset;
  s: CleanShot;
  isStill?: boolean;
}

export interface StoryTimelineResult {
  liveBreakoutWindows: Array<{ startFrame: number; endFrame: number }>;
  endFrame: number;
}

export type BuildAssetFn = (
  id: string,
  filename: string,
  proxyPath: string,
  isStill: boolean,
  durFrames: number,
  fps?: number
) => MediaAsset;

function isStillCandidate(p: BrollCandidate): boolean {
  if (typeof p.isStill === "boolean") return p.isStill;
  if (/\.(mp4|mov|m4v)$/i.test(p.a.proxyPath || p.a.filename || "")) return false;
  return p.a.mediaType === "still_photo" || IMAGE_RE.test(p.a.proxyPath || p.a.filename || "");
}

function peakCenteredTrimFrames(shot: CleanShot, assetDurSec: number, durF: number, fps: number): number {
  const inF = Math.round(shot.cleanInSec * fps);
  const outF = Math.max(inF + 1, Math.round(Math.min(shot.cleanOutSec, assetDurSec) * fps));
  const peakF = Math.round((shot.visualPeakSec ?? (shot.cleanInSec + shot.cleanOutSec) * 0.5) * fps);
  return Math.max(inF, Math.min(peakF - Math.round(durF * 0.5), Math.max(inF, outF - durF)));
}

function emitTimedGuideSubtitles(
  s1: Track | undefined,
  startF: number,
  spanF: number,
  rawText: string,
  idPrefix: string
): void {
  if (!s1 || spanF < 8) return;
  const cleaned = rawText.replace(/^\s*\[.*\]\s*$/gm, " ").replace(/\s+/g, " ").trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (!words.length) return;
  const chunkCount = Math.max(1, Math.ceil(words.length / 6));
  const chunkSize = Math.ceil(words.length / chunkCount);
  const frameAt = (i: number) => Math.round((i * spanF) / words.length);
  for (let i = 0, ci = 0; i < words.length; i += chunkSize, ci++) {
    const endIdx = Math.min(words.length, i + chunkSize);
    const rel0 = frameAt(i);
    const rel1 = Math.max(rel0 + 4, frameAt(endIdx));
    const pDur = Math.max(4, Math.min(spanF - rel0, rel1 - rel0));
    if (pDur < 2) break;
    const pid = `${idPrefix}_${ci}`;
    s1.items.push({
      id: pid,
      trackId: "S1_SUBS",
      type: "subtitle_phrase",
      startFrame: startF + rel0,
      durationInFrames: pDur,
      words: words.slice(i, endIdx).map((text, wi) => {
        const ws = Math.max(0, Math.min(pDur - 1, frameAt(i + wi) - rel0));
        const we = Math.max(ws + 1, Math.min(pDur, frameAt(i + wi + 1) - rel0));
        return { id: `${pid}_w${wi}`, text, relStartFrame: ws, relEndFrame: we };
      }),
    });
  }
}

/**
 * Builds a Live Trail Story timeline (`V1_MAIN` + `A1_LIVE` + `S1_SUBS` + `-25 dB` `A4_SFX` bed).
 */
export function populateLiveStoryTimeline(params: {
  doc: ProjectDocument;
  idx: DayClipIndex;
  broll: BrollCandidate[];
  liveSegments: Array<{ assetId: string; filename: string; proxyPath: string; inSec: number; outSec: number }>;
  fps: number;
  buildAsset: BuildAssetFn;
}): void {
  const { doc, idx, broll, liveSegments, fps, buildAsset } = params;
  const toF = (sec: number) => Math.max(0, Math.round(sec * fps));
  const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
  const a1 = doc.tracks.find((t) => t.id === "A1_LIVE")!;
  const s1 = doc.tracks.find((t) => t.id === "S1_SUBS");
  let curF = 0;
  let bIdx = 0;

  liveSegments.forEach((seg, si) => {
    const segF = Math.max(45, toF(seg.outSec - seg.inSec));
    const idxAsset = idx.assets[seg.assetId];
    if (!doc.assets[seg.assetId]) {
      doc.assets[seg.assetId] = buildAsset(
        seg.assetId,
        seg.filename,
        seg.proxyPath,
        false,
        toF(idxAsset?.durationSec ?? seg.outSec + 2),
        fps
      );
    }
    const audioId = `a1_${si}`;
    a1.items.push({
      id: audioId,
      type: "audio",
      trackId: "A1_LIVE",
      assetId: seg.assetId,
      startFrame: curF,
      durationInFrames: segF,
      trimBeforeFrames: toF(seg.inSec),
      gainDb: 0,
      fadeInFrames: 5,
      fadeOutFrames: 8,
      dspProfile: "live_trail_48k",
    });
    if (s1 && idxAsset?.transcriptWords?.length) {
      const segWords = idxAsset.transcriptWords.filter(
        (w) => w.word?.trim() && w.end > seg.inSec && w.start < seg.outSec
      );
      for (let k = 0, ci = 0; k < segWords.length; k += 5, ci++) {
        const chunk = segWords.slice(k, k + 5);
        const cStart = Math.max(seg.inSec, chunk[0].start);
        const cEnd = Math.min(seg.outSec, Math.max(cStart + 0.25, chunk[chunk.length - 1].end));
        const pStartF = curF + Math.max(0, toF(cStart - seg.inSec));
        const pDurF = Math.max(6, toF(cEnd - cStart));
        s1.items.push({
          id: `sub_ls_${si}_${ci}`,
          trackId: "S1_SUBS",
          type: "subtitle_phrase",
          sourceAudioClipId: audioId,
          startFrame: pStartF,
          durationInFrames: pDurF,
          words: chunk.map((w, wi) => {
            const rs = Math.max(0, toF(Math.max(cStart, w.start) - cStart));
            const re = Math.max(rs + 2, Math.min(pDurF, toF(Math.max(cStart, w.end) - cStart)));
            return { id: `slsw_${si}_${ci}_${wi}`, text: w.word.trim(), relStartFrame: rs, relEndFrame: re };
          }),
        });
      }
    }
    const camF = si === 0 && broll.length ? Math.min(75, segF) : 0;
    if (camF > 0) {
      v1.items.push({
        id: `v1_cam_${si}`,
        trackId: "V1_MAIN",
        type: "video",
        assetId: seg.assetId,
        startFrame: curF,
        durationInFrames: camF,
        trimBeforeFrames: toF(seg.inSec),
        playbackRate: 1,
        transform: { scale: 1, xPct: 0, yPct: 0 },
      });
    }
    let remF = segF - camF + (si < liveSegments.length - 1 ? 45 : 0);
    let vCur = curF + camF;
    while (remF > 0 && broll.length) {
      const p = broll[bIdx++ % broll.length];
      const still = isStillCandidate(p);
      if (!doc.assets[p.a.assetId]) {
        doc.assets[p.a.assetId] = buildAsset(p.a.assetId, p.a.filename, p.a.proxyPath, still, toF(p.a.durationSec), fps);
      }
      const availF = still ? 96 : Math.max(42, toF(Math.min(p.s.cleanOutSec, p.a.durationSec) - p.s.cleanInSec));
      const takeF = Math.min(remF, Math.min(96, availF));
      if (still) {
        v1.items.push({
          id: `v1_b_${si}_${bIdx}`,
          trackId: "V1_MAIN",
          type: "photo",
          assetId: p.a.assetId,
          startFrame: vCur,
          durationInFrames: takeF,
          transform: { scale: 1, xPct: 0, yPct: 0 },
          ...(takeF / fps > 2.6
            ? { kenBurns: { startScale: 1.0, endScale: 1.05, startXPct: 0, startYPct: 0, endXPct: 0, endYPct: 0 } }
            : {}),
        });
      } else {
        v1.items.push({
          id: `v1_b_${si}_${bIdx}`,
          trackId: "V1_MAIN",
          type: "video",
          assetId: p.a.assetId,
          startFrame: vCur,
          durationInFrames: takeF,
          trimBeforeFrames: peakCenteredTrimFrames(p.s, p.a.durationSec, takeF, fps),
          playbackRate: 1,
          transform: { scale: 1, xPct: 0, yPct: 0 },
        });
      }
      vCur += takeF;
      remF -= takeF;
    }
    curF = vCur;
  });

  attachHarvestedAmbienceBed({ doc, idx, durationFrames: curF, fps, gainDb: -25, itemId: "a4_live_story_amb" });
}

/**
 * Transcribes a polished VO WAV once (non-fatal) and populates `S1_SUBS` phrases
 * aligned to every `A2_VO` clip while preserving existing `sub_live_*` breakouts.
 */
export async function attachRecordedVoSubtitles(params: {
  doc: ProjectDocument;
  polishedVoPath: string;
  fps: number;
}): Promise<void> {
  const { doc, polishedVoPath, fps } = params;
  const s1 = doc.tracks.find((t) => t.id === "S1_SUBS");
  const a2 = doc.tracks.find((t) => t.id === "A2_VO");
  if (!s1 || !a2?.items.length) return;
  try {
    const tr = await runPythonJob<{ words?: Array<{ word: string; start: number; end: number }> }>({
      script: "audio_engine.py",
      subcommand: "transcribe-words",
      args: { audioPath: polishedVoPath, fps, maxWordsPerPhrase: doc.subtitleStyle.maxWordsPerPhrase },
      jobType: "transcribe-words",
      projectId: doc.projectId,
      suppressBroadcast: true,
    });
    const voWords = (tr.words ?? []).filter((w) => w.word?.trim());
    let subIdx = 0;
    for (const voClip of a2.items) {
      if (voClip.type !== "audio") continue;
      const w0 = voClip.trimBeforeFrames / fps;
      const w1 = (voClip.trimBeforeFrames + voClip.durationInFrames) / fps;
      const segWords = voWords.filter((w) => w.end > w0 + 0.02 && w.start < w1 - 0.02);
      for (let k = 0; k < segWords.length; k += 5) {
        const chunk = segWords.slice(k, k + 5);
        const cStart = Math.max(w0, chunk[0].start);
        const cEnd = Math.min(w1, Math.max(cStart + 0.25, chunk[chunk.length - 1].end));
        const pStartF = voClip.startFrame + Math.max(0, Math.round((cStart - w0) * fps));
        const pDurF = Math.max(6, Math.round((cEnd - cStart) * fps));
        s1.items.push({
          id: `sub_vo_${subIdx++}`,
          trackId: "S1_SUBS",
          type: "subtitle_phrase",
          sourceAudioClipId: voClip.id,
          startFrame: pStartF,
          durationInFrames: pDurF,
          words: chunk.map((w, wi) => {
            const rs = Math.max(0, Math.round((Math.max(cStart, w.start) - cStart) * fps));
            const re = Math.max(rs + 2, Math.min(pDurF, Math.round((Math.min(cEnd, w.end) - cStart) * fps)));
            return { id: `svw_${subIdx}_${wi}`, text: w.word.trim(), relStartFrame: rs, relEndFrame: re };
          }),
        });
      }
    }
    s1.items.sort((a, b) => a.startFrame - b.startFrame);
  } catch {
    // Non-fatal if synthetic test WAV has no speech or mlx_whisper unavailable
  }
}

/**
 * Populates a Story / Day Recap ProjectDocument with:
 * - Story-matched sourceAssetIds prioritized ahead of general scenic B-roll
 * - Peak-centered, non-repeating B-roll + still photo support with subtle Ken Burns
 * - Timed VO guide subtitles on pre-VO beatSheet scratch cuts
 * - Interleaved live punchline quotes (V1_MAIN + A1_LIVE + S1_SUBS) when present
 * - F5 rapid cadence (day_recap) vs F6 breathing cadence (standalone/tension essay)
 * - V3_TITLES opening story hook card
 */
export function populateStoryTimeline(params: {
  doc: ProjectDocument;
  idx: DayClipIndex;
  broll: BrollCandidate[];
  auditStory?: EmergentStoryConcept;
  totF: number;
  fps: number;
  takeIndex?: number;
  hasPolishedVo: boolean;
  buildAsset: BuildAssetFn;
}): StoryTimelineResult {
  const { doc, idx, broll, auditStory, fps, hasPolishedVo, buildAsset } = params;
  const toF = (sec: number) => Math.max(0, Math.round(sec * fps));
  const beatSumF =
    !hasPolishedVo && auditStory?.beatSheet?.length
      ? auditStory.beatSheet.reduce((sum, b) => sum + Math.max(24, toF(b.durationSec)), 0)
      : 0;
  const totF = Math.max(params.totF, beatSumF);

  const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
  const a1 = doc.tracks.find((t) => t.id === "A1_LIVE")!;
  const v3 = doc.tracks.find((t) => t.id === "V3_TITLES");
  const s1 = doc.tracks.find((t) => t.id === "S1_SUBS");
  const liveBreakoutWindows: Array<{ startFrame: number; endFrame: number }> = [];

  const preferredIds = new Set(auditStory?.sourceAssetIds ?? []);
  const orderedBroll = [
    ...broll.filter((p) => preferredIds.has(p.a.assetId)),
    ...broll.filter((p) => !preferredIds.has(p.a.assetId)),
  ];
  const usedSelectIds = new Set<string>();
  const usedVideoWindows = new Map<string, Array<[number, number]>>();
  const quotes = (auditStory?.livePunchlineQuotes ?? []).filter((q) => {
    const a = idx.assets[q.assetId];
    return Boolean(a?.proxyPath && fs.existsSync(a.proxyPath) && q.outSec > q.inSec + 0.5);
  });

  let curF = 0;
  let step = (params.takeIndex ?? 0) * 3;
  let prev = "";

  const appendLiveQuote = (q: (typeof quotes)[number], qi: number) => {
    const a = idx.assets[q.assetId];
    if (!a) return;
    if (!doc.assets[a.assetId]) {
      doc.assets[a.assetId] = buildAsset(a.assetId, a.filename, a.proxyPath, false, toF(a.durationSec), fps);
    }
    if (a.transcriptWords?.length && !doc.assets[a.assetId].transcriptWords?.length) {
      doc.assets[a.assetId].transcriptWords = a.transcriptWords.map((w) => ({
        word: w.word,
        start: w.start,
        end: w.end,
      }));
    }
    const durF = Math.max(30, Math.min(toF(q.outSec - q.inSec), Math.max(30, totF - curF)));
    const clipId = `v1_live_${qi}`;
    const audioId = `a1_live_${qi}`;
    const jLeadF = curF >= 6 ? 6 : 0;
    v1.items.push({
      id: clipId, trackId: "V1_MAIN", type: "video", assetId: a.assetId,
      startFrame: curF, durationInFrames: durF, trimBeforeFrames: toF(q.inSec),
      playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 },
      linkedAudioClipId: audioId, whySelected: `Live breakout: "${q.quote.slice(0, 60)}"`,
    });
    a1.items.push({
      id: audioId, trackId: "A1_LIVE", type: "audio", assetId: a.assetId,
      startFrame: curF - jLeadF, durationInFrames: durF + jLeadF,
      trimBeforeFrames: Math.max(0, toF(q.inSec) - jLeadF),
      gainDb: 0, fadeInFrames: 3, fadeOutFrames: 4, dspProfile: "live_trail_48k",
      linkedVideoClipId: clipId,
    });
    liveBreakoutWindows.push({ startFrame: curF - jLeadF, endFrame: curF + durF });
    if (s1) {
      const realWords = (a.transcriptWords ?? []).filter((w) => w.end > q.inSec && w.start < q.outSec);
      if (realWords.length > 0) {
        s1.items.push({
          id: `sub_live_${qi}`, trackId: "S1_SUBS", type: "subtitle_phrase", sourceAudioClipId: audioId,
          startFrame: curF, durationInFrames: durF,
          words: realWords.map((w, wi) => {
            const relStart = Math.max(0, Math.min(durF - 1, toF(Math.max(0, w.start - q.inSec))));
            const relEnd = Math.max(relStart + 1, Math.min(durF, toF(Math.max(0, w.end - q.inSec))));
            return { id: `slw_${qi}_${wi}`, text: w.word.trim(), relStartFrame: relStart, relEndFrame: relEnd };
          }),
        });
      } else if (q.quote.trim()) {
        const qWords = q.quote.trim().split(/\s+/);
        const wDur = Math.max(2, Math.floor(durF / Math.max(1, qWords.length)));
        s1.items.push({
          id: `sub_live_${qi}`, trackId: "S1_SUBS", type: "subtitle_phrase", sourceAudioClipId: audioId,
          startFrame: curF, durationInFrames: durF,
          words: qWords.map((w, wi) => ({
            id: `slw_${qi}_${wi}`, text: w, relStartFrame: wi * wDur, relEndFrame: Math.min(durF, (wi + 1) * wDur),
          })),
        });
      }
    }
    prev = a.assetId;
    curF += durF;
  };

  const emitVisualCandidate = (p: BrollCandidate, durF: number, whySelected: string) => {
    const still = isStillCandidate(p);
    if (!doc.assets[p.a.assetId]) {
      doc.assets[p.a.assetId] = buildAsset(p.a.assetId, p.a.filename, p.a.proxyPath, still, toF(p.a.durationSec), fps);
    }
    if (still) {
      v1.items.push({
        id: `v1_${curF}`,
        trackId: "V1_MAIN",
        type: "photo",
        assetId: p.a.assetId,
        startFrame: curF,
        durationInFrames: durF,
        transform: { scale: 1, xPct: 0, yPct: 0 },
        ...(durF / fps > 2.6
          ? { kenBurns: { startScale: 1.0, endScale: 1.05, startXPct: 0, startYPct: 0, endXPct: 0, endYPct: 0 } }
          : {}),
        whySelected,
      });
    } else {
      const inF = Math.round(p.s.cleanInSec * fps);
      const outF = Math.max(inF + 1, Math.round(Math.min(p.s.cleanOutSec, p.a.durationSec) * fps));
      let trimF = peakCenteredTrimFrames(p.s, p.a.durationSec, durF, fps);
      const prevWins = usedVideoWindows.get(p.a.assetId) ?? [];
      const overlapsPrev = (cand: number) =>
        prevWins.some(([w0, w1]) => Math.min(cand + durF, w1) - Math.max(cand, w0) > Math.round(0.4 * fps));
      if (overlapsPrev(trimF)) {
        const candidates = [inF, Math.max(inF, outF - durF), ...prevWins.map(([, w1]) => w1 + Math.round(0.5 * fps))];
        const alt = candidates.find((c) => c >= inF && c + durF <= outF && !overlapsPrev(c));
        if (alt !== undefined) trimF = alt;
      }
      prevWins.push([trimF, trimF + durF]);
      usedVideoWindows.set(p.a.assetId, prevWins);
      v1.items.push({
        id: `v1_${curF}`,
        trackId: "V1_MAIN",
        type: "video",
        assetId: p.a.assetId,
        startFrame: curF,
        durationInFrames: durF,
        trimBeforeFrames: trimF,
        playbackRate: 1,
        transform: { scale: 1, xPct: 0, yPct: 0 },
        whySelected,
      });
    }
    usedSelectIds.add(p.s.selectId);
    prev = p.a.assetId;
    curF += durF;
  };

  const resolveBeatCandidates = (beatPreferredIds: string[]): BrollCandidate[] => {
    const beatSet = new Set(beatPreferredIds);
    const fromBroll = orderedBroll.filter((p) => beatSet.has(p.a.assetId));
    const foundAssets = new Set(fromBroll.map((p) => p.a.assetId));
    const extras: BrollCandidate[] = [];
    for (const id of beatPreferredIds) {
      if (foundAssets.has(id)) continue;
      const a = idx.assets[id];
      if (!a || !a.proxyPath || !fs.existsSync(a.proxyPath)) continue;
      const still = !/\.(mp4|mov|m4v)$/i.test(a.proxyPath || a.filename) && (a.mediaType === "still_photo" || IMAGE_RE.test(a.proxyPath || a.filename));
      const bestShot = a.cleanShots.find((s) => still || Math.min(s.cleanOutSec, a.durationSec) - s.cleanInSec >= 1.2);
      if (bestShot) {
        extras.push({ a, s: bestShot, isStill: still });
        foundAssets.add(id);
      }
    }
    const combined = [...fromBroll, ...extras];
    const orderIdx = new Map(beatPreferredIds.map((id, i) => [id, i]));
    combined.sort((x, y) => {
      const ux = usedSelectIds.has(x.s.selectId) ? 1 : 0;
      const uy = usedSelectIds.has(y.s.selectId) ? 1 : 0;
      if (ux !== uy) return ux - uy;
      return (orderIdx.get(x.a.assetId) ?? 999) - (orderIdx.get(y.a.assetId) ?? 999);
    });
    return combined;
  };

  const appendBrollSpan = (spanF: number, beatPreferredIds?: string[], beatNote?: string) => {
    const targetEnd = Math.min(totF, curF + spanF);
    const isFastRecap = auditStory?.category === "day_recap";

    if (beatPreferredIds?.length) {
      const beatPool = resolveBeatCandidates(beatPreferredIds);
      const beatUsedThisSpan = new Set<string>();
      for (let bi = 0; bi < beatPool.length && curF < targetEnd; bi++) {
        const p = beatPool[bi];
        if (beatUsedThisSpan.has(p.s.selectId)) continue;
        if (p.a.assetId === prev && beatPool.length > 1 && bi === 0) continue;
        const remainingMatches = beatPool.slice(bi).filter((x) => !beatUsedThisSpan.has(x.s.selectId)).length;
        const still = isStillCandidate(p);
        const availF = still ? 150 : Math.max(15, toF(Math.min(p.s.cleanOutSec, p.a.durationSec) - p.s.cleanInSec));
        const maxPerClipF = isFastRecap ? 66 : 150;
        const idealF = Math.ceil((targetEnd - curF) / Math.max(1, remainingMatches));
        const durF = Math.min(targetEnd - curF, Math.min(availF, Math.min(maxPerClipF, Math.max(24, idealF))));
        if (durF < 8) break;
        emitVisualCandidate(p, durF, beatNote || "Beat-locked story B-roll");
        beatUsedThisSpan.add(p.s.selectId);
      }
    }

    while (curF < targetEnd && orderedBroll.length) {
      const unused = orderedBroll.filter((p) => !usedSelectIds.has(p.s.selectId));
      const pool = unused.length > 0 ? unused : orderedBroll;
      let p = pool[step++ % pool.length];
      if (p.a.assetId === prev && pool.length > 1) p = pool[step++ % pool.length];
      const still = isStillCandidate(p);
      const availF = still ? 120 : Math.max(15, toF(Math.min(p.s.cleanOutSec, p.a.durationSec) - p.s.cleanInSec));
      const capF = isFastRecap ? (step % 2 === 0 ? 54 : 42) : (step % 3 === 0 ? 96 : 66);
      const durF = Math.min(targetEnd - curF, Math.min(availF, capF));
      if (durF < 8) break;
      emitVisualCandidate(
        p,
        durF,
        preferredIds.has(p.a.assetId) ? "Story-matched scenic B-roll" : "Supporting day B-roll"
      );
    }
  };

  // Before narration is recorded, time the draft against the selected field sound.
  if (!hasPolishedVo && auditStory?.scratchBeats?.length) {
    if (quotes.length !== (auditStory.livePunchlineQuotes?.length ?? 0)) throw new Error("Missing scratch quote media");
    for (const beat of auditStory.scratchBeats) {
      if ("quoteIndex" in beat) {
        const q = quotes[beat.quoteIndex];
        if (!q || curF + toF(q.outSec - q.inSec) > totF) throw new Error("Invalid scratch quote or duration");
        appendLiveQuote(q, beat.quoteIndex);
        continue;
      }
      const a = idx.assets[beat.assetId];
      const durationInFrames = toF(beat.durationSec);
      if (!a || !fs.existsSync(a.proxyPath) || beat.inSec + beat.durationSec > a.durationSec || durationInFrames < 15)
        throw new Error("Invalid scratch window for " + beat.assetId);
      doc.assets[a.assetId] ??= buildAsset(a.assetId, a.filename, a.proxyPath, false, toF(a.durationSec), fps);
      const common = { assetId: a.assetId, startFrame: curF, durationInFrames, trimBeforeFrames: toF(beat.inSec) };
      const vid = "picture_" + curF, aid = "field_" + curF;
      v1.items.push({ ...common, id: vid, type: "video", trackId: "V1_MAIN", playbackRate: 1,
        transform: { scale: 1, xPct: 0, yPct: 0 }, linkedAudioClipId: aid, whySelected: beat.text });
      a1.items.push({ ...common, id: aid, type: "audio", trackId: "A1_LIVE", gainDb: -12, dspProfile: "live_trail_48k",
        fadeInFrames: 5, fadeOutFrames: 6, linkedVideoClipId: vid });
      const words = beat.text.split(/\s+/);
      const frame = (i: number) => Math.round(i * durationInFrames / words.length);
      const size = Math.ceil(words.length / Math.ceil(words.length / 5));
      for (let i = 0; i < words.length; i += size) {
        const id = "draft_" + (curF + frame(i));
        s1?.items.push({ id, type: "subtitle_phrase", trackId: "S1_SUBS", sourceAudioClipId: aid,
          startFrame: curF + frame(i), durationInFrames: frame(Math.min(words.length, i + size)) - frame(i),
          words: words.slice(i, i + size).map((text, j) => ({ id: id + "_" + j, text,
            relStartFrame: frame(i + j) - frame(i), relEndFrame: frame(i + j + 1) - frame(i) })) });
      }
      curF += durationInFrames;
    }
    // @susi.ritter Day Recaps run pure VO over one continuous music bed (no jumping ambient field noise across 1.5-2.5s cuts)
  if (auditStory?.category !== "day_recap") {
    attachHarvestedAmbienceBed({ doc, idx, durationFrames: curF, fps, gainDb: -25, itemId: "a4_story_amb" });
  }
    return { liveBreakoutWindows, endFrame: curF };
  }

  if (auditStory?.beatSheet?.length) {
    const sortedBeats = [...auditStory.beatSheet].sort((a, b) => a.beatIndex - b.beatIndex);
    // Group contiguous "vo" beats separated by "live_punchline" beats for verbatim guide subtitle mapping
    const voGroups: Array<Array<typeof sortedBeats[number]>> = [];
    let curGroup: Array<typeof sortedBeats[number]> = [];
    for (const beat of sortedBeats) {
      if (beat.mode === "live_punchline" && quotes.length > 0) {
        if (curGroup.length) {
          voGroups.push(curGroup);
          curGroup = [];
        }
      } else {
        curGroup.push(beat);
      }
    }
    if (curGroup.length) voGroups.push(curGroup);

    const scriptBlocks = (auditStory.draftOutlineOrScript || "")
      .split(/^\s*\[LIVE[^\]]*\][^\n]*$/gim)
      .map((seg) => seg.trim())
      .filter((seg) => seg.replace(/^\s*\[.*\]\s*$/gm, "").trim().length > 0);
    const guideTextByBeatIdx = new Map<number, string>();
    if (!hasPolishedVo && s1) {
      if (scriptBlocks.length === voGroups.length && scriptBlocks.length > 0) {
        voGroups.forEach((group, gi) => {
          const cleaned = scriptBlocks[gi].replace(/^\s*\[.*\]\s*$/gm, " ").replace(/\s+/g, " ").trim();
          const allWords = cleaned.split(/\s+/).filter(Boolean);
          const totalDur = group.reduce((s, b) => s + Math.max(0.5, b.durationSec), 0);
          let wCursor = 0;
          group.forEach((b, bi) => {
            const share = bi === group.length - 1
              ? allWords.length - wCursor
              : Math.max(1, Math.round((allWords.length * Math.max(0.5, b.durationSec)) / Math.max(0.5, totalDur)));
            const slice = allWords.slice(wCursor, Math.min(allWords.length, wCursor + share));
            wCursor += slice.length;
            if (slice.length) guideTextByBeatIdx.set(b.beatIndex, slice.join(" "));
          });
        });
      } else {
        for (const b of sortedBeats) {
          if (b.mode !== "live_punchline" && b.lineOrQuote?.trim()) {
            guideTextByBeatIdx.set(b.beatIndex, b.lineOrQuote.trim());
          }
        }
      }
    }

    let nextQuoteIdx = 0;
    for (const beat of sortedBeats) {
      if (curF >= totF) break;
      if (beat.mode === "live_punchline" && quotes.length > 0) {
        const matchedIdx = quotes.findIndex((q, qi) => qi >= nextQuoteIdx && beat.assetIds.includes(q.assetId));
        const qi = matchedIdx >= 0 ? matchedIdx : Math.min(nextQuoteIdx, quotes.length - 1);
        appendLiveQuote(quotes[qi], qi);
        nextQuoteIdx = Math.max(nextQuoteIdx, qi + 1);
      } else {
        const beatStartF = curF;
        const beatNote = [beat.refBeatRole, beat.visualStrategy].filter(Boolean).join(" · ");
        appendBrollSpan(Math.max(24, toF(beat.durationSec)), beat.assetIds, beatNote || undefined);
        const guideText = guideTextByBeatIdx.get(beat.beatIndex);
        if (guideText && curF > beatStartF) {
          emitTimedGuideSubtitles(s1, beatStartF, curF - beatStartF, guideText, `sub_guide_b${beat.beatIndex}`);
        }
      }
    }
    if (hasPolishedVo && curF < totF) appendBrollSpan(totF - curF);
  } else if (quotes.length > 0) {
    // Preserve live punchline breakouts BOTH for scratch cuts AND when a polished VO is attached!
    const quoteTotF = quotes.reduce((sum, q) => sum + toF(q.outSec - q.inSec), 0);
    const gapCount = hasPolishedVo ? quotes.length + 1 : quotes.length;
    const brollBudgetPerGap = Math.max(60, Math.floor(Math.max(0, totF - quoteTotF) / Math.max(1, gapCount)));
    if (hasPolishedVo && curF < totF) {
      appendBrollSpan(brollBudgetPerGap);
    }
    quotes.forEach((q, qi) => {
      if (curF < totF) appendLiveQuote(q, qi);
      if (curF < totF) appendBrollSpan(brollBudgetPerGap);
    });
    if (curF < totF) appendBrollSpan(totF - curF);
  } else {
    appendBrollSpan(totF);
  }

  // @susi.ritter Day Recaps run pure VO over one continuous music bed (no jumping ambient field noise across 1.5-2.5s cuts)
  if (auditStory?.category !== "day_recap") {
    attachHarvestedAmbienceBed({ doc, idx, durationFrames: curF, fps, gainDb: -25, itemId: "a4_story_amb" });
  }

  if (v3 && v1.items.length > 0 && auditStory?.hookHeadline) {
    const headline = auditStory.hookHeadline.trim().slice(0, 72);
    v3.items.push({
      id: "v3_story_hook", trackId: "V3_TITLES", type: "depth_title", targetVideoClipId: v1.items[0].id,
      startFrame: 6, durationInFrames: Math.min(Math.round(3.2 * fps), Math.max(24, curF - 8)),
      maskMode: "none", depthCutoff: 0.5, depthFeather: 0.04, headline, animation: "fade_track_wide",
      typography: { fontFamily: "Georgia", headlineSizePx: 44, yPercent: 26, colorHex: "#F8F6F0", opacity: 0.96 },
      label: `Story Hook: ${headline.slice(0, 32)}`,
    });
  }
  return { liveBreakoutWindows, endFrame: curF };
}
