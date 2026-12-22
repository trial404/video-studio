import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ClipboardCopy, Copy, ImagePlus, ShieldCheck, Sparkles, X } from "lucide-react";
import { findItemById, useStudioStore } from "../state/useStudioStore";

interface UploadedAttachment {
  path: string;
  filename: string;
  previewUrl: string;
}

export const ProjectHandoffPill: React.FC<{
  issueCount: number;
  onOpenQuality: () => void;
}> = ({ issueCount, onOpenQuality }) => {
  const project = useStudioStore((s) => s.project);
  const activeTab = useStudioStore((s) => s.activeTab);
  const selectedItemId = useStudioStore((s) => s.selectedItemId);
  const currentFrame = useStudioStore((s) => s.currentFrame);
  const pushToast = useStudioStore((s) => s.pushToast);

  const [open, setOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedPacket, setCopiedPacket] = useState(false);
  const [note, setNote] = useState("");
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!project) return null;

  const fps = project.meta.fps || 30;
  const playheadSec = (currentFrame / fps).toFixed(2);
  const selectedItem = selectedItemId ? findItemById(project, selectedItemId) : null;
  const selectedAsset =
    selectedItem && "assetId" in selectedItem && selectedItem.assetId
      ? project.assets[selectedItem.assetId]
      : null;
  const pinnedRefId = project.references?.pinnedRefIds?.[0] ?? null;

  const uploadImageFile = async (file: File) => {
    if (!file.type.startsWith("image/")) return;
    setUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Failed to read image"));
        reader.readAsDataURL(file);
      });
      const res = await fetch("/api/session/attachment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.projectId,
          filename: file.name,
          dataUrl,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; path?: string; filename?: string; error?: string };
      if (!res.ok || !data.ok || !data.path) {
        throw new Error(data.error || "Screenshot upload failed");
      }
      setAttachments((prev) => [
        ...prev,
        { path: data.path!, filename: data.filename || file.name, previewUrl: dataUrl },
      ]);
    } catch (err) {
      pushToast({
        text: err instanceof Error ? err.message : "Failed to save screenshot",
        tone: "error",
      });
    } finally {
      setUploading(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgItem = items.find((it) => it.type.startsWith("image/"));
    if (imgItem) {
      const file = imgItem.getAsFile();
      if (file) {
        e.preventDefault();
        void uploadImageFile(file);
      }
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files || []).filter((f) => f.type.startsWith("image/"));
    for (const f of files) {
      void uploadImageFile(f);
    }
  };

  const copyIdOnly = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    try {
      await navigator.clipboard.writeText(project.projectId);
      setCopiedId(true);
      pushToast({ text: `Copied Project ID: ${project.projectId}`, tone: "success" });
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch {
      pushToast({ text: "Clipboard copy blocked by browser", tone: "warning" });
    }
  };

  const buildHandoffText = () => {
    const lines: string[] = [
      `Video Studio Active Project Handoff`,
      `- Project ID: \`${project.projectId}\``,
      `- Title: ${project.meta.title}`,
      `- Active Tab: ${activeTab} | Playhead: ${playheadSec}s (frame ${currentFrame} @ ${fps}fps)`,
    ];
    if (selectedItem) {
      const durSec = (selectedItem.durationInFrames / fps).toFixed(2);
      const trimSec =
        selectedItem.type === "video" ? ` @ in ${((selectedItem.trimBeforeFrames ?? 0) / fps).toFixed(2)}s` : "";
      lines.push(
        `- Selected Clip: \`${selectedItem.id}\` on \`${selectedItem.trackId}\` (${selectedAsset?.filename || selectedItem.label || selectedItem.type}${trimSec}, ${durSec}s)`
      );
    }
    if (activeTab === "finish") {
      lines.push(
        `- Finish State: Tab 3 Color & FX active — preserve all existing clip \`wgpuGrade\` and global \`wgpuOptical\` settings when applying timeline/title/beat edits`
      );
    }
    if (pinnedRefId) {
      lines.push(`- Pinned Reference ID: \`${pinnedRefId}\``);
    }
    if (attachments.length > 0) {
      lines.push(`- Attached Screenshots:`);
      for (const att of attachments) {
        lines.push(`  - \`${att.path}\``);
      }
    }
    if (note.trim()) {
      lines.push(``, `Request:`, note.trim());
    }
    return lines.join("\n");
  };

  const copyFullHandoff = async () => {
    const text = buildHandoffText();
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPacket(true);
      pushToast({ text: "Copied AI handoff packet to clipboard — paste into chat", tone: "success" });
      window.setTimeout(() => setCopiedPacket(false), 2000);
    } catch {
      pushToast({ text: "Clipboard copy blocked by browser", tone: "warning" });
    }
  };

  return (
    <div ref={popoverRef} className="relative flex items-center">
      <div className="flex items-center rounded border border-studio-marigold/50 bg-studio-marigold/10 overflow-hidden">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          title="Open AI Project Handoff (copy Project ID, add instructions & screenshots)"
          className="px-2 py-1 text-[11px] flex items-center gap-1.5 text-amber-200 hover:bg-studio-marigold/20 transition-colors max-w-[280px]"
        >
          <Sparkles className="w-3 h-3 text-studio-marigold shrink-0" />
          <span className="text-[10px] uppercase tracking-wider text-amber-300/80 font-semibold shrink-0">
            Project ID
          </span>
          <span className="font-mono text-[11px] text-white truncate">{project.projectId}</span>
          <ChevronDown className={`w-3 h-3 text-amber-300 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
        <button
          type="button"
          onClick={(e) => void copyIdOnly(e)}
          title="Quick-copy Project ID to clipboard"
          className="px-1.5 py-1 border-l border-studio-marigold/30 text-amber-200 hover:bg-studio-marigold/25 transition-colors"
        >
          {copiedId ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
        </button>
      </div>

      {open && (
        <div
          onPaste={handlePaste}
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleDrop}
          className="absolute right-0 top-full mt-1.5 w-[430px] max-w-[92vw] rounded-xl border border-studio-border bg-[#12151D] shadow-2xl z-50 p-3.5 space-y-3 text-xs whitespace-normal"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] uppercase tracking-wider text-studio-marigold font-semibold">
                AI Chat Handoff · Live Project Context
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-white break-all select-all">
                {project.projectId}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void copyIdOnly()}
              className="px-2 py-1 rounded bg-studio-bg border border-studio-border hover:border-studio-marigold text-[10px] text-slate-200 flex items-center gap-1 shrink-0"
            >
              {copiedId ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              {copiedId ? "Copied" : "Copy ID"}
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
            <span className="px-1.5 py-0.5 rounded bg-[#1A1F2B] border border-studio-border text-slate-300">
              Playhead {playheadSec}s
            </span>
            {selectedItem && (
              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-200">
                Selected: {selectedItem.id} ({selectedAsset?.filename || selectedItem.label || selectedItem.type})
              </span>
            )}
            {pinnedRefId && (
              <span className="px-1.5 py-0.5 rounded bg-sky-500/10 border border-sky-500/30 text-sky-300 truncate max-w-full">
                Ref: {pinnedRefId}
              </span>
            )}
          </div>

          <div>
            <label className="block text-[10px] text-slate-400 mb-1">
              Instructions for AI (paste screenshots with Cmd+V anywhere here)
            </label>
            <textarea
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Add the Art of Noticing intro text overlay animation to slot_1 (IMG_6786) matching the reference..."
              className="w-full rounded-lg bg-[#0B0D12] border border-studio-border focus:border-studio-marigold focus:outline-none px-2.5 py-2 text-xs text-slate-100 placeholder:text-slate-500 resize-y"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] text-slate-400">
                Screenshots ({attachments.length}) · drag/drop, Cmd+V, or pick
              </span>
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="px-2 py-1 rounded bg-studio-bg border border-studio-border hover:border-studio-marigold text-[10px] text-slate-200 flex items-center gap-1 disabled:opacity-40"
              >
                <ImagePlus className="w-3 h-3" />
                {uploading ? "Saving…" : "Add Screenshot"}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  for (const f of files) void uploadImageFile(f);
                  e.target.value = "";
                }}
              />
            </div>

            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {attachments.map((att, idx) => (
                  <div
                    key={att.path}
                    className="relative group w-16 h-16 rounded border border-studio-border overflow-hidden bg-black"
                    title={att.path}
                  >
                    <img src={att.previewUrl} alt={att.filename} className="w-full h-full object-cover" />
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                      className="absolute top-0.5 right-0.5 p-0.5 rounded bg-black/80 text-slate-200 hover:text-red-300"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-studio-border">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenQuality();
              }}
              className={`text-[10px] flex items-center gap-1 hover:underline ${
                issueCount > 0 ? "text-amber-300" : "text-emerald-300"
              }`}
            >
              <ShieldCheck className="w-3 h-3" />
              Quality checks ({issueCount})
            </button>

            <button
              type="button"
              onClick={() => void copyFullHandoff()}
              className="px-3 py-1.5 rounded-lg bg-studio-marigold hover:bg-amber-400 text-black font-bold text-[11px] flex items-center gap-1.5"
            >
              {copiedPacket ? <Check className="w-3.5 h-3.5" /> : <ClipboardCopy className="w-3.5 h-3.5" />}
              {copiedPacket ? "Copied to Clipboard!" : "Copy AI Handoff to Clipboard"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
