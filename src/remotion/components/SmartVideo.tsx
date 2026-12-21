import React from "react";
import {
  Img,
  OffthreadVideo,
  Video,
  interpolate,
  useCurrentFrame,
  useRemotionEnvironment,
} from "remotion";
import type {
  KenBurnsSpec,
  MediaAsset,
  PhotoClipItem,
  Transform2D,
  VideoClipItem,
} from "../../../shared/schema";

export interface SmartVideoProps {
  src: string;
  trimBeforeFrames?: number;
  durationInFrames?: number;
  playbackRate?: number;
  transform?: Transform2D;
  kenBurns?: KenBurnsSpec;
  kenBurnsTotalFrames?: number;
  kenBurnsOffsetFrames?: number;
  muted?: boolean;
  style?: React.CSSProperties;
  className?: string;
}

export function buildTransformCss(transform?: Transform2D): string | undefined {
  if (!transform) return undefined;
  const { scale = 1, xPct = 0, yPct = 0 } = transform;
  if (scale === 1 && xPct === 0 && yPct === 0) return undefined;
  return `translate3d(${xPct}%, ${yPct}%, 0) scale(${scale})`;
}

export function buildAnimatedTransformCss(
  frame: number,
  totalFrames: number,
  offsetFrames: number,
  transform?: Transform2D,
  kenBurns?: KenBurnsSpec
): string | undefined {
  if (!kenBurns) return buildTransformCss(transform);
  const safeDur = Math.max(1, totalFrames - 1);
  const u = Math.max(0, Math.min(1, (frame + offsetFrames) / safeDur));
  // Smoothstep easing for cinematic sub-pixel push-in / pull-out + drift
  const eased = u * u * (3 - 2 * u);
  const scale =
    (transform?.scale ?? 1) *
    interpolate(eased, [0, 1], [kenBurns.startScale, kenBurns.endScale]);
  const xPct =
    (transform?.xPct ?? 0) +
    interpolate(eased, [0, 1], [kenBurns.startXPct, kenBurns.endXPct]);
  const yPct =
    (transform?.yPct ?? 0) +
    interpolate(eased, [0, 1], [kenBurns.startYPct, kenBurns.endYPct]);
  if (scale === 1 && xPct === 0 && yPct === 0) return undefined;
  return `translate3d(${xPct.toFixed(4)}%, ${yPct.toFixed(4)}%, 0) scale(${scale.toFixed(5)})`;
}

/**
 * Remotion v4 WYSIWYG video primitive:
 * - Headless render (`isRendering === true`): <OffthreadVideo> for frame-exact C++/FFmpeg decode.
 * - Browser preview (`isRendering === false`): <Video pauseWhenBuffering> for instant HTTP Range scrubbing.
 * - Supports sub-pixel animated Ken Burns (subtle zoom-in/out + pan drift) layered over video clips.
 * - Video track audio is muted by default (volume={0}) because cleaned stems play on A1-A4.
 */
export const SmartVideo: React.FC<SmartVideoProps> = ({
  src,
  trimBeforeFrames = 0,
  durationInFrames,
  playbackRate = 1,
  transform,
  kenBurns,
  kenBurnsTotalFrames,
  kenBurnsOffsetFrames = 0,
  muted = true,
  style,
  className,
}) => {
  const { isRendering } = useRemotionEnvironment();
  const frame = useCurrentFrame();

  const resolvedTransform = buildAnimatedTransformCss(
    frame,
    kenBurnsTotalFrames ?? durationInFrames ?? 1,
    kenBurnsOffsetFrames,
    transform,
    kenBurns
  );

  const mergedStyle: React.CSSProperties = {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    display: "block",
    transform: resolvedTransform,
    transformOrigin: "center center",
    willChange: kenBurns ? "transform" : undefined,
    ...style,
  };

  if (!src) {
    return (
      <div
        className={className}
        style={{
          width: "100%",
          height: "100%",
          backgroundColor: "#0B0C0F",
          ...style,
        }}
      />
    );
  }

  const safeTrimBefore = Math.max(0, Math.round(trimBeforeFrames));
  const safePlaybackRate = playbackRate > 0 ? playbackRate : 1;

  if (isRendering) {
    return (
      <OffthreadVideo
        src={src}
        trimBefore={safeTrimBefore}
        durationInFrames={durationInFrames}
        playbackRate={safePlaybackRate}
        muted={muted}
        volume={muted ? 0 : 1}
        style={mergedStyle}
        className={className}
      />
    );
  }

  return (
    <Video
      src={src}
      trimBefore={safeTrimBefore}
      durationInFrames={durationInFrames}
      playbackRate={safePlaybackRate}
      pauseWhenBuffering={!muted}
      muted={muted}
      volume={muted ? 0 : 1}
      style={mergedStyle}
      className={className}
    />
  );
};

export interface SmartPhotoProps {
  src: string;
  durationInFrames: number;
  transform?: Transform2D;
  kenBurns?: PhotoClipItem["kenBurns"];
  style?: React.CSSProperties;
  className?: string;
}

export const SmartPhoto: React.FC<SmartPhotoProps> = ({
  src,
  durationInFrames,
  transform,
  kenBurns,
  style,
  className,
}) => {
  const frame = useCurrentFrame();
  const safeDur = Math.max(1, durationInFrames - 1);
  const u = Math.max(0, Math.min(1, frame / safeDur));
  // Smoothstep easing matching render_day3_v1_main.py
  const eased = u * u * (3 - 2 * u);

  let scale = transform?.scale ?? 1;
  let xPct = transform?.xPct ?? 0;
  let yPct = transform?.yPct ?? 0;

  if (kenBurns) {
    scale *= interpolate(eased, [0, 1], [kenBurns.startScale, kenBurns.endScale]);
    xPct += interpolate(eased, [0, 1], [kenBurns.startXPct, kenBurns.endXPct]);
    yPct += interpolate(eased, [0, 1], [kenBurns.startYPct, kenBurns.endYPct]);
  } else {
    // Subtle default 1.02 -> 1.08 alpine slow push when no explicit Ken Burns is configured
    scale *= interpolate(eased, [0, 1], [1.02, 1.08]);
  }

  if (!src) {
    return (
      <div
        className={className}
        style={{
          width: "100%",
          height: "100%",
          backgroundColor: "#0B0C0F",
          ...style,
        }}
      />
    );
  }

  return (
    <Img
      src={src}
      className={className}
      style={{
        width: "100%",
        height: "100%",
        objectFit: "cover",
        display: "block",
        transform: `translate3d(${xPct}%, ${yPct}%, 0) scale(${scale})`,
        transformOrigin: "center center",
        ...style,
      }}
    />
  );
};

export function resolveVisualSrc(
  item: VideoClipItem | PhotoClipItem,
  assets: Record<string, MediaAsset>,
  renderMode: "proxy" | "master",
  resolveUrl: (filePath: string) => string
): string {
  const asset = assets[item.assetId];
  if (!asset) return "";
  if (item.type === "video" && item.bakedRampPath) {
    return resolveUrl(item.bakedRampPath);
  }
  if (item.type === "video" && item.stabilizedPath) {
    return resolveUrl(item.stabilizedPath);
  }
  const rawPath =
    renderMode === "master" && asset.masterPath ? asset.masterPath : asset.proxyPath;
  return resolveUrl(rawPath);
}

export interface SmartVisualClipProps {
  item: VideoClipItem | PhotoClipItem;
  assets: Record<string, MediaAsset>;
  renderMode: "proxy" | "master";
  resolveUrl: (filePath: string) => string;
  trimBeforeOverride?: number;
  durationOverride?: number;
  kenBurnsOffsetFrames?: number;
  style?: React.CSSProperties;
}

export const SmartVisualClip: React.FC<SmartVisualClipProps> = ({
  item,
  assets,
  renderMode,
  resolveUrl,
  trimBeforeOverride,
  durationOverride,
  kenBurnsOffsetFrames = 0,
  style,
}) => {
  const src = resolveVisualSrc(item, assets, renderMode, resolveUrl);
  const duration = durationOverride ?? item.durationInFrames;

  if (item.type === "photo") {
    return (
      <SmartPhoto
        src={src}
        durationInFrames={duration}
        transform={item.transform}
        kenBurns={item.kenBurns}
        style={style}
      />
    );
  }

  const isPreBakedWindow = Boolean(item.bakedRampPath || item.stabilizedPath);
  const rawTrimBefore =
    trimBeforeOverride !== undefined ? trimBeforeOverride : item.trimBeforeFrames;
  // Stabilized/ramped clips are pre-trimmed to the clip's start window (starting at frame 0)
  const trimBefore = isPreBakedWindow
    ? Math.max(0, rawTrimBefore - item.trimBeforeFrames)
    : rawTrimBefore;
  // If a pre-baked speed ramp is used, playbackRate is baked in (1.0)
  const playbackRate = item.bakedRampPath ? 1 : item.playbackRate;

  return (
    <SmartVideo
      src={src}
      trimBeforeFrames={trimBefore}
      durationInFrames={duration}
      playbackRate={playbackRate}
      transform={item.transform}
      kenBurns={item.kenBurns}
      kenBurnsTotalFrames={item.durationInFrames}
      kenBurnsOffsetFrames={kenBurnsOffsetFrames}
      muted
      style={style}
    />
  );
};
