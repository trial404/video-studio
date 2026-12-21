import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";

export interface ShutterFlashPresentationProps {
  outgoing: React.ReactNode;
  incoming: React.ReactNode;
  durationInFrames: number;
}

/**
 * Instant cut at seamFrame (midpoint of transition window) with additive warm
 * film exposure envelope: +0.22 at frame 0 after cut, +0.09 at frame +1, +0.03 at frame +2.
 */
export const ShutterFlashPresentation: React.FC<ShutterFlashPresentationProps> = ({
  outgoing,
  incoming,
  durationInFrames,
}) => {
  const frame = useCurrentFrame();
  const midpoint = Math.floor(durationInFrames / 2);
  const isIncoming = frame >= midpoint;
  const relAfterCut = frame - midpoint;

  let flashAlpha = 0;
  if (relAfterCut === 0) {
    flashAlpha = 0.22;
  } else if (relAfterCut === 1) {
    flashAlpha = 0.09;
  } else if (relAfterCut === 2) {
    flashAlpha = 0.03;
  }

  return (
    <AbsoluteFill style={{ overflow: "hidden", backgroundColor: "#0B0C0F" }}>
      <AbsoluteFill>{isIncoming ? incoming : outgoing}</AbsoluteFill>
      {flashAlpha > 0 && (
        <AbsoluteFill
          style={{
            backgroundColor: `rgba(255, 248, 232, ${flashAlpha})`,
            mixBlendMode: "screen",
            pointerEvents: "none",
          }}
        />
      )}
    </AbsoluteFill>
  );
};
