import type { DayClipIndex } from "./clipIndexSchema";
import type { AudioClipItem, ProjectDocument, TimelineItem, VideoClipItem } from "./schema";

export type StructureKind = "hook" | "scene" | "pause" | "demo";

export interface StructureSegment {
  kind: StructureKind;
  label: string;
  startFrame: number;
  endFrame: number;
}

function speechSpans(project: ProjectDocument): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const t of project.tracks) {
    if ((t.id !== "A1_LIVE" && t.id !== "A2_VO") || t.muted) continue;
    for (const it of t.items) {
      if (it.type !== "audio" || it.muted) continue;
      spans.push([it.startFrame, it.startFrame + it.durationInFrames]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  return merged;
}

/**
 * Derives a domain-neutral structure ribbon from the timeline itself:
 * hook (first ≤3s), scenes (runs of V1 clips sharing a sourceBeatId prefix, or ~8s chunks),
 * pauses (≥1.4s without A1/A2 speech once speech has started), and demo blocks (scene/graphic items).
 */
export function computeStructureSegments(project: ProjectDocument): StructureSegment[] {
  const fps = project.meta.fps || 24;
  const v1 = project.tracks.find((t) => t.id === "V1_MAIN");
  const v1Items = [...(v1?.items ?? [])].filter((i) => !i.muted).sort((a, b) => a.startFrame - b.startFrame);
  if (v1Items.length === 0) return [];

  const endFrame = Math.max(...v1Items.map((i) => i.startFrame + i.durationInFrames));
  const segs: StructureSegment[] = [];
  const hookEnd = Math.min(endFrame, Math.round(fps * 3));
  segs.push({ kind: "hook", label: "Hook", startFrame: 0, endFrame: hookEnd });

  // Scenes: group by beat prefix (b1, b2…/scene ids) or fallback 8s windows
  const keyOf = (it: TimelineItem) => (it.sourceBeatId ? it.sourceBeatId.split("_")[0] : "");
  let sceneNum = 0;
  let groupStart = hookEnd;
  let groupKey = "";
  const flush = (end: number) => {
    if (end - groupStart >= Math.round(fps * 0.5)) {
      sceneNum += 1;
      segs.push({ kind: "scene", label: `Scene ${sceneNum}`, startFrame: groupStart, endFrame: end });
    }
    groupStart = end;
  };
  for (const it of v1Items) {
    const itEnd = it.startFrame + it.durationInFrames;
    if (itEnd <= hookEnd) continue;
    const k = keyOf(it);
    const isDemo = it.type === "remotion_scene" || it.type === "graphic";
    if (isDemo) {
      flush(Math.max(groupStart, it.startFrame));
      segs.push({ kind: "demo", label: "Demo", startFrame: Math.max(hookEnd, it.startFrame), endFrame: itEnd });
      groupStart = itEnd;
      groupKey = "";
      continue;
    }
    const tooLong = itEnd - groupStart > fps * 8 && !k;
    if ((groupKey && k && k !== groupKey) || tooLong) {
      flush(Math.max(groupStart, it.startFrame));
    }
    groupKey = k || groupKey;
  }
  flush(endFrame);

  // Pauses / breaths between speech spans
  const speech = speechSpans(project);
  for (let i = 1; i < speech.length; i++) {
    const gap = speech[i][0] - speech[i - 1][1];
    if (gap >= Math.round(fps * 1.4)) {
      segs.push({ kind: "pause", label: "Breath", startFrame: speech[i - 1][1], endFrame: speech[i][0] });
    }
  }
  return segs;
}

export interface JlOffset {
  videoItemId: string;
  audioItemId: string;
  /** Negative = audio enters before the picture cut (J-cut), in frames. */
  leadFrames: number;
  /** Positive = audio continues after the picture ends (L-cut), in frames. */
  tailFrames: number;
}

export function computeJlOffsets(project: ProjectDocument): JlOffset[] {
  const audioById = new Map<string, AudioClipItem>();
  for (const t of project.tracks) {
    for (const it of t.items) if (it.type === "audio" && (t.id === "A1_LIVE" || t.id === "A2_VO")) audioById.set(it.id, it);
  }
  const out: JlOffset[] = [];
  for (const t of project.tracks) {
    if (!t.id.startsWith("V")) continue;
    for (const it of t.items) {
      if (it.type !== "video") continue;
      const a = it.linkedAudioClipId ? audioById.get(it.linkedAudioClipId)
        : Array.from(audioById.values()).find(audio => audio.linkedVideoClipId === it.id);
      if (!a) continue;
      const lead = a.startFrame - it.startFrame;
      const tail = a.startFrame + a.durationInFrames - (it.startFrame + it.durationInFrames);
      if (lead !== 0 || tail !== 0) {
        out.push({ videoItemId: it.id, audioItemId: a.id, leadFrames: lead, tailFrames: tail });
      }
    }
  }
  return out;
}

export interface HandleMargin {
  headFrames: number;
  tailFrames: number;
}

/** Usable source frames before/after the clip window, stopping at the file edge or a quarantined zone. */
export function computeHandleMargin(
  item: VideoClipItem,
  project: ProjectDocument,
  clipIndex?: DayClipIndex | null
): HandleMargin | null {
  const asset = project.assets[item.assetId];
  if (!asset || !asset.durationFrames) return null;
  const fps = project.meta.fps || 24;
  const rate = item.playbackRate || 1;
  const inF = item.trimBeforeFrames;
  const outF = item.trimBeforeFrames + Math.round(item.durationInFrames * rate);
  let headLimit = 0;
  let tailLimit = asset.durationFrames;
  const stem = asset.filename.replace(/\.[^.]+$/, "");
  const idxAsset = clipIndex?.assets[stem] ?? clipIndex?.assets[item.assetId];
  for (const q of idxAsset?.quarantinedZones ?? []) {
    const qs = Math.round(q.startSec * fps);
    const qe = Math.round(q.endSec * fps);
    if (qs <= inF && qe > inF) headLimit = inF;
    if (qs < outF && qe >= outF) tailLimit = outF;
    if (qe <= inF) headLimit = Math.max(headLimit, qe);
    if (qs >= outF) tailLimit = Math.min(tailLimit, qs);
  }
  return { headFrames: Math.max(0, inF - headLimit), tailFrames: Math.max(0, tailLimit - outF) };
}

export interface PhraseGroup {
  startFrame: number;
  endFrame: number;
  text: string;
  itemIds: string[];
}

/** Merges adjacent subtitle phrases into readable bars when zoomed out (minPx per group). */
export function groupSubtitlePhrases(
  items: TimelineItem[],
  pxPerFrame: number,
  minGroupPx = 90,
  maxGapFrames = 12
): PhraseGroup[] {
  const phrases = items
    .filter((i) => i.type === "subtitle_phrase" && !i.muted)
    .sort((a, b) => a.startFrame - b.startFrame);
  const groups: PhraseGroup[] = [];
  for (const p of phrases) {
    if (p.type !== "subtitle_phrase") continue;
    const text = p.words.map((w) => w.text).join(" ");
    const end = p.startFrame + p.durationInFrames;
    const last = groups[groups.length - 1];
    const lastPx = last ? (last.endFrame - last.startFrame) * pxPerFrame : Infinity;
    if (last && lastPx < minGroupPx && p.startFrame - last.endFrame <= maxGapFrames) {
      last.endFrame = end;
      last.text = `${last.text} ${text}`;
      last.itemIds.push(p.id);
    } else {
      groups.push({ startFrame: p.startFrame, endFrame: end, text, itemIds: [p.id] });
    }
  }
  return groups;
}
