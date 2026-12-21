import React, { useMemo, useState } from "react";
import { ShieldCheck, ScrollText, SlidersHorizontal, Wand2, Crosshair, Repeat2 } from "lucide-react";
import type { ProjectDocument, StudioOp, SubtitlePhraseItem, VideoClipItem } from "@shared/schema";
import { lintProject, type LintIssue } from "@shared/editorialLinter";
import { formatTimecode } from "@shared/frameMath";
import { useStudioStore } from "../../state/useStudioStore";
import { assetStem, useClipIndexStore, type RightPanelTab } from "../../state/useClipIndexStore";
import { InspectorPanel } from "./InspectorPanel";

const TABS: Array<{ id: RightPanelTab; label: string; icon: React.ReactNode }> = [
  { id: "quality", label: "Quality & markup", icon: <ShieldCheck className="w-3.5 h-3.5" /> },
  { id: "script", label: "Script & beats", icon: <ScrollText className="w-3.5 h-3.5" /> },
  { id: "audio", label: "Audio & style", icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
];

/** Deterministic one-click fix for a linter issue, when one exists. */
function fixFor(issue: LintIssue, project: ProjectDocument): { label: string; ops: StudioOp[] } | null {
  const fps = project.meta.fps || 24;
  const item = issue.itemId
    ? project.tracks.flatMap((t) => t.items).find((i) => i.id === issue.itemId)
    : undefined;
  switch (issue.ruleId) {
    case "SAFE_ZONE_VIOLATION":
      return { label: "Move to 68%", ops: [{ op: "set_subtitle_style", patch: { yPercent: 68 } }] };
    case "DEAD_STATIC_PHOTO_HOLD":
      return item
        ? {
            label: "Add slow push-in",
            ops: [{ op: "update_item", itemId: item.id, patch: { kenBurns: { startScale: 1, endScale: 1.08, startXPct: 0, startYPct: 0, endXPct: 0, endYPct: -1.5 } } }],
          }
        : null;
    case "VOICE_TO_MUSIC_MASKING":
      return item && item.type === "audio"
        ? { label: "Lower music 6 dB", ops: [{ op: "update_item", itemId: item.id, patch: { gainDb: item.gainDb - 6 } }] }
        : null;
    case "UNBRIDGED_LIVE_BREAKOUT":
      return item && item.type === "audio"
        ? { label: "Add 250 ms fade", ops: [{ op: "update_item", itemId: item.id, patch: { fadeInFrames: Math.round(fps * 0.25) } }] }
        : null;
    case "VO_CADENCE_VIOLATION":
      return item
        ? { label: "Add 250 ms breath", ops: [{ op: "move_item", itemId: item.id, startFrame: item.startFrame + Math.round(fps * 0.25) }] }
        : null;
    default:
      return null;
  }
}

const QualityTab: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const applyOps = useStudioStore((s) => s.applyOps);
  const setCurrentFrame = useStudioStore((s) => s.setCurrentFrame);
  const pushToast = useStudioStore((s) => s.pushToast);
  const clipIndex = useClipIndexStore((s) => s.clipIndex);
  const [fixing, setFixing] = useState(false);

  const report = useMemo(
    () => (project ? lintProject(project, { clipIndex: clipIndex ?? undefined }) : null),
    [project, clipIndex]
  );
  if (!project || !report) return null;
  const fps = project.meta.fps || 24;
  const openMarkups = (project.editorialReview.annotations ?? []).filter((a) => a.status === "open");

  const autoFix = async () => {
    setFixing(true);
    try {
      const resp = await fetch(`/api/projects/${encodeURIComponent(project.projectId)}/auto-fix-markups`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "auto" }),
      });
      const data = (await resp.json()) as { resolvedCount?: number; error?: string };
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      pushToast({ text: `Fixed ${data.resolvedCount ?? 0} markups and re-rendered the proxy`, tone: "success" });
    } catch (err) {
      pushToast({ text: `Auto-fix failed: ${String(err)}`, tone: "error" });
    } finally {
      setFixing(false);
    }
  };

  return (
    <div className="p-3 space-y-3 text-xs">
      <div className={`rounded-md border px-2.5 py-2 ${report.failCount ? "border-red-500/40 bg-red-500/5" : "border-emerald-500/40 bg-emerald-500/5"}`}>
        <div className={`font-semibold ${report.failCount ? "text-red-300" : "text-emerald-300"}`}>
          {report.failCount ? `${report.failCount} blocking issue${report.failCount === 1 ? "" : "s"}` : "No blocking issues"}
        </div>
        <div className="text-[10px] text-slate-400">
          {report.warnCount} warning{report.warnCount === 1 ? "" : "s"}
          {clipIndex ? "" : " · index the bin to check dead zones and phantom sounds"}
        </div>
      </div>

      <div className="space-y-1.5">
        {report.issues.map((issue, i) => {
          const fix = fixFor(issue, project);
          return (
            <div key={`${issue.ruleId}_${i}`} className="rounded border border-studio-border bg-studio-bg p-2 space-y-1">
              <div className="flex items-center gap-1.5">
                <span className={`w-1.5 h-1.5 rounded-full ${issue.severity === "FAIL" ? "bg-red-400" : "bg-amber-300"}`} />
                <span className="text-[10px] text-slate-300 flex-1">{issue.message}</span>
              </div>
              <div className="flex items-center gap-1.5">
                {typeof issue.startSec === "number" && (
                  <button
                    onClick={() => setCurrentFrame(Math.round((issue.startSec ?? 0) * fps))}
                    className="text-[10px] flex items-center gap-1 text-slate-400 hover:text-white"
                  >
                    <Crosshair className="w-3 h-3" /> {formatTimecode(Math.round(issue.startSec * fps), fps)}
                  </button>
                )}
                {fix && (
                  <button
                    onClick={() => void applyOps(fix.ops, `Quality fix: ${fix.label}`)}
                    className="ml-auto px-2 py-0.5 rounded bg-studio-marigold text-black text-[10px] font-semibold"
                  >
                    {fix.label}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="border-t border-studio-border pt-2 space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-slate-300">{openMarkups.length} open markup{openMarkups.length === 1 ? "" : "s"}</span>
          <button
            disabled={fixing || openMarkups.length === 0}
            onClick={() => void autoFix()}
            className="px-2.5 py-1 rounded bg-studio-marigold text-black text-[10px] font-semibold flex items-center gap-1 disabled:opacity-40"
          >
            <Wand2 className="w-3 h-3" /> {fixing ? "Fixing…" : `Auto-Fix ${openMarkups.length} Markups`}
          </button>
        </div>
        {openMarkups.map((m) => (
          <button
            key={m.annotationId}
            onClick={() => setCurrentFrame(m.frameRange[0])}
            className="w-full text-left rounded bg-studio-bg border border-studio-border px-2 py-1 text-[10px] text-slate-300"
          >
            {formatTimecode(m.frameRange[0], fps)} · {m.tags.join(", ")} {m.note && `— ${m.note}`}
          </button>
        ))}
        {openMarkups.length === 0 && (
          <div className="text-[10px] text-slate-500">Option-click any clip or cut on the timeline to leave a note for the AI.</div>
        )}
      </div>
    </div>
  );
};

interface Sentence {
  text: string;
  startFrame: number;
  endFrame: number;
}

function buildSentences(phrases: SubtitlePhraseItem[]): Sentence[] {
  const out: Sentence[] = [];
  let cur: Sentence | null = null;
  for (const p of [...phrases].sort((a, b) => a.startFrame - b.startFrame)) {
    const text = p.words.map((w) => w.text).join(" ").trim();
    if (!cur) cur = { text, startFrame: p.startFrame, endFrame: p.startFrame + p.durationInFrames };
    else {
      cur.text = `${cur.text} ${text}`;
      cur.endFrame = p.startFrame + p.durationInFrames;
    }
    if (/[.!?…]$/.test(text) || cur.text.length > 140) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const ScriptTab: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const applyOps = useStudioStore((s) => s.applyOps);
  const setCurrentFrame = useStudioStore((s) => s.setCurrentFrame);
  const clipIndex = useClipIndexStore((s) => s.clipIndex);
  const frame = useStudioStore(s => s.currentFrame);
  const [swapFor, setSwapFor] = useState<string | null>(null);

  if (!project) return null;
  const fps = project.meta.fps || 24;
  const phrases = (project.tracks.find((t) => t.id === "S1_SUBS")?.items ?? []).filter(
    (i): i is SubtitlePhraseItem => i.type === "subtitle_phrase"
  );
  const v1 = (project.tracks.find((t) => t.id === "V1_MAIN")?.items ?? []).filter(
    (i): i is VideoClipItem => i.type === "video"
  );
  const sentences = buildSentences(phrases);
  const usedStems = new Set(v1.map((v) => assetStem(project.assets[v.assetId]?.filename ?? "")));
  const stemToAssetId = new Map(Object.values(project.assets).map((a) => [assetStem(a.filename), a.id]));

  if (sentences.length === 0) {
    return <div className="p-4 text-xs text-slate-500">Add subtitles (transcribe a voice or live clip) to see the script paired with its shots.</div>;
  }

  return (
    <div className="p-3 space-y-2 text-xs">
      {sentences.map((s, i) => {
        const mid = Math.round((s.startFrame + s.endFrame) / 2);
        const cover = v1.find((v) => v.startFrame <= mid && v.startFrame + v.durationInFrames > mid);
        const coverAsset = cover ? project.assets[cover.assetId] : undefined;
        const thumbT = cover ? (cover.trimBeforeFrames + (mid - cover.startFrame)) / fps : 0;
        const words = s.text.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
        const alternatives = clipIndex
          ? Object.values(clipIndex.assets)
              .flatMap((a) => a.cleanShots)
              .filter((cs) => cover && !cs.hasTalkingFace && stemToAssetId.has(cs.assetId) &&
                stemToAssetId.get(cs.assetId) !== cover.assetId &&
                (cs.cleanOutSec - cs.cleanInSec) * fps >= cover.durationInFrames * (cover.playbackRate || 1))
              .map((cs) => ({
                cs,
                score:
                  cs.keywords.filter((k) => words.includes(k.toLowerCase())).length * 2 +
                  (usedStems.has(cs.assetId) ? 0 : 1),
              }))
              .sort((a, b) => b.score - a.score)
              .slice(0, 4)
          : [];
        const key = `s_${i}`;
        return (
          <div key={key} className={`rounded border p-2 space-y-1.5 ${frame >= s.startFrame && frame < s.endFrame ? "border-studio-marigold bg-studio-marigold/5" : "border-studio-border bg-studio-bg"}`}>
            <div className="flex gap-2">
              <button onClick={() => setCurrentFrame(s.startFrame)} className="shrink-0" title="Jump to sentence">
                {coverAsset ? (
                  <img
                    src={`/api/frame?path=${encodeURIComponent(coverAsset.proxyPath)}&t=${thumbT.toFixed(2)}`}
                    alt=""
                    className="w-10 h-16 object-cover rounded-sm bg-black"
                  />
                ) : (
                  <div className="w-10 h-16 rounded-sm bg-black/60" />
                )}
              </button>
              <div className="flex-1 min-w-0">
                <div className="text-[10px] text-slate-500 tabular-nums">{formatTimecode(s.startFrame, fps)}</div>
                <div className="text-[11px] text-slate-200 leading-snug">{s.text}</div>
                {coverAsset && <div className="text-[10px] text-slate-500 truncate">{coverAsset.filename}</div>}
              </div>
            </div>
            {cover && alternatives.length > 0 && (
              <div>
                <button
                  onClick={() => setSwapFor(swapFor === key ? null : key)}
                  className="text-[10px] flex items-center gap-1 text-studio-marigold hover:underline"
                >
                  <Repeat2 className="w-3 h-3" /> Swap shot
                </button>
                {swapFor === key && (
                  <div className="mt-1 grid grid-cols-4 gap-1">
                    {alternatives.map(({ cs }) => {
                      const altAssetId = stemToAssetId.get(cs.assetId)!;
                      const altAsset = project.assets[altAssetId];
                      return (
                        <button
                          key={cs.selectId}
                          title={cs.description || cs.selectId}
                          onClick={() =>
                            void applyOps(
                              [
                                {
                                  op: "update_item",
                                  itemId: cover.id,
                                  patch: { assetId: altAssetId, trimBeforeFrames: Math.round(cs.cleanInSec * fps) },
                                },
                              ],
                              `Swapped shot to ${cs.selectId}`
                            )
                          }
                          className="rounded overflow-hidden border border-studio-border hover:border-studio-marigold"
                        >
                          <img
                            src={`/api/frame?path=${encodeURIComponent(altAsset.proxyPath)}&t=${cs.visualPeakSec.toFixed(2)}`}
                            alt={cs.selectId}
                            className="w-full h-14 object-cover bg-black"
                          />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

const MIX_PROFILES: Array<{ id: string; label: string; music: number; sfx: number }> = [
  { id: "voice", label: "Voice-led", music: -8, sfx: -4 },
  { id: "music", label: "Music-led", music: 0, sfx: -6 },
  { id: "live", label: "Live & ambient", music: -12, sfx: 0 },
];

const AudioStyleTab: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const applyOps = useStudioStore((s) => s.applyOps);
  const dualStem = useClipIndexStore((s) => s.dualStemExport);
  const setDualStem = useClipIndexStore((s) => s.setDualStemExport);
  const [yDraft, setYDraft] = useState<number | null>(null);
  if (!project) return null;
  const y = yDraft ?? project.subtitleStyle.yPercent;
  const safe = y >= 14 && y <= 76;

  return (
    <div className="flex flex-col">
      <div className="p-3 space-y-3 text-xs border-b border-studio-border">
        <div className="space-y-1">
          <div className="text-[11px] text-slate-300">Mix profile</div>
          <div className="flex gap-1">
            {MIX_PROFILES.map((p) => (
              <button
                key={p.id}
                onClick={() =>
                  void applyOps(
                    [
                      { op: "update_track", trackId: "A3_MUSIC", patch: { gainDb: p.music } },
                      { op: "update_track", trackId: "A4_SFX", patch: { gainDb: p.sfx } },
                    ],
                    `Mix profile: ${p.label}`
                  )
                }
                className="flex-1 px-2 py-1 rounded border border-studio-border text-[10px] text-slate-200 hover:border-studio-marigold"
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <label className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-slate-300">
            Dual-stem export
            <span className="block text-[10px] text-slate-500">Voice and ambience only, for adding platform audio</span>
          </span>
          <input type="checkbox" checked={dualStem} onChange={(e) => setDualStem(e.target.checked)} />
        </label>

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-300">Vertical Position Y%</span>
            <span className={`text-[10px] tabular-nums ${safe ? "text-emerald-300" : "text-red-300"}`}>{y.toFixed(0)}%</span>
          </div>
          <div className="relative h-5">
            <div className="absolute top-2 left-0 right-0 h-1 rounded bg-red-500/30" />
            <div className="absolute top-2 h-1 rounded bg-emerald-500/50" style={{ left: "14%", width: "62%" }} />
            <input
              type="range"
              aria-label="Vertical position Y%"
              min={0}
              max={100}
              step={1}
              value={y}
              onChange={(e) => setYDraft(Number(e.target.value))}
              onKeyUp={e => e.currentTarget.blur()}
              onBlur={() => {
                if (yDraft === null) return;
                void applyOps([{ op: "set_subtitle_style", patch: { yPercent: yDraft } }], `Caption height ${yDraft}%`);
                setYDraft(null);
              }}
              onPointerUp={e => e.currentTarget.blur()}
              className="absolute inset-0 w-full appearance-none bg-transparent accent-white"
            />
          </div>
          <div className="text-[10px] text-slate-500">Green band stays clear of Reels captions and buttons (14–76%).</div>
        </div>
      </div>
      <div className="[&>aside]:w-full [&>aside]:border-l-0 [&>aside]:h-auto">
        <InspectorPanel />
      </div>
    </div>
  );
};

export const RightPanelTabs: React.FC<{ layout?: "side" | "bottom" }> = ({ layout = "side" }) => {
  const tab = useClipIndexStore((s) => s.rightPanelTab);
  const setTab = useClipIndexStore((s) => s.setRightPanelTab);
  const [expanded, setExpanded] = useState(false);

  if (layout === "bottom") {
    return (
      <section className="shrink-0 bg-studio-panel border-t border-studio-border flex flex-col">
        <div role="tablist" className="shrink-0 flex items-center gap-1 px-2 border-b border-studio-border/60 bg-studio-bg/60">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={expanded && tab === t.id}
              onClick={() => {
                if (expanded && tab === t.id) {
                  setExpanded(false);
                } else {
                  setTab(t.id);
                  setExpanded(true);
                }
              }}
              className={`px-3 py-1.5 text-[11px] flex items-center gap-1.5 border-b-2 transition-colors ${
                expanded && tab === t.id
                  ? "border-studio-marigold text-studio-marigold font-semibold"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="ml-auto px-2 py-1 text-[10px] text-slate-400 hover:text-slate-200"
          >
            {expanded ? "▼ Collapse" : "▲ Expand Audio / Script / Markup"}
          </button>
        </div>
        {expanded && (
          <div className="h-[220px] overflow-y-auto">
            {tab === "quality" && <QualityTab />}
            {tab === "script" && <ScriptTab />}
            {tab === "audio" && <AudioStyleTab />}
          </div>
        )}
      </section>
    );
  }

  return (
    <aside className="w-[340px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col h-full overflow-hidden">
      <div role="tablist" className="shrink-0 flex border-b border-studio-border">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`flex-1 py-2 text-[11px] flex items-center justify-center gap-1 border-b-2 ${
              tab === t.id ? "border-studio-marigold text-studio-marigold" : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">
        {tab === "quality" && <QualityTab />}
        {tab === "script" && <ScriptTab />}
        {tab === "audio" && <AudioStyleTab />}
      </div>
    </aside>
  );
};
