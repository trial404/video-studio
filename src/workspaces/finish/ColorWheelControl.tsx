import React, { useRef } from "react";
import { RotateCcw } from "lucide-react";
import type { ColorWheelValue } from "@shared/schema";

interface ColorWheelControlProps {
  label: string;
  value: ColorWheelValue;
  onChange: (next: ColorWheelValue, isDragging: boolean) => void;
  size?: number;
}

function hueFromXY(x: number, y: number): number {
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

export const ColorWheelControl: React.FC<ColorWheelControlProps> = ({
  label,
  value,
  onChange,
  size = 112,
}) => {
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const mag = Math.min(1, Math.hypot(value.x, value.y));
  const hueDeg = mag > 0.01 ? hueFromXY(value.x, value.y) : 35;
  const activeHueColor = `hsl(${Math.round(hueDeg)}, 92%, 58%)`;
  const isModified = mag > 0.005 || Math.abs(value.luma) > 0.005;

  const updateFromPointer = (clientX: number, clientY: number, isDragging: boolean) => {
    const el = wheelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const radius = rect.width / 2;
    const cx = rect.left + radius;
    const cy = rect.top + radius;
    let nx = (clientX - cx) / radius;
    let ny = (clientY - cy) / radius;
    const d = Math.hypot(nx, ny);
    if (d > 1) {
      nx /= d;
      ny /= d;
    }
    onChange(
      {
        ...value,
        x: Math.round(nx * 1000) / 1000,
        y: Math.round(ny * 1000) / 1000,
      },
      isDragging
    );
  };

  const setMagnitude = (nextMag: number, isDragging: boolean) => {
    const clamped = Math.max(0, Math.min(1, nextMag));
    const rad = (hueDeg * Math.PI) / 180;
    onChange(
      {
        ...value,
        x: Math.round(Math.cos(rad) * clamped * 1000) / 1000,
        y: Math.round(Math.sin(rad) * clamped * 1000) / 1000,
      },
      isDragging
    );
  };

  const puckLeftPct = 50 + value.x * 42;
  const puckTopPct = 50 + value.y * 42;
  const ringRad = (hueDeg * Math.PI) / 180;
  const tickX1 = 50 + Math.cos(ringRad) * 46;
  const tickY1 = 50 + Math.sin(ringRad) * 46;
  const tickX2 = 50 + Math.cos(ringRad) * 53;
  const tickY2 = 50 + Math.sin(ringRad) * 53;

  return (
    <div className="bg-[#16181F] border border-studio-border rounded-lg p-3 flex flex-col items-center gap-2.5">
      <div className="w-full flex items-center justify-between gap-1">
        <span className="text-[11px] font-semibold text-slate-200">{label}</span>
        <div className="flex items-center gap-1.5">
          <span className="text-[9px] font-mono text-slate-500">
            {mag > 0.01 ? `${Math.round(hueDeg)}° · ${Math.round(mag * 100)}%` : "Neutral"}
          </span>
          <button
            type="button"
            onClick={() => onChange({ x: 0, y: 0, luma: 0 }, false)}
            disabled={!isModified}
            title={`Reset ${label}`}
            className="p-0.5 rounded text-slate-400 hover:text-studio-marigold disabled:opacity-25"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Lightroom / Capture One Style Ring Wheel */}
      <div className="relative flex items-center justify-center">
        <div
          ref={wheelRef}
          onPointerDown={(e) => {
            e.preventDefault();
            draggingRef.current = true;
            (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
            updateFromPointer(e.clientX, e.clientY, true);
          }}
          onPointerMove={(e) => {
            if (!draggingRef.current) return;
            updateFromPointer(e.clientX, e.clientY, true);
          }}
          onPointerUp={(e) => {
            if (!draggingRef.current) return;
            draggingRef.current = false;
            try {
              (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
            } catch {
              // ignore
            }
            updateFromPointer(e.clientX, e.clientY, false);
          }}
          onDoubleClick={() => onChange({ ...value, x: 0, y: 0 }, false)}
          title="Drag inside wheel to pick hue & intensity · Double-click to reset"
          style={{
            width: size,
            height: size,
            padding: 3.5,
            backgroundImage:
              "conic-gradient(from 90deg, #ff453a 0deg, #ffd60a 60deg, #32d74b 120deg, #64d2ff 180deg, #0a84ff 240deg, #bf5af2 300deg, #ff453a 360deg)",
          }}
          className="relative rounded-full cursor-crosshair select-none touch-none shadow-[0_0_16px_rgba(0,0,0,0.65)]"
        >
          {/* Dark interior disk matching Lightroom/Capture One */}
          <div
            className="relative w-full h-full rounded-full bg-[#1C1E26] border border-black/60"
            style={{
              backgroundImage:
                mag > 0.01
                  ? `radial-gradient(circle at ${puckLeftPct}% ${puckTopPct}%, hsla(${Math.round(hueDeg)}, 90%, 55%, ${Math.min(0.24, mag * 0.28)}), transparent 68%)`
                  : undefined,
            }}
          >
            {/* Subtle center dot */}
            <div className="pointer-events-none absolute left-1/2 top-1/2 w-1.5 h-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/45" />

            {/* Outer ring hue tick when active */}
            {mag > 0.01 && (
              <svg
                className="pointer-events-none absolute -inset-1.5 w-[calc(100%+12px)] h-[calc(100%+12px)]"
                viewBox="0 0 100 100"
              >
                <line
                  x1={tickX1}
                  y1={tickY1}
                  x2={tickX2}
                  y2={tickY2}
                  stroke={activeHueColor}
                  strokeWidth="2.8"
                  strokeLinecap="round"
                />
              </svg>
            )}

            {/* Hollow Lightroom-style circle puck */}
            <div
              style={{
                left: `${puckLeftPct}%`,
                top: `${puckTopPct}%`,
                borderColor: mag > 0.01 ? activeHueColor : "rgba(255,255,255,0.75)",
              }}
              className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full border-2 bg-[#1C1E26]/65 shadow-[0_0_8px_rgba(0,0,0,0.9)]"
            />
          </div>
        </div>
      </div>

      {/* Paired Saturation (Strength) + Luminance Gradient Sliders */}
      <div className="w-full space-y-2 pt-0.5">
        {/* Strength / Saturation Bar */}
        <div className="space-y-0.5">
          <div className="flex items-center justify-between text-[9px] font-mono text-slate-400">
            <span>Strength</span>
            <span className={mag > 0.01 ? "text-slate-100" : ""}>{Math.round(mag * 100)}%</span>
          </div>
          <div className="relative h-3.5 flex items-center">
            <div
              className="w-full h-1.5 rounded-full border border-white/10"
              style={{
                background: `linear-gradient(to right, #3a3f4b, ${activeHueColor})`,
              }}
            />
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={mag}
              onDoubleClick={() => onChange({ ...value, x: 0, y: 0 }, false)}
              onChange={(e) => setMagnitude(Number(e.target.value), true)}
              onPointerUp={(e) => setMagnitude(Number((e.target as HTMLInputElement).value), false)}
              onKeyUp={(e) => setMagnitude(Number((e.target as HTMLInputElement).value), false)}
              className="absolute inset-0 w-full opacity-0 cursor-pointer"
            />
            <div
              style={{ left: `${mag * 100}%` }}
              className="pointer-events-none absolute -translate-x-1/2 w-3 h-3 rounded-full bg-white border border-black shadow"
            />
          </div>
        </div>

        {/* Luminance Bar (Dark -> Bright) */}
        <div className="space-y-0.5">
          <div className="flex items-center justify-between text-[9px] font-mono text-slate-400">
            <span>Luminance</span>
            <span className={Math.abs(value.luma) > 0.005 ? "text-studio-marigold" : ""}>
              {value.luma >= 0 ? "+" : ""}
              {Math.round(value.luma * 100)}
            </span>
          </div>
          <div className="relative h-3.5 flex items-center">
            <div
              className="w-full h-1.5 rounded-full border border-white/10"
              style={{
                background: "linear-gradient(to right, #111318, #7b808e 50%, #f1f5f9)",
              }}
            />
            <input
              type="range"
              min={-1}
              max={1}
              step={0.01}
              value={value.luma}
              onDoubleClick={() => onChange({ ...value, luma: 0 }, false)}
              onChange={(e) => onChange({ ...value, luma: Number(e.target.value) }, true)}
              onPointerUp={(e) => onChange({ ...value, luma: Number((e.target as HTMLInputElement).value) }, false)}
              onKeyUp={(e) => onChange({ ...value, luma: Number((e.target as HTMLInputElement).value) }, false)}
              className="absolute inset-0 w-full opacity-0 cursor-pointer"
            />
            <div
              style={{ left: `${((value.luma + 1) / 2) * 100}%` }}
              className="pointer-events-none absolute -translate-x-1/2 w-3 h-3 rounded-full bg-white border border-black shadow"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
