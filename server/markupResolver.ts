import type {
  AudioClipItem,
  ProjectDocument,
  TimelineAnnotation,
  TimelineItem,
  VideoClipItem,
} from "../shared/schema";
import { formatTimecode } from "../shared/frameMath";

export interface ResolvedClipWindow {
  clipId: string;
  assetId: string;
  sourceWindowSec: [number, number];
  trailingWords?: Array<{ word: string; startSec: number; endSec: number }>;
  wordsInAndNearWindow?: Array<{ word: string; startSec: number; endSec: number }>;
}

export interface EnrichedAnnotation {
  annotationId: string;
  target: {
    kind: TimelineAnnotation["targetKind"];
    timelineFrames: [number, number];
    timecode: string;
    trackId?: string;
    clipId?: string;
    sourceBeatId?: string;
    canvasBoxPct?: TimelineAnnotation["canvasBoxPct"];
  };
  tags: TimelineAnnotation["tags"];
  note: string;
  resolvedContext: {
    outgoing?: ResolvedClipWindow;
    incoming?: ResolvedClipWindow;
    overlappingAudio: Array<{
      trackId: string;
      clipId: string;
      assetId: string;
      effectiveGainDb: number;
    }>;
  };
}

export interface HumanMarkupPacket {
  projectId: string;
  revision: number;
  humanLockedIds: string[];
  annotations: EnrichedAnnotation[];
}

function resolveClipWords(
  doc: ProjectDocument,
  item: TimelineItem,
  fps: number
): ResolvedClipWindow | undefined {
  if (item.type !== "video" && item.type !== "audio") return undefined;
  const asset = doc.assets[item.assetId];
  const trimFrames = (item as VideoClipItem | AudioClipItem).trimBeforeFrames ?? 0;
  const s0 = trimFrames / fps;
  const s1 = s0 + item.durationInFrames / fps;
  const words = asset?.transcriptWords ?? [];

  const trailingWords = words
    .filter((w) => w.end >= s1 - 1.5 && w.start <= s1 + 0.3)
    .slice(-6)
    .map((w) => ({ word: w.word, startSec: w.start, endSec: w.end }));

  const wordsInAndNearWindow = words
    .filter((w) => w.end >= Math.max(0, s0 - 1.5) && w.start <= s1 + 1.0)
    .slice(0, 12)
    .map((w) => ({ word: w.word, startSec: w.start, endSec: w.end }));

  return {
    clipId: item.id,
    assetId: item.assetId,
    sourceWindowSec: [Number(s0.toFixed(2)), Number(s1.toFixed(2))],
    ...(trailingWords.length > 0 ? { trailingWords } : {}),
    ...(wordsInAndNearWindow.length > 0 ? { wordsInAndNearWindow } : {}),
  };
}

export function buildHumanMarkupPacket(doc: ProjectDocument): HumanMarkupPacket {
  const fps = doc.meta.fps || 24;
  const humanLockedIds: string[] = [];
  for (const tr of doc.tracks) {
    for (const it of tr.items) {
      if (it.humanLocked) humanLockedIds.push(it.id);
    }
  }

  const v1 = doc.tracks.find((t) => t.id === "V1_MAIN");
  const v1Sorted = [...(v1?.items ?? [])].sort((a, b) => a.startFrame - b.startFrame);

  const openAnnotations = (doc.editorialReview.annotations ?? []).filter(
    (a) => a.status === "open"
  );

  const annotations: EnrichedAnnotation[] = openAnnotations.map((ann) => {
    const [f0, f1] = ann.frameRange;
    const mid = Math.round((f0 + f1) / 2);

    let outgoingItem: TimelineItem | undefined;
    let incomingItem: TimelineItem | undefined;
    for (let i = 0; i < v1Sorted.length; i++) {
      const cur = v1Sorted[i];
      const curEnd = cur.startFrame + cur.durationInFrames;
      if (ann.targetKind === "seam") {
        if (Math.abs(curEnd - mid) <= fps * 1.5 && i + 1 < v1Sorted.length) {
          outgoingItem = cur;
          incomingItem = v1Sorted[i + 1];
          break;
        }
      }
      if (cur.startFrame <= f1 && curEnd >= f0) {
        if (!outgoingItem) outgoingItem = cur;
        incomingItem = cur;
      }
    }

    const overlappingAudio: EnrichedAnnotation["resolvedContext"]["overlappingAudio"] = [];
    for (const tr of doc.tracks) {
      if (!tr.kind.startsWith("audio_") || tr.muted) continue;
      for (const it of tr.items) {
        if (it.type !== "audio" || it.muted) continue;
        const itEnd = it.startFrame + it.durationInFrames;
        if (it.startFrame <= f1 && itEnd >= f0) {
          overlappingAudio.push({
            trackId: tr.id,
            clipId: it.id,
            assetId: it.assetId,
            effectiveGainDb: Number(((tr.gainDb ?? 0) + it.gainDb).toFixed(1)),
          });
        }
      }
    }

    return {
      annotationId: ann.annotationId,
      target: {
        kind: ann.targetKind,
        timelineFrames: ann.frameRange,
        timecode: `${formatTimecode(f0, fps)} - ${formatTimecode(f1, fps)}`,
        ...(ann.trackId ? { trackId: ann.trackId } : {}),
        ...(ann.clipId ? { clipId: ann.clipId } : {}),
        ...(ann.sourceBeatId ? { sourceBeatId: ann.sourceBeatId } : {}),
        ...(ann.canvasBoxPct ? { canvasBoxPct: ann.canvasBoxPct } : {}),
      },
      tags: ann.tags,
      note: ann.note,
      resolvedContext: {
        ...(outgoingItem ? { outgoing: resolveClipWords(doc, outgoingItem, fps) } : {}),
        ...(incomingItem && incomingItem.id !== outgoingItem?.id
          ? { incoming: resolveClipWords(doc, incomingItem, fps) }
          : {}),
        overlappingAudio,
      },
    };
  });

  return {
    projectId: doc.projectId,
    revision: doc.revision,
    humanLockedIds,
    annotations,
  };
}
