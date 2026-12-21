import React from "react";
import { Film, Sparkles } from "lucide-react";
import {
  createDefaultWgpuOptical,
  type WgpuLutConfig,
  type WgpuOpticalConfig,
} from "@shared/schema";
import { FinishSlider, FinishToggle, HUE_SPECTRUM_GRADIENT } from "./FinishSlider";

interface OpticalFilmPanelProps {
  availableLuts: string[];
  lut: WgpuLutConfig;
  optical: WgpuOpticalConfig;
  onLutChange: (next: WgpuLutConfig, dragging: boolean) => void;
  onOpticalChange: (next: WgpuOpticalConfig, dragging: boolean) => void;
}

export const OpticalFilmPanel: React.FC<OpticalFilmPanelProps> = ({
  availableLuts,
  lut,
  optical,
  onLutChange,
  onOpticalChange,
}) => {
  const patchOpt = (partial: Partial<WgpuOpticalConfig>, dragging: boolean) => {
    onOpticalChange({ ...optical, ...partial }, dragging);
  };

  const applyPreset = (id: "off" | "halation_35mm" | "cyan_neon" | "chungking_ghost" | "promist") => {
    const base = createDefaultWgpuOptical();
    if (id === "off") return onOpticalChange(base, false);
    if (id === "halation_35mm") {
      return onOpticalChange(
        { ...base, halationEnabled: true, halation: 0.9, halationThreshold: 0.55, halationHue: 10, softnessEnabled: true, softness: 0.25, grainEnabled: true, grain: 0.28 },
        false
      );
    }
    if (id === "cyan_neon") {
      return onOpticalChange(
        { ...base, halationEnabled: true, halation: 1.05, halationThreshold: 0.5, halationHue: 192, halationSat: 0.92, grainEnabled: true, grain: 0.22 },
        false
      );
    }
    if (id === "chungking_ghost") {
      return onOpticalChange(
        {
          ...base,
          ghostEnabled: true,
          ghostMode: 1,
          ghostStrength: 0.85,
          ghostOffset: 10,
          ghostAngle: 12,
          ghostHueA: 345,
          ghostHueB: 188,
          coolSplitEnabled: true,
          coolSplit: 0.3,
          grainEnabled: true,
          grain: 0.3,
        },
        false
      );
    }
    return onOpticalChange(
      { ...base, diffusionEnabled: true, diffusion: 0.55, diffusionThreshold: 0.35, softnessEnabled: true, softness: 0.3, grainEnabled: true, grain: 0.22 },
      false
    );
  };

  return (
    <div className="space-y-3">
      {/* 1. Per-Clip 3D .cube LUT */}
      <div className="bg-studio-panel/75 border border-studio-border rounded-lg p-3 space-y-2.5">
        <FinishToggle
          label="3D .cube LUT (Tetrahedral · Per-Clip)"
          badge={lut.path || "None"}
          checked={lut.enabled}
          onChange={(enabled) =>
            onLutChange(
              { ...lut, enabled, path: lut.path || availableLuts[0] || "" },
              false
            )
          }
        />
        <div className="flex items-center gap-2">
          <select
            value={lut.path}
            onChange={(e) => onLutChange({ ...lut, path: e.target.value, enabled: Boolean(e.target.value) }, false)}
            className="flex-1 bg-studio-bg border border-studio-border rounded px-2 py-1 text-[11px] text-slate-200"
          >
            <option value="">— No LUT —</option>
            {availableLuts.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </div>
        {lut.enabled && (
          <FinishSlider
            label="LUT Intensity"
            value={lut.intensity}
            min={0}
            max={1}
            defaultValue={0.75}
            display={`${Math.round(lut.intensity * 100)}%`}
            onChange={(v, d) => onLutChange({ ...lut, intensity: v }, d)}
          />
        )}
      </div>

      {/* 2. Global Post-Concat Optical Film Finish */}
      <div className="bg-studio-panel/75 border border-studio-border rounded-lg p-3 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
              <Film className="w-3.5 h-3.5 text-studio-marigold" />
              Global Optical Film Stack (Post-Concat · Pre-Titles)
            </h3>
            <p className="text-[10px] text-slate-400">
              Applies uniformly across all clips on Master Export, keeping V2/V3 Titles &amp; Subtitles razor-sharp.
            </p>
          </div>
        </div>

        {/* Presets */}
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: "off", label: "Off" },
              { id: "halation_35mm", label: "35mm Halation" },
              { id: "cyan_neon", label: "Cyan Halation" },
              { id: "chungking_ghost", label: "Split Ghost" },
              { id: "promist", label: "Black Pro-Mist" },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              className="px-2 py-1 rounded bg-studio-bg hover:bg-[#1E222B] border border-studio-border text-[10px] text-slate-200 flex items-center gap-1"
            >
              <Sparkles className="w-3 h-3 text-studio-marigold" /> {p.label}
            </button>
          ))}
        </div>

        {/* MTF Softness */}
        <div className="bg-[#151820] border border-studio-border rounded-md p-2.5 space-y-2">
          <FinishToggle label="MTF Lens Softness" checked={optical.softnessEnabled} onChange={(v) => patchOpt({ softnessEnabled: v }, false)} />
          {optical.softnessEnabled && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
              <FinishSlider label="Softness" value={optical.softness} min={0} max={1.5} defaultValue={0.35} onChange={(v, d) => patchOpt({ softness: v }, d)} />
              <FinishSlider label="Subject MTF Protect" value={optical.mtfProtect} min={0} max={1} defaultValue={0.85} display={`${Math.round(optical.mtfProtect * 100)}%`} onChange={(v, d) => patchOpt({ mtfProtect: v }, d)} />
            </div>
          )}
        </div>

        {/* Black Pro-Mist Diffusion */}
        <div className="bg-[#151820] border border-studio-border rounded-md p-2.5 space-y-2">
          <FinishToggle label="Black Pro-Mist Diffusion" checked={optical.diffusionEnabled} onChange={(v) => patchOpt({ diffusionEnabled: v }, false)} />
          {optical.diffusionEnabled && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
              <FinishSlider label="Diffusion" value={optical.diffusion} min={0} max={1.5} defaultValue={0.45} onChange={(v, d) => patchOpt({ diffusion: v }, d)} />
              <FinishSlider label="Threshold" value={optical.diffusionThreshold} min={0} max={1} defaultValue={0.35} onChange={(v, d) => patchOpt({ diffusionThreshold: v }, d)} />
            </div>
          )}
        </div>

        {/* 360° Physical Halation */}
        <div className="bg-[#151820] border border-studio-border rounded-md p-2.5 space-y-2">
          <FinishToggle label="360° Physical Halation" badge={`${Math.round(optical.halationHue)}°`} checked={optical.halationEnabled} onChange={(v) => patchOpt({ halationEnabled: v }, false)} />
          {optical.halationEnabled && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
              <FinishSlider label="Strength" value={optical.halation} min={0} max={2} defaultValue={0.85} onChange={(v, d) => patchOpt({ halation: v }, d)} />
              <FinishSlider label="Threshold" value={optical.halationThreshold} min={0} max={1} defaultValue={0.55} onChange={(v, d) => patchOpt({ halationThreshold: v }, d)} />
              <FinishSlider label="Halation Hue" value={optical.halationHue} min={0} max={360} step={1} defaultValue={10} display={`${Math.round(optical.halationHue)}°`} trackGradient={HUE_SPECTRUM_GRADIENT} showCenterTick={false} onChange={(v, d) => patchOpt({ halationHue: v }, d)} />
              <FinishSlider label="Saturation" value={optical.halationSat} min={0} max={1} defaultValue={0.92} onChange={(v, d) => patchOpt({ halationSat: v }, d)} />
              <FinishSlider label="Spread" value={optical.halationSpread} min={0} max={1} defaultValue={0.65} onChange={(v, d) => patchOpt({ halationSpread: v }, d)} />
            </div>
          )}
        </div>

        {/* Dual-Tone Split Ghost */}
        <div className="bg-[#151820] border border-studio-border rounded-md p-2.5 space-y-2">
          <FinishToggle label="Dual-Tone Split Ghost" checked={optical.ghostEnabled} onChange={(v) => patchOpt({ ghostEnabled: v }, false)} />
          {optical.ghostEnabled && (
            <div className="space-y-2.5 pt-1">
              <div className="flex flex-wrap gap-1.5 text-[10px]">
                {(
                  [
                    { id: 0, label: "Contrast Edges" },
                    { id: 1, label: "Shadows / Silhouettes" },
                    { id: 2, label: "Highlights" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => patchOpt({ ghostMode: m.id }, false)}
                    className={`px-2 py-0.5 rounded border ${
                      optical.ghostMode === m.id
                        ? "bg-studio-marigold text-black border-studio-marigold"
                        : "bg-studio-bg border-studio-border text-slate-300"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <FinishSlider label="Strength" value={optical.ghostStrength} min={0} max={2} defaultValue={0.55} onChange={(v, d) => patchOpt({ ghostStrength: v }, d)} />
                <FinishSlider label="Offset (px)" value={optical.ghostOffset} min={0} max={36} step={0.5} defaultValue={8} onChange={(v, d) => patchOpt({ ghostOffset: v }, d)} />
                <FinishSlider label="Angle" value={optical.ghostAngle} min={-180} max={180} step={1} defaultValue={15} display={`${Math.round(optical.ghostAngle)}°`} onChange={(v, d) => patchOpt({ ghostAngle: v }, d)} />
                <FinishSlider label="Spread" value={optical.ghostSpread} min={0} max={1} defaultValue={0.45} onChange={(v, d) => patchOpt({ ghostSpread: v }, d)} />
                <FinishSlider label="Color A Hue" value={optical.ghostHueA} min={0} max={360} step={1} defaultValue={345} display={`${Math.round(optical.ghostHueA)}°`} trackGradient={HUE_SPECTRUM_GRADIENT} showCenterTick={false} onChange={(v, d) => patchOpt({ ghostHueA: v }, d)} />
                <FinishSlider label="Color B Hue" value={optical.ghostHueB} min={0} max={360} step={1} defaultValue={188} display={`${Math.round(optical.ghostHueB)}°`} trackGradient={HUE_SPECTRUM_GRADIENT} showCenterTick={false} onChange={(v, d) => patchOpt({ ghostHueB: v }, d)} />
                <FinishSlider label="Ghost Sat" value={optical.ghostSat} min={0} max={1} defaultValue={0.92} onChange={(v, d) => patchOpt({ ghostSat: v }, d)} />
              </div>
            </div>
          )}
        </div>

        {/* Cool Split + Film Grain + Keep Titles Crisp */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <div className="bg-[#151820] border border-studio-border rounded-md p-2.5 space-y-2">
            <FinishToggle label="Cool Shadows Split" checked={optical.coolSplitEnabled} onChange={(v) => patchOpt({ coolSplitEnabled: v }, false)} />
            {optical.coolSplitEnabled && (
              <FinishSlider label="Amount" value={optical.coolSplit} min={0} max={1.5} defaultValue={0.35} onChange={(v, d) => patchOpt({ coolSplit: v }, d)} />
            )}
          </div>
          <div className="bg-[#151820] border border-studio-border rounded-md p-2.5 space-y-2">
            <FinishToggle label="35mm Film Grain" checked={optical.grainEnabled} onChange={(v) => patchOpt({ grainEnabled: v }, false)} />
            {optical.grainEnabled && (
              <FinishSlider label="Amount" value={optical.grain} min={0} max={1.5} defaultValue={0.35} onChange={(v, d) => patchOpt({ grain: v }, d)} />
            )}
          </div>
        </div>

        <label className="flex items-center gap-2 text-[11px] text-slate-300 pt-1">
          <input
            type="checkbox"
            checked={optical.keepTitlesCrisp}
            onChange={(e) => patchOpt({ keepTitlesCrisp: e.target.checked }, false)}
            className="accent-amber-400"
          />
          Keep V2/V3 Titles, Cutouts &amp; S1 Subtitles razor-sharp (apply optical finish strictly before titles)
        </label>
      </div>
    </div>
  );
};
