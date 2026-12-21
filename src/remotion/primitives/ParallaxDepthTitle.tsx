import React from "react";
import { AbsoluteFill, Img, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import type { ProjectDocument } from "../../../shared/schema";
import { SmartVideo } from "../components/SmartVideo";

export interface ParallaxDepthTitleProps {
  eyebrow?: string;
  headline: string;
  subline?: string;
  colorHex?: string;
  bgAssetId?: string;
  bgSrc?: string;
  bgStartSec?: number;
  fgMaskSrc?: string;
  project?: ProjectDocument;
  resolveUrl?: (filePath: string) => string;
  renderMode?: "proxy" | "master";
}

export const ParallaxDepthTitle: React.FC<ParallaxDepthTitleProps> = ({
  eyebrow = "HAUTE ROUTE PYRÉNÉENNE",
  headline,
  subline,
  colorHex = "#FCFBF8",
  bgAssetId,
  bgSrc,
  bgStartSec = 0,
  fgMaskSrc,
  project,
  resolveUrl,
  renderMode = "proxy",
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const fmt = resolveUrl ?? ((p: string) => p);

  const bgAsset = bgAssetId ? project?.assets[bgAssetId] : undefined;
  const bgUrl = bgAsset
    ? fmt(renderMode === "master" && bgAsset.masterPath ? bgAsset.masterPath : bgAsset.proxyPath)
    : bgSrc
      ? fmt(bgSrc)
      : "";
  const isBgPhoto = bgAsset?.kind === "photo";
  const fgUrl = fgMaskSrc ? fmt(fgMaskSrc) : "";

  const bgScale = interpolate(frame, [0, durationInFrames], [1.0, 1.015], {
    extrapolateRight: "clamp",
  });
  const fgScale = interpolate(frame, [0, durationInFrames], [1.0, 1.035], {
    extrapolateRight: "clamp",
  });
  const enter = spring({ frame, fps, config: { damping: 20 } });
  const blur = interpolate(enter, [0, 1], [6, 0]);

  const renderBg = (scaleVal: number) => {
    if (!bgUrl) return null;
    return (
      <AbsoluteFill style={{ transform: `scale(${scaleVal})` }}>
        {isBgPhoto ? (
          <Img src={bgUrl} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        ) : (
          <SmartVideo
            src={bgUrl}
            trimBeforeFrames={Math.round(bgStartSec * fps)}
            durationInFrames={durationInFrames}
            muted
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        )}
      </AbsoluteFill>
    );
  };

  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      {/* Layer 1: Background clip (1.00 -> 1.015) */}
      {renderBg(bgScale)}

      {/* Layer 2: Spring-blur Title */}
      <AbsoluteFill
        style={{
          justifyContent: "center",
          alignItems: "center",
          filter: blur > 0.1 ? `blur(${blur.toFixed(2)}px)` : undefined,
          opacity: enter,
          fontFamily: "Avenir Next, Inter, sans-serif",
        }}
      >
        <div style={{ textAlign: "center", padding: "0 48px" }}>
          <div style={{ color: "#FFA526", fontSize: 22, fontWeight: 700, letterSpacing: 5 }}>
            {eyebrow}
          </div>
          <div
            style={{
              color: colorHex,
              fontSize: 78,
              fontWeight: 800,
              letterSpacing: -1.5,
              lineHeight: 1.04,
              marginTop: 10,
              textShadow: "0 8px 32px rgba(0,0,0,0.55)",
            }}
          >
            {headline}
          </div>
          {subline && (
            <div style={{ color: "rgba(252,251,248,0.8)", fontSize: 26, marginTop: 10 }}>
              {subline}
            </div>
          )}
        </div>
      </AbsoluteFill>

      {/* Layer 3: Foreground depth-masked ridge/subject (1.00 -> 1.035) */}
      {bgUrl && fgUrl && (
        <AbsoluteFill
          style={{
            WebkitMaskImage: `url(${fgUrl})`,
            maskImage: `url(${fgUrl})`,
            WebkitMaskSize: "cover",
            maskSize: "cover",
            WebkitMaskPosition: "center",
            maskPosition: "center",
          }}
        >
          {renderBg(fgScale)}
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
};
