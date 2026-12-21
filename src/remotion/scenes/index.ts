import type React from "react";
import { FastBurstBrakeIntro } from "../primitives/FastBurstBrakeIntro";
import { MaskWipeTransition } from "../primitives/MaskWipeTransition";
import { ParallaxDepthTitle } from "../primitives/ParallaxDepthTitle";
import { TrailElevationCard } from "../primitives/TrailElevationCard";
import { DynamicPhotoStack } from "../primitives/DynamicPhotoStack";
import { KineticCaptionTrack } from "../primitives/KineticCaptionTrack";

export const SCENE_REGISTRY: Record<string, React.FC<any>> = {
  FastBurstBrakeIntro,
  MaskWipeTransition,
  ParallaxDepthTitle,
  TrailElevationCard,
  DynamicPhotoStack,
  KineticCaptionTrack,
};

export type SceneComponentId = keyof typeof SCENE_REGISTRY;
