import React from "react";
import { Composition } from "remotion";
import { createEmptyProject, type ProjectDocument } from "../../shared/schema";
import {
  CoverStillComposition,
  EpisodeComposition,
  resolveMediaUrl,
  type CoverStillCompositionProps,
  type EpisodeCompositionProps,
} from "./EpisodeComposition";
import { SCENE_REGISTRY } from "./scenes";

export interface SceneSpotProps {
  componentId?: string;
  props?: Record<string, unknown>;
  project?: ProjectDocument;
  mediaBaseUrl?: string;
  renderMode?: "proxy" | "master";
  fps?: number;
  width?: number;
  height?: number;
  durationInFrames?: number;
}

const SceneSpotWrapper: React.FC<SceneSpotProps> = ({
  componentId = "FastBurstBrakeIntro",
  props = {},
  project,
  mediaBaseUrl,
  renderMode = "proxy",
}) => {
  const Comp = SCENE_REGISTRY[componentId];
  if (!Comp) return null;
  const resolveUrl = (filePath: string) => resolveMediaUrl(filePath, mediaBaseUrl);
  return <Comp {...props} project={project} resolveUrl={resolveUrl} renderMode={renderMode} />;
};

function computeProjectDurationInFrames(project: ProjectDocument): number {
  let maxEnd = 0;
  for (const track of project.tracks) {
    for (const item of track.items) {
      const end = item.startFrame + item.durationInFrames;
      if (end > maxEnd) maxEnd = end;
    }
  }
  const minFrames = Math.max(24, (project.meta.fps || 24) * 3);
  return Math.max(minFrames, maxEnd);
}

const DEFAULT_PROJECT: ProjectDocument = createEmptyProject({
  projectId: "default-preview",
  title: "Video Studio Preview",
  dayFolder: "day-04-oct-08",
  rawDayFolder: "oct 8",
  editDir: "/tmp",
  fps: 24,
  eyebrowText: "18.3 KM · +421 M · PYRENEES",
  headlineText: "DAY 04",
});

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="Episode"
        component={EpisodeComposition}
        durationInFrames={240}
        fps={24}
        width={1080}
        height={1920}
        defaultProps={{
          project: DEFAULT_PROJECT,
          renderMode: "proxy" as const,
          fastPreview: false,
        }}
        calculateMetadata={({ props }) => {
          const p = props as unknown as EpisodeCompositionProps;
          const fps = p.project?.meta?.fps ?? 24;
          const width = p.project?.meta?.width ?? 1080;
          const height = p.project?.meta?.height ?? 1920;
          const durationInFrames = p.project
            ? computeProjectDurationInFrames(p.project)
            : 240;
          return {
            fps,
            width,
            height,
            durationInFrames,
          };
        }}
      />

      <Composition
        id="CoverStill"
        component={CoverStillComposition}
        durationInFrames={1}
        fps={24}
        width={1080}
        height={1920}
        defaultProps={{
          project: DEFAULT_PROJECT,
          aspect: "9:16" as const,
        }}
        calculateMetadata={({ props }) => {
          const p = props as unknown as CoverStillCompositionProps;
          const fps = p.project?.meta?.fps ?? 24;
          const height = p.aspect === "3:4" ? 1440 : 1920;
          return {
            fps,
            width: 1080,
            height,
            durationInFrames: 1,
          };
        }}
      />
      <Composition
        id="SceneSpot"
        component={SceneSpotWrapper}
        durationInFrames={72}
        fps={24}
        width={540}
        height={960}
        defaultProps={{
          componentId: "FastBurstBrakeIntro",
          props: {},
          fps: 24,
          width: 540,
          height: 960,
          durationInFrames: 72,
        }}
        calculateMetadata={({ props }) => {
          const p = props as unknown as SceneSpotProps;
          return {
            fps: p.fps ?? 24,
            width: p.width ?? 540,
            height: p.height ?? 960,
            durationInFrames: p.durationInFrames ?? 72,
          };
        }}
      />
    </>
  );
};
