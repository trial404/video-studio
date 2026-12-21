import React, { useMemo } from "react";
import {
  Sliders,
  Sparkles,
  Subtitles,
  Trash2,
  Unlink2,
  AudioWaveform,
  Zap,
  Scissors,
  Pin,
  Layers,
  Volume2,
  VolumeX,
} from "lucide-react";
import type {
  AudioClipItem,
  DepthTitleItem,
  GraphicClipItem,
  PhotoClipItem,
  SubtitlePhraseItem,
  SubtitleStyle,
  TransitionSpec,
  TransitionType,
  VideoClipItem,
} from "@shared/schema";
import { formatTimecode } from "@shared/frameMath";
import { findItemById, useStudioStore } from "../../state/useStudioStore";
import { AudioInspectorSection } from "./AudioInspectorSection";

const TRANSITION_PRESETS: Array<{
  type: TransitionType;
  label: string;
  desc: string;
  defaultDur: number;
}> = [
  { type: "whip_pan", label: "Whip Pan", desc: "Cubic-bezier motion blur", defaultDur: 6 },
  { type: "camera_grab_whip", label: "Camera Grab", desc: "Bridge photo diagonal whip", defaultDur: 8 },
  { type: "zoom_blur_punch", label: "Zoom Punch", desc: "WebGL2 radial CrossZoom", defaultDur: 6 },
  { type: "luma_mist_fade", label: "Luma Mist", desc: "Alpine cloud luminance roll", defaultDur: 10 },
  { type: "shutter_flash_print", label: "Shutter Flash", desc: "35mm exposure flash + click", defaultDur: 4 },
  { type: "cross_dissolve", label: "Cross Dissolve", desc: "Cosine-eased alpha blend", defaultDur: 8 },
];

export const InspectorPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const selectedItemId = useStudioStore((s) => s.selectedItemId);
  const selectedTrackId = useStudioStore((s) => s.selectedTrackId);
  const selectedSeamItemId = useStudioStore((s) => s.selectedSeamItemId);
  const selectedPinId = useStudioStore((s) => s.selectedPinId);
  const applyOps = useStudioStore((s) => s.applyOps);
  const runJob = useStudioStore((s) => s.runJob);
  const selectItem = useStudioStore((s) => s.selectItem);
  const selectTrack = useStudioStore((s) => s.selectTrack);
  const selectSeam = useStudioStore((s) => s.selectSeam);
  const selectPin = useStudioStore((s) => s.selectPin);
  const setTrimDrawerItemId = useStudioStore((s) => s.setTrimDrawerItemId);

  const fps = project?.meta.fps ?? 24;
  const selectedItem = findItemById(project, selectedItemId);
  const selectedTrack =
    project && selectedTrackId
      ? project.tracks.find((t) => t.id === selectedTrackId) ?? null
      : null;
  const seamItem = findItemById(project, selectedSeamItemId);
  const selectedPin = project?.references.pins.find((p) => p.id === selectedPinId) ?? null;

  const photos = useMemo(
    () => Object.values(project?.assets ?? {}).filter((a) => a.kind === "photo" && !a.shotLog?.skipFlag),
    [project?.assets]
  );

  if (!project) {
    return (
      <aside className="w-[340px] shrink-0 bg-studio-panel border-l border-studio-border p-4 text-xs text-slate-500">
        Inspector ready. Load an episode to inspect clips, transitions, or subtitles.
      </aside>
    );
  }

  // 0. Selected Audio Track Master Inspector (clicked A1-A8 track header)
  if (selectedTrack && selectedTrack.kind.startsWith("audio_")) {
    return (
      <AudioInspectorSection
        key={`track_${selectedTrack.id}`}
        project={project}
        track={selectedTrack}
      />
    );
  }

  // 1. Seam Transition Inspector
  if (seamItem && (seamItem.type === "video" || seamItem.type === "photo")) {
    const t: TransitionSpec | undefined = seamItem.transitionIn;
    const setTransition = (spec: TransitionSpec | null) =>
      void applyOps(
        [{ op: "set_transition", itemId: seamItem.id, transition: spec }],
        spec ? `Set ${spec.type} (${spec.durationInFrames}f)` : "Removed transition"
      );

    return (
      <aside className="w-[340px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col h-full overflow-y-auto">
        <div className="px-3 py-2.5 border-b border-studio-border flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-studio-marigold">
            <Sparkles className="w-3.5 h-3.5" />
            Seam Transition
          </div>
          <span className="text-[10px] font-mono text-slate-400">
            @{formatTimecode(seamItem.startFrame, fps)}
          </span>
        </div>

        <div className="p-3 space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-1.5">
            {TRANSITION_PRESETS.map((preset) => {
              const active = t?.type === preset.type;
              return (
                <button
                  key={preset.type}
                  onClick={() =>
                    setTransition({
                      type: preset.type,
                      durationInFrames: t?.durationInFrames ?? preset.defaultDur,
                      direction: t?.direction ?? "left",
                      zoomMode: t?.zoomMode ?? "in",
                      shutterAngle: t?.shutterAngle ?? 220,
                      bridgeAssetId: t?.bridgeAssetId ?? photos[0]?.id,
                      sfxGainDb: t?.sfxGainDb ?? -12,
                    })
                  }
                  className={`p-2 rounded border text-left transition-colors ${
                    active
                      ? "bg-studio-marigold/20 border-studio-marigold text-white"
                      : "bg-studio-bg border-studio-border text-slate-300 hover:border-slate-500"
                  }`}
                >
                  <div className="font-semibold text-[11px]">{preset.label}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5 leading-tight">{preset.desc}</div>
                </button>
              );
            })}
          </div>

          {t && (
            <div className="space-y-3 pt-2 border-t border-studio-border">
              <div>
                <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                  <span>Duration (Sync-Locked)</span>
                  <span className="font-mono text-slate-200">{t.durationInFrames}f ({(t.durationInFrames / fps).toFixed(2)}s)</span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={24}
                  step={2}
                  value={t.durationInFrames}
                  onChange={(e) => setTransition({ ...t, durationInFrames: Number(e.target.value) })}
                  className="w-full accent-studio-marigold"
                />
              </div>

              {(t.type === "whip_pan" || t.type === "camera_grab_whip") && (
                <>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Direction</label>
                    <div className="grid grid-cols-4 gap-1">
                      {(["left", "right", "up", "down"] as const).map((dir) => (
                        <button
                          key={dir}
                          onClick={() => setTransition({ ...t, direction: dir })}
                          className={`py-1 rounded border text-[10px] uppercase ${
                            t.direction === dir
                              ? "bg-studio-marigold text-black border-studio-marigold font-semibold"
                              : "bg-studio-bg border-studio-border text-slate-300"
                          }`}
                        >
                          {dir}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                      <span>Motion Blur Shutter Angle</span>
                      <span className="font-mono text-slate-200">{t.shutterAngle ?? 220}°</span>
                    </div>
                    <input
                      type="range"
                      min={90}
                      max={360}
                      step={10}
                      value={t.shutterAngle ?? 220}
                      onChange={(e) => setTransition({ ...t, shutterAngle: Number(e.target.value) })}
                      className="w-full accent-studio-marigold"
                    />
                  </div>
                </>
              )}

              {t.type === "camera_grab_whip" && (
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Bridge Photo</label>
                  <select
                    value={t.bridgeAssetId ?? ""}
                    onChange={(e) => setTransition({ ...t, bridgeAssetId: e.target.value || undefined })}
                    className="w-full bg-studio-bg border border-studio-border rounded px-2 py-1 text-xs text-slate-200"
                  >
                    <option value="">None (Direct Whip)</option>
                    {photos.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.filename}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {t.type === "zoom_blur_punch" && (
                <div className="grid grid-cols-2 gap-1.5">
                  {(["in", "out"] as const).map((mode) => (
                    <button
                      key={mode}
                      onClick={() => setTransition({ ...t, zoomMode: mode })}
                      className={`py-1 rounded border text-[11px] uppercase ${
                        (t.zoomMode ?? "in") === mode
                          ? "bg-studio-marigold text-black border-studio-marigold font-semibold"
                          : "bg-studio-bg border-studio-border text-slate-300"
                      }`}
                    >
                      Zoom {mode}
                    </button>
                  ))}
                </div>
              )}

              <button
                onClick={() => {
                  setTransition(null);
                  selectSeam(null);
                }}
                className="w-full py-1.5 rounded bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 text-[11px] font-medium flex items-center justify-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" /> Remove Transition (Hard Cut)
              </button>
            </div>
          )}
        </div>
      </aside>
    );
  }

  // 2. Reference Pin Inspector
  if (selectedPin) {
    return (
      <aside className="w-[340px] shrink-0 bg-studio-panel border-l border-studio-border p-3 space-y-3 text-xs">
        <div className="flex items-center justify-between border-b border-studio-border pb-2">
          <span className="font-semibold text-studio-ref flex items-center gap-1.5">
            <Pin className="w-3.5 h-3.5" /> Reference Pin
          </span>
          <span className="font-mono text-[10px] text-slate-400">
            {formatTimecode(selectedPin.frame, fps)}
          </span>
        </div>
        <div className="space-y-1.5">
          <div className="text-slate-400">
            Ref ID: <span className="text-slate-200 font-mono">{selectedPin.refId}</span>
          </div>
          <div className="text-slate-400">
            Aspect: <span className="text-studio-ref uppercase">{selectedPin.aspect}</span>
          </div>
          <div className="p-2 rounded bg-studio-bg border border-studio-border text-slate-200">
            {selectedPin.note}
          </div>
        </div>
        <button
          onClick={async () => {
            await applyOps([{ op: "remove_reference_pin", pinId: selectedPin.id }], "Removed pin");
            selectPin(null);
          }}
          className="w-full py-1.5 rounded bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 flex items-center justify-center gap-1"
        >
          <Trash2 className="w-3.5 h-3.5" /> Remove Pin
        </button>
      </aside>
    );
  }

  // 3. Selected Timeline Item Inspectors
  if (selectedItem) {
    const deleteSelected = async () => {
      await applyOps(
        [{ op: "delete_item", itemId: selectedItem.id, deleteLinkedAudio: true }],
        `Deleted ${selectedItem.id}`
      );
      selectItem(null);
    };

    const patchItem = (patch: Record<string, unknown>, summary?: string) =>
      void applyOps([{ op: "update_item", itemId: selectedItem.id, patch }], summary);

    // 3a. Video Clip Inspector
    if (selectedItem.type === "video") {
      const clip = selectedItem as VideoClipItem;
      const asset = project.assets[clip.assetId];
      const linkedAudio = clip.linkedAudioClipId
        ? findItemById(project, clip.linkedAudioClipId)
        : null;
      const cameraAudioOn = Boolean(linkedAudio && !linkedAudio.muted);

      const handleTurnOnCameraAudio = async () => {
        if (linkedAudio) {
          await applyOps(
            [{ op: "update_item", itemId: linkedAudio.id, patch: { muted: false } }],
            `Unmuted camera audio for ${asset?.filename ?? clip.id}`
          );
          return;
        }
        const newAudioId = `aud_${clip.id}_${Date.now().toString(36)}`;
        await applyOps(
          [
            {
              op: "insert_item",
              trackId: "A1_LIVE",
              item: {
                id: newAudioId,
                type: "audio",
                trackId: "A1_LIVE",
                assetId: clip.assetId,
                startFrame: clip.startFrame,
                durationInFrames: clip.durationInFrames,
                trimBeforeFrames: clip.trimBeforeFrames,
                gainDb: 0,
                fadeInFrames: 1,
                fadeOutFrames: 1,
                dspProfile: "live_trail_48k",
                linkedVideoClipId: clip.id,
                label: `${asset?.filename ?? clip.assetId} (Live)`,
              },
            },
            {
              op: "unlink_audio",
              videoClipId: clip.id,
              relinkAudioClipId: newAudioId,
            },
          ],
          `Turned on camera audio for ${asset?.filename ?? clip.id}`
        );
        void runJob("prepare-stem", { assetId: clip.assetId, dspProfile: "live_trail_48k" });
      };

      const handleMuteCameraAudio = async () => {
        if (!linkedAudio) return;
        await applyOps(
          [{ op: "delete_item", itemId: linkedAudio.id, deleteLinkedAudio: false }],
          `Muted camera audio (made B-Roll) on ${asset?.filename ?? clip.id}`
        );
      };

      return (
        <aside className="w-[340px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col h-full overflow-y-auto text-xs">
          <div className="px-3 py-2.5 border-b border-studio-border flex items-center justify-between">
            <span className="font-semibold text-slate-100 truncate">
              Video Clip · {asset?.filename ?? clip.assetId}
            </span>
            <button onClick={deleteSelected} className="text-slate-400 hover:text-red-400">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-3 space-y-4">
            {/* Clip Camera Audio Status Card */}
            <div
              className={`rounded-md border p-2.5 space-y-2 ${
                cameraAudioOn
                  ? "bg-studio-live/10 border-studio-live/40"
                  : "bg-studio-bg border-studio-border"
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold text-[11px]">
                {cameraAudioOn ? (
                  <>
                    <Volume2 className="w-3.5 h-3.5 text-studio-live shrink-0" />
                    <span className="text-studio-live">
                      Camera Audio: ON (playing on A1 Live Audio)
                    </span>
                  </>
                ) : (
                  <>
                    <VolumeX className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="text-slate-300">
                      Camera Audio: OFF (Silent B-Roll — Voiceover / Music plays underneath)
                    </span>
                  </>
                )}
              </div>

              {cameraAudioOn && linkedAudio ? (
                <div className="space-y-1.5">
                  <button
                    onClick={handleMuteCameraAudio}
                    className="w-full py-1.5 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-slate-200 text-[11px] font-medium"
                  >
                    Mute Camera Audio (Make B-Roll)
                  </button>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onClick={() => setTrimDrawerItemId(linkedAudio.id)}
                      className="py-1.5 rounded bg-studio-marigold/15 hover:bg-studio-marigold/25 text-studio-marigold border border-studio-marigold/40 text-[10px] font-medium flex items-center justify-center gap-1"
                    >
                      <AudioWaveform className="w-3 h-3" /> Trim Audio Waveform
                    </button>
                    <button
                      onClick={() =>
                        void applyOps(
                          [{ op: "unlink_audio", videoClipId: clip.id, relinkAudioClipId: null }],
                          `Separated audio for J/L cut on ${clip.id}`
                        )
                      }
                      className="py-1.5 rounded bg-studio-live/15 hover:bg-studio-live/25 text-studio-live border border-studio-live/30 text-[10px] font-medium flex items-center justify-center gap-1"
                    >
                      <Unlink2 className="w-3 h-3" /> Separate for J/L Cut
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={handleTurnOnCameraAudio}
                  className="w-full py-1.5 rounded bg-studio-live/20 hover:bg-studio-live hover:text-black text-studio-live border border-studio-live/40 text-[11px] font-semibold transition-colors"
                >
                  Turn On Camera Audio (Add to A1 Track)
                </button>
              )}
            </div>

            {/* Timing & Trim with Human Timecodes */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-mono text-slate-400 flex items-center justify-between bg-studio-bg px-2 py-1 rounded border border-studio-border/60">
                <span>Pos: {formatTimecode(clip.startFrame, fps)}</span>
                <span>Len: {(clip.durationInFrames / fps).toFixed(2)}s</span>
                <span>In: {(clip.trimBeforeFrames / fps).toFixed(2)}s</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <label className="block">
                  <span className="text-[10px] text-slate-400">Position (f)</span>
                  <input
                    type="number"
                    value={clip.startFrame}
                    onChange={(e) =>
                      void applyOps([
                        { op: "move_item", itemId: clip.id, startFrame: Math.max(0, Number(e.target.value)), moveLinkedAudio: true },
                      ])
                    }
                    className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono text-slate-200"
                  />
                </label>
                <label className="block">
                  <span className="text-[10px] text-slate-400">Length (f)</span>
                  <input
                    type="number"
                    value={clip.durationInFrames}
                    onChange={(e) =>
                      void applyOps([
                        { op: "trim_item", itemId: clip.id, durationInFrames: Math.max(1, Number(e.target.value)), trimLinkedAudio: true },
                      ])
                    }
                    className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono text-slate-200"
                  />
                </label>
                <label className="block">
                  <span className="text-[10px] text-slate-400">Source In (f)</span>
                  <input
                    type="number"
                    value={clip.trimBeforeFrames}
                    onChange={(e) =>
                      void applyOps([
                        { op: "trim_item", itemId: clip.id, trimBeforeFrames: Math.max(0, Number(e.target.value)), trimLinkedAudio: true },
                      ])
                    }
                    className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono text-slate-200"
                  />
                </label>
              </div>
            </div>

            {/* Playback Speed & Speed Ramp Baker */}
            <div className="space-y-2 pt-2 border-t border-studio-border">
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Playback Speed</span>
                <span className="font-mono text-studio-marigold">{clip.playbackRate.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min={0.25}
                max={4}
                step={0.05}
                value={clip.playbackRate}
                onChange={(e) => patchItem({ playbackRate: Number(e.target.value) }, "Adjusted speed")}
                className="w-full accent-studio-marigold"
              />
              <button
                onClick={() =>
                  void runJob("bake-ramp", {
                    clipId: clip.id,
                    assetId: clip.assetId,
                    keyframes: clip.speedRamps ?? [
                      { relFrame: 0, speed: 1, ease: "easeIn" },
                      { relFrame: Math.floor(clip.durationInFrames / 2), speed: 2.5, ease: "easeInOut" },
                      { relFrame: clip.durationInFrames, speed: 1, ease: "easeOut" },
                    ],
                  })
                }
                className="w-full py-1.5 rounded bg-[#1A1E29] hover:bg-[#252B3B] border border-studio-border text-slate-200 flex items-center justify-center gap-1.5"
              >
                <Zap className="w-3.5 h-3.5 text-studio-marigold" />
                Bake Speed Ramp Bridge
              </button>
            </div>

            {/* Transform */}
            <div className="space-y-2 pt-2 border-t border-studio-border">
              <div className="text-[11px] font-semibold text-slate-300">Transform & Crop-Fill</div>
              <div>
                <div className="flex justify-between text-[10px] text-slate-400">
                  <span>Scale</span>
                  <span className="font-mono">{clip.transform.scale.toFixed(2)}x</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={2.5}
                  step={0.02}
                  value={clip.transform.scale}
                  onChange={(e) =>
                    patchItem({ transform: { ...clip.transform, scale: Number(e.target.value) } })
                  }
                  className="w-full accent-studio-marigold"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label>
                  <span className="text-[10px] text-slate-400">X Offset (%)</span>
                  <input
                    type="number"
                    value={clip.transform.xPct}
                    onChange={(e) =>
                      patchItem({ transform: { ...clip.transform, xPct: Number(e.target.value) } })
                    }
                    className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono"
                  />
                </label>
                <label>
                  <span className="text-[10px] text-slate-400">Y Offset (%)</span>
                  <input
                    type="number"
                    value={clip.transform.yPct}
                    onChange={(e) =>
                      patchItem({ transform: { ...clip.transform, yPct: Number(e.target.value) } })
                    }
                    className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono"
                  />
                </label>
              </div>
            </div>

            {/* Mode 2: Subtle Animated Video Motion (Second-Degree Zoom/Pan) + Pre-Stabilization */}
            <div className="space-y-2 pt-2 border-t border-studio-border">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-300">
                  Subtle Motion (Zoom / Pan)
                </span>
                {clip.kenBurns && (
                  <button
                    onClick={() => patchItem({ kenBurns: undefined }, "Cleared video motion")}
                    className="text-[10px] text-slate-400 hover:text-red-400"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() =>
                    patchItem(
                      {
                        kenBurns: {
                          startScale: 1.0,
                          endScale: 1.05,
                          startXPct: 0,
                          startYPct: 0,
                          endXPct: 0,
                          endYPct: 0,
                        },
                      },
                      "Applied subtle push-in (1.00→1.05)"
                    )
                  }
                  className="py-1 px-2 rounded bg-[#1A1E29] hover:bg-[#252B3B] border border-studio-border text-[10px] text-slate-200"
                >
                  Push In (1.00→1.05)
                </button>
                <button
                  onClick={() =>
                    patchItem(
                      {
                        kenBurns: {
                          startScale: 1.06,
                          endScale: 1.0,
                          startXPct: 0,
                          startYPct: 0,
                          endXPct: 0,
                          endYPct: 0,
                        },
                      },
                      "Applied subtle pull-out (1.06→1.00)"
                    )
                  }
                  className="py-1 px-2 rounded bg-[#1A1E29] hover:bg-[#252B3B] border border-studio-border text-[10px] text-slate-200"
                >
                  Pull Out (1.06→1.00)
                </button>
                <button
                  onClick={() =>
                    patchItem(
                      {
                        kenBurns: {
                          startScale: 1.04,
                          endScale: 1.09,
                          startXPct: -1.5,
                          startYPct: 0,
                          endXPct: 1.5,
                          endYPct: 0,
                        },
                      },
                      "Applied pan + push drift (L→R)"
                    )
                  }
                  className="py-1 px-2 rounded bg-[#1A1E29] hover:bg-[#252B3B] border border-studio-border text-[10px] text-slate-200"
                >
                  Pan + Push (L→R)
                </button>
                <button
                  onClick={() =>
                    patchItem(
                      {
                        kenBurns: {
                          startScale: 1.09,
                          endScale: 1.04,
                          startXPct: 1.5,
                          startYPct: 0,
                          endXPct: -1.5,
                          endYPct: 0,
                        },
                      },
                      "Applied pan + pull drift (R→L)"
                    )
                  }
                  className="py-1 px-2 rounded bg-[#1A1E29] hover:bg-[#252B3B] border border-studio-border text-[10px] text-slate-200"
                >
                  Pan + Pull (R→L)
                </button>
              </div>
              {clip.kenBurns && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <label>
                    <span className="text-[10px] text-slate-400">Start Scale</span>
                    <input
                      type="number"
                      step={0.01}
                      min={1}
                      max={1.5}
                      value={clip.kenBurns.startScale}
                      onChange={(e) =>
                        patchItem({
                          kenBurns: { ...clip.kenBurns!, startScale: Number(e.target.value) },
                        })
                      }
                      className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono"
                    />
                  </label>
                  <label>
                    <span className="text-[10px] text-slate-400">End Scale</span>
                    <input
                      type="number"
                      step={0.01}
                      min={1}
                      max={1.5}
                      value={clip.kenBurns.endScale}
                      onChange={(e) =>
                        patchItem({
                          kenBurns: { ...clip.kenBurns!, endScale: Number(e.target.value) },
                        })
                      }
                      className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono"
                    />
                  </label>
                </div>
              )}
              <div className="flex items-center gap-1.5 pt-1">
                <button
                  onClick={() =>
                    void runJob("stabilize", {
                      itemId: clip.id,
                      smoothRadius: 15,
                      borderZoom: 1.06,
                    })
                  }
                  className="flex-1 py-1.5 rounded bg-[#1A1E29] hover:bg-[#252B3B] border border-studio-border text-slate-200 flex items-center justify-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                  {clip.stabilizedPath ? "Re-Stabilize Clip" : "Stabilize Clip (Optical Flow)"}
                </button>
                {clip.stabilizedPath && (
                  <button
                    onClick={() => patchItem({ stabilizedPath: undefined }, "Removed stabilization")}
                    className="px-2 py-1.5 rounded bg-[#1A1E29] hover:bg-red-950/60 border border-studio-border text-[10px] text-slate-300"
                    title="Revert to unstabilized source"
                  >
                    Raw
                  </button>
                )}
              </div>
              {clip.stabilizedPath && (
                <div className="text-[10px] text-emerald-400">
                  Optical-flow stabilized clip active (safe for subtle zoom/pan).
                </div>
              )}
            </div>
          </div>
        </aside>
      );
    }

    // 3b. Audio Clip Inspector (Voice & Tone EQ Shaper + Track Master vs Clip scope + LUFS Auto-Level)
    if (selectedItem.type === "audio") {
      const aud = selectedItem as AudioClipItem;
      const parentTrack =
        project.tracks.find((t) => t.id === aud.trackId) ??
        project.tracks.find((t) => t.items.some((i) => i.id === aud.id));
      if (parentTrack) {
        return (
          <AudioInspectorSection
            key={`clip_${aud.id}`}
            project={project}
            clip={aud}
            track={parentTrack}
            onDeleteClip={deleteSelected}
          />
        );
      }
    }

    // 3c. Subtitle Phrase Inspector
    if (selectedItem.type === "subtitle_phrase") {
      const phrase = selectedItem as SubtitlePhraseItem;
      const updateWord = (idx: number, patch: Partial<SubtitlePhraseItem["words"][number]>) => {
        const nextWords = phrase.words.map((w, i) => (i === idx ? { ...w, ...patch } : w));
        void applyOps(
          [{ op: "edit_subtitle_words", itemId: phrase.id, words: nextWords }],
          "Edited subtitle word"
        );
      };

      const splitAtWord = (idx: number) => {
        if (idx <= 0 || idx >= phrase.words.length) return;
        const splitFrame = phrase.startFrame + phrase.words[idx].relStartFrame;
        void applyOps(
          [{ op: "split_item", itemId: phrase.id, splitFrame }],
          `Split subtitle phrase at "${phrase.words[idx].text}"`
        );
      };

      return (
        <aside className="w-[340px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col h-full overflow-y-auto text-xs">
          <div className="px-3 py-2.5 border-b border-studio-border flex items-center justify-between">
            <span className="font-semibold text-studio-marigold flex items-center gap-1.5">
              <Subtitles className="w-3.5 h-3.5" /> Subtitle Phrase
            </span>
            <button onClick={deleteSelected} className="text-slate-400 hover:text-red-400">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-3 space-y-4">
            <div className="space-y-1.5">
              <div className="text-[11px] text-slate-400">Interactive Word Pills (click to edit, toggle pop, or split)</div>
              {phrase.words.map((w, idx) => (
                <div
                  key={w.id}
                  className="flex items-center gap-1 bg-studio-bg border border-studio-border rounded p-1.5"
                >
                  <input
                    type="text"
                    value={w.text}
                    onChange={(e) => updateWord(idx, { text: e.target.value })}
                    className="flex-1 min-w-0 bg-transparent text-xs text-white focus:outline-none"
                  />
                  <input
                    type="number"
                    value={w.relStartFrame}
                    onChange={(e) => updateWord(idx, { relStartFrame: Math.max(0, Number(e.target.value)) })}
                    title="Start offset (frames)"
                    className="w-11 bg-[#13151A] border border-studio-border rounded px-1 py-0.5 text-[10px] font-mono text-slate-300"
                  />
                  <input
                    type="number"
                    value={w.relEndFrame}
                    onChange={(e) => updateWord(idx, { relEndFrame: Math.max(w.relStartFrame + 1, Number(e.target.value)) })}
                    title="End offset (frames)"
                    className="w-11 bg-[#13151A] border border-studio-border rounded px-1 py-0.5 text-[10px] font-mono text-slate-300"
                  />
                  <button
                    onClick={() => updateWord(idx, { emphasis: !w.emphasis })}
                    title="Toggle Emphasis Highlight"
                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                      w.emphasis ? "bg-studio-marigold text-black" : "bg-[#1E222B] text-slate-400"
                    }`}
                  >
                    ★
                  </button>
                  {idx > 0 && (
                    <button
                      onClick={() => splitAtWord(idx)}
                      title="Split phrase before this word"
                      className="p-0.5 rounded hover:bg-[#1E222B] text-slate-400 hover:text-white"
                    >
                      <Scissors className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <SubtitleStyleSection
              style={project.subtitleStyle}
              onPatch={(patch) =>
                void applyOps([{ op: "set_subtitle_style", patch }], "Updated subtitle style")
              }
            />
          </div>
        </aside>
      );
    }

    // 3d. Depth Title Inspector
    if (selectedItem.type === "depth_title") {
      const dt = selectedItem as DepthTitleItem;
      return (
        <aside className="w-[340px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col h-full overflow-y-auto text-xs">
          <div className="px-3 py-2.5 border-b border-studio-border flex items-center justify-between">
            <span className="font-semibold text-studio-marigold flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5" /> Depth Title (WebGL2)
            </span>
            <button onClick={deleteSelected} className="text-slate-400 hover:text-red-400">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-3 space-y-3">
            <label className="block">
              <span className="text-[10px] text-slate-400">Headline</span>
              <input
                type="text"
                value={dt.headline}
                onChange={(e) => patchItem({ headline: e.target.value })}
                className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 text-slate-100"
              />
            </label>
            <label className="block">
              <span className="text-[10px] text-slate-400">Eyebrow</span>
              <input
                type="text"
                value={dt.eyebrow ?? ""}
                onChange={(e) => patchItem({ eyebrow: e.target.value })}
                className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 text-slate-100"
              />
            </label>
            <div>
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Depth Plane (Z)</span>
                <span className="font-mono text-studio-marigold">{dt.depthCutoff.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={dt.depthCutoff}
                onChange={(e) => patchItem({ depthCutoff: Number(e.target.value) })}
                className="w-full accent-studio-marigold"
              />
            </div>
            <div>
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Mask Feather</span>
                <span className="font-mono">{dt.depthFeather.toFixed(3)}</span>
              </div>
              <input
                type="range"
                min={0.005}
                max={0.15}
                step={0.005}
                value={dt.depthFeather}
                onChange={(e) => patchItem({ depthFeather: Number(e.target.value) })}
                className="w-full accent-studio-marigold"
              />
            </div>
            <label className="block">
              <span className="text-[10px] text-slate-400">Mask Mode</span>
              <select
                value={dt.maskMode}
                onChange={(e) => patchItem({ maskMode: e.target.value })}
                className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 text-slate-200"
              >
                <option value="mountain_depth">Scene Depth (Depth-Anything-V2)</option>
                <option value="person_sam2">Subject Cutout (SAM 2)</option>
                <option value="none">No Mask (2D Foreground)</option>
              </select>
            </label>
            <label className="block">
              <span className="text-[10px] text-slate-400">Animation</span>
              <select
                value={dt.animation}
                onChange={(e) => patchItem({ animation: e.target.value })}
                className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 text-slate-200"
              >
                <option value="rise_behind_ridge">Rise Behind Ridge</option>
                <option value="fade_track_wide">Fade + Track Wide</option>
                <option value="parallax_drift">Parallax Drift</option>
              </select>
            </label>
            <div>
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Vertical Position (Y%)</span>
                <span className="font-mono">{dt.typography.yPercent}%</span>
              </div>
              <input
                type="range"
                min={8}
                max={80}
                step={1}
                value={dt.typography.yPercent}
                onChange={(e) =>
                  patchItem({ typography: { ...dt.typography, yPercent: Number(e.target.value) } })
                }
                className="w-full accent-studio-marigold"
              />
            </div>
          </div>
        </aside>
      );
    }

    // 3e. Graphic Card Inspector (Bento / Portrait / Location / GPX)
    if (selectedItem.type === "graphic") {
      const gfx = selectedItem as GraphicClipItem;
      return (
        <aside className="w-[340px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col h-full overflow-y-auto text-xs">
          <div className="px-3 py-2.5 border-b border-studio-border flex items-center justify-between">
            <span className="font-semibold text-slate-100 capitalize">
              {gfx.template.replace(/_/g, " ")}
            </span>
            <button onClick={deleteSelected} className="text-slate-400 hover:text-red-400">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-3 space-y-3">
            {gfx.template === "location_banner" && (
              <label className="block">
                <span className="text-[10px] text-slate-400">Banner Text</span>
                <input
                  type="text"
                  value={gfx.bannerText ?? ""}
                  onChange={(e) => patchItem({ bannerText: e.target.value })}
                  className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 text-slate-100"
                />
              </label>
            )}
            {(gfx.template === "bento_collage" || gfx.template === "portrait_print_card" || gfx.template === "photo_stack_peel") && (
              <>
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-slate-300">
                    <input
                      type="checkbox"
                      checked={gfx.shutterFlashOnEntry !== false}
                      onChange={(e) => patchItem({ shutterFlashOnEntry: e.target.checked })}
                    />
                    Shutter Flash on Entry
                  </label>
                </div>
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-slate-300">
                    <input
                      type="checkbox"
                      checked={gfx.bottomContrastFeather !== false}
                      onChange={(e) => patchItem({ bottomContrastFeather: e.target.checked })}
                    />
                    Bottom Subtitle Feather
                  </label>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400">Gutter Color</span>
                  <div className="grid grid-cols-2 gap-1.5 mt-1">
                    {(["#FFFFFF", "#0D0E11"] as const).map((col) => (
                      <button
                        key={col}
                        onClick={() => patchItem({ gutterColor: col })}
                        className={`py-1 rounded border text-[11px] ${
                          (gfx.gutterColor ?? "#FFFFFF") === col
                            ? "border-studio-marigold text-studio-marigold"
                            : "border-studio-border text-slate-400"
                        }`}
                      >
                        {col === "#FFFFFF" ? "Print White" : "Obsidian"}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
            {gfx.template === "gpx_stats_card" && (
              <div className="space-y-2">
                <div className="text-[11px] text-slate-400">
                  Reads live GPX telemetry from <span className="font-mono text-slate-200">project.meta.gpxStats</span>
                  {project.meta.gpxStats
                    ? ` (${project.meta.gpxStats.distanceKm.toFixed(2)} km, +${project.meta.gpxStats.ascentM}m)`
                    : " (not loaded)"}
                </div>
                <label className="block">
                  <span className="text-[10px] text-slate-400">Headline Override</span>
                  <input
                    type="text"
                    value={gfx.statsOverride?.headline ?? ""}
                    onChange={(e) =>
                      patchItem({
                        statsOverride: {
                          headline: e.target.value,
                          metricsLine: gfx.statsOverride?.metricsLine ?? "",
                          locationLine: gfx.statsOverride?.locationLine ?? "",
                        },
                      })
                    }
                    className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 text-slate-100"
                  />
                </label>
              </div>
            )}
          </div>
        </aside>
      );
    }

    // 3f. Photo Clip Inspector
    const photo = selectedItem as PhotoClipItem;
    return (
      <aside className="w-[340px] shrink-0 bg-studio-panel border-l border-studio-border p-3 space-y-3 text-xs">
        <div className="flex items-center justify-between border-b border-studio-border pb-2">
          <span className="font-semibold text-slate-100 truncate">
            Photo · {project.assets[photo.assetId]?.filename ?? photo.assetId}
          </span>
          <button onClick={deleteSelected} className="text-slate-400 hover:text-red-400">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
        <label className="block">
          <span className="text-[10px] text-slate-400">Duration (frames)</span>
          <input
            type="number"
            min={1}
            value={photo.durationInFrames}
            onChange={(e) =>
              void applyOps([{ op: "trim_item", itemId: photo.id, durationInFrames: Math.max(1, Number(e.target.value)) }])
            }
            className="w-full mt-0.5 bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono"
          />
        </label>
        <div>
          <div className="flex justify-between text-[10px] text-slate-400">
            <span>Scale</span>
            <span className="font-mono">{photo.transform.scale.toFixed(2)}x</span>
          </div>
          <input
            type="range"
            min={0.5}
            max={2.5}
            step={0.02}
            value={photo.transform.scale}
            onChange={(e) => patchItem({ transform: { ...photo.transform, scale: Number(e.target.value) } })}
            className="w-full accent-studio-marigold"
          />
        </div>
      </aside>
    );
  }

  // 4. Default Project Inspector
  return (
    <aside className="w-[340px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col h-full overflow-y-auto text-xs">
      <div className="px-3 py-2.5 border-b border-studio-border flex items-center gap-1.5 font-semibold text-slate-200">
        <Sliders className="w-3.5 h-3.5 text-studio-marigold" />
        Episode Settings
      </div>
      <div className="p-3 space-y-4">
        <div className="bg-studio-bg border border-studio-border rounded p-2.5 space-y-1">
          <div className="font-medium text-slate-100">{project.meta.title}</div>
          <div className="text-[11px] font-mono text-slate-400">
            {project.meta.dayFolder} · {project.meta.width}×{project.meta.height} @ {project.meta.fps}fps
          </div>
          {project.meta.gpxStats && (
            <div className="text-[11px] font-mono text-studio-marigold pt-1">
              {project.meta.gpxStats.distanceKm.toFixed(2)} km · +{project.meta.gpxStats.ascentM}m / -{project.meta.gpxStats.descentM}m
            </div>
          )}
        </div>

        <div className="space-y-1.5 pt-2 border-t border-studio-border">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Volume2 className="w-3.5 h-3.5 text-studio-marigold" />
            Audio Track Masters (EQ & LUFS)
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {project.tracks
              .filter((t) => t.kind.startsWith("audio_"))
              .map((tr) => (
                <button
                  key={tr.id}
                  type="button"
                  onClick={() => selectTrack(tr.id)}
                  className="px-2 py-1.5 rounded bg-studio-bg hover:bg-[#1E2331] border border-studio-border hover:border-studio-marigold/60 text-left flex items-center justify-between gap-1"
                >
                  <span className="truncate text-[10px] font-medium text-slate-200">{tr.name}</span>
                  {tr.audioFx && (
                    <span className="text-[8px] px-1 rounded bg-studio-marigold/20 text-studio-marigold font-mono shrink-0">
                      EQ
                    </span>
                  )}
                </button>
              ))}
          </div>
        </div>

        <SubtitleStyleSection
          style={project.subtitleStyle}
          onPatch={(patch) =>
            void applyOps([{ op: "set_subtitle_style", patch }], "Updated subtitle style")
          }
        />
      </div>
    </aside>
  );
};

const SubtitleStyleSection: React.FC<{
  style: SubtitleStyle;
  onPatch: (patch: Partial<SubtitleStyle>) => void;
}> = ({ style, onPatch }) => (
  <div className="space-y-2.5 pt-2 border-t border-studio-border">
    <div className="text-[11px] font-semibold text-slate-300">Global Subtitle Style</div>
    <div className="grid grid-cols-2 gap-1">
      {(["alpine_marigold", "karaoke_pill", "minimal_cinema", "kinetic_pop"] as const).map((preset) => (
        <button
          key={preset}
          onClick={() => onPatch({ preset })}
          className={`py-1 px-2 rounded border text-[10px] capitalize ${
            style.preset === preset
              ? "bg-studio-marigold/20 border-studio-marigold text-studio-marigold font-semibold"
              : "bg-studio-bg border-studio-border text-slate-400 hover:text-slate-200"
          }`}
        >
          {preset.replace(/_/g, " ")}
        </button>
      ))}
    </div>
    <div>
      <div className="flex justify-between text-[10px] text-slate-400">
        <span>Vertical Position (Y%)</span>
        <span className="font-mono">{style.yPercent.toFixed(1)}%</span>
      </div>
      <input
        type="range"
        min={55}
        max={92}
        step={0.5}
        value={style.yPercent}
        onChange={(e) => onPatch({ yPercent: Number(e.target.value) })}
        className="w-full accent-studio-marigold"
      />
    </div>
    <div>
      <div className="flex justify-between text-[10px] text-slate-400">
        <span>Font Size (1080p)</span>
        <span className="font-mono">{style.fontSizePx}px</span>
      </div>
      <input
        type="range"
        min={32}
        max={72}
        step={2}
        value={style.fontSizePx}
        onChange={(e) => onPatch({ fontSizePx: Number(e.target.value) })}
        className="w-full accent-studio-marigold"
      />
    </div>
  </div>
);
