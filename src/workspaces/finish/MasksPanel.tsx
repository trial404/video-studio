import React, { useState } from "react";
import { Crosshair, Eye, Layers, Loader2, Shield, Sparkles, Trash2, User } from "lucide-react";
import {
  createDefaultWgpuMaskLayerGrade,
  type WgpuMaskLayer,
  type WgpuMaskLayerGrade,
} from "@shared/schema";
import { FinishSlider, HUE_SPECTRUM_GRADIENT } from "./FinishSlider";
import { createMaskLayer, MAX_MASK_LAYERS } from "./wgpuEngine";

export interface MaskJobStatus {
  running: boolean;
  stage: string;
  pct: number;
  fps?: number;
  error?: string;
}

interface MasksPanelProps {
  masks: WgpuMaskLayer[];
  clickSubjectActive: boolean;
  maskJob: MaskJobStatus | null;
  canRunAiMask: boolean;
  onChange: (next: WgpuMaskLayer[], dragging: boolean) => void;
  onRunAutoPerson: (layerId: string) => void;
  onToggleClickSubject: (layerId: string) => void;
}

export const MasksPanel: React.FC<MasksPanelProps> = ({
  masks,
  clickSubjectActive,
  maskJob,
  canRunAiMask,
  onChange,
  onRunAutoPerson,
  onToggleClickSubject,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const activeLayer = masks.find((m) => m.id === selectedId) ?? masks[0] ?? null;

  const updateLayer = (id: string, patch: Partial<WgpuMaskLayer>, dragging: boolean) => {
    onChange(
      masks.map((m) => (m.id === id ? { ...m, ...patch } : m)),
      dragging
    );
  };

  const updateLayerGrade = (id: string, patch: Partial<WgpuMaskLayerGrade>, dragging: boolean) => {
    onChange(
      masks.map((m) => (m.id === id ? { ...m, layerGrade: { ...m.layerGrade, ...patch } } : m)),
      dragging
    );
  };

  const addLayer = (type: WgpuMaskLayer["type"], name?: string) => {
    if (masks.length >= MAX_MASK_LAYERS) return;
    const layer = createMaskLayer(type, name ? { name } : {});
    setSelectedId(layer.id);
    onChange([...masks, layer], false);
    return layer;
  };

  const deleteLayer = (id: string) => {
    const next = masks.filter((m) => m.id !== id);
    if (selectedId === id) setSelectedId(next[0]?.id ?? null);
    onChange(next, false);
  };

  return (
    <div className="space-y-3">
      <div className="bg-studio-panel/75 border border-studio-border rounded-lg p-3 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-studio-marigold" />
              Multi-Layer Masks ({masks.length}/{MAX_MASK_LAYERS})
            </h3>
            <p className="text-[10px] text-slate-400">
              Stack GPU Sky, Radial, Range &amp; Apple Vision ANE Subject masks. Enable Protect MTF to shield subjects from lens softening.
            </p>
          </div>
        </div>

        {/* Add Mask Buttons */}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={masks.length >= MAX_MASK_LAYERS}
            onClick={() => addLayer("linear", "Sky Gradient")}
            className="px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[10px] text-slate-200 disabled:opacity-40"
          >
            + Sky Gradient
          </button>
          <button
            type="button"
            disabled={masks.length >= MAX_MASK_LAYERS}
            onClick={() => addLayer("radial", "Radial Spot")}
            className="px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[10px] text-slate-200 disabled:opacity-40"
          >
            + Radial Spot
          </button>
          <button
            type="button"
            disabled={masks.length >= MAX_MASK_LAYERS}
            onClick={() => addLayer("range", "Luma / Hue Range")}
            className="px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[10px] text-slate-200 disabled:opacity-40"
          >
            + Range Mask
          </button>
          <button
            type="button"
            disabled={masks.length >= MAX_MASK_LAYERS || !canRunAiMask || Boolean(maskJob?.running)}
            onClick={() => {
              const created = addLayer("ai_matte", "AI Person");
              if (created) onRunAutoPerson(created.id);
            }}
            className="px-2 py-1 rounded bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/50 text-[10px] text-indigo-200 flex items-center gap-1 disabled:opacity-40"
          >
            <User className="w-3 h-3" /> + AI Person (ANE)
          </button>
          <button
            type="button"
            disabled={masks.length >= MAX_MASK_LAYERS || !canRunAiMask || Boolean(maskJob?.running)}
            onClick={() => {
              const created = addLayer("ai_matte", "Click Subject");
              if (created) onToggleClickSubject(created.id);
            }}
            className="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-[10px] text-amber-200 flex items-center gap-1 disabled:opacity-40"
          >
            <Crosshair className="w-3 h-3" /> + Click Subject (ANE)
          </button>
        </div>

        {/* Live Vision ANE Progress Bar */}
        {maskJob && (maskJob.running || maskJob.error) && (
          <div className="bg-[#12151E] border border-studio-marigold/40 rounded-md p-2.5 space-y-1.5">
            {maskJob.error ? (
              <div className="text-[11px] text-red-300">Vision ANE Error: {maskJob.error}</div>
            ) : (
              <>
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-studio-marigold flex items-center gap-1.5">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    {maskJob.stage}
                  </span>
                  <span className="font-mono text-slate-300">
                    {maskJob.pct}%{maskJob.fps ? ` · ${maskJob.fps} fps` : ""}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-studio-bg overflow-hidden">
                  <div className="h-full bg-studio-marigold transition-all" style={{ width: `${Math.max(4, maskJob.pct)}%` }} />
                </div>
              </>
            )}
          </div>
        )}

        {/* Layer Stack */}
        {masks.length === 0 ? (
          <div className="text-center py-5 border border-dashed border-studio-border rounded-lg text-[11px] text-slate-400">
            No mask layers yet. Add a Sky Gradient, Radial Spot, or Apple Vision AI Subject mask above.
          </div>
        ) : (
          <div className="space-y-1.5">
            {masks.map((m, idx) => {
              const isSelected = activeLayer?.id === m.id;
              return (
                <div
                  key={m.id}
                  onClick={() => setSelectedId(m.id)}
                  className={`cursor-pointer rounded-md border px-2.5 py-1.5 flex items-center justify-between gap-2 ${
                    isSelected
                      ? "border-studio-marigold bg-studio-marigold/10"
                      : "border-studio-border bg-[#151820] hover:border-slate-500"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={m.enabled}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => updateLayer(m.id, { enabled: e.target.checked }, false)}
                      className="accent-amber-400"
                    />
                    <span className="text-[11px] font-medium text-white truncate">
                      {idx + 1}. {m.name}
                    </span>
                    <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-studio-bg text-slate-400">
                      {m.type}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      title="Show Red Rubylith Mask Overlay"
                      onClick={(e) => {
                        e.stopPropagation();
                        updateLayer(m.id, { showOverlay: !m.showOverlay }, false);
                      }}
                      className={`p-1 rounded ${m.showOverlay ? "text-red-400 bg-red-500/20" : "text-slate-500 hover:text-slate-200"}`}
                    >
                      <Eye className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      title="Protect subject from Optical MTF Softness"
                      onClick={(e) => {
                        e.stopPropagation();
                        updateLayer(m.id, { protectMtf: !m.protectMtf }, false);
                      }}
                      className={`p-1 rounded ${m.protectMtf ? "text-emerald-400 bg-emerald-500/15" : "text-slate-500 hover:text-slate-200"}`}
                    >
                      <Shield className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      title="Delete mask layer"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteLayer(m.id);
                      }}
                      className="p-1 rounded text-slate-500 hover:text-red-400"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Active Layer Inspector */}
        {activeLayer && (
          <div className="bg-[#151820] border border-studio-border rounded-lg p-3 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-white">{activeLayer.name}</span>
                <label className="flex items-center gap-1 text-[10px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={activeLayer.invert}
                    onChange={(e) => updateLayer(activeLayer.id, { invert: e.target.checked }, false)}
                    className="accent-amber-400"
                  />
                  Invert
                </label>
                <label className="flex items-center gap-1 text-[10px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={activeLayer.showOverlay}
                    onChange={(e) => updateLayer(activeLayer.id, { showOverlay: e.target.checked }, false)}
                    className="accent-red-400"
                  />
                  Overlay
                </label>
              </div>
              {activeLayer.type === "ai_matte" && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!canRunAiMask || Boolean(maskJob?.running)}
                    onClick={() => onRunAutoPerson(activeLayer.id)}
                    className="px-2 py-0.5 rounded bg-indigo-500/20 border border-indigo-400/50 text-[10px] text-indigo-200 flex items-center gap-1"
                  >
                    <Sparkles className="w-3 h-3" /> Re-track Person
                  </button>
                  <button
                    type="button"
                    disabled={!canRunAiMask || Boolean(maskJob?.running)}
                    onClick={() => onToggleClickSubject(activeLayer.id)}
                    className={`px-2 py-0.5 rounded border text-[10px] flex items-center gap-1 ${
                      clickSubjectActive
                        ? "bg-studio-marigold text-black border-studio-marigold"
                        : "bg-studio-bg border-studio-border text-amber-200"
                    }`}
                  >
                    <Crosshair className="w-3 h-3" />
                    {clickSubjectActive ? "Click Subject on Canvas…" : "Pick Subject"}
                  </button>
                </div>
              )}
            </div>

            {/* Geometry Controls by Type */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-2">
              {activeLayer.type === "linear" && (
                <>
                  <FinishSlider
                    label="Start Y"
                    value={activeLayer.geom[1]}
                    min={0}
                    max={1}
                    defaultValue={0}
                    onChange={(v, d) => updateLayer(activeLayer.id, { geom: [activeLayer.geom[0], v, activeLayer.geom[2], activeLayer.geom[3]] }, d)}
                  />
                  <FinishSlider
                    label="End Y"
                    value={activeLayer.geom[3]}
                    min={0}
                    max={1}
                    defaultValue={0.44}
                    onChange={(v, d) => updateLayer(activeLayer.id, { geom: [activeLayer.geom[0], activeLayer.geom[1], activeLayer.geom[2], v] }, d)}
                  />
                </>
              )}
              {activeLayer.type === "radial" && (
                <>
                  <FinishSlider
                    label="Center X"
                    value={activeLayer.geom[0]}
                    min={0}
                    max={1}
                    defaultValue={0.5}
                    onChange={(v, d) => updateLayer(activeLayer.id, { geom: [v, activeLayer.geom[1], activeLayer.geom[2], activeLayer.geom[3]] }, d)}
                  />
                  <FinishSlider
                    label="Center Y"
                    value={activeLayer.geom[1]}
                    min={0}
                    max={1}
                    defaultValue={0.55}
                    onChange={(v, d) => updateLayer(activeLayer.id, { geom: [activeLayer.geom[0], v, activeLayer.geom[2], activeLayer.geom[3]] }, d)}
                  />
                  <FinishSlider
                    label="Radius X"
                    value={activeLayer.geom[2]}
                    min={0.04}
                    max={0.95}
                    defaultValue={0.3}
                    onChange={(v, d) => updateLayer(activeLayer.id, { geom: [activeLayer.geom[0], activeLayer.geom[1], v, activeLayer.geom[3]] }, d)}
                  />
                  <FinishSlider
                    label="Radius Y"
                    value={activeLayer.geom[3]}
                    min={0.04}
                    max={0.95}
                    defaultValue={0.24}
                    onChange={(v, d) => updateLayer(activeLayer.id, { geom: [activeLayer.geom[0], activeLayer.geom[1], activeLayer.geom[2], v] }, d)}
                  />
                </>
              )}
              {activeLayer.type === "range" && (
                <>
                  <div className="md:col-span-2 flex items-center gap-2 text-[10px]">
                    <span className="text-slate-400">Range Mode:</span>
                    {(["luma", "hue"] as const).map((rm) => (
                      <button
                        key={rm}
                        type="button"
                        onClick={() => updateLayer(activeLayer.id, { rangeMode: rm }, false)}
                        className={`px-2 py-0.5 rounded border ${
                          activeLayer.rangeMode === rm
                            ? "bg-studio-marigold text-black border-studio-marigold"
                            : "bg-studio-bg border-studio-border text-slate-300"
                        }`}
                      >
                        {rm === "luma" ? "Luminance" : "Hue"}
                      </button>
                    ))}
                  </div>
                  {activeLayer.rangeMode === "luma" ? (
                    <>
                      <FinishSlider
                        label="Luma Min"
                        value={activeLayer.geom[0]}
                        min={0}
                        max={1}
                        defaultValue={0.62}
                        onChange={(v, d) => updateLayer(activeLayer.id, { geom: [v, activeLayer.geom[1], activeLayer.geom[2], activeLayer.geom[3]] }, d)}
                      />
                      <FinishSlider
                        label="Luma Max"
                        value={activeLayer.geom[1]}
                        min={0}
                        max={1}
                        defaultValue={1}
                        onChange={(v, d) => updateLayer(activeLayer.id, { geom: [activeLayer.geom[0], v, activeLayer.geom[2], activeLayer.geom[3]] }, d)}
                      />
                    </>
                  ) : (
                    <>
                      <FinishSlider
                        label="Hue Center"
                        value={activeLayer.geom[2]}
                        min={0}
                        max={360}
                        step={1}
                        display={`${Math.round(activeLayer.geom[2])}°`}
                        trackGradient={HUE_SPECTRUM_GRADIENT}
                        showCenterTick={false}
                        onChange={(v, d) => updateLayer(activeLayer.id, { geom: [activeLayer.geom[0], activeLayer.geom[1], v, activeLayer.geom[3]] }, d)}
                      />
                      <FinishSlider
                        label="Hue Width"
                        value={activeLayer.geom[3]}
                        min={5}
                        max={180}
                        step={1}
                        display={`±${Math.round(activeLayer.geom[3])}°`}
                        onChange={(v, d) => updateLayer(activeLayer.id, { geom: [activeLayer.geom[0], activeLayer.geom[1], activeLayer.geom[2], v] }, d)}
                      />
                    </>
                  )}
                </>
              )}
              <FinishSlider
                label="Feather"
                value={activeLayer.feather}
                min={0.02}
                max={1.2}
                defaultValue={0.45}
                onChange={(v, d) => updateLayer(activeLayer.id, { feather: v }, d)}
              />
              <FinishSlider
                label="Opacity"
                value={activeLayer.opacity}
                min={0}
                max={1}
                defaultValue={1}
                display={`${Math.round(activeLayer.opacity * 100)}%`}
                onChange={(v, d) => updateLayer(activeLayer.id, { opacity: v }, d)}
              />
            </div>

            {/* Per-Layer Grade */}
            <div className="pt-2 border-t border-studio-border space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Local Layer Grade
                </span>
                <button
                  type="button"
                  onClick={() => updateLayer(activeLayer.id, { layerGrade: createDefaultWgpuMaskLayerGrade() }, false)}
                  className="text-[10px] text-slate-400 hover:text-studio-marigold"
                >
                  Reset Local Grade
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-2">
                <FinishSlider label="Exposure" value={activeLayer.layerGrade.exposure} min={-2.5} max={2.5} step={0.02} onChange={(v, d) => updateLayerGrade(activeLayer.id, { exposure: v }, d)} />
                <FinishSlider label="Contrast" value={activeLayer.layerGrade.contrast} min={-1} max={1} onChange={(v, d) => updateLayerGrade(activeLayer.id, { contrast: v }, d)} />
                <FinishSlider label="Temp" value={activeLayer.layerGrade.temp} min={-1} max={1} onChange={(v, d) => updateLayerGrade(activeLayer.id, { temp: v }, d)} />
                <FinishSlider label="Tint" value={activeLayer.layerGrade.tint} min={-1} max={1} onChange={(v, d) => updateLayerGrade(activeLayer.id, { tint: v }, d)} />
                <FinishSlider label="Highlights" value={activeLayer.layerGrade.highlights} min={-1} max={1} onChange={(v, d) => updateLayerGrade(activeLayer.id, { highlights: v }, d)} />
                <FinishSlider label="Shadows" value={activeLayer.layerGrade.shadows} min={-1} max={1} onChange={(v, d) => updateLayerGrade(activeLayer.id, { shadows: v }, d)} />
                <FinishSlider label="Dehaze" value={activeLayer.layerGrade.dehaze} min={-1} max={1} onChange={(v, d) => updateLayerGrade(activeLayer.id, { dehaze: v }, d)} />
                <FinishSlider label="Saturation" value={activeLayer.layerGrade.saturation} min={-1} max={1} onChange={(v, d) => updateLayerGrade(activeLayer.id, { saturation: v }, d)} />
                <FinishSlider
                  label="Local Hue Shift"
                  value={activeLayer.layerGrade.hueShift}
                  min={-180}
                  max={180}
                  step={1}
                  display={`${Math.round(activeLayer.layerGrade.hueShift)}°`}
                  onChange={(v, d) => updateLayerGrade(activeLayer.id, { hueShift: v }, d)}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
