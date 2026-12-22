import fs from "node:fs";
import type { CleanShot, DayClipIndex, IndexedAsset } from "../../shared/clipIndexSchema";
import type { EmergentStoryConcept } from "../../shared/dayAuditSchema";
import type { MediaAsset, ProjectDocument } from "../../shared/schema";
import { attachHarvestedAmbienceBed } from "./referenceAudioHelper";

export interface BrollCandidate {
  a: IndexedAsset;
  s: CleanShot;
}

export interface StoryTimelineResult {
  liveBreakoutWindows: Array<{ startFrame: number; endFrame: number }>;
  endFrame: number;
}

/**
 * Populates a Story / Day Recap ProjectDocument with:
 * - Story-matched sourceAssetIds prioritized ahead of general scenic B-roll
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
  buildAsset: (id: string, filename: string, proxyPath: string, isStill: boolean, durFrames: number, fps?: number) => MediaAsset;
}): StoryTimelineResult {
  const { doc, idx, broll, auditStory, totF, fps, hasPolishedVo, buildAsset } = params;
  const toF = (sec: number) => Math.max(0, Math.round(sec * fps));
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

  const appendBrollSpan = (spanF: number, beatPreferredIds?: string[], beatNote?: string) => {
    const targetEnd = Math.min(totF, curF + spanF);
    const isFastRecap = auditStory?.category === "day_recap";
    const beatSet = beatPreferredIds?.length ? new Set(beatPreferredIds) : null;
    const pool = beatSet
      ? [
          ...orderedBroll.filter((p) => beatSet.has(p.a.assetId)),
          ...orderedBroll.filter((p) => !beatSet.has(p.a.assetId)),
        ]
      : orderedBroll;
    let beatStep = 0;
    while (curF < targetEnd && pool.length) {
      let p = beatSet ? pool[beatStep++ % pool.length] : pool[step++ % pool.length];
      if (p.a.assetId === prev && pool.length > 1) p = beatSet ? pool[beatStep++ % pool.length] : pool[step++ % pool.length];
      prev = p.a.assetId;
      if (!doc.assets[p.a.assetId]) doc.assets[p.a.assetId] = buildAsset(p.a.assetId, p.a.filename, p.a.proxyPath, false, toF(p.a.durationSec), fps);
      const availF = Math.max(15, toF(Math.min(p.s.cleanOutSec, p.a.durationSec) - p.s.cleanInSec));
      const capF = isFastRecap ? (step % 2 === 0 ? 54 : 42) : (step % 3 === 0 ? 96 : 66);
      const durF = Math.min(targetEnd - curF, Math.min(availF, capF));
      v1.items.push({
        id: `v1_${curF}`, trackId: "V1_MAIN", type: "video", assetId: p.a.assetId, startFrame: curF, durationInFrames: durF,
        trimBeforeFrames: toF(p.s.cleanInSec), playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 },
        whySelected: beatSet?.has(p.a.assetId)
          ? beatNote || "Beat-locked story B-roll"
          : preferredIds.has(p.a.assetId)
            ? "Story-matched scenic B-roll"
            : "Supporting day B-roll",
      });
      curF += durF;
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
    attachHarvestedAmbienceBed({ doc, idx, durationFrames: curF, fps, gainDb: -25, itemId: "a4_story_amb" });
    return { liveBreakoutWindows, endFrame: curF };
  }

  if (auditStory?.beatSheet?.length) {
    let nextQuoteIdx = 0;
    for (const beat of [...auditStory.beatSheet].sort((a, b) => a.beatIndex - b.beatIndex)) {
      if (curF >= totF) break;
      if (beat.mode === "live_punchline" && quotes.length > 0) {
        const matchedIdx = quotes.findIndex((q, qi) => qi >= nextQuoteIdx && beat.assetIds.includes(q.assetId));
        const qi = matchedIdx >= 0 ? matchedIdx : Math.min(nextQuoteIdx, quotes.length - 1);
        appendLiveQuote(quotes[qi], qi);
        nextQuoteIdx = Math.max(nextQuoteIdx, qi + 1);
      } else {
        const beatNote = [beat.refBeatRole, beat.visualStrategy].filter(Boolean).join(" · ");
        appendBrollSpan(Math.max(24, toF(beat.durationSec)), beat.assetIds, beatNote || undefined);
      }
    }
    if (curF < totF) appendBrollSpan(totF - curF);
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

  attachHarvestedAmbienceBed({ doc, idx, durationFrames: curF, fps, gainDb: -25, itemId: "a4_story_amb" });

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
