import type { AudioFxConfig, TrackKind } from "./schema.js";

export const DEFAULT_AUDIO_FX: AudioFxConfig = {
  lowCutHz: 0,
  warmthDb: 0,
  deMudDb: 0,
  clarityDb: 0,
  airDb: 0,
  compression: "off",
  deEss: false,
};

export interface AudioFxPresetDef {
  id: string;
  label: string;
  shortDesc: string;
  fx: AudioFxConfig;
}

export const AUDIO_FX_PRESETS: AudioFxPresetDef[] = [
  {
    id: "raw",
    label: "Raw / Flat",
    shortDesc: "Untouched source audio",
    fx: { ...DEFAULT_AUDIO_FX, preset: "raw" },
  },
  {
    id: "warm_radio",
    label: "Warm Radio VO",
    shortDesc: "Deeper chest warmth, de-mud, broadcast evenness & de-ess",
    fx: {
      preset: "warm_radio",
      lowCutHz: 80,
      warmthDb: 3.0,
      deMudDb: -2.5,
      clarityDb: 2.0,
      airDb: 1.5,
      compression: "broadcast",
      deEss: true,
    },
  },
  {
    id: "natural_doc",
    label: "Natural Doc VO",
    shortDesc: "Clean storytelling clarity with light gentle compression",
    fx: {
      preset: "natural_doc",
      lowCutHz: 90,
      warmthDb: 1.5,
      deMudDb: -2.0,
      clarityDb: 2.5,
      airDb: 0.5,
      compression: "light",
      deEss: false,
    },
  },
  {
    id: "trail_rescue",
    label: "Trail Rescue",
    shortDesc: "Stronger wind/rumble cut, heavy de-mud, crisp speech lift",
    fx: {
      preset: "trail_rescue",
      lowCutHz: 135,
      warmthDb: 0,
      deMudDb: -3.5,
      clarityDb: 3.0,
      airDb: 0,
      compression: "broadcast",
      deEss: true,
    },
  },
  {
    id: "music_pocket",
    label: "Music Pocket",
    shortDesc: "Carves a subtle vocal pocket at 3.2 kHz so speech stays clear",
    fx: {
      preset: "music_pocket",
      lowCutHz: 40,
      warmthDb: 0.5,
      deMudDb: -1.0,
      clarityDb: -2.5,
      airDb: 0.5,
      compression: "off",
      deEss: false,
    },
  },
];

export interface LufsTargetSpec {
  targetLufs: number;
  minLufs: number;
  maxLufs: number;
  label: string;
}

export function getTargetLufsForTrackKind(kind: TrackKind | string): LufsTargetSpec {
  switch (kind) {
    case "audio_vo":
    case "audio_live":
      return { targetLufs: -15, minLufs: -17.5, maxLufs: -13, label: "Voice (-15 LUFS)" };
    case "audio_music":
      return { targetLufs: -26, minLufs: -30, maxLufs: -22, label: "Music (-26 LUFS)" };
    case "audio_sfx":
    default:
      return { targetLufs: -30, minLufs: -36, maxLufs: -24, label: "SFX / Air (-30 LUFS)" };
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function mergeAudioFx(
  trackFx?: Partial<AudioFxConfig> | null,
  clipFx?: Partial<AudioFxConfig> | null
): AudioFxConfig {
  const t = { ...DEFAULT_AUDIO_FX, ...(trackFx ?? {}) };
  const c = { ...DEFAULT_AUDIO_FX, ...(clipFx ?? {}) };
  const compression =
    c.compression && c.compression !== "off"
      ? c.compression
      : t.compression ?? "off";
  return {
    preset: c.preset ?? t.preset,
    lowCutHz: Math.max(t.lowCutHz ?? 0, c.lowCutHz ?? 0),
    warmthDb: clamp((t.warmthDb ?? 0) + (c.warmthDb ?? 0), -10, 10),
    deMudDb: clamp((t.deMudDb ?? 0) + (c.deMudDb ?? 0), -10, 6),
    clarityDb: clamp((t.clarityDb ?? 0) + (c.clarityDb ?? 0), -8, 10),
    airDb: clamp((t.airDb ?? 0) + (c.airDb ?? 0), -8, 8),
    compression,
    deEss: Boolean(t.deEss || c.deEss),
  };
}

export function hasActiveAudioFx(fx?: Partial<AudioFxConfig> | null): boolean {
  if (!fx) return false;
  return (
    (fx.lowCutHz ?? 0) >= 20 ||
    Math.abs(fx.warmthDb ?? 0) >= 0.05 ||
    Math.abs(fx.deMudDb ?? 0) >= 0.05 ||
    Math.abs(fx.clarityDb ?? 0) >= 0.05 ||
    Math.abs(fx.airDb ?? 0) >= 0.05 ||
    (fx.compression !== undefined && fx.compression !== "off") ||
    Boolean(fx.deEss)
  );
}
