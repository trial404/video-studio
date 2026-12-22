import React, { useEffect, useState } from "react";
import {
  computeWhySavedHash,
  type CollaborativeLens,
  type EditorCraftRead,
  type MatchMode,
} from "@shared/refSchema";

interface ReferenceLensPanelProps {
  refId: string;
  whySaved: string;
  editorCraftRead?: EditorCraftRead;
  collaborativeLens?: CollaborativeLens;
  onSaved: () => Promise<void>;
}

export const ReferenceLensPanel: React.FC<ReferenceLensPanelProps> = ({
  refId,
  whySaved,
  editorCraftRead,
  collaborativeLens,
  onSaved,
}) => {
  const [showCraft, setShowCraft] = useState(false);
  const [targetSentiment, setTargetSentiment] = useState(collaborativeLens?.targetSentiment ?? "");
  const [keepFromCraft, setKeepFromCraft] = useState(collaborativeLens?.keepFromCraft ?? "");
  const [demoteAsIncidental, setDemoteAsIncidental] = useState(collaborativeLens?.demoteAsIncidental ?? "");
  const [whatServes, setWhatServes] = useState(collaborativeLens?.whatMakesAClipServeThis ?? "");
  const [whatBreaks, setWhatBreaks] = useState(collaborativeLens?.whatBreaksTheSentiment ?? "");
  const [matchMode, setMatchMode] = useState<string>(collaborativeLens?.matchMode ?? "");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    setTargetSentiment(collaborativeLens?.targetSentiment ?? "");
    setKeepFromCraft(collaborativeLens?.keepFromCraft ?? "");
    setDemoteAsIncidental(collaborativeLens?.demoteAsIncidental ?? "");
    setWhatServes(collaborativeLens?.whatMakesAClipServeThis ?? "");
    setWhatBreaks(collaborativeLens?.whatBreaksTheSentiment ?? "");
    setMatchMode(collaborativeLens?.matchMode ?? "");
    setMsg("");
  }, [refId, collaborativeLens?.updatedAt]);

  const currentHash = computeWhySavedHash(whySaved);
  const hasLens = Boolean(collaborativeLens?.targetSentiment || collaborativeLens?.keepFromCraft);
  const isSynced = Boolean(hasLens && (!collaborativeLens?.whySavedHash || collaborativeLens.whySavedHash === currentHash));
  const rubricChanged = Boolean(hasLens && collaborativeLens?.whySavedHash && collaborativeLens.whySavedHash !== currentHash);

  const saveLens = async () => {
    setSaving(true);
    setMsg("");
    try {
      const res = await fetch(`/api/references/${encodeURIComponent(refId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          collaborativeLens: {
            targetSentiment: targetSentiment.trim(),
            keepFromCraft: keepFromCraft.trim(),
            demoteAsIncidental: demoteAsIncidental.trim(),
            whatMakesAClipServeThis: whatServes.trim(),
            whatBreaksTheSentiment: whatBreaks.trim(),
            ...(matchMode ? { matchMode: matchMode as MatchMode } : {}),
            basis: whySaved.trim() ? "reconciled" : "visual_only_no_human_note",
            whySavedHash: currentHash,
            updatedBy: "human",
          },
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error || res.statusText);
      await onSaved();
      setMsg("✓ Saved Collaborative Lens");
    } catch (e: any) {
      setMsg(`Error: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2.5">
      {/* Pass 1: Fixed Blind Editor Craft Read (cached once per video) */}
      <div className="rounded-lg border border-studio-border bg-studio-bg/70 p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[10px] font-bold uppercase tracking-wider text-sky-300">
              Pass 1 · Editor Craft Read (Fixed Per Video)
            </span>
            {editorCraftRead?.summary ? (
              <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-400/30 text-[9px] font-mono text-sky-200">
                Cached
              </span>
            ) : (
              <span className="px-1.5 py-0.5 rounded bg-slate-700/40 text-[9px] text-slate-400">
                Not yet analyzed
              </span>
            )}
          </div>
          {editorCraftRead?.summary && (
            <button
              type="button"
              onClick={() => setShowCraft((v) => !v)}
              className="text-[10px] px-2 py-0.5 rounded bg-studio-panel border border-studio-border text-slate-300 hover:border-sky-400"
            >
              {showCraft ? "▾ Hide Anatomy" : "▸ Inspect Craft Anatomy"}
            </button>
          )}
        </div>
        {editorCraftRead?.summary && (
          <div className="text-[11px] text-slate-300 leading-relaxed">{editorCraftRead.summary}</div>
        )}
        {showCraft && editorCraftRead && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1.5 border-t border-studio-border/60 text-[10px]">
            {(
              [
                ["Camera Physics", editorCraftRead.cameraPhysics],
                ["Framing & Scale", editorCraftRead.framingAndScale],
                ["Subject Behavior", editorCraftRead.subjectBehavior],
                ["Pacing & Cuts", editorCraftRead.pacingAndTransitions],
                ["Lighting & Mood", editorCraftRead.lightingAndMood],
                ["Audio & Text", editorCraftRead.audioAndTextCurve],
                ["Literal Elements", editorCraftRead.literalElements],
              ] as Array<[string, string]>
            )
              .filter(([, val]) => Boolean(val))
              .map(([lbl, val]) => (
                <div key={lbl} className="rounded bg-studio-panel/70 border border-studio-border/60 p-1.5">
                  <div className="text-[9px] uppercase tracking-wider text-slate-400 font-semibold">{lbl}</div>
                  <div className="text-slate-200 mt-0.5 leading-snug">{val}</div>
                </div>
              ))}
          </div>
        )}
      </div>

      {/* Pass 2: Grader-Weighted Collaborative Casting Lens (feeds Stage C) */}
      <div className="rounded-lg border border-fuchsia-500/35 bg-fuchsia-950/10 p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-fuchsia-300">
              Pass 2 · Collaborative Casting Lens (Weighted by Your Why Saved)
            </span>
            {isSynced && (
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/40 text-[9px] font-bold text-emerald-300">
                ✓ Synced to Rubric
              </span>
            )}
            {rubricChanged && (
              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-[9px] font-bold text-amber-200">
                Rubric Edited · Re-Weight Pass 2
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void saveLens()}
            className="px-2.5 py-1 rounded bg-fuchsia-500/80 hover:bg-fuchsia-500 text-white font-semibold text-[10px] disabled:opacity-40"
          >
            {saving ? "Saving…" : "Save Lens"}
          </button>
        </div>

        <label className="block space-y-0.5">
          <span className="text-[10px] text-slate-400">Target Sentiment (North Star from Why Saved)</span>
          <textarea
            rows={2}
            value={targetSentiment}
            onChange={(e) => setTargetSentiment(e.target.value)}
            placeholder="The exact viewer feeling / takeaway David saved this reel for…"
            className="w-full bg-studio-panel border border-studio-border rounded p-1.5 text-[11px] text-slate-100"
          />
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="block space-y-0.5">
            <span className="text-[10px] text-emerald-300/90">Keep from Craft (High-Weight Mechanics)</span>
            <textarea
              rows={2}
              value={keepFromCraft}
              onChange={(e) => setKeepFromCraft(e.target.value)}
              placeholder="e.g. Locked tripod, 5–10% human scale, slow 2s lyric holds…"
              className="w-full bg-studio-panel border border-studio-border rounded p-1.5 text-[11px] text-slate-200"
            />
          </label>
          <label className="block space-y-0.5">
            <span className="text-[10px] text-sky-300/90">Demote as Incidental (Swappable Surface Props)</span>
            <textarea
              rows={2}
              value={demoteAsIncidental}
              onChange={(e) => setDemoteAsIncidental(e.target.value)}
              placeholder="e.g. Face-down pose, dog/campfire pour, literal cliff jump…"
              className="w-full bg-studio-panel border border-studio-border rounded p-1.5 text-[11px] text-slate-200"
            />
          </label>
          <label className="block space-y-0.5">
            <span className="text-[10px] text-slate-300">What Makes a Clip Serve This (Stage C Hunting Guide)</span>
            <textarea
              rows={2}
              value={whatServes}
              onChange={(e) => setWhatServes(e.target.value)}
              placeholder="Concrete signals in David's Stage-B clips that deliver this sentiment…"
              className="w-full bg-studio-panel border border-studio-border rounded p-1.5 text-[11px] text-slate-200"
            />
          </label>
          <label className="block space-y-0.5">
            <span className="text-[10px] text-rose-300/90">What Breaks the Sentiment (True Disqualifiers Only)</span>
            <textarea
              rows={2}
              value={whatBreaks}
              onChange={(e) => setWhatBreaks(e.target.value)}
              placeholder="Only defects that genuinely kill the sentiment — never missing literal props…"
              className="w-full bg-studio-panel border border-studio-border rounded p-1.5 text-[11px] text-slate-200"
            />
          </label>
        </div>
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <select
            value={matchMode}
            onChange={(e) => setMatchMode(e.target.value)}
            className="bg-studio-panel border border-studio-border rounded px-2 py-1 text-slate-200"
          >
            <option value="">Match Mode: Auto</option>
            <option value="visual_grammar">Visual Grammar (framing, scale &amp; camera physics)</option>
            <option value="experiential_transference">Experiential Transference (feeling &amp; subtext)</option>
          </select>
          {msg && <span className="text-emerald-300">{msg}</span>}
        </div>
      </div>
    </div>
  );
};
