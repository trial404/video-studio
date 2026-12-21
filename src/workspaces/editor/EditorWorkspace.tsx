import React, { useEffect } from "react";
import { MonitorPlay, FolderOpen, Palette } from "lucide-react";
import { useStudioStore } from "../../state/useStudioStore";
import { useClipIndexStore } from "../../state/useClipIndexStore";
import { MediaBinPanel } from "./MediaBinPanel";
import { PreviewStage } from "./PreviewStage";
import { RightPanelTabs } from "./RightPanelTabs";
import { EditorialReviewDrawer } from "./EditorialReviewDrawer";
import { TimelinePanel } from "./TimelinePanel";
import { AudioTrimDrawer } from "./AudioTrimDrawer";
import { SourceClipXRayStage } from "./SourceClipXRayStage";

const CenterStage: React.FC = () => {
  const mode = useClipIndexStore((s) => s.centerStageMode);
  const setMode = useClipIndexStore((s) => s.setCenterStageMode);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const project = useStudioStore((s) => s.project);

  return (
    <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
      <div role="tablist" className="h-9 shrink-0 flex items-center gap-1 px-2 border-b border-studio-border bg-studio-panel">
        {(
          [
            ["program", "Timeline Program", <MonitorPlay key="p" className="w-3.5 h-3.5" />],
            ["xray", "Media Bin Item", <FolderOpen key="x" className="w-3.5 h-3.5" />],
          ] as const
        ).map(([id, label, icon]) => (
          <button
            key={id}
            role="tab"
            aria-selected={mode === id}
            onClick={() => setMode(id)}
            className={`px-2.5 py-1 rounded text-[11px] font-semibold flex items-center gap-1.5 ${
              mode === id ? "bg-[#1E222B] text-studio-marigold" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {icon}
            {label}
          </button>
        ))}

        <div className="ml-auto flex items-center gap-2">
          <button
            disabled={!project}
            onClick={() => setActiveTab("finish")}
            className="px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/50 text-emerald-200 hover:bg-emerald-500/30 text-[11px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
          >
            <Palette className="w-3.5 h-3.5" />
            Lock Cut → Color &amp; FX (1080p) →
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {mode === "program" ? <PreviewStage /> : <SourceClipXRayStage />}
      </div>
    </div>
  );
};

export const EditorWorkspace: React.FC = () => {
  const showReviewDrawer = useStudioStore((s) => s.showReviewDrawer);
  const project = useStudioStore((s) => s.project);
  const loadForProject = useClipIndexStore((s) => s.loadForProject);

  const assetKey = project ? `${project.projectId}:${Object.keys(project.assets).length}` : "";
  useEffect(() => {
    void loadForProject(project);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetKey, loadForProject]);

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden bg-studio-bg">
      {/* FULL-HEIGHT LEFT MEDIA BIN (Top-to-Bottom, Square Thumbnail Grid) */}
      <MediaBinPanel />

      {/* RIGHT 75%: TOP = FULL-WIDTH VIEWER | MIDDLE = FULL TIMELINE | BOTTOM = COLLAPSIBLE AUDIO/SCRIPT/MARKUP */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <CenterStage />
          {showReviewDrawer && <EditorialReviewDrawer />}
        </div>
        <TimelinePanel />
        <AudioTrimDrawer />
        <RightPanelTabs layout="bottom" />
      </div>
    </div>
  );
};
