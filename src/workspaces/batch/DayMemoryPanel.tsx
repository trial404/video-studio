import React, { useEffect, useState } from "react";

interface ChronologicalStripItem {
  assetId: string;
  thumbPath: string;
  sec: number;
  label: string;
}

interface DayMemoryPanelProps {
  dir: string;
  dayFolder: string;
  dayMemory?: string;
  chronologicalStrip: ChronologicalStripItem[];
  onSaved: (nextMemory: string) => void;
  onError: (message: string) => void;
}

export function DayMemoryPanel({
  dir,
  dayFolder,
  dayMemory,
  chronologicalStrip,
  onSaved,
  onError,
}: DayMemoryPanelProps) {
  const [showMemory, setShowMemory] = useState(false);
  const [dayMemoryDraft, setDayMemoryDraft] = useState(dayMemory ?? "");
  const [savedNote, setSavedNote] = useState("");

  useEffect(() => {
    setDayMemoryDraft(dayMemory ?? "");
    setSavedNote("");
  }, [dayFolder, dayMemory]);

  const wordCount = dayMemory?.trim() ? dayMemory.trim().split(/\s+/).length : 0;

  return (
    <div className="rounded-xl border border-studio-border bg-studio-panel/80 px-4 py-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-studio-marigold">
            Phase 1.5 · Day Brain Dump (day_memory.md)
          </span>
          <span
            className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
              wordCount > 0
                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                : "bg-slate-800 text-slate-400 border-studio-border"
            }`}
          >
            {wordCount > 0 ? `${wordCount} words saved` : "Optional · supercharges Section 3 stories"}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setShowMemory((v) => !v)}
          className="px-2.5 py-1 rounded bg-studio-bg border border-studio-border hover:border-studio-marigold text-[11px] text-slate-200"
        >
          {showMemory ? "Hide Brain Dump" : wordCount > 0 ? "View / Edit Brain Dump" : "+ Add 2-Min Voice Brain Dump"}
        </button>
      </div>
      {showMemory && (
        <div className="space-y-2.5 pt-1 border-t border-studio-border">
          {chronologicalStrip.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Chronological Day Jog ({chronologicalStrip.length} keyframes · morning → evening)
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                {chronologicalStrip.map((item) => {
                  const isStill = /\.(jpg|jpeg|png|webp|heic)$/i.test(item.thumbPath);
                  const frameUrl = `/api/frame?path=${encodeURIComponent(item.thumbPath)}&t=${isStill ? "0.00" : Math.max(0, item.sec).toFixed(2)}`;
                  return (
                    <div key={item.assetId} className="shrink-0 space-y-0.5">
                      <div
                        style={{ position: "relative", width: 64, height: 96, overflow: "hidden", flexShrink: 0 }}
                        className="relative bg-black rounded border border-studio-border"
                      >
                        <img alt="" loading="lazy" className="w-full h-full object-cover" src={frameUrl} />
                        {item.label.includes("talk") && (
                          <span className="absolute bottom-1 left-1 px-1 py-0.5 rounded bg-black/75 text-[9px] font-semibold text-white">
                            TALK
                          </span>
                        )}
                      </div>
                      <div className="text-[9px] font-mono text-slate-400 text-center w-16 truncate">{item.assetId}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          <div className="text-[11px] text-slate-400">
            Dictate stream-of-consciousness (no formatting needed):{" "}
            <span className="text-slate-300">
              1. Off-camera stakes (weather/body/plan change) · 2. Unfilmed encounters or details · 3. Memories or tangents today triggered.
            </span>
          </div>
          <textarea
            value={dayMemoryDraft}
            onChange={(e) => {
              setDayMemoryDraft(e.target.value);
              setSavedNote("");
            }}
            rows={6}
            placeholder="Hit macOS Dictation and talk through what actually happened off-camera today…"
            className="w-full text-xs bg-studio-bg border border-studio-border rounded-lg p-2.5 text-slate-100 leading-relaxed"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-emerald-300">{savedNote}</span>
            <button
              type="button"
              disabled={!dir}
              onClick={async () => {
                try {
                  const res = await fetch("/api/discover-day/memory", {
                    method: "POST",
                    body: JSON.stringify({ dir, text: dayMemoryDraft }),
                  });
                  const data = await res.json();
                  if (!res.ok) throw new Error(data.error || res.statusText);
                  onSaved(data.dayMemory ?? dayMemoryDraft);
                  setSavedNote("✓ Saved to cache/day_memory.md");
                } catch (e: any) {
                  onError(e?.message || String(e));
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-studio-marigold text-black font-bold"
            >
              Save Day Memory
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
