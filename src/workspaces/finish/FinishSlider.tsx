import React from "react";

export const HUE_SPECTRUM_GRADIENT =
  "linear-gradient(to right, #ff3b30 0%, #ffd60a 17%, #32d74b 33%, #64d2ff 50%, #0a84ff 67%, #bf5af2 83%, #ff3b30 100%)";

interface FinishSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  display?: string;
  trackGradient?: string;
  showCenterTick?: boolean;
  onChange: (val: number, dragging: boolean) => void;
}

export const FinishSlider: React.FC<FinishSliderProps> = ({
  label,
  value,
  min,
  max,
  step = 0.01,
  defaultValue,
  display,
  trackGradient,
  showCenterTick = min < 0 && max > 0,
  onChange,
}) => {
  const neutral = defaultValue !== undefined ? defaultValue : min < 0 && max > 0 ? 0 : min;
  const pct = Math.max(0, Math.min(100, ((value - min) / Math.max(1e-6, max - min)) * 100));
  const modified = Math.abs(value - neutral) > Math.max(step * 0.4, 0.004);
  const formatted =
    display ??
    (step >= 1
      ? `${Math.round(value)}`
      : `${value > 0 && min < 0 ? "+" : ""}${value.toFixed(2)}`);

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px] gap-2">
        <span className={modified ? "text-slate-100 font-medium" : "text-slate-300"}>{label}</span>
        <span
          className={`font-mono text-[10px] ${modified ? "text-studio-marigold font-semibold" : "text-slate-400"}`}
        >
          {formatted}
        </span>
      </div>
      <div className="relative h-4 flex items-center select-none">
        <div
          className="w-full h-1.5 rounded-full border border-white/10"
          style={{
            background: trackGradient ?? "linear-gradient(to right, #232734, #3d4458)",
          }}
        />
        {showCenterTick && (
          <div
            style={{ left: `${((0 - min) / (max - min)) * 100}%` }}
            className="pointer-events-none absolute top-1/2 -translate-y-1/2 w-[1.5px] h-2.5 bg-white/45"
          />
        )}
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onDoubleClick={() => onChange(neutral, false)}
          onChange={(e) => onChange(Number(e.target.value), true)}
          onPointerUp={(e) => onChange(Number((e.target as HTMLInputElement).value), false)}
          onKeyUp={(e) => onChange(Number((e.target as HTMLInputElement).value), false)}
          title={`${label} — Double-click to reset`}
          className="absolute inset-0 w-full opacity-0 cursor-pointer"
        />
        <div
          style={{ left: `${pct}%` }}
          className={`pointer-events-none absolute -translate-x-1/2 w-3 h-3 rounded-full border border-black shadow ${
            modified ? "bg-studio-marigold" : "bg-white"
          }`}
        />
      </div>
    </div>
  );
};

interface FinishToggleProps {
  label: string;
  checked: boolean;
  badge?: string;
  onChange: (next: boolean) => void;
}

export const FinishToggle: React.FC<FinishToggleProps> = ({ label, checked, badge, onChange }) => (
  <button
    type="button"
    onClick={() => onChange(!checked)}
    className="flex items-center justify-between w-full text-left group"
  >
    <span className="flex items-center gap-2">
      <span className={`text-[11px] font-semibold ${checked ? "text-white" : "text-slate-400 group-hover:text-slate-200"}`}>
        {label}
      </span>
      {badge && (
        <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-studio-bg border border-studio-border text-slate-400">
          {badge}
        </span>
      )}
    </span>
    <span
      className={`w-8 h-4 rounded-full transition-colors flex items-center px-0.5 ${
        checked ? "bg-studio-marigold" : "bg-slate-700"
      }`}
    >
      <span
        className={`w-3 h-3 rounded-full bg-black transition-transform ${
          checked ? "translate-x-4" : "translate-x-0"
        }`}
      />
    </span>
  </button>
);
