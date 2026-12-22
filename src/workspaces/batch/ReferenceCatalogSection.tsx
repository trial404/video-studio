import React, { useMemo, useState } from "react";
import { turnStyle } from "../references/Blueprint";

export interface CatalogTemplateRef {
  refId: string;
  title: string;
  refVideoPath: string;
  rotation: number;
  durationSec: number;
  totalSlots: number;
  matchedSlots: number;
  fitScore: number;
  aiCastReady: boolean;
  aiReason?: string;
  pacingSummary: string;
  audioContract?: string;
  humanSpec?: {
    whySaved?: string;
    unifyingLaw?: string;
    allowableSubstitutions?: string;
    hardDisqualifiers?: string;
  };
  collaborativeLens?: {
    targetSentiment?: string;
    keepFromCraft?: string;
    demoteAsIncidental?: string;
    matchMode?: string;
  };
  slots: Array<{ slotIndex: number }>;
}

interface ReferenceCatalogSectionProps {
  refs: CatalogTemplateRef[];
  dayName: string;
  busy: boolean;
  onPreview: (refId: string) => void;
  onOpenBlankTemplate: (ref: CatalogTemplateRef) => void;
}

type FilterMode = "all" | "my_context" | "clean_audio";

export function ReferenceCatalogSection({
  refs,
  dayName,
  busy,
  onPreview,
  onOpenBlankTemplate,
}: ReferenceCatalogSectionProps) {
  const [expanded, setExpanded] = useState(true);
  const [filter, setFilter] = useState<FilterMode>("all");
  const [query, setQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const counts = useMemo(() => {
    const myContext = refs.filter((r) => Boolean(r.humanSpec?.whySaved || r.humanSpec?.unifyingLaw)).length;
    const cleanAudio = refs.filter((r) => r.audioContract === "clean_direct_ref_audio").length;
    return { all: refs.length, myContext, cleanAudio };
  }, [refs]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return refs
      .filter((r) => {
        if (filter === "my_context" && !(r.humanSpec?.whySaved || r.humanSpec?.unifyingLaw)) return false;
        if (filter === "clean_audio" && r.audioContract !== "clean_direct_ref_audio") return false;
        if (!q) return true;
        const hay = [
          r.title,
          r.refId,
          r.pacingSummary,
          r.aiReason ?? "",
          r.humanSpec?.unifyingLaw ?? "",
          r.humanSpec?.whySaved ?? "",
          r.collaborativeLens?.targetSentiment ?? "",
          r.collaborativeLens?.keepFromCraft ?? "",
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        const aCtx = a.humanSpec?.whySaved || a.humanSpec?.unifyingLaw ? 1 : 0;
        const bCtx = b.humanSpec?.whySaved || b.humanSpec?.unifyingLaw ? 1 : 0;
        if (aCtx !== bCtx) return bCtx - aCtx;
        return b.fitScore - a.fitScore;
      });
  }, [refs, filter, query]);

  if (refs.length === 0) return null;

  return (
    <section className="rounded-xl border border-studio-border bg-studio-panel/60 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-200">
            1B. Choose Any Reference Template ({refs.length} More in Vault)
          </h4>
          <p className="text-[11px] text-slate-400">
            Un-cast Vault blueprints — zero blind-JS clip guessing. Open as a truly empty{" "}
            <span className="text-rose-300 font-semibold">Blank Template</span> (exact cut grid + reference music, neutral dark slots flagged for 1-click swap in Editor) or copy an AI Cast prompt.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="px-2.5 py-1 rounded-lg bg-studio-bg border border-studio-border text-[11px] text-slate-300 hover:border-studio-marigold"
        >
          {expanded ? "▾ Hide Templates" : `▸ Browse ${refs.length} Templates`}
        </button>
      </div>

      {expanded && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ["all", `All Vault (${counts.all})`],
                ["my_context", `With My Context (${counts.myContext})`],
                ["clean_audio", `Clean Direct Audio (${counts.cleanAudio})`],
              ] as Array<[FilterMode, string]>
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFilter(mode)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
                  filter === mode
                    ? "bg-studio-marigold text-black border-studio-marigold"
                    : "bg-studio-bg text-slate-300 border-studio-border hover:border-slate-500"
                }`}
              >
                {label}
              </button>
            ))}
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by @creator, title, style…"
              className="ml-auto min-w-[200px] bg-studio-bg border border-studio-border rounded-lg px-2.5 py-1 text-[11px] text-white placeholder:text-slate-500"
            />
          </div>

          {filtered.length === 0 ? (
            <div className="text-[11px] text-slate-400 py-3 text-center">No Vault templates match that filter.</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 max-h-[520px] overflow-auto pr-1">
              {filtered.map((r) => {
                const hasContext = Boolean(r.humanSpec?.whySaved || r.humanSpec?.unifyingLaw);
                const frameUrl = `/api/frame?path=${encodeURIComponent(r.refVideoPath)}&t=0.50`;
                return (
                  <div
                    key={r.refId}
                    className="rounded-lg border border-studio-border bg-studio-bg/80 p-3 flex flex-col justify-between gap-2.5"
                  >
                    <div className="flex gap-2.5 items-start">
                      <button
                        type="button"
                        onClick={() => onPreview(r.refId)}
                        title="Preview Reference Side-by-Side"
                        style={{ position: "relative", width: 52, height: 78, overflow: "hidden", flexShrink: 0 }}
                        className="relative bg-black rounded border border-studio-border hover:border-studio-marigold group"
                      >
                        <img
                          alt=""
                          loading="lazy"
                          src={frameUrl}
                          style={turnStyle(r.rotation)}
                          className="w-full h-full object-cover"
                        />
                        <span className="absolute inset-0 flex items-center justify-center bg-black/30 group-hover:bg-black/15">
                          <span className="w-5 h-5 rounded-full bg-black/80 border border-studio-marigold text-studio-marigold flex items-center justify-center text-[9px] pl-0.5">
                            ▶
                          </span>
                        </span>
                      </button>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-start justify-between gap-1.5">
                          <div className="font-semibold text-xs text-white truncate" title={r.title}>
                            {r.title}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {r.collaborativeLens?.targetSentiment && (
                              <span className="px-1.5 py-0.5 rounded bg-fuchsia-500/20 border border-fuchsia-400/40 text-fuchsia-200 text-[9px] font-bold">
                                2-Pass Lens
                              </span>
                            )}
                            {hasContext && (
                              <span className="px-1.5 py-0.5 rounded bg-violet-500/20 border border-violet-400/40 text-violet-200 text-[9px] font-bold">
                                My Notes
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {r.pacingSummary}
                          {r.audioContract === "clean_direct_ref_audio" ? " · Clean Ref Audio" : ""}
                        </div>
                        {r.aiReason ? (
                          <div className="text-[10px] text-amber-300/90 line-clamp-2" title={r.aiReason}>
                            AI note: {r.aiReason}
                          </div>
                        ) : r.collaborativeLens?.targetSentiment ? (
                          <div className="text-[10px] text-fuchsia-200/85 line-clamp-2" title={r.collaborativeLens.targetSentiment}>
                            Lens: {r.collaborativeLens.targetSentiment}
                          </div>
                        ) : r.humanSpec?.unifyingLaw ? (
                          <div className="text-[10px] text-slate-400 line-clamp-2" title={r.humanSpec.unifyingLaw}>
                            {r.humanSpec.unifyingLaw}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5 pt-1 border-t border-studio-border/60">
                      <button
                        type="button"
                        onClick={() => onPreview(r.refId)}
                        className="px-2 py-1.5 rounded bg-studio-panel border border-studio-border text-slate-200 text-[11px] font-semibold hover:border-studio-marigold"
                      >
                        ▶ Preview Ref
                      </button>
                      <button
                        type="button"
                        disabled={busy || r.slots.length === 0}
                        onClick={() => onOpenBlankTemplate(r)}
                        title="Open in Editor with exact cut timing + music and neutral BLANK slots (no blind-JS guesses)"
                        className="flex-1 px-2 py-1.5 rounded bg-rose-500/15 border border-rose-500/40 text-rose-200 hover:bg-rose-500/25 text-[11px] font-semibold disabled:opacity-40"
                      >
                        ⬚ Blank Template →
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const prompt = `Cast "${r.title}" (${r.refId}) for ${dayName} from its Stage-B audited clip_index.json (partial cast allowed — leave non-matching slots BLANK with whyLeftBlank), run paired Ref-vs-Candidate verify_audit_slots.py + Critic pass, and commit via studio_commit_day_audit.`;
                          void navigator.clipboard?.writeText(prompt);
                          setCopiedId(r.refId);
                          setTimeout(() => setCopiedId((cur) => (cur === r.refId ? null : cur)), 1800);
                        }}
                        title="Copy AI Cast Prompt (supports Partial Cast + Paired Ref Critic)"
                        className="px-2 py-1.5 rounded bg-studio-panel border border-studio-border text-slate-300 hover:text-white hover:border-studio-marigold text-[10px]"
                      >
                        {copiedId === r.refId ? "✓ Copied" : "AI Cast Prompt"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
