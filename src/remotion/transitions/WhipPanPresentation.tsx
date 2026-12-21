import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { HtmlInCanvasMotionBlur } from "@remotion/motion-blur";

export interface WhipPanPresentationProps {
  outgoing: React.ReactNode;
  incoming: React.ReactNode;
  durationInFrames: number;
  direction?: "left" | "right" | "up" | "down";
  shutterAngle?: number;
  fastPreview?: boolean;
}

/**
 * Exponential cubic velocity curve peaking sharply at u = 0.5 (the seam midpoint):
 * p(u) = 4u^3 for u < 0.5, else 1 - (-2u + 2)^3 / 2.
 */
export function whipEase(u: number): number {
  const c = Math.max(0, Math.min(1, u));
  if (c < 0.5) {
    return 4 * c * c * c;
  }
  return 1 - Math.pow(-2 * c + 2, 3) / 2;
}

export const WhipPanPresentation: React.FC<WhipPanPresentationProps> = ({
  outgoing,
  incoming,
  durationInFrames,
  direction = "left",
  shutterAngle = 220,
  fastPreview = false,
}) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();

  const u = (frame + 0.5) / Math.max(1, durationInFrames);
  const p = whipEase(u);

  // Axis vectors for outgoing (0 -> -100%) and incoming (+100% -> 0)
  const isHorizontal = direction === "left" || direction === "right";
  const sign = direction === "left" || direction === "up" ? -1 : 1;

  const outOffsetPct = sign * p * 100;
  const inOffsetPct = sign * (p - 1) * 100;

  // 1.12x overscan so motion blur never reveals black borders
  const overscan = 1.12;
  const outTransform = isHorizontal
    ? `translate3d(${outOffsetPct.toFixed(3)}%, 0, 0) scale(${overscan})`
    : `translate3d(0, ${outOffsetPct.toFixed(3)}%, 0) scale(${overscan})`;
  const inTransform = isHorizontal
    ? `translate3d(${inOffsetPct.toFixed(3)}%, 0, 0) scale(${overscan})`
    : `translate3d(0, ${inOffsetPct.toFixed(3)}%, 0) scale(${overscan})`;

  // Subtle velocity-peaked blur accent when fastPreview is off (reinforces HTML-in-canvas blur)
  const velocity = Math.sin(Math.PI * Math.max(0, Math.min(1, u)));
  const directionalBlurPx = fastPreview ? 0 : Math.round(velocity * 5 * 10) / 10;

  const content = (
    <AbsoluteFill style={{ overflow: "hidden", backgroundColor: "#0B0C0F" }}>
      <AbsoluteFill
        style={{
          transform: outTransform,
          transformOrigin: "center center",
          filter: directionalBlurPx > 0.2 ? `blur(${directionalBlurPx}px)` : undefined,
        }}
      >
        {outgoing}
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          transform: inTransform,
          transformOrigin: "center center",
          filter: directionalBlurPx > 0.2 ? `blur(${directionalBlurPx}px)` : undefined,
        }}
      >
        {incoming}
      </AbsoluteFill>
    </AbsoluteFill>
  );

  return (
    <HtmlInCanvasMotionBlur
      width={width}
      height={height}
      samples={16}
      shutterAngle={Math.max(0, Math.min(360, shutterAngle))}
      disabledInPreview={fastPreview}
    >
      {content}
    </HtmlInCanvasMotionBlur>
  );
};
