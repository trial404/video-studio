import React from "react";
import type { WgpuLutConfig, WgpuOpticalConfig } from "@shared/schema";
import { GradSlider, HueHexControl, type ColorChipPreset } from "./FinishControls";
import { hslToHex } from "./wgpuMath";

const HALATION_CHIPS: ColorChipPreset[] = [
  { label: "35mm Red", hue: 10, sat: 0.94 },
  { label: "Amber", hue: 32, sat: 0.92 },
  { label: "Cyan Night", hue: 192, sat: 0.9 },
  { label: "Cobalt", hue: 222, sat: 0.92 },
  { label: "Magenta", hue: 325, sat: 0.92 },
];

interface LutModuleBodyProps {
  availableLuts: string[];
  lut: WgpuLutConfig;
  onChange: (next: WgpuLutConfig, dragging: boolean) => void;
  onUploadCubeFile: (file: File) => void;
}

/** Exact Effects Lab Module 5 · 3D .cube LUT (Tetrahedral). */
export const LutModuleBody: React.FC<LutModuleBodyProps> = ({
  availableLuts,
  lut,
  onChange,
  onUploadCubeFile,
}) => (
  <div className="flex flex-col gap-2">
    <div className="flex items-center gap-1.5">
      <select
        value={lut.path}
        onChange={(e) => onChange({ ...lut, path: e.target.value, enabled: Boolean(e.target.value) }, false)}
        className="flex-1 min-w-0 bg-[#191d28] text-slate-100 border border-[#262c3b] rounded-md px-2 py-1 text-[12px]"
      >
        <option value="">(None)</option>
        {availableLuts.map((f) => (
          <option key={f} value={f}>
            {f}
          </option>
        ))}
        {lut.path && !availableLuts.includes(lut.path) && <option value={lut.path}>{lut.path}</option>}
      </select>
      <label className="px-2.5 py-1 rounded-md bg-transparent hover:bg-[#222736] border border-[#262c3b] text-[11px] font-medium text-slate-200 cursor-pointer whitespace-nowrap">
        Load .cube…
        <input
          type="file"
          accept=".cube"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUploadCubeFile(f);
            e.target.value = "";
          }}
        />
      </label>
    </div>
    <GradSlider
      label="LUT Intensity"
      value={lut.intensity}
      min={0}
      max={1}
      neutral={0}
      gradient="linear-gradient(to right, #232836, #f59e0b)"
      fmt={(v) => `${Math.round(v * 100)}%`}
      onChange={(v, d) => onChange({ ...lut, intensity: v }, d)}
    />
  </div>
);

interface OpticalBoxProps {
  title: string;
  checked: boolean;
  onToggle: (checked: boolean) => void;
  children: React.ReactNode;
}

const OpticalBox: React.FC<OpticalBoxProps> = ({ title, checked, onToggle, children }) => (
  <div className="border border-[#262c3b] bg-black/20 rounded-[7px] px-2.5 py-2 flex flex-col gap-2">
    <label className="flex items-center justify-between text-[12px] font-semibold text-slate-100 cursor-pointer gap-2">
      <span>{title}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onToggle(e.target.checked)}
        className="accent-amber-400 cursor-pointer shrink-0"
      />
    </label>
    {children}
  </div>
);

interface OpticalFilmPanelProps {
  optical: WgpuOpticalConfig;
  onChange: (next: WgpuOpticalConfig, dragging: boolean) => void;
}

/** Exact Effects Lab Module 6 · Linear-Light Optical Film Stack (WGSL) — Global across all clips, pre-titles. */
export const OpticalFilmPanel: React.FC<OpticalFilmPanelProps> = ({ optical, onChange }) => {
  const patch = (partial: Partial<WgpuOpticalConfig>, dragging: boolean) => {
    onChange({ ...optical, ...partial }, dragging);
  };

  return (
    <div className="flex flex-col gap-2.5">
      <label className="flex items-center gap-2 text-[11px] text-slate-200 cursor-pointer">
        <input
          type="checkbox"
          checked={optical.previewMap}
          onChange={(e) => patch({ previewMap: e.target.checked }, false)}
          className="accent-amber-400"
        />
        Preview Halation &amp; Edge Ghosting Map
      </label>

      {/* Physical Halation */}
      <OpticalBox
        title="Physical Halation (full-spectrum chromatic edge bloom)"
        checked={optical.halationEnabled}
        onToggle={(v) => patch({ halationEnabled: v }, false)}
      >
        <GradSlider
          label="Strength"
          value={optical.halation}
          min={0}
          max={2}
          neutral={0}
          gradient="linear-gradient(to right, #232836, #ea580c, #ef4444)"
          onChange={(v, d) => patch({ halation: v, halationEnabled: v > 0.01 }, d)}
        />
        <GradSlider
          label="Threshold (Luma)"
          value={optical.halationThreshold}
          min={0.2}
          max={0.92}
          neutral={0.55}
          gradient="linear-gradient(to right, #334155, #f8fafc)"
          onChange={(v, d) => patch({ halationThreshold: v }, d)}
        />
        <GradSlider
          label="Dispersion / Spread"
          value={optical.halationSpread}
          min={0.15}
          max={1}
          neutral={0.65}
          gradient="linear-gradient(to right, #475569, #f59e0b)"
          onChange={(v, d) => patch({ halationSpread: v }, d)}
        />
        <HueHexControl
          label="Halation Color"
          hue={optical.halationHue}
          sat={optical.halationSat}
          defaultHue={10}
          chips={HALATION_CHIPS}
          onChangeHue={(h, d, s) =>
            patch({ halationHue: h, halationEnabled: true, ...(s !== undefined ? { halationSat: s } : {}) }, d)
          }
        />
        <GradSlider
          label="Color Saturation"
          value={optical.halationSat}
          min={0}
          max={1}
          neutral={0.92}
          gradient={`linear-gradient(to right, #64748b, ${hslToHex(optical.halationHue, 0.95, 0.54)})`}
          fmt={(v) => `${Math.round(v * 100)}%`}
          onChange={(v, d) => patch({ halationSat: v }, d)}
        />
      </OpticalBox>

      {/* Dual-Tone Split Ghost */}
      <OpticalBox
        title="Dual-Tone Split Ghost (Instagram / Prism)"
        checked={optical.ghostEnabled}
        onToggle={(v) => patch({ ghostEnabled: v }, false)}
      >
        <div className="flex gap-[3px] bg-[#0c0e13] p-[3px] rounded-[7px] border border-[#262c3b]">
          {(
            [
              [0, "Contrast Edges"],
              [1, "Shadows / Silhouettes"],
              [2, "Highlights"],
            ] as const
          ).map(([mVal, mLbl]) => (
            <button
              key={mVal}
              type="button"
              onClick={() => patch({ ghostMode: mVal, ghostEnabled: true }, false)}
              className={`flex-1 py-1 px-1 rounded-[5px] text-[10.5px] font-semibold leading-tight ${
                optical.ghostMode === mVal ? "bg-[#262c3b] text-white" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {mLbl}
            </button>
          ))}
        </div>
        <GradSlider
          label="Ghost Strength"
          value={optical.ghostStrength}
          min={0}
          max={2}
          neutral={0}
          gradient="linear-gradient(to right, #232836, #ff2965, #00d4ff)"
          onChange={(v, d) => patch({ ghostStrength: v, ghostEnabled: v > 0.01 }, d)}
        />
        <GradSlider
          label="Separation (px)"
          value={optical.ghostOffset}
          min={1}
          max={36}
          step={0.5}
          neutral={8}
          fmt={(v) => `${v.toFixed(1)} px`}
          onChange={(v, d) => patch({ ghostOffset: v }, d)}
        />
        <GradSlider
          label="Split Angle (°)"
          value={((optical.ghostAngle % 360) + 360) % 360}
          min={0}
          max={360}
          step={1}
          neutral={15}
          gradient="linear-gradient(to right, #334155, #38bdf8, #f59e0b, #334155)"
          fmt={(v) => `${Math.round(v)}°`}
          onChange={(v, d) => patch({ ghostAngle: v }, d)}
        />
        <GradSlider
          label="Softness / Blur"
          value={optical.ghostSpread}
          min={0}
          max={1}
          neutral={0.45}
          gradient="linear-gradient(to right, #334155, #cbd5e1)"
          fmt={(v) => `${Math.round(v * 100)}%`}
          onChange={(v, d) => patch({ ghostSpread: v }, d)}
        />
        <HueHexControl
          label="Color A"
          hue={optical.ghostHueA}
          sat={optical.ghostSat}
          defaultHue={345}
          onChangeHue={(h, d) => patch({ ghostHueA: h, ghostEnabled: true }, d)}
        />
        <HueHexControl
          label="Color B"
          hue={optical.ghostHueB}
          sat={optical.ghostSat}
          defaultHue={188}
          onChangeHue={(h, d) => patch({ ghostHueB: h, ghostEnabled: true }, d)}
        />
        <GradSlider
          label="Ghost Saturation"
          value={optical.ghostSat}
          min={0}
          max={1}
          neutral={0.92}
          gradient="linear-gradient(to right, #64748b, #ff2965, #00d4ff)"
          fmt={(v) => `${Math.round(v * 100)}%`}
          onChange={(v, d) => patch({ ghostSat: v }, d)}
        />
      </OpticalBox>

      {/* Optical MTF Softness */}
      <OpticalBox
        title="Optical MTF Softness (subject-protected)"
        checked={optical.softnessEnabled}
        onToggle={(v) => patch({ softnessEnabled: v }, false)}
      >
        <GradSlider
          label="Softness"
          value={optical.softness}
          min={0}
          max={1.5}
          neutral={0}
          gradient="linear-gradient(to right, #232836, #38bdf8)"
          onChange={(v, d) => patch({ softness: v, softnessEnabled: v > 0.01 }, d)}
        />
        <GradSlider
          label="Protect Masked Subject"
          value={optical.mtfProtect}
          min={0}
          max={1}
          neutral={0.85}
          gradient="linear-gradient(to right, #334155, #10b981)"
          fmt={(v) => `${Math.round(v * 100)}%`}
          onChange={(v, d) => patch({ mtfProtect: v }, d)}
        />
      </OpticalBox>

      {/* Black Pro-Mist Diffusion */}
      <OpticalBox
        title="Black Pro-Mist Diffusion (neutral highlight veil)"
        checked={optical.diffusionEnabled}
        onToggle={(v) => patch({ diffusionEnabled: v }, false)}
      >
        <GradSlider
          label="Strength"
          value={optical.diffusion}
          min={0}
          max={1.5}
          neutral={0}
          gradient="linear-gradient(to right, #232836, #cbd5e1)"
          onChange={(v, d) => patch({ diffusion: v, diffusionEnabled: v > 0.01 }, d)}
        />
        <GradSlider
          label="Threshold"
          value={optical.diffusionThreshold}
          min={0}
          max={0.9}
          neutral={0.35}
          gradient="linear-gradient(to right, #475569, #f8fafc)"
          onChange={(v, d) => patch({ diffusionThreshold: v }, d)}
        />
      </OpticalBox>

      {/* Organic Film Grain */}
      <OpticalBox
        title="Organic Film Grain (luma-weighted PCG)"
        checked={optical.grainEnabled}
        onToggle={(v) => patch({ grainEnabled: v }, false)}
      >
        <GradSlider
          label="Grain"
          value={optical.grain}
          min={0}
          max={1.5}
          neutral={0}
          gradient="linear-gradient(to right, #232836, #94a3b8)"
          onChange={(v, d) => patch({ grain: v, grainEnabled: v > 0.01 }, d)}
        />
      </OpticalBox>

      {/* Cool Shadows Split-Tone */}
      <OpticalBox
        title="Cool Shadows Split-Tone"
        checked={optical.coolSplitEnabled}
        onToggle={(v) => patch({ coolSplitEnabled: v }, false)}
      >
        <GradSlider
          label="Cool Split"
          value={optical.coolSplit}
          min={0}
          max={1.5}
          neutral={0}
          gradient="linear-gradient(to right, #232836, #0284c7)"
          onChange={(v, d) => patch({ coolSplit: v, coolSplitEnabled: v > 0.01 }, d)}
        />
      </OpticalBox>

      <label className="flex items-center gap-2 text-[11px] text-slate-300 pt-1 cursor-pointer">
        <input
          type="checkbox"
          checked={optical.keepTitlesCrisp}
          onChange={(e) => patch({ keepTitlesCrisp: e.target.checked }, false)}
          className="accent-amber-400"
        />
        Keep V2/V3 Titles, Cutouts &amp; S1 Subtitles crisp (post-optical)
      </label>
    </div>
  );
};
