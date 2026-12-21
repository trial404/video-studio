import React from "react";
import { AbsoluteFill, spring, useCurrentFrame, useVideoConfig } from "remotion";

export interface KineticCaptionTrackProps {
  words: string[];
  accentHex?: string;
  topPct?: number;
}

export const KineticCaptionTrack: React.FC<KineticCaptionTrackProps> = ({
  words = ["KEEP", "MOVING"],
  accentHex = "#FFA526",
  topPct = 66,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const perWord = Math.max(4, Math.floor(durationInFrames / Math.max(1, words.length)));
  const activeIdx = Math.min(words.length - 1, Math.floor(frame / perWord));
  const pop = spring({ frame: frame % perWord, fps, config: { damping: 14, stiffness: 220 } });

  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <div
        style={{
          position: "absolute",
          top: `${topPct}%`,
          left: 0,
          right: 0,
          transform: "translateY(-50%)",
          display: "flex",
          flexWrap: "wrap",
          gap: 18,
          justifyContent: "center",
          padding: "0 60px",
        }}
      >
        {words.map((w, idx) => {
          const isActive = idx === activeIdx;
          return (
            <span
              key={`${w}_${idx}`}
              style={{
                fontFamily: "Avenir Next, Inter, sans-serif",
                fontSize: 64,
                fontWeight: 800,
                color: isActive ? accentHex : "#FCFBF8",
                transform: isActive ? `scale(${0.92 + 0.14 * pop})` : "scale(1)",
                textShadow: "0 6px 24px rgba(0,0,0,0.7)",
              }}
            >
              {w}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
