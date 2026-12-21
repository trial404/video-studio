import React, { useMemo, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import type { ToneCurvePoint, ToneCurveValue } from "@shared/schema";

interface ToneCurveControlProps {
  value: ToneCurveValue;
  onChange: (next: ToneCurveValue, isDragging: boolean) => void;
  onRegionInteract?: (region: "highlights" | "lights" | "darks" | "shadows" | null) => void;
}

const DEFAULT_POINTS: ToneCurvePoint[] = [
  { x: 0, y: 0 },
  { x: 1, y: 1 },
];

export function normalizeCurvePoints(pts?: ToneCurvePoint[]): ToneCurvePoint[] {
  if (!pts || pts.length < 2) return DEFAULT_POINTS.map((p) => ({ ...p }));
  const sorted = [...pts]
    .map((p) => ({ x: Math.max(0, Math.min(1, p.x)), y: Math.max(0, Math.min(1, p.y)) }))
    .sort((a, b) => a.x - b.x);
  // Ensure endpoints stay anchored at x=0 and x=1 (y freely draggable for film fade/rolloff!)
  sorted[0].x = 0;
  sorted[sorted.length - 1].x = 1;
  return sorted;
}

/** Fritsch-Carlson monotonic cubic Hermite spline (matches python/optical_film.py 1:1). */
export function evalMonotonicPointCurve(x: number, points: ToneCurvePoint[]): number {
  const pts = normalizeCurvePoints(points);
  const n = pts.length;
  if (x <= pts[0].x) return pts[0].y;
  if (x >= pts[n - 1].x) return pts[n - 1].y;

  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = Math.max(1e-5, pts[i + 1].x - pts[i].x);
    slopes.push((pts[i + 1].y - pts[i].y) / dx);
  }
  const tangents: number[] = new Array(n).fill(0);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i++) {
    tangents[i] = slopes[i - 1] * slopes[i] <= 0 ? 0 : 0.5 * (slopes[i - 1] + slopes[i]);
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(slopes[i]) < 1e-6) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / slopes[i];
      const b = tangents[i + 1] / slopes[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const s = 3 / h;
        tangents[i] = s * a * slopes[i];
        tangents[i + 1] = s * b * slopes[i];
      }
    }
  }

  let seg = 0;
  for (let i = 0; i < n - 1; i++) {
    if (x >= pts[i].x && x <= pts[i + 1].x) {
      seg = i;
      break;
    }
  }
  const dx = Math.max(1e-5, pts[seg + 1].x - pts[seg].x);
  const t = (x - pts[seg].x) / dx;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  const val = h00 * pts[seg].y + h10 * dx * tangents[seg] + h01 * pts[seg + 1].y + h11 * dx * tangents[seg + 1];
  return Math.max(0, Math.min(1, val));
}

export function evalCombinedToneCurveY(x: number, tc: ToneCurveValue): number {
  const base = evalMonotonicPointCurve(x, tc.points ?? DEFAULT_POINTS);
  const delta =
    tc.shadows * 0.22 * Math.exp(-Math.pow((x - 0.12) / 0.15, 2)) +
    tc.darks * 0.22 * Math.exp(-Math.pow((x - 0.34) / 0.17, 2)) +
    tc.lights * 0.22 * Math.exp(-Math.pow((x - 0.66) / 0.17, 2)) +
    tc.highlights * 0.22 * Math.exp(-Math.pow((x - 0.88) / 0.15, 2));
  return Math.max(0, Math.min(1, base + delta));
}

export const ToneCurveControl: React.FC<ToneCurveControlProps> = ({
  value,
  onChange,
  onRegionInteract,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragIdxRef = useRef<number | null>(null);
  const pointsRef = useRef<ToneCurvePoint[]>(normalizeCurvePoints(value.points));
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const points = useMemo(() => normalizeCurvePoints(value.points), [value.points]);
  pointsRef.current = points;

  const hasCustomPoints = points.some((p) => Math.abs(p.y - p.x) > 0.003);
  const isModified =
    hasCustomPoints ||
    Math.abs(value.highlights) > 0.004 ||
    Math.abs(value.lights) > 0.004 ||
    Math.abs(value.darks) > 0.004 ||
    Math.abs(value.shadows) > 0.004;

  const polylinePts = useMemo(() => {
    const out: string[] = [];
    for (let i = 0; i <= 64; i++) {
      const x = i / 64;
      const y = evalCombinedToneCurveY(x, value);
      out.push(`${(x * 100).toFixed(2)},${((1 - y) * 100).toFixed(2)}`);
    }
    return out.join(" ");
  }, [value]);

  const clientToNormalized = (clientX: number, clientY: number): { x: number; y: number } => {
    const svg = svgRef.current;
    if (!svg) return { x: 0.5, y: 0.5 };
    const r = svg.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    const y = Math.max(0, Math.min(1, 1 - (clientY - r.top) / Math.max(1, r.height)));
    return { x, y };
  };

  const commitPoints = (nextPts: ToneCurvePoint[], dragging: boolean) => {
    const clean = normalizeCurvePoints(nextPts);
    pointsRef.current = clean;
    onChange({ ...value, points: clean }, dragging);
  };

  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const { x, y } = clientToNormalized(e.clientX, e.clientY);
    const cur = pointsRef.current;

    // 1. Check if grabbing an existing node (within 7% radius)
    let hitIdx = -1;
    let bestDist = 0.075;
    for (let i = 0; i < cur.length; i++) {
      const d = Math.hypot(cur[i].x - x, cur[i].y - y);
      if (d < bestDist) {
        bestDist = d;
        hitIdx = i;
      }
    }

    if (hitIdx === -1) {
      // 2. Insert a new node at clicked position (clamped away from exact 0/1 endpoints)
      const clampedX = Math.max(0.03, Math.min(0.97, x));
      const next = [...cur, { x: clampedX, y }].sort((a, b) => a.x - b.x);
      hitIdx = next.findIndex((p) => p.x === clampedX && p.y === y);
      commitPoints(next, true);
    }

    dragIdxRef.current = hitIdx;
    setActiveIdx(hitIdx);
    (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId);
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const idx = dragIdxRef.current;
    if (idx === null) return;
    const { x, y } = clientToNormalized(e.clientX, e.clientY);
    const cur = pointsRef.current.map((p) => ({ ...p }));
    if (!cur[idx]) return;

    if (idx === 0) {
      cur[idx].x = 0;
      cur[idx].y = Math.round(y * 1000) / 1000;
    } else if (idx === cur.length - 1) {
      cur[idx].x = 1;
      cur[idx].y = Math.round(y * 1000) / 1000;
    } else {
      const minX = cur[idx - 1].x + 0.025;
      const maxX = cur[idx + 1].x - 0.025;
      cur[idx].x = Math.round(Math.max(minX, Math.min(maxX, x)) * 1000) / 1000;
      cur[idx].y = Math.round(y * 1000) / 1000;
    }
    commitPoints(cur, true);
  };

  const handleSvgPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (dragIdxRef.current === null) return;
    dragIdxRef.current = null;
    try {
      (e.currentTarget as SVGSVGElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    commitPoints(pointsRef.current, false);
  };

  const removeNode = (idx: number) => {
    if (idx <= 0 || idx >= points.length - 1) return;
    const next = points.filter((_, i) => i !== idx);
    setActiveIdx(null);
    commitPoints(next, false);
  };

  const sliders: Array<{ key: "highlights" | "lights" | "darks" | "shadows"; label: string }> = [
    { key: "highlights", label: "Highlights" },
    { key: "lights", label: "Lights" },
    { key: "darks", label: "Darks" },
    { key: "shadows", label: "Shadows" },
  ];

  return (
    <div className="bg-studio-panel/75 border border-studio-border rounded-lg p-3 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            2 · Interactive Tone Curve
          </h3>
          <p className="text-[9px] text-slate-500">
            Click anywhere on the curve to add a node &amp; drag · Right-click or double-click a node to remove · Hold Option (⌥) on sliders for Clipping Mask
          </p>
        </div>
        <button
          type="button"
          disabled={!isModified}
          onClick={() => {
            setActiveIdx(null);
            onChange({ highlights: 0, lights: 0, darks: 0, shadows: 0, points: undefined }, false);
          }}
          className="text-[10px] text-slate-400 hover:text-studio-marigold disabled:opacity-30 flex items-center gap-1"
        >
          <RotateCcw className="w-3 h-3" /> Reset Curve
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-[190px_1fr] gap-4 items-center">
        {/* Interactive Point Curve Canvas */}
        <div className="space-y-1">
          <div className="relative flex items-stretch gap-1">
            <div className="flex flex-col justify-between text-[8px] font-mono text-slate-500 py-0.5 select-none">
              <span>BRIGHT</span>
              <span>DARK</span>
            </div>
            <div className="relative w-[164px] h-[164px] bg-[#16181F] border border-studio-border rounded overflow-hidden select-none">
              <svg
                ref={svgRef}
                viewBox="0 0 100 100"
                onPointerDown={handleSvgPointerDown}
                onPointerMove={handleSvgPointerMove}
                onPointerUp={handleSvgPointerUp}
                onContextMenu={(e) => e.preventDefault()}
                className="w-full h-full cursor-crosshair touch-none"
              >
                {/* 4x4 Grid */}
                {[25, 50, 75].map((p) => (
                  <g key={p}>
                    <line x1={p} y1="0" x2={p} y2="100" stroke="rgba(255,255,255,0.08)" strokeWidth="0.6" />
                    <line x1="0" y1={p} x2="100" y2={p} stroke="rgba(255,255,255,0.08)" strokeWidth="0.6" />
                  </g>
                ))}
                {/* Neutral Diagonal */}
                <line
                  x1="0"
                  y1="100"
                  x2="100"
                  y2="0"
                  stroke="rgba(255,255,255,0.18)"
                  strokeDasharray="2 2"
                  strokeWidth="0.8"
                />
                {/* Shaded fill under curve */}
                <polygon points={`0,100 ${polylinePts} 100,100`} fill="rgba(255,165,38,0.09)" />
                {/* Active Combined Spline */}
                <polyline
                  points={polylinePts}
                  fill="none"
                  stroke="#f8fafc"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {/* Draggable Control Nodes */}
                {points.map((pt, idx) => {
                  const cx = pt.x * 100;
                  const cy = (1 - pt.y) * 100;
                  const isEnd = idx === 0 || idx === points.length - 1;
                  const isAct = activeIdx === idx;
                  return (
                    <g key={idx}>
                      <circle
                        cx={cx}
                        cy={cy}
                        r={isAct ? 3.8 : 3.0}
                        fill={isAct ? "#FFA526" : "#16181F"}
                        stroke={isEnd ? "#94a3b8" : "#FFA526"}
                        strokeWidth="1.6"
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          removeNode(idx);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          removeNode(idx);
                        }}
                        className="cursor-grab active:cursor-grabbing"
                      />
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>
          <div className="pl-7 flex items-center justify-between text-[8px] font-mono text-slate-500">
            <span>SHADOWS</span>
            <span>MIDTONES</span>
            <span>HIGHLIGHTS</span>
          </div>
        </div>

        {/* Region Sliders: Highlights, Lights, Darks, Shadows */}
        <div className="space-y-2.5">
          {sliders.map((s) => {
            const val = value[s.key];
            const pct = ((val + 1) / 2) * 100;
            return (
              <div key={s.key} className="space-y-0.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300">{s.label}</span>
                  <span
                    className={`font-mono text-[10px] ${Math.abs(val) > 0.004 ? "text-studio-marigold" : "text-slate-500"}`}
                  >
                    {val >= 0 ? "+" : ""}
                    {Math.round(val * 100)}
                  </span>
                </div>
                <div className="relative h-4 flex items-center">
                  <div
                    className="w-full h-1.5 rounded-full border border-white/10"
                    style={{
                      background: "linear-gradient(to right, #181b22, #5b6270 50%, #dce2ec)",
                    }}
                  />
                  <div className="pointer-events-none absolute left-1/2 top-0.5 bottom-0.5 w-px bg-white/30" />
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.01}
                    value={val}
                    onDoubleClick={() => onChange({ ...value, [s.key]: 0 }, false)}
                    onPointerDown={() => onRegionInteract?.(s.key)}
                    onChange={(e) => {
                      onRegionInteract?.(s.key);
                      onChange({ ...value, [s.key]: Number(e.target.value) }, true);
                    }}
                    onPointerUp={(e) => {
                      onRegionInteract?.(null);
                      onChange({ ...value, [s.key]: Number((e.target as HTMLInputElement).value) }, false);
                    }}
                    onKeyUp={(e) => {
                      onRegionInteract?.(null);
                      onChange({ ...value, [s.key]: Number((e.target as HTMLInputElement).value) }, false);
                    }}
                    className="absolute inset-0 w-full opacity-0 cursor-pointer"
                  />
                  <div
                    style={{ left: `${pct}%` }}
                    className="pointer-events-none absolute -translate-x-1/2 w-3 h-3 rounded-full bg-white border border-black shadow"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
