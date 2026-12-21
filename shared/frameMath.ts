import type {
  MediaAsset,
  PhotoClipItem,
  TransitionSpec,
  VideoClipItem,
} from "./schema.js";

export function secToFrames(sec: number, fps: number): number {
  if (!Number.isFinite(sec) || !Number.isFinite(fps) || fps <= 0) {
    return 0;
  }
  return Math.round(sec * fps);
}

export function framesToSec(frames: number, fps: number): number {
  if (!Number.isFinite(frames) || !Number.isFinite(fps) || fps <= 0) {
    return 0;
  }
  return frames / fps;
}

export function formatTimecode(frames: number, fps: number): string {
  const safeFps = Math.max(1, Math.round(fps));
  const negative = frames < 0;
  const absFrames = Math.abs(Math.round(frames));
  const ff = absFrames % safeFps;
  const totalSeconds = Math.floor(absFrames / safeFps);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mm = totalMinutes % 60;
  const hh = Math.floor(totalMinutes / 60);

  const pad = (n: number) => String(n).padStart(2, "0");
  const prefix = negative ? "-" : "";
  if (hh > 0) {
    return `${prefix}${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
  }
  return `${prefix}${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

export type V1VisualItem = VideoClipItem | PhotoClipItem;

export interface SeamTransitionSpan {
  fromFrame: number;
  durationInFrames: number;
  spec: TransitionSpec;
  prevItem: V1VisualItem;
  nextItem: V1VisualItem;
}

export interface SyncLockedRenderSpan {
  item: V1VisualItem;
  renderFromFrame: number;
  renderDurationFrames: number;
  effTrimBeforeFrames: number;
  seamTransition?: SeamTransitionSpan;
}

/**
 * Computes sync-locked render spans for V1_MAIN video/photo clips.
 *
 * Invariant: Adding, resizing, or removing a transition between adjacent clips
 * NEVER shifts any clip's timeline `startFrame`. Overlaps pull exclusively from
 * outgoing tail handles (+H) and incoming head handles (-H), where H = effT / 2.
 */
export function computeSyncLockedRenderSpans(
  v1Items: V1VisualItem[],
  _assets: Record<string, MediaAsset> = {}
): SyncLockedRenderSpan[] {
  const sorted = [...v1Items].sort((a, b) => a.startFrame - b.startFrame);

  const spans: SyncLockedRenderSpan[] = sorted.map((item) => ({
    item,
    renderFromFrame: item.startFrame,
    renderDurationFrames: item.durationInFrames,
    effTrimBeforeFrames: item.type === "video" ? item.trimBeforeFrames : 0,
  }));

  for (let i = 1; i < spans.length; i++) {
    const prevSpan = spans[i - 1];
    const nextSpan = spans[i];
    const prevItem = prevSpan.item;
    const nextItem = nextSpan.item;

    const seamFrame = prevItem.startFrame + prevItem.durationInFrames;
    const transition = nextItem.transitionIn;

    // Only apply seam transitions when clips abut exactly at seamFrame
    if (!transition || transition.durationInFrames <= 0 || nextItem.startFrame !== seamFrame) {
      continue;
    }

    // Round requested duration to an even integer >= 2, then clamp half-overlap H
    // so neighboring transitions on either clip never collide.
    const requestedEven = Math.max(2, Math.round(transition.durationInFrames / 2) * 2);
    const maxHalfPrev = Math.floor(prevItem.durationInFrames / 2);
    const maxHalfNext = Math.floor(nextItem.durationInFrames / 2);
    const maxHalfStart = nextItem.startFrame; // renderFromFrame must stay >= 0
    const H = Math.min(requestedEven / 2, maxHalfPrev, maxHalfNext, maxHalfStart);

    if (H <= 0) {
      continue;
    }

    const effT = H * 2;

    // Extend outgoing clip tail by +H frames
    prevSpan.renderDurationFrames += H;

    // Pull incoming clip start earlier by -H frames using head handle
    nextSpan.renderFromFrame = nextItem.startFrame - H;
    nextSpan.renderDurationFrames += H;
    if (nextItem.type === "video") {
      nextSpan.effTrimBeforeFrames = Math.max(0, nextItem.trimBeforeFrames - H);
    }

    nextSpan.seamTransition = {
      fromFrame: seamFrame - H,
      durationInFrames: effT,
      spec: transition,
      prevItem,
      nextItem,
    };
  }

  return spans;
}
