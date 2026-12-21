import React, { useEffect, useRef, useState } from "react";
import type { WgpuGradeParams } from "@shared/schema";
import { GradSlider } from "./FinishControls";
import { hexToHueSat, hslToHex, polarToWheelRgb, RAINBOW_360, wheelRgbToXY } from "./wgpuMath";

type WheelKey = keyof WgpuGradeParams["wheels"];
type WheelTab = "master" | "3way" | "shadow" | "midtone" | "highlight";

interface SingleRingWheelProps {
  title: string;
  value: [number, number, number, number];
  size: number;
  onChange: (next: [number, number, number, number], dragging: boolean) => void;
}

/** Exact Effects Lab Capture One / DxO Ring Color Wheel with outer Hue knob, inner puck, #HEX input, Hue Dial, Intensity, and Luma. */
export const SingleRingWheel: React.FC<SingleRingWheelProps> = ({ title, value, size, onChange }) => {
  const ringRef = useRef<HTMLDivElement | null>(null);
  const dragModeRef = useRef<"ring" | "inner" | null>(null);
  const [storedDeg, setStoredDeg] = useState(35);

  const { x, y } = wheelRgbToXY(value);
  const mag = Math.min(1, Math.hypot(x, y));
  const activeDeg = mag > 0.01 ? (((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360 : storedDeg;

  useEffect(() => {
    if (mag > 0.01) {
      setStoredDeg((((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360);
    }
  }, [mag, x, y]);

  const curHex = mag > 0.01 ? hslToHex(activeDeg, mag, 0.52) : "#808080";
  const [hexDraft, setHexDraft] = useState(curHex);
  const [hexFocused, setHexFocused] = useState(false);

  useEffect(() => {
    if (!hexFocused) setHexDraft(curHex);
  }, [curHex, hexFocused]);

  const setPolar = (deg: number, nextMag: number, dragging: boolean) => {
    const norm = ((deg % 360) + 360) % 360;
    setStoredDeg(norm);
    const [r, g, b] = polarToWheelRgb(norm, nextMag);
    onChange([r, g, b, value[3] ?? 0], dragging);
  };

  const handlePointer = (clientX: number, clientY: number, dragging: boolean) => {
    const ring = ringRef.current;
    if (!ring) return;
    const rect = ring.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width - 0.5) * 2;
    const py = -(((clientY - rect.top) / rect.height - 0.5) * 2);
    const len = Math.hypot(px, py);
    const deg = ((Math.atan2(py, px) * 180) / Math.PI + 360) % 360;
    if (dragModeRef.current === "ring") {
      setPolar(deg, mag > 0.01 ? mag : 0.25, dragging);
    } else {
      setPolar(deg, Math.min(1, len), dragging);
    }
  };

  const rad = (activeDeg * Math.PI) / 180;
  const leftPct = 50 + x * 42;
  const topPct = 50 - y * 42;
  const hueColor = `hsl(${Math.round(activeDeg)}, 92%, 58%)`;
  const knobLeftPct = 50 + Math.cos(rad) * 48.5;
  const knobTopPct = 50 - Math.sin(rad) * 48.5;

  return (
    <div className="bg-[#141720] border border-[#262c3b] rounded-lg p-2.5 flex flex-col items-center gap-2">
      <div className="w-full flex items-center justify-between text-[11px]">
        <strong className="text-slate-100">{title}</strong>
        <span className="font-mono text-[10px] text-slate-400">
          {mag > 0.01 ? `${Math.round(activeDeg)}° · ${Math.round(mag * 100)}%` : "Neutral"}
        </span>
      </div>

      {/* Counter-clockwise rainbow ring matching polarToWheelRgb */}
      <div
        ref={ringRef}
        title="Drag inside for Hue+Intensity · Drag outer rainbow ring to rotate ONLY Hue · Double-click to reset"
        style={{
          width: size,
          height: size,
          padding: 3.5,
          backgroundImage:
            "conic-gradient(from 90deg, #ff453a 0deg, #bf5af2 60deg, #0a84ff 120deg, #64d2ff 180deg, #32d74b 240deg, #ffd60a 300deg, #ff453a 360deg)",
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
          const py = -(((e.clientY - rect.top) / rect.height - 0.5) * 2);
          dragModeRef.current = Math.hypot(px, py) >= 0.78 ? "ring" : "inner";
          e.currentTarget.setPointerCapture(e.pointerId);
          handlePointer(e.clientX, e.clientY, true);
        }}
        onPointerMove={(e) => {
          if (!dragModeRef.current) return;
          handlePointer(e.clientX, e.clientY, true);
        }}
        onPointerUp={(e) => {
          if (!dragModeRef.current) return;
          handlePointer(e.clientX, e.clientY, false);
          dragModeRef.current = null;
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }}
        onDoubleClick={() => onChange([0, 0, 0, value[3] ?? 0], false)}
        className="relative rounded-full cursor-crosshair select-none touch-none shadow-[0_0_16px_rgba(0,0,0,0.65)]"
      >
        <div
          className="relative w-full h-full rounded-full bg-[#1c1e26] border border-black/65"
          style={{
            backgroundImage:
              mag > 0.01
                ? `radial-gradient(circle at ${leftPct}% ${topPct}%, hsla(${Math.round(activeDeg)}, 90%, 55%, ${Math.min(0.28, mag * 0.34)}), transparent 68%)`
                : "none",
          }}
        >
          <div className="pointer-events-none absolute left-1/2 top-1/2 w-[5px] h-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/45" />
          <div
            style={{
              left: `${leftPct}%`,
              top: `${topPct}%`,
              borderColor: mag > 0.01 ? hueColor : "#ffffff",
            }}
            className="pointer-events-none absolute w-3 h-3 rounded-full border-2 bg-[#12141c]/85 -translate-x-1/2 -translate-y-1/2 shadow-[0_0_6px_rgba(0,0,0,0.9)]"
          />
        </div>
        {/* Outer Ring Hue Handle Knob */}
        <div
          style={{
            left: `${knobLeftPct}%`,
            top: `${knobTopPct}%`,
            background: hueColor,
          }}
          className="pointer-events-none absolute w-[11px] h-[11px] rounded-full border-2 border-white -translate-x-1/2 -translate-y-1/2 shadow-[0_0_6px_rgba(0,0,0,0.95)]"
        />
      </div>

      {/* Swatch + Editable #HEX */}
      <div className="w-full flex items-center gap-1.5">
        <input
          type="color"
          value={curHex}
          onChange={(e) => {
            const parsed = hexToHueSat(e.target.value);
            if (parsed) setPolar(parsed.deg, parsed.mag, false);
          }}
          className="w-[22px] h-[22px] p-0 border border-[#262c3b] rounded bg-transparent cursor-pointer shrink-0"
        />
        <input
          type="text"
          value={hexDraft}
          placeholder="#808080"
          onFocus={() => setHexFocused(true)}
          onBlur={() => {
            setHexFocused(false);
            const parsed = hexToHueSat(hexDraft);
            if (parsed) setPolar(parsed.deg, parsed.mag, false);
            else setHexDraft(curHex);
          }}
          onChange={(e) => setHexDraft(e.target.value.toUpperCase())}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const parsed = hexToHueSat(hexDraft);
              if (parsed) setPolar(parsed.deg, parsed.mag, false);
              (e.target as HTMLInputElement).blur();
            }
          }}
          className="flex-1 min-w-0 bg-[#0c0e13] text-slate-100 border border-[#262c3b] focus:border-amber-400 focus:outline-none rounded px-1.5 py-0.5 font-mono text-[11px] uppercase"
        />
      </div>

      <GradSlider
        label="Hue Dial (°)"
        value={Math.round(activeDeg)}
        min={0}
        max={360}
        step={1}
        neutral={0}
        gradient={RAINBOW_360}
        fmt={(v) => `${Math.round(v)}°`}
        onChange={(nextDeg, d) => setPolar(nextDeg, mag > 0.01 ? mag : 0.22, d)}
      />

      <GradSlider
        label="Intensity"
        value={mag}
        min={0}
        max={1}
        step={0.01}
        neutral={0}
        gradient={`linear-gradient(to right, #2b303c, ${hueColor})`}
        fmt={(v) => `${Math.round(v * 100)}%`}
        onChange={(nextMag, d) => setPolar(activeDeg, nextMag, d)}
      />

      <GradSlider
        label="Luma"
        value={value[3] ?? 0}
        min={-1}
        max={1}
        step={0.01}
        neutral={0}
        gradient="linear-gradient(to right, #0a0c10, #64748b, #f8fafc)"
        onChange={(nextLuma, d) => onChange([value[0] ?? 0, value[1] ?? 0, value[2] ?? 0, nextLuma], d)}
      />
    </div>
  );
};

interface ColorWheelsSectionProps {
  wheels: WgpuGradeParams["wheels"];
  onChange: (next: WgpuGradeParams["wheels"], dragging: boolean) => void;
}

export const ColorWheelsSection: React.FC<ColorWheelsSectionProps> = ({ wheels, onChange }) => {
  const [wheelTab, setWheelTab] = useState<WheelTab>("3way");

  const setWheel = (key: WheelKey, val: [number, number, number, number], dragging: boolean) => {
    onChange({ ...wheels, [key]: val }, dragging);
  };

  const singleLabels: Record<WheelKey, string> = {
    master: "Master Balance",
    shadow: "Shadows",
    midtone: "Midtones",
    highlight: "Highlights",
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-[3px] bg-[#0c0e13] p-[3px] rounded-[7px] border border-[#262c3b]">
        {(
          [
            ["master", "Master"],
            ["3way", "3-Way"],
            ["shadow", "Shadow"],
            ["midtone", "Midtone"],
            ["highlight", "Highlight"],
          ] as Array<[WheelTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setWheelTab(id)}
            className={`flex-1 py-1 px-1 rounded-[5px] text-[11px] font-semibold transition-colors ${
              wheelTab === id ? "bg-[#262c3b] text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {wheelTab === "3way" ? (
        <div className="grid grid-cols-2 gap-2">
          <div className="col-span-2">
            <SingleRingWheel
              title="Midtone"
              value={wheels.midtone}
              size={112}
              onChange={(v, d) => setWheel("midtone", v, d)}
            />
          </div>
          <SingleRingWheel
            title="Shadow"
            value={wheels.shadow}
            size={96}
            onChange={(v, d) => setWheel("shadow", v, d)}
          />
          <SingleRingWheel
            title="Highlight"
            value={wheels.highlight}
            size={96}
            onChange={(v, d) => setWheel("highlight", v, d)}
          />
        </div>
      ) : (
        <SingleRingWheel
          title={singleLabels[wheelTab]}
          value={wheels[wheelTab]}
          size={148}
          onChange={(v, d) => setWheel(wheelTab, v, d)}
        />
      )}
    </div>
  );
};
