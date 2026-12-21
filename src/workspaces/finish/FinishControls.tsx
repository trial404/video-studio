import React, { useEffect, useState } from "react";
import { hexToHueSat, hslToHex, RAINBOW_360 } from "./wgpuMath";

interface GradSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  neutral?: number;
  gradient?: string;
  fmt?: (v: number) => string;
  onChange: (val: number, dragging: boolean) => void;
}

/** Exact Effects Lab gradient slider: center tick, amber modified label, white dark-bordered thumb, double-click reset. */
export const GradSlider: React.FC<GradSliderProps> = ({
  label,
  value,
  min,
  max,
  step = 0.01,
  neutral,
  gradient,
  fmt,
  onChange,
}) => {
  const defVal = neutral !== undefined ? neutral : min < 0 && max > 0 ? 0 : min;
  const pct = Math.max(0, Math.min(100, ((value - min) / Math.max(1e-6, max - min)) * 100));
  const modified = Math.abs(value - defVal) > Math.max(step * 0.4, 0.004);
  const formatted = fmt
    ? fmt(value)
    : min < 0 && value > 0
      ? `+${value.toFixed(2)}`
      : step >= 1
        ? `${Math.round(value)}`
        : value.toFixed(2);

  return (
    <div className="flex flex-col gap-[3px] w-full">
      <div className="flex items-center justify-between text-[11px] gap-2">
        <span className={modified ? "text-amber-400 font-semibold" : "text-slate-400"}>{label}</span>
        <span className="font-mono text-[11px] text-slate-200">{formatted}</span>
      </div>
      <div className="relative h-4 flex items-center select-none">
        <div
          className="relative w-full h-[6px] rounded-full border border-white/15 overflow-hidden"
          style={{ background: gradient ?? "linear-gradient(to right, #232836, #4b556b)" }}
        >
          {min < 0 && max > 0 && (
            <div
              style={{ left: `${((0 - min) / (max - min)) * 100}%` }}
              className="pointer-events-none absolute top-0 bottom-0 w-px bg-white/50"
            />
          )}
        </div>
        <div
          style={{ left: `${pct}%` }}
          className="pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white border-2 border-[#111] shadow-[0_1px_4px_rgba(0,0,0,0.75)]"
        />
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          title={`${label} — Double-click to reset`}
          onDoubleClick={() => onChange(defVal, false)}
          onChange={(e) => onChange(Number(e.target.value), true)}
          onPointerUp={(e) => onChange(Number((e.target as HTMLInputElement).value), false)}
          onKeyUp={(e) => onChange(Number((e.target as HTMLInputElement).value), false)}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer m-0"
        />
      </div>
    </div>
  );
};

export interface ColorChipPreset {
  label: string;
  hue: number;
  sat?: number;
}

interface HueHexControlProps {
  label: string;
  hue: number;
  sat?: number;
  defaultHue?: number;
  chips?: ColorChipPreset[];
  onChangeHue: (hue: number, dragging: boolean, sat?: number) => void;
}

/** Exact Effects Lab Hue + #HEX swatch/input + rainbow slider + optional 1-click color chips. */
export const HueHexControl: React.FC<HueHexControlProps> = ({
  label,
  hue,
  sat = 0.92,
  defaultHue = 10,
  chips,
  onChangeHue,
}) => {
  const normH = ((hue % 360) + 360) % 360;
  const computedHex = hslToHex(normH, sat, 0.54);
  const [hexDraft, setHexDraft] = useState(computedHex);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setHexDraft(computedHex);
  }, [computedHex, focused]);

  const commitHex = (raw: string) => {
    const parsed = hexToHueSat(raw);
    if (!parsed) {
      setHexDraft(computedHex);
      return;
    }
    onChangeHue(Math.round(parsed.deg), false, Math.max(0.05, Number(parsed.mag.toFixed(2))));
  };

  return (
    <div className="flex flex-col gap-1.5 bg-[#0c0e13]/50 border border-white/[0.07] rounded-md p-2">
      <div className="flex items-center gap-2">
        <span className="text-[11px] text-slate-400 whitespace-nowrap">{label}</span>
        <input
          type="color"
          value={computedHex}
          onChange={(e) => {
            const parsed = hexToHueSat(e.target.value);
            if (parsed) {
              onChangeHue(Math.round(parsed.deg), false, Math.max(0.05, Number(parsed.mag.toFixed(2))));
            }
          }}
          className="w-[22px] h-[22px] p-0 border border-studio-border rounded bg-transparent cursor-pointer shrink-0"
        />
        <input
          type="text"
          value={hexDraft}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            commitHex(hexDraft);
          }}
          onChange={(e) => setHexDraft(e.target.value.toUpperCase())}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              commitHex(hexDraft);
              (e.target as HTMLInputElement).blur();
            }
          }}
          className="flex-1 min-w-0 bg-[#0c0e13] text-slate-100 border border-studio-border focus:border-amber-400 focus:outline-none rounded px-2 py-0.5 font-mono text-[11px] uppercase"
        />
      </div>

      <GradSlider
        label={`${label} Hue`}
        value={Math.round(normH)}
        min={0}
        max={360}
        step={1}
        neutral={defaultHue}
        gradient={RAINBOW_360}
        fmt={(v) => `${Math.round(v)}°`}
        onChange={(v, d) => onChangeHue(v, d)}
      />

      {chips && chips.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-0.5">
          {chips.map((ch) => (
            <button
              key={ch.label}
              type="button"
              onClick={() => onChangeHue(ch.hue, false, ch.sat)}
              className="inline-flex items-center gap-1.5 bg-[#0c0e13] hover:border-amber-400 text-slate-200 border border-studio-border rounded-full px-2 py-0.5 text-[10px]"
            >
              <span
                className="w-[7px] h-[7px] rounded-full shrink-0"
                style={{ background: hslToHex(ch.hue, ch.sat ?? 0.92, 0.54) }}
              />
              {ch.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

interface CollapsibleModuleProps {
  title: string;
  scopeBadge?: "CLIP" | "GLOBAL";
  collapsed: boolean;
  onToggleCollapse: () => void;
  enabled?: boolean;
  onToggleEnabled?: (next: boolean) => void;
  onReset: () => void;
  children: React.ReactNode;
}

/** Exact Effects Lab collapsible `.mod` rack card with `CLIP` / `GLOBAL` scope badge. */
export const CollapsibleModule: React.FC<CollapsibleModuleProps> = ({
  title,
  scopeBadge,
  collapsed,
  onToggleCollapse,
  enabled,
  onToggleEnabled,
  onReset,
  children,
}) => (
  <div className="shrink-0 bg-[#191d28] border border-[#262c3b] rounded-[9px]">
    <div
      onClick={onToggleCollapse}
      className="flex items-center justify-between px-2.5 py-2 bg-white/[0.025] border-b border-[#262c3b] cursor-pointer select-none rounded-t-[9px]"
    >
      <div className="flex items-center gap-2 font-semibold text-[12px] text-slate-100 min-w-0">
        <span className="text-[10px] text-slate-400 w-3 text-center">{collapsed ? "▸" : "▾"}</span>
        {onToggleEnabled && (
          <input
            type="checkbox"
            checked={Boolean(enabled)}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onToggleEnabled(e.target.checked)}
            className="accent-amber-400 cursor-pointer"
          />
        )}
        <span className="truncate">{title}</span>
        {scopeBadge && (
          <span
            className={`text-[9px] font-mono uppercase px-1.5 py-0.5 rounded border shrink-0 ${
              scopeBadge === "GLOBAL"
                ? "bg-sky-500/15 border-sky-400/40 text-sky-300"
                : "bg-amber-500/10 border-amber-400/30 text-amber-300"
            }`}
          >
            {scopeBadge}
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onReset();
        }}
        className="text-[11px] text-slate-400 hover:text-amber-400 px-1.5 py-0.5 rounded hover:bg-white/[0.04] shrink-0"
      >
        Reset
      </button>
    </div>
    {!collapsed && <div className="p-2.5 flex flex-col gap-2.5">{children}</div>}
  </div>
);
