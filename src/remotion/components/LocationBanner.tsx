import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import type { GraphicClipItem } from "../../../shared/schema";

export interface LocationBannerProps {
  item: GraphicClipItem;
}

/**
 * Tracked uppercase Avenir Next location title matching the HRP visual language.
 * Double dark drop shadow guarantees legibility over alpine snow, sky, and granite.
 */
export const LocationBanner: React.FC<LocationBannerProps> = ({ item }) => {
  const frame = useCurrentFrame();
  const dur = Math.max(1, item.durationInFrames);
  const fadeFrames = Math.min(8, Math.floor(dur / 4));

  const fadeIn = interpolate(frame, [0, Math.max(1, fadeFrames)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const fadeOut = interpolate(
    frame,
    [Math.max(0, dur - fadeFrames), dur],
    [1, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }
  );
  const opacity = Math.min(fadeIn, fadeOut);
  const translateY = interpolate(frame, [0, Math.max(1, fadeFrames + 4)], [14, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const letterSpacing = interpolate(frame, [0, dur], [0.18, 0.24], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const text = (item.bannerText || item.label || "PYRENEES").toUpperCase();

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
        justifyContent: "flex-start",
        alignItems: "center",
        paddingTop: 290,
      }}
    >
      <div
        style={{
          opacity,
          transform: `translate3d(0, ${translateY}px, 0)`,
          fontFamily: "'Avenir Next', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
          fontWeight: 600,
          fontSize: 34,
          lineHeight: 1.2,
          letterSpacing: `${letterSpacing}em`,
          color: "#FEFCF8",
          textAlign: "center",
          maxWidth: "86%",
          textShadow:
            "0 4px 12px rgba(0,0,0,0.88), 0 0 10px rgba(0,0,0,0.75), 0 6px 20px rgba(0,0,0,0.65)",
        }}
      >
        {text}
      </div>
    </AbsoluteFill>
  );
};
