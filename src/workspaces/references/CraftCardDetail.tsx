import { Blueprint } from "./Blueprint";
import React, { useEffect, useRef, useState } from "react";
import { Pin, Activity, Film, Volume2, Sparkles, Clock } from "lucide-react";
import type { ReferenceCard } from "@shared/refSchema";
import { resolveMediaUrl } from "../../utils/mediaUrl";
import { useStudioStore } from "../../state/useStudioStore";

export const CraftCardDetail: React.FC<{ card: ReferenceCard }> = ({ card }) => {
  const project = useStudioStore((s) => s.project);
  const currentFrame = useStudioStore((s) => s.currentFrame);
  const applyOps = useStudioStore((s) => s.applyOps);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const setShowRefDrawer = useStudioStore((s) => s.setShowRefDrawer);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [dualPeaks, setDualPeaks] = useState<{ vocals: number[]; music: number[] } | null>(null);

  useEffect(() => {
    if (!card.files.peaksPath) return;
    let cancelled = false;
    fetch(resolveMediaUrl(card.files.peaksPath))
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const vocals = Array.isArray(data.vocals)
          ? data.vocals
          : Array.isArray(data.vocals?.max) ? data.vocals.max : Array.isArray(data.channels?.[0])
            ? data.channels[0]
            : [];
        const music = Array.isArray(data.music)
          ? data.music
          : Array.isArray(data.music?.max) ? data.music.max : Array.isArray(data.channels?.[1])
            ? data.channels[1]
            : [];
        setDualPeaks({ vocals, music });
      })
      .catch(() => {
        // ignore missing peaks
      });
    return () => {
      cancelled = true;
    };
  }, [card.files.peaksPath]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !dualPeaks) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const drawBand = (arr: number[], yCenter: number, bandH: number, color: string) => {
      if (arr.length === 0) return;
      ctx.fillStyle = color;
      const maxVal = Math.max(1, ...arr.slice(0, 500));
      const norm = maxVal > 1.5 ? 127 : 1;
      const step = arr.length / w;
      for (let x = 0; x < w; x++) {
        const v = Math.min(1, Math.abs(arr[Math.min(arr.length - 1, Math.floor(x * step))]) / norm);
        const bh = Math.max(1.5, v * bandH);
        ctx.fillRect(x, yCenter - bh / 2, 1, bh);
      }
    };

    // Top band: Vocals (#38BDF8), Bottom band: Music/SFX (#34D399)
    drawBand(dualPeaks.vocals, h * 0.28, h * 0.42, "#38BDF8");
    drawBand(dualPeaks.music, h * 0.74, h * 0.42, "#34D399");
  }, [dualPeaks]);

  const mapTagToAspect = (tag?: string): "opener" | "audio-segue" | "transition" | "captions" | "pacing" | "collage" | "depth-title" | "story" => {
    switch (tag) {
      case "opener":
      case "audio-segue":
      case "transition":
      case "captions":
      case "pacing":
      case "collage":
      case "depth-title":
        return tag;
      case "mode-1-story":
      case "story-arc":
      case "color":
        return "story";
      default:
        return "pacing";
    }
  };

  const pinToEpisode = async () => {
    if (!project) return;
    await applyOps(
      [
        {
          op: "pin_reference",
          pin: {
            id: `pin_${Date.now().toString(36)}`,
            refId: card.refId,
            anchorType: "frame",
            frame: currentFrame,
            aspect: mapTagToAspect(card.tags[0]),
            note: card.humanNote || card.title,
          },
          addToPinnedRefs: true,
        },
      ],
      `Pinned Craft Card "${card.title}" to episode`
    );
    setShowRefDrawer(true);
    setActiveTab("editor");
  };

  return (
    <div className="flex-1 min-w-0 bg-studio-panel border border-studio-border rounded-lg flex flex-col overflow-hidden">
      <div className="px-4 py-3 border-b border-studio-border flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">{card.title}</h2>
          <div className="text-[11px] text-slate-400 flex items-center gap-2 mt-0.5">
            {card.creator && <span>@{card.creator}</span>}
            <span className="font-mono">{card.durationSec.toFixed(1)}s</span>
            <span className="font-mono">{card.telemetry.aspectRatio} · {card.telemetry.fps.toFixed(3)}fps</span>
          </div>
        </div>
        <button
          onClick={pinToEpisode}
          disabled={!project}
          className="px-3 py-1.5 rounded bg-studio-ref hover:bg-rose-500 text-white font-semibold text-xs flex items-center gap-1.5 disabled:opacity-40"
        >
          <Pin className="w-3.5 h-3.5" /> Pin to Active Episode
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <Blueprint key={card.refId} card={card}/>
        <div>
          {/* Craft Telemetry */}
          <div className="flex-1 min-w-0 space-y-3 text-xs">
            <div className="flex flex-wrap gap-1.5">
              {card.tags.map((tag) => (
                <span
                  key={tag}
                  className="text-[10px] uppercase font-semibold px-2 py-0.5 rounded bg-studio-ref/15 text-studio-ref border border-studio-ref/30"
                >
                  {tag}
                </span>
              ))}
            </div>

            {card.humanNote && (
              <div className="p-2.5 rounded bg-studio-bg border border-studio-border text-slate-200 leading-relaxed">
                {card.humanNote}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
              <div className="bg-studio-bg border border-studio-border rounded p-2">
                <div className="text-[10px] text-slate-400 flex items-center gap-1">
                  <Clock className="w-3 h-3" /> Avg Shot
                </div>
                <div className="text-sm font-semibold text-white mt-0.5">
                  {card.telemetry.avgShotLengthSec.toFixed(2)}s
                </div>
              </div>
              <div className="bg-studio-bg border border-studio-border rounded p-2">
                <div className="text-[10px] text-slate-400 flex items-center gap-1">
                  <Activity className="w-3 h-3" /> Pacing
                </div>
                <div className="text-xs font-semibold text-studio-marigold mt-1 truncate">
                  {card.telemetry.pacingCurve}
                </div>
              </div>
              <div className="bg-studio-bg border border-studio-border rounded p-2">
                <div className="text-[10px] text-slate-400 flex items-center gap-1">
                  <Volume2 className="w-3 h-3" /> V/M Overlap
                </div>
                <div className="text-sm font-semibold text-studio-music mt-0.5">
                  {card.telemetry.audio.voiceMusicOverlapSec.toFixed(2)}s
                </div>
              </div>
              <div className="bg-studio-bg border border-studio-border rounded p-2">
                <div className="text-[10px] text-slate-400 flex items-center gap-1">
                  <Sparkles className="w-3 h-3" /> Captions
                </div>
                <div className="text-sm font-semibold text-studio-live mt-0.5">
                  {card.telemetry.captions.wordsPerSecond.toFixed(1)} w/s
                </div>
              </div>
            </div>

            {/* Dual Vocal / Music Waveform */}
            <div className="bg-studio-bg border border-studio-border rounded p-2.5 space-y-1">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-studio-live font-medium">● Vocals Stem</span>
                <span className="text-studio-music font-medium">● Music / SFX Stem</span>
              </div>
              <canvas
                ref={canvasRef}
                width={520}
                height={68}
                className="w-full h-[68px] rounded bg-[#0A0C10]"
              />
            </div>

            {/* Dominant Palette */}
            {card.telemetry.dominantHexPalette.length > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-[10px] uppercase text-slate-400">Palette</span>
                <div className="flex gap-1.5">
                  {card.telemetry.dominantHexPalette.map((hex) => (
                    <div key={hex} className="flex items-center gap-1 bg-studio-bg px-1.5 py-0.5 rounded border border-studio-border">
                      <span className="w-3 h-3 rounded-sm" style={{ backgroundColor: hex }} />
                      <span className="font-mono text-[10px] text-slate-300">{hex}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Contact Filmstrip */}
        {card.files.filmstripPath && (
          <div className="space-y-1.5">
            <div className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
              <Film className="w-3 h-3" /> Cut Filmstrip
            </div>
            <div className="bg-black border border-studio-border rounded overflow-x-auto p-1">
              <img
                src={resolveMediaUrl(card.files.filmstripPath)}
                alt="Filmstrip"
                className="h-28 max-w-none rounded"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
