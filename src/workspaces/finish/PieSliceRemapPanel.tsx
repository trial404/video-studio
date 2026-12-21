import React, { useState } from "react";
import { Eye, Pipette, Plus, Trash2 } from "lucide-react";
import type { WgpuGradeParams, WgpuRemapSlot } from "@shared/schema";
import { FinishSlider, HUE_SPECTRUM_GRADIENT } from "./FinishSlider";
import { createRemapSlot, hexToHue, hueToHex, MAX_REMAP_SLOTS } from "./wgpuEngine";

interface PieSliceRemapPanelProps {
  grade: WgpuGradeParams;
  eyedropperActive: boolean;
  onToggleEyedropper: () => void;
  onChange: (next: WgpuGradeParams, dragging: boolean) => void;
}

export const PieSliceRemapPanel: React.FC<PieSliceRemapPanelProps> = ({
  grade,
  eyedropperActive,
  onToggleEyedropper,
  onChange,
}) => {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const remaps = grade.remaps ?? [];
  const safeIdx = remaps.length > 0 ? Math.min(selectedIdx, remaps.length - 1) : -1;
  const activeSlot = safeIdx >= 0 ? remaps[safeIdx] : null;

  const updateSlot = (idx: number, patch: Partial<WgpuRemapSlot>, dragging: boolean) => {
    const next = remaps.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    onChange({ ...grade, remaps: next }, dragging);
  };

  const addSwatch = (centerHue = 120) => {
    if (remaps.length >= MAX_REMAP_SLOTS) return;
    const next = [...remaps, createRemapSlot(centerHue)];
    setSelectedIdx(next.length - 1);
    onChange({ ...grade, remaps: next }, false);
  };

  const removeSlot = (idx: number) => {
    const next = remaps.filter((_, i) => i !== idx);
    const nextIso = grade.isolateSlot === idx + 1 ? 0 : grade.isolateSlot > idx + 1 ? grade.isolateSlot - 1 : grade.isolateSlot;
    setSelectedIdx(Math.max(0, Math.min(idx, next.length - 1)));
    onChange({ ...grade, remaps: next, isolateSlot: nextIso }, false);
  };

  const toggleIsolate = (slotNum: number) => {
    onChange({ ...grade, isolateSlot: grade.isolateSlot === slotNum ? 0 : slotNum }, false);
  };

  return (
    <div className="space-y-3">
      <div className="bg-studio-panel/75 border border-studio-border rounded-lg p-3 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
              Target-Color Pie-Slice Remapper ({remaps.length}/{MAX_REMAP_SLOTS})
            </h3>
            <p className="text-[10px] text-slate-400">
              Sample any hue from the frame, widen its pie wedge, and remap cleanly toward a target color without wraparound artifacts.
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={remaps.length >= MAX_REMAP_SLOTS}
              onClick={onToggleEyedropper}
              className={`px-2.5 py-1.5 rounded text-[11px] font-medium flex items-center gap-1.5 border ${
                eyedropperActive
                  ? "bg-studio-marigold text-black border-studio-marigold"
                  : "bg-studio-bg border-studio-border text-slate-200 hover:border-studio-marigold/60"
              }`}
            >
              <Pipette className="w-3.5 h-3.5" />
              {eyedropperActive ? "Click Video to Pick…" : "Pick from Video"}
            </button>
            <button
              type="button"
              disabled={remaps.length >= MAX_REMAP_SLOTS}
              onClick={() => addSwatch(120)}
              className="px-2.5 py-1.5 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[11px] text-slate-200 flex items-center gap-1 disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5" /> Add Swatch
            </button>
          </div>
        </div>

        {/* Swatch Strip */}
        {remaps.length === 0 ? (
          <div className="text-center py-6 px-3 border border-dashed border-studio-border rounded-lg text-[11px] text-slate-400">
            Click <span className="text-studio-marigold font-semibold">Pick from Video</span> to sample foliage, sky, or jacket hues directly from the live canvas.
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {remaps.map((slot, idx) => {
              const slotNum = idx + 1;
              const isSelected = idx === safeIdx;
              const isIsolated = grade.isolateSlot === slotNum;
              return (
                <div
                  key={slot.id ?? idx}
                  onClick={() => setSelectedIdx(idx)}
                  className={`cursor-pointer rounded-md border px-2 py-1.5 flex items-center gap-2 transition-all ${
                    isSelected
                      ? "border-studio-marigold bg-studio-marigold/10"
                      : "border-studio-border bg-[#151820] hover:border-slate-500"
                  }`}
                >
                  <span
                    className="w-3.5 h-3.5 rounded-full border border-white/30"
                    style={{ background: hueToHex(slot.center) }}
                    title={`Source ${Math.round(slot.center)}°`}
                  />
                  <span className="text-[10px] text-slate-400">→</span>
                  <span
                    className="w-3.5 h-3.5 rounded-full border border-white/30"
                    style={{ background: hueToHex(slot.targetHue) }}
                    title={`Target ${Math.round(slot.targetHue)}°`}
                  />
                  <span className="text-[10px] font-mono text-slate-200">
                    #{slotNum} {Math.round(slot.center)}°→{Math.round(slot.targetHue)}°
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleIsolate(slotNum);
                    }}
                    title="Isolate wedge (B&W outside)"
                    className={`p-0.5 rounded ${isIsolated ? "text-studio-marigold" : "text-slate-500 hover:text-slate-200"}`}
                  >
                    <Eye className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeSlot(idx);
                    }}
                    title="Remove swatch"
                    className="p-0.5 rounded text-slate-500 hover:text-red-400"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Active Swatch Inspector */}
        {activeSlot && safeIdx >= 0 && (
          <div className="bg-[#151820] border border-studio-border rounded-lg p-3 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={activeSlot.enabled}
                  onChange={(e) => updateSlot(safeIdx, { enabled: e.target.checked }, false)}
                  className="accent-amber-400"
                />
                <span className="text-xs font-semibold text-white">Swatch #{safeIdx + 1}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleIsolate(safeIdx + 1)}
                  className={`px-2 py-0.5 rounded border text-[10px] font-medium flex items-center gap-1 ${
                    grade.isolateSlot === safeIdx + 1
                      ? "bg-studio-marigold text-black border-studio-marigold"
                      : "bg-studio-bg border-studio-border text-slate-300"
                  }`}
                >
                  <Eye className="w-3 h-3" />
                  {grade.isolateSlot === safeIdx + 1 ? "Isolating (B&W Outside)" : "B&W Isolate Wedge"}
                </button>
                <label className="flex items-center gap-1.5 text-[10px] text-slate-300 bg-studio-bg border border-studio-border rounded px-2 py-0.5">
                  <span>Target</span>
                  <input
                    type="color"
                    value={hueToHex(activeSlot.targetHue)}
                    onChange={(e) => {
                      const h = hexToHue(e.target.value);
                      if (h !== null) updateSlot(safeIdx, { targetHue: h }, false);
                    }}
                    className="w-4 h-4 bg-transparent border-0 cursor-pointer"
                  />
                  <span className="font-mono text-studio-marigold">{hueToHex(activeSlot.targetHue).toUpperCase()}</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-2.5">
              <FinishSlider
                label="Source Hue Center"
                value={activeSlot.center}
                min={0}
                max={360}
                step={1}
                display={`${Math.round(activeSlot.center)}°`}
                trackGradient={HUE_SPECTRUM_GRADIENT}
                showCenterTick={false}
                onChange={(v, d) => updateSlot(safeIdx, { center: v }, d)}
              />
              <FinishSlider
                label="Target Color Hue"
                value={activeSlot.targetHue}
                min={0}
                max={360}
                step={1}
                display={`${Math.round(activeSlot.targetHue)}°`}
                trackGradient={HUE_SPECTRUM_GRADIENT}
                showCenterTick={false}
                onChange={(v, d) => updateSlot(safeIdx, { targetHue: v }, d)}
              />
              <FinishSlider
                label="Wedge Half-Width"
                value={activeSlot.halfWidth}
                min={4}
                max={180}
                step={1}
                defaultValue={32}
                display={`±${Math.round(activeSlot.halfWidth)}°`}
                onChange={(v, d) => updateSlot(safeIdx, { halfWidth: v }, d)}
              />
              <FinishSlider
                label="Edge Feather"
                value={activeSlot.feather}
                min={1}
                max={90}
                step={1}
                defaultValue={18}
                display={`${Math.round(activeSlot.feather)}°`}
                onChange={(v, d) => updateSlot(safeIdx, { feather: v }, d)}
              />
              <FinishSlider
                label="Hue Uniformity"
                value={activeSlot.uniformity}
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.85}
                display={`${Math.round(activeSlot.uniformity * 100)}%`}
                onChange={(v, d) => updateSlot(safeIdx, { uniformity: v }, d)}
              />
              <FinishSlider
                label="Min Saturation"
                value={activeSlot.minSat}
                min={0}
                max={0.6}
                step={0.01}
                defaultValue={0.14}
                display={`${Math.round(activeSlot.minSat * 100)}%`}
                onChange={(v, d) => updateSlot(safeIdx, { minSat: v }, d)}
              />
              <FinishSlider
                label="Saturation Shift"
                value={activeSlot.satShift}
                min={-1}
                max={1}
                onChange={(v, d) => updateSlot(safeIdx, { satShift: v }, d)}
              />
              <FinishSlider
                label="Luminance Shift"
                value={activeSlot.lumShift}
                min={-1}
                max={1}
                onChange={(v, d) => updateSlot(safeIdx, { lumShift: v }, d)}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
