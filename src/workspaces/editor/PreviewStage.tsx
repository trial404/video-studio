import React, { useEffect, useMemo, useRef, useState } from "react";
import { Player, type PlayerRef } from "@remotion/player";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  ChevronLeft,
  ChevronRight,
  Grid3X3,
  BookOpen,
  Repeat,
  X,
  Pin,
  Activity,
  Volume2,
  VolumeX,
} from "lucide-react";
import { formatTimecode } from "@shared/frameMath";
import {
  EpisodeComposition,
  type EpisodeCompositionProps,
  resolveMediaUrl,
} from "../../remotion/EpisodeComposition";
import { getProjectDurationFrames, useStudioStore } from "../../state/useStudioStore";

export const PreviewStage: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const currentFrame = useStudioStore((s) => s.currentFrame);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const playbackRate = useStudioStore((s) => s.playbackRate);
  const playerVolume = useStudioStore((s) => s.playerVolume);
  const playerMuted = useStudioStore((s) => s.playerMuted);
  const loopRange = useStudioStore((s) => s.loopRange);
  const fastPreview = useStudioStore((s) => s.fastPreview);
  const draftTrackGains = useStudioStore((s) => s.draftTrackGains);
  const draftAudioFx = useStudioStore((s) => s.draftAudioFx);
  const safeZoneMode = useStudioStore((s) => s.safeZoneMode);
  const showRefDrawer = useStudioStore((s) => s.showRefDrawer);
  const previewBinAssetId = useStudioStore((s) => s.previewBinAssetId);
  const references = useStudioStore((s) => s.references);
  const selectedReference = useStudioStore((s) => s.selectedReference);

  const setCurrentFrame = useStudioStore((s) => s.setCurrentFrame);
  const setIsPlaying = useStudioStore((s) => s.setIsPlaying);
  const registerPlayerRef = useStudioStore((s) => s.registerPlayerRef);
  const setPlayerVolume = useStudioStore((s) => s.setPlayerVolume);
  const setPlayerMuted = useStudioStore((s) => s.setPlayerMuted);
  const togglePlayback = useStudioStore((s) => s.togglePlayback);
  const setLoopRange = useStudioStore((s) => s.setLoopRange);
  const cycleSafeZoneMode = useStudioStore((s) => s.cycleSafeZoneMode);
  const setShowRefDrawer = useStudioStore((s) => s.setShowRefDrawer);
  const setPreviewBinAssetId = useStudioStore((s) => s.setPreviewBinAssetId);
  const loadReferenceDetail = useStudioStore((s) => s.loadReferenceDetail);
  const applyOps = useStudioStore((s) => s.applyOps);

  const playerRef = useRef<PlayerRef | null>(null);
  const refVideoRef = useRef<HTMLVideoElement | null>(null);
  const lastPlayerFrameRef = useRef<number>(0);

  const [activeRefId, setActiveRefId] = useState<string>("");

  const fps = project?.meta.fps ?? 24;
  const durationInFrames = useMemo(() => getProjectDurationFrames(project), [project]);

  const previewAudioSync = useMemo(
    () => ({ isPlaying, playbackRate, playerVolume, playerMuted }),
    [isPlaying, playbackRate, playerVolume, playerMuted]
  );

  const inputProps = useMemo<EpisodeCompositionProps | null>(() => {
    if (!project) return null;
    const hasDraftGains = Object.keys(draftTrackGains).length > 0;
    const hasDraftFx = Object.keys(draftAudioFx).length > 0;
    const effectiveProject =
      hasDraftGains || hasDraftFx
        ? {
            ...project,
            tracks: project.tracks.map((tr) => {
              const nextGain = tr.id in draftTrackGains ? draftTrackGains[tr.id] : tr.gainDb;
              const trackFxKey = `track:${tr.id}`;
              const nextTrackFx = trackFxKey in draftAudioFx ? draftAudioFx[trackFxKey] : tr.audioFx;
              const nextItems = hasDraftFx
                ? tr.items.map((it) => {
                    const itemFxKey = `item:${it.id}`;
                    return it.type === "audio" && itemFxKey in draftAudioFx
                      ? { ...it, audioFx: draftAudioFx[itemFxKey] }
                      : it;
                  })
                : tr.items;
              return {
                ...tr,
                ...(nextGain !== undefined ? { gainDb: nextGain } : {}),
                ...(nextTrackFx !== undefined ? { audioFx: nextTrackFx } : {}),
                items: nextItems,
              };
            }),
          }
        : project;
    return {
      project: effectiveProject,
      mediaBaseUrl: "",
      renderMode: "proxy",
      fastPreview,
      previewAudioSync,
    };
  }, [project, fastPreview, draftTrackGains, draftAudioFx, previewAudioSync]);

  // Register player ref with store for synchronous audio-unlocked playback
  useEffect(() => {
    registerPlayerRef(playerRef.current);
    return () => registerPlayerRef(null);
  }, [registerPlayerRef, project?.projectId]);

  // Compute active unmuted audio tracks at playhead
  const activeAudioTracks = useMemo(() => {
    const active = { LIVE: false, VO: false, MUSIC: false, AIR: false };
    if (!project) return active;
    const map: Record<string, keyof typeof active> = {
      A1_LIVE: "LIVE",
      A2_VO: "VO",
      A3_MUSIC: "MUSIC",
      A4_SFX: "AIR",
      A5_SFX: "AIR",
      A6_SFX: "AIR",
      A7_SFX: "AIR",
      A8_SFX: "AIR",
    };
    for (const track of project.tracks) {
      const key = map[track.id];
      if (!key || track.muted) continue;
      const hasClip = track.items.some(
        (item) =>
          !item.muted &&
          currentFrame >= item.startFrame &&
          currentFrame < item.startFrame + item.durationInFrames
      );
      if (hasClip) active[key] = true;
    }
    return active;
  }, [project, currentFrame]);

  const anyActiveAudio =
    activeAudioTracks.LIVE ||
    activeAudioTracks.VO ||
    activeAudioTracks.MUSIC ||
    activeAudioTracks.AIR;

  // Sync store currentFrame -> Remotion Player
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    if (Math.abs(lastPlayerFrameRef.current - currentFrame) >= 1) {
      player.seekTo(Math.min(currentFrame, durationInFrames - 1));
      lastPlayerFrameRef.current = currentFrame;
    }
  }, [currentFrame, durationInFrames]);

  // Sync store isPlaying -> Remotion Player
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    if (isPlaying && !player.isPlaying()) {
      player.play();
    } else if (!isPlaying && player.isPlaying()) {
      player.pause();
    }
  }, [isPlaying]);

  // Listen to Remotion Player frameupdate / play / pause
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;

    const onFrameUpdate = (e: { detail: { frame: number } }) => {
      const f = Math.round(e.detail.frame);
      lastPlayerFrameRef.current = f;
      if (loopRange && f >= loopRange.endFrame) {
        player.seekTo(loopRange.startFrame);
        lastPlayerFrameRef.current = loopRange.startFrame;
        setCurrentFrame(loopRange.startFrame);
        return;
      }
      setCurrentFrame(f);
    };
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);

    player.addEventListener("frameupdate", onFrameUpdate);
    player.addEventListener("play", onPlay);
    player.addEventListener("pause", onPause);
    return () => {
      player.removeEventListener("frameupdate", onFrameUpdate);
      player.removeEventListener("play", onPlay);
      player.removeEventListener("pause", onPause);
    };
  }, [loopRange, setCurrentFrame, setIsPlaying, project?.projectId]);

  // Choose default pinned reference for Side-by-Side Drawer
  useEffect(() => {
    const pinned = project?.references.pinnedRefIds ?? [];
    const candidate = pinned[0] ?? references[0]?.refId ?? "";
    if (!activeRefId && candidate) {
      setActiveRefId(candidate);
      void loadReferenceDetail(candidate);
    }
  }, [project?.references.pinnedRefIds, references, activeRefId, loadReferenceDetail]);

  const previewBinAsset = previewBinAssetId ? project?.assets[previewBinAssetId] : null;
  const activeRefSummary = references.find((r) => r.refId === activeRefId);
  const ghostVisible = Boolean(project?.references.ghostPacing?.visible);

  const toggleGhostRuler = async () => {
    if (!project || !activeRefId) return;
    await applyOps(
      [
        {
          op: "set_ghost_pacing",
          ghostPacing: ghostVisible
            ? null
            : { refId: activeRefId, anchorFrame: currentFrame, visible: true },
        },
      ],
      ghostVisible ? "Disabled Ghost Pacing Ruler" : `Aligned Ghost Pacing (${activeRefId})`
    );
  };

  const pinRefAtPlayhead = async () => {
    if (!project || !activeRefId) return;
    await applyOps(
      [
        {
          op: "pin_reference",
          pin: {
            id: `pin_${Date.now().toString(36)}`,
            refId: activeRefId,
            anchorType: "frame",
            frame: currentFrame,
            aspect: "pacing",
            note: `Reference ${activeRefSummary?.title ?? activeRefId}`,
          },
          addToPinnedRefs: true,
        },
      ],
      `Pinned ${activeRefId} at ${formatTimecode(currentFrame, fps)}`
    );
  };

  return (
    <div className="flex-1 min-w-0 bg-studio-bg flex flex-col h-full overflow-hidden">
      {/* Main Stage Area */}
      <div className="flex-1 min-h-0 flex items-center justify-center gap-4 p-3 overflow-hidden relative">
        {/* Bin Asset Quick Preview Modal Overlay */}
        {previewBinAsset && (
          <div className="absolute inset-3 z-30 bg-black/90 border border-studio-border rounded-lg flex flex-col items-center justify-center p-4">
            <div className="w-full flex items-center justify-between mb-2">
              <div className="text-xs font-medium text-slate-200 flex items-center gap-2">
                <span className="px-1.5 py-0.5 rounded bg-studio-marigold/20 text-studio-marigold text-[10px]">
                  BIN PREVIEW
                </span>
                <span>{previewBinAsset.filename}</span>
                {previewBinAsset.shotLog?.heroRank && (
                  <span className="text-studio-marigold">★ HERO #{previewBinAsset.shotLog.heroRank}</span>
                )}
              </div>
              <button
                onClick={() => setPreviewBinAssetId(null)}
                className="p-1 rounded bg-[#1E222B] hover:bg-slate-700 text-slate-300"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0 flex items-center justify-center">
              {previewBinAsset.kind === "photo" ? (
                <img
                  src={resolveMediaUrl(previewBinAsset.proxyPath)}
                  alt={previewBinAsset.filename}
                  className="max-h-full max-w-full object-contain rounded"
                />
              ) : (
                <video
                  src={resolveMediaUrl(previewBinAsset.proxyPath)}
                  controls
                  autoPlay
                  className="max-h-full max-w-full rounded"
                />
              )}
            </div>
            {previewBinAsset.shotLog?.summary && (
              <p className="text-xs text-slate-400 mt-2 max-w-lg text-center">
                {previewBinAsset.shotLog.summary}
              </p>
            )}
          </div>
        )}

        {/* Active 9:16 Remotion Player */}
        <div className="h-full max-h-full aspect-[9/16] relative bg-black rounded-lg overflow-hidden border border-studio-border shadow-2xl flex items-center justify-center">
          {project && inputProps ? (
            <Player
              ref={playerRef}
              component={EpisodeComposition}
              inputProps={inputProps}
              durationInFrames={durationInFrames}
              compositionWidth={1080}
              compositionHeight={1920}
              fps={fps}
              playbackRate={Math.max(0.25, Math.abs(playbackRate))}
              numberOfSharedAudioTags={16}
              style={{ width: "100%", height: "100%" }}
              acknowledgeRemotionLicense
            />
          ) : (
            <div className="text-xs text-slate-500 text-center px-6">
              No active episode loaded.
            </div>
          )}

          {/* Safe-Zone Overlay */}
          {safeZoneMode !== "off" && (
            <div className="pointer-events-none absolute inset-0 z-20">
              {safeZoneMode === "reels" && (
                <>
                  {/* Top 14% status & header chrome */}
                  <div className="absolute top-0 inset-x-0 h-[14%] bg-red-500/20 border-b border-dashed border-red-400/70 flex items-end justify-center pb-0.5">
                    <span className="text-[9px] font-mono text-red-200">Reels / Trial Reels · 14%</span>
                  </div>
                  {/* Right icon rail */}
                  <div className="absolute top-[38%] bottom-[24%] right-0 w-[16%] bg-red-500/20 border-l border-dashed border-red-400/70 flex flex-col items-center justify-end gap-[6%] pb-[6%]">
                    {["♡", "💬", "↗", "⋯"].map((g) => (
                      <span key={g} className="w-[46%] aspect-square rounded-full bg-black/45 text-white/85 text-[10px] flex items-center justify-center">
                        {g}
                      </span>
                    ))}
                  </div>
                  {/* Bottom 24% caption, handle & audio ticker dead zone */}
                  <div className="absolute bottom-0 inset-x-0 h-[24%] bg-red-500/25 border-t border-dashed border-studio-marigold/90 flex flex-col justify-between pt-1 pb-[5%] px-[5%]">
                    <span className="self-center text-[9px] font-mono text-studio-marigold">
                      Captions stay above this line (y ≤ 76%)
                    </span>
                    <div className="space-y-1 w-[72%]">
                      <div className="flex items-center gap-1">
                        <span className="w-4 h-4 rounded-full bg-white/60" />
                        <span className="h-1.5 w-16 rounded bg-white/60" />
                      </div>
                      <span className="block h-1.5 w-full rounded bg-white/40" />
                      <span className="block h-1.5 w-2/3 rounded bg-white/30" />
                    </div>
                  </div>
                </>
              )}
              {safeZoneMode === "grid34" && (
                <>
                  {/* 3:4 IG Profile Grid center crop (75% height = 12.5% top/bottom bars) */}
                  <div className="absolute top-0 inset-x-0 h-[12.5%] bg-black/55 border-b border-studio-marigold/80" />
                  <div className="absolute bottom-0 inset-x-0 h-[12.5%] bg-black/55 border-t border-studio-marigold/80 flex items-center justify-center">
                    <span className="text-[9px] font-mono text-studio-marigold">3:4 IG GRID CROP</span>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Loop range pill */}
          {loopRange && (
            <div className="absolute top-2 left-2 z-20 flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-studio-ref/90 text-white text-[10px] font-mono">
              <Repeat className="w-3 h-3" />
              <span>
                {formatTimecode(loopRange.startFrame, fps)}–{formatTimecode(loopRange.endFrame, fps)}
              </span>
              <button onClick={() => setLoopRange(null)} className="hover:text-black">
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        {/* Collapsible Side-by-Side Reference Mini-Player (R) */}
        {showRefDrawer && (
          <div className="h-full w-[260px] shrink-0 bg-studio-panel border border-studio-border rounded-lg flex flex-col overflow-hidden">
            <div className="px-2.5 py-2 border-b border-studio-border flex items-center justify-between">
              <span className="text-[11px] font-semibold text-studio-ref flex items-center gap-1">
                <BookOpen className="w-3.5 h-3.5" /> Reference Compare
              </span>
              <button
                onClick={() => setShowRefDrawer(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="p-2 border-b border-studio-border">
              <select
                value={activeRefId}
                onChange={(e) => {
                  setActiveRefId(e.target.value);
                  if (e.target.value) void loadReferenceDetail(e.target.value);
                }}
                className="w-full bg-studio-bg border border-studio-border rounded px-2 py-1 text-xs text-slate-200 focus:outline-none focus:border-studio-ref"
              >
                <option value="">Select Craft Card…</option>
                {references.map((r) => (
                  <option key={r.refId} value={r.refId}>
                    {r.title} ({r.durationSec.toFixed(1)}s)
                  </option>
                ))}
              </select>
            </div>

            <div className="flex-1 min-h-0 flex flex-col p-2 gap-2 overflow-y-auto">
              {activeRefSummary ? (
                <>
                  <div className="aspect-[9/16] max-h-[260px] mx-auto bg-black rounded overflow-hidden border border-studio-border">
                    <video
                      ref={refVideoRef}
                      src={resolveMediaUrl(activeRefSummary.excerptProxyPath)}
                      controls
                      loop
                      className="w-full h-full object-contain"
                    />
                  </div>
                  <div className="text-[11px] text-slate-300 leading-snug">
                    {activeRefSummary.humanNote || "No editorial note."}
                  </div>
                  <div className="grid grid-cols-2 gap-1 text-[10px] font-mono text-slate-400">
                    <div className="bg-studio-bg p-1.5 rounded border border-studio-border">
                      ASL: <span className="text-slate-100">{activeRefSummary.avgShotLengthSec.toFixed(2)}s</span>
                    </div>
                    <div className="bg-studio-bg p-1.5 rounded border border-studio-border">
                      Curve: <span className="text-slate-100">{activeRefSummary.pacingCurve}</span>
                    </div>
                  </div>
                  {selectedReference?.refId === activeRefSummary.refId && (
                    <div className="text-[10px] text-slate-400 bg-studio-bg p-1.5 rounded border border-studio-border space-y-0.5">
                      <div>
                        Cuts: <span className="text-slate-200">{selectedReference.telemetry.cuts.length}</span> ·
                        WPS: <span className="text-slate-200">{selectedReference.telemetry.captions.wordsPerSecond.toFixed(1)}</span>
                      </div>
                      <div>
                        Voice/Music Overlap:{" "}
                        <span className="text-studio-music">
                          {selectedReference.telemetry.audio.voiceMusicOverlapSec.toFixed(2)}s
                        </span>
                      </div>
                    </div>
                  )}
                  <div className="flex gap-1.5 mt-auto">
                    <button
                      onClick={pinRefAtPlayhead}
                      className="flex-1 text-[10px] py-1 px-2 rounded bg-studio-ref/20 hover:bg-studio-ref/30 text-studio-ref border border-studio-ref/40 flex items-center justify-center gap-1"
                    >
                      <Pin className="w-3 h-3" /> Pin
                    </button>
                    <button
                      onClick={toggleGhostRuler}
                      className={`flex-1 text-[10px] py-1 px-2 rounded border flex items-center justify-center gap-1 ${
                        ghostVisible
                          ? "bg-studio-marigold/20 border-studio-marigold text-studio-marigold"
                          : "bg-studio-bg border-studio-border text-slate-300 hover:text-white"
                      }`}
                    >
                      <Activity className="w-3 h-3" /> Ghost Ruler
                    </button>
                  </div>
                </>
              ) : (
                <div className="text-xs text-slate-500 text-center py-8">
                  No Craft Cards in Reference Vault yet. Add one in Tab 3.
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Transport & Overlay Bar */}
      <div className="min-h-10 shrink-0 bg-studio-panel border-t border-studio-border px-2 py-1 flex flex-wrap items-center justify-between gap-1 whitespace-nowrap">
        <div className="flex items-center gap-2 font-mono text-xs">
          <span className="text-studio-marigold font-semibold">
            {formatTimecode(currentFrame, fps)}
          </span>
          <span className="text-slate-600">/</span>
          <span className="text-slate-400">{formatTimecode(durationInFrames, fps)}</span>
          <span className="text-[10px] text-slate-500 ml-1">f{currentFrame}</span>
          {playbackRate !== 1 && (
            <span className="text-[10px] px-1.5 py-0.2 rounded bg-studio-marigold/20 text-studio-marigold">
              {playbackRate}x
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            onClick={() => setCurrentFrame(Math.max(0, currentFrame - 10))}
            title="-10 frames (Shift+Left)"
            className="p-1.5 rounded hover:bg-[#1E222B] text-slate-400 hover:text-white"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setCurrentFrame(Math.max(0, currentFrame - 1))}
            title="-1 frame (Left)"
            className="p-1.5 rounded hover:bg-[#1E222B] text-slate-400 hover:text-white"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={(e) => togglePlayback(e)}
            title="Play / Pause (Space)"
            className="px-3 py-1 rounded bg-studio-marigold text-black font-semibold hover:bg-amber-400 transition-colors flex items-center gap-1"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          </button>
          <button
            onClick={() => setCurrentFrame(Math.min(durationInFrames - 1, currentFrame + 1))}
            title="+1 frame (Right)"
            className="p-1.5 rounded hover:bg-[#1E222B] text-slate-400 hover:text-white"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setCurrentFrame(Math.min(durationInFrames - 1, currentFrame + 10))}
            title="+10 frames (Shift+Right)"
            className="p-1.5 rounded hover:bg-[#1E222B] text-slate-400 hover:text-white"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          {/* Active Audio Track Pills */}
          <div className="hidden 2xl:flex items-center gap-1 text-[9px] font-mono">
            {anyActiveAudio ? (
              <>
                <span
                  className={`px-1.5 py-0.5 rounded border ${
                    activeAudioTracks.LIVE
                      ? "bg-studio-live/20 border-studio-live text-studio-live font-semibold"
                      : "bg-studio-bg border-studio-border/60 text-slate-600"
                  }`}
                >
                  LIVE
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded border ${
                    activeAudioTracks.VO
                      ? "bg-studio-vo/20 border-studio-vo text-studio-vo font-semibold"
                      : "bg-studio-bg border-studio-border/60 text-slate-600"
                  }`}
                >
                  VO
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded border ${
                    activeAudioTracks.MUSIC
                      ? "bg-studio-music/20 border-studio-music text-studio-music font-semibold"
                      : "bg-studio-bg border-studio-border/60 text-slate-600"
                  }`}
                >
                  MUSIC
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded border ${
                    activeAudioTracks.AIR
                      ? "bg-slate-600/30 border-slate-400 text-slate-200 font-semibold"
                      : "bg-studio-bg border-studio-border/60 text-slate-600"
                  }`}
                >
                  AIR
                </span>
              </>
            ) : (
              <span className="px-1.5 py-0.5 rounded bg-studio-bg border border-studio-border text-slate-500">
                Silent at playhead
              </span>
            )}
          </div>

          {/* Speaker Mute + Volume Slider */}
          <div className="flex items-center gap-1 bg-studio-bg border border-studio-border rounded px-1.5 py-0.5">
            <button
              onClick={() => setPlayerMuted(!playerMuted)}
              title={playerMuted ? "Unmute Preview" : "Mute Preview"}
              className="text-slate-300 hover:text-white"
            >
              {playerMuted || playerVolume === 0 ? (
                <VolumeX className="w-3.5 h-3.5 text-red-400" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 text-studio-marigold" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={playerMuted ? 0 : playerVolume}
              onChange={(e) => setPlayerVolume(Number(e.target.value))}
              title={`Preview Volume (${Math.round((playerMuted ? 0 : playerVolume) * 100)}%)`}
              className="w-10 2xl:w-14 accent-studio-marigold"
            />
          </div>

          <button
            onClick={cycleSafeZoneMode}
            title="Toggle IG Reels / 3:4 Grid Safe Zones"
            className={`text-[11px] px-2 py-1 rounded border flex items-center gap-1 transition-colors ${
              safeZoneMode !== "off"
                ? "bg-studio-marigold/20 border-studio-marigold text-studio-marigold"
                : "bg-studio-bg border-studio-border text-slate-400 hover:text-white"
            }`}
          >
            <Grid3X3 className="w-3 h-3" />
            <span>
              {safeZoneMode === "off" ? "Safe Zones" : safeZoneMode === "reels" ? "IG Reels" : "3:4 Grid"}
            </span>
          </button>
          <button
            onClick={() => setShowRefDrawer(!showRefDrawer)}
            title="Side-by-Side Reference Mini-Player (R)"
            className={`text-[11px] px-2 py-1 rounded border flex items-center gap-1 transition-colors ${
              showRefDrawer
                ? "bg-studio-ref/20 border-studio-ref text-studio-ref"
                : "bg-studio-bg border-studio-border text-slate-400 hover:text-white"
            }`}
          >
            <BookOpen className="w-3 h-3" />
            <span>Ref (R)</span>
          </button>
        </div>
      </div>
    </div>
  );
};
