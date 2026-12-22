import React, { useState } from "react";
import { turnStyle } from "../references/Blueprint";

export interface GlassBoxSlot {
  slotIndex: number;
  startSec: number;
  durationSec: number;
  selectId: string;
  assetId: string;
  filename: string;
  proxyPath: string;
  mediaType?: "video_clip" | "still_photo";
  keyframePath?: string;
  roleLabel?: string;
  reason?: string;
  sourceInSec: number;
  sourceOutSec: number;
  unfilled?: boolean;
  refStartSec?: number;
  refVisualIntent?: string;
  refEmotionalBeat?: string;
  refMustHave?: string;
  refRejectIf?: string;
  whyPicked?: string;
  whyLeftBlank?: string;
  criticNote?: string;
  playbackRate?: number;
  clipNativeFps?: number;
  clipDescription?: string;
  clipSpatialFeel?: string;
  clipExperientialVibes?: string[];
  clipVisualTier?: string;
  clipHumanNote?: string;
}

interface SlotGlassBoxRowProps {
  dayFolder: string;
  refId: string;
  refVideoPath: string;
  refRotation?: number;
  slot: GlassBoxSlot;
  onSaved: () => void;
}

const SPATIAL_OPTIONS = [
  "",
  "wide_expanse",
  "telephoto_compressed",
  "human_tiny_in_vastness",
  "intimate_macro",
  "walking_selfie",
  "forest_canopy",
  "water_detail",
  "other",
];

export function SlotGlassBoxRow({
  dayFolder,
  refId,
  refVideoPath,
  refRotation,
  slot,
  onSaved,
}: SlotGlassBoxRowProps) {
  const [editMode, setEditMode] = useState<"none" | "ref" | "clip">("none");
  const [visualIntent, setVisualIntent] = useState(slot.refVisualIntent || slot.roleLabel || "");
  const [emotionalBeat, setEmotionalBeat] = useState(slot.refEmotionalBeat || "");
  const [mustHave, setMustHave] = useState(slot.refMustHave || "");
  const [rejectIf, setRejectIf] = useState(slot.refRejectIf || "");

  const [tier, setTier] = useState<"HERO" | "USABLE" | "SKIP_FILLER">(
    (slot.clipVisualTier as "HERO" | "USABLE" | "SKIP_FILLER") || "USABLE"
  );
  const [spatialFeel, setSpatialFeel] = useState(slot.clipSpatialFeel || "");
  const [humanNote, setHumanNote] = useState(slot.clipHumanNote || "");
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");

  const refThumbSec = Math.max(0, (slot.refStartSec ?? slot.startSec) + Math.min(0.2, slot.durationSec * 0.25));
  const refThumbUrl = `/api/frame?path=${encodeURIComponent(refVideoPath)}&t=${refThumbSec.toFixed(2)}`;
  const isBlank = Boolean(slot.unfilled || !slot.assetId);
  const isStill = slot.mediaType === "still_photo";
  const pickThumbUrl = !isBlank && slot.proxyPath
    ? `/api/frame?path=${encodeURIComponent(slot.keyframePath || slot.proxyPath)}&t=${
        slot.keyframePath || isStill ? "0.00" : (slot.sourceInSec + slot.durationSec * 0.5).toFixed(2)
      }`
    : "";

  const saveRefIntent = async () => {
    setSaving(true);
    setStatusMsg("");
    try {
      const res = await fetch(`/api/references/${encodeURIComponent(refId)}/slot-spec`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotIndex: slot.slotIndex,
          visualIntent: visualIntent.trim(),
          emotionalBeat: emotionalBeat.trim() || undefined,
          mustHave: mustHave.trim(),
          rejectIf: rejectIf.trim(),
          updatedBy: "human",
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error || res.statusText);
      setStatusMsg("Saved to ref.json");
      setEditMode("none");
      onSaved();
    } catch (e: any) {
      setStatusMsg(`Err: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  const saveClipRead = async () => {
    if (isBlank) return;
    setSaving(true);
    setStatusMsg("");
    try {
      const res = await fetch("/api/clip-index/note", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dir: dayFolder,
          assetId: slot.assetId,
          selectId: slot.selectId || undefined,
          visualTier: tier,
          spatialFeel,
          humanNote: humanNote.trim(),
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error || res.statusText);
      setStatusMsg("Saved to clip_index + library.db");
      setEditMode("none");
      onSaved();
    } catch (e: any) {
      setStatusMsg(`Err: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className={`rounded-lg border p-2 space-y-1.5 text-[11px] ${
        isBlank
          ? "border-violet-500/40 bg-violet-950/20"
          : "border-studio-border/80 bg-studio-bg/70"
      }`}
    >
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
        {/* LEFT: Reference Slot Understanding */}
        <div className="flex gap-2 items-start">
          <div
            style={{ position: "relative", width: 42, height: 64, overflow: "hidden", flexShrink: 0 }}
            className="rounded border border-violet-400/50 bg-black"
          >
            <img alt="" loading="lazy" src={refThumbUrl} style={turnStyle(refRotation)} className="w-full h-full object-cover" />
            <span className="absolute bottom-0.5 left-0.5 px-1 rounded bg-black/80 text-[8px] font-bold text-violet-200">
              REF #{slot.slotIndex + 1}
            </span>
          </div>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center justify-between gap-1">
              <span className="font-semibold text-violet-200">
                Ref #{slot.slotIndex + 1} · {slot.durationSec.toFixed(2)}s
              </span>
              <button
                type="button"
                onClick={() => setEditMode(editMode === "ref" ? "none" : "ref")}
                className="text-[9px] px-1.5 py-0.5 rounded bg-studio-panel border border-studio-border text-slate-300 hover:border-violet-400"
              >
                ✎ Ref Intent
              </button>
            </div>
            <div className="text-[10px] text-slate-200 leading-snug">
              {slot.refVisualIntent || slot.roleLabel || <span className="text-slate-500 italic">No per-slot Ref intent stored yet</span>}
            </div>
            {slot.refEmotionalBeat && (
              <div className="text-[9px] text-fuchsia-300/95 leading-snug">
                Feeling: {slot.refEmotionalBeat}
              </div>
            )}
            {(slot.refMustHave || slot.refRejectIf) && (
              <div className="text-[9px] text-slate-400 leading-snug">
                {slot.refMustHave && <span className="text-emerald-300/90">Must: {slot.refMustHave}</span>}
                {slot.refMustHave && slot.refRejectIf && " · "}
                {slot.refRejectIf && <span className="text-rose-300/90">Reject: {slot.refRejectIf}</span>}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT: Picked Clip (or Honest Blank) + Decision Trail */}
        <div className="flex gap-2 items-start md:border-l md:border-studio-border/60 md:pl-2">
          {isBlank ? (
            <div
              style={{ width: 42, height: 64, flexShrink: 0 }}
              className="rounded border border-dashed border-violet-400/60 bg-violet-950/50 flex items-center justify-center text-[8px] font-bold text-violet-200 text-center px-1"
            >
              BLANK
            </div>
          ) : (
            <div
              style={{ position: "relative", width: 42, height: 64, overflow: "hidden", flexShrink: 0 }}
              className="rounded border border-studio-marigold/50 bg-black"
            >
              <img alt="" loading="lazy" src={pickThumbUrl} className="w-full h-full object-cover" />
              {slot.clipVisualTier && (
                <span className="absolute bottom-0.5 left-0.5 px-1 rounded bg-black/80 text-[8px] font-bold text-amber-300">
                  {slot.clipVisualTier === "HERO" ? "HERO" : slot.clipVisualTier === "SKIP_FILLER" ? "SKIP" : "OK"}
                </span>
              )}
            </div>
          )}
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center justify-between gap-1">
              <span className="font-mono text-[10px] text-white truncate flex items-center gap-1">
                {isBlank
                  ? "BLANK SLOT (Flagged CHANGE)"
                  : `${slot.filename} ${isStill ? "[still]" : `[${slot.sourceInSec.toFixed(1)}–${slot.sourceOutSec.toFixed(1)}s]`}`}
                {!isBlank && typeof slot.playbackRate === "number" && Math.abs(slot.playbackRate - 1) > 0.005 && (
                  <span className="px-1 py-0.2 rounded bg-sky-500/20 border border-sky-400/40 text-[8px] text-sky-200 font-bold">
                    {slot.playbackRate.toFixed(2)}×
                  </span>
                )}
                {!isBlank && typeof slot.clipNativeFps === "number" && slot.clipNativeFps >= 48 && (
                  <span className="px-1 py-0.2 rounded bg-emerald-500/15 border border-emerald-400/30 text-[8px] text-emerald-300">
                    {Math.round(slot.clipNativeFps)}fps
                  </span>
                )}
              </span>
              {!isBlank && (
                <button
                  type="button"
                  onClick={() => setEditMode(editMode === "clip" ? "none" : "clip")}
                  className="text-[9px] px-1.5 py-0.5 rounded bg-studio-panel border border-studio-border text-slate-300 hover:border-studio-marigold shrink-0"
                >
                  ✎ Clip Read
                </button>
              )}
            </div>
            {isBlank ? (
              <div className="text-[10px] text-violet-200/90 leading-snug">
                Why blank: {slot.whyLeftBlank || slot.reason || "No genuine match in this day's footage."}
              </div>
            ) : (
              <>
                {(slot.whyPicked || slot.reason) && (
                  <div className="text-[10px] text-emerald-300/95 leading-snug">
                    Why picked: {slot.whyPicked || slot.reason}
                  </div>
                )}
                {slot.clipDescription && (
                  <div className="text-[9px] text-slate-400 leading-snug">
                    AI read{slot.clipSpatialFeel ? ` (${slot.clipSpatialFeel})` : ""}: {slot.clipDescription}
                  </div>
                )}
                {slot.clipExperientialVibes && slot.clipExperientialVibes.length > 0 && (
                  <div className="text-[9px] text-fuchsia-300/85">
                    Vibe: {slot.clipExperientialVibes.join(" · ")}
                  </div>
                )}
                {slot.clipHumanNote && (
                  <div className="text-[9px] text-sky-300">Your note: {slot.clipHumanNote}</div>
                )}
              </>
            )}
            {slot.criticNote && (
              <div className="text-[9px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded px-1.5 py-0.5">
                Critic: {slot.criticNote}
              </div>
            )}
          </div>
        </div>
      </div>

      {editMode === "ref" && (
        <div className="pt-1.5 border-t border-studio-border/60 space-y-1.5 bg-studio-panel/70 p-2 rounded">
          <div className="text-[10px] font-bold text-violet-300">Edit Reference Slot #{slot.slotIndex + 1} Understanding (persists to ref.json)</div>
          <input
            value={visualIntent}
            onChange={(e) => setVisualIntent(e.target.value)}
            placeholder="Visual/story intent (e.g., Expansive wide-angle glide establishing Earth scale)"
            className="w-full bg-studio-bg border border-studio-border rounded px-2 py-1 text-[10px] text-white"
          />
          <input
            value={emotionalBeat}
            onChange={(e) => setEmotionalBeat(e.target.value)}
            placeholder="Emotional beat / viewer transference (e.g., Unbothered carefree exploration, joyful freedom)"
            className="w-full bg-studio-bg border border-studio-border rounded px-2 py-1 text-[10px] text-fuchsia-200"
          />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
            <input
              value={mustHave}
              onChange={(e) => setMustHave(e.target.value)}
              placeholder="Must have (e.g., open horizon + foreground depth)"
              className="bg-studio-bg border border-studio-border rounded px-2 py-1 text-[10px] text-white"
            />
            <input
              value={rejectIf}
              onChange={(e) => setRejectIf(e.target.value)}
              placeholder="Reject if (e.g., tight telephoto crop or fast lateral pan)"
              className="bg-studio-bg border border-studio-border rounded px-2 py-1 text-[10px] text-white"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveRefIntent()}
              className="px-2.5 py-1 rounded bg-violet-500 text-white font-semibold text-[10px] disabled:opacity-40"
            >
              {saving ? "Saving…" : "Save Ref Intent"}
            </button>
            <button type="button" onClick={() => setEditMode("none")} className="px-2 py-1 text-[10px] text-slate-400">
              Cancel
            </button>
            {statusMsg && <span className="text-[10px] text-emerald-300">{statusMsg}</span>}
          </div>
        </div>
      )}

      {editMode === "clip" && !isBlank && (
        <div className="pt-1.5 border-t border-studio-border/60 space-y-1.5 bg-studio-panel/70 p-2 rounded">
          <div className="text-[10px] font-bold text-studio-marigold">Correct AI Read for {slot.assetId} (persists to clip_index.json + library.db)</div>
          <div className="flex flex-wrap gap-1.5">
            <select
              value={tier}
              onChange={(e) => setTier(e.target.value as any)}
              className="bg-studio-bg border border-studio-border rounded px-2 py-1 text-[10px] text-white"
            >
              <option value="HERO">HERO</option>
              <option value="USABLE">USABLE</option>
              <option value="SKIP_FILLER">SKIP_FILLER</option>
            </select>
            <select
              value={spatialFeel}
              onChange={(e) => setSpatialFeel(e.target.value)}
              className="bg-studio-bg border border-studio-border rounded px-2 py-1 text-[10px] text-white"
            >
              {SPATIAL_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt ? opt.replace(/_/g, " ") : "Spatial feel (auto)"}
                </option>
              ))}
            </select>
            <input
              value={humanNote}
              onChange={(e) => setHumanNote(e.target.value)}
              placeholder="Steering note (e.g., Telephoto compressed, pan too fast for slow intros)"
              className="flex-1 min-w-[200px] bg-studio-bg border border-studio-border rounded px-2 py-1 text-[10px] text-white"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveClipRead()}
              className="px-2.5 py-1 rounded bg-studio-marigold text-black font-bold text-[10px] disabled:opacity-40"
            >
              {saving ? "Saving…" : "Save Clip Override"}
            </button>
            <button type="button" onClick={() => setEditMode("none")} className="px-2 py-1 text-[10px] text-slate-400">
              Cancel
            </button>
            {statusMsg && <span className="text-[10px] text-emerald-300">{statusMsg}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
