import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";

export interface TrailElevationCardProps {
  dayLabel?: string;
  elevationGainM?: number;
  distanceKm?: number;
  placeLabel?: string;
  elevationProfileM?: number[];
}

function buildElevationSvgPath(profile?: number[]): string {
  if (!profile || profile.length < 2) {
    return "M 5 60 L 80 48 L 160 52 L 235 18 L 315 26 L 395 10";
  }
  const minE = Math.min(...profile);
  const maxE = Math.max(...profile);
  const span = Math.max(1, maxE - minE);
  return profile
    .map((elev, idx) => {
      const x = 5 + (390 * idx) / (profile.length - 1);
      const norm = (elev - minE) / span;
      const y = 62 - norm * 52;
      return `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}

export const TrailElevationCard: React.FC<TrailElevationCardProps> = ({
  dayLabel = "DAY 4 · GAVARNIE",
  elevationGainM = 1420,
  distanceKm = 21.4,
  placeLabel = "Brèche de Roland",
  elevationProfileM,
}) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const strokeOffset = interpolate(frame, [0, Math.max(12, durationInFrames * 0.7)], [450, 0], {
    extrapolateRight: "clamp",
  });
  const pathD = buildElevationSvgPath(elevationProfileM);

  return (
    <AbsoluteFill style={{ justifyContent: "flex-start", alignItems: "center", paddingTop: 220 }}>
      <div
        style={{
          width: 860,
          borderRadius: 24,
          backgroundColor: "rgba(13,14,17,0.82)",
          border: "2px solid rgba(255,165,38,0.65)",
          padding: "28px 34px",
          fontFamily: "Avenir Next, Inter, sans-serif",
        }}
      >
        <div style={{ color: "#FFA526", fontSize: 22, fontWeight: 700, letterSpacing: 3 }}>{dayLabel}</div>
        <div style={{ color: "#FCFBF8", fontSize: 38, fontWeight: 700, marginTop: 6 }}>{placeLabel}</div>
        <svg viewBox="0 0 400 70" style={{ width: "100%", height: 70, marginTop: 14 }}>
          <path
            d={pathD}
            fill="none"
            stroke="#FFA526"
            strokeWidth="4"
            strokeDasharray="450"
            strokeDashoffset={strokeOffset}
            strokeLinecap="round"
          />
        </svg>
        <div style={{ display: "flex", justifyContent: "space-between", color: "rgba(252,251,248,0.8)", fontSize: 24, marginTop: 8 }}>
          <span>+{elevationGainM} m</span>
          <span>{distanceKm} km</span>
        </div>
      </div>
    </AbsoluteFill>
  );
};
