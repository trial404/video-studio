import React from "react";
import { AbsoluteFill, Img, interpolate, Sequence, spring, useCurrentFrame, useVideoConfig } from "remotion";
import type { ProjectDocument } from "../../../shared/schema";
import { SmartVideo } from "../components/SmartVideo";

export interface BurstClipInput {
  assetId?: string;
  src?: string;
  startSec?: number;
  isPhoto?: boolean;
}

export interface FastBurstBrakeIntroProps {
  clips?: BurstClipInput[];
  title?: string;
  subtitle?: string;
  accentHex?: string;
  project?: ProjectDocument;
  resolveUrl?: (filePath: string) => string;
  renderMode?: "proxy" | "master";
}

function resolveClipUrl(
  c: BurstClipInput,
  project?: ProjectDocument,
  resolveUrl?: (p: string) => string,
  renderMode: "proxy" | "master" = "proxy"
): { url: string; isPhoto: boolean } {
  const fmt = resolveUrl ?? ((p: string) => p);
  if (c.assetId && project?.assets[c.assetId]) {
    const a = project.assets[c.assetId];
    const raw = renderMode === "master" && a.masterPath ? a.masterPath : a.proxyPath;
    return { url: fmt(raw), isPhoto: a.kind === "photo" || Boolean(c.isPhoto) };
  }
  return { url: c.src ? fmt(c.src) : "", isPhoto: Boolean(c.isPhoto) };
}

export const FastBurstBrakeIntro: React.FC<FastBurstBrakeIntroProps> = ({
  clips = [],
  title = "PYRENEES · HRP",
  subtitle = "Quiet mountain air",
  accentHex = "#FFA526",
  project,
  resolveUrl,
  renderMode = "proxy",
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  // Accelerating 12f -> 10f -> 8f -> 6f -> 5f burst cuts, then settle onto hero clip
  const burstDurations = [12, 10, 8, 6, 5];
  const burstWindows: Array<{ start: number; dur: number; clip?: BurstClipInput }> = [];
  let cursor = 0;
  for (let i = 0; i < burstDurations.length && cursor < durationInFrames - Math.round(fps * 0.8); i++) {
    const dur = burstDurations[i];
    const clip = clips.length > 0 ? clips[i % clips.length] : undefined;
    burstWindows.push({ start: cursor, dur, clip });
    cursor += dur;
  }
  const heroStart = cursor;
  const heroClip = clips.length > 0 ? clips[clips.length - 1] : undefined;

  const inBurst = frame < heroStart;
  const brakeScale = interpolate(frame, [0, heroStart, durationInFrames], [1.14, 1.05, 1.0], {
    extrapolateRight: "clamp",
  });
  const blurPx = inBurst
    ? 2.2
    : interpolate(frame, [heroStart, heroStart + 10], [2.2, 0], { extrapolateRight: "clamp" });
  const titleOpacity = spring({
    frame: Math.max(0, frame - heroStart),
    fps,
    config: { damping: 18 },
  });

  const renderMedia = (clip: BurstClipInput | undefined, startF: number, durF: number) => {
    if (!clip) return null;
    const { url, isPhoto } = resolveClipUrl(clip, project, resolveUrl, renderMode);
    if (!url) return null;
    if (isPhoto) {
      return <Img src={url} style={{ width: "100%", height: "100%", objectFit: "cover" }} />;
    }
    return (
      <SmartVideo
        src={url}
        trimBeforeFrames={Math.round((clip.startSec ?? 0) * fps)}
        durationInFrames={durF}
        muted
        style={{ width: "100%", height: "100%", objectFit: "cover" }}
      />
    );
  };

  return (
    <AbsoluteFill style={{ backgroundColor: "#0D0E11", overflow: "hidden" }}>
      <AbsoluteFill
        style={{
          transform: `scale(${brakeScale})`,
          filter: blurPx > 0.1 ? `blur(${blurPx.toFixed(2)}px)` : undefined,
        }}
      >
        {burstWindows.map((bw, idx) => (
          <Sequence key={`burst_${idx}`} from={bw.start} durationInFrames={bw.dur}>
            {renderMedia(bw.clip, bw.start, bw.dur)}
          </Sequence>
        ))}
        {heroStart < durationInFrames && (
          <Sequence from={heroStart} durationInFrames={durationInFrames - heroStart}>
            {renderMedia(heroClip, heroStart, durationInFrames - heroStart)}
          </Sequence>
        )}
      </AbsoluteFill>

      <AbsoluteFill
        style={{
          justifyContent: "center",
          alignItems: "center",
          background: "linear-gradient(180deg, rgba(0,0,0,0.2) 0%, rgba(0,0,0,0.45) 100%)",
          fontFamily: "Avenir Next, Inter, sans-serif",
        }}
      >
        <div style={{ opacity: titleOpacity, textAlign: "center", padding: "0 64px" }}>
          <div style={{ color: accentHex, fontSize: 28, fontWeight: 700, letterSpacing: 4 }}>
            {title}
          </div>
          <div
            style={{
              color: "#F8F7F4",
              fontSize: 46,
              fontWeight: 600,
              marginTop: 12,
              textShadow: "0 6px 24px rgba(0,0,0,0.65)",
            }}
          >
            {subtitle}
          </div>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
