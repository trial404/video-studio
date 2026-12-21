import React, { useEffect, useState } from "react";
import {
  Clapperboard,
  Copy,
  Check,
  Repeat,
  Eye,
  Wand2,
  X,
  CheckCircle2,
  XCircle,
} from "lucide-react";
import type { EditorialReviewNote, StudioOp } from "@shared/schema";
import { formatTimecode } from "@shared/frameMath";
import { useStudioStore } from "../../state/useStudioStore";


export const EditorialReviewDrawer: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const selectedReviewNoteId = useStudioStore((s) => s.selectedReviewNoteId);
  const applyOps = useStudioStore((s) => s.applyOps);
  const runJob = useStudioStore((s) => s.runJob);
  const setCurrentFrame = useStudioStore((s) => s.setCurrentFrame);
  const setLoopRange = useStudioStore((s) => s.setLoopRange);
  const setIsPlaying = useStudioStore((s) => s.setIsPlaying);
  const setPreviewBinAssetId = useStudioStore((s) => s.setPreviewBinAssetId);
  const setShowReviewDrawer = useStudioStore((s) => s.setShowReviewDrawer);
  const pushToast = useStudioStore((s) => s.pushToast);

  const [creativeDirection, setCreativeDirection] = useState("");
  const [knownFriction, setKnownFriction] = useState("");
  const [copied, setCopied] = useState(false);
  const setActiveTab = useStudioStore(s => s.setActiveTab);
  const [autoFixing, setAutoFixing] = useState(false);

  useEffect(() => {
    if (!project) return;
    setCreativeDirection(project.editorialReview.brief.creativeDirection ?? "");
    setKnownFriction(project.editorialReview.brief.knownFriction ?? "");
  }, [project?.projectId, project?.editorialReview.brief.creativeDirection, project?.editorialReview.brief.knownFriction]);

  if (!project) return null;
  const fps = project.meta.fps;
  const notes = project.editorialReview.notes;

  const saveBrief = async () => {
    await applyOps(
      [
        {
          op: "update_editorial_brief",
          patch: {
            creativeDirection,
            knownFriction: knownFriction.trim() || undefined,
          },
        },
      ],
      "Updated editorial brief"
    );
  };

  const handlePrepAndCopyAudit = async () => {
    await saveBrief();
    await runJob("editorial-audit", { projectId: project.projectId });
    const prompt = [
      `Run Senior Editor Audit on Video Studio project "${project.projectId}" (rev ${project.revision}).`,
      creativeDirection ? `Creative Direction: ${creativeDirection}` : "",
      knownFriction ? `Known Friction: ${knownFriction}` : "",
      `Use MCP studio_prepare_editorial_audit, inspect audit_seams.jpg and audit_storyboard.jpg via read_file, evaluate all 7 Senior Editor lenses without flattery, and publish discrete actionable notes (with proposedOps where safe) via studio_publish_review_notes.`,
    ]
      .filter(Boolean)
      .join("\n");

    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      pushToast({ text: "Audit packet prepped & Chat Audit Prompt copied!", tone: "success" });
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      pushToast({ text: "Audit packet prepped (clipboard unavailable)", tone: "info" });
    }
  };

  const handleLoopBeat = (note: EditorialReviewNote) => {
    setCurrentFrame(note.startFrame);
    setLoopRange({
      startFrame: note.startFrame,
      endFrame: Math.max(note.startFrame + fps, note.endFrame),
    });
    setIsPlaying(true);
  };

  const handleApplyFix = async (note: EditorialReviewNote) => {
    const ops: StudioOp[] = [
      ...(note.proposedOps ?? []),
      { op: "set_review_note_status", noteId: note.id, status: "applied" },
    ];
    await applyOps(ops, `Applied Senior Editor Fix: ${note.headline}`);
  };

  const handleDismiss = async (note: EditorialReviewNote) => {
    await applyOps(
      [{ op: "set_review_note_status", noteId: note.id, status: "dismissed" }],
      `Dismissed review note ${note.id}`
    );
  };

  const openAnnotations = (project.editorialReview.annotations ?? []).filter(
    (a) => a.status === "open"
  );

  const handleAutoFixMarkups = async () => {
    setAutoFixing(true);
    try {
      const resp = await fetch(
        `/api/projects/${encodeURIComponent(project.projectId)}/auto-fix-markups`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: "auto" }),
        }
      );
      const data = (await resp.json()) as { ok?: boolean; resolvedCount?: number; error?: string };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      pushToast({
        text: `Auto-fixed ${data.resolvedCount ?? openAnnotations.length} markup(s) & re-rendered proxy!`,
        tone: "success",
      });
    } catch (err) {
      pushToast({ text: `Auto-Fix failed: ${String(err)}`, tone: "error" });
    } finally {
      setAutoFixing(false);
    }
  };

  const handleCopyMarkupTrigger = async () => {
    const prompt = `Resolve ${openAnnotations.length} timeline markup(s) on Video Studio project "${project.projectId}" (rev ${project.revision}). Call studio_pull_human_markup("${project.projectId}") first to get enriched transcriptWords/audio context, then patch cleanly while preserving humanLocked items.`;
    try {
      await navigator.clipboard.writeText(prompt);
      pushToast({ text: `Copied critique trigger (${openAnnotations.length} markups)!`, tone: "success" });
    } catch {
      pushToast({ text: "Clipboard unavailable", tone: "info" });
    }
  };

  const handleResolveAnnotation = async (annotationId: string) => {
    await fetch(`/api/projects/${encodeURIComponent(project.projectId)}/annotations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "resolve", annotationId }),
    });
  };

  return (
    <aside className="w-[360px] shrink-0 bg-studio-panel border-l border-studio-border flex flex-col h-full overflow-hidden text-xs">
      <div className="px-3 py-2.5 border-b border-studio-border flex items-center justify-between">
        <div className="flex items-center gap-1.5 font-semibold text-studio-marigold">
          <Clapperboard className="w-4 h-4" />
          Senior Editor Review (E)
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setActiveTab("batch")}
            className="px-2 py-0.5 rounded text-[10px] border bg-studio-bg text-slate-300 border-studio-border hover:text-white"
          >
            Batch Queue
          </button>
          <button
            onClick={() => setShowReviewDrawer(false)}
            className="text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Brief Inputs */}
      <div className="p-3 border-b border-studio-border space-y-2 bg-[#101218]">
        <label className="block">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Creative Direction / Emotional Takeaway
          </span>
          <textarea
            rows={2}
            value={creativeDirection}
            onChange={(e) => setCreativeDirection(e.target.value)}
            onBlur={saveBrief}
            placeholder="What should the viewer feel by the final shot?"
            className="w-full mt-1 bg-studio-bg border border-studio-border rounded p-2 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-studio-marigold resize-none"
          />
        </label>
        <label className="block">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Known Friction
          </span>
          <input
            type="text"
            value={knownFriction}
            onChange={(e) => setKnownFriction(e.target.value)}
            onBlur={saveBrief}
            placeholder="e.g. The live-to-VO transition feels abrupt at 0:45"
            className="w-full mt-1 bg-studio-bg border border-studio-border rounded px-2 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-studio-marigold"
          />
        </label>
        <button
          onClick={handlePrepAndCopyAudit}
          className="w-full py-2 rounded bg-studio-marigold hover:bg-amber-400 text-black font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors"
        >
          {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? "Copied Chat Audit Prompt!" : "Prep & Copy Chat Audit Prompt"}
        </button>
      </div>

      {/* Unresolved Human Timeline Markups */}
      {openAnnotations.length > 0 && (
        <div className="p-3 border-b border-studio-border bg-amber-500/5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-studio-marigold">
              {openAnnotations.length} Unresolved Markup{openAnnotations.length === 1 ? "" : "s"}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleCopyMarkupTrigger}
                title="Copy Critique Trigger for manual chat"
                className="px-2 py-1 rounded border border-studio-border bg-studio-bg text-slate-300 hover:text-white text-[10px]"
              >
                Copy Trigger
              </button>
              <button
                disabled={autoFixing}
                onClick={() => void handleAutoFixMarkups()}
                className="px-2.5 py-1 rounded bg-studio-marigold text-black font-semibold text-[10px] hover:brightness-110 disabled:opacity-50"
              >
                {autoFixing ? "Fixing..." : `Auto-Fix ${openAnnotations.length} Markup${openAnnotations.length === 1 ? "" : "s"}`}
              </button>
            </div>
          </div>
          <div className="space-y-1 max-h-32 overflow-y-auto">
            {openAnnotations.map((ann) => (
              <div
                key={ann.annotationId}
                className="flex items-start justify-between gap-2 rounded bg-studio-bg border border-studio-border p-1.5"
              >
                <div className="min-w-0">
                  <div className="text-[10px] font-mono text-studio-marigold">
                    {ann.targetKind} · {formatTimecode(ann.frameRange[0], fps)}–{formatTimecode(ann.frameRange[1], fps)}
                  </div>
                  <div className="text-[10px] text-slate-300 truncate">
                    [{ann.tags.join(", ")}] {ann.note}
                  </div>
                </div>
                <button
                  onClick={() => void handleResolveAnnotation(ann.annotationId)}
                  className="text-[10px] text-slate-400 hover:text-emerald-300 shrink-0"
                  title="Mark resolved"
                >
                  Resolve
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Review Note Cards */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {notes.length === 0 && (
          <div className="text-center py-8 text-slate-500 space-y-1">
            <Clapperboard className="w-6 h-6 mx-auto opacity-40" />
            <p>No Senior Editor notes yet.</p>
            <p className="text-[11px]">
              Click <b>Prep & Copy Chat Audit Prompt</b> and paste in Antigravity chat. Notes push live via SSE.
            </p>
          </div>
        )}

        {notes.map((note, idx) => {
          const isSelected = selectedReviewNoteId === note.id;
          const isClosed = note.status !== "open";
          return (
            <div
              key={note.id}
              className={`rounded-md border p-2.5 space-y-2 transition-colors ${
                isClosed
                  ? "bg-studio-bg/50 border-studio-border/60 opacity-60"
                  : isSelected
                    ? "bg-studio-bg border-studio-marigold ring-1 ring-studio-marigold/40"
                    : "bg-studio-bg border-studio-border"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-mono text-[10px] font-bold px-1.5 py-0.2 rounded bg-[#1E222B] text-slate-200">
                    #{idx + 1}
                  </span>
                  <span
                    className={`text-[9px] uppercase font-bold px-1.5 py-0.5 rounded ${
                      note.severity === "high_impact"
                        ? "bg-studio-ref/20 text-studio-ref border border-studio-ref/40"
                        : note.severity === "polish"
                          ? "bg-studio-marigold/20 text-studio-marigold border border-studio-marigold/40"
                          : "bg-studio-vo/20 text-studio-vo border border-studio-vo/40"
                    }`}
                  >
                    {note.severity.replace("_", " ")}
                  </span>
                  <span className="text-[9px] font-mono text-slate-400">
                    {note.lens.replace(/_/g, " ")}
                  </span>
                </div>
                <span className="font-mono text-[10px] text-slate-400 shrink-0">
                  {formatTimecode(note.startFrame, fps)}
                </span>
              </div>

              <div className="font-semibold text-slate-100 leading-snug">{note.headline}</div>
              <p className="text-[11px] text-slate-400 leading-relaxed">{note.diagnosis}</p>
              <div className="text-[11px] text-slate-200 bg-[#13151A] border border-studio-border rounded p-2 leading-relaxed">
                <span className="text-studio-marigold font-semibold">Fix: </span>
                {note.prescription}
              </div>

              {note.status === "applied" && (
                <div className="text-[10px] text-emerald-400 flex items-center gap-1 font-medium">
                  <CheckCircle2 className="w-3 h-3" /> Applied (Cmd+Z to undo)
                </div>
              )}
              {note.status === "dismissed" && (
                <div className="text-[10px] text-slate-500 flex items-center gap-1">
                  <XCircle className="w-3 h-3" /> Dismissed
                </div>
              )}

              <div className="flex flex-wrap gap-1.5 pt-1">
                <button
                  onClick={() => handleLoopBeat(note)}
                  className="text-[10px] px-2 py-1 rounded bg-[#1E222B] hover:bg-slate-700 text-slate-200 flex items-center gap-1"
                >
                  <Repeat className="w-3 h-3 text-studio-marigold" /> Loop Beat
                </button>

                {note.suggestedBinAssetIds && note.suggestedBinAssetIds.length > 0 && (
                  <button
                    onClick={() => setPreviewBinAssetId(note.suggestedBinAssetIds![0])}
                    className="text-[10px] px-2 py-1 rounded bg-[#1E222B] hover:bg-slate-700 text-studio-live flex items-center gap-1"
                  >
                    <Eye className="w-3 h-3" /> Preview Bin Swap
                  </button>
                )}

                {note.status === "open" && note.proposedOps && note.proposedOps.length > 0 && (
                  <button
                    onClick={() => handleApplyFix(note)}
                    className="text-[10px] px-2 py-1 rounded bg-studio-marigold hover:bg-amber-400 text-black font-semibold flex items-center gap-1"
                  >
                    <Wand2 className="w-3 h-3" /> Apply Fix
                  </button>
                )}

                {note.status === "open" && (
                  <button
                    onClick={() => handleDismiss(note)}
                    className="text-[10px] px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] text-slate-400 hover:text-slate-200 border border-studio-border ml-auto"
                  >
                    Dismiss
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
};
