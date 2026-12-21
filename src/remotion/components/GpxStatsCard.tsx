import React, { useMemo } from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import type { GpxStats, GraphicClipItem } from "../../../shared/schema";

export interface GpxStatsCardProps {
  item: GraphicClipItem;
  gpxStats?: GpxStats;
  episodeTitle?: string;
}

/**
 * Animated SVG elevation sparkline + alpine distance/vertical typography card.
 */
export const GpxStatsCard: React.FC<GpxStatsCardProps> = ({
  item,
  gpxStats,
  episodeTitle,
}) => {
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
  const riseY = interpolate(frame, [0, Math.max(1, fadeFrames + 6)], [18, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const headline =
    item.statsOverride?.headline ??
    (gpxStats ? `${gpxStats.distanceKm.toFixed(1)} KM` : episodeTitle || "DAY STATS");

  const metricsLine =
    item.statsOverride?.metricsLine ??
    (gpxStats
      ? `+${Math.round(gpxStats.ascentM)} M  ·  -${Math.round(gpxStats.descentM)} M  ·  MAX ${Math.round(gpxStats.maxElevM)} M`
      : "PYRENEES HIGH ROUTE");

  const locationLine =
    item.statsOverride?.locationLine ??
    (item.bannerText || "HAUTE ROUTE PYRÉNÉENNE").toUpperCase();

  const svgW = 740;
  const svgH = 128;
  const padX = 16;
  const padY = 18;

  const { linePath, areaPath, points, totalLength } = useMemo(() => {
    const raw =
      gpxStats?.elevProfileNorm && gpxStats.elevProfileNorm.length >= 2
        ? gpxStats.elevProfileNorm
        : [0.2, 0.32, 0.45, 0.6, 0.72, 0.85, 0.78, 0.92, 0.68, 0.52, 0.35, 0.25];

    const pts = raw.map((val, idx) => {
      const x = padX + (idx / Math.max(1, raw.length - 1)) * (svgW - padX * 2);
      const clamped = Math.max(0, Math.min(1, val));
      const y = svgH - padY - clamped * (svgH - padY * 2);
      return { x, y };
    });

    let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    let len = 0;
    for (let i = 1; i < pts.length; i++) {
      d += ` L ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)}`;
      len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }

    const area =
      `${d} L ${pts[pts.length - 1].x.toFixed(1)} ${(svgH - padY + 8).toFixed(1)} ` +
      `L ${pts[0].x.toFixed(1)} ${(svgH - padY + 8).toFixed(1)} Z`;

    return { linePath: d, areaPath: area, points: pts, totalLength: Math.max(1, len) };
  }, [gpxStats]);

  const drawProgress = interpolate(
    frame,
    [2, Math.min(dur - 2, 26)],
    [0, 1],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }
  );
  // Ease-out cubic for sparkline draw
  const easedDraw = 1 - Math.pow(1 - drawProgress, 3);
  const tipIndex = Math.min(
    points.length - 1,
    Math.floor(easedDraw * (points.length - 1))
  );
  const tipPt = points[tipIndex] ?? points[0];

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
        justifyContent: "flex-start",
        alignItems: "center",
        paddingTop: 280,
      }}
    >
      <div
        style={{
          opacity,
          transform: `translate3d(0, ${riseY}px, 0)`,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          fontFamily: "'Avenir Next', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
          width: 820,
          padding: "28px 36px 24px",
          borderRadius: 24,
          background:
            "linear-gradient(180deg, rgba(11,12,15,0.52) 0%, rgba(11,12,15,0.30) 100%)",
          backdropFilter: "blur(8px)",
          border: "1px solid rgba(255,255,255,0.12)",
          boxShadow: "0 18px 48px rgba(0,0,0,0.45)",
        }}
      >
        <div
          style={{
            fontSize: 82,
            fontWeight: 700,
            lineHeight: 1.05,
            letterSpacing: "0.04em",
            color: "#FEFCF8",
            textShadow: "0 6px 16px rgba(0,0,0,0.85), 0 0 8px rgba(0,0,0,0.65)",
          }}
        >
          {headline}
        </div>
        <div
          style={{
            marginTop: 10,
            fontSize: 32,
            fontWeight: 600,
            letterSpacing: "0.08em",
            color: "rgba(254,252,248,0.92)",
            textShadow: "0 4px 12px rgba(0,0,0,0.85)",
          }}
        >
          {metricsLine}
        </div>
        <div
          style={{
            marginTop: 8,
            fontSize: 24,
            fontWeight: 500,
            letterSpacing: "0.18em",
            color: "rgba(255,165,38,0.94)",
            textShadow: "0 3px 10px rgba(0,0,0,0.85)",
          }}
        >
          {locationLine}
        </div>

        <svg
          width={svgW}
          height={svgH}
          viewBox={`0 0 ${svgW} ${svgH}`}
          style={{ marginTop: 18, overflow: "visible" }}
        >
          <defs>
            <linearGradient id={`gpxGrad-${item.id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FFA526" stopOpacity={0.34 * easedDraw} />
              <stop offset="100%" stopColor="#FFA526" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <path d={areaPath} fill={`url(#gpxGrad-${item.id})`} />
          <path
            d={linePath}
            fill="none"
            stroke="#FFA526"
            strokeWidth={5}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={totalLength}
            strokeDashoffset={totalLength * (1 - easedDraw)}
            style={{
              filter: "drop-shadow(0 0 8px rgba(255,165,38,0.65))",
            }}
          />
          {tipPt && easedDraw > 0.02 && (
            <circle
              cx={tipPt.x}
              cy={tipPt.y}
              r={7}
              fill="#FEFCF8"
              stroke="#FFA526"
              strokeWidth={4}
              style={{
                filter: "drop-shadow(0 0 10px rgba(255,165,38,0.9))",
              }}
            />
          )}
        </svg>
      </div>
    </AbsoluteFill>
  );
};
