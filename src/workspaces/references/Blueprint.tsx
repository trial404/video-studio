import React, { useRef, useState } from "react";
import type { ReferenceCard } from "@shared/refSchema";
import { useStudioStore } from "../../state/useStudioStore";
import { resolveMediaUrl } from "../../utils/mediaUrl";

export const turnStyle = (rotation = 0): React.CSSProperties => ({
  transform: "translate(-50%, -50%) rotate(" + rotation + "deg)",
  position: "absolute",
  left: "50%",
  top: "50%",
  objectFit: "contain",
  width: rotation % 180 ? "56.25%" : "100%",
  height: rotation % 180 ? "177.778%" : "100%",
  maxWidth: "none",
});
const btn =
  "px-3 py-2 rounded border border-studio-border hover:border-studio-ref disabled:opacity-50";
export function Blueprint({ card }: { card: ReferenceCard }) {
  const player = useRef<HTMLVideoElement>(null);
  const [speed, rate] = useState(1),
    [time, tick] = useState(0),
    [busy, wait] = useState(false),
    [error, fail] = useState("");
  const { cuts, rotation = 0, phases, audio, fps } = card.telemetry;
  const last = cuts.at(-1),
    duration = last ? last.relSec + last.shotDurSec : card.durationSec;
  const onset = audio.onset ?? [];
  const seek = (t: number) => {
    const v = player.current!;
    v.pause();
    v.currentTime = t + 0.00001;
    tick(t);
  };
  async function analyze(turn?: number) {
    wait(true);
    fail("");
    try {
      const r = await fetch("/api/references/" + card.refId + "/deep", {
        method: "POST",
        body: JSON.stringify({ rotation: turn }),
      });
      if (!r.ok) throw Error((await r.json()).error || "Analysis failed");
      const store = useStudioStore.getState();
      await store.refreshReferences();
      if (
        useStudioStore.getState().selectedReference?.refId === card.refId &&
        !(await store.loadReferenceDetail(card.refId))
      )
        throw Error("Could not reload card");
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <section className="space-y-3 text-xs text-slate-200">
      <div className="flex flex-wrap gap-2 items-center">
        <button
          className={btn + " text-studio-marigold"}
          disabled={busy}
          onClick={() => analyze()}
        >
          {busy ? "Scanning native frames…" : "⚡ Deep Re-Analyze (Native FPS)"}
        </button>
        <button
          className={btn}
          disabled={busy}
          onClick={() => analyze((rotation + 90) % 360)}
        >
          ↻ Rotate 90°
        </button>
        {phases && (
          <button
            className="ml-auto bg-studio-ref text-white rounded px-3 py-2 font-semibold"
            disabled={busy}
            onClick={() => useStudioStore.getState().setActiveTab("batch")}
          >
            Open in Reference Matcher →
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-rose-400">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-4">
        <div className="w-full max-w-[410px]">
          <div className="relative aspect-video bg-black rounded overflow-hidden">
            <video
              ref={player}
              src={resolveMediaUrl(card.files.excerptProxyPath)}
              style={turnStyle(rotation)}
              onTimeUpdate={(e) => tick(e.currentTarget.currentTime)}
              onClick={(e) =>
                e.currentTarget.paused
                  ? void e.currentTarget.play()
                  : e.currentTarget.pause()
              }
            />
          </div>
          <input
            aria-label="Scrub reference"
            type="range"
            className="w-full accent-rose-400"
            min={0}
            max={duration}
            step={1 / fps}
            value={time}
            onChange={(e) => seek(+e.target.value)}
          />
          <div className="flex items-center gap-2">
            <button
              className={btn}
              onClick={() =>
                player.current?.paused
                  ? void player.current.play()
                  : player.current?.pause()
              }
            >
              ▶ / Ⅱ
            </button>
            {[1, 0.5, 0.25].map((x) => (
              <button
                key={x}
                className={btn + (x === speed ? " text-studio-marigold" : "")}
                onClick={() => {
                  player.current!.playbackRate = x;
                  rate(x);
                }}
              >
                {x}×{x === 0.25 ? " Slow-Mo" : ""}
              </button>
            ))}
            <span className="ml-auto font-mono">{time.toFixed(3)}s</span>
          </div>
        </div>
        <div className="flex-1 min-w-[220px] space-y-2">
          <h3 className="font-semibold">
            {cuts.length} shots · {audio.bpm ?? "—"} BPM
          </h3>
          <p className="text-slate-400">
            {phases
              ? "Pacing phases · bursts under 500 ms"
              : "Run deep analysis to measure slots."}
          </p>
          <div className="max-h-52 overflow-auto">
            {phases?.map((p) => (
              <button
                key={p.startSec}
                className="flex justify-between w-full py-2 border-b border-studio-border hover:text-white"
                onClick={() => seek(p.startSec)}
              >
                <span className="font-mono">
                  {p.startSec.toFixed(2)}–{p.endSec.toFixed(2)}s
                </span>
                <span
                  className={
                    p.kind === "burst"
                      ? "text-studio-marigold"
                      : "text-slate-400"
                  }
                >
                  {p.count} × {p.kind} ·{" "}
                  {Math.round((1000 * (p.endSec - p.startSec)) / p.count)} ms
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
      {phases && (
        <>
          <p className="text-slate-400">
            Onset strength · 5 ms samples ·{" "}
            <span className="text-studio-marigold">click a cut to seek</span> ·
            dotted beats
          </p>
          <div className="overflow-x-auto">
            <div
              className="relative h-24 bg-studio-bg"
              style={{ minWidth: Math.ceil(duration * 90) }}
            >
              <svg
                width="100%"
                height="100%"
                viewBox={"0 0 " + Math.max(1, onset.length) + " 100"}
                preserveAspectRatio="none"
              >
                <path
                  fill="#38bdf8"
                  opacity=".8"
                  d={
                    "M0 100 " +
                    onset
                      .map((v, i) => "L" + i + " " + (100 - v * 100))
                      .join(" ") +
                    " L" +
                    onset.length +
                    " 100 Z"
                  }
                />
              </svg>
              {audio.beatTimesSec?.map((t) => (
                <i
                  key={t}
                  className="absolute inset-y-0 border-l border-dashed border-slate-500"
                  style={{ left: (t / duration) * 100 + "%" }}
                />
              ))}
              {cuts.map((c, i) => (
                <button
                  key={i}
                  title={"Slot " + (i + 1) + " · " + c.relSec + "s"}
                  onClick={() => seek(c.relSec)}
                  className="absolute inset-y-0 w-2 hover:bg-white/30 border-l border-studio-marigold"
                  style={{ left: (c.relSec / duration) * 100 + "%" }}
                />
              ))}
              <i
                className="absolute inset-y-0 border-l-2 border-white pointer-events-none"
                style={{ left: (time / duration) * 100 + "%" }}
              />
            </div>
          </div>
          <details className="text-slate-400">
            <summary className="cursor-pointer">
              Transient and drop estimates
            </summary>
            {[...(audio.transients ?? []), ...(audio.drops ?? [])]
              .sort((a, b) => a.sec - b.sec)
              .map((e, i) => (
                <button
                  className="p-1 hover:text-white"
                  key={i}
                  onClick={() => seek(e.sec)}
                >
                  {e.sec.toFixed(3)}s {e.kind}
                </button>
              ))}
          </details>
          <h3 className="font-semibold">
            Slot-by-slot remake · estimated transitions, motion and stem
            presence
          </h3>
          <div className="overflow-auto max-h-80 border border-studio-border rounded">
            <table className="w-full text-left text-[11px] whitespace-nowrap">
              <thead className="sticky top-0 bg-studio-bg text-slate-400">
                <tr>
                  {[
                    "Slot",
                    "Start–end (s)",
                    "Duration",
                    "Transition",
                    "Trigger / offset",
                    "Motion / scale",
                    "Stems",
                  ].map((h) => (
                    <th className="p-2" key={h}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {cuts.map((c, i) => (
                  <tr
                    key={i}
                    className={
                      "border-t border-studio-border hover:bg-white/5 " +
                      (time >= c.relSec && time < c.relSec + c.shotDurSec
                        ? "text-studio-marigold"
                        : "")
                    }
                  >
                    <td>
                      <button
                        className="p-2 underline"
                        onClick={() => seek(c.relSec)}
                      >
                        #{i + 1}
                      </button>
                    </td>
                    <td className="px-2 font-mono">
                      {c.relSec.toFixed(3)}–
                      {(c.relSec + c.shotDurSec).toFixed(3)}
                    </td>
                    <td className="px-2">
                      {Math.round(c.shotDurSec * 1000)} ms · {c.frames}f
                    </td>
                    <td className="px-2">{i ? c.transition : "Opening"}</td>
                    <td className="px-2">
                      {c.trigger?.startsWith("sub") ? "⅛ / ¹⁄₁₆" : c.trigger} ·{" "}
                      {c.nearestTransientDeltaMs ?? "—"} ms
                    </td>
                    <td className="px-2" title={c.vector?.join(", ")}>
                      {c.motion} / {c.scale}
                    </td>
                    <td className="px-2">
                      {Object.entries(c.stems ?? {})
                        .filter(([, v]) => v)
                        .map(([k]) => k)
                        .join(", ") || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
