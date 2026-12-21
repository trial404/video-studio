import React, { useMemo } from "react";
import { RotateCcw } from "lucide-react";
import {
  createDefaultWgpuClipGrade,
  type ColorWheelValue,
  type ToneCurveValue,
  type WgpuGradeParams,
} from "@shared/schema";
import { ColorWheelControl } from "./ColorWheelControl";
import { ToneCurveControl } from "./ToneCurveControl";
import { FinishSlider } from "./FinishSlider";

interface PrimaryGradePanelProps {
  grade: WgpuGradeParams;
  onChange: (next: WgpuGradeParams, dragging: boolean) => void;
}

const HSL_BANDS: Array<{ key: keyof WgpuGradeParams["hsl"]; label: string; hue: number; swatch: string }> = [
  { key: "red", label: "Red", hue: 0, swatch: "#ff453a" },
  { key: "orange", label: "Orange", hue: 30, swatch: "#ff9f0a" },
  { key: "yellow", label: "Yellow", hue: 60, swatch: "#ffd60a" },
  { key: "green", label: "Green", hue: 120, swatch: "#32d74b" },
  { key: "blue", label: "Blue", hue: 215, swatch: "#32ade6" },
  { key: "purple", label: "Purple", hue: 290, swatch: "#bf5af2" },
];

function vecToWheel(v: [number, number, number, number]): ColorWheelValue {
  return { x: v[0] ?? 0, y: v[1] ?? 0, luma: v[2] ?? 0 };
}

function wheelToVec(w: ColorWheelValue): [number, number, number, number] {
  return [w.x, w.y, w.luma, 0];
}

export const PrimaryGradePanel: React.FC<PrimaryGradePanelProps> = ({ grade, onChange }) => {
  const patch = (partial: Partial<WgpuGradeParams>, dragging: boolean) => {
    onChange({ ...grade, ...partial }, dragging);
  };

  const toneCurveValue = useMemo<ToneCurveValue>(
    () => ({
      highlights: grade.curveRegions.highlights,
      lights: grade.curveRegions.lights,
      darks: grade.curveRegions.darks,
      shadows: grade.curveRegions.shadows,
      points: grade.curvePoints.map(([x, y]) => ({ x, y })),
    }),
    [grade.curvePoints, grade.curveRegions]
  );

  const handleToneCurve = (next: ToneCurveValue, dragging: boolean) => {
    const pts: Array<[number, number]> = next.points?.length
      ? next.points.map((p) => [p.x, p.y])
      : [
          [0, 0],
          [1, 1],
        ];
    patch(
      {
        curvePoints: pts,
        curveRegions: {
          highlights: next.highlights,
          lights: next.lights,
          darks: next.darks,
          shadows: next.shadows,
        },
      },
      dragging
    );
  };

  const setWheel = (key: keyof WgpuGradeParams["wheels"], val: ColorWheelValue, dragging: boolean) => {
    patch({ wheels: { ...grade.wheels, [key]: wheelToVec(val) } }, dragging);
  };

  const setHsl = (key: keyof WgpuGradeParams["hsl"], idx: 0 | 1 | 2, val: number, dragging: boolean) => {
    const cur = [...grade.hsl[key]] as [number, number, number];
    cur[idx] = val;
    patch({ hsl: { ...grade.hsl, [key]: cur } }, dragging);
  };

  const resetBasic = () => {
    const def = createDefaultWgpuClipGrade().grade;
    patch(
      {
        temp: def.temp,
        tint: def.tint,
        exposure: def.exposure,
        contrast: def.contrast,
        highlights: def.highlights,
        shadows: def.shadows,
        whites: def.whites,
        blacks: def.blacks,
        dehaze: def.dehaze,
        vibrance: def.vibrance,
        saturation: def.saturation,
        kneeStart: def.kneeStart,
      },
      false
    );
  };

  return (
    <div className="space-y-4">
      {/* 1. Basic Light & Color */}
      <div className="bg-studio-panel/75 border border-studio-border rounded-lg p-3 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            1 · Basic Light &amp; Color
          </h3>
          <button
            type="button"
            onClick={resetBasic}
            className="text-[10px] text-slate-400 hover:text-studio-marigold flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" /> Reset Basic
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-2.5">
          <FinishSlider
            label="Temp"
            value={grade.temp}
            min={-1}
            max={1}
            trackGradient="linear-gradient(to right, #38bdf8, #4b5563 50%, #f59e0b)"
            onChange={(v, d) => patch({ temp: v }, d)}
          />
          <FinishSlider
            label="Tint"
            value={grade.tint}
            min={-1}
            max={1}
            trackGradient="linear-gradient(to right, #22c55e, #4b5563 50%, #ec4899)"
            onChange={(v, d) => patch({ tint: v }, d)}
          />
          <FinishSlider
            label="Exposure"
            value={grade.exposure}
            min={-2.5}
            max={2.5}
            step={0.02}
            display={`${grade.exposure >= 0 ? "+" : ""}${grade.exposure.toFixed(2)} EV`}
            trackGradient="linear-gradient(to right, #111318, #52596b 50%, #f8fafc)"
            onChange={(v, d) => patch({ exposure: v }, d)}
          />
          <FinishSlider
            label="Contrast"
            value={grade.contrast}
            min={-1}
            max={1}
            onChange={(v, d) => patch({ contrast: v }, d)}
          />
          <FinishSlider
            label="Highlights"
            value={grade.highlights}
            min={-1}
            max={1}
            onChange={(v, d) => patch({ highlights: v }, d)}
          />
          <FinishSlider
            label="Shadows"
            value={grade.shadows}
            min={-1}
            max={1}
            onChange={(v, d) => patch({ shadows: v }, d)}
          />
          <FinishSlider
            label="Whites"
            value={grade.whites}
            min={-1}
            max={1}
            onChange={(v, d) => patch({ whites: v }, d)}
          />
          <FinishSlider
            label="Blacks"
            value={grade.blacks}
            min={-1}
            max={1}
            onChange={(v, d) => patch({ blacks: v }, d)}
          />
          <FinishSlider
            label="Dehaze"
            value={grade.dehaze}
            min={-1}
            max={1}
            onChange={(v, d) => patch({ dehaze: v }, d)}
          />
          <FinishSlider
            label="Vibrance"
            value={grade.vibrance}
            min={-1}
            max={1}
            onChange={(v, d) => patch({ vibrance: v }, d)}
          />
          <FinishSlider
            label="Saturation"
            value={grade.saturation}
            min={-1}
            max={1}
            trackGradient="linear-gradient(to right, #52596b, #8b5cf6 65%, #f43f5e)"
            onChange={(v, d) => patch({ saturation: v }, d)}
          />
          <FinishSlider
            label="Highlight Knee"
            value={grade.kneeStart}
            min={0.6}
            max={1}
            defaultValue={0.9}
            display={`${Math.round(grade.kneeStart * 100)}%`}
            onChange={(v, d) => patch({ kneeStart: v }, d)}
          />
        </div>
      </div>

      {/* 2. Interactive Tone Curve */}
      <ToneCurveControl value={toneCurveValue} onChange={handleToneCurve} />

      {/* 3. 3-Way + Master Color Wheels */}
      <div className="bg-studio-panel/75 border border-studio-border rounded-lg p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            3 · 3-Way + Master Color Wheels
          </h3>
          <button
            type="button"
            onClick={() =>
              patch(
                {
                  wheels: {
                    shadow: [0, 0, 0, 0],
                    midtone: [0, 0, 0, 0],
                    highlight: [0, 0, 0, 0],
                    master: [0, 0, 0, 0],
                  },
                },
                false
              )
            }
            className="text-[10px] text-slate-400 hover:text-studio-marigold flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" /> Reset Wheels
          </button>
        </div>
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5">
          <ColorWheelControl
            label="Shadows"
            value={vecToWheel(grade.wheels.shadow)}
            onChange={(w, d) => setWheel("shadow", w, d)}
            size={98}
          />
          <ColorWheelControl
            label="Midtones"
            value={vecToWheel(grade.wheels.midtone)}
            onChange={(w, d) => setWheel("midtone", w, d)}
            size={98}
          />
          <ColorWheelControl
            label="Highlights"
            value={vecToWheel(grade.wheels.highlight)}
            onChange={(w, d) => setWheel("highlight", w, d)}
            size={98}
          />
          <ColorWheelControl
            label="Master"
            value={vecToWheel(grade.wheels.master)}
            onChange={(w, d) => setWheel("master", w, d)}
            size={98}
          />
        </div>
      </div>

      {/* 4. 6-Band HSL Quick Trim */}
      <div className="bg-studio-panel/75 border border-studio-border rounded-lg p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            4 · 6-Band HSL Trim
          </h3>
          <button
            type="button"
            onClick={() => patch({ hsl: createDefaultWgpuClipGrade().grade.hsl }, false)}
            className="text-[10px] text-slate-400 hover:text-studio-marigold flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" /> Reset HSL
          </button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {HSL_BANDS.map((band) => {
            const [hue, sat, lum] = grade.hsl[band.key];
            return (
              <div key={band.key} className="bg-[#16181F] border border-studio-border rounded-md p-2.5 space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: band.swatch }} />
                  {band.label}
                </div>
                <FinishSlider
                  label="Hue"
                  value={hue}
                  min={-60}
                  max={60}
                  step={1}
                  display={`${hue > 0 ? "+" : ""}${Math.round(hue)}°`}
                  onChange={(v, d) => setHsl(band.key, 0, v, d)}
                />
                <FinishSlider
                  label="Saturation"
                  value={sat}
                  min={-1}
                  max={1}
                  onChange={(v, d) => setHsl(band.key, 1, v, d)}
                />
                <FinishSlider
                  label="Luminance"
                  value={lum}
                  min={-1}
                  max={1}
                  onChange={(v, d) => setHsl(band.key, 2, v, d)}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
