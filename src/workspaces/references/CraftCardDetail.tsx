import { Blueprint, turnStyle } from "./Blueprint";
import { ReferenceLensPanel } from "./ReferenceLensPanel";
import React, { useEffect, useRef, useState } from "react";
import { Pin, Activity, Film, Volume2, Sparkles, Clock } from "lucide-react";
import type { AudioContract, FormatEngine, ReferenceCard, RefSlotSpec } from "@shared/refSchema";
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
  const refreshReferences = useStudioStore((s) => s.refreshReferences);
  const loadReferenceDetail = useStudioStore((s) => s.loadReferenceDetail);

  const [formatEngine, setFormatEngine] = useState<string>(card.formatEngine ?? "");
  const [audioContract, setAudioContract] = useState<string>(card.audioContract ?? "");
  const [matchMode, setMatchMode] = useState<string>(card.humanSpec?.matchMode ?? "");
  const [whySaved, setWhySaved] = useState(card.humanSpec?.whySaved || card.humanNote || "");
  const [unifyingLaw, setUnifyingLaw] = useState(card.humanSpec?.unifyingLaw || "");
  const [allowableSubs, setAllowableSubs] = useState(card.humanSpec?.allowableSubstitutions || "");
  const [hardDisqualifiers, setHardDisqualifiers] = useState(card.humanSpec?.hardDisqualifiers || "");
  const [saveState, setSaveState] = useState("");
  const [showSlotSpecs, setShowSlotSpecs] = useState(false);
  const [slotDrafts, setSlotDrafts] = useState<Record<number, { visualIntent: string; emotionalBeat: string; mustHave: string; rejectIf: string; saved?: string }>>({});

  useEffect(() => {
    setFormatEngine(card.formatEngine ?? "");
    setAudioContract(card.audioContract ?? "");
    setMatchMode(card.humanSpec?.matchMode ?? "");
    setWhySaved(card.humanSpec?.whySaved || card.humanNote || "");
    setUnifyingLaw(card.humanSpec?.unifyingLaw || "");
    setAllowableSubs(card.humanSpec?.allowableSubstitutions || "");
    setHardDisqualifiers(card.humanSpec?.hardDisqualifiers || "");
    setSaveState("");
    setSlotDrafts({});
  }, [card.refId]);

  const saveSingleSlotSpec = async (slotIndex: number) => {
    const existing = card.slotSpecs?.find((s) => s.slotIndex === slotIndex);
    const d = slotDrafts[slotIndex] ?? {
      visualIntent: existing?.visualIntent ?? "",
      emotionalBeat: existing?.emotionalBeat ?? "",
      mustHave: existing?.mustHave ?? "",
      rejectIf: existing?.rejectIf ?? "",
    };
    setSlotDrafts((prev) => ({ ...prev, [slotIndex]: { ...d, saved: "Saving…" } }));
    try {
      const res = await fetch(`/api/references/${encodeURIComponent(card.refId)}/slot-spec`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotIndex,
          visualIntent: d.visualIntent.trim(),
          emotionalBeat: d.emotionalBeat.trim() || undefined,
          mustHave: d.mustHave.trim(),
          rejectIf: d.rejectIf.trim(),
          updatedBy: "human",
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error || res.statusText);
      await loadReferenceDetail(card.refId);
      setSlotDrafts((prev) => ({ ...prev, [slotIndex]: { ...d, saved: "✓ Saved" } }));
    } catch (e: any) {
      setSlotDrafts((prev) => ({ ...prev, [slotIndex]: { ...d, saved: `Err: ${e.message}` } }));
    }
  };

  const saveTasteSpec = async () => {
    setSaveState("Saving…");
    try {
      const res = await fetch(`/api/references/${encodeURIComponent(card.refId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          formatEngine: (formatEngine || null) as FormatEngine | null,
          audioContract: (audioContract || null) as AudioContract | null,
          humanNote: whySaved.trim() || card.humanNote,
          humanSpec: {
            whySaved: whySaved.trim(),
            unifyingLaw: unifyingLaw.trim(),
            allowableSubstitutions: allowableSubs.trim(),
            hardDisqualifiers: hardDisqualifiers.trim(),
            ...(matchMode ? { matchMode } : {}),
          },
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error || res.statusText);
      await refreshReferences();
      await loadReferenceDetail(card.refId);
      setSaveState("✓ Saved to ref.json");
    } catch (e: any) {
      setSaveState(`Error: ${e.message}`);
    }
  };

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

            {/* Editable Taste & Directorial Spec (persists directly to ref.json) */}
            <div className="p-3 rounded-lg bg-studio-bg border border-studio-border space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wider font-bold text-studio-marigold">
                  Directorial Taste Spec (Editable · Feeds Batch Factory)
                </span>
                <div className="flex items-center gap-2">
                  {card.sourceUrl && (
                    <a
                      href={card.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[10px] text-sky-400 hover:underline"
                    >
                      Source ↗
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void saveTasteSpec()}
                    className="px-2.5 py-1 rounded bg-studio-marigold text-black font-bold text-[11px]"
                  >
                    Save Spec
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">Format Engine</span>
                  <select
                    value={formatEngine}
                    onChange={(e) => setFormatEngine(e.target.value)}
                    className="w-full bg-studio-panel border border-studio-border rounded px-2 py-1 text-slate-100"
                  >
                    <option value="">(Unassigned)</option>
                    <option value="F1_scale_stillness">F1 · Scale &amp; Stillness</option>
                    <option value="F2_art_of_noticing">F2 · Art of Noticing</option>
                    <option value="F3_photo_dump">F3 · Daily Photo-Dump</option>
                    <option value="F4_carefree_vibe">F4 · Carefree Vibe</option>
                    <option value="F5_fast_recap">F5 · Fast Show &amp; Tell Recap</option>
                    <option value="F6_tension_story">F6 · Tension-Arc Mini-Doc</option>
                    <option value="yap_example">Yap Example</option>
                    <option value="craft_study">Craft / Technique Study</option>
                  </select>
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">Audio Contract</span>
                  <select
                    value={audioContract}
                    onChange={(e) => setAudioContract(e.target.value)}
                    className="w-full bg-studio-panel border border-studio-border rounded px-2 py-1 text-slate-100"
                  >
                    <option value="">(Unassigned)</option>
                    <option value="clean_direct_ref_audio">Clean Direct Ref Audio (yt-dlp)</option>
                    <option value="platform_native_audio">Platform Native Audio (cut silent)</option>
                    <option value="clean_local_track">Clean Local Track</option>
                    <option value="voice_plus_bed">Voiceover / Live + Bed</option>
                  </select>
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">Casting Match Mode</span>
                  <select
                    value={matchMode}
                    onChange={(e) => setMatchMode(e.target.value)}
                    className="w-full bg-studio-panel border border-studio-border rounded px-2 py-1 text-slate-100"
                  >
                    <option value="">Auto (Visual Grammar)</option>
                    <option value="visual_grammar">Visual Grammar (shot scale &amp; motion)</option>
                    <option value="experiential_transference">Experiential Transference (feeling / vibe)</option>
                  </select>
                </label>
              </div>
              <label className="block space-y-0.5">
                <span className="text-[10px] text-slate-400">Why I Saved This (Taste Anchor)</span>
                <textarea
                  rows={3}
                  value={whySaved}
                  onChange={(e) => setWhySaved(e.target.value)}
                  className="w-full bg-studio-panel border border-studio-border rounded p-2 text-slate-100 leading-relaxed"
                />
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className="block space-y-0.5">
                  <span className="text-[10px] text-slate-400">Unifying Visual / Narrative Law</span>
                  <textarea
                    rows={2}
                    value={unifyingLaw}
                    onChange={(e) => setUnifyingLaw(e.target.value)}
                    placeholder="e.g. 5–10% tiny human in vast vista, static tripod"
                    className="w-full bg-studio-panel border border-studio-border rounded p-1.5 text-slate-200"
                  />
                </label>
                <label className="block space-y-0.5">
                  <span className="text-[10px] text-slate-400">Allowable Substitutions</span>
                  <textarea
                    rows={2}
                    value={allowableSubs}
                    onChange={(e) => setAllowableSubs(e.target.value)}
                    placeholder="e.g. Sitting vista instead of lying down"
                    className="w-full bg-studio-panel border border-studio-border rounded p-1.5 text-slate-200"
                  />
                </label>
                <label className="block space-y-0.5">
                  <span className="text-[10px] text-slate-400">Hard Disqualifiers</span>
                  <textarea
                    rows={2}
                    value={hardDisqualifiers}
                    onChange={(e) => setHardDisqualifiers(e.target.value)}
                    placeholder="e.g. Zero selfies, zero walking shots"
                    className="w-full bg-studio-panel border border-studio-border rounded p-1.5 text-slate-200"
                  />
                </label>
              </div>
              {saveState && <div className="text-[10px] text-emerald-300">{saveState}</div>}
              {card.transcript && (
                <details className="pt-1 border-t border-studio-border/60">
                  <summary className="text-[10px] text-slate-400 cursor-pointer hover:text-slate-200">
                    Captured Script / Transcript ({card.transcript.split(/\s+/).length} words)
                  </summary>
                  <div className="mt-1.5 max-h-36 overflow-auto text-[11px] text-slate-300 leading-relaxed bg-studio-panel p-2 rounded">
                    {card.transcript}
                  </div>
                </details>
              )}
            </div>

            <ReferenceLensPanel
              refId={card.refId}
              whySaved={whySaved}
              editorCraftRead={card.editorCraftRead}
              collaborativeLens={card.collaborativeLens}
              onSaved={async () => {
                await refreshReferences();
                await loadReferenceDetail(card.refId);
              }}
            />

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

        {/* Per-Slot AI/Human Visual Understanding (Glass-Box Reference Specs) */}
        {card.telemetry.cuts.length > 0 && (
          <div className="rounded-lg border border-studio-border bg-studio-bg/60 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-violet-300">
                  Per-Slot Visual Understanding ({(card.slotSpecs ?? []).length}/{card.telemetry.cuts.length} Specified)
                </div>
                <div className="text-[10px] text-slate-400">
                  Audit or edit what AI thinks each cut does visually &amp; emotionally — persisted to ref.json for every future day.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowSlotSpecs((v) => !v)}
                className="px-2.5 py-1 rounded bg-studio-panel border border-studio-border text-[11px] text-slate-200 hover:border-violet-400"
              >
                {showSlotSpecs ? "▾ Hide Slots" : `▸ Audit ${card.telemetry.cuts.length} Slots`}
              </button>
            </div>
            {showSlotSpecs && (
              <div className="space-y-2 max-h-96 overflow-auto pr-1">
                {card.telemetry.cuts.map((cut, i) => {
                  const spec: RefSlotSpec | undefined = card.slotSpecs?.find((s) => s.slotIndex === i);
                  const d = slotDrafts[i] ?? {
                    visualIntent: spec?.visualIntent ?? "",
                    emotionalBeat: spec?.emotionalBeat ?? "",
                    mustHave: spec?.mustHave ?? "",
                    rejectIf: spec?.rejectIf ?? "",
                  };
                  const setD = (patch: Partial<typeof d>) =>
                    setSlotDrafts((prev) => ({ ...prev, [i]: { ...d, ...patch, saved: undefined } }));
                  const thumbT = (cut.relSec + Math.min(0.2, cut.shotDurSec * 0.3)).toFixed(2);
                  return (
                    <div key={i} className="flex gap-2.5 items-start rounded border border-studio-border/70 bg-studio-panel/60 p-2">
                      <div
                        style={{ position: "relative", width: 44, height: 68, overflow: "hidden", flexShrink: 0 }}
                        className="rounded border border-violet-400/40 bg-black"
                      >
                        <img
                          alt=""
                          loading="lazy"
                          src={`/api/frame?path=${encodeURIComponent(card.files.excerptProxyPath)}&t=${thumbT}`}
                          style={turnStyle(card.telemetry.rotation)}
                          className="w-full h-full object-cover"
                        />
                        <span className="absolute bottom-0.5 left-0.5 px-1 rounded bg-black/80 text-[8px] font-bold text-white">
                          #{i + 1}
                        </span>
                      </div>
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="font-mono text-slate-300">
                            Slot #{i + 1} · {cut.relSec.toFixed(2)}s ({cut.shotDurSec.toFixed(2)}s)
                          </span>
                          <div className="flex items-center gap-1.5">
                            {spec?.updatedBy && (
                              <span className="text-[9px] text-slate-400">by {spec.updatedBy}</span>
                            )}
                            <button
                              type="button"
                              onClick={() => void saveSingleSlotSpec(i)}
                              className="px-2 py-0.5 rounded bg-violet-500/20 border border-violet-400/50 text-violet-200 hover:bg-violet-500/30 font-semibold"
                            >
                              {d.saved || "Save"}
                            </button>
                          </div>
                        </div>
                        <input
                          value={d.visualIntent}
                          onChange={(e) => setD({ visualIntent: e.target.value })}
                          placeholder="Visual/story intent of this cut…"
                          className="w-full bg-studio-bg border border-studio-border rounded px-2 py-1 text-[10px] text-white"
                        />
                        <input
                          value={d.emotionalBeat}
                          onChange={(e) => setD({ emotionalBeat: e.target.value })}
                          placeholder="Emotional beat / viewer feeling (for experiential transference)…"
                          className="w-full bg-studio-bg border border-studio-border rounded px-2 py-0.5 text-[10px] text-fuchsia-200"
                        />
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-1">
                          <input
                            value={d.mustHave}
                            onChange={(e) => setD({ mustHave: e.target.value })}
                            placeholder="Must have…"
                            className="bg-studio-bg border border-studio-border rounded px-2 py-0.5 text-[10px] text-emerald-200"
                          />
                          <input
                            value={d.rejectIf}
                            onChange={(e) => setD({ rejectIf: e.target.value })}
                            placeholder="Reject if…"
                            className="bg-studio-bg border border-studio-border rounded px-2 py-0.5 text-[10px] text-rose-200"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
