import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import type { ProjectDocument } from "../../../shared/schema";
import { SmartVideo } from "../components/SmartVideo";

export interface MaskWipeTransitionProps {
  outgoingAssetId?: string;
  outgoingSrc?: string;
  outgoingStartSec?: number;
  incomingAssetId?: string;
  incomingSrc?: string;
  incomingStartSec?: number;
  matteSrc?: string;
  direction?: "left" | "right";
  project?: ProjectDocument;
  resolveUrl?: (filePath: string) => string;
  renderMode?: "proxy" | "master";
}

function resolveAsset(
  assetId: string | undefined,
  src: string | undefined,
  project?: ProjectDocument,
  resolveUrl?: (p: string) => string,
  renderMode: "proxy" | "master" = "proxy"
): string {
  const fmt = resolveUrl ?? ((p: string) => p);
  if (assetId && project?.assets[assetId]) {
    const a = project.assets[assetId];
    return fmt(renderMode === "master" && a.masterPath ? a.masterPath : a.proxyPath);
  }
  return src ? fmt(src) : "";
}

export const MaskWipeTransition: React.FC<MaskWipeTransitionProps> = ({
  outgoingAssetId,
  outgoingSrc,
  outgoingStartSec = 0,
  incomingAssetId,
  incomingSrc,
  incomingStartSec = 0,
  matteSrc,
  direction = "left",
  project,
  resolveUrl,
  renderMode = "proxy",
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const fmt = resolveUrl ?? ((p: string) => p);

  const outUrl = resolveAsset(outgoingAssetId, outgoingSrc, project, resolveUrl, renderMode);
  const inUrl = resolveAsset(incomingAssetId, incomingSrc, project, resolveUrl, renderMode);
  const matteUrl = matteSrc ? fmt(matteSrc) : "";

  const progress = interpolate(frame, [0, Math.max(1, durationInFrames - 1)], [0, 100], {
    extrapolateRight: "clamp",
  });

  // Organic feathered diagonal clip-path wipe fallback when no matteSrc is supplied
  const pLead = Math.min(115, progress * 1.15);
  const pTrail = Math.max(0, pLead - 14);
  const clipPoly =
    direction === "left"
      ? `polygon(${100 - pLead}% 0%, 100% 0%, 100% 100%, ${100 - pTrail}% 100%)`
      : `polygon(0% 0%, ${pLead}% 0%, ${pTrail}% 100%, 0% 100%)`;

  const incomingMaskStyle: React.CSSProperties = matteUrl
    ? {
        WebkitMaskImage: `url(${matteUrl})`,
        maskImage: `url(${matteUrl})`,
        WebkitMaskSize: "cover",
        maskSize: "cover",
        WebkitMaskPosition: "center",
        maskPosition: "center",
      }
    : {
        clipPath: clipPoly,
      };

  return (
    <AbsoluteFill style={{ backgroundColor: "#0D0E11", overflow: "hidden" }}>
      {outUrl && (
        <AbsoluteFill>
          <SmartVideo
            src={outUrl}
            trimBeforeFrames={Math.round(outgoingStartSec * fps)}
            durationInFrames={durationInFrames}
            muted
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        </AbsoluteFill>
      )}
      {inUrl && (
        <AbsoluteFill style={incomingMaskStyle}>
          <SmartVideo
            src={inUrl}
            trimBeforeFrames={Math.round(incomingStartSec * fps)}
            durationInFrames={durationInFrames}
            muted
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
};
