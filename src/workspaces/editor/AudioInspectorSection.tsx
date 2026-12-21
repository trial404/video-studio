import React, { useRef, useState } from "react";
import {
  AudioWaveform,
  Sliders,
  Sparkles,
  Trash2,
  Wand2,
  RotateCcw,
  Layers,
  Volume2,
} from "lucide-react";
import type {
  AudioClipItem,
  AudioFxConfig,
  ProjectDocument,
  StudioOp,
  Track,
} from "@shared/schema";
import {
  AUDIO_FX_PRESETS,
  DEFAULT_AUDIO_FX,
  getTargetLufsForTrackKind,
  hasActiveAudioFx,
} from "@shared/audioFx";
import { useStudioStore } from "../../state/useStudioStore";

function formatDb(v: number): string {
  const r = Math.round(v * 10) / 10;
  if (Math.abs(r) < 0.05) return "0.0 dB";
  return `${r > 0 ? "+" : ""}${r.toFixed(1)} dB`;
}

function lufsBarPct(lufs: number): number {
  // Map -48 LUFS .. -6 LUFS -> 0..100%
  return Math.max(0, Math.min(100, ((lufs - -48) / (-6 - -48)) * 100));
}

export const AudioInspectorSection: React.FC<{
  project: ProjectDocument;
  clip?: AudioClipItem;
  track: Track;
  onDeleteClip?: () => void;
}> = ({ project, clip, track, onDeleteClip }) => {
  const audioLufsByAssetId = useStudioStore((s) => s.audioLufsByAssetId);
  const draftAudioFx = useStudioStore((s) => s.draftAudioFx);
  const draftTrackGains = useStudioStore((s) => s.draftTrackGains);
  const setDraftAudioFx = useStudioStore((s) => s.setDraftAudioFx);
  const setDraftTrackGain = useStudioStore((s) => s.setDraftTrackGain);
  const setTrimDrawerItemId = useStudioStore((s) => s.setTrimDrawerItemId);
  const selectItem = useStudioStore((s) => s.selectItem);
  const selectTrack = useStudioStore((s) => s.selectTrack);
  const applyOps = useStudioStore((s) => s.applyOps);
  const runJob = useStudioStore((s) => s.runJob);

  const [scope, setScope] = useState<"clip" | "track">(clip ? "clip" : "track");
  const effectiveScope: "clip" | "track" = clip ? scope : "track";

  const [isolating, setIsolating] = useState(false);

  const audioItemsOnTrack = track.items.filter(
    (it): it is AudioClipItem => it.type === "audio" && !it.muted
  );
  const targetSpec = getTargetLufsForTrackKind(track.kind);

  const fxKey =
    effectiveScope === "track" ? `track:${track.id}` : `item:${clip!.id}`;
  const committedFx: AudioFxConfig = {
    ...DEFAULT_AUDIO_FX,
    ...(effectiveScope === "track" ? track.audioFx ?? {} : clip?.audioFx ?? {}),
  };
  const liveFx: AudioFxConfig = draftAudioFx[fxKey] ?? committedFx;
  const latestFxRef = useRef<AudioFxConfig>(liveFx);
  latestFxRef.current = liveFx;

  const trackGainDb = draftTrackGains[track.id] ?? track.gainDb ?? 0;
  const latestTrackGainRef = useRef<number>(trackGainDb);
  latestTrackGainRef.current = trackGainDb;

  const commitFx = (nextFx: AudioFxConfig, label?: string) => {
    setDraftAudioFx(fxKey, null);
    const active = hasActiveAudioFx(nextFx);
    if (effectiveScope === "track") {
      void applyOps(
        [
          {
            op: "update_track",
            trackId: track.id,
            patch: { audioFx: active ? nextFx : null },
          },
        ],
        label ?? `Updated ${track.name} tone EQ`
      );
    } else if (clip) {
      void applyOps(
        [
          {
            op: "update_item",
            itemId: clip.id,
            patch: { audioFx: active ? nextFx : undefined },
          },
        ],
        label ?? `Updated clip tone EQ`
      );
    }
  };

  const previewFxPatch = (patch: Partial<AudioFxConfig>) => {
    const next: AudioFxConfig = { ...latestFxRef.current, ...patch };
    latestFxRef.current = next;
    setDraftAudioFx(fxKey, next);
  };

  const bindFxSliderPointerDown = (label: string) => () => {
    const finish = () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      commitFx(latestFxRef.current, label);
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const applyPreset = (presetId: string) => {
    const found = AUDIO_FX_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    commitFx(
      { ...found.fx },
      `Applied "${found.label}" preset to ${effectiveScope === "track" ? track.name : clip?.label || "clip"}`
    );
  };

  // Grounded LUFS computation
  const clipAsset = clip ? project.assets[clip.assetId] : undefined;
  const clipLufsInfo = clip ? audioLufsByAssetId[clip.assetId] : undefined;
  const clipSourceLufs = clipLufsInfo?.sourceLufs ?? clipAsset?.cache?.sourceLufs;
  const clipEffectiveLufs =
    clip && clipSourceLufs !== undefined
      ? Math.round((clipSourceLufs + clip.gainDb + trackGainDb) * 10) / 10
      : undefined;

  const trackMeasuredClips = audioItemsOnTrack
    .map((it) => {
      const info = audioLufsByAssetId[it.assetId];
      const src = info?.sourceLufs ?? project.assets[it.assetId]?.cache?.sourceLufs;
      if (src === undefined) return null;
      return {
        item: it,
        sourceLufs: src,
        effectiveLufs: Math.round((src + it.gainDb + trackGainDb) * 10) / 10,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const avgTrackEffectiveLufs =
    trackMeasuredClips.length > 0
      ? Math.round(
          (trackMeasuredClips.reduce((s, c) => s + c.effectiveLufs, 0) /
            trackMeasuredClips.length) *
            10
        ) / 10
      : undefined;

  const shownEffectiveLufs =
    effectiveScope === "track" ? avgTrackEffectiveLufs : clipEffectiveLufs;
  const shownSourceLufs =
    effectiveScope === "track"
      ? trackMeasuredClips.length > 0
        ? Math.round(
            (trackMeasuredClips.reduce((s, c) => s + c.sourceLufs, 0) /
              trackMeasuredClips.length) *
              10
          ) / 10
        : undefined
      : clipSourceLufs;

  const lufsInTarget =
    shownEffectiveLufs !== undefined &&
    shownEffectiveLufs >= targetSpec.minLufs &&
    shownEffectiveLufs <= targetSpec.maxLufs;

  const handleAutoLevel = () => {
    if (effectiveScope === "clip" && clip && clipSourceLufs !== undefined) {
      const neededClipGain = Math.max(
        -30,
        Math.min(12, Math.round((targetSpec.targetLufs - clipSourceLufs - trackGainDb) * 2) / 2)
      );
      void applyOps(
        [{ op: "update_item", itemId: clip.id, patch: { gainDb: neededClipGain } }],
        `Auto-leveled clip to ${targetSpec.targetLufs} LUFS (${formatDb(neededClipGain)})`
      );
      return;
    }
    if (effectiveScope === "track" && trackMeasuredClips.length > 0) {
      const ops: StudioOp[] = [
        { op: "update_track", trackId: track.id, patch: { gainDb: null } },
        ...trackMeasuredClips.map(({ item, sourceLufs }): StudioOp => {
          const needed = Math.max(
            -30,
            Math.min(12, Math.round((targetSpec.targetLufs - sourceLufs) * 2) / 2)
          );
          return { op: "update_item", itemId: item.id, patch: { gainDb: needed } };
        }),
      ];
      void applyOps(
        ops,
        `Auto-leveled all ${trackMeasuredClips.length} clips on ${track.name} to ${targetSpec.targetLufs} LUFS`
      );
    }
  };

  // Voice isolation status & action
  const targetAssetIds =
    effectiveScope === "track"
      ? Array.from(new Set(audioItemsOnTrack.map((i) => i.assetId)))
      : clip
        ? [clip.assetId]
        : [];
  const hasIsolatedStem =
    effectiveScope === "clip"
      ? Boolean(clipAsset?.cache?.cleanedStemWav)
      : targetAssetIds.length > 0 &&
        targetAssetIds.every((aid) => Boolean(project.assets[aid]?.cache?.cleanedStemWav));
  const isBypassed =
    effectiveScope === "clip"
      ? Boolean(clip?.bypassCleanedStem)
      : audioItemsOnTrack.length > 0 && audioItemsOnTrack.every((i) => Boolean(i.bypassCleanedStem));

  const handleIsolateVoice = async () => {
    if (targetAssetIds.length === 0) return;
    setIsolating(true);
    await runJob("isolate-voice", {
      assetIds: targetAssetIds,
      strength: 0.72,
    });
    setIsolating(false);
  };

  const handleToggleBypassIsolation = (bypass: boolean) => {
    if (effectiveScope === "clip" && clip) {
      void applyOps(
        [{ op: "update_item", itemId: clip.id, patch: { bypassCleanedStem: bypass } }],
        bypass ? "Switched clip to Raw audio" : "Switched clip to Isolated voice"
      );
    } else if (audioItemsOnTrack.length > 0) {
      void applyOps(
        audioItemsOnTrack.map((it) => ({
          op: "update_item",
          itemId: it.id,
          patch: { bypassCleanedStem: bypass },
        })),
        bypass ? `Switched ${track.name} to Raw audio` : `Switched ${track.name} to Isolated voice`
      );
    }
  };

  const isVoiceTrack = track.kind === "audio_vo" || track.kind === "audio_live";
  const trackHasMasterFx = hasActiveAudioFx(track.audioFx);

  return (
    <aside className="w-[340px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col h-full overflow-y-auto text-xs">
      {/* Header */}
      <div className="px-3 py-2.5 border-b border-studio-border flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-studio-live truncate flex items-center gap-1.5">
            {effectiveScope === "track" ? (
              <>
                <Layers className="w-3.5 h-3.5 text-studio-marigold shrink-0" />
                <span className="text-studio-marigold truncate">
                  {track.name} · Track Master
                </span>
              </>
            ) : (
              <>
                <Volume2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {clip?.label || clipAsset?.filename || clip?.assetId}
                </span>
              </>
            )}
          </div>
        </div>
        {effectiveScope === "clip" && onDeleteClip && (
          <button
            onClick={onDeleteClip}
            title="Delete audio clip"
            className="text-slate-400 hover:text-red-400 shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="p-3 space-y-3.5">
        {/* Scope Switcher: This Clip vs All Clips on Track Master */}
        {clip ? (
          <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-studio-bg border border-studio-border text-[10px]">
            <button
              type="button"
              onClick={() => setScope("clip")}
              className={`py-1 px-2 rounded font-medium transition-colors truncate ${
                effectiveScope === "clip"
                  ? "bg-[#232836] text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              This Clip
            </button>
            <button
              type="button"
              onClick={() => setScope("track")}
              className={`py-1 px-2 rounded font-medium transition-colors truncate ${
                effectiveScope === "track"
                  ? "bg-studio-marigold text-black font-semibold shadow-sm"
                  : "text-slate-400 hover:text-studio-marigold"
              }`}
            >
              All {track.name.replace(/^A\d+\s+/, "")} ({audioItemsOnTrack.length})
            </button>
          </div>
        ) : (
          <div className="rounded bg-studio-marigold/10 border border-studio-marigold/35 px-2.5 py-1.5 text-[10px] text-amber-100 flex items-center justify-between gap-2">
            <span>
              Editing master for all <b>{audioItemsOnTrack.length}</b> clip
              {audioItemsOnTrack.length === 1 ? "" : "s"} on {track.name}.
            </span>
            {audioItemsOnTrack[0] && (
              <button
                type="button"
                onClick={() => selectItem(audioItemsOnTrack[0].id)}
                className="text-studio-marigold underline shrink-0"
              >
                Pick 1
              </button>
            )}
          </div>
        )}

        {/* Grounded LUFS Loudness Anchor & Auto-Level */}
        <div className="rounded-md bg-[#0E1118] border border-studio-border/90 p-2.5 space-y-2">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-slate-400 font-medium">Real Loudness (LUFS)</span>
            <span className="font-mono text-slate-400">{targetSpec.label}</span>
          </div>

          {shownEffectiveLufs !== undefined ? (
            <>
              <div className="flex items-baseline justify-between font-mono">
                <span className="text-[10px] text-slate-500">
                  Source {shownSourceLufs?.toFixed(1)} LUFS
                </span>
                <span
                  className={`text-xs font-bold ${
                    lufsInTarget
                      ? "text-emerald-400"
                      : shownEffectiveLufs > targetSpec.maxLufs
                        ? "text-red-400"
                        : "text-amber-300"
                  }`}
                >
                  Now {shownEffectiveLufs.toFixed(1)} LUFS
                </span>
              </div>

              {/* Target Zone Bar (-48 to -6 LUFS) */}
              <div className="relative h-2 bg-studio-bg rounded-full overflow-hidden border border-studio-border/60">
                <div
                  style={{
                    left: `${lufsBarPct(targetSpec.minLufs)}%`,
                    width: `${Math.max(4, lufsBarPct(targetSpec.maxLufs) - lufsBarPct(targetSpec.minLufs))}%`,
                  }}
                  title={`Target zone: ${targetSpec.minLufs} to ${targetSpec.maxLufs} LUFS`}
                  className="absolute top-0 bottom-0 bg-emerald-500/25 border-x border-emerald-400/50"
                />
                <div
                  style={{ width: `${lufsBarPct(shownEffectiveLufs)}%` }}
                  className={`h-full transition-all ${
                    lufsInTarget
                      ? "bg-emerald-400"
                      : shownEffectiveLufs > targetSpec.maxLufs
                        ? "bg-red-400"
                        : "bg-studio-marigold"
                  }`}
                />
              </div>

              <button
                type="button"
                onClick={handleAutoLevel}
                className="w-full py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-[10px] font-semibold flex items-center justify-center gap-1"
              >
                <Wand2 className="w-3 h-3" />
                {effectiveScope === "track"
                  ? `Auto-Level All ${trackMeasuredClips.length} Clips to ${targetSpec.targetLufs} LUFS`
                  : `Auto-Level to ${targetSpec.targetLufs} LUFS`}
              </button>
            </>
          ) : (
            <div className="text-[10px] text-slate-500 font-mono">
              Measuring acoustic loudness…
            </div>
          )}
        </div>

        {/* Gain Control */}
        {effectiveScope === "track" ? (
          <div>
            <div className="flex justify-between text-[11px] text-slate-400 mb-1">
              <span>Track Master Gain</span>
              <button
                type="button"
                onDoubleClick={() =>
                  void applyOps(
                    [{ op: "update_track", trackId: track.id, patch: { gainDb: null } }],
                    `Reset ${track.name} gain to 0 dB`
                  )
                }
                title="Double-click to reset to 0 dB"
                className="font-mono text-studio-marigold"
              >
                {formatDb(trackGainDb)}
              </button>
            </div>
            <input
              type="range"
              min={-24}
              max={12}
              step={0.5}
              value={trackGainDb}
              onPointerDown={() => {
                const finish = () => {
                  window.removeEventListener("pointerup", finish);
                  window.removeEventListener("pointercancel", finish);
                  const v = latestTrackGainRef.current;
                  setDraftTrackGain(track.id, null);
                  if (Math.abs(v - (track.gainDb ?? 0)) >= 0.05) {
                    const clean = Math.abs(v) < 0.05 ? null : Math.round(v * 10) / 10;
                    void applyOps(
                      [{ op: "update_track", trackId: track.id, patch: { gainDb: clean } }],
                      `Set ${track.name} gain to ${formatDb(v)}`
                    );
                  }
                };
                window.addEventListener("pointerup", finish);
                window.addEventListener("pointercancel", finish);
              }}
              onChange={(e) => {
                const v = Number(e.target.value);
                latestTrackGainRef.current = v;
                setDraftTrackGain(track.id, v);
              }}
              className="w-full accent-studio-marigold"
            />
          </div>
        ) : (
          clip && (
            <>
              <div>
                <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                  <span>Clip Gain</span>
                  <span className="font-mono text-slate-200">{formatDb(clip.gainDb)}</span>
                </div>
                <input
                  type="range"
                  min={-30}
                  max={12}
                  step={0.5}
                  value={clip.gainDb}
                  onChange={(e) =>
                    void applyOps([
                      { op: "update_item", itemId: clip.id, patch: { gainDb: Number(e.target.value) } },
                    ])
                  }
                  className="w-full accent-studio-live"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label>
                  <span className="text-[10px] text-slate-400">Fade In (f)</span>
                  <input
                    type="number"
                    min={0}
                    value={clip.fadeInFrames}
                    onChange={(e) =>
                      void applyOps([
                        {
                          op: "update_item",
                          itemId: clip.id,
                          patch: { fadeInFrames: Math.max(0, Number(e.target.value)) },
                        },
                      ])
                    }
                    className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono"
                  />
                </label>
                <label>
                  <span className="text-[10px] text-slate-400">Fade Out (f)</span>
                  <input
                    type="number"
                    min={0}
                    value={clip.fadeOutFrames}
                    onChange={(e) =>
                      void applyOps([
                        {
                          op: "update_item",
                          itemId: clip.id,
                          patch: { fadeOutFrames: Math.max(0, Number(e.target.value)) },
                        },
                      ])
                    }
                    className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono"
                  />
                </label>
              </div>
            </>
          )
        )}

        {/* Voice & Tone EQ Shaper + Pro Presets */}
        <div className="pt-2.5 border-t border-studio-border space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1">
              <Sliders className="w-3 h-3 text-studio-marigold" />
              Voice & Tone EQ ({effectiveScope === "track" ? "All Track" : "Clip"})
            </span>
            {hasActiveAudioFx(liveFx) && (
              <button
                type="button"
                onClick={() =>
                  commitFx({ ...DEFAULT_AUDIO_FX }, `Reset EQ on ${effectiveScope === "track" ? track.name : "clip"}`)
                }
                className="text-[9px] text-slate-400 hover:text-studio-marigold flex items-center gap-0.5"
              >
                <RotateCcw className="w-2.5 h-2.5" /> Reset
              </button>
            )}
          </div>

          {effectiveScope === "clip" && trackHasMasterFx && (
            <button
              type="button"
              onClick={() => setScope("track")}
              className="w-full text-left rounded bg-studio-marigold/10 border border-studio-marigold/30 px-2 py-1 text-[10px] text-amber-200 hover:bg-studio-marigold/15"
            >
              Inheriting <b>{track.audioFx?.preset || "Custom EQ"}</b> from {track.name} master (+ clip tweaks below)
            </button>
          )}

          {/* 5 Standard Mixer Presets */}
          <div className="flex flex-wrap gap-1">
            {AUDIO_FX_PRESETS.map((p) => {
              const active = liveFx.preset === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyPreset(p.id)}
                  title={p.shortDesc}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium border transition-colors ${
                    active
                      ? "bg-studio-marigold text-black border-studio-marigold font-semibold"
                      : "bg-studio-bg text-slate-300 border-studio-border hover:border-studio-marigold/60"
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          {/* 5 Human-Labeled Live EQ Sliders */}
          <div className="space-y-2">
            <div>
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>Low Cut (Rumble / Wind)</span>
                <span className="font-mono text-slate-200">
                  {liveFx.lowCutHz >= 20 ? `${Math.round(liveFx.lowCutHz)} Hz` : "Off"}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={180}
                step={5}
                value={liveFx.lowCutHz}
                onPointerDown={bindFxSliderPointerDown("Adjusted Low Cut filter")}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  previewFxPatch({ preset: undefined, lowCutHz: v < 20 ? 0 : v });
                }}
                className="w-full h-1 accent-studio-marigold"
              />
            </div>

            <div>
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>Depth / Warmth (135 Hz)</span>
                <span className="font-mono text-slate-200">{formatDb(liveFx.warmthDb)}</span>
              </div>
              <input
                type="range"
                min={-6}
                max={6}
                step={0.5}
                value={liveFx.warmthDb}
                onPointerDown={bindFxSliderPointerDown("Adjusted Depth / Warmth EQ")}
                onChange={(e) => previewFxPatch({ preset: undefined, warmthDb: Number(e.target.value) })}
                className="w-full h-1 accent-studio-marigold"
              />
            </div>

            <div>
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>De-Mud / Room Boxiness (280 Hz)</span>
                <span className="font-mono text-slate-200">{formatDb(liveFx.deMudDb)}</span>
              </div>
              <input
                type="range"
                min={-6}
                max={3}
                step={0.5}
                value={liveFx.deMudDb}
                onPointerDown={bindFxSliderPointerDown("Adjusted De-Mud EQ")}
                onChange={(e) => previewFxPatch({ preset: undefined, deMudDb: Number(e.target.value) })}
                className="w-full h-1 accent-studio-marigold"
              />
            </div>

            <div>
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>Clarity / Presence (3.2 kHz)</span>
                <span className="font-mono text-slate-200">{formatDb(liveFx.clarityDb)}</span>
              </div>
              <input
                type="range"
                min={-4}
                max={6}
                step={0.5}
                value={liveFx.clarityDb}
                onPointerDown={bindFxSliderPointerDown("Adjusted Clarity / Presence EQ")}
                onChange={(e) => previewFxPatch({ preset: undefined, clarityDb: Number(e.target.value) })}
                className="w-full h-1 accent-studio-marigold"
              />
            </div>

            <div>
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>Air / Crispness (9 kHz)</span>
                <span className="font-mono text-slate-200">{formatDb(liveFx.airDb)}</span>
              </div>
              <input
                type="range"
                min={-4}
                max={4}
                step={0.5}
                value={liveFx.airDb}
                onPointerDown={bindFxSliderPointerDown("Adjusted Air EQ")}
                onChange={(e) => previewFxPatch({ preset: undefined, airDb: Number(e.target.value) })}
                className="w-full h-1 accent-studio-marigold"
              />
            </div>
          </div>

          {/* Evenness (Compression) & De-Ess */}
          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="flex-1">
              <div className="text-[10px] text-slate-400 mb-1">Evenness (Compressor)</div>
              <div className="grid grid-cols-3 gap-1 bg-studio-bg p-0.5 rounded border border-studio-border text-[10px]">
                {(["off", "light", "broadcast"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() =>
                      commitFx(
                        { ...liveFx, preset: undefined, compression: mode },
                        `Set compression to ${mode}`
                      )
                    }
                    className={`py-0.5 rounded capitalize ${
                      liveFx.compression === mode
                        ? "bg-studio-marigold text-black font-semibold"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400 mb-1">Sibilance</div>
              <button
                type="button"
                onClick={() =>
                  commitFx(
                    { ...liveFx, preset: undefined, deEss: !liveFx.deEss },
                    `${liveFx.deEss ? "Disabled" : "Enabled"} De-Esser`
                  )
                }
                className={`px-2.5 py-1 rounded border text-[10px] font-medium ${
                  liveFx.deEss
                    ? "bg-studio-marigold/20 border-studio-marigold text-studio-marigold"
                    : "bg-studio-bg border-studio-border text-slate-400 hover:text-white"
                }`}
              >
                De-Ess {liveFx.deEss ? "ON" : "Off"}
              </button>
            </div>
          </div>
        </div>

        {/* Voice Isolation (Clean 48 kHz Denoise + Instant Raw/Isolated A/B) */}
        {isVoiceTrack && (
          <div className="pt-2.5 border-t border-studio-border space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1">
                <Sparkles className="w-3 h-3 text-emerald-400" /> Voice Isolation
              </span>
              {hasIsolatedStem && (
                <div className="flex items-center rounded bg-studio-bg border border-studio-border p-0.5 text-[9px]">
                  <button
                    type="button"
                    onClick={() => handleToggleBypassIsolation(false)}
                    className={`px-1.5 py-0.5 rounded ${
                      !isBypassed ? "bg-emerald-500 text-black font-semibold" : "text-slate-400"
                    }`}
                  >
                    Isolated
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleBypassIsolation(true)}
                    className={`px-1.5 py-0.5 rounded ${
                      isBypassed ? "bg-slate-600 text-white font-semibold" : "text-slate-400"
                    }`}
                  >
                    Raw
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              disabled={isolating || targetAssetIds.length === 0}
              onClick={() => void handleIsolateVoice()}
              className="w-full py-1.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 font-medium flex items-center justify-center gap-1.5 disabled:opacity-40"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {isolating
                ? "Isolating voice…"
                : hasIsolatedStem
                  ? effectiveScope === "track"
                    ? `Re-Isolate All ${targetAssetIds.length} Voice Stems`
                    : "Re-Isolate Voice (48 kHz)"
                  : effectiveScope === "track"
                    ? `Isolate All ${targetAssetIds.length} Voice Stems`
                    : "Isolate Voice (Remove Room / Wind)"}
            </button>
          </div>
        )}

        {/* Clip-Specific Waveform, Transcription & Beat Grid Tools */}
        {effectiveScope === "clip" && clip && (
          <div className="space-y-1.5 pt-2.5 border-t border-studio-border">
            <button
              onClick={() => setTrimDrawerItemId(clip.id)}
              className="w-full py-1.5 rounded bg-studio-marigold/15 hover:bg-studio-marigold/25 text-studio-marigold border border-studio-marigold/40 flex items-center justify-center gap-1.5 font-medium"
            >
              <AudioWaveform className="w-3.5 h-3.5" /> Trim Audio Waveform
            </button>
            <button
              onClick={() => void runJob("transcribe-words", { assetId: clip.assetId, audioClipId: clip.id })}
              className="w-full py-1.5 rounded bg-studio-vo/15 hover:bg-studio-vo/25 text-studio-vo border border-studio-vo/30"
            >
              Transcribe Words (mlx_whisper)
            </button>
            {clip.trackId === "A3_MUSIC" && (
              <div className="pt-2 mt-1 border-t border-studio-border space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Mode 2 · Music Beat Grid
                </div>
                <button
                  onClick={() => void runJob("beat-grid", { assetId: clip.assetId })}
                  className="w-full py-1.5 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30"
                >
                  Detect Beats & Downbeats
                </button>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    onClick={() =>
                      void runJob("snap-cuts-to-beats", {
                        assetId: clip.assetId,
                        anchor: "beats",
                        maxShiftFrames: 8,
                      })
                    }
                    className="py-1.5 px-2 rounded bg-[#1A1E29] hover:bg-[#252B3B] border border-studio-border text-[10px] text-slate-200"
                  >
                    Snap V1 → Beats
                  </button>
                  <button
                    onClick={() =>
                      void runJob("snap-cuts-to-beats", {
                        assetId: clip.assetId,
                        anchor: "downbeats",
                        maxShiftFrames: 12,
                      })
                    }
                    className="py-1.5 px-2 rounded bg-[#1A1E29] hover:bg-[#252B3B] border border-studio-border text-[10px] text-slate-200"
                  >
                    Snap V1 → Downbeats
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Quick Clip List when in Track Master Mode */}
        {effectiveScope === "track" && audioItemsOnTrack.length > 0 && (
          <div className="pt-2.5 border-t border-studio-border space-y-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Clips on {track.name} ({audioItemsOnTrack.length})
            </div>
            <div className="max-h-36 overflow-y-auto space-y-1">
              {audioItemsOnTrack.map((it) => {
                const lufs = audioLufsByAssetId[it.assetId]?.sourceLufs;
                const eff =
                  lufs !== undefined
                    ? `${(lufs + it.gainDb + trackGainDb).toFixed(1)} LUFS`
                    : formatDb(it.gainDb);
                return (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => selectItem(it.id)}
                    className="w-full text-left px-2 py-1 rounded bg-studio-bg hover:bg-[#1C2130] border border-studio-border/70 flex items-center justify-between gap-2 text-[10px]"
                  >
                    <span className="truncate text-slate-200">
                      {it.label || project.assets[it.assetId]?.filename || it.id}
                    </span>
                    <span className="font-mono text-slate-400 shrink-0">{eff}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {effectiveScope === "track" && (
          <button
            type="button"
            onClick={() => selectTrack(null)}
            className="w-full py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[10px] text-slate-400"
          >
            Close Track Master
          </button>
        )}
      </div>
    </aside>
  );
};
