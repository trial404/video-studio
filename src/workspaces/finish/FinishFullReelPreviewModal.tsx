import React, { useState } from "react";
import { Film, Loader2, RefreshCw, X } from "lucide-react";
import { resolveMediaUrl } from "../../utils/mediaUrl";

export const FinishFullReelPreviewModal: React.FC<{
  title: string;
  rendering: boolean;
  pct: number;
  stage: string;
  videoPath: string | null;
  error: string | null;
  onRerender: () => void;
  onClose: () => void;
}> = ({ title, rendering, pct, stage, videoPath, error, onRerender, onClose }) => {
  const [loop, setLoop] = useState(false);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[540px] rounded-xl border border-amber-400/50 bg-[#12151d] shadow-2xl overflow-hidden flex flex-col">
        <div className="px-4 py-2.5 border-b border-[#262c3b] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Film className="w-4 h-4 text-amber-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white truncate">
                Full Graded 1080p Reel Preview · {title}
              </div>
              <div className="text-[10px] text-slate-400">
                Includes full-res grades, optical FX, 60fps slow-mo, titles &amp; mastered audio
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setLoop((v) => !v)}
              className={`px-2 py-1 rounded border text-[10px] font-medium ${
                loop
                  ? "bg-sky-500/20 border-sky-400/50 text-sky-200"
                  : "bg-[#191d28] border-[#262c3b] text-slate-300 hover:text-white"
              }`}
            >
              ↻ Loop{loop ? " On" : ""}
            </button>
            <button
              type="button"
              disabled={rendering}
              onClick={onRerender}
              className="px-2 py-1 rounded bg-[#191d28] border border-[#262c3b] text-[10px] text-slate-200 hover:border-amber-400 disabled:opacity-40 flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${rendering ? "animate-spin" : ""}`} /> Re-render
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded bg-[#191d28] border border-[#262c3b] text-slate-300 hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="bg-black flex items-center justify-center min-h-[420px] max-h-[72vh] p-3">
          {rendering ? (
            <div className="text-center space-y-2.5 px-6 max-w-sm">
              <Loader2 className="w-7 h-7 animate-spin text-amber-400 mx-auto" />
              <div className="text-xs font-semibold text-white">
                Rendering 1080p Graded Preview ({pct}%)
              </div>
              <div className="text-[11px] text-slate-400">{stage || "Assembling full-res clips & audio…"}</div>
              <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-all duration-300"
                  style={{ width: `${Math.max(4, Math.min(100, pct))}%` }}
                />
              </div>
            </div>
          ) : error ? (
            <div className="text-center space-y-2 p-4 text-xs text-rose-300 max-w-sm">
              <div className="font-semibold">1080p preview render failed</div>
              <div className="text-[11px] text-rose-200/80 break-words">{error}</div>
            </div>
          ) : videoPath ? (
            <video
              key={videoPath}
              controls
              autoPlay
              loop={loop}
              playsInline
              className="max-h-[68vh] max-w-full rounded object-contain"
              src={`${resolveMediaUrl(videoPath)}&v=${Date.now()}`}
            />
          ) : (
            <div className="text-xs text-slate-400">Ready to render full 1080p reel preview.</div>
          )}
        </div>
      </div>
    </div>
  );
};
