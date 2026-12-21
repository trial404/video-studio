import { SeamLoupePopover, type SeamLoupeTarget } from "./SeamLoupePopover";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import {
  TimelineContext,
  useItem,
  useRow,
  useTimelineContext,
  useWheelStrategy,
  type DragEndEvent,
  type DragStartEvent,
  type ResizeEndEvent,
  type ResizeStartEvent,
} from "dnd-timeline";
import {
  ZoomIn,
  ZoomOut,
  Magnet,
  Scissors,
  Unlink2,
  Sparkles,
  Pin,
  Clapperboard,
  Activity,
  Volume2,
  VolumeX,
  Lock,
  Plus,
  X,
  MessageSquarePlus,
  ChevronRight,
  ChevronDown,
  Flag,
} from "lucide-react";
import { TimelineMarkupPopover, type MarkupDraftTarget } from "./TimelineMarkupPopover";
import {
  BeatTicks,
  ClipCardDetails,
  shouldGroupSubtitles,
  StructureRibbon,
  SubtitleGroupBars,
  SubtitleWordPills,
  TransitionHatch,
} from "./TimelineEnhancements";

function openTimelineMarkup(target: MarkupDraftTarget): void {
  window.dispatchEvent(new CustomEvent<MarkupDraftTarget>("vs-open-markup", { detail: target }));
}
import type {
  MediaAsset,
  TimelineItem,
  Track,
  TrackId,
  VolumeNode,
} from "@shared/schema";
import { formatTimecode, secToFrames } from "@shared/frameMath";
import { useStudioStore, getProjectDurationFrames } from "../../state/useStudioStore";
import { resolveMediaUrl } from "../../utils/mediaUrl";

const SIDEBAR_WIDTH = 172;
const COLLAPSED_TRACK_HEIGHT = 18;
const DEFAULT_TRACK_HEIGHT = 24;
const DEFAULT_V1_TRACK_HEIGHT = 34;
const DEFAULT_AUDIO_TRACK_HEIGHT = 26;
const EXPANDED_TRACK_HEIGHT = 60;
const MIN_TRACK_HEIGHT = 18;
const MIN_AUDIO_TRACK_HEIGHT = 18;
const MAX_TRACK_HEIGHT = 200;

const TRACK_DISPLAY_ORDER: Record<string, number> = {
  V3_TITLES: 0,
  V2_OVERLAY: 1,
  S1_SUBS: 2,
  V1_MAIN: 3,
  A1_LIVE: 4,
  A2_VO: 5,
  A3_MUSIC: 6,
  A4_SFX: 7,
  A5_SFX: 8,
  A6_SFX: 9,
  A7_SFX: 10,
  A8_SFX: 11,
};

function formatGainDb(gainDb: number): string {
  const rounded = Math.round(gainDb * 10) / 10;
  if (Math.abs(rounded) < 0.05) return "0 dB";
  const txt = Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
  return `${rounded > 0 ? "+" : ""}${txt} dB`;
}

function evalVolumeEnvelopeLocal(
  relFrame: number,
  durationInFrames: number,
  nodes?: VolumeNode[]
): number {
  if (!nodes || nodes.length === 0) return 1;
  const sorted = [...nodes].sort((a, b) => a.relFrame - b.relFrame);
  const pts: Array<{ relFrame: number; gain: number }> = [];
  if (sorted[0].relFrame > 1) pts.push({ relFrame: 0, gain: 1 });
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

// Module-level cache for peaks.json arrays
const peaksCache = new Map<string, number[]>();

const TRANSITION_LABELS: Record<string, string> = {
  whip_pan: "Whip Pan",
  camera_grab_whip: "Cam Grab",
  zoom_blur_punch: "Zoom Blur",
  luma_mist_fade: "Mist Fade",
  shutter_flash_print: "Flash",
  cross_dissolve: "Dissolve",
};

const EXTRA_SFX_TRACK_IDS: TrackId[] = ["A5_SFX", "A6_SFX", "A7_SFX", "A8_SFX"];

function assignSubLanes(items: TimelineItem[]): {
  laneById: Map<string, number>;
  laneCount: number;
} {
  const laneById = new Map<string, number>();
  if (items.length <= 1) {
    for (const item of items) laneById.set(item.id, 0);
    return { laneById, laneCount: 1 };
  }
  const sorted = [...items].sort(
    (a, b) =>
      a.startFrame - b.startFrame ||
      b.durationInFrames - a.durationInFrames ||
      a.id.localeCompare(b.id)
  );
  const laneEnds: number[] = [];
  for (const item of sorted) {
    const start = item.startFrame;
    const end = item.startFrame + Math.max(1, item.durationInFrames);
    let chosen = -1;
    for (let i = 0; i < laneEnds.length; i++) {
      if (start >= laneEnds[i]) {
        chosen = i;
        laneEnds[i] = end;
        break;
      }
    }
    if (chosen === -1) {
      chosen = laneEnds.length;
      laneEnds.push(end);
    }
    laneById.set(item.id, chosen);
  }
  return { laneById, laneCount: Math.max(1, laneEnds.length) };
}

function trackAccentColor(trackId: TrackId): string {
  switch (trackId) {
    case "V3_TITLES":
      return "#F59E0B";
    case "V2_OVERLAY":
      return "#60A5FA";
    case "V1_MAIN":
      return "#475569";
    case "S1_SUBS":
      return "#FFA526";
    case "A1_LIVE":
      return "#38BDF8";
    case "A2_VO":
      return "#A78BFA";
    case "A3_MUSIC":
      return "#34D399";
    case "A4_SFX":
      return "#94A3B8";
    case "A5_SFX":
      return "#2DD4BF";
    case "A6_SFX":
      return "#818CF8";
    case "A7_SFX":
      return "#FB7185";
    case "A8_SFX":
      return "#FBBF24";
  }
}

const WaveformCanvas: React.FC<{
  offset?: number;
  span?: number;
  peaksPath?: string;
  color: string;
}> = ({ peaksPath, color, offset = 0, span = 1 }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [peaks, setPeaks] = useState<number[] | null>(() =>
    peaksPath ? peaksCache.get(peaksPath) ?? null : null
  );

  useEffect(() => {
    if (!peaksPath) return;
    const cached = peaksCache.get(peaksPath);
    if (cached) {
      setPeaks(cached);
      return;
    }
    let cancelled = false;
    fetch(resolveMediaUrl(peaksPath))
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        let arr: number[] = [];
        if (Array.isArray(data.max)) {
          const maxArr = data.max as number[];
          const minArr = Array.isArray(data.min) ? (data.min as number[]) : [];
          arr = maxArr.map((v, i) =>
            Math.max(Math.abs(Number(v ?? 0)), Math.abs(Number(minArr[i] ?? 0)))
          );
        } else if (Array.isArray(data)) {
          arr = data.map((v) => (typeof v === "number" ? Math.abs(v) : 0));
        } else if (Array.isArray(data.peaks)) {
          arr = data.peaks.map((v: unknown) =>
            Array.isArray(v)
              ? Math.max(Math.abs(Number(v[0] ?? 0)), Math.abs(Number(v[1] ?? 0)))
              : Math.abs(Number(v ?? 0))
          );
        } else if (Array.isArray(data.minMax)) {
          arr = data.minMax.map((v: [number, number]) =>
            Math.max(Math.abs(v[0]), Math.abs(v[1]))
          );
        }
        if (arr.length > 0) {
          peaksCache.set(peaksPath, arr);
          setPeaks(arr);
        }
      })
      .catch(() => {
        // ignore missing peaks
      });
    return () => {
      cancelled = true;
    };
  }, [peaksPath]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !peaks || peaks.length === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.65;

    const maxVal = Math.max(1, ...peaks.slice(0, 500));
    const norm = maxVal > 1.5 ? 127 : 1;
    const step = peaks.length * span / w;

    for (let x = 0; x < w; x++) {
      const idx = Math.min(peaks.length - 1, Math.floor(offset * peaks.length + x * step));
      const amp = Math.min(1, Math.abs(peaks[idx]) / norm);
      const barH = Math.max(2, amp * h * 0.9);
      ctx.fillRect(x, (h - barH) / 2, 1, barH);
    }
  }, [peaks, color, offset, span]);

  if (!peaksPath) return null;
  return (
    <canvas
      ref={canvasRef}
      width={240}
      height={24}
      className="absolute inset-0 w-full h-full pointer-events-none opacity-85"
    />
  );
};

const AudioRampOverlay: React.FC<{
  item: Extract<TimelineItem, { type: "audio" }>;
  accent: string;
  fps: number;
  clipHeightPx: number;
  speechRanges?: Array<{ start: number; end: number }>;
  musicDuckUnderSpeech?: number;
  onPatchAudio: (patch: Record<string, unknown>, summary: string) => void;
}> = ({
  item,
  accent,
  fps,
  clipHeightPx,
  speechRanges,
  musicDuckUnderSpeech,
  onPatchAudio,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [draftFadeIn, setDraftFadeIn] = useState<number | null>(null);
  const [draftFadeOut, setDraftFadeOut] = useState<number | null>(null);
  const [draftNodes, setDraftNodes] = useState<VolumeNode[] | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [dragHud, setDragHud] = useState<{ xPct: number; yPct: number; text: string } | null>(null);

  const dur = Math.max(1, item.durationInFrames);
  const activeFadeIn = draftFadeIn ?? item.fadeInFrames;
  const activeFadeOut = draftFadeOut ?? item.fadeOutFrames;
  const activeNodes = draftNodes ?? item.volumeEnvelope ?? [];

  useEffect(() => {
    if (!selectedNodeId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Backspace" || e.key === "Delete") {
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
        e.preventDefault();
        e.stopPropagation();
        const nextNodes = (item.volumeEnvelope ?? []).filter((n) => n.id !== selectedNodeId);
        setSelectedNodeId(null);
        onPatchAudio(
          { volumeEnvelope: nextNodes.length > 0 ? nextNodes : undefined },
          "Deleted audio ramp node"
        );
      } else if (e.key === "Escape") {
        setSelectedNodeId(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [selectedNodeId, item.volumeEnvelope, onPatchAudio]);

  const fadeInPct = Math.min(50, (Math.max(0, activeFadeIn) / dur) * 100);
  const fadeOutPct = Math.min(50, (Math.max(0, activeFadeOut) / dur) * 100);
  const isMusic = item.trackId === "A3_MUSIC";
  const hasDuck = Boolean(
    isMusic &&
      speechRanges &&
      speechRanges.length > 0 &&
      (musicDuckUnderSpeech ?? 0) > 0.01
  );

  // Map gain (0..1.5) <-> SVG Y (92..8 in 0..100 coordinates; unity 1.0 sits at y=36)
  const MAX_GAIN = 1.5;
  const TOP_Y = 8;
  const BOT_Y = 92;
  const UNITY_Y = BOT_Y - (1.0 / MAX_GAIN) * (BOT_Y - TOP_Y);
  const gainToYPct = (g: number) =>
    BOT_Y - (Math.max(0, Math.min(MAX_GAIN, g)) / MAX_GAIN) * (BOT_Y - TOP_Y);
  const yPctToGain = (yPct: number) =>
    Math.max(0, Math.min(MAX_GAIN, ((BOT_Y - yPct) / (BOT_Y - TOP_Y)) * MAX_GAIN));

  const duckAmt = Math.max(0, Math.min(0.95, musicDuckUnderSpeech ?? 0.42));
  const xInEnd = Math.max(0, fadeInPct);
  const xOutStart = Math.min(100, 100 - fadeOutPct);

  const fadeAtRelFrame = (relF: number): number => {
    let f = 1;
    if (activeFadeIn > 0 && relF < activeFadeIn) {
      const u = Math.max(0, Math.min(1, relF / activeFadeIn));
      f *= 0.5 * (1 - Math.cos(Math.PI * u));
    }
    const rem = dur - 1 - relF;
    if (activeFadeOut > 0 && rem < activeFadeOut) {
      const u = Math.max(0, Math.min(1, rem / activeFadeOut));
      f *= 0.5 * (1 - Math.cos(Math.PI * u));
    }
    return f;
  };

  // Sample TWO distinct curves:
  // 1) ptsUser = solid editable curve (fade * volumeEnvelope) — every draggable node sits EXACTLY on this line.
  // 2) ptsDucked = faint dashed preview of automatic speech-ducking underneath (A3_MUSIC only).
  const samples = 80;
  const ptsUser: string[] = [];
  const ptsDucked: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const pct = (i / samples) * 100;
    const relF = (i / samples) * Math.max(1, dur - 1);
    const fade = fadeAtRelFrame(relF);
    const env = evalVolumeEnvelopeLocal(relF, dur, activeNodes);
    const userGain = Math.max(0, Math.min(MAX_GAIN, fade * env));
    ptsUser.push(`${pct.toFixed(2)},${gainToYPct(userGain).toFixed(2)}`);

    if (hasDuck && speechRanges) {
      const absF = item.startFrame + relF;
      const ramp = 10;
      let maxS = 0;
      for (const r of speechRanges) {
        if (absF >= r.start && absF < r.end) {
          maxS = 1;
          break;
        }
        if (absF >= r.start - ramp && absF < r.start) {
          const u = (absF - (r.start - ramp)) / ramp;
          maxS = Math.max(maxS, 0.5 * (1 - Math.cos(Math.PI * u)));
        } else if (absF >= r.end && absF < r.end + ramp) {
          const u = 1 - (absF - r.end) / ramp;
          maxS = Math.max(maxS, 0.5 * (1 - Math.cos(Math.PI * u)));
        }
      }
      const duck = 1 - duckAmt * maxS;
      const duckedGain = Math.max(0, Math.min(MAX_GAIN, userGain * duck));
      ptsDucked.push(`${pct.toFixed(2)},${gainToYPct(duckedGain).toFixed(2)}`);
    }
  }

  // Exact Y positions on the solid editable line for fade-in and fade-out handles
  const yFadeIn = gainToYPct(evalVolumeEnvelopeLocal(activeFadeIn, dur, activeNodes));
  const yFadeOut = gainToYPct(evalVolumeEnvelopeLocal(Math.max(0, dur - 1 - activeFadeOut), dur, activeNodes));

  const startDragFade = (side: "in" | "out", e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 4) return;
    const maxFade = Math.max(0, Math.floor(dur / 2));

    let latest = side === "in" ? activeFadeIn : activeFadeOut;
    const updateFromClientX = (clientX: number) => {
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const frames =
        side === "in"
          ? Math.max(0, Math.min(maxFade, Math.round(frac * dur)))
          : Math.max(0, Math.min(maxFade, Math.round((1 - frac) * dur)));
      latest = frames;
      if (side === "in") setDraftFadeIn(frames);
      else setDraftFadeOut(frames);
      setDragHud({
        xPct: side === "in" ? Math.min(50, (frames / dur) * 100) : Math.max(50, 100 - (frames / dur) * 100),
        yPct: 16,
        text: `${side === "in" ? "Fade In" : "Fade Out"} ${(frames / fps).toFixed(2)}s (${frames}f)`,
      });
    };

    updateFromClientX(e.clientX);
    const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDragHud(null);
      if (side === "in") {
        setDraftFadeIn(null);
        if (latest !== item.fadeInFrames) {
          onPatchAudio({ fadeInFrames: latest }, `Adjusted fade-in to ${(latest / fps).toFixed(2)}s`);
        }
      } else {
        setDraftFadeOut(null);
        if (latest !== item.fadeOutFrames) {
          onPatchAudio({ fadeOutFrames: latest }, `Adjusted fade-out to ${(latest / fps).toFixed(2)}s`);
        }
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const startDragNode = (nodeId: string, e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setSelectedNodeId(nodeId);
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 4 || rect.height <= 4) return;

    const baseNodes = [...(item.volumeEnvelope ?? [])];
    let latestNodes = baseNodes;

    const updateFromClient = (clientX: number, clientY: number) => {
      const xFrac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const yPct = Math.max(TOP_Y, Math.min(BOT_Y, ((clientY - rect.top) / rect.height) * 100));
      const relFrame = Math.max(0, Math.min(Math.max(0, dur - 1), Math.round(xFrac * Math.max(1, dur - 1))));
      const gain = Math.round(yPctToGain(yPct) * 100) / 100;
      latestNodes = baseNodes
        .map((n) => (n.id === nodeId ? { ...n, relFrame, gain } : n))
        .sort((a, b) => a.relFrame - b.relFrame);
      setDraftNodes(latestNodes);
      setDragHud({
        xPct: xFrac * 100,
        yPct,
        text: `${(relFrame / fps).toFixed(2)}s · ${Math.round(gain * 100)}%`,
      });
    };

    updateFromClient(e.clientX, e.clientY);
    const onMove = (ev: PointerEvent) => updateFromClient(ev.clientX, ev.clientY);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDragHud(null);
      setDraftNodes(null);
      onPatchAudio({ volumeEnvelope: latestNodes }, "Adjusted audio ramp node");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handleLineDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 4 || rect.height <= 4) return;
    const xFrac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const yPct = Math.max(TOP_Y, Math.min(BOT_Y, ((e.clientY - rect.top) / rect.height) * 100));
    const relFrame = Math.max(0, Math.min(Math.max(0, dur - 1), Math.round(xFrac * Math.max(1, dur - 1))));
    const gain = Math.round(yPctToGain(yPct) * 100) / 100;
    const newNode: VolumeNode = {
      id: `vn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      relFrame,
      gain,
    };
    const nextNodes = [...(item.volumeEnvelope ?? []), newNode].sort((a, b) => a.relFrame - b.relFrame);
    setSelectedNodeId(newNode.id);
    onPatchAudio({ volumeEnvelope: nextNodes }, `Added audio ramp node at ${(relFrame / fps).toFixed(2)}s`);
  };

  const handleDeleteNode = (nodeId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const nextNodes = (item.volumeEnvelope ?? []).filter((n) => n.id !== nodeId);
    if (selectedNodeId === nodeId) setSelectedNodeId(null);
    onPatchAudio(
      { volumeEnvelope: nextNodes.length > 0 ? nextNodes : undefined },
      "Deleted audio ramp node"
    );
  };

  return (
    <div ref={containerRef} className="absolute inset-0 pointer-events-none z-[15]">
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="absolute inset-0 w-full h-full pointer-events-none"
      >
        {/* Subtle unity (100%) reference line when track is expanded */}
        {clipHeightPx >= 48 && (
          <line
            x1="0"
            y1={UNITY_Y}
            x2="100"
            y2={UNITY_Y}
            stroke="rgba(255,255,255,0.16)"
            strokeWidth="1"
            strokeDasharray="2 2"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {fadeInPct > 0.05 && (
          <polygon points={`0,0 ${xInEnd.toFixed(2)},0 0,100`} fill="rgba(0,0,0,0.42)" />
        )}
        {fadeOutPct > 0.05 && (
          <polygon points={`${xOutStart.toFixed(2)},0 100,0 100,100`} fill="rgba(0,0,0,0.42)" />
        )}
        {/* Separate faint dashed auto-ducking preview (A3_MUSIC only) so editable curve stays locked to its own nodes */}
        {hasDuck && ptsDucked.length > 0 && (
          <>
            <polygon points={`0,0 ${ptsDucked.join(" ")} 100,0`} fill="rgba(0,0,0,0.22)" />
            <polyline
              points={ptsDucked.join(" ")}
              fill="none"
              stroke={accent}
              strokeWidth="1.1"
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
              opacity="0.48"
            />
          </>
        )}
        {/* Solid editable volume & fade curve — every handle sits directly ON this line */}
        <polyline
          points={ptsUser.join(" ")}
          fill="none"
          stroke={accent}
          strokeWidth="1.8"
          vectorEffect="non-scaling-stroke"
          opacity="0.98"
        />
        {/* Generous invisible hit-target along the solid curve: double-click to add a node */}
        <polyline
          points={ptsUser.join(" ")}
          fill="none"
          stroke="transparent"
          strokeWidth="14"
          vectorEffect="non-scaling-stroke"
          className="pointer-events-auto cursor-crosshair"
          onPointerDown={(e) => {
            if (e.detail >= 2) e.stopPropagation();
          }}
          onDoubleClick={handleLineDoubleClick}
        >
          <title>Double-click line to add volume node</title>
        </polyline>
      </svg>

      {/* Left Fade-In draggable handle (sits directly ON the solid line) */}
      <div
        onPointerDown={(e) => startDragFade("in", e)}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.stopPropagation();
          e.preventDefault();
          if (item.fadeInFrames > 0) {
            onPatchAudio({ fadeInFrames: 0 }, "Reset audio fade-in to 0");
          }
        }}
        style={{
          left: `${xInEnd}%`,
          top: `${yFadeIn}%`,
        }}
        title={`Fade In: ${(activeFadeIn / fps).toFixed(2)}s — Drag left/right to adjust, right-click to reset`}
        className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 p-1.5 cursor-ew-resize z-30 group/fade"
      >
        <div
          className={`rounded-full border transition-transform group-hover/fade:scale-125 ${
            activeFadeIn > 0
              ? "w-2.5 h-2.5 bg-white border-studio-marigold shadow"
              : "w-2 h-2 bg-white/50 border-white/80 opacity-0 group-hover:opacity-100"
          }`}
        />
      </div>

      {/* Right Fade-Out draggable handle (sits directly ON the solid line) */}
      <div
        onPointerDown={(e) => startDragFade("out", e)}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.stopPropagation();
          e.preventDefault();
          if (item.fadeOutFrames > 0) {
            onPatchAudio({ fadeOutFrames: 0 }, "Reset audio fade-out to 0");
          }
        }}
        style={{
          left: `${xOutStart}%`,
          top: `${yFadeOut}%`,
        }}
        title={`Fade Out: ${(activeFadeOut / fps).toFixed(2)}s — Drag left/right to adjust, right-click to reset`}
        className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 p-1.5 cursor-ew-resize z-30 group/fade"
      >
        <div
          className={`rounded-full border transition-transform group-hover/fade:scale-125 ${
            activeFadeOut > 0
              ? "w-2.5 h-2.5 bg-white border-studio-marigold shadow"
              : "w-2 h-2 bg-white/50 border-white/80 opacity-0 group-hover:opacity-100"
          }`}
        />
      </div>

      {/* Custom draggable Volume Envelope nodes (sits directly ON the solid line; click for × delete pill, right-click, or Backspace) */}
      {activeNodes.map((node) => {
        const xPct = (Math.max(0, Math.min(dur - 1, node.relFrame)) / Math.max(1, dur - 1)) * 100;
        const yPct = gainToYPct(fadeAtRelFrame(node.relFrame) * node.gain);
        const isSel = selectedNodeId === node.id;
        return (
          <div
            key={node.id}
            style={{ left: `${xPct}%`, top: `${yPct}%` }}
            className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 z-30"
          >
            <div
              onPointerDown={(e) => startDragNode(node.id, e)}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedNodeId(node.id);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => handleDeleteNode(node.id, e)}
              title={`${(node.relFrame / fps).toFixed(2)}s · ${Math.round(node.gain * 100)}% — Drag to move · Right-click or Delete key to remove`}
              className="p-2 cursor-grab active:cursor-grabbing group/node"
            >
              <div
                className={`w-3 h-3 rounded-full border-2 shadow-md transition-transform group-hover/node:scale-125 ${
                  isSel
                    ? "bg-white border-studio-marigold ring-2 ring-studio-marigold/60"
                    : "bg-studio-marigold border-white"
                }`}
              />
            </div>
            {isSel && !dragHud && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => handleDeleteNode(node.id, e)}
                title="Remove this volume node"
                className="absolute left-1/2 -top-3.5 -translate-x-1/2 px-1.5 py-0.5 rounded bg-red-600 hover:bg-red-500 text-white text-[9px] font-bold leading-none shadow-md whitespace-nowrap"
              >
                × Delete
              </button>
            )}
          </div>
        );
      })}

      {/* Live drag HUD */}
      {dragHud && (
        <div
          style={{
            left: `${Math.max(10, Math.min(90, dragHud.xPct))}%`,
            top: `${Math.max(6, dragHud.yPct - 18)}%`,
          }}
          className="pointer-events-none absolute -translate-x-1/2 px-1.5 py-0.5 rounded bg-black/90 border border-studio-marigold/60 text-[10px] font-mono text-studio-marigold whitespace-nowrap z-40 shadow-lg"
        >
          {dragHud.text}
        </div>
      )}
    </div>
  );
};

const TimelineClipItem: React.FC<{
  item: TimelineItem;
  asset?: MediaAsset;
  selected: boolean;
  hasActiveLiveAudio: boolean;
  fps: number;
  clipHeightPx: number;
  laneTopPx: number;
  speechRanges?: Array<{ start: number; end: number }>;
  musicDuckUnderSpeech?: number;
  onPatchAudio?: (itemId: string, patch: Record<string, unknown>, summary: string) => void;
  onSelect: () => void;
  onDoubleClick: () => void;
  onContextMenuItem?: (e: React.MouseEvent, item: TimelineItem) => void;
}> = ({
  item,
  asset,
  selected,
  hasActiveLiveAudio,
  fps,
  clipHeightPx,
  laneTopPx,
  speechRanges,
  musicDuckUnderSpeech,
  onPatchAudio,
  onSelect,
  onDoubleClick,
  onContextMenuItem,
}) => {
  const { setNodeRef, attributes, listeners, itemStyle, itemContentStyle, isDragging } = useItem({
    id: item.id,
    span: {
      start: item.startFrame,
      end: item.startFrame + item.durationInFrames,
    },
    data: { item },
  });

  const accent = trackAccentColor(item.trackId);
  const label =
    item.label ||
    (item.type === "subtitle_phrase"
      ? item.words.map((w) => w.text).join(" ")
      : item.type === "depth_title"
        ? `DEPTH: ${item.headline}`
        : item.type === "graphic"
          ? item.template.replace(/_/g, " ")
          : asset?.filename || item.id);

  const isAudio = item.type === "audio";

  return (
    <div
      ref={setNodeRef}
      style={{
        ...itemStyle,
        top: `${laneTopPx}px`,
        height: `${clipHeightPx}px`,
        zIndex: isDragging ? 40 : selected ? 20 : 10,
      }}
      {...attributes}
      {...listeners}
      onPointerDown={(e) => {
        if (e.button === 0) onSelect();
        listeners.onPointerDown?.(e);
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (e.altKey) {
          openTimelineMarkup({
            targetKind: "clip",
            frameRange: [item.startFrame, item.startFrame + item.durationInFrames],
            trackId: item.trackId,
            clipId: item.id,
            sourceBeatId: item.sourceBeatId,
          });
          return;
        }
        onSelect();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onDoubleClick();
      }}
      onContextMenu={(e) => {
        if (!onContextMenuItem) return;
        e.preventDefault();
        e.stopPropagation();
        onContextMenuItem(e, item);
      }}
    >
      <div
        style={{
          ...itemContentStyle,
          height: `${clipHeightPx}px`,
          borderWidth: selected || item.needsChange ? "2px" : "1px",
          borderStyle: "solid",
          borderColor: item.needsChange ? "#F43F5E" : selected ? "#FFA526" : accent,
          backgroundColor: item.needsChange
            ? selected
              ? "#4C1427"
              : "#381120"
            : selected
              ? "#2C2214"
              : isAudio
                ? `${accent}18`
                : item.type === "subtitle_phrase"
                  ? "#FFA52622"
                  : "#1B202C",
        }}
        className={`group rounded overflow-hidden relative flex items-center px-1 text-[9px] select-none cursor-pointer active:cursor-grabbing ${
          item.needsChange
            ? selected
              ? "ring-2 ring-rose-400/80 shadow-[0_0_12px_rgba(244,63,94,0.45)]"
              : "ring-1 ring-rose-500/60"
            : selected
              ? "ring-2 ring-studio-marigold/70 shadow-[0_0_12px_rgba(255,165,38,0.35)]"
              : "hover:brightness-110"
        }`}
      >
        {item.needsChange && (
          <span className="pointer-events-none absolute top-0.5 right-1 z-30 px-1 rounded bg-rose-600 text-[8px] font-bold text-white leading-tight shadow">
            CHANGE
          </span>
        )}
        {item.type === "audio" && <WaveformCanvas offset={item.trimBeforeFrames / (asset?.durationFrames || 1)} span={item.durationInFrames / (asset?.durationFrames || item.durationInFrames)} peaksPath={asset?.cache?.peaksJson} color={accent} />}
        {item.type === "audio" && onPatchAudio && (
          <AudioRampOverlay
            item={item}
            accent={accent}
            fps={fps}
            clipHeightPx={clipHeightPx}
            speechRanges={speechRanges}
            musicDuckUnderSpeech={musicDuckUnderSpeech}
            onPatchAudio={(patch, summary) => onPatchAudio(item.id, patch, summary)}
          />
        )}

        {/* Left & Right 6px trim edge grip strips */}
        <div className="pointer-events-none absolute left-0 top-0 bottom-0 w-[6px] cursor-ew-resize group-hover:bg-studio-marigold/50 transition-colors z-20" />
        <div className="pointer-events-none absolute right-0 top-0 bottom-0 w-[6px] cursor-ew-resize group-hover:bg-studio-marigold/50 transition-colors z-20" />

        {item.trackId.startsWith("V") ? (
          <ClipCardDetails
            item={item}
            asset={asset}
            fps={fps}
            clipHeightPx={clipHeightPx}
            hasActiveLiveAudio={hasActiveLiveAudio}
            selected={selected}
            fallbackLabel={label}
          />
        ) : (
          <>
            <div
              className="w-1 h-full absolute left-0 top-0 bottom-0"
              style={{ backgroundColor: selected ? "#FFA526" : accent }}
            />
            {item.type === "subtitle_phrase" ? (
              <SubtitleWordPills item={item} fallback={label} />
            ) : (
              <span
                className={`truncate relative z-10 pl-1 ${
                  selected ? "font-bold text-white" : "font-medium text-slate-100"
                }`}
              >
                {label}
              </span>
            )}
            {item.humanLocked && (
              <span className="ml-auto shrink-0 relative z-10 text-[9px] text-emerald-300" title="Locked by you">🔒</span>
            )}
          </>
        )}
        {item.trackId === "A3_MUSIC" && <BeatTicks item={item} asset={asset} fps={fps} />}
      </div>
    </div>
  );
};

const TimelineTrackRow: React.FC<{
  track: Track;
  assets: Record<string, MediaAsset>;
  a1ItemsById: Map<string, TimelineItem>;
  fps: number;
  rowHeight: number;
  defaultRowHeight: number;
  minRowHeight: number;
  draftGainDb?: number;
  onChangeRowHeight: (height: number) => void;
  onResetRowHeight: () => void;
  speechRanges: Array<{ start: number; end: number }>;
  musicDuckUnderSpeech: number;
  selectedItemId: string | null;
  selectedTrackId: TrackId | null;
  selectedSeamItemId: string | null;
  onPatchAudio: (itemId: string, patch: Record<string, unknown>, summary: string) => void;
  onToggleTrackMute: () => void;
  onSelectTrack?: () => void;
  onPreviewTrackGain: (gainDb: number | null) => void;
  onCommitTrackGain: (gainDb: number) => void;
  onAddSfxTrack?: () => void;
  onRemoveTrack?: () => void;
  onSelectItem: (id: string | null) => void;
  onSelectSeam: (incomingId: string) => void;
  onSeekFrame: (frame: number) => void;
  onOpenAudioTrim: (id: string) => void;
  onContextMenuItem?: (e: React.MouseEvent, item: TimelineItem) => void;
}> = ({
  track,
  assets,
  a1ItemsById,
  fps,
  rowHeight,
  defaultRowHeight,
  minRowHeight,
  draftGainDb,
  onChangeRowHeight,
  onResetRowHeight,
  speechRanges,
  musicDuckUnderSpeech,
  selectedItemId,
  selectedTrackId,
  selectedSeamItemId,
  onPatchAudio,
  onToggleTrackMute,
  onSelectTrack,
  onPreviewTrackGain,
  onCommitTrackGain,
  onAddSfxTrack,
  onRemoveTrack,
  onSelectItem,
  onSelectSeam,
  onSeekFrame,
  onOpenAudioTrim,
  onContextMenuItem,
}) => {
  const { setNodeRef, rowWrapperStyle, rowStyle, rowSidebarStyle, isOver } = useRow({
    id: track.id,
  });
  const { valueToPixels, getValueFromScreenX, range } = useTimelineContext();
  const accent = trackAccentColor(track.id);
  const isAudioTrack = track.kind.startsWith("audio_");
  const isCollapsed = rowHeight <= COLLAPSED_TRACK_HEIGHT + 2;
  const isExpanded = rowHeight >= EXPANDED_TRACK_HEIGHT - 6;
  const effectiveGainDb = draftGainDb ?? track.gainDb ?? 0;
  const gainChanged = Math.abs(effectiveGainDb) >= 0.05;
  const latestSliderGainRef = useRef<number>(effectiveGainDb);
  latestSliderGainRef.current = effectiveGainDb;
  const { laneById, laneCount } = useMemo(() => assignSubLanes(track.items), [track.items]);
  const clipHeightPx = Math.max(14, rowHeight - (rowHeight <= 22 ? 2 : 4));
  const totalRowHeight = rowHeight * laneCount;
  const project = useStudioStore((s) => s.project);
  const [loupe, setLoupe] = useState<SeamLoupeTarget | null>(null);
  const loupeHoverRef = useRef(false);
  const loupeTimerRef = useRef<number | null>(null);
  const scheduleLoupeClose = () => {
    if (loupeTimerRef.current) window.clearTimeout(loupeTimerRef.current);
    loupeTimerRef.current = window.setTimeout(() => {
      if (!loupeHoverRef.current) setLoupe(null);
    }, 180);
  };
  const groupSubs = track.id === "S1_SUBS" && shouldGroupSubtitles(track.items, valueToPixels(1));

  const startResizeRow = (edge: "top" | "bottom", e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const startY = e.clientY;
    const startH = rowHeight;
    const onMove = (ev: PointerEvent) => {
      const dy = ev.clientY - startY;
      const delta = edge === "bottom" ? dy : -dy;
      const nextH = Math.max(minRowHeight, Math.min(MAX_TRACK_HEIGHT, Math.round(startH + delta)));
      onChangeRowHeight(nextH);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  // Compute abutting V1_MAIN seams for clickable transition badges
  const v1Seams = useMemo(() => {
    if (!track.id.startsWith("V")) return [];
    const sorted = [...track.items].sort((a, b) => a.startFrame - b.startFrame);
    const seams: Array<{
      frame: number;
      outgoingItem: TimelineItem;
      incomingItem: TimelineItem;
      hasTransition: boolean;
      type?: string;
      durationFrames?: number;
    }> = [];
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const next = sorted[i];
      const seamFrame = prev.startFrame + prev.durationInFrames;
      if (Math.abs(next.startFrame - seamFrame) <= 1 && (next.type === "video" || next.type === "photo")) {
        seams.push({
          frame: next.startFrame,
          outgoingItem: prev,
          incomingItem: next,
          hasTransition: Boolean(next.transitionIn),
          type: next.transitionIn?.type,
          durationFrames: next.transitionIn?.durationInFrames,
        });
      }
    }
    return seams;
  }, [track]);

  return (
    <div
      style={{ ...rowWrapperStyle, minHeight: `${totalRowHeight}px` }}
      className={`relative border-b border-studio-border/80 flex items-stretch ${
        isOver ? "bg-studio-marigold/5" : ""
      }`}
    >
      {/* Top & Bottom Perimeter Resize Handles (drag to zoom single track height; double-click to reset) */}
      <div
        onPointerDown={(e) => startResizeRow("top", e)}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onResetRowHeight();
        }}
        title="Drag track border to resize height · Double-click perimeter to reset"
        className="absolute top-0 left-0 right-0 h-[5px] cursor-ns-resize hover:bg-studio-marigold/35 z-30 transition-colors"
      />
      <div
        onPointerDown={(e) => startResizeRow("bottom", e)}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onResetRowHeight();
        }}
        title="Drag track border to resize height · Double-click perimeter to reset"
        className="absolute bottom-0 left-0 right-0 h-[5px] cursor-ns-resize hover:bg-studio-marigold/35 z-30 transition-colors"
      />

      {/* Track Header Sidebar (clicking audio track header opens Track Master FX in Inspector) */}
      <div
        style={{ ...rowSidebarStyle, width: SIDEBAR_WIDTH, height: `${totalRowHeight}px` }}
        onClick={(e) => {
          if (isAudioTrack && onSelectTrack) {
            e.stopPropagation();
            onSelectTrack();
          }
        }}
        title={
          isAudioTrack
            ? `Click to open ${track.name} Track Master EQ & Voice Shaper in Inspector`
            : undefined
        }
        className={`shrink-0 border-r border-studio-border px-1.5 ${isCollapsed ? "py-0" : "py-0.5"} flex flex-col justify-center gap-0.5 select-none transition-colors ${
          selectedTrackId === track.id
            ? "bg-[#221D14] ring-1 ring-inset ring-studio-marigold/60"
            : isAudioTrack
              ? "bg-studio-panel hover:bg-[#191D28] cursor-pointer"
              : "bg-studio-panel"
        } ${track.muted ? "opacity-60" : ""}`}
      >
        {/* Row 1: Collapse chevron + color bar + track name + compact actions */}
        <div className="flex items-center justify-between gap-1 min-w-0">
          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onChangeRowHeight(isExpanded ? COLLAPSED_TRACK_HEIGHT : isCollapsed ? EXPANDED_TRACK_HEIGHT : COLLAPSED_TRACK_HEIGHT);
              }}
              title={isCollapsed ? "Expand track height" : isExpanded ? "Collapse track to slim bar" : "Collapse track (click again to expand full)"}
              className="p-0.5 -ml-0.5 rounded text-slate-400 hover:text-studio-marigold shrink-0"
            >
              {isCollapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
            <span className="w-1 h-2.5 rounded-full shrink-0" style={{ backgroundColor: accent }} />
            <span className="text-[10px] font-medium text-slate-200 truncate leading-none" title={track.name}>
              {track.name}
            </span>
            {laneCount > 1 && (
              <span
                title={`${laneCount} stacked sub-lanes (overlapping clips auto-separated)`}
                className="text-[8px] font-mono px-1 rounded bg-studio-bg border border-studio-border text-studio-marigold shrink-0"
              >
                {laneCount}L
              </span>
            )}
          </div>
          <div className="flex items-center gap-0.5 text-slate-500 shrink-0">
            {rowHeight > defaultRowHeight + 6 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onResetRowHeight();
                }}
                title="Reset track height to default"
                className="text-[9px] font-mono px-1 rounded bg-studio-bg border border-studio-border text-studio-marigold hover:text-white"
              >
                {rowHeight}↺
              </button>
            )}
            {onAddSfxTrack && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onAddSfxTrack();
                }}
                title="Add another SFX audio row"
                className="p-0.5 rounded hover:bg-studio-bg text-slate-400 hover:text-studio-marigold transition-colors"
              >
                <Plus className="w-3 h-3" />
              </button>
            )}
            {onRemoveTrack && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemoveTrack();
                }}
                title="Remove empty extra SFX row"
                className="p-0.5 rounded hover:bg-studio-bg text-slate-500 hover:text-red-400 transition-colors"
              >
                <X className="w-3 h-3" />
              </button>
            )}
            {isAudioTrack && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleTrackMute();
                }}
                title={track.muted ? "Unmute track" : "Mute track"}
                className="p-0.5 rounded hover:bg-studio-bg transition-colors"
              >
                {track.muted ? (
                  <VolumeX className="w-3 h-3 text-red-400" />
                ) : (
                  <Volume2 className="w-3 h-3 opacity-60 hover:opacity-100 hover:text-slate-200" />
                )}
              </button>
            )}
            {track.locked && <Lock className="w-3 h-3 text-amber-400" />}
          </div>
        </div>

        {/* Row 2 (Audio tracks only — shown when expanded enough >= 40px so compact/collapsed rows stay ultra-slim) */}
        {isAudioTrack && rowHeight >= 40 && (
          <div
            className="flex items-center gap-1.5 pl-3"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <input
              type="range"
              min={-24}
              max={12}
              step={0.5}
              value={effectiveGainDb}
              disabled={Boolean(track.muted)}
              onPointerDown={() => {
                const finish = () => {
                  window.removeEventListener("pointerup", finish);
                  window.removeEventListener("pointercancel", finish);
                  const v = latestSliderGainRef.current;
                  onPreviewTrackGain(null);
                  if (Math.abs(v - (track.gainDb ?? 0)) >= 0.05) {
                    onCommitTrackGain(v);
                  }
                };
                window.addEventListener("pointerup", finish);
                window.addEventListener("pointercancel", finish);
              }}
              onChange={(e) => {
                const v = Number(e.target.value);
                latestSliderGainRef.current = v;
                onPreviewTrackGain(v);
              }}
              onKeyUp={(e) => {
                if (
                  e.key === "ArrowLeft" ||
                  e.key === "ArrowRight" ||
                  e.key === "ArrowUp" ||
                  e.key === "ArrowDown"
                ) {
                  const v = latestSliderGainRef.current;
                  onPreviewTrackGain(null);
                  if (Math.abs(v - (track.gainDb ?? 0)) >= 0.05) {
                    onCommitTrackGain(v);
                  }
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onPreviewTrackGain(null);
                if (Math.abs(track.gainDb ?? 0) >= 0.05) {
                  onCommitTrackGain(0);
                }
              }}
              title={`${track.name} master gain: ${formatGainDb(effectiveGainDb)} (drag to adjust all clips on this row · double-click to reset to 0 dB)`}
              style={{ accentColor: gainChanged ? "#FFA526" : accent }}
              className="flex-1 min-w-0 h-1 cursor-pointer bg-slate-700/80 rounded-lg disabled:opacity-35"
            />
            <button
              type="button"
              onDoubleClick={(e) => {
                e.stopPropagation();
                onPreviewTrackGain(null);
                if (Math.abs(track.gainDb ?? 0) >= 0.05) {
                  onCommitTrackGain(0);
                }
              }}
              title="Double-click to reset track gain to 0 dB"
              className={`w-[44px] text-right font-mono text-[9px] tabular-nums shrink-0 ${
                track.muted
                  ? "text-slate-600"
                  : gainChanged
                    ? "text-studio-marigold font-semibold"
                    : "text-slate-400"
              }`}
            >
              {formatGainDb(effectiveGainDb)}
            </button>
          </div>
        )}
      </div>

      {/* Track Lane — clicking empty space seeks playhead & clears selection */}
      <div
        ref={setNodeRef}
        style={{ ...rowStyle, height: `${totalRowHeight}px` }}
        onClick={(e) => {
          const frame = Math.max(0, Math.round(getValueFromScreenX(e.clientX)));
          onSeekFrame(frame);
          onSelectItem(null);
        }}
        className={`relative flex-1 bg-[#0E1015]/60 cursor-crosshair ${
          track.muted ? "opacity-55" : ""
        }`}
      >
        {/* Subtle dashed horizontal dividers between stacked sub-lanes */}
        {laneCount > 1 &&
          Array.from({ length: laneCount - 1 }, (_, i) => (
            <div
              key={`lane_div_${i}`}
              style={{ top: `${(i + 1) * rowHeight}px` }}
              className="pointer-events-none absolute left-0 right-0 border-t border-dashed border-white/10"
            />
          ))}

        {groupSubs && (
          <SubtitleGroupBars
            items={track.items}
            rowHeight={rowHeight}
            onSelect={(id, frame) => {
              onSelectItem(id);
              onSeekFrame(frame);
            }}
          />
        )}
        {!groupSubs && track.items.map((item) => {
          const asset = "assetId" in item ? assets[item.assetId] : undefined;
          const linkedA1 =
            item.type === "video" && item.linkedAudioClipId
              ? a1ItemsById.get(item.linkedAudioClipId)
              : undefined;
          const hasActiveLiveAudio = Boolean(linkedA1 && !linkedA1.muted);
          const laneIdx = laneById.get(item.id) ?? 0;
          const laneTopPx = laneIdx * rowHeight + (rowHeight <= 22 ? 1 : 2);

          return (
            <TimelineClipItem
              key={item.id}
              item={item}
              asset={asset}
              selected={selectedItemId === item.id}
              hasActiveLiveAudio={hasActiveLiveAudio}
              fps={fps}
              clipHeightPx={clipHeightPx}
              laneTopPx={laneTopPx}
              speechRanges={track.id === "A3_MUSIC" ? speechRanges : undefined}
              musicDuckUnderSpeech={track.id === "A3_MUSIC" ? musicDuckUnderSpeech : undefined}
              onPatchAudio={onPatchAudio}
              onSelect={() => onSelectItem(item.id)}
              onContextMenuItem={onContextMenuItem}
              onDoubleClick={() => {
                if (item.type === "audio") {
                  onOpenAudioTrim(item.id);
                } else {
                  onSelectItem(item.id);
                  onSeekFrame(item.startFrame);
                }
              }}
            />
          );
        })}

        {/* V1_MAIN Seam Transition Badges */}
        {v1Seams.map((seam) => {
          if (seam.frame < range.start || seam.frame > range.end) return null;
          const leftPx = valueToPixels(seam.frame - range.start);
          const isSelected = selectedSeamItemId === seam.incomingItem.id;
          const readableName = seam.type ? (TRANSITION_LABELS[seam.type] ?? seam.type) : "";
          return (
            <React.Fragment key={`seamwrap_${seam.incomingItem.id}`}>
            {seam.hasTransition && seam.durationFrames && (
              <TransitionHatch frame={seam.frame} durationFrames={seam.durationFrames} label={readableName} />
            )}
            <button
              key={`seam_${seam.incomingItem.id}`}
              onMouseEnter={(e) => {
                if (loupeTimerRef.current) window.clearTimeout(loupeTimerRef.current);
                const r = (e.currentTarget as HTMLButtonElement).getBoundingClientRect();
                setLoupe({
                  outgoing: seam.outgoingItem,
                  incoming: seam.incomingItem,
                  frame: seam.frame,
                  rect: { x: r.left + r.width / 2, y: r.top },
                });
              }}
              onMouseLeave={scheduleLoupeClose}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setLoupe({ outgoing: seam.outgoingItem, incoming: seam.incomingItem, frame: seam.frame, rect: { x: r.left + r.width / 2, y: r.top } });
                e.stopPropagation();
                if (e.altKey) {
                  openTimelineMarkup({
                    targetKind: "seam",
                    frameRange: [Math.max(0, seam.frame - 12), seam.frame + 12],
                    trackId: track.id,
                    clipId: seam.incomingItem.id,
                    sourceBeatId: seam.incomingItem.sourceBeatId,
                  });
                  return;
                }
                onSelectSeam(seam.incomingItem.id);
              }}
              style={{ left: `${leftPx}px` }}
              title={
                seam.hasTransition
                  ? `Transition: ${readableName} (click to edit)`
                  : "Add Seam Transition"
              }
              className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 z-30 h-5 px-1.5 rounded-full text-[9px] font-bold border transition-transform hover:scale-110 flex items-center gap-0.5 whitespace-nowrap ${
                seam.hasTransition
                  ? isSelected
                    ? "bg-studio-marigold text-black border-white shadow-lg"
                    : "bg-studio-marigold/90 text-black border-studio-marigold"
                  : isSelected
                    ? "bg-slate-200 text-black border-white"
                    : "bg-[#1E222B] text-slate-300 border-slate-600 hover:border-studio-marigold hover:text-studio-marigold"
              }`}
            >
              {seam.hasTransition ? (
                <>
                  <Sparkles className="w-2.5 h-2.5" />
                  <span>{seam.durationFrames}f {readableName}</span>
                </>
              ) : (
                <span>+</span>
              )}
            </button>
            </React.Fragment>
          );
        })}
        {loupe && project && (
          <SeamLoupePopover
            target={loupe}
            project={project}
            onHoverChange={(h) => {
              loupeHoverRef.current = h;
              if (!h) scheduleLoupeClose();
            }}
            onPin={() => {
              openTimelineMarkup({
                targetKind: "seam",
                frameRange: [Math.max(0, loupe.frame - 12), loupe.frame + 12],
                trackId: track.id,
                clipId: loupe.incoming.id,
                sourceBeatId: loupe.incoming.sourceBeatId,
              });
              setLoupe(null);
            }}
          />
        )}
      </div>
    </div>
  );
};

const TimelinePlayhead: React.FC = () => {
  const currentFrame = useStudioStore((s) => s.currentFrame);
  const { range, valueToPixels } = useTimelineContext();
  if (currentFrame < range.start || currentFrame > range.end) return null;
  const playheadPx = valueToPixels(currentFrame - range.start);
  return (
    <div
      style={{ left: `${SIDEBAR_WIDTH + playheadPx}px` }}
      className="pointer-events-none absolute top-0 bottom-0 w-[1.5px] bg-studio-marigold z-40"
    >
      <div className="w-2.5 h-2.5 -translate-x-[4px] -translate-y-1 bg-studio-marigold rotate-45" />
    </div>
  );
};

const OverviewPlayhead: React.FC<{ totalFrames: number }> = ({ totalFrames }) => {
  const currentFrame = useStudioStore((s) => s.currentFrame);
  const pct = Math.min(100, (currentFrame / Math.max(1, totalFrames)) * 100);
  return (
    <div
      style={{ left: `${pct}%` }}
      className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-studio-marigold"
    />
  );
};

const TimelineInner: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const selectedItemId = useStudioStore((s) => s.selectedItemId);
  const selectedTrackId = useStudioStore((s) => s.selectedTrackId);
  const selectedSeamItemId = useStudioStore((s) => s.selectedSeamItemId);
  const selectedReference = useStudioStore((s) => s.selectedReference);

  const setCurrentFrame = useStudioStore((s) => s.setCurrentFrame);
  const selectItem = useStudioStore((s) => s.selectItem);
  const selectTrack = useStudioStore((s) => s.selectTrack);
  const selectSeam = useStudioStore((s) => s.selectSeam);
  const selectPin = useStudioStore((s) => s.selectPin);
  const selectReviewNote = useStudioStore((s) => s.selectReviewNote);
  const setShowReviewDrawer = useStudioStore((s) => s.setShowReviewDrawer);
  const setLoopRange = useStudioStore((s) => s.setLoopRange);
  const setTrimDrawerItemId = useStudioStore((s) => s.setTrimDrawerItemId);
  const draftTrackGains = useStudioStore((s) => s.draftTrackGains);
  const setDraftTrackGain = useStudioStore((s) => s.setDraftTrackGain);
  const applyOps = useStudioStore((s) => s.applyOps);

  const [trackHeights, setTrackHeights] = useState<Record<string, number>>({});
  const [clipCtxMenu, setClipCtxMenu] = useState<{ x: number; y: number; item: TimelineItem } | null>(null);

  useEffect(() => {
    if (!clipCtxMenu) return;
    const close = () => setClipCtxMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", close);
    };
  }, [clipCtxMenu]);

  const sortedTracks = useMemo(() => {
    return [...(project?.tracks ?? [])].sort(
      (a, b) => (TRACK_DISPLAY_ORDER[a.id] ?? 99) - (TRACK_DISPLAY_ORDER[b.id] ?? 99)
    );
  }, [project?.tracks]);

  const handlePatchAudio = (
    itemId: string,
    patch: Record<string, unknown>,
    summary: string
  ) => {
    void applyOps([{ op: "update_item", itemId, patch }], summary);
  };

  const nextAvailableSfxId = useMemo(() => {
    const existing = new Set((project?.tracks ?? []).map((t) => t.id));
    return EXTRA_SFX_TRACK_IDS.find((id) => !existing.has(id)) ?? null;
  }, [project?.tracks]);

  const handleAddSfxTrack = () => {
    if (!nextAvailableSfxId) return;
    const sfxNum = nextAvailableSfxId.slice(1, 2);
    void applyOps(
      [
        {
          op: "add_track",
          track: {
            id: nextAvailableSfxId,
            name: `A${sfxNum} SFX ${Number(sfxNum) - 3}`,
            kind: "audio_sfx",
          },
        },
      ],
      `Added SFX row ${nextAvailableSfxId}`
    );
  };

  const { setTimelineRef, style, range, valueToPixels, getValueFromScreenX } = useTimelineContext();
  const fps = project?.meta.fps ?? 24;

  const a1ItemsById = useMemo(() => {
    const map = new Map<string, TimelineItem>();
    const a1 = project?.tracks.find((t) => t.id === "A1_LIVE");
    if (a1) {
      for (const item of a1.items) map.set(item.id, item);
    }
    return map;
  }, [project?.tracks]);

  const speechRanges = useMemo(() => {
    const ranges: Array<{ start: number; end: number }> = [];
    for (const tid of ["A1_LIVE", "A2_VO"]) {
      const tr = project?.tracks.find((t) => t.id === tid);
      if (!tr || tr.muted) continue;
      for (const it of tr.items) {
        if (it.type === "audio" && !it.muted) {
          ranges.push({ start: it.startFrame, end: it.startFrame + it.durationInFrames });
        }
      }
    }
    return ranges;
  }, [project?.tracks]);

  // Build time ruler ticks
  const ticks = useMemo(() => {
    const spanFrames = Math.max(1, range.end - range.start);
    const spanSec = spanFrames / fps;
    const stepSec = spanSec <= 15 ? 1 : spanSec <= 45 ? 2 : spanSec <= 120 ? 5 : 10;
    const stepFrames = stepSec * fps;
    const firstTick = Math.ceil(range.start / stepFrames) * stepFrames;
    const list: number[] = [];
    for (let f = firstTick; f <= range.end; f += stepFrames) {
      list.push(f);
    }
    return list;
  }, [range.start, range.end, fps]);

  const ghostPacing = project?.references.ghostPacing;
  const ghostCuts = useMemo(() => {
    if (!ghostPacing?.visible) return [];
    const cuts =
      selectedReference?.refId === ghostPacing.refId
        ? selectedReference.telemetry.cuts
        : [];
    return cuts.map((c) => ghostPacing.anchorFrame + secToFrames(c.relSec, fps));
  }, [ghostPacing, selectedReference, fps]);

  const isScrubbingRulerRef = useRef(false);

  const handleRulerSeek = (clientX: number) => {
    const frame = Math.max(0, Math.round(getValueFromScreenX(clientX)));
    setCurrentFrame(frame);
  };

  useEffect(() => {
    const onWinPointerMove = (e: PointerEvent) => {
      if (!isScrubbingRulerRef.current) return;
      handleRulerSeek(e.clientX);
    };
    const onWinPointerUp = () => {
      isScrubbingRulerRef.current = false;
    };
    window.addEventListener("pointermove", onWinPointerMove);
    window.addEventListener("pointerup", onWinPointerUp);
    window.addEventListener("pointercancel", onWinPointerUp);
    return () => {
      window.removeEventListener("pointermove", onWinPointerMove);
      window.removeEventListener("pointerup", onWinPointerUp);
      window.removeEventListener("pointercancel", onWinPointerUp);
    };
  });

  return (
    <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden relative">
      {/* Time Ruler Row */}
      <div className="sticky top-0 z-30 flex border-b border-studio-border bg-studio-panel h-7 select-none">
        <div
          style={{ width: SIDEBAR_WIDTH }}
          className="shrink-0 border-r border-studio-border px-2 flex items-center text-[10px] font-mono text-slate-400"
        >
          {fps} FPS
        </div>
        <div
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            isScrubbingRulerRef.current = true;
            handleRulerSeek(e.clientX);
          }}
          className="relative flex-1 cursor-ew-resize overflow-hidden bg-[#0D0F14]"
        >
          {ticks.map((f) => {
            const x = valueToPixels(f - range.start);
            return (
              <div
                key={f}
                style={{ left: `${x}px` }}
                className="absolute top-0 bottom-0 border-l border-studio-border/80 pl-1 flex items-center"
              >
                <span className="text-[9px] font-mono text-slate-500">
                  {formatTimecode(f, fps)}
                </span>
              </div>
            );
          })}

          {/* Ghost Pacing Ticks */}
          {ghostCuts.map((f, i) => {
            if (f < range.start || f > range.end) return null;
            const x = valueToPixels(f - range.start);
            return (
              <div
                key={`ghost_${i}`}
                style={{ left: `${x}px` }}
                title="Reference Ghost Pacing Cut"
                className="absolute top-0 bottom-0 w-[2px] bg-studio-ref/70 pointer-events-none"
              />
            );
          })}

          {/* 📌 Reference Pins */}
          {(project?.references.pins ?? []).map((pin) => {
            if (pin.frame < range.start || pin.frame > range.end) return null;
            const x = valueToPixels(pin.frame - range.start);
            return (
              <button
                key={pin.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setCurrentFrame(pin.frame);
                  selectPin(pin.id);
                }}
                style={{ left: `${x}px` }}
                title={`📌 ${pin.aspect}: ${pin.note}`}
                className="absolute top-0.5 -translate-x-1/2 z-20 px-1 rounded bg-studio-ref text-white text-[9px] font-bold flex items-center gap-0.5 hover:scale-110 transition-transform"
              >
                <Pin className="w-2.5 h-2.5" />
              </button>
            );
          })}

          {/* 🎬 Senior Editor Review Markers */}
          {(project?.editorialReview.notes ?? [])
            .filter((n) => n.status !== "dismissed")
            .map((note, idx) => {
              if (note.startFrame < range.start || note.startFrame > range.end) return null;
              const x = valueToPixels(note.startFrame - range.start);
              return (
                <button
                  key={note.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    setCurrentFrame(note.startFrame);
                    setLoopRange({
                      startFrame: note.startFrame,
                      endFrame: Math.max(note.startFrame + 12, note.endFrame),
                    });
                    selectReviewNote(note.id);
                    setShowReviewDrawer(true);
                  }}
                  style={{ left: `${x}px` }}
                  title={`🎬 #${idx + 1} ${note.headline}`}
                  className={`absolute bottom-0.5 -translate-x-1/2 z-20 px-1 rounded text-[9px] font-bold flex items-center gap-0.5 hover:scale-110 transition-transform ${
                    note.status === "applied"
                      ? "bg-emerald-500 text-black"
                      : note.severity === "high_impact"
                        ? "bg-studio-ref text-white"
                        : "bg-studio-marigold text-black"
                  }`}
                >
                  <Clapperboard className="w-2.5 h-2.5" />
                  <span>{idx + 1}</span>
                </button>
              );
            })}
        </div>
      </div>

      <StructureRibbon sidebarWidth={SIDEBAR_WIDTH} />

      {/* Tracks Container (S1 Subtitles sorted above V1 Main; compact collapsible heights) */}
      <div ref={setTimelineRef} style={style} className="relative">
        {sortedTracks.map((track) => {
          const isExtraSfx = EXTRA_SFX_TRACK_IDS.includes(track.id);
          const isAudio = track.kind.startsWith("audio_");
          const defaultH =
            track.id === "V1_MAIN"
              ? DEFAULT_V1_TRACK_HEIGHT
              : isAudio
                ? DEFAULT_AUDIO_TRACK_HEIGHT
                : DEFAULT_TRACK_HEIGHT;
          const minH = isAudio ? MIN_AUDIO_TRACK_HEIGHT : MIN_TRACK_HEIGHT;
          return (
            <TimelineTrackRow
              key={track.id}
              track={track}
              assets={project?.assets ?? {}}
              a1ItemsById={a1ItemsById}
              fps={fps}
              rowHeight={trackHeights[track.id] ?? defaultH}
              defaultRowHeight={defaultH}
              minRowHeight={minH}
              draftGainDb={draftTrackGains[track.id]}
              onChangeRowHeight={(h) =>
                setTrackHeights((prev) => ({ ...prev, [track.id]: h }))
              }
              onResetRowHeight={() =>
                setTrackHeights((prev) => {
                  const next = { ...prev };
                  delete next[track.id];
                  return next;
                })
              }
              speechRanges={speechRanges}
              musicDuckUnderSpeech={project?.audioMix.musicDuckUnderSpeech ?? 0.42}
              selectedItemId={selectedItemId}
              selectedTrackId={selectedTrackId}
              selectedSeamItemId={selectedSeamItemId}
              onPatchAudio={handlePatchAudio}
              onSelectTrack={isAudio ? () => selectTrack(track.id) : undefined}
              onToggleTrackMute={() =>
                void applyOps(
                  [
                    {
                      op: "update_track",
                      trackId: track.id,
                      patch: { muted: !track.muted },
                    },
                  ],
                  `${track.muted ? "Unmuted" : "Muted"} ${track.name}`
                )
              }
              onPreviewTrackGain={(val) => setDraftTrackGain(track.id, val)}
              onCommitTrackGain={(val) => {
                const clean = Math.abs(val) < 0.05 ? null : Math.round(val * 10) / 10;
                void applyOps(
                  [
                    {
                      op: "update_track",
                      trackId: track.id,
                      patch: { gainDb: clean },
                    },
                  ],
                  `Set ${track.name} gain to ${formatGainDb(val)}`
                );
              }}
              onAddSfxTrack={
                track.id === "A4_SFX" && nextAvailableSfxId ? handleAddSfxTrack : undefined
              }
              onRemoveTrack={
                isExtraSfx && track.items.length === 0
                  ? () =>
                      void applyOps(
                        [{ op: "remove_track", trackId: track.id }],
                        `Removed empty track ${track.name}`
                      )
                  : undefined
              }
              onSelectItem={(itemId) => {
                selectItem(itemId);
                if (itemId) {
                  const clicked = track.items.find((it) => it.id === itemId);
                  if (clicked) {
                    const curF = useStudioStore.getState().currentFrame;
                    if (curF < clicked.startFrame || curF >= clicked.startFrame + clicked.durationInFrames) {
                      setCurrentFrame(clicked.startFrame);
                    }
                  }
                }
              }}
              onSelectSeam={selectSeam}
              onSeekFrame={setCurrentFrame}
              onOpenAudioTrim={setTrimDrawerItemId}
              onContextMenuItem={(e, item) => {
                selectItem(item.id);
                setClipCtxMenu({ x: e.clientX, y: e.clientY, item });
              }}
            />
          );
        })}

        {/* Floating Right-Click Context Menu for Timeline Clips (Flag to Change / Delete) */}
        {clipCtxMenu && (
          <div
            style={{
              position: "fixed",
              left: Math.min(window.innerWidth - 210, clipCtxMenu.x),
              top: Math.min(window.innerHeight - 110, clipCtxMenu.y),
              zIndex: 80,
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-48 rounded-lg border border-studio-border bg-[#151821] shadow-2xl p-1 space-y-0.5 text-[11px]"
          >
            <button
              type="button"
              onClick={() => {
                const it = clipCtxMenu.item;
                setClipCtxMenu(null);
                void applyOps(
                  [{ op: "update_item", itemId: it.id, patch: { needsChange: !it.needsChange } }],
                  it.needsChange ? `Cleared change flag on ${it.id}` : `Flagged ${it.id} to change`
                );
              }}
              className={`w-full text-left px-2.5 py-1.5 rounded flex items-center gap-2 font-medium ${
                clipCtxMenu.item.needsChange
                  ? "text-emerald-300 hover:bg-emerald-500/15"
                  : "text-rose-300 hover:bg-rose-500/15"
              }`}
            >
              <Flag className="w-3.5 h-3.5" />
              {clipCtxMenu.item.needsChange ? "Clear Change Flag" : "Flag Clip to Change"}
            </button>
            <button
              type="button"
              onClick={() => {
                const it = clipCtxMenu.item;
                setClipCtxMenu(null);
                void applyOps(
                  [{ op: "delete_item", itemId: it.id, deleteLinkedAudio: true }],
                  `Deleted ${it.id}`
                );
                selectItem(null);
              }}
              className="w-full text-left px-2.5 py-1.5 rounded text-slate-300 hover:bg-red-500/15 hover:text-red-300 flex items-center gap-2"
            >
              <X className="w-3.5 h-3.5" />
              Delete Clip
            </button>
          </div>
        )}

        {/* Vertical Playhead Line (isolated subscriber — zero track/waveform re-renders at 30fps!) */}
        <TimelinePlayhead />
      </div>
    </div>
  );
};

export const TimelinePanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const selectedItemId = useStudioStore((s) => s.selectedItemId);
  const timelineRange = useStudioStore((s) => s.timelineRange);
  const snapEnabled = useStudioStore((s) => s.snapEnabled);

  const setTimelineRange = useStudioStore((s) => s.setTimelineRange);
  const zoomTimeline = useStudioStore((s) => s.zoomTimeline);
  const setSnapEnabled = useStudioStore((s) => s.setSnapEnabled);
  const applyOps = useStudioStore((s) => s.applyOps);
  const lockItems = useStudioStore((s) => s.lockItems);
  const currentFrame = useStudioStore((s) => s.currentFrame);
  const [markupTarget, setMarkupTarget] = useState<MarkupDraftTarget | null>(null);

  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<MarkupDraftTarget>).detail;
      if (detail) setMarkupTarget(detail);
    };
    window.addEventListener("vs-open-markup", handler);
    return () => window.removeEventListener("vs-open-markup", handler);
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    })
  );

  const totalFrames = useMemo(() => {
    const dur = getProjectDurationFrames(project);
    return Math.max(dur, timelineRange.end, 24 * 15);
  }, [project, timelineRange.end]);

  const overviewRef = useRef<HTMLDivElement | null>(null);
  const timelineSectionRef = useRef<HTMLElement | null>(null);
  const overviewDragRef = useRef<{
    startClientX: number;
    initialStartFrame: number;
    span: number;
  } | null>(null);

  const latestRangeRef = useRef(timelineRange);
  latestRangeRef.current = timelineRange;
  const latestTotalRef = useRef(totalFrames);
  latestTotalRef.current = totalFrames;

  // Smooth horizontal mouse-wheel & Shift+wheel panning + Ctrl/Cmd+wheel zooming
  useEffect(() => {
    const section = timelineSectionRef.current;
    if (!section) return;
    const onWheel = (e: WheelEvent) => {
      const curRange = latestRangeRef.current;
      const tot = latestTotalRef.current;
      const span = Math.max(24, curRange.end - curRange.start);

      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        const factor = e.deltaY > 0 ? 1.18 : 0.84;
        zoomTimeline(factor);
        return;
      }

      // Horizontal scroll wheel (deltaX) or Shift + vertical scroll wheel
      const horizDelta =
        Math.abs(e.deltaX) > 0.5
          ? e.deltaX
          : e.shiftKey && Math.abs(e.deltaY) > 0.5
            ? e.deltaY
            : 0;
      if (horizDelta !== 0) {
        e.preventDefault();
        e.stopPropagation();
        const laneWidth = Math.max(300, section.clientWidth - SIDEBAR_WIDTH);
        const deltaFrames = Math.round((horizDelta / laneWidth) * span * 0.9);
        if (deltaFrames === 0) return;
        const maxStart = Math.max(0, tot - span);
        const nextStart = Math.max(0, Math.min(maxStart, curRange.start + deltaFrames));
        setTimelineRange({ start: nextStart, end: nextStart + span });
      }
    };
    section.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => section.removeEventListener("wheel", onWheel, { capture: true });
  }, [setTimelineRange, zoomTimeline]);

  // Native-style scrollbar drag on Overview track (relative thumb grab, zero jump-to-center, window pointer capture)
  useEffect(() => {
    const onWinPointerMove = (e: PointerEvent) => {
      const drag = overviewDragRef.current;
      const el = overviewRef.current;
      if (!drag || !el) return;
      const rect = el.getBoundingClientRect();
      const tot = latestTotalRef.current;
      const deltaPx = e.clientX - drag.startClientX;
      const deltaFrames = Math.round((deltaPx / Math.max(1, rect.width)) * tot);
      const maxStart = Math.max(0, tot - drag.span);
      const nextStart = Math.max(0, Math.min(maxStart, drag.initialStartFrame + deltaFrames));
      setTimelineRange({ start: nextStart, end: nextStart + drag.span });
    };
    const onWinPointerUp = () => {
      overviewDragRef.current = null;
    };
    window.addEventListener("pointermove", onWinPointerMove);
    window.addEventListener("pointerup", onWinPointerUp);
    window.addEventListener("pointercancel", onWinPointerUp);
    return () => {
      window.removeEventListener("pointermove", onWinPointerMove);
      window.removeEventListener("pointerup", onWinPointerUp);
      window.removeEventListener("pointercancel", onWinPointerUp);
    };
  }, [setTimelineRange]);

  const handleOverviewTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = overviewRef.current;
    if (!el) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const span = timelineRange.end - timelineRange.start;
    const clickFrame = ratio * totalFrames;

    // If user clicked inside the existing thumb, grab smoothly without jumping!
    if (clickFrame >= timelineRange.start && clickFrame <= timelineRange.end) {
      overviewDragRef.current = {
        startClientX: e.clientX,
        initialStartFrame: timelineRange.start,
        span,
      };
      return;
    }

    // Clicked outside the thumb on empty track: jump viewport there once, then drag smoothly
    const maxStart = Math.max(0, totalFrames - span);
    const nextStart = Math.max(0, Math.min(maxStart, Math.round(clickFrame - span / 2)));
    setTimelineRange({ start: nextStart, end: nextStart + span });
    overviewDragRef.current = {
      startClientX: e.clientX,
      initialStartFrame: nextStart,
      span,
    };
  };

  const snapFrame = (rawFrame: number, ignoreItemId?: string): number => {
    const rounded = Math.max(0, Math.round(rawFrame));
    if (!snapEnabled || !project) return rounded;
    const threshold = Math.max(2, Math.round((timelineRange.end - timelineRange.start) * 0.01));
    const candidates: number[] = [0, useStudioStore.getState().currentFrame];
    for (const track of project.tracks) {
      for (const item of track.items) {
        if (item.id === ignoreItemId) continue;
        candidates.push(item.startFrame, item.startFrame + item.durationInFrames);
      }
    }
    let best = rounded;
    let bestDist = threshold + 1;
    for (const c of candidates) {
      const dist = Math.abs(c - rounded);
      if (dist < bestDist) {
        bestDist = dist;
        best = c;
      }
    }
    return best;
  };

  const handleDragStart = (event: DragStartEvent) => {
    const itemId = String(event.active.id);
    void lockItems([itemId], 4000);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    if (!project) return;
    const itemId = String(event.active.id);
    const item = project.tracks.flatMap((t) => t.items).find((i) => i.id === itemId);
    if (!item) return;

    const updatedSpan = event.active.data.current.getSpanFromDragEvent?.(event);
    if (!updatedSpan) return;

    const snappedStart = snapFrame(updatedSpan.start, itemId);
    const rawDestTrackId = event.over?.id ? (String(event.over.id) as TrackId) : undefined;
    let destTrackId = rawDestTrackId;
    if (destTrackId && destTrackId !== item.trackId) {
      const destTrack = project.tracks.find((t) => t.id === destTrackId);
      const compatible =
        destTrack &&
        ((item.type === "audio" && destTrack.kind.startsWith("audio_")) ||
          ((item.type === "video" || item.type === "photo") &&
            (destTrack.id === "V1_MAIN" || destTrack.id === "V2_OVERLAY")) ||
          (item.type === "subtitle_phrase" && destTrack.id === "S1_SUBS") ||
          ((item.type === "depth_title" || item.type === "graphic") &&
            (destTrack.id === "V3_TITLES" || destTrack.id === "V2_OVERLAY")));
      if (!compatible) {
        destTrackId = item.trackId;
      }
    }

    // Guard: ignore no-op drags
    if (snappedStart === item.startFrame && (!destTrackId || destTrackId === item.trackId)) {
      return;
    }

    void applyOps(
      [
        {
          op: "move_item",
          itemId,
          startFrame: snappedStart,
          ...(destTrackId ? { trackId: destTrackId } : {}),
          moveLinkedAudio: true,
        },
      ],
      `Moved ${itemId} to f${snappedStart}`
    );
  };

  const handleResizeStart = (event: ResizeStartEvent) => {
    const itemId = String(event.active.id);
    void lockItems([itemId], 4000);
  };

  const handleResizeEnd = (event: ResizeEndEvent) => {
    if (!project) return;
    const itemId = String(event.active.id);
    const updatedSpan = event.active.data.current.getSpanFromResizeEvent?.(event);
    if (!updatedSpan) return;

    const item = project.tracks.flatMap((t) => t.items).find((i) => i.id === itemId);
    if (!item) return;

    const newStart = event.direction === "start" ? snapFrame(updatedSpan.start, itemId) : item.startFrame;
    const newEnd = event.direction === "end" ? snapFrame(updatedSpan.end, itemId) : item.startFrame + item.durationInFrames;
    const newDur = Math.max(1, newEnd - newStart);
    const deltaStart = newStart - item.startFrame;

    if (newStart === item.startFrame && newDur === item.durationInFrames) {
      return;
    }

    const trimOp: {
      op: "trim_item";
      itemId: string;
      startFrame: number;
      durationInFrames: number;
      trimBeforeFrames?: number;
      trimLinkedAudio: boolean;
    } = {
      op: "trim_item",
      itemId,
      startFrame: newStart,
      durationInFrames: newDur,
      trimLinkedAudio: true,
    };

    if (item.type === "video" || item.type === "audio") {
      trimOp.trimBeforeFrames = Math.max(0, item.trimBeforeFrames + deltaStart);
    }

    void applyOps([trimOp], `Trimmed ${itemId} (${newDur}f)`);
  };

  const handleBladeSplit = () => {
    if (!project || !selectedItemId) return;
    const frameNow = useStudioStore.getState().currentFrame;
    void applyOps(
      [
        {
          op: "split_item",
          itemId: selectedItemId,
          splitFrame: frameNow,
          splitLinkedAudio: true,
        },
      ],
      `Split ${selectedItemId} at f${frameNow}`
    );
  };

  const handleToggleLink = () => {
    if (!project || !selectedItemId) return;
    const item = project.tracks.flatMap((t) => t.items).find((i) => i.id === selectedItemId);
    if (!item || item.type !== "video") return;
    void applyOps(
      [{ op: "unlink_audio", videoClipId: item.id, relinkAudioClipId: null }],
      `Unlinked audio on ${item.id}`
    );
  };

  const handleFitTimeline = () => {
    const dur = getProjectDurationFrames(project);
    setTimelineRange({ start: 0, end: Math.max(dur + 48, 24 * 20) });
  };

  const nextToolbarSfxId = useMemo(() => {
    const existing = new Set((project?.tracks ?? []).map((t) => t.id));
    return EXTRA_SFX_TRACK_IDS.find((id) => !existing.has(id)) ?? null;
  }, [project?.tracks]);

  const handleAddSfxRowFromToolbar = () => {
    if (!nextToolbarSfxId) return;
    const sfxNum = nextToolbarSfxId.slice(1, 2);
    void applyOps(
      [
        {
          op: "add_track",
          track: {
            id: nextToolbarSfxId,
            name: `A${sfxNum} SFX ${Number(sfxNum) - 3}`,
            kind: "audio_sfx",
          },
        },
      ],
      `Added SFX row ${nextToolbarSfxId}`
    );
  };

  const ghostVisible = Boolean(project?.references.ghostPacing?.visible);
  const viewLeftPct = Math.min(100, (timelineRange.start / Math.max(1, totalFrames)) * 100);
  const viewWidthPct = Math.max(
    4,
    Math.min(100 - viewLeftPct, ((timelineRange.end - timelineRange.start) / Math.max(1, totalFrames)) * 100)
  );

  return (
    <section
      ref={timelineSectionRef}
      className="h-[332px] shrink-0 bg-studio-bg border-t border-studio-border flex flex-col overflow-hidden"
    >
      {/* Timeline Toolbar */}
      <div className="h-8 shrink-0 bg-studio-panel border-b border-studio-border px-3 flex items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-1.5">
          <button
            onClick={handleBladeSplit}
            disabled={!selectedItemId}
            title="Blade / Split selected clip at playhead (B)"
            className="text-[11px] px-2 py-0.5 rounded bg-studio-bg border border-studio-border text-slate-300 hover:text-white disabled:opacity-40 flex items-center gap-1"
          >
            <Scissors className="w-3 h-3" /> Split (B)
          </button>
          <button
            onClick={handleToggleLink}
            disabled={!selectedItemId}
            title="Separate V1 Video & A1 Live Audio for J/L cut (U)"
            className="text-[11px] px-2 py-0.5 rounded bg-studio-bg border border-studio-border text-slate-300 hover:text-white disabled:opacity-40 flex items-center gap-1"
          >
            <Unlink2 className="w-3 h-3" /> J/L Unlink (U)
          </button>
          <button
            onClick={() => setSnapEnabled(!snapEnabled)}
            title="Toggle Magnetic Snapping"
            className={`text-[11px] px-2 py-0.5 rounded border flex items-center gap-1 ${
              snapEnabled
                ? "bg-studio-marigold/20 border-studio-marigold text-studio-marigold"
                : "bg-studio-bg border-studio-border text-slate-400"
            }`}
          >
            <Magnet className="w-3 h-3" /> Snap
          </button>
          <button
            onClick={handleAddSfxRowFromToolbar}
            disabled={!nextToolbarSfxId}
            title={
              nextToolbarSfxId
                ? `Add dedicated SFX audio track (${nextToolbarSfxId})`
                : "Maximum 5 SFX rows reached (overlapping clips also auto-stack into sub-lanes)"
            }
            className="text-[11px] px-2 py-0.5 rounded bg-studio-bg border border-studio-border text-slate-300 hover:text-studio-marigold hover:border-studio-marigold/60 disabled:opacity-40 flex items-center gap-1"
          >
            <Plus className="w-3 h-3" /> SFX Row
          </button>
          <button
            onClick={() => {
              const fpsVal = project?.meta.fps ?? 24;
              setMarkupTarget({
                targetKind: "range",
                frameRange: [currentFrame, currentFrame + fpsVal * 2],
              });
            }}
            title="Add Timeline Markup at playhead (or Option+Click any clip/seam)"
            className="text-[11px] px-2 py-0.5 rounded bg-studio-bg border border-studio-border text-slate-300 hover:text-studio-marigold hover:border-studio-marigold/60 flex items-center gap-1"
          >
            <MessageSquarePlus className="w-3 h-3" /> Markup
          </button>
          {ghostVisible && (
            <span className="text-[10px] px-2 py-0.5 rounded bg-studio-ref/20 text-studio-ref border border-studio-ref/40 flex items-center gap-1">
              <Activity className="w-3 h-3" /> Ghost Pacing Active
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-[10px] text-slate-500 hidden md:inline">
            Click clip to inspect · Double-click audio track to trim waveform
          </span>
          <button
            onClick={handleFitTimeline}
            className="text-[10px] px-2 py-0.5 rounded bg-studio-bg border border-studio-border text-slate-300 hover:text-white"
          >
            Fit All
          </button>
          <button
            onClick={() => zoomTimeline(1.35)}
            title="Zoom Out (Cmd+-)"
            className="p-1 rounded bg-studio-bg border border-studio-border text-slate-300 hover:text-white"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => zoomTimeline(0.74)}
            title="Zoom In (Cmd+=)"
            className="p-1 rounded bg-studio-bg border border-studio-border text-slate-300 hover:text-white"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Horizontal Timeline Overview / Scrollbar */}
      <div className="h-5 shrink-0 bg-[#0D0F14] border-b border-studio-border flex items-center select-none">
        <div
          style={{ width: SIDEBAR_WIDTH }}
          className="shrink-0 h-full border-r border-studio-border px-2 flex items-center text-[9px] font-mono text-slate-500"
        >
          OVERVIEW
        </div>
        <div
          ref={overviewRef}
          onPointerDown={handleOverviewTrackPointerDown}
          className="relative flex-1 h-full cursor-pointer overflow-hidden"
        >
          {/* Draggable Viewport Thumb (relative grab, zero center-jump) */}
          <div
            style={{ left: `${viewLeftPct}%`, width: `${viewWidthPct}%` }}
            className="absolute top-0.5 bottom-0.5 rounded-sm bg-slate-500/45 border border-slate-300/60 hover:bg-slate-400/55 cursor-grab active:cursor-grabbing transition-colors"
          />
          {/* Playhead Tick (isolated subscriber, never grabs pointer or re-renders tracks) */}
          <OverviewPlayhead totalFrames={totalFrames} />
        </div>
      </div>

      {/* dnd-timeline Context */}
      <TimelineContext
        range={timelineRange}
        onRangeChanged={setTimelineRange}
        sensors={sensors}
        usePanStrategy={useWheelStrategy}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onResizeStart={handleResizeStart}
        onResizeEnd={handleResizeEnd}
        sidebarWidth={SIDEBAR_WIDTH}
        resizeHandleWidth={8}
      >
        <TimelineInner />
      </TimelineContext>
      {markupTarget && project && (
        <TimelineMarkupPopover
          projectId={project.projectId}
          fps={project.meta.fps}
          target={markupTarget}
          onClose={() => setMarkupTarget(null)}
        />
      )}
    </section>
  );
};
