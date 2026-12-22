import React, { useMemo, useState } from "react";
import { BookOpen, Plus, Search, Upload, Sparkles } from "lucide-react";
import type { ReferenceTag } from "@shared/refSchema";
import { useStudioStore } from "../../state/useStudioStore";
import { resolveMediaUrl } from "../../utils/mediaUrl";
import { CraftCardDetail } from "./CraftCardDetail";

const ALL_TAGS: ReferenceTag[] = [
  "mode-1-story",
  "mode-2-visual-music",
  "camera-motion",
  "beat-sync",
  "opener",
  "audio-segue",
  "transition",
  "captions",
  "pacing",
  "collage",
  "depth-title",
  "color",
  "story-arc",
];

export const ReferenceVaultWorkspace: React.FC = () => {
  const references = useStudioStore((s) => s.references);
  const selectedReference = useStudioStore((s) => s.selectedReference);
  const refreshReferences = useStudioStore((s) => s.refreshReferences);
  const loadReferenceDetail = useStudioStore((s) => s.loadReferenceDetail);
  const ingestReference = useStudioStore((s) => s.ingestReference);

  const [search, setSearch] = useState("");
  const [activeTag, setActiveTag] = useState<ReferenceTag | "all">("all");
  const [showIngest, setShowIngest] = useState(false);
  const [showInbox, setShowInbox] = useState(false);
  const [inboxItems, setInboxItems] = useState<
    Array<{
      key: string;
      creatorHandle: string;
      title: string;
      duration: number;
      domains: string[];
      note: string;
      alreadyImported: boolean;
      linkedRefId?: string;
    }>
  >([]);
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const [inboxErr, setInboxErr] = useState("");

  const refreshInbox = async () => {
    setInboxErr("");
    try {
      const res = await fetch("/api/references/inbox");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.statusText);
      setInboxItems(data.items || []);
    } catch (e: any) {
      setInboxErr(e.message);
    }
  };

  const importInboxItem = async (key: string) => {
    setImportingKey(key);
    setInboxErr("");
    try {
      const res = await fetch("/api/references/import-inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.statusText);
      await refreshReferences();
      if (data.refId) await loadReferenceDetail(data.refId);
      await refreshInbox();
    } catch (e: any) {
      setInboxErr(e.message);
    } finally {
      setImportingKey(null);
    }
  };

  // Ingest / In-Out Excerpt Clipper form state
  const [sourcePath, setSourcePath] = useState("");
  const [title, setTitle] = useState("");
  const [creator, setCreator] = useState("");
  const [inSec, setInSec] = useState(0);
  const [outSec, setOutSec] = useState(8);
  const [humanNote, setHumanNote] = useState("");
  const [selectedTags, setSelectedTags] = useState<ReferenceTag[]>(["opener", "pacing"]);
  const [submitting, setSubmitting] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return references.filter((r) => {
      if (activeTag !== "all" && !r.tags.includes(activeTag)) return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        (r.creator ?? "").toLowerCase().includes(q) ||
        r.humanNote.toLowerCase().includes(q)
      );
    });
  }, [references, search, activeTag]);

  const toggleFormTag = (tag: ReferenceTag) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const handleIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourcePath.trim() || !title.trim()) return;
    setSubmitting(true);
    await ingestReference({
      sourcePath: sourcePath.trim(),
      title: title.trim(),
      creator: creator.trim() || undefined,
      inSec,
      outSec,
      tags: selectedTags,
      humanNote: humanNote.trim(),
    });
    setSubmitting(false);
    setShowIngest(false);
    setSourcePath("");
    setTitle("");
    setHumanNote("");
  };

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden bg-studio-bg p-3 gap-4">
      {/* Left Pane: Vault Catalog + Ingest Clipper */}
      <div className="w-[380px] shrink-0 bg-studio-panel border border-studio-border rounded-lg flex flex-col overflow-hidden">
        <div className="px-3 py-2.5 border-b border-studio-border flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-studio-ref">
            <BookOpen className="w-4 h-4" />
            Reference Vault ({references.length})
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => {
                const next = !showInbox;
                setShowInbox(next);
                if (next) void refreshInbox();
              }}
              className="text-[11px] px-2 py-1 rounded bg-studio-bg border border-studio-marigold/60 text-studio-marigold hover:bg-studio-marigold/15 font-semibold"
            >
              Inbox
            </button>
            <button
              onClick={() => setShowIngest((v) => !v)}
              className="text-[11px] px-2.5 py-1 rounded bg-studio-ref hover:bg-rose-500 text-white font-semibold flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Ingest
            </button>
          </div>
        </div>

        {showInbox && (
          <div className="p-2.5 border-b border-studio-border bg-[#101218] space-y-2 max-h-64 overflow-y-auto">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-studio-marigold">Capture Inbox (_refs_manifest.json)</span>
              <button onClick={() => void refreshInbox()} className="text-[10px] text-slate-400 hover:text-white">
                ↻ Refresh
              </button>
            </div>
            {inboxErr && <div className="text-[10px] text-rose-400">{inboxErr}</div>}
            {inboxItems.length === 0 ? (
              <div className="text-[11px] text-slate-500">No short reel captures found in _refs_manifest.json.</div>
            ) : (
              inboxItems.map((it) => (
                <div key={it.key} className="p-2 rounded bg-studio-bg border border-studio-border space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-100 truncate">
                      {it.creatorHandle} · {it.duration.toFixed(0)}s
                    </span>
                    {it.alreadyImported ? (
                      <button
                        type="button"
                        onClick={() => it.linkedRefId && void loadReferenceDetail(it.linkedRefId)}
                        className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                      >
                        Imported →
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={importingKey !== null}
                        onClick={() => void importInboxItem(it.key)}
                        className="text-[10px] px-2 py-0.5 rounded bg-studio-marigold text-black font-bold disabled:opacity-40"
                      >
                        {importingKey === it.key ? "Profiling…" : "+ Import"}
                      </button>
                    )}
                  </div>
                  {it.domains.length > 0 && (
                    <div className="text-[9px] text-sky-300 font-mono">{it.domains.join(" · ")}</div>
                  )}
                  {it.note && <div className="text-[10px] text-slate-400 line-clamp-2">{it.note}</div>}
                </div>
              ))
            )}
          </div>
        )}

        {showIngest && (
          <form onSubmit={handleIngest} className="p-3 border-b border-studio-border bg-[#101218] space-y-2 text-xs">
            <div className="text-[11px] font-semibold text-slate-200 flex items-center gap-1">
              <Upload className="w-3.5 h-3.5 text-studio-ref" /> Screen-Recording Excerpt Clipper
            </div>
            <input
              type="text"
              required
              value={sourcePath}
              onChange={(e) => setSourcePath(e.target.value)}
              placeholder="/path/to/Screen_Recording.mov"
              className="w-full bg-studio-bg border border-studio-border rounded px-2 py-1 text-slate-200 font-mono text-[11px]"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Craft Card Title"
                className="bg-studio-bg border border-studio-border rounded px-2 py-1 text-slate-200"
              />
              <input
                type="text"
                value={creator}
                onChange={(e) => setCreator(e.target.value)}
                placeholder="Creator @handle"
                className="bg-studio-bg border border-studio-border rounded px-2 py-1 text-slate-200"
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="block">
                <span className="text-[10px] text-slate-400">In (sec)</span>
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  value={inSec}
                  onChange={(e) => setInSec(Number(e.target.value))}
                  className="w-full bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono"
                />
              </label>
              <label className="block">
                <span className="text-[10px] text-slate-400">Out (sec)</span>
                <input
                  type="number"
                  step={0.1}
                  min={0.5}
                  value={outSec}
                  onChange={(e) => setOutSec(Number(e.target.value))}
                  className="w-full bg-studio-bg border border-studio-border rounded px-2 py-1 font-mono"
                />
              </label>
            </div>
            <div className="flex flex-wrap gap-1">
              {ALL_TAGS.map((tag) => (
                <button
                  type="button"
                  key={tag}
                  onClick={() => toggleFormTag(tag)}
                  className={`text-[10px] px-1.5 py-0.5 rounded border ${
                    selectedTags.includes(tag)
                      ? "bg-studio-ref/20 border-studio-ref text-studio-ref"
                      : "bg-studio-bg border-studio-border text-slate-400"
                  }`}
                >
                  {tag}
                </button>
              ))}
            </div>
            <textarea
              rows={2}
              value={humanNote}
              onChange={(e) => setHumanNote(e.target.value)}
              placeholder="Why does this moment work? (e.g. Rhodes enters 0.6s before VO)"
              className="w-full bg-studio-bg border border-studio-border rounded p-1.5 text-slate-200 resize-none"
            />
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-1.5 rounded bg-studio-marigold hover:bg-amber-400 text-black font-semibold flex items-center justify-center gap-1 disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {submitting ? "Analyzing (PySceneDetect + Demucs + Whisper)…" : "Clip & Deconstruct Craft Card"}
            </button>
          </form>
        )}

        {/* Search & Tag Pills */}
        <div className="p-2.5 border-b border-studio-border space-y-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Craft Cards…"
              className="w-full bg-studio-bg border border-studio-border rounded pl-8 pr-2 py-1 text-xs text-slate-200"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            <button
              onClick={() => setActiveTag("all")}
              className={`text-[10px] px-2 py-0.5 rounded border ${
                activeTag === "all"
                  ? "bg-studio-ref text-white border-studio-ref"
                  : "bg-studio-bg border-studio-border text-slate-400"
              }`}
            >
              All
            </button>
            {ALL_TAGS.map((tag) => (
              <button
                key={tag}
                onClick={() => setActiveTag(tag)}
                className={`text-[10px] px-2 py-0.5 rounded border ${
                  activeTag === tag
                    ? "bg-studio-ref text-white border-studio-ref"
                    : "bg-studio-bg border-studio-border text-slate-400 hover:text-slate-200"
                }`}
              >
                {tag}
              </button>
            ))}
          </div>
        </div>

        {/* Craft Card List */}
        <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
          {filtered.length === 0 && (
            <div className="text-xs text-slate-500 text-center py-8 px-4">
              No Craft Cards found. Click <b>Ingest Recording</b> to deconstruct a creator reference clip.
            </div>
          )}
          {filtered.map((card) => {
            const active = selectedReference?.refId === card.refId;
            return (
              <button
                key={card.refId}
                onClick={() => void loadReferenceDetail(card.refId)}
                className={`w-full text-left p-2.5 rounded-md border transition-colors ${
                  active
                    ? "bg-studio-bg border-studio-ref ring-1 ring-studio-ref/40"
                    : "bg-studio-bg border-studio-border hover:border-slate-500"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">{card.title}</span>
                  <span className="font-mono text-[10px] text-slate-400 shrink-0">
                    {card.durationSec.toFixed(1)}s
                  </span>
                </div>
                {card.filmstripPath && (
                  <img
                    src={resolveMediaUrl(card.filmstripPath)}
                    alt=""
                    loading="lazy"
                    className="w-full h-10 object-cover rounded mt-1.5 border border-studio-border/60"
                  />
                )}
                <div className="flex items-center gap-1 mt-1.5 flex-wrap">
                  {card.tags.map((t) => (
                    <span key={t} className="text-[9px] px-1.5 py-0.2 rounded bg-[#1E222B] text-slate-300">
                      {t}
                    </span>
                  ))}
                  <span className="ml-auto text-[10px] font-mono text-studio-marigold">
                    ASL {card.avgShotLengthSec.toFixed(1)}s
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Pane: Selected Craft Card Detail */}
      {selectedReference ? (
        <CraftCardDetail card={selectedReference} />
      ) : (
        <div className="flex-1 bg-studio-panel border border-studio-border rounded-lg flex flex-col items-center justify-center text-slate-500 text-xs gap-2">
          <BookOpen className="w-8 h-8 opacity-30" />
          <p>Select a Craft Card from the Reference Vault to inspect cut cadence, dual vocal/music waveforms, and filmstrip.</p>
        </div>
      )}
    </div>
  );
};
