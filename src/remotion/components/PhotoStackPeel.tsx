import React from "react";
import { AbsoluteFill, Img, useCurrentFrame } from "remotion";
import type { GraphicClipItem, MediaAsset } from "../../../shared/schema";

export interface PhotoStackPeelProps {
  item: GraphicClipItem;
  assets: Record<string, MediaAsset>;
  renderMode: "proxy" | "master";
  resolveUrl: (filePath: string) => string;
}

interface PhotoSlot {
  src: string;
  cx: number;
  cy: number;
}

interface SlotLayout {
  leftPct: number;
  topPct: number;
  widthPct: number;
}

// Deterministic upright borderless center-cluster layout modeled on `me & my PORTFOLIO`
// Kept inside y: 16%..68% so lower-third subtitles (y: 82.3%) stay 100% unobstructed.
const CANONICAL_SLOTS: SlotLayout[] = [
  { leftPct: 11, topPct: 17, widthPct: 52 }, // 1st in, 1st out (upper-left)
  { leftPct: 37, topPct: 20, widthPct: 52 }, // 2nd in, 2nd out (upper-right)
  { leftPct: 13, topPct: 33, widthPct: 52 }, // 3rd in, 3rd out (lower-left)
  { leftPct: 35, topPct: 31, widthPct: 52 }, // 4th in, 4th out (lower-right)
  { leftPct: 20, topPct: 23, widthPct: 60 }, // 5th in, last out (hero center-top)
];

function getSlotLayout(idx: number): SlotLayout {
  if (idx < CANONICAL_SLOTS.length) {
    return CANONICAL_SLOTS[idx];
  }
  const phi = 0.61803398875;
  const u = (idx * phi) % 1;
  const v = ((idx * 0.38196601125) + 0.17) % 1;
  return {
    leftPct: Math.round(12 + u * 24),
    topPct: Math.round(18 + v * 16),
    widthPct: 54,
  };
}

export function computePhotoStackTimings(
  durationInFrames: number,
  count: number
): { enterFrames: number[]; exitFrames: number[] } {
  const n = Math.max(1, count);
  const inStep = Math.max(3, Math.floor((durationInFrames * 0.42) / n));
  const enterFrames: number[] = [];
  for (let i = 0; i < n; i++) {
    enterFrames.push(i * inStep);
  }
  const lastEnter = enterFrames[n - 1];
  const registerBeat = Math.max(4, Math.min(8, Math.floor(durationInFrames * 0.14)));
  const peelStart = Math.min(durationInFrames - n, lastEnter + registerBeat);
  const outStep = Math.max(3, Math.floor((durationInFrames - peelStart - 2) / n));

  const exitFrames: number[] = [];
  for (let i = 0; i < n; i++) {
    exitFrames.push(Math.min(durationInFrames, peelStart + i * outStep));
  }
  return { enterFrames, exitFrames };
}

function getPhotoSlots(
  item: GraphicClipItem,
  assets: Record<string, MediaAsset>,
  renderMode: "proxy" | "master",
  resolveUrl: (filePath: string) => string
): PhotoSlot[] {
  const ids = item.assetIds ?? [];
  const focals = item.focalPoints ?? [];
  return ids
    .map((id, idx) => {
      const asset = assets[id];
      if (!asset) return null;
      const raw =
        renderMode === "master" && asset.masterPath
          ? asset.masterPath
          : asset.proxyPath;
      const fp = focals[idx];
      return {
        src: resolveUrl(raw),
        cx: fp?.cx ?? 0.5,
        cy: fp?.cy ?? 0.38,
      };
    })
    .filter((s): s is PhotoSlot => Boolean(s && s.src));
}

/**
 * Rapid shutter-click photo stack + FIFO peel-off reveal over live V1_MAIN footage.
 * Transparent background so V1_MAIN continues playing behind the stack and is unveiled
 * cleanly as earlier prints disappear first (`i = 0 .. N-1`).
 */
export const PhotoStackPeel: React.FC<PhotoStackPeelProps> = ({
  item,
  assets,
  renderMode,
  resolveUrl,
}) => {
  const frame = useCurrentFrame();
  const slots = getPhotoSlots(item, assets, renderMode, resolveUrl);
  const shutterFlash = item.shutterFlashOnEntry !== false;

  if (slots.length === 0) {
    return null;
  }

  const { enterFrames, exitFrames } = computePhotoStackTimings(
    item.durationInFrames,
    slots.length
  );

  return (
    <AbsoluteFill style={{ pointerEvents: "none", overflow: "hidden" }}>
      {slots.map((slot, idx) => {
        const enterF = enterFrames[idx];
        const exitF = exitFrames[idx];
        if (frame < enterF || frame >= exitF) {
          return null;
        }
        const rel = frame - enterF;
        // Crisp 2-frame mechanical micro-snap on shutter click (0.965 -> 1.0)
        const scale = rel === 0 ? 0.965 : rel === 1 ? 0.988 : 1.0;
        const layout = getSlotLayout(idx);
        const flashAlpha = shutterFlash && rel === 0 ? 0.14 : 0;

        return (
          <div
            key={`${slot.src}-${idx}`}
            style={{
              position: "absolute",
              left: `${layout.leftPct}%`,
              top: `${layout.topPct}%`,
              width: `${layout.widthPct}%`,
              aspectRatio: "3 / 4",
              overflow: "hidden",
              backgroundColor: "#111318",
              boxShadow: "0 18px 48px rgba(0, 0, 0, 0.50)",
              transform: `scale(${scale.toFixed(4)})`,
              transformOrigin: "center center",
              zIndex: idx + 1,
            }}
          >
            <Img
              src={slot.src}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                objectPosition: `${Math.round(slot.cx * 100)}% ${Math.round(slot.cy * 100)}%`,
                display: "block",
              }}
            />
            {flashAlpha > 0 && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  backgroundColor: `rgba(255, 252, 245, ${flashAlpha})`,
                  mixBlendMode: "screen",
                  pointerEvents: "none",
                }}
              />
            )}
          </div>
        );
      })}
    </AbsoluteFill>
  );
};
