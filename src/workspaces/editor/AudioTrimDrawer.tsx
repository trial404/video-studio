import React, { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin from "wavesurfer.js/dist/plugins/regions.esm.js";
import TimelinePlugin from "wavesurfer.js/dist/plugins/timeline.esm.js";
import { X, Play, Pause, ZoomIn, ZoomOut, Check, Scissors } from "lucide-react";
import { formatTimecode, framesToSec, secToFrames } from "@shared/frameMath";
import { findItemById, useStudioStore } from "../../state/useStudioStore";
import { resolveMediaUrl } from "../../utils/mediaUrl";

export const AudioTrimDrawer: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const trimDrawerItemId = useStudioStore((s) => s.trimDrawerItemId);
  const setTrimDrawerItemId = useStudioStore((s) => s.setTrimDrawerItemId);
  const applyOps = useStudioStore((s) => s.applyOps);

  const waveContainerRef = useRef<HTMLDivElement | null>(null);
  const timelineContainerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [zoomPxPerSec, setZoomPxPerSec] = useState(90);
  const [trimStartSec, setTrimStartSec] = useState(0);
  const [trimEndSec, setTrimEndSec] = useState(1);
  const [ready, setReady] = useState(false);

  const item = findItemById(project, trimDrawerItemId);
  const fps = project?.meta.fps ?? 24;

  const isAudioOrVideo = item && (item.type === "audio" || item.type === "video");
  const asset = isAudioOrVideo && project ? project.assets[item.assetId] : null;
  const audioPath = asset?.cache?.cleanedStemWav || asset?.proxyPath || "";

  useEffect(() => {
    if (!item || !isAudioOrVideo || !asset || !audioPath) return;
    const initStart = framesToSec(item.trimBeforeFrames, fps);
    const initEnd = framesToSec(item.trimBeforeFrames + item.durationInFrames, fps);
    setTrimStartSec(initStart);
    setTrimEndSec(Math.max(initStart + 0.1, initEnd));
    setReady(false);

    if (!waveContainerRef.current || !timelineContainerRef.current) return;

    const regions = RegionsPlugin.create();
    const timeline = TimelinePlugin.create({
      container: timelineContainerRef.current,
      height: 20,
      timeInterval: 0.5,
      primaryLabelInterval: 1,
      style: { fontSize: "10px", color: "#94a3b8" },
    });

    const ws = WaveSurfer.create({
      container: waveContainerRef.current,
      waveColor: item.trackId === "A1_LIVE" ? "#38BDF8" : item.trackId === "A2_VO" ? "#A78BFA" : "#34D399",
      progressColor: "#FFA526",
      cursorColor: "#FFA526",
      height: 112,
      minPxPerSec: zoomPxPerSec,
      normalize: true,
      url: resolveMediaUrl(audioPath),
      plugins: [regions, timeline],
    });
    wsRef.current = ws;

    ws.on("ready", () => {
      setReady(true);
      const dur = ws.getDuration() || initEnd;
      const clampedStart = Math.min(initStart, Math.max(0, dur - 0.1));
      const clampedEnd = Math.min(dur, Math.max(clampedStart + 0.1, initEnd));
      setTrimStartSec(clampedStart);
      setTrimEndSec(clampedEnd);

      regions.clearRegions();
      const region = regions.addRegion({
        start: clampedStart,
        end: clampedEnd,
        color: "rgba(255, 165, 38, 0.22)",
        drag: true,
        resize: true,
      });

      region.on("update-end", () => {
        setTrimStartSec(region.start);
        setTrimEndSec(region.end);
      });
    });

    ws.on("play", () => setIsPlaying(true));
    ws.on("pause", () => setIsPlaying(false));
    ws.on("finish", () => setIsPlaying(false));

    return () => {
      ws.destroy();
      wsRef.current = null;
    };
  }, [item?.id, audioPath, fps]);

  useEffect(() => {
    if (wsRef.current && ready) {
      wsRef.current.zoom(zoomPxPerSec);
    }
  }, [zoomPxPerSec, ready]);

  if (!trimDrawerItemId || !item || !isAudioOrVideo || !asset) return null;

  const newTrimBeforeFrames = secToFrames(trimStartSec, fps);
  const newDurationFrames = Math.max(1, secToFrames(trimEndSec - trimStartSec, fps));

  const handleApplyTrim = async () => {
    await applyOps(
      [
        {
          op: "trim_item",
          itemId: item.id,
          trimBeforeFrames: newTrimBeforeFrames,
          durationInFrames: newDurationFrames,
          trimLinkedAudio: item.type === "video",
        },
      ],
      `Precision audio trim on ${asset.filename} (${newDurationFrames}f)`
    );
    setTrimDrawerItemId(null);
  };

  return (
    <div className="fixed inset-x-0 bottom-0 z-50 bg-studio-panel border-t-2 border-studio-marigold shadow-2xl p-3">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <Scissors className="w-4 h-4 text-studio-marigold" />
          <span className="text-xs font-semibold text-white">
            Precision Breath / Wind Trimmer — {asset.filename}
          </span>
          <span className="text-[11px] font-mono text-slate-400">
            In: {formatTimecode(newTrimBeforeFrames, fps)} · Dur: {formatTimecode(newDurationFrames, fps)} ({newDurationFrames}f)
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => wsRef.current?.playPause()}
            className="px-2.5 py-1 rounded bg-[#1E222B] hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {isPlaying ? "Pause" : "Play Clip Audio"}
          </button>
          <button
            onClick={() => {
              const ws = wsRef.current;
              if (!ws) return;
              ws.setTime(trimStartSec);
              void ws.play();
              const checkEnd = (currentTime: number) => {
                if (currentTime >= trimEndSec) {
                  ws.pause();
                  ws.un("timeupdate", checkEnd);
                }
              };
              ws.on("timeupdate", checkEnd);
            }}
            className="px-2.5 py-1 rounded bg-studio-marigold/20 hover:bg-studio-marigold/30 text-studio-marigold border border-studio-marigold/40 text-xs flex items-center gap-1"
          >
            <Play className="w-3.5 h-3.5" />
            Play Selected Trim
          </button>
          <button
            onClick={() => setZoomPxPerSec((z) => Math.max(30, z - 30))}
            className="p-1.5 rounded bg-[#1E222B] hover:bg-slate-700 text-slate-300"
            title="Zoom out waveform"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setZoomPxPerSec((z) => Math.min(400, z + 40))}
            className="p-1.5 rounded bg-[#1E222B] hover:bg-slate-700 text-slate-300"
            title="Zoom in waveform"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleApplyTrim}
            className="px-3 py-1 rounded bg-studio-marigold hover:bg-amber-400 text-black font-semibold text-xs flex items-center gap-1"
          >
            <Check className="w-3.5 h-3.5" /> Apply Trim
          </button>
          <button
            onClick={() => setTrimDrawerItemId(null)}
            className="p-1.5 rounded hover:bg-[#1E222B] text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="bg-studio-bg border border-studio-border rounded p-2">
        <div ref={waveContainerRef} className="w-full" />
        <div ref={timelineContainerRef} className="w-full mt-1" />
      </div>
    </div>
  );
};
