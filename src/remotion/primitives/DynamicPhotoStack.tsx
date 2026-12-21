import React from "react";
import { AbsoluteFill, Img, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import type { ProjectDocument } from "../../../shared/schema";

export interface DynamicPhotoStackProps {
  photoAssetIds?: string[];
  photoSrcs?: string[];
  labels?: string[];
  shutterFlash?: boolean;
  focusPoint?: { xPct: number; yPct: number; zoom?: number };
  project?: ProjectDocument;
  resolveUrl?: (filePath: string) => string;
  renderMode?: "proxy" | "master";
}

export const DynamicPhotoStack: React.FC<DynamicPhotoStackProps> = ({
  photoAssetIds = [],
  photoSrcs = [],
  labels = [],
  shutterFlash = true,
  focusPoint,
  project,
  resolveUrl,
  renderMode = "proxy",
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const fmt = resolveUrl ?? ((p: string) => p);

  const resolvedUrls: string[] = [];
  for (const aid of photoAssetIds) {
    const a = project?.assets[aid];
    if (a) {
      const raw = renderMode === "master" && a.masterPath ? a.masterPath : a.proxyPath;
      if (raw) resolvedUrls.push(fmt(raw));
    }
  }
  for (const s of photoSrcs) {
    if (s) resolvedUrls.push(fmt(s));
  }

  const count = Math.min(3, Math.max(resolvedUrls.length, labels.length));
  const flashOpacity = shutterFlash
    ? interpolate(frame, [0, 4], [0.85, 0], { extrapolateRight: "clamp" })
    : 0;

  // Optional 2-step crop zoom toward focusPoint
  const cropScale = focusPoint
    ? interpolate(
        frame,
        [0, Math.round(durationInFrames * 0.45), durationInFrames],
        [1.0, focusPoint.zoom ?? 1.14, focusPoint.zoom ?? 1.14],
        { extrapolateRight: "clamp" }
      )
    : 1.0;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#0D0E11",
        justifyContent: "center",
        alignItems: "center",
        transform: `scale(${cropScale})`,
        transformOrigin: focusPoint ? `${focusPoint.xPct}% ${focusPoint.yPct}%` : "50% 50%",
      }}
    >
      {Array.from({ length: count }).map((_, idx) => {
        const enter = spring({
          frame: Math.max(0, frame - idx * 6),
          fps,
          config: { damping: 16 },
        });
        const rot = count === 1 ? 0 : (idx - 1) * 4;
        const yOff = count === 1 ? 0 : (idx - 1) * 260;
        const url = resolvedUrls[idx];
        const lbl = labels[idx] ?? `PHOTO_${idx + 1}`;

        return (
          <div
            key={`${lbl}_${idx}`}
            style={{
              position: "absolute",
              width: count === 1 ? 860 : 780,
              height: count === 1 ? 1120 : 440,
              borderRadius: 16,
              border: "8px solid #FCFBF8",
              backgroundColor: "#14161C",
              overflow: "hidden",
              transform: `translateY(${yOff}px) rotate(${rot}deg) scale(${0.86 + 0.14 * enter})`,
              opacity: enter,
              boxShadow: "0 20px 50px rgba(0,0,0,0.65)",
            }}
          >
            {url ? (
              <Img src={url} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            ) : (
              <div
                style={{
                  width: "100%",
                  height: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "#FCFBF8",
                  fontSize: 28,
                  fontFamily: "Avenir Next, Inter, sans-serif",
                }}
              >
                {lbl}
              </div>
            )}
          </div>
        );
      })}
      {flashOpacity > 0.01 && (
        <AbsoluteFill style={{ backgroundColor: "#FFFFFF", opacity: flashOpacity }} />
      )}
    </AbsoluteFill>
  );
};
