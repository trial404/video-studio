import React, { useEffect, useState } from "react";
import type { WgpuMaskLayer, WgpuMaskLayerGrade } from "@shared/schema";
import { GradSlider } from "./FinishControls";
import {
  createMaskLayer,
  hexToHueSat,
  hslToHex,
  MAX_MASK_LAYERS,
  polarToWheelRgb,
  RAINBOW_360,
  wheelRgbToXY,
} from "./wgpuMath";

export interface MaskJobStatus {
  running: boolean;
  stage: string;
  pct: number;
  frame?: number;
  total?: number;
  fps?: number;
  coveragePct?: number;
  error?: string;
}

interface MasksPanelProps {
  masks: WgpuMaskLayer[];
  selectedMaskId: string | null;
  aiFullClip: boolean;
  maskPickTarget: boolean;
  maskJob: MaskJobStatus | null;
  canRunAiMask: boolean;
  onSelectMask: (id: string | null) => void;
  onSetAiFullClip: (full: boolean) => void;
  onChange: (next: WgpuMaskLayer[], dragging: boolean) => void;
  onRunAutoPerson: () => void;
  onToggleClickSubject: () => void;
}

const TYPE_BADGES: Record<string, string> = {
  linear: "Sky",
  radial: "Radial",
  range: "Range",
  ai_matte: "AI",
};

/** Exact Effects Lab Local Tint (#HEX + Hue Dial + Amount + Clear) for Masked Adjustment Layers. */
const LocalTintControl: React.FC<{
  tintWheel: [number, number, number, number];
  onChange: (next: [number, number, number, number], dragging: boolean) => void;
}> = ({ tintWheel, onChange }) => {
  const xy = wheelRgbToXY(tintWheel);
  const mag = Math.min(1, Math.hypot(xy.x, xy.y));
  const [storedDeg, setStoredDeg] = useState(210);
  const activeDeg = mag > 0.01 ? (((Math.atan2(xy.y, xy.x) * 180) / Math.PI) + 360) % 360 : storedDeg;

  useEffect(() => {
    if (mag > 0.01) setStoredDeg((((Math.atan2(xy.y, xy.x) * 180) / Math.PI) + 360) % 360);
  }, [mag, xy.x, xy.y]);

  const curHex = mag > 0.01 ? hslToHex(activeDeg, mag, 0.52) : "#808080";
  const [hexDraft, setHexDraft] = useState(curHex);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setHexDraft(curHex);
  }, [curHex, focused]);

  const setPolar = (deg: number, nextMag: number, dragging: boolean) => {
    const norm = ((deg % 360) + 360) % 360;
    setStoredDeg(norm);
    const [r, g, b] = polarToWheelRgb(norm, nextMag);
    onChange([r, g, b, 0], dragging);
  };

  return (
    <div className="flex flex-col gap-1.5 border-t border-dashed border-[#262c3b] pt-2 mt-1">
      <div className="flex items-center gap-1.5">
        <span className="text-[11px] text-slate-400 whitespace-nowrap">Local Tint</span>
        <input
          type="color"
          value={curHex}
          onChange={(e) => {
            const p = hexToHueSat(e.target.value);
            if (p) setPolar(p.deg, p.mag, false);
          }}
          className="w-[22px] h-[22px] p-0 border border-[#262c3b] rounded bg-transparent cursor-pointer shrink-0"
        />
        <input
          type="text"
          value={hexDraft}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            const p = hexToHueSat(hexDraft);
            if (p) setPolar(p.deg, p.mag, false);
            else setHexDraft(curHex);
          }}
          onChange={(e) => setHexDraft(e.target.value.toUpperCase())}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const p = hexToHueSat(hexDraft);
              if (p) setPolar(p.deg, p.mag, false);
              (e.target as HTMLInputElement).blur();
            }
          }}
          className="flex-1 min-w-0 bg-[#0c0e13] text-slate-100 border border-[#262c3b] focus:border-amber-400 focus:outline-none rounded px-1.5 py-0.5 font-mono text-[11px] uppercase"
        />
        <button
          type="button"
          title="Clear local tint"
          onClick={() => onChange([0, 0, 0, 0], false)}
          className="w-[22px] h-[22px] rounded bg-[#0c0e13] border border-[#262c3b] text-slate-400 hover:text-white text-[13px] leading-none"
        >
          ×
        </button>
      </div>
      <GradSlider
        label="Local Tint Hue (°)"
        value={Math.round(activeDeg)}
        min={0}
        max={360}
        step={1}
        neutral={210}
        gradient={RAINBOW_360}
        fmt={(v) => `${Math.round(v)}°`}
        onChange={(d, drag) => setPolar(d, mag > 0.01 ? mag : 0.35, drag)}
      />
      <GradSlider
        label="Local Tint Amount"
        value={mag}
        min={0}
        max={1}
        step={0.01}
        neutral={0}
        gradient={`linear-gradient(to right, #232836, hsl(${Math.round(activeDeg)}, 90%, 55%))`}
        fmt={(v) => `${Math.round(v * 100)}%`}
        onChange={(m, drag) => setPolar(activeDeg, m, drag)}
      />
    </div>
  );
};

export const MasksPanel: React.FC<MasksPanelProps> = ({
  masks,
  selectedMaskId,
  aiFullClip,
  maskPickTarget,
  maskJob,
  canRunAiMask,
  onSelectMask,
  onSetAiFullClip,
  onChange,
  onRunAutoPerson,
  onToggleClickSubject,
}) => {
  const atMaxLayers = masks.length >= MAX_MASK_LAYERS;
  const selLayer = masks.find((m) => m.id === selectedMaskId) ?? masks[0] ?? null;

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

  const addGeoLayer = (type: "linear" | "radial" | "range") => {
    if (atMaxLayers) return;
    const layer = createMaskLayer(type);
    onSelectMask(layer.id);
    onChange([...masks, layer], false);
  };

  const deleteLayer = (id: string) => {
    const next = masks.filter((m) => m.id !== id);
    if (selectedMaskId === id) onSelectMask(next[0]?.id ?? null);
    onChange(next, false);
  };

  return (
    <div className="flex flex-col gap-2">
      {/* Row 1: + Auto Person AI | + Click Subject AI | [15s | Full Clip] */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={atMaxLayers || !canRunAiMask || Boolean(maskJob?.running)}
          onClick={onRunAutoPerson}
          className="flex-1 bg-[#0c0e13] border border-amber-400/35 hover:border-amber-400 text-amber-200 rounded-md py-1.5 px-1.5 text-[11px] font-semibold whitespace-nowrap disabled:opacity-40"
        >
          + Auto Person AI
        </button>
        <button
          type="button"
          disabled={atMaxLayers || !canRunAiMask || Boolean(maskJob?.running)}
          onClick={onToggleClickSubject}
          className={`flex-1 rounded-md py-1.5 px-1.5 text-[11px] font-semibold whitespace-nowrap border disabled:opacity-40 ${
            maskPickTarget
              ? "bg-amber-400 text-black border-amber-400"
              : "bg-[#0c0e13] border-amber-400/35 hover:border-amber-400 text-amber-200"
          }`}
        >
          + Click Subject AI
        </button>
        <div
          title="AI tracking window length (15s fast window vs Full Clip)"
          className="inline-flex bg-[#13161f] border border-[#262c3b] rounded-[7px] p-[2px] gap-[2px] shrink-0"
        >
          {(
            [
              [false, "15s"],
              [true, "Full Clip"],
            ] as const
          ).map(([full, label]) => (
            <button
              key={label}
              type="button"
              onClick={() => onSetAiFullClip(full)}
              className={`px-2 py-0.5 rounded-[5px] text-[10px] font-semibold ${
                aiFullClip === full ? "bg-amber-400 text-black" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Row 2: + Sky Gradient | + Radial | + Luma/Hue Range */}
      <div className="grid grid-cols-3 gap-1.5">
        {(
          [
            ["linear", "+ Sky Gradient"],
            ["radial", "+ Radial"],
            ["range", "+ Luma/Hue Range"],
          ] as const
        ).map(([mType, label]) => (
          <button
            key={mType}
            type="button"
            disabled={atMaxLayers}
            onClick={() => addGeoLayer(mType)}
            className="bg-[#0c0e13] hover:bg-[#1e2330] border border-[#262c3b] hover:border-amber-400 text-slate-200 rounded-md py-1.5 px-1.5 text-[11px] font-semibold whitespace-nowrap disabled:opacity-40"
          >
            {label}
          </button>
        ))}
      </div>

      {maskPickTarget && (
        <div className="bg-amber-500/15 border border-amber-400/45 text-amber-200 rounded-md px-2 py-1.5 text-[11px]">
          🎯 Click directly on any person or object in the video to auto-segment &amp; track it across frames (Apple
          Vision Neural Engine).
        </div>
      )}

      {maskJob && (maskJob.running || maskJob.error) && (
        <div className="bg-[#0f172a]/90 border border-amber-400/50 rounded-md p-2 flex flex-col gap-1.5">
          {maskJob.error ? (
            <div className="text-[11px] text-red-300 font-mono">Mask error: {maskJob.error}</div>
          ) : (
            <>
              <div className="text-[11px] text-amber-200 font-mono">{maskJob.stage}</div>
              <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-amber-500 to-amber-300 transition-all"
                  style={{ width: `${Math.max(4, maskJob.pct)}%` }}
                />
              </div>
            </>
          )}
        </div>
      )}

      {/* Lightroom Stack Box */}
      <div className="flex flex-col gap-1 bg-[#0c0e13]/60 border border-[#262c3b] rounded-[7px] p-1.5">
        {[...masks].reverse().map((layer) => {
          const isSelected = selLayer?.id === layer.id;
          return (
            <div
              key={layer.id}
              onClick={() => onSelectMask(layer.id)}
              className={`flex items-center gap-1.5 rounded-md px-1.5 py-1 border cursor-pointer text-[11px] ${
                isSelected
                  ? "border-amber-400 bg-amber-500/10"
                  : "border-[#262c3b] bg-[#161a24] hover:border-slate-500"
              } ${layer.enabled ? "" : "opacity-50"}`}
            >
              <button
                type="button"
                title={layer.enabled ? "Hide mask layer" : "Show mask layer"}
                onClick={(e) => {
                  e.stopPropagation();
                  updateLayer(layer.id, { enabled: !layer.enabled }, false);
                }}
                className={`w-[22px] h-[22px] rounded border text-[11px] flex items-center justify-center shrink-0 ${
                  layer.enabled
                    ? "text-amber-400 border-amber-400/40 bg-amber-500/10"
                    : "text-slate-400 border-transparent hover:bg-white/5"
                }`}
              >
                {layer.enabled ? "👁" : "◌"}
              </button>
              <div className="flex-1 min-w-0 flex items-center gap-1.5 font-semibold text-slate-100 truncate">
                <span className="text-[9px] uppercase font-bold px-1.5 py-0.5 rounded bg-[#262c3b] text-slate-300 shrink-0">
                  {TYPE_BADGES[layer.type] ?? layer.type}
                </span>
                <span className="truncate">{layer.name}</span>
              </div>
              <button
                type="button"
                title="MTF Protect (shields subject from Optical Softness)"
                onClick={(e) => {
                  e.stopPropagation();
                  updateLayer(layer.id, { protectMtf: !layer.protectMtf }, false);
                }}
                className={`w-[22px] h-[22px] rounded border text-[11px] flex items-center justify-center shrink-0 ${
                  layer.protectMtf
                    ? "text-emerald-400 border-emerald-400/40 bg-emerald-500/15"
                    : "text-slate-400 border-transparent hover:bg-white/5"
                }`}
              >
                🛡
              </button>
              <button
                type="button"
                title="Invert mask (Subject ↔ BG)"
                onClick={(e) => {
                  e.stopPropagation();
                  updateLayer(layer.id, { invert: !layer.invert }, false);
                }}
                className={`w-[22px] h-[22px] rounded border text-[11px] flex items-center justify-center shrink-0 ${
                  layer.invert
                    ? "text-amber-400 border-amber-400/40 bg-amber-500/10"
                    : "text-slate-400 border-transparent hover:bg-white/5"
                }`}
              >
                ⇄
              </button>
              <button
                type="button"
                title="Delete mask layer"
                onClick={(e) => {
                  e.stopPropagation();
                  deleteLayer(layer.id);
                }}
                className="w-[22px] h-[22px] rounded border border-transparent hover:border-red-400/40 text-slate-400 hover:text-red-400 text-[12px] flex items-center justify-center shrink-0"
              >
                ×
              </button>
            </div>
          );
        })}

        <div className="flex items-center justify-between gap-1.5 px-1.5 py-1 text-[10.5px] text-slate-400 border-t border-dashed border-white/10">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-[9px] uppercase font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400 shrink-0">
              BASE
            </span>
            <span className="truncate">Global Grade (Modules 1–6 always active underneath)</span>
          </div>
          <span className="font-mono shrink-0">
            {masks.length}/{MAX_MASK_LAYERS}
          </span>
        </div>
      </div>

      {/* Selected Layer Controls + Masked Adjustment Layer */}
      {selLayer && (
        <div className="flex flex-col gap-2 pt-1">
          <div className="flex items-center gap-3 flex-wrap text-[11px] text-slate-200">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={selLayer.showOverlay}
                onChange={(e) => updateLayer(selLayer.id, { showOverlay: e.target.checked }, false)}
                className="accent-amber-400"
              />
              Red Overlay (O)
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={selLayer.invert}
                onChange={(e) => updateLayer(selLayer.id, { invert: e.target.checked }, false)}
                className="accent-amber-400"
              />
              Invert
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={selLayer.protectMtf}
                onChange={(e) => updateLayer(selLayer.id, { protectMtf: e.target.checked }, false)}
                className="accent-amber-400"
              />
              MTF Protect
            </label>
          </div>

          {selLayer.type === "linear" && (
            <>
              <GradSlider
                label="Top Start Y"
                value={selLayer.geom[1]}
                min={0}
                max={1}
                neutral={0}
                gradient="linear-gradient(to right, #38bdf8, #1e293b)"
                onChange={(v, d) =>
                  updateLayer(selLayer.id, { geom: [selLayer.geom[0], v, selLayer.geom[2], selLayer.geom[3]] }, d)
                }
              />
              <GradSlider
                label="Fade End Y"
                value={selLayer.geom[3]}
                min={0.05}
                max={1}
                neutral={0.44}
                gradient="linear-gradient(to right, #38bdf8, #1e293b)"
                onChange={(v, d) =>
                  updateLayer(selLayer.id, { geom: [selLayer.geom[0], selLayer.geom[1], selLayer.geom[2], v] }, d)
                }
              />
            </>
          )}

          {selLayer.type === "radial" && (
            <>
              <GradSlider
                label="Center X (or click video)"
                value={selLayer.geom[0]}
                min={0}
                max={1}
                neutral={0.5}
                onChange={(v, d) =>
                  updateLayer(selLayer.id, { geom: [v, selLayer.geom[1], selLayer.geom[2], selLayer.geom[3]] }, d)
                }
              />
              <GradSlider
                label="Center Y (or click video)"
                value={selLayer.geom[1]}
                min={0}
                max={1}
                neutral={0.55}
                onChange={(v, d) =>
                  updateLayer(selLayer.id, { geom: [selLayer.geom[0], v, selLayer.geom[2], selLayer.geom[3]] }, d)
                }
              />
              <GradSlider
                label="Radius W"
                value={selLayer.geom[2]}
                min={0.05}
                max={0.9}
                neutral={0.3}
                onChange={(v, d) =>
                  updateLayer(selLayer.id, { geom: [selLayer.geom[0], selLayer.geom[1], v, selLayer.geom[3]] }, d)
                }
              />
              <GradSlider
                label="Radius H"
                value={selLayer.geom[3]}
                min={0.05}
                max={0.9}
                neutral={0.24}
                onChange={(v, d) =>
                  updateLayer(selLayer.id, { geom: [selLayer.geom[0], selLayer.geom[1], selLayer.geom[2], v] }, d)
                }
              />
            </>
          )}

          {selLayer.type === "range" && (
            <>
              <div className="flex gap-[3px] bg-[#0c0e13] p-[3px] rounded-[7px] border border-[#262c3b]">
                {(
                  [
                    ["luma", "Luma Range"],
                    ["hue", "Color Hue Range"],
                  ] as const
                ).map(([rm, rlbl]) => (
                  <button
                    key={rm}
                    type="button"
                    onClick={() => updateLayer(selLayer.id, { rangeMode: rm }, false)}
                    className={`flex-1 py-1 px-1 rounded-[5px] text-[11px] font-semibold ${
                      selLayer.rangeMode === rm ? "bg-[#262c3b] text-white" : "text-slate-400"
                    }`}
                  >
                    {rlbl}
                  </button>
                ))}
              </div>
              {selLayer.rangeMode === "luma" ? (
                <>
                  <GradSlider
                    label="Min Brightness"
                    value={selLayer.geom[0]}
                    min={0}
                    max={0.98}
                    neutral={0.62}
                    gradient="linear-gradient(to right, #000, #fff)"
                    onChange={(v, d) =>
                      updateLayer(selLayer.id, { geom: [v, selLayer.geom[1], selLayer.geom[2], selLayer.geom[3]] }, d)
                    }
                  />
                  <GradSlider
                    label="Max Brightness"
                    value={selLayer.geom[1]}
                    min={0.02}
                    max={1}
                    neutral={1}
                    gradient="linear-gradient(to right, #000, #fff)"
                    onChange={(v, d) =>
                      updateLayer(selLayer.id, { geom: [selLayer.geom[0], v, selLayer.geom[2], selLayer.geom[3]] }, d)
                    }
                  />
                </>
              ) : (
                <>
                  <GradSlider
                    label="Target Hue (°)"
                    value={selLayer.geom[2]}
                    min={0}
                    max={360}
                    step={1}
                    neutral={210}
                    gradient={RAINBOW_360}
                    fmt={(v) => `${Math.round(v)}°`}
                    onChange={(v, d) =>
                      updateLayer(selLayer.id, { geom: [selLayer.geom[0], selLayer.geom[1], v, selLayer.geom[3]] }, d)
                    }
                  />
                  <GradSlider
                    label="Hue Tolerance"
                    value={selLayer.geom[3]}
                    min={5}
                    max={120}
                    step={1}
                    neutral={35}
                    fmt={(v) => `±${Math.round(v)}°`}
                    onChange={(v, d) =>
                      updateLayer(selLayer.id, { geom: [selLayer.geom[0], selLayer.geom[1], selLayer.geom[2], v] }, d)
                    }
                  />
                  <GradSlider
                    label="Min Saturation"
                    value={selLayer.satMin}
                    min={0}
                    max={0.8}
                    neutral={0.15}
                    onChange={(v, d) => updateLayer(selLayer.id, { satMin: v }, d)}
                  />
                </>
              )}
            </>
          )}

          {selLayer.type === "ai_matte" && (
            <GradSlider
              label="Expand / Contract"
              value={selLayer.expand}
              min={-0.45}
              max={0.45}
              neutral={0}
              onChange={(v, d) => updateLayer(selLayer.id, { expand: v }, d)}
            />
          )}

          <GradSlider
            label="Mask Feather"
            value={selLayer.feather}
            min={0.02}
            max={1}
            neutral={0.45}
            onChange={(v, d) => updateLayer(selLayer.id, { feather: v }, d)}
          />
          <GradSlider
            label="Mask Opacity"
            value={selLayer.opacity}
            min={0}
            max={1}
            neutral={1}
            fmt={(v) => `${Math.round(v * 100)}%`}
            onChange={(v, d) => updateLayer(selLayer.id, { opacity: v }, d)}
          />

          <div className="border-t border-[#262c3b] pt-2 mt-0.5 flex flex-col gap-1.5">
            <div className="text-[10px] font-bold tracking-wider uppercase text-slate-400">
              Masked Adjustment Layer · {selLayer.name}
            </div>
            <GradSlider
              label="Exposure (EV)"
              value={selLayer.layerGrade.exposure}
              min={-2}
              max={2}
              gradient="linear-gradient(to right, #090b10, #475569, #f8fafc)"
              fmt={(v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)} EV`}
              onChange={(v, d) => updateLayerGrade(selLayer.id, { exposure: v }, d)}
            />
            <GradSlider
              label="Contrast"
              value={selLayer.layerGrade.contrast}
              min={-1}
              max={1}
              gradient="linear-gradient(to right, #64748b, #334155, #f59e0b)"
              onChange={(v, d) => updateLayerGrade(selLayer.id, { contrast: v }, d)}
            />
            <GradSlider
              label="Highlights"
              value={selLayer.layerGrade.highlights}
              min={-1}
              max={1}
              gradient="linear-gradient(to right, #1e2433, #64748b, #f8fafc)"
              onChange={(v, d) => updateLayerGrade(selLayer.id, { highlights: v }, d)}
            />
            <GradSlider
              label="Shadows"
              value={selLayer.layerGrade.shadows}
              min={-1}
              max={1}
              gradient="linear-gradient(to right, #0a0c10, #475569, #cbd5e1)"
              onChange={(v, d) => updateLayerGrade(selLayer.id, { shadows: v }, d)}
            />
            <GradSlider
              label="Temperature"
              value={selLayer.layerGrade.temp}
              min={-1}
              max={1}
              gradient="linear-gradient(to right, #2563eb, #64748b, #f59e0b)"
              onChange={(v, d) => updateLayerGrade(selLayer.id, { temp: v }, d)}
            />
            <GradSlider
              label="Tint"
              value={selLayer.layerGrade.tint}
              min={-1}
              max={1}
              gradient="linear-gradient(to right, #22c55e, #64748b, #d946ef)"
              onChange={(v, d) => updateLayerGrade(selLayer.id, { tint: v }, d)}
            />
            <GradSlider
              label="Dehaze"
              value={selLayer.layerGrade.dehaze}
              min={-1}
              max={1}
              gradient="linear-gradient(to right, #94a3b8, #334155, #0f172a)"
              onChange={(v, d) => updateLayerGrade(selLayer.id, { dehaze: v }, d)}
            />
            <GradSlider
              label="Saturation"
              value={selLayer.layerGrade.saturation}
              min={-1}
              max={1}
              gradient="linear-gradient(to right, #525866, #64748b, #ef4444)"
              onChange={(v, d) => updateLayerGrade(selLayer.id, { saturation: v }, d)}
            />
            <GradSlider
              label="Local Hue Rotate"
              value={selLayer.layerGrade.hueShift}
              min={-180}
              max={180}
              step={1}
              neutral={0}
              gradient={RAINBOW_360}
              fmt={(v) => `${v > 0 ? "+" : ""}${Math.round(v)}°`}
              onChange={(v, d) => updateLayerGrade(selLayer.id, { hueShift: v }, d)}
            />
            <LocalTintControl
              tintWheel={selLayer.layerGrade.tintWheel}
              onChange={(tw, d) => updateLayerGrade(selLayer.id, { tintWheel: tw }, d)}
            />
          </div>
        </div>
      )}
    </div>
  );
};
