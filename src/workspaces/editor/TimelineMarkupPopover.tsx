import React, { useEffect, useRef, useState } from "react";
import { Mic, MicOff, X, Check, Tag } from "lucide-react";
import type { TimelineAnnotationTag } from "@shared/schema";
import { formatTimecode } from "@shared/frameMath";
import { useStudioStore } from "../../state/useStudioStore";

export const MARKUP_TAG_OPTIONS: Array<{ key: string; tag: TimelineAnnotationTag; label: string }> = [
  { key: "1", tag: "jarring_cut", label: "Jarring Cut" },
  { key: "2", tag: "clipped_word", label: "Clipped Word" },
  { key: "3", tag: "trim_dead_action", label: "Trim Dead Action" },
  { key: "4", tag: "swap_broll", label: "Swap B-Roll" },
  { key: "5", tag: "too_slow_or_static", label: "Too Slow / Static" },
  { key: "6", tag: "make_collage", label: "Make Collage" },
  { key: "7", tag: "audio_too_loud", label: "Audio Too Loud" },
  { key: "8", tag: "kill_sfx_or_fx", label: "Kill SFX/FX" },
  { key: "9", tag: "lock_good", label: "Lock Good" },
];

export interface MarkupDraftTarget {
  targetKind: "seam" | "range" | "clip" | "canvas_box";
  frameRange: [number, number];
  trackId?: string;
  clipId?: string;
  sourceBeatId?: string;
}

interface TimelineMarkupPopoverProps {
  projectId: string;
  fps: number;
  target: MarkupDraftTarget;
  onClose: () => void;
}

export const TimelineMarkupPopover: React.FC<TimelineMarkupPopoverProps> = ({
  projectId,
  fps,
  target,
  onClose,
}) => {
  const pushToast = useStudioStore((s) => s.pushToast);
  const [selectedTags, setSelectedTags] = useState<TimelineAnnotationTag[]>(
    target.targetKind === "seam" ? ["jarring_cut"] : ["trim_dead_action"]
  );
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  const toggleTag = (tag: TimelineAnnotationTag) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        if (e.key === "Escape") onClose();
        return;
      }
      const match = MARKUP_TAG_OPTIONS.find((o) => o.key === e.key);
      if (match) {
        e.preventDefault();
        toggleTag(match.tag);
      } else if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggleVoiceNote = async () => {
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
        const buf = await blob.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const audioBase64 = btoa(bin);
        try {
          const resp = await fetch("/api/transcribe-note", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ audioBase64, ext: "webm" }),
          });
          const data = (await resp.json()) as { ok?: boolean; text?: string; error?: string };
          if (data.ok && data.text) {
            setNote((prev) => (prev ? `${prev} ${data.text}` : data.text!));
          } else {
            pushToast({ text: data.error || "Voice transcription failed", tone: "error" });
          }
        } catch (err) {
          pushToast({ text: String(err), tone: "error" });
        }
      };
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      pushToast({ text: "Microphone access unavailable", tone: "error" });
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const annotation = {
        annotationId: `ann_${Date.now().toString(36)}`,
        createdAt: new Date().toISOString(),
        status: "open",
        targetKind: target.targetKind,
        frameRange: target.frameRange,
        ...(target.trackId ? { trackId: target.trackId } : {}),
        ...(target.clipId ? { clipId: target.clipId } : {}),
        ...(target.sourceBeatId ? { sourceBeatId: target.sourceBeatId } : {}),
        tags: selectedTags.length > 0 ? selectedTags : ["trim_dead_action"],
        note: note.trim(),
      };
      const resp = await fetch(`/api/projects/${encodeURIComponent(projectId)}/annotations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add", annotation }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      pushToast({
        text: selectedTags.includes("lock_good")
          ? "Beat locked & markup saved"
          : "Timeline markup saved for AI",
        tone: "success",
      });
      onClose();
    } catch (err) {
      pushToast({ text: `Failed to save markup: ${String(err)}`, tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs">
      <div className="w-[460px] rounded-xl border border-studio-border bg-studio-panel shadow-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Tag className="w-4 h-4 text-studio-marigold" />
            <span className="text-xs font-semibold uppercase tracking-wider text-studio-text">
              Timeline Markup · {target.targetKind}
            </span>
            <span className="text-[11px] font-mono text-studio-muted">
              {formatTimecode(target.frameRange[0], fps)}–{formatTimecode(target.frameRange[1], fps)}
            </span>
          </div>
          <button onClick={onClose} className="text-studio-muted hover:text-studio-text">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {MARKUP_TAG_OPTIONS.map((opt) => {
            const active = selectedTags.includes(opt.tag);
            return (
              <button
                key={opt.tag}
                type="button"
                onClick={() => toggleTag(opt.tag)}
                className={`px-2 py-1.5 rounded text-[11px] font-medium border text-left transition ${
                  active
                    ? opt.tag === "lock_good"
                      ? "bg-emerald-500/20 border-emerald-400 text-emerald-200"
                      : "bg-studio-marigold/20 border-studio-marigold text-studio-marigold"
                    : "bg-studio-bg border-studio-border text-studio-muted hover:text-studio-text"
                }`}
              >
                <span className="font-mono opacity-70 mr-1">[{opt.key}]</span>
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="flex gap-2">
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder="Optional note (e.g. 'cut me adjusting the phone') — or click Mic..."
            className="flex-1 rounded border border-studio-border bg-studio-bg px-2.5 py-1.5 text-xs text-studio-text focus:outline-none focus:border-studio-marigold"
          />
          <button
            type="button"
            onClick={toggleVoiceNote}
            title="Push-to-talk voice note (mlx_whisper)"
            className={`px-3 rounded border flex flex-col items-center justify-center gap-1 text-[10px] font-mono ${
              recording
                ? "bg-red-500/25 border-red-400 text-red-200 animate-pulse"
                : "bg-studio-bg border-studio-border text-studio-muted hover:text-studio-text"
            }`}
          >
            {recording ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            <span>{recording ? "Stop" : "Mic"}</span>
          </button>
        </div>

        <div className="flex items-center justify-between pt-1">
          <span className="text-[10px] text-studio-muted">
            Keys 1–9 toggle tags · Option+Click clips/seams anytime
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 rounded text-xs text-studio-muted hover:text-studio-text"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="flex items-center gap-1.5 px-3 py-1 rounded bg-studio-marigold text-black text-xs font-semibold hover:brightness-110 disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              {saving ? "Saving..." : "Save Markup"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
