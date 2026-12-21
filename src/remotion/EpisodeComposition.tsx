import React, { useMemo } from "react";
import {
  AbsoluteFill,
  Audio,
  Img,
  Sequence,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import {
  computeSyncLockedRenderSpans,
  type SeamTransitionSpan,
  type V1VisualItem,
} from "../../shared/frameMath";
import { mergeAudioFx } from "../../shared/audioFx";
import { ShapedAudio, type PreviewAudioSyncState } from "./components/ShapedAudio";
import type {
  AudioClipItem,
  DepthTitleItem,
  GraphicClipItem,
  MediaAsset,
  PhotoClipItem,
  ProjectDocument,
  SubtitlePhraseItem,
  Track,
  VideoClipItem,
} from "../../shared/schema";
import { BentoCollage } from "./components/BentoCollage";
import { PhotoStackPeel } from "./components/PhotoStackPeel";
import { DepthMaskedLayer } from "./components/DepthMaskedLayer";
import { GpxStatsCard } from "./components/GpxStatsCard";
import { LocationBanner } from "./components/LocationBanner";
import {
  resolveVisualSrc,
  SmartVideo,
  SmartVisualClip,
} from "./components/SmartVideo";
import { SubtitleLayer } from "./components/SubtitleLayer";
import { SCENE_REGISTRY } from "./scenes";
import { CameraGrabPresentation } from "./transitions/CameraGrabPresentation";
import { GLTransitionCanvas } from "./transitions/GLTransitionCanvas";
import { ShutterFlashPresentation } from "./transitions/ShutterFlashPresentation";
import { WhipPanPresentation } from "./transitions/WhipPanPresentation";

export interface EpisodeCompositionProps {
  project: ProjectDocument;
  mediaBaseUrl?: string;
  renderMode?: "proxy" | "master";
  fastPreview?: boolean;
  masterMixUrl?: string;
  previewAudioSync?: PreviewAudioSyncState;
  [key: string]: unknown;
}

export interface CoverStillCompositionProps {
  project: ProjectDocument;
  mediaBaseUrl?: string;
  aspect?: "9:16" | "3:4";
  [key: string]: unknown;
}

import { resolveMediaUrl } from "../utils/mediaUrl";
export { resolveMediaUrl };

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

function evalVolumeEnvelope(
  relFrame: number,
  durationInFrames: number,
  nodes?: Array<{ relFrame: number; gain: number }>
): number {
  if (!nodes || nodes.length === 0) return 1;
  const sorted = [...nodes].sort((a, b) => a.relFrame - b.relFrame);
  const pts: Array<{ relFrame: number; gain: number }> = [];
  if (sorted[0].relFrame > 1) {
    pts.push({ relFrame: 0, gain: 1 });
  }
  pts.push(...sorted);
  const lastFrame = Math.max(1, durationInFrames - 1);
  if (sorted[sorted.length - 1].relFrame < lastFrame - 1) {
    pts.push({ relFrame: lastFrame, gain: 1 });
  }
  if (relFrame <= pts[0].relFrame) return pts[0].gain;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (relFrame <= b.relFrame) {
      const span = Math.max(1e-6, b.relFrame - a.relFrame);
      const u = Math.max(0, Math.min(1, (relFrame - a.relFrame) / span));
      return a.gain + (b.gain - a.gain) * u;
    }
  }
  return pts[pts.length - 1].gain;
}

function cosineFadeEnvelope(
  relFrame: number,
  durationInFrames: number,
  fadeInFrames: number,
  fadeOutFrames: number
): number {
  let gain = 1;
  if (fadeInFrames > 0 && relFrame < fadeInFrames) {
    const u = Math.max(0, Math.min(1, relFrame / fadeInFrames));
    gain *= 0.5 * (1 - Math.cos(Math.PI * u));
  }
  const remaining = durationInFrames - 1 - relFrame;
  if (fadeOutFrames > 0 && remaining < fadeOutFrames) {
    const u = Math.max(0, Math.min(1, remaining / fadeOutFrames));
    gain *= 0.5 * (1 - Math.cos(Math.PI * u));
  }
  return gain;
}

const CrossDissolvePresentation: React.FC<{
  outgoing: React.ReactNode;
  incoming: React.ReactNode;
  durationInFrames: number;
}> = ({ outgoing, incoming, durationInFrames }) => {
  const frame = useCurrentFrame();
  const u = Math.max(
    0,
    Math.min(1, (frame + 0.5) / Math.max(1, durationInFrames))
  );
  const alpha = 0.5 * (1 - Math.cos(Math.PI * u));
  return (
    <AbsoluteFill style={{ overflow: "hidden", backgroundColor: "#0B0C0F" }}>
      <AbsoluteFill>{outgoing}</AbsoluteFill>
      <AbsoluteFill style={{ opacity: alpha }}>{incoming}</AbsoluteFill>
    </AbsoluteFill>
  );
};

interface SeamWindowProps {
  seam: SeamTransitionSpan;
  effNextTrimBefore: number;
  assets: Record<string, MediaAsset>;
  renderMode: "proxy" | "master";
  fastPreview: boolean;
  resolveUrl: (filePath: string) => string;
  fps: number;
}

const SeamTransitionWindow: React.FC<SeamWindowProps> = ({
  seam,
  effNextTrimBefore,
  assets,
  renderMode,
  fastPreview,
  resolveUrl,
  fps,
}) => {
  const halfH = Math.floor(seam.durationInFrames / 2);
  const prevTrimBefore =
    seam.prevItem.type === "video"
      ? seam.prevItem.trimBeforeFrames +
        Math.max(0, seam.prevItem.durationInFrames - halfH)
      : 0;

  const outgoingNode = (
    <SmartVisualClip
      item={seam.prevItem}
      assets={assets}
      renderMode={renderMode}
      resolveUrl={resolveUrl}
      trimBeforeOverride={prevTrimBefore}
      durationOverride={seam.durationInFrames}
    />
  );

  const incomingNode = (
    <SmartVisualClip
      item={seam.nextItem}
      assets={assets}
      renderMode={renderMode}
      resolveUrl={resolveUrl}
      trimBeforeOverride={effNextTrimBefore}
      durationOverride={seam.durationInFrames}
    />
  );

  const { spec } = seam;

  if (spec.type === "whip_pan") {
    return (
      <WhipPanPresentation
        outgoing={outgoingNode}
        incoming={incomingNode}
        durationInFrames={seam.durationInFrames}
        direction={spec.direction ?? "left"}
        shutterAngle={spec.shutterAngle ?? 220}
        fastPreview={fastPreview}
      />
    );
  }

  if (spec.type === "camera_grab_whip") {
    const bridgeAsset = spec.bridgeAssetId ? assets[spec.bridgeAssetId] : undefined;
    const bridgeRaw = bridgeAsset
      ? renderMode === "master" && bridgeAsset.masterPath
        ? bridgeAsset.masterPath
        : bridgeAsset.proxyPath
      : undefined;
    const bridgeUrl = bridgeRaw ? resolveUrl(bridgeRaw) : undefined;

    return (
      <CameraGrabPresentation
        outgoing={outgoingNode}
        incoming={incomingNode}
        durationInFrames={seam.durationInFrames}
        bridgeImageUrl={bridgeUrl}
        shutterAngle={spec.shutterAngle ?? 260}
        fastPreview={fastPreview}
      />
    );
  }

  if (spec.type === "zoom_blur_punch" || spec.type === "luma_mist_fade") {
    const fromSrc = resolveVisualSrc(seam.prevItem, assets, renderMode, resolveUrl);
    const toSrc = resolveVisualSrc(seam.nextItem, assets, renderMode, resolveUrl);
    return (
      <GLTransitionCanvas
        shaderType={spec.type}
        fromSrc={fromSrc}
        fromIsVideo={seam.prevItem.type === "video"}
        fromTimeSec={prevTrimBefore / Math.max(1, fps)}
        toSrc={toSrc}
        toIsVideo={seam.nextItem.type === "video"}
        toTimeSec={effNextTrimBefore / Math.max(1, fps)}
        durationInFrames={seam.durationInFrames}
        zoomMode={spec.zoomMode ?? "in"}
        outgoingFallback={outgoingNode}
        incomingFallback={incomingNode}
      />
    );
  }

  if (spec.type === "shutter_flash_print") {
    return (
      <ShutterFlashPresentation
        outgoing={outgoingNode}
        incoming={incomingNode}
        durationInFrames={seam.durationInFrames}
      />
    );
  }

  return (
    <CrossDissolvePresentation
      outgoing={outgoingNode}
      incoming={incomingNode}
      durationInFrames={seam.durationInFrames}
    />
  );
};

function renderGraphicItem(
  item: GraphicClipItem,
  project: ProjectDocument,
  renderMode: "proxy" | "master",
  resolveUrl: (filePath: string) => string
) {
  if (item.template === "photo_stack_peel") {
    return (
      <PhotoStackPeel
        item={item}
        assets={project.assets}
        renderMode={renderMode}
        resolveUrl={resolveUrl}
      />
    );
  }
  if (item.template === "bento_collage" || item.template === "portrait_print_card") {
    return (
      <BentoCollage
        item={item}
        assets={project.assets}
        renderMode={renderMode}
        resolveUrl={resolveUrl}
      />
    );
  }
  if (item.template === "gpx_stats_card") {
    return (
      <GpxStatsCard
        item={item}
        gpxStats={project.meta.gpxStats}
        episodeTitle={project.meta.title}
      />
    );
  }
  return <LocationBanner item={item} />;
}

export const EpisodeComposition: React.FC<EpisodeCompositionProps> = ({
  project,
  mediaBaseUrl,
  renderMode = "proxy",
  fastPreview = false,
  masterMixUrl,
  previewAudioSync,
}) => {
  const { fps } = useVideoConfig();
  const resolveUrl = useMemo(
    () => (filePath: string) => resolveMediaUrl(filePath, mediaBaseUrl),
    [mediaBaseUrl]
  );

  const trackMap = useMemo(() => {
    const map = new Map<string, Track>();
    for (const t of project.tracks) {
      map.set(t.id, t);
    }
    return map;
  }, [project.tracks]);

  const v1Track = trackMap.get("V1_MAIN");
  const v2Track = trackMap.get("V2_OVERLAY");
  const v3Track = trackMap.get("V3_TITLES");
  const s1Track = trackMap.get("S1_SUBS");
  const a1Track = trackMap.get("A1_LIVE");
  const a2Track = trackMap.get("A2_VO");
  const a3Track = trackMap.get("A3_MUSIC");

  // Index all V1/V2 visual clips by id so DepthTitleItem can find its target clip
  const visualClipById = useMemo(() => {
    const map = new Map<string, VideoClipItem | PhotoClipItem>();
    for (const track of [v1Track, v2Track]) {
      if (!track) continue;
      for (const item of track.items) {
        if (item.type === "video" || item.type === "photo") {
          map.set(item.id, item);
        }
      }
    }
    return map;
  }, [v1Track, v2Track]);

  // Compute sync-locked V1_MAIN render spans (zero downstream drift)
  const v1VisualItems = useMemo(() => {
    if (!v1Track || v1Track.visible === false) return [] as V1VisualItem[];
    return v1Track.items.filter(
      (it): it is V1VisualItem =>
        (it.type === "video" || it.type === "photo") && !it.muted
    );
  }, [v1Track]);

  const v1Spans = useMemo(
    () => computeSyncLockedRenderSpans(v1VisualItems, project.assets),
    [v1VisualItems, project.assets]
  );

  // Speech windows from A1_LIVE & A2_VO for automatic music ducking in live preview
  const speechRanges = useMemo(() => {
    const ranges: Array<{ start: number; end: number }> = [];
    for (const track of [a1Track, a2Track]) {
      if (!track || track.muted) continue;
      for (const item of track.items) {
        if (item.type === "audio" && !item.muted) {
          ranges.push({
            start: item.startFrame,
            end: item.startFrame + item.durationInFrames,
          });
        }
      }
    }
    return ranges;
  }, [a1Track, a2Track]);

  // Smooth 0.45s cosine-ramped speech ducking envelope matching audio_engine.py
  const speechDuckMultiplierAt = (absFrame: number, duckFactor: number): number => {
    const ramp = Math.max(1, Math.round(0.45 * fps));
    let maxSpeech = 0;
    for (let i = 0; i < speechRanges.length; i++) {
      const r = speechRanges[i];
      if (absFrame >= r.start && absFrame < r.end) {
        return duckFactor;
      }
      if (absFrame >= r.start - ramp && absFrame < r.start) {
        const u = (absFrame - (r.start - ramp)) / ramp;
        const w = 0.5 * (1 - Math.cos(Math.PI * u));
        if (w > maxSpeech) maxSpeech = w;
      } else if (absFrame >= r.end && absFrame < r.end + ramp) {
        const u = 1 - (absFrame - r.end) / ramp;
        const w = 0.5 * (1 - Math.cos(Math.PI * u));
        if (w > maxSpeech) maxSpeech = w;
      }
    }
    return 1 - (1 - duckFactor) * maxSpeech;
  };

  const subtitlePhrases = useMemo(() => {
    if (!s1Track || s1Track.visible === false) return [] as SubtitlePhraseItem[];
    return s1Track.items.filter(
      (it): it is SubtitlePhraseItem => it.type === "subtitle_phrase" && !it.muted
    );
  }, [s1Track]);

  const audioTracksToRender = useMemo(() => {
    if (masterMixUrl) return [] as Array<{ track: Track; items: AudioClipItem[] }>;
    const audioKinds = new Set(["audio_live", "audio_vo", "audio_music", "audio_sfx"]);
    return project.tracks
      .filter((t): t is Track => Boolean(t && !t.muted && audioKinds.has(t.kind)))
      .map((track) => ({
        track,
        items: track.items.filter(
          (it): it is AudioClipItem => it.type === "audio" && !it.muted
        ),
      }));
  }, [masterMixUrl, project.tracks]);

  return (
    <AbsoluteFill style={{ backgroundColor: "#0B0C0F", overflow: "hidden" }}>
      {/* 1. V1_MAIN spine + Sync-Locked Seam Transitions */}
      {v1Spans.map((span, idx) => {
        const leftHalf = span.seamTransition
          ? Math.floor(span.seamTransition.durationInFrames / 2)
          : 0;
        const nextSeam = v1Spans[idx + 1]?.seamTransition;
        const rightHalf = nextSeam ? Math.floor(nextSeam.durationInFrames / 2) : 0;

        const bodyFrom = span.item.startFrame + leftHalf;
        const bodyEnd = span.item.startFrame + span.item.durationInFrames - rightHalf;
        const bodyDur = bodyEnd - bodyFrom;

        const bodyTrimBefore =
          span.item.type === "video"
            ? span.item.trimBeforeFrames + leftHalf
            : undefined;

        return (
          <React.Fragment key={span.item.id}>
            {bodyDur > 0 && (
              <Sequence
                from={bodyFrom}
                durationInFrames={bodyDur}
                premountFor={36}
                name={`V1: ${span.item.label || span.item.assetId}`}
              >
                <SmartVisualClip
                  item={span.item}
                  assets={project.assets}
                  renderMode={renderMode}
                  resolveUrl={resolveUrl}
                  trimBeforeOverride={bodyTrimBefore}
                  durationOverride={bodyDur}
                  kenBurnsOffsetFrames={leftHalf}
                />
              </Sequence>
            )}

            {span.seamTransition && (
              <Sequence
                from={span.seamTransition.fromFrame}
                durationInFrames={span.seamTransition.durationInFrames}
                name={`Seam: ${span.seamTransition.spec.type}`}
              >
                <SeamTransitionWindow
                  seam={span.seamTransition}
                  effNextTrimBefore={span.effTrimBeforeFrames}
                  assets={project.assets}
                  renderMode={renderMode}
                  fastPreview={fastPreview}
                  resolveUrl={resolveUrl}
                  fps={fps}
                />
              </Sequence>
            )}

            {/* Optional auto-attached transition SFX in live preview */}
            {!masterMixUrl &&
              span.seamTransition?.spec.sfxAssetId &&
              project.assets[span.seamTransition.spec.sfxAssetId] && (
                <Sequence
                  from={span.seamTransition.fromFrame}
                  durationInFrames={Math.max(
                    span.seamTransition.durationInFrames,
                    project.assets[span.seamTransition.spec.sfxAssetId].durationFrames || 12
                  )}
                  name={`Seam SFX: ${span.seamTransition.spec.sfxAssetId}`}
                >
                  <Audio
                    src={resolveUrl(
                      project.assets[span.seamTransition.spec.sfxAssetId].proxyPath
                    )}
                    volume={dbToLinear(span.seamTransition.spec.sfxGainDb ?? -12)}
                  />
                </Sequence>
              )}
          </React.Fragment>
        );
      })}

      {/* 2. V2_OVERLAY (cutaways, Bento collages, portrait print cards) */}
      {v2Track &&
        v2Track.visible !== false &&
        v2Track.items.map((item) => {
          if (item.muted) return null;
          if (item.type === "video" || item.type === "photo") {
            return (
              <Sequence
                key={item.id}
                from={item.startFrame}
                durationInFrames={item.durationInFrames}
                name={`V2: ${item.label || item.assetId}`}
              >
                <SmartVisualClip
                  item={item}
                  assets={project.assets}
                  renderMode={renderMode}
                  resolveUrl={resolveUrl}
                />
              </Sequence>
            );
          }
          if (item.type === "graphic") {
            return (
              <Sequence
                key={item.id}
                from={item.startFrame}
                durationInFrames={item.durationInFrames}
                name={`V2 Graphic: ${item.template}`}
              >
                {renderGraphicItem(item, project, renderMode, resolveUrl)}
              </Sequence>
            );
          }
          if (item.type === "remotion_scene") {
            const Comp = SCENE_REGISTRY[item.componentId];
            if (!Comp) return null;
            return (
              <Sequence
                key={item.id}
                from={item.startFrame}
                durationInFrames={item.durationInFrames}
                name={`Scene: ${item.componentId}`}
              >
                <Comp
                  {...item.props}
                  project={project}
                  resolveUrl={resolveUrl}
                  renderMode={renderMode}
                />
              </Sequence>
            );
          }
          return null;
        })}

      {/* 3. V3_TITLES (Depth-masked titles, Location banners, GPX stats cards) */}
      {v3Track &&
        v3Track.visible !== false &&
        v3Track.items.map((item) => {
          if (item.muted) return null;
          if (item.type === "depth_title") {
            const targetClip = visualClipById.get(item.targetVideoClipId);
            const targetAsset = targetClip
              ? project.assets[targetClip.assetId]
              : undefined;
            const bgSrc = targetClip
              ? resolveVisualSrc(targetClip, project.assets, renderMode, resolveUrl)
              : undefined;
            const depthRaw =
              item.maskMode === "person_sam2"
                ? targetAsset?.cache?.sam2MattePath ?? targetAsset?.cache?.depthMattePath
                : item.maskMode === "mountain_depth"
                  ? targetAsset?.cache?.depthMattePath ?? targetAsset?.cache?.sam2MattePath
                  : undefined;
            const depthSrc = depthRaw ? resolveUrl(depthRaw) : undefined;
            const bgTrimOffset =
              targetClip && targetClip.type === "video"
                ? targetClip.trimBeforeFrames +
                  Math.max(0, item.startFrame - targetClip.startFrame)
                : 0;

            return (
              <Sequence
                key={item.id}
                from={item.startFrame}
                durationInFrames={item.durationInFrames}
                name={`Depth Title: ${item.headline}`}
              >
                <DepthMaskedLayer
                  bgSrc={bgSrc}
                  bgIsVideo={targetClip?.type === "video"}
                  bgTrimBeforeFrames={bgTrimOffset}
                  depthSrc={depthSrc}
                  depthCutoff={item.depthCutoff}
                  depthFeather={item.depthFeather}
                  invertMask={item.invertMask}
                  maskMode={item.maskMode}
                  eyebrow={item.eyebrow}
                  headline={item.headline}
                  subline={item.subline}
                  animation={item.animation}
                  typography={item.typography}
                  durationInFrames={item.durationInFrames}
                />
              </Sequence>
            );
          }
          if (item.type === "graphic") {
            return (
              <Sequence
                key={item.id}
                from={item.startFrame}
                durationInFrames={item.durationInFrames}
                name={`V3 Graphic: ${item.template}`}
              >
                {renderGraphicItem(item, project, renderMode, resolveUrl)}
              </Sequence>
            );
          }
          if (item.type === "remotion_scene") {
            const Comp = SCENE_REGISTRY[item.componentId];
            if (!Comp) return null;
            return (
              <Sequence
                key={item.id}
                from={item.startFrame}
                durationInFrames={item.durationInFrames}
                name={`Scene: ${item.componentId}`}
              >
                <Comp
                  {...item.props}
                  project={project}
                  resolveUrl={resolveUrl}
                  renderMode={renderMode}
                />
              </Sequence>
            );
          }
          return null;
        })}

      {/* 4. S1_SUBS (Word-timed Alpine Marigold subtitles) */}
      {subtitlePhrases.length > 0 && (
        <SubtitleLayer
          phrases={subtitlePhrases}
          styleConfig={project.subtitleStyle}
        />
      )}

      {/* 5. Audio: pre-mixed master stem when rendering, or live multi-track A1-A4 preview */}
      {masterMixUrl ? (
        <Audio src={resolveUrl(masterMixUrl)} />
      ) : (
        audioTracksToRender.map(({ track, items }) =>
          items.map((item) => {
            const asset = project.assets[item.assetId];
            if (!asset) return null;
            const rawAudioPath =
              (!item.bypassCleanedStem ? asset.cache?.cleanedStemWav : undefined) ||
              (renderMode === "master" && asset.masterPath
                ? asset.masterPath
                : asset.proxyPath);
            if (!rawAudioPath) return null;

            const baseGain = dbToLinear(item.gainDb + (track.gainDb ?? 0));
            const effectiveFx = mergeAudioFx(track.audioFx, item.audioFx);
            const isMusic = track.kind === "audio_music";
            const duckFactor = 1 - Math.max(0, Math.min(0.95, project.audioMix.musicDuckUnderSpeech));

            return (
              <Sequence
                key={item.id}
                from={item.startFrame}
                durationInFrames={item.durationInFrames}
                premountFor={24}
                name={`${track.id}: ${item.label || asset.filename}`}
              >
                <ShapedAudio
                  src={resolveUrl(rawAudioPath)}
                  trimBeforeFrames={Math.max(0, Math.round(item.trimBeforeFrames))}
                  loop={
                    isMusic &&
                    asset.durationFrames > 0 &&
                    item.durationInFrames > asset.durationFrames
                  }
                  audioFx={effectiveFx}
                  previewSync={previewAudioSync}
                  volume={(relFrame) => {
                    const fade = cosineFadeEnvelope(
                      relFrame,
                      item.durationInFrames,
                      item.fadeInFrames,
                      item.fadeOutFrames
                    );
                    const env = evalVolumeEnvelope(
                      relFrame,
                      item.durationInFrames,
                      item.volumeEnvelope
                    );
                    const duck = isMusic
                      ? speechDuckMultiplierAt(item.startFrame + relFrame, duckFactor)
                      : 1;
                    return Math.max(0, Math.min(16, baseGain * fade * env * duck));
                  }}
                />
              </Sequence>
            );
          })
        )
      )}
    </AbsoluteFill>
  );
};

export const CoverStillComposition: React.FC<CoverStillCompositionProps> = ({
  project,
  mediaBaseUrl,
  aspect = "9:16",
}) => {
  const resolveUrl = useMemo(
    () => (filePath: string) => resolveMediaUrl(filePath, mediaBaseUrl),
    [mediaBaseUrl]
  );

  const width = 1080;
  const height = aspect === "3:4" ? 1440 : 1920;

  const { cover } = project;
  const sourceAsset = cover.sourceAssetId
    ? project.assets[cover.sourceAssetId]
    : undefined;

  const bgRaw = sourceAsset
    ? sourceAsset.masterPath || sourceAsset.proxyPath
    : undefined;
  const bgSrc = bgRaw ? resolveUrl(bgRaw) : undefined;
  const bgIsVideo = sourceAsset?.kind === "video";

  const depthRaw =
    sourceAsset?.cache?.depthMattePath ||
    sourceAsset?.cache?.sam2MattePath ||
    (cover.maskCacheKey && cover.maskCacheKey.includes("/")
      ? cover.maskCacheKey
      : undefined);
  const depthSrc = depthRaw ? resolveUrl(depthRaw) : undefined;

  return (
    <AbsoluteFill
      style={{
        width,
        height,
        backgroundColor: "#0B0C0F",
        overflow: "hidden",
      }}
    >
      {/* Underlying cover photo/frame */}
      {bgSrc &&
        (bgIsVideo ? (
          <SmartVideo
            src={bgSrc}
            trimBeforeFrames={cover.sourceFrameOffset ?? 0}
            durationInFrames={1}
            muted
          />
        ) : (
          <Img
            src={bgSrc}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              display: "block",
            }}
          />
        ))}

      {/* Subtle top-to-mid atmospheric vignette for headline legibility */}
      <AbsoluteFill
        style={{
          background:
            "linear-gradient(180deg, rgba(11,12,15,0.28) 0%, rgba(11,12,15,0.0) 42%, rgba(11,12,15,0.25) 100%)",
          pointerEvents: "none",
        }}
      />

      {/* Real-time WebGL2 depth-masked headline (or clean 2D fallback if no depth map) */}
      <DepthMaskedLayer
        bgSrc={bgSrc}
        bgIsVideo={bgIsVideo}
        bgTrimBeforeFrames={cover.sourceFrameOffset ?? 0}
        depthSrc={depthSrc}
        depthCutoff={cover.depthCutoff}
        depthFeather={cover.depthFeather}
        maskMode={depthSrc ? "mountain_depth" : "none"}
        eyebrow={cover.eyebrowText}
        headline={cover.headlineText}
        subline={cover.subtitleText}
        animation="static"
        typography={{
          fontFamily: "Avenir Next",
          headlineSizePx: Math.round(210 * (cover.headlineScale || 1)),
          yPercent: cover.headlineYPercent,
          colorHex: cover.colorHex || "#FFFFFF",
          opacity: 1,
        }}
        width={width}
        height={height}
        durationInFrames={1}
      />
    </AbsoluteFill>
  );
};
