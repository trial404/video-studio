import React, { useEffect, useRef } from "react";
import { Audio, useCurrentFrame, useVideoConfig } from "remotion";
import type { AudioFxConfig } from "../../../shared/schema";
import { hasActiveAudioFx } from "../../../shared/audioFx";

export interface PreviewAudioSyncState {
  isPlaying: boolean;
  playbackRate: number;
  playerVolume: number;
  playerMuted: boolean;
}

interface ShapedAudioProps {
  src: string;
  trimBeforeFrames: number;
  loop?: boolean;
  audioFx?: AudioFxConfig;
  volume: (relFrame: number) => number;
  previewSync?: PreviewAudioSyncState;
}

// Singleton shared AudioContext for zero-latency live EQ + Compression preview
let sharedCtx: AudioContext | null = null;
let unlockAttached = false;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedCtx) {
    sharedCtx = new Ctx();
  }
  if (!unlockAttached) {
    unlockAttached = true;
    const resume = () => {
      if (sharedCtx && sharedCtx.state === "suspended") {
        void sharedCtx.resume().catch(() => {});
      }
    };
    window.addEventListener("pointerdown", resume, { passive: true });
    window.addEventListener("keydown", resume, { passive: true });
  }
  return sharedCtx;
}

interface AudioChainNodes {
  source: MediaElementAudioSourceNode;
  hp: BiquadFilterNode;
  warmth: BiquadFilterNode;
  deMud: BiquadFilterNode;
  clarity: BiquadFilterNode;
  deEss: BiquadFilterNode;
  air: BiquadFilterNode;
  comp: DynamicsCompressorNode;
  gain: GainNode;
}

function applyFxToChain(nodes: AudioChainNodes, fx: AudioFxConfig, ctx: AudioContext): void {
  const now = ctx.currentTime;
  const lc = fx.lowCutHz ?? 0;
  nodes.hp.type = "highpass";
  nodes.hp.frequency.setTargetAtTime(lc >= 20 ? lc : 10, now, 0.012);
  nodes.hp.Q.setTargetAtTime(0.707, now, 0.012);

  nodes.warmth.type = "lowshelf";
  nodes.warmth.frequency.setTargetAtTime(135, now, 0.012);
  nodes.warmth.gain.setTargetAtTime(fx.warmthDb ?? 0, now, 0.012);

  nodes.deMud.type = "peaking";
  nodes.deMud.frequency.setTargetAtTime(280, now, 0.012);
  nodes.deMud.Q.setTargetAtTime(1.2, now, 0.012);
  nodes.deMud.gain.setTargetAtTime(fx.deMudDb ?? 0, now, 0.012);

  nodes.clarity.type = "peaking";
  nodes.clarity.frequency.setTargetAtTime(3200, now, 0.012);
  nodes.clarity.Q.setTargetAtTime(1.1, now, 0.012);
  nodes.clarity.gain.setTargetAtTime(fx.clarityDb ?? 0, now, 0.012);

  nodes.deEss.type = "peaking";
  nodes.deEss.frequency.setTargetAtTime(6500, now, 0.012);
  nodes.deEss.Q.setTargetAtTime(2.2, now, 0.012);
  nodes.deEss.gain.setTargetAtTime(fx.deEss ? -3.0 : 0, now, 0.012);

  nodes.air.type = "highshelf";
  nodes.air.frequency.setTargetAtTime(9000, now, 0.012);
  nodes.air.gain.setTargetAtTime(fx.airDb ?? 0, now, 0.012);

  if (fx.compression === "broadcast") {
    nodes.comp.threshold.setTargetAtTime(-22, now, 0.015);
    nodes.comp.ratio.setTargetAtTime(3.2, now, 0.015);
    nodes.comp.attack.setTargetAtTime(0.008, now, 0.015);
    nodes.comp.release.setTargetAtTime(0.095, now, 0.015);
    nodes.comp.knee.setTargetAtTime(6, now, 0.015);
  } else if (fx.compression === "light") {
    nodes.comp.threshold.setTargetAtTime(-20, now, 0.015);
    nodes.comp.ratio.setTargetAtTime(2.0, now, 0.015);
    nodes.comp.attack.setTargetAtTime(0.012, now, 0.015);
    nodes.comp.release.setTargetAtTime(0.11, now, 0.015);
    nodes.comp.knee.setTargetAtTime(8, now, 0.015);
  } else {
    nodes.comp.threshold.setTargetAtTime(0, now, 0.015);
    nodes.comp.ratio.setTargetAtTime(1, now, 0.015);
    nodes.comp.attack.setTargetAtTime(0.003, now, 0.015);
    nodes.comp.release.setTargetAtTime(0.05, now, 0.015);
    nodes.comp.knee.setTargetAtTime(0, now, 0.015);
  }
}

const WebAudioFxPlayer: React.FC<{
  src: string;
  trimBeforeFrames: number;
  loop?: boolean;
  audioFx: AudioFxConfig;
  volume: (relFrame: number) => number;
  previewSync: PreviewAudioSyncState;
}> = ({ src, trimBeforeFrames, loop, audioFx, volume, previewSync }) => {
  const relFrame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const chainRef = useRef<AudioChainNodes | null>(null);

  // Build Web Audio EQ + Compressor + Gain chain once per mounted element
  useEffect(() => {
    const el = audioElRef.current;
    const ctx = getSharedAudioContext();
    if (!el || !ctx) return;

    let source: MediaElementAudioSourceNode;
    try {
      source = ctx.createMediaElementSource(el);
    } catch {
      return;
    }

    const hp = ctx.createBiquadFilter();
    const warmth = ctx.createBiquadFilter();
    const deMud = ctx.createBiquadFilter();
    const clarity = ctx.createBiquadFilter();
    const deEss = ctx.createBiquadFilter();
    const air = ctx.createBiquadFilter();
    const comp = ctx.createDynamicsCompressor();
    const gain = ctx.createGain();

    source
      .connect(hp)
      .connect(warmth)
      .connect(deMud)
      .connect(clarity)
      .connect(deEss)
      .connect(air)
      .connect(comp)
      .connect(gain)
      .connect(ctx.destination);

    const nodes: AudioChainNodes = { source, hp, warmth, deMud, clarity, deEss, air, comp, gain };
    chainRef.current = nodes;
    applyFxToChain(nodes, audioFx, ctx);

    return () => {
      try {
        el.pause();
        source.disconnect();
        hp.disconnect();
        warmth.disconnect();
        deMud.disconnect();
        clarity.disconnect();
        deEss.disconnect();
        air.disconnect();
        comp.disconnect();
        gain.disconnect();
      } catch {
        // ignore cleanup race
      }
      chainRef.current = null;
    };
    // Re-create only when element unmounts or src changes
  }, [src]);

  // Live 0ms parameter updates whenever any EQ slider or preset moves!
  useEffect(() => {
    const ctx = getSharedAudioContext();
    if (chainRef.current && ctx) {
      applyFxToChain(chainRef.current, audioFx, ctx);
    }
  }, [
    audioFx.lowCutHz,
    audioFx.warmthDb,
    audioFx.deMudDb,
    audioFx.clarityDb,
    audioFx.airDb,
    audioFx.compression,
    audioFx.deEss,
  ]);

  // Frame-locked playback + gain + makeup sync
  useEffect(() => {
    const el = audioElRef.current;
    const ctx = getSharedAudioContext();
    if (!el) return;

    const rawExpected = (trimBeforeFrames + Math.max(0, relFrame)) / Math.max(1, fps);
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    const expectedTime = loop && dur > 0 ? rawExpected % dur : rawExpected;

    const rate = Math.max(0.25, Math.min(4, Math.abs(previewSync.playbackRate || 1)));
    if (Math.abs(el.playbackRate - rate) > 0.01) {
      el.playbackRate = rate;
    }

    // Update live GainNode (clip volume * fade * envelope * duck * compression makeup * player volume)
    if (chainRef.current && ctx) {
      const baseVol = volume(Math.max(0, relFrame));
      const compMakeup =
        audioFx.compression === "broadcast"
          ? 1.3335 // +2.5 dB matching FFmpeg acompressor makeup
          : audioFx.compression === "light"
            ? 1.1885 // +1.5 dB
            : 1.0;
      const masterVol = previewSync.playerMuted ? 0 : Math.max(0, previewSync.playerVolume);
      const targetGain = Math.max(0, Math.min(16, baseVol * compMakeup * masterVol));
      chainRef.current.gain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.01);
    }

    if (previewSync.isPlaying && previewSync.playbackRate > 0) {
      if (ctx && ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      if (el.readyState >= 1 && Math.abs(el.currentTime - expectedTime) > 0.16) {
        try {
          el.currentTime = expectedTime;
        } catch {
          // ignore before metadata loaded
        }
      }
      if (el.paused) {
        void el.play().catch(() => {});
      }
    } else {
      if (!el.paused) {
        el.pause();
      }
      if (el.readyState >= 1 && Math.abs(el.currentTime - expectedTime) > 0.05) {
        try {
          el.currentTime = expectedTime;
        } catch {
          // ignore
        }
      }
    }
  }, [
    relFrame,
    fps,
    trimBeforeFrames,
    loop,
    volume,
    audioFx.compression,
    previewSync.isPlaying,
    previewSync.playbackRate,
    previewSync.playerVolume,
    previewSync.playerMuted,
  ]);

  return (
    <audio
      ref={audioElRef}
      src={src}
      crossOrigin="anonymous"
      preload="auto"
      loop={Boolean(loop)}
      style={{ display: "none" }}
    />
  );
};

export const ShapedAudio: React.FC<ShapedAudioProps> = ({
  src,
  trimBeforeFrames,
  loop,
  audioFx,
  volume,
  previewSync,
}) => {
  if (audioFx && hasActiveAudioFx(audioFx) && previewSync && typeof window !== "undefined") {
    return (
      <WebAudioFxPlayer
        src={src}
        trimBeforeFrames={trimBeforeFrames}
        loop={loop}
        audioFx={audioFx}
        volume={volume}
        previewSync={previewSync}
      />
    );
  }
  return (
    <Audio
      src={src}
      useWebAudioApi
      crossOrigin="anonymous"
      trimBefore={Math.max(0, Math.round(trimBeforeFrames))}
      loop={loop}
      volume={volume}
    />
  );
};
