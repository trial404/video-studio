import React, { useEffect, useRef, useState } from "react";
import type { WgpuGradeParams, WgpuRemapSlot } from "@shared/schema";
import { GradSlider, HueHexControl } from "./FinishControls";
import {
  createRemapSlot,
  hueGradientCss,
  hueShortName,
  MAX_REMAP_SLOTS,
  satGradientCss,
} from "./wgpuMath";

export type EyedropperMode = null | "new" | "repick";

interface PieSliceRemapPanelProps {
  grade: WgpuGradeParams;
  activeSlotIndex: number;
  eyedropperMode: EyedropperMode;
  onSelectSlot: (idx: number) => void;
  onSetEyedropperMode: (mode: EyedropperMode) => void;
  onChange: (next: WgpuGradeParams, dragging: boolean) => void;
}

const HSL_BANDS: Array<[keyof WgpuGradeParams["hsl"], string, number, string]> = [
  ["red", "Red", 0, "#ff453a"],
  ["orange", "Orange", 30, "#ff9f0a"],
  ["yellow", "Yellow", 60, "#ffd60a"],
  ["green", "Green", 120, "#32d74b"],
  ["blue", "Blue / Cyan", 215, "#32ade6"],
  ["purple", "Purple / Mag", 290, "#bf5af2"],
];

const DEFAULT_MANUAL_HUES = [82, 210, 15, 320, 48, 165, 275, 0, 130, 195];
const normDeg = (d: number) => ((d % 360) + 360) % 360;
const deg2rad = (d: number) => (d * Math.PI) / 180;

/** Interactive 160x160 HiDPI Circular Hue Pie-Slice Wheel (exact 1:1 port from Effects Lab). */
const PieWheelCanvas: React.FC<{
  slot: WgpuRemapSlot;
  onUpdate: (patch: Partial<WgpuRemapSlot>, dragging: boolean) => void;
}> = ({ slot, onUpdate }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragHandleRef = useRef<"center" | "edge" | null>(null);
  const slotRef = useRef(slot);
  slotRef.current = slot;

  const SIZE = 160;
  const cx = SIZE / 2;
  const cy = SIZE / 2;
  const outerR = 72;
  const innerR = 46;
  const handleR = (outerR + innerR) / 2;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== SIZE * dpr || canvas.height !== SIZE * dpr) {
      canvas.width = SIZE * dpr;
      canvas.height = SIZE * dpr;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, SIZE, SIZE);

    // 1. Full 360° chromatic hue ring
    for (let a = 0; a < 360; a += 2) {
      const a0 = deg2rad(a - 0.6);
      const a1 = deg2rad(a + 2.6);
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, a0, a1);
      ctx.arc(cx, cy, innerR, a1, a0, true);
      ctx.closePath();
      ctx.fillStyle = `hsl(${a}, 85%, ${slot.enabled ? 50 : 34}%)`;
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(cx, cy, outerR + 0.5, 0, Math.PI * 2);
    ctx.arc(cx, cy, innerR - 0.5, 0, Math.PI * 2, true);
    ctx.fillStyle = slot.enabled ? "rgba(10, 12, 18, 0.44)" : "rgba(10, 12, 18, 0.58)";
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, innerR - 1, 0, Math.PI * 2);
    ctx.fillStyle = "#141720";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    ctx.stroke();

    const cDeg = normDeg(slot.center);
    const tDeg = normDeg(slot.targetHue);
    const hw = Math.max(5, Math.min(120, slot.halfWidth));
    const ft = Math.max(0, Math.min(60, slot.feather));

    // 2. Feather Wings
    if (ft > 0.5) {
      const drawWing = (startD: number, endD: number) => {
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, outerR, deg2rad(startD), deg2rad(endD));
        ctx.closePath();
        ctx.fillStyle = `hsla(${Math.round(cDeg)}, 92%, 58%, ${slot.enabled ? 0.16 : 0.08})`;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, deg2rad(startD), deg2rad(endD));
        ctx.arc(cx, cy, innerR, deg2rad(endD), deg2rad(startD), true);
        ctx.closePath();
        ctx.fillStyle = `hsla(${Math.round(cDeg)}, 92%, 58%, ${slot.enabled ? 0.25 : 0.12})`;
        ctx.fill();
      };
      drawWing(cDeg - hw - ft, cDeg - hw);
      drawWing(cDeg + hw, cDeg + hw + ft);
    }

    // 3. Main Capture Pie-Slice Wedge
    const wStart = deg2rad(cDeg - hw);
    const wEnd = deg2rad(cDeg + hw);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, outerR, wStart, wEnd);
    ctx.closePath();
    ctx.fillStyle = `hsla(${Math.round(cDeg)}, 95%, 56%, ${slot.enabled ? 0.34 : 0.18})`;
    ctx.fill();
    ctx.strokeStyle = slot.enabled ? "#ffffff" : "rgba(255,255,255,0.45)";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, outerR - 1, wStart, wEnd);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Target Color pointer inside center disc when target differs from capture center
    const diffDeg = Math.abs(((tDeg - cDeg + 540) % 360) - 180);
    if (diffDeg >= 1) {
      const dstRad = deg2rad(tDeg);
      const tx = cx + Math.cos(dstRad) * (innerR - 9);
      const ty = cy + Math.sin(dstRad) * (innerR - 9);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(tx, ty);
      ctx.strokeStyle = `hsl(${Math.round(tDeg)}, 95%, 60%)`;
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(tx, ty, 4.8, 0, Math.PI * 2);
      ctx.fillStyle = `hsl(${Math.round(tDeg)}, 95%, 58%)`;
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.3;
      ctx.stroke();
    }

    ctx.fillStyle = "#e8ecf4";
    ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`${Math.round(cDeg)}°`, cx, cy - 5);
    ctx.fillStyle = "#8b95a8";
    ctx.font = "500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(`±${Math.round(hw)}°`, cx, cy + 8);

    // 4. Three draggable handles on ring
    const drawHandle = (angleDeg: number, radiusPx: number, fillCss: string, isMain: boolean) => {
      const rad = deg2rad(angleDeg);
      const hx = cx + Math.cos(rad) * handleR;
      const hy = cy + Math.sin(rad) * handleR;
      ctx.beginPath();
      ctx.arc(hx, hy, radiusPx, 0, Math.PI * 2);
      ctx.fillStyle = fillCss;
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = isMain ? 2.2 : 1.8;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hx, hy, radiusPx + 1.2, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(0,0,0,0.65)";
      ctx.lineWidth = 1;
      ctx.stroke();
    };
    drawHandle(cDeg - hw, 5.2, "#1e293b", false);
    drawHandle(cDeg + hw, 5.2, "#1e293b", false);
    drawHandle(cDeg, 7.2, `hsl(${Math.round(cDeg)}, 95%, 55%)`, true);
    ctx.restore();
  }, [slot]);

  const ptOnCanvas = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * SIZE,
      y: ((e.clientY - r.top) / r.height) * SIZE,
    };
  };

  const handlePos = (angleDeg: number) => {
    const rad = deg2rad(angleDeg);
    return { x: cx + Math.cos(rad) * handleR, y: cy + Math.sin(rad) * handleR };
  };

  const applyDrag = (e: React.PointerEvent<HTMLCanvasElement>, dragging: boolean) => {
    const s = slotRef.current;
    const p = ptOnCanvas(e);
    const deg = normDeg((Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI);
    if (dragHandleRef.current === "center") {
      const wasNeutral = Math.abs(((s.targetHue - s.center + 540) % 360) - 180) < 1;
      const nextCenter = Math.round(deg) % 360;
      onUpdate(
        { enabled: true, center: nextCenter, ...(wasNeutral ? { targetHue: nextCenter } : {}) },
        dragging
      );
    } else if (dragHandleRef.current === "edge") {
      const diff = Math.abs(((deg - s.center + 540) % 360) - 180);
      onUpdate({ enabled: true, halfWidth: Math.round(Math.max(5, Math.min(120, diff))) }, dragging);
    }
  };

  return (
    <canvas
      ref={canvasRef}
      style={{ width: SIZE, height: SIZE }}
      title="Drag center dot to rotate capture Hue · Drag either side dot to widen/narrow the Pie-Slice wedge"
      onPointerDown={(e) => {
        e.preventDefault();
        const s = slotRef.current;
        const p = ptOnCanvas(e);
        const hc = handlePos(s.center);
        const hl = handlePos(s.center - s.halfWidth);
        const hr = handlePos(s.center + s.halfWidth);
        const dc = Math.hypot(p.x - hc.x, p.y - hc.y);
        const dEdge = Math.min(Math.hypot(p.x - hl.x, p.y - hl.y), Math.hypot(p.x - hr.x, p.y - hr.y));
        if (dEdge <= 16 && dEdge < dc) dragHandleRef.current = "edge";
        else if (dc <= 17) dragHandleRef.current = "center";
        else {
          const deg = normDeg((Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI);
          const diff = Math.abs(((deg - s.center + 540) % 360) - 180);
          dragHandleRef.current = Math.abs(diff - s.halfWidth) < 10 ? "edge" : "center";
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        applyDrag(e, true);
      }}
      onPointerMove={(e) => {
        if (dragHandleRef.current) applyDrag(e, true);
      }}
      onPointerUp={(e) => {
        if (!dragHandleRef.current) return;
        applyDrag(e, false);
        dragHandleRef.current = null;
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }}
      className="shrink-0 cursor-crosshair touch-none block"
    />
  );
};

export const PieSliceRemapPanel: React.FC<PieSliceRemapPanelProps> = ({
  grade,
  activeSlotIndex,
  eyedropperMode,
  onSelectSlot,
  onSetEyedropperMode,
  onChange,
}) => {
  const [subTab, setSubTab] = useState<"remap" | "hsl">("remap");
  const remaps = grade.remaps ?? [];
  const safeIdx = remaps.length > 0 ? Math.max(0, Math.min(activeSlotIndex, remaps.length - 1)) : -1;
  const activeSlot = safeIdx >= 0 ? remaps[safeIdx] : null;
  const atLimit = remaps.length >= MAX_REMAP_SLOTS;

  const updateSlot = (idx: number, patch: Partial<WgpuRemapSlot>, dragging: boolean) => {
    const next = remaps.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    onChange({ ...grade, remaps: next }, dragging);
  };

  const addManualSwatch = () => {
    if (atLimit) return;
    const nextHue = DEFAULT_MANUAL_HUES[remaps.length % DEFAULT_MANUAL_HUES.length];
    const next = [...remaps, createRemapSlot(nextHue)];
    onSelectSlot(next.length - 1);
    onChange({ ...grade, remaps: next }, false);
  };

  const removeSlot = (idx: number) => {
    const next = remaps.filter((_, i) => i !== idx);
    const nextIso =
      grade.isolateSlot === idx + 1 ? 0 : grade.isolateSlot > idx + 1 ? grade.isolateSlot - 1 : grade.isolateSlot;
    onSelectSlot(Math.max(0, Math.min(idx, next.length - 1)));
    onChange({ ...grade, remaps: next, isolateSlot: nextIso }, false);
  };

  const setHslVal = (key: keyof WgpuGradeParams["hsl"], idx: 0 | 1 | 2, val: number, dragging: boolean) => {
    const cur = [...grade.hsl[key]] as [number, number, number];
    cur[idx] = val;
    onChange({ ...grade, hsl: { ...grade.hsl, [key]: cur } }, dragging);
  };

  return (
    <div className="flex flex-col gap-2">
      {/* Sub-tabs: Pie-Slice Remapper | 6-Band HSL */}
      <div className="flex gap-[3px] bg-[#0c0e13] p-[3px] rounded-[7px] border border-[#262c3b]">
        {(
          [
            ["remap", "Pie-Slice Remapper"],
            ["hsl", "6-Band HSL"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              setSubTab(id);
              if (id !== "remap" && eyedropperMode) onSetEyedropperMode(null);
            }}
            className={`flex-1 py-1 px-1 rounded-[5px] text-[11px] font-semibold transition-colors ${
              subTab === id ? "bg-[#262c3b] text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === "remap" ? (
        <div className="flex flex-col gap-2">
          {/* Topbar: Pick Color from Video + Add + X/10 */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={atLimit && eyedropperMode !== "new"}
              onClick={() => onSetEyedropperMode(eyedropperMode === "new" ? null : "new")}
              className={`flex-1 py-1 px-2 rounded-md border text-[11px] font-medium transition-colors disabled:opacity-40 ${
                eyedropperMode === "new"
                  ? "bg-amber-400 text-black border-amber-400 font-semibold"
                  : "bg-[#191d28] border-[#262c3b] text-slate-100 hover:border-slate-500"
              }`}
            >
              {eyedropperMode === "new" ? "🎯 Click Any Color in Video…" : "💧 Pick Color from Video"}
            </button>
            <button
              type="button"
              disabled={atLimit}
              onClick={addManualSwatch}
              className="py-1 px-2 rounded-md bg-transparent border border-[#262c3b] hover:border-slate-500 text-[11px] text-slate-200 disabled:opacity-40"
            >
              + Add
            </button>
            <span className="font-mono text-[11px] text-slate-400">
              {remaps.length}/{MAX_REMAP_SLOTS}
            </span>
          </div>

          {remaps.length === 0 ? (
            <div className="text-[11px] text-slate-400 bg-[#0c0e13]/60 border border-dashed border-[#262c3b] rounded-md p-3 leading-relaxed">
              Click <strong className="text-slate-200">Pick Color from Video</strong> and click any color on the frame
              (grass, sky, jacket) — each pick adds a swatch below to remap directly to any target color (up to 10).
            </div>
          ) : (
            <>
              {/* Swatch List */}
              <div className="flex flex-col gap-1 max-h-[185px] overflow-y-auto">
                {remaps.map((s, idx) => {
                  const srcH = Math.round(normDeg(s.center));
                  const dstH = Math.round(normDeg(s.targetHue));
                  const moved = Math.abs(((dstH - srcH + 540) % 360) - 180) >= 1;
                  const isoOn = grade.isolateSlot === idx + 1;
                  return (
                    <div
                      key={s.id ?? idx}
                      onClick={() => {
                        onSelectSlot(idx);
                        if (grade.isolateSlot > 0) onChange({ ...grade, isolateSlot: idx + 1 }, false);
                      }}
                      className={`flex items-center gap-1.5 px-2 py-1 rounded-md border cursor-pointer text-[11px] ${
                        idx === safeIdx
                          ? "bg-[#1c2230] border-amber-400"
                          : "bg-[#0c0e13] border-[#262c3b] hover:border-[#3c4559]"
                      } ${s.enabled ? "" : "opacity-50"}`}
                    >
                      <input
                        type="checkbox"
                        checked={s.enabled}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateSlot(idx, { enabled: e.target.checked }, false)}
                        className="accent-amber-400 cursor-pointer"
                      />
                      <span className="inline-flex items-center gap-1 shrink-0">
                        <span
                          className="w-2.5 h-2.5 rounded-[3px] border border-white/40"
                          style={{ background: `hsl(${srcH}, 90%, 52%)` }}
                        />
                        <span className="text-amber-400 font-bold">→</span>
                        <span
                          className="w-2.5 h-2.5 rounded-[3px] border border-white/40"
                          style={{ background: `hsl(${dstH}, 90%, 52%)` }}
                        />
                      </span>
                      <span className="flex-1 min-w-0 truncate font-medium text-slate-200">
                        {moved
                          ? `${hueShortName(srcH)} (${srcH}°) → ${hueShortName(dstH)} (${dstH}°)`
                          : `${hueShortName(srcH)} (${srcH}°) · ±${Math.round(s.halfWidth)}°`}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectSlot(idx);
                          onChange({ ...grade, isolateSlot: isoOn ? 0 : idx + 1 }, false);
                        }}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                          isoOn
                            ? "bg-amber-400 text-black border-amber-400"
                            : "bg-slate-200 text-black border-slate-300 hover:bg-white"
                        }`}
                      >
                        Iso
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeSlot(idx);
                        }}
                        className="w-5 h-5 rounded bg-slate-200 hover:bg-red-400 text-black font-bold text-[11px] flex items-center justify-center"
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* Active Swatch Controls */}
              {activeSlot && safeIdx >= 0 && (
                <>
                  <div className="flex items-center justify-between gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onSetEyedropperMode(eyedropperMode === "repick" ? null : "repick")}
                      className={`py-1 px-2 rounded-md border text-[11px] ${
                        eyedropperMode === "repick"
                          ? "bg-amber-400 text-black border-amber-400 font-semibold"
                          : "bg-transparent border-[#262c3b] text-slate-200 hover:border-slate-500"
                      }`}
                    >
                      {eyedropperMode === "repick" ? "🎯 Click Video…" : "🎯 Re-pick Source"}
                    </button>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={grade.isolateSlot === safeIdx + 1}
                        onChange={(e) =>
                          onChange({ ...grade, isolateSlot: e.target.checked ? safeIdx + 1 : 0 }, false)
                        }
                        className="accent-amber-400"
                      />
                      Isolate (B&amp;W)
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        updateSlot(safeIdx, { targetHue: activeSlot.center, satShift: 0, lumShift: 0 }, false)
                      }
                      className="py-1 px-2 rounded-md border border-[#262c3b] hover:border-slate-500 text-[11px] text-slate-200"
                    >
                      Reset Color
                    </button>
                  </div>

                  {/* Interactive 160x160 Circular Pie-Slice Wheel + Meta */}
                  <div className="flex items-center gap-2.5 bg-[#141720] border border-[#262c3b] rounded-lg p-2">
                    <PieWheelCanvas
                      slot={activeSlot}
                      onUpdate={(patch, d) => updateSlot(safeIdx, patch, d)}
                    />
                    <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                      <div className="flex items-center gap-1 flex-wrap text-[11px]">
                        <span
                          className="w-2.5 h-2.5 rounded-[3px] border border-white/40"
                          style={{ background: `hsl(${Math.round(normDeg(activeSlot.center))}, 90%, 54%)` }}
                        />
                        <span className="font-mono text-slate-200">
                          {Math.round(normDeg(activeSlot.center))}° ({hueShortName(activeSlot.center)})
                        </span>
                        <span className="text-amber-400 font-bold">→</span>
                        <span
                          className="w-2.5 h-2.5 rounded-[3px] border border-white/40"
                          style={{ background: `hsl(${Math.round(normDeg(activeSlot.targetHue))}, 90%, 54%)` }}
                        />
                        <span className="font-mono text-slate-200">
                          {Math.round(normDeg(activeSlot.targetHue))}° ({hueShortName(activeSlot.targetHue)})
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Wedge: <strong className="text-slate-100 font-mono">±{Math.round(activeSlot.halfWidth)}°</strong> ·
                        Lock: <strong className="text-slate-100 font-mono">{Math.round((activeSlot.uniformity ?? 0.85) * 100)}%</strong>
                      </div>
                      <div className="text-[10px] text-slate-400 leading-snug">
                        Drag center dot to rotate capture · side dots to widen/narrow
                      </div>
                    </div>
                  </div>

                  <HueHexControl
                    label="Target Color"
                    hue={activeSlot.targetHue}
                    sat={0.92}
                    defaultHue={normDeg(activeSlot.center)}
                    onChangeHue={(h, d) => updateSlot(safeIdx, { enabled: true, targetHue: normDeg(h) }, d)}
                  />

                  <GradSlider
                    label="Hue Uniformity (Snap to Target)"
                    value={activeSlot.uniformity ?? 0.85}
                    min={0}
                    max={1}
                    step={0.01}
                    neutral={0.85}
                    gradient="linear-gradient(to right, #475569, #f59e0b, #10b981)"
                    fmt={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v, d) => updateSlot(safeIdx, { enabled: true, uniformity: v }, d)}
                  />
                  <GradSlider
                    label="Wedge Width"
                    value={activeSlot.halfWidth}
                    min={5}
                    max={120}
                    step={1}
                    neutral={32}
                    gradient="linear-gradient(to right, #334155, #f59e0b)"
                    fmt={(v) => `±${Math.round(v)}°`}
                    onChange={(v, d) => updateSlot(safeIdx, { enabled: true, halfWidth: v }, d)}
                  />
                  <GradSlider
                    label="Feather / Smoothness"
                    value={activeSlot.feather}
                    min={0}
                    max={60}
                    step={1}
                    neutral={18}
                    gradient="linear-gradient(to right, #1e293b, #94a3b8)"
                    fmt={(v) => `${Math.round(v)}°`}
                    onChange={(v, d) => updateSlot(safeIdx, { enabled: true, feather: v }, d)}
                  />
                  <GradSlider
                    label="Min Saturation"
                    value={activeSlot.minSat}
                    min={0}
                    max={0.8}
                    step={0.01}
                    neutral={0.14}
                    gradient="linear-gradient(to right, #334155, #38bdf8)"
                    fmt={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v, d) => updateSlot(safeIdx, { enabled: true, minSat: v }, d)}
                  />
                  <GradSlider
                    label="Saturation"
                    value={activeSlot.satShift}
                    min={-1}
                    max={1}
                    step={0.01}
                    neutral={0}
                    gradient={`linear-gradient(to right, #3a404f, hsl(${Math.round(normDeg(activeSlot.targetHue))}, 95%, 54%))`}
                    onChange={(v, d) => updateSlot(safeIdx, { enabled: true, satShift: v }, d)}
                  />
                  <GradSlider
                    label="Lightness"
                    value={activeSlot.lumShift}
                    min={-1}
                    max={1}
                    step={0.01}
                    neutral={0}
                    gradient="linear-gradient(to right, #0f172a, #64748b, #f8fafc)"
                    onChange={(v, d) => updateSlot(safeIdx, { enabled: true, lumShift: v }, d)}
                  />
                </>
              )}
            </>
          )}
        </div>
      ) : (
        /* Exact Effects Lab 6-Band HSL Cards with per-band Hue & live-shifted Saturation gradients */
        <div className="flex flex-col gap-2">
          {HSL_BANDS.map(([key, label, baseHue, hex]) => {
            const [hue, sat, lum] = grade.hsl[key];
            return (
              <div
                key={key}
                className="border border-[#262c3b] rounded-[7px] px-2.5 py-2 bg-black/20 flex flex-col gap-1.5"
              >
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-100">
                  <span className="w-[9px] h-[9px] rounded-full" style={{ background: hex }} />
                  {label}
                </div>
                <GradSlider
                  label="Hue"
                  value={hue}
                  min={-60}
                  max={60}
                  step={1}
                  gradient={hueGradientCss(baseHue)}
                  fmt={(v) => `${v > 0 ? "+" : ""}${Math.round(v)}°`}
                  onChange={(v, d) => setHslVal(key, 0, v, d)}
                />
                <GradSlider
                  label="Saturation"
                  value={sat}
                  min={-1}
                  max={1}
                  gradient={satGradientCss(baseHue, hue)}
                  onChange={(v, d) => setHslVal(key, 1, v, d)}
                />
                <GradSlider
                  label="Luminance"
                  value={lum}
                  min={-1}
                  max={1}
                  gradient="linear-gradient(to right, #0f172a, #64748b, #f8fafc)"
                  onChange={(v, d) => setHslVal(key, 2, v, d)}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
