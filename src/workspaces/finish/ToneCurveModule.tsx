import React, { useEffect, useRef } from "react";
import type { WgpuGradeParams } from "@shared/schema";
import { GradSlider } from "./FinishControls";
import { buildMonotoneCurveLut } from "./wgpuMath";

interface ToneCurveModuleProps {
  curvePoints: WgpuGradeParams["curvePoints"];
  curveRegions: WgpuGradeParams["curveRegions"];
  onChange: (
    nextPoints: WgpuGradeParams["curvePoints"],
    nextRegions: WgpuGradeParams["curveRegions"],
    dragging: boolean
  ) => void;
}

const REGION_GRADIENT = "linear-gradient(to right, #1e2433, #64748b, #f1f5f9)";

/** Exact Effects Lab Module 2: wide glowing gold monotone spline canvas + 4 full-width Lightroom Region sliders. */
export const ToneCurveModule: React.FC<ToneCurveModuleProps> = ({
  curvePoints,
  curveRegions,
  onChange,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeIdxRef = useRef<number>(-1);
  const pointsRef = useRef<Array<[number, number]>>(curvePoints);
  pointsRef.current = curvePoints;

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = 360;
    const cssH = 144;
    if (c.width !== cssW * dpr || c.height !== cssH * dpr) {
      c.width = cssW * dpr;
      c.height = cssH * dpr;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    // 4x4 subtle grid
    ctx.strokeStyle = "#252b3a";
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo((cssW * i) / 4, 0);
      ctx.lineTo((cssW * i) / 4, cssH);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, (cssH * i) / 4);
      ctx.lineTo(cssW, (cssH * i) / 4);
      ctx.stroke();
    }

    // Dashed neutral diagonal
    ctx.strokeStyle = "#334155";
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, cssH);
    ctx.lineTo(cssW, 0);
    ctx.stroke();
    ctx.setLineDash([]);

    // Active monotone spline matching GPU LUT 1:1
    const lut = buildMonotoneCurveLut(curvePoints, curveRegions);
    ctx.save();
    ctx.shadowColor = "rgba(245, 158, 11, 0.55)";
    ctx.shadowBlur = 7;
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i < 256; i++) {
      const px = (i / 255) * cssW;
      const py = (1 - lut[i]) * cssH;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();

    // Glowing white/amber control handles
    for (const [x, y] of curvePoints) {
      ctx.save();
      ctx.shadowColor = "rgba(245, 158, 11, 0.7)";
      ctx.shadowBlur = 6;
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x * cssW, (1 - y) * cssH, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }, [curvePoints, curveRegions]);

  const toNorm = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width))),
      y: Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / Math.max(1, r.height))),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return;
    e.preventDefault();
    const { x, y } = toNorm(e);
    const pts = pointsRef.current.map((p): [number, number] => [p[0], p[1]]);
    let best = -1;
    let bestD = 0.07;
    pts.forEach((p, idx) => {
      const d = Math.hypot(p[0] - x, p[1] - y);
      if (d < bestD) {
        bestD = d;
        best = idx;
      }
    });
    if (best >= 0) {
      activeIdxRef.current = best;
    } else {
      const cx = Math.max(0.03, Math.min(0.97, x));
      pts.push([cx, y]);
      pts.sort((a, b) => a[0] - b[0]);
      activeIdxRef.current = pts.findIndex((p) => p[0] === cx && p[1] === y);
      onChange(pts, curveRegions, true);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const idx = activeIdxRef.current;
    if (idx < 0) return;
    const { x: rawX, y } = toNorm(e);
    const pts = pointsRef.current.map((p): [number, number] => [p[0], p[1]]);
    if (!pts[idx]) return;
    let x = rawX;
    if (idx === 0) x = 0;
    else if (idx === pts.length - 1) x = 1;
    else x = Math.max(pts[idx - 1][0] + 0.02, Math.min(pts[idx + 1][0] - 0.02, rawX));
    pts[idx] = [x, y];
    onChange(pts, curveRegions, true);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activeIdxRef.current < 0) return;
    activeIdxRef.current = -1;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    onChange(pointsRef.current, curveRegions, false);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    const y = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / Math.max(1, r.height)));
    const pts = pointsRef.current;
    let best = -1;
    let bestD = 0.08;
    pts.forEach((p, idx) => {
      if (idx === 0 || idx === pts.length - 1) return;
      const d = Math.hypot(p[0] - x, p[1] - y);
      if (d < bestD) {
        bestD = d;
        best = idx;
      }
    });
    if (best > 0) {
      onChange(
        pts.filter((_, i) => i !== best),
        curveRegions,
        false
      );
    }
  };

  return (
    <div className="bg-[#141720] border border-[#262c3b] rounded-lg p-2 flex flex-col gap-2">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onContextMenu={handleContextMenu}
        onDoubleClick={() => onChange([[0, 0], [1, 1]], curveRegions, false)}
        title="Click to add node · Drag to shape · Right-click node to remove · Double-click to reset points"
        className="w-full h-[144px] block cursor-crosshair bg-[#0f1219] rounded-[5px] touch-none"
      />
      <div className="flex flex-col gap-1.5">
        <GradSlider
          label="Highlights"
          value={curveRegions.highlights}
          min={-1}
          max={1}
          gradient={REGION_GRADIENT}
          onChange={(v, d) => onChange(curvePoints, { ...curveRegions, highlights: v }, d)}
        />
        <GradSlider
          label="Lights"
          value={curveRegions.lights}
          min={-1}
          max={1}
          gradient={REGION_GRADIENT}
          onChange={(v, d) => onChange(curvePoints, { ...curveRegions, lights: v }, d)}
        />
        <GradSlider
          label="Darks"
          value={curveRegions.darks}
          min={-1}
          max={1}
          gradient={REGION_GRADIENT}
          onChange={(v, d) => onChange(curvePoints, { ...curveRegions, darks: v }, d)}
        />
        <GradSlider
          label="Shadows"
          value={curveRegions.shadows}
          min={-1}
          max={1}
          gradient={REGION_GRADIENT}
          onChange={(v, d) => onChange(curvePoints, { ...curveRegions, shadows: v }, d)}
        />
      </div>
    </div>
  );
};
