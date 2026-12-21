import React from "react";
import { AbsoluteFill, Img, useCurrentFrame, useVideoConfig } from "remotion";
import { HtmlInCanvasMotionBlur } from "@remotion/motion-blur";

export interface CameraGrabPresentationProps {
  outgoing: React.ReactNode;
  incoming: React.ReactNode;
  durationInFrames: number;
  bridgeImageUrl?: string;
  shutterAngle?: number;
  fastPreview?: boolean;
}

/**
 * Deterministic damped handheld micro-shake (Perlin-style harmonic blend).
 */
function handheldShake(u: number): { dx: number; dy: number; rot: number } {
  const env = Math.sin(Math.PI * Math.max(0, Math.min(1, u)));
  const dx = (Math.sin(u * 31.4) * 0.65 + Math.cos(u * 53.7) * 0.35) * 1.15 * env;
  const dy = (Math.cos(u * 27.1) * 0.6 + Math.sin(u * 47.3) * 0.4) * 0.95 * env;
  const rot = Math.sin(u * 41.2) * 0.85 * env;
  return { dx, dy, rot };
}

/**
 * Camera-Grab Diagonal Whip (Day 2 IMG_6495 style):
 * Splits transition window T into two continuous sub-arcs:
 * - [0..0.5): Clip A accelerates diagonally (dx: -38%, dy: +22%, rot: -3.2deg)
 * - Bridge photo whips across full velocity at u = 0.5 with 1.18x scale + micro-shake
 * - [0.5..1]: Clip B decelerates from (+28%, -14%, +2.1deg) -> (0, 0, 0)
 */
export const CameraGrabPresentation: React.FC<CameraGrabPresentationProps> = ({
  outgoing,
  incoming,
  durationInFrames,
  bridgeImageUrl,
  shutterAngle = 260,
  fastPreview = false,
}) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();

  const u = Math.max(0, Math.min(1, (frame + 0.5) / Math.max(1, durationInFrames)));
  const shake = handheldShake(u);

  const firstHalf = u < 0.5;
  const subU = firstHalf ? u * 2 : (u - 0.5) * 2;

  // Accelerate out (cubic ease-in), decelerate in (cubic ease-out)
  const easeIn = subU * subU * subU;
  const easeOut = 1 - Math.pow(1 - subU, 3);

  const outDx = -38 * easeIn + shake.dx;
  const outDy = 22 * easeIn + shake.dy;
  const outRot = -3.2 * easeIn + shake.rot;
  const outScale = 1.0 + 0.14 * easeIn;

  const inDx = 28 * (1 - easeOut) + shake.dx;
  const inDy = -14 * (1 - easeOut) + shake.dy;
  const inRot = 2.1 * (1 - easeOut) + shake.rot;
  const inScale = 1.14 - 0.14 * easeOut;

  // Bridge photo visibility bell centered tightly around u = 0.5
  const distFromMid = Math.abs(u - 0.5);
  const bridgeOpacity = bridgeImageUrl
    ? Math.max(0, Math.min(1, 1 - distFromMid / 0.32))
    : 0;
  const bridgeDx = (0.5 - u) * 76 + shake.dx;
  const bridgeDy = (u - 0.5) * 42 + shake.dy;
  const bridgeRot = (0.5 - u) * 5.0 + shake.rot;

  const velocity = Math.sin(Math.PI * u);
  const blurPx = fastPreview ? 0 : Math.round(velocity * 6 * 10) / 10;

  const content = (
    <AbsoluteFill style={{ overflow: "hidden", backgroundColor: "#0B0C0F" }}>
      {firstHalf ? (
        <AbsoluteFill
          style={{
            transform: `translate3d(${outDx.toFixed(2)}%, ${outDy.toFixed(2)}%, 0) rotate(${outRot.toFixed(2)}deg) scale(${outScale.toFixed(3)})`,
            transformOrigin: "center center",
            filter: blurPx > 0.2 ? `blur(${blurPx}px)` : undefined,
          }}
        >
          {outgoing}
        </AbsoluteFill>
      ) : (
        <AbsoluteFill
          style={{
            transform: `translate3d(${inDx.toFixed(2)}%, ${inDy.toFixed(2)}%, 0) rotate(${inRot.toFixed(2)}deg) scale(${inScale.toFixed(3)})`,
            transformOrigin: "center center",
            filter: blurPx > 0.2 ? `blur(${blurPx}px)` : undefined,
          }}
        >
          {incoming}
        </AbsoluteFill>
      )}

      {bridgeImageUrl && bridgeOpacity > 0.01 && (
        <AbsoluteFill
          style={{
            opacity: bridgeOpacity,
            transform: `translate3d(${bridgeDx.toFixed(2)}%, ${bridgeDy.toFixed(2)}%, 0) rotate(${bridgeRot.toFixed(2)}deg) scale(1.18)`,
            transformOrigin: "center center",
            filter: blurPx > 0.2 ? `blur(${(blurPx * 1.2).toFixed(1)}px)` : undefined,
            pointerEvents: "none",
          }}
        >
          <Img
            src={bridgeImageUrl}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              display: "block",
            }}
          />
        </AbsoluteFill>
      )}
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
