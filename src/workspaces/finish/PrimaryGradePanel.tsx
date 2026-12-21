import React from "react";
import type { WgpuGradeParams } from "@shared/schema";
import { GradSlider } from "./FinishControls";

interface PrimaryGradePanelProps {
  grade: WgpuGradeParams;
  onChange: (next: WgpuGradeParams, dragging: boolean) => void;
}

/** Exact Effects Lab Module 3 · Dehaze & Core Tone (full-width semantic gradient sliders). */
export const PrimaryGradePanel: React.FC<PrimaryGradePanelProps> = ({ grade, onChange }) => {
  const patch = (partial: Partial<WgpuGradeParams>, dragging: boolean) => {
    onChange({ ...grade, ...partial }, dragging);
  };

  return (
    <div className="flex flex-col gap-2">
      <GradSlider
        label="Dehaze (Cut Haze ↔ Mist)"
        value={grade.dehaze}
        min={-1}
        max={1}
        gradient="linear-gradient(to right, #94a3b8, #334155, #0f172a)"
        onChange={(v, d) => patch({ dehaze: v }, d)}
      />
      <GradSlider
        label="Exposure (EV)"
        value={grade.exposure}
        min={-2}
        max={2}
        gradient="linear-gradient(to right, #090b10, #475569, #f8fafc)"
        fmt={(v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)} EV`}
        onChange={(v, d) => patch({ exposure: v }, d)}
      />
      <GradSlider
        label="Contrast"
        value={grade.contrast}
        min={-1}
        max={1}
        gradient="linear-gradient(to right, #64748b, #334155, #f59e0b)"
        onChange={(v, d) => patch({ contrast: v }, d)}
      />
      <GradSlider
        label="Temperature (Cool ↔ Warm)"
        value={grade.temp}
        min={-1}
        max={1}
        gradient="linear-gradient(to right, #2563eb, #64748b, #f59e0b)"
        onChange={(v, d) => patch({ temp: v }, d)}
      />
      <GradSlider
        label="Tint (Green ↔ Magenta)"
        value={grade.tint}
        min={-1}
        max={1}
        gradient="linear-gradient(to right, #22c55e, #64748b, #d946ef)"
        onChange={(v, d) => patch({ tint: v }, d)}
      />
      <GradSlider
        label="Highlights"
        value={grade.highlights}
        min={-1}
        max={1}
        gradient="linear-gradient(to right, #1e2433, #64748b, #f8fafc)"
        onChange={(v, d) => patch({ highlights: v }, d)}
      />
      <GradSlider
        label="Shadows"
        value={grade.shadows}
        min={-1}
        max={1}
        gradient="linear-gradient(to right, #0a0c10, #475569, #cbd5e1)"
        onChange={(v, d) => patch({ shadows: v }, d)}
      />
      <GradSlider
        label="Vibrance"
        value={grade.vibrance}
        min={-1}
        max={1}
        gradient="linear-gradient(to right, #525866, #38bdf8, #f59e0b)"
        onChange={(v, d) => patch({ vibrance: v }, d)}
      />
      <GradSlider
        label="Saturation"
        value={grade.saturation}
        min={-1}
        max={1}
        gradient="linear-gradient(to right, #525866, #64748b, #ef4444)"
        onChange={(v, d) => patch({ saturation: v }, d)}
      />
      <GradSlider
        label="Whites"
        value={grade.whites}
        min={-1}
        max={1}
        gradient="linear-gradient(to right, #334155, #94a3b8, #ffffff)"
        onChange={(v, d) => patch({ whites: v }, d)}
      />
      <GradSlider
        label="Blacks"
        value={grade.blacks}
        min={-1}
        max={1}
        gradient="linear-gradient(to right, #000000, #334155, #94a3b8)"
        onChange={(v, d) => patch({ blacks: v }, d)}
      />
      <GradSlider
        label="Filmic Highlight Knee"
        value={grade.kneeStart}
        min={0.72}
        max={1}
        neutral={0.9}
        gradient="linear-gradient(to right, #f59e0b, #64748b, #ffffff)"
        onChange={(v, d) => patch({ kneeStart: v }, d)}
      />
    </div>
  );
};
