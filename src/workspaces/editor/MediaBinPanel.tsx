import React, { useEffect, useMemo, useState } from "react";
import {
  Film,
  Image as ImageIcon,
  Mic,
  Sparkles,
  Search,
  RefreshCw,
  Volume2,
  Plus,
  Layers,
  Repeat2,
} from "lucide-react";
import type { MediaAsset, StudioOp, TimelineItem } from "@shared/schema";
import type { SlotCandidateItem } from "../../../server/discoveryEngine";
import { BinIndexingHeader } from "./BinIndexing";
import { findItemById, useStudioStore } from "../../state/useStudioStore";
import { deriveBinDir, useClipIndexStore } from "../../state/useClipIndexStore";

type BinTab = "clips" | "photos" | "audio" | "graphics";
type ProxyScope = "suggested" | "all";
type DayInfo = { name: string; path: string; clipCount: number; indexed: boolean };

export const MediaBinPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const currentFrame = useStudioStore((s) => s.currentFrame);
  const selectedItemId = useStudioStore((s) => s.selectedItemId);
  const applyOps = useStudioStore((s) => s.applyOps);
  const runJob = useStudioStore((s) => s.runJob);
  const selectItem = useStudioStore((s) => s.selectItem);
  const pushToast = useStudioStore((s) => s.pushToast);

  const openXRay = useClipIndexStore((s) => s.openXRay);
  const openExternalBinItem = useClipIndexStore((s) => s.openExternalBinItem);
  const xrayAssetId = useClipIndexStore((s) => s.xrayAssetId);
  const xrayExternal = useClipIndexStore((s) => s.xrayExternal);
  const clipIndex = useClipIndexStore((s) => s.clipIndex);

  const [tab, setTab] = useState<BinTab>("clips");
  const [scope, setScope] = useState<ProxyScope>("all");
  const [search, setSearch] = useState("");
  const [hideTalking, setHideTalking] = useState(false);

  // Cross-day proxy browser state
  const [days, setDays] = useState<DayInfo[]>([]);
  const defaultDayDir = useMemo(() => deriveBinDir(project) || project?.meta.dayFolder || "", [project]);
  const [browseDayDir, setBrowseDayDir] = useState("");
  const [dayProxies, setDayProxies] = useState<SlotCandidateItem[]>([]);
  const [loadingProxies, setLoadingProxies] = useState(false);

  // Floating right-click context menu
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; item: SlotCandidateItem } | null>(null);

  const fps = project?.meta.fps ?? 30;
  const selectedFound = useMemo(
    () => (selectedItemId ? findItemById(project, selectedItemId) : null),
    [project, selectedItemId]
  );
  const selectedV1Item =
    selectedFound?.trackId === "V1_MAIN" &&
    (selectedFound.type === "video" || selectedFound.type === "photo")
      ? selectedFound
      : null;

  const usedAssetIds = useMemo(() => {
    const s = new Set<string>();
    for (const tr of project?.tracks ?? []) {
      for (const it of tr.items) {
        if ("assetId" in it && it.assetId) s.add(it.assetId);
      }
    }
    return s;
  }, [project]);

  useEffect(() => {
    fetch("/api/hrp-days")
      .then((r) => r.json())
      .then((d: { days?: DayInfo[] }) => setDays(d.days ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (defaultDayDir) setBrowseDayDir(defaultDayDir);
  }, [defaultDayDir]);

  useEffect(() => {
    if (!browseDayDir) return;
    let active = true;
    setLoadingProxies(true);
    fetch(`/api/day-proxies?dir=${encodeURIComponent(browseDayDir)}`)
      .then((r) => r.json())
      .then((d: { proxies?: SlotCandidateItem[] }) => {
        if (active) setDayProxies(d.proxies ?? []);
      })
      .catch(() => {
        if (active) setDayProxies([]);
      })
      .finally(() => {
        if (active) setLoadingProxies(false);
      });
    return () => {
      active = false;
    };
  }, [browseDayDir]);

  useEffect(() => {
    const close = () => setCtxMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  // Merge day folder proxies with project assets as fallback
  const visualPool: SlotCandidateItem[] = useMemo(() => {
    if (dayProxies.length > 0) return dayProxies;
    return Object.values(project?.assets ?? {})
      .filter((a) => a.kind === "video" || a.kind === "photo")
      .map((a) => ({
        assetId: a.id,
        filename: a.filename,
        proxyPath: a.proxyPath,
        sourceDayFolder: defaultDayDir,
        dayName: defaultDayDir.split("/").pop() || "day",
        mediaType: a.kind === "photo" ? "still_photo" : "video_clip",
        clipDurationSec: a.kind === "photo" ? 3 : Math.max(0.5, (a.durationFrames || fps * 4) / fps),
        suggestedInSec: 0,
        suggestedOutSec: Math.min(3, Math.max(0.5, (a.durationFrames || fps * 4) / fps)),
        hasTalkingFace: Boolean(a.shotLog?.hasVerifiedSpeech),
        sourceTag: "proxy_library" as const,
        alreadyUsedInReel: usedAssetIds.has(a.id),
      }));
  }, [dayProxies, project?.assets, defaultDayDir, fps, usedAssetIds]);

  const displayedVisuals = useMemo(() => {
    const q = search.trim().toLowerCase();
    const wantPhoto = tab === "photos";
    let list = visualPool.filter((p) => (wantPhoto ? p.mediaType === "still_photo" : p.mediaType === "video_clip"));
    if (hideTalking) list = list.filter((p) => !p.hasTalkingFace);
    if (q) {
      list = list.filter(
        (p) =>
          p.filename.toLowerCase().includes(q) ||
          p.assetId.toLowerCase().includes(q) ||
          (p.atomRole || "").toLowerCase().includes(q) ||
          (p.motionClass || "").toLowerCase().includes(q)
      );
    }
    if (scope === "suggested") {
      // Rank scenic / motion-matched substitutes for the active selected V1 slot
      const activeAssetId = selectedV1Item && "assetId" in selectedV1Item ? selectedV1Item.assetId : "";
      const activeDurSec = selectedV1Item ? selectedV1Item.durationInFrames / fps : 1.5;
      const activeIdxAsset = clipIndex?.assets[activeAssetId];
      const activeRole = String(activeIdxAsset?.cleanShots[0]?.atomRole ?? "").toLowerCase();
      const wantsLocked = /locked|walk_through/.test(activeRole);
      const wantsPan = /pan|tilt/.test(activeRole);

      list = [...list]
        .filter((p) => !p.hasTalkingFace && (p.mediaType === "still_photo" || p.clipDurationSec >= activeDurSec))
        .sort((a, b) => {
          const scoreItem = (it: SlotCandidateItem) => {
            let sc = 50;
            const r = `${it.atomRole ?? ""} ${it.motionClass ?? ""}`.toLowerCase();
            if (wantsLocked && /locked|walk_through/.test(r)) sc += 30;
            if (wantsPan && /pan|tilt/.test(r)) sc += 30;
            if (usedAssetIds.has(it.assetId)) sc -= 15;
            if (it.assetId === activeAssetId) sc -= 40;
            return sc;
          };
          return scoreItem(b) - scoreItem(a);
        })
        .slice(0, 24);
    }
    return list;
  }, [visualPool, tab, hideTalking, search, scope, selectedV1Item, fps, clipIndex, usedAssetIds]);

  const audioAssets = useMemo(
    () =>
      Object.values(project?.assets ?? {})
        .filter((a) => a.kind === "vo" || a.kind === "music" || a.kind === "sfx")
        .filter((a) => !search.trim() || a.filename.toLowerCase().includes(search.trim().toLowerCase()))
        .sort((a, b) => a.filename.localeCompare(b.filename)),
    [project?.assets, search]
  );

  const photosCount = visualPool.filter((p) => p.mediaType === "still_photo").length;
  const videosCount = visualPool.filter((p) => p.mediaType === "video_clip").length;

  const previewTile = (item: SlotCandidateItem) => {
    if (project?.assets[item.assetId] && project.assets[item.assetId].proxyPath === item.proxyPath) {
      openXRay(item.assetId);
    } else {
      openExternalBinItem({
        assetId: item.assetId,
        filename: item.filename,
        proxyPath: item.proxyPath,
        sourceDayFolder: item.sourceDayFolder,
        durationSec: item.clipDurationSec,
        mediaType: item.mediaType,
        suggestedInSec: item.suggestedInSec,
      });
    }
  };

  const swapIntoSelectedSlot = async (item: SlotCandidateItem) => {
    if (!project || !selectedV1Item) {
      pushToast({ text: "Click a V1_MAIN clip on the timeline first to swap into it.", tone: "warning" });
      return;
    }
    const isCrossDay = Boolean(item.sourceDayFolder && item.sourceDayFolder !== defaultDayDir);
    const docAssetId = isCrossDay
      ? `${item.dayName.replace(/[^a-z0-9]+/gi, "_")}__${item.assetId}`
      : item.assetId;
    const isStill = item.mediaType === "still_photo";
    const durSec = selectedV1Item.durationInFrames / fps;
    const clampedIn = isStill ? 0 : Math.max(0, Math.min(item.suggestedInSec, Math.max(0, item.clipDurationSec - durSec)));

    const ops: StudioOp[] = [];
    if (!project.assets[docAssetId]) {
      const newAsset: MediaAsset = isStill
        ? {
            id: docAssetId,
            filename: item.filename,
            kind: "photo",
            proxyPath: item.proxyPath,
            masterPath: item.proxyPath,
            durationFrames: 1,
            width: 1080,
            height: 1920,
          }
        : {
            id: docAssetId,
            filename: item.filename,
            kind: "video",
            proxyPath: item.proxyPath,
            durationFrames: Math.max(selectedV1Item.durationInFrames, Math.round(item.clipDurationSec * fps)),
            sourceFps: fps,
            width: 540,
            height: 960,
          };
      ops.push({ op: "upsert_asset", asset: newAsset });
    }
    ops.push({
      op: "update_item",
      itemId: selectedV1Item.id,
      patch: isStill
        ? { assetId: docAssetId, label: item.filename, needsChange: false }
        : { assetId: docAssetId, trimBeforeFrames: Math.round(clampedIn * fps), label: item.filename, needsChange: false },
    });
    const ok = await applyOps(ops, `Swapped ${selectedV1Item.id} → ${item.filename} (kept ${durSec.toFixed(2)}s beat)`);
    if (ok) {
      pushToast({ text: `Swapped slot → ${item.filename} (beat locked at ${durSec.toFixed(2)}s)`, tone: "success" });
    }
  };

  const appendVisualToTrack = async (item: SlotCandidateItem, targetTrack: "V1_MAIN" | "V2_OVERLAY") => {
    if (!project) return;
    const isCrossDay = Boolean(item.sourceDayFolder && item.sourceDayFolder !== defaultDayDir);
    const docAssetId = isCrossDay
      ? `${item.dayName.replace(/[^a-z0-9]+/gi, "_")}__${item.assetId}`
      : item.assetId;
    const isStill = item.mediaType === "still_photo";
    const track = project.tracks.find((t) => t.id === targetTrack);
    const endFrame = track && track.items.length ? Math.max(...track.items.map((i) => i.startFrame + i.durationInFrames)) : 0;
    const startFrame = targetTrack === "V1_MAIN" ? endFrame : currentFrame;
    const durF = Math.max(fps, Math.min(Math.round(item.clipDurationSec * fps), fps * 4));
    const uid = `${isStill ? "photo" : "video"}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;

    const ops: StudioOp[] = [];
    if (!project.assets[docAssetId]) {
      ops.push({
        op: "upsert_asset",
        asset: isStill
          ? { id: docAssetId, filename: item.filename, kind: "photo", proxyPath: item.proxyPath, masterPath: item.proxyPath, durationFrames: 1, width: 1080, height: 1920 }
          : { id: docAssetId, filename: item.filename, kind: "video", proxyPath: item.proxyPath, durationFrames: Math.round(item.clipDurationSec * fps), sourceFps: fps, width: 540, height: 960 },
      });
    }
    const tlItem: TimelineItem = isStill
      ? { id: uid, type: "photo", trackId: targetTrack, assetId: docAssetId, startFrame, durationInFrames: fps * 3, transform: { scale: 1, xPct: 0, yPct: 0 }, label: item.filename }
      : { id: uid, type: "video", trackId: targetTrack, assetId: docAssetId, startFrame, durationInFrames: durF, trimBeforeFrames: Math.round(item.suggestedInSec * fps), playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 }, label: item.filename };
    ops.push({ op: "insert_item", trackId: targetTrack, item: tlItem });
    const ok = await applyOps(ops, `Inserted ${item.filename} onto ${targetTrack}`);
    if (ok) selectItem(uid);
  };

  const insertAudioAsset = async (asset: MediaAsset) => {
    if (!project) return;
    const trackId = asset.kind === "music" ? "A3_MUSIC" : asset.kind === "sfx" ? "A4_SFX" : "A2_VO";
    const uid = `aud_${Date.now().toString(36)}`;
    const ok = await applyOps(
      [
        {
          op: "insert_item",
          trackId,
          item: {
            id: uid,
            type: "audio",
            trackId,
            assetId: asset.id,
            startFrame: currentFrame,
            durationInFrames: Math.max(fps, asset.durationFrames || fps * 6),
            trimBeforeFrames: 0,
            gainDb: trackId === "A3_MUSIC" ? -6 : 0,
            fadeInFrames: trackId === "A3_MUSIC" ? fps : 1,
            fadeOutFrames: trackId === "A3_MUSIC" ? fps : 1,
            dspProfile: trackId === "A3_MUSIC" ? "music_rhodes_bed" : trackId === "A4_SFX" ? "raw_sfx" : "voiceover_clean",
            label: asset.filename,
          },
        },
      ],
      `Inserted ${asset.filename} onto ${trackId}`
    );
    if (ok) selectItem(uid);
  };

  return (
    <aside className="w-[330px] shrink-0 bg-studio-panel border-r border-studio-border flex flex-col h-full select-none">
      {/* Header + Cross-Day Selector */}
      <div className="px-3 pt-2.5 pb-2 border-b border-studio-border space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-studio-marigold">Media Bin</span>
          <div className="flex items-center gap-1.5">
            {days.length > 0 && (
              <select
                value={browseDayDir}
                onChange={(e) => setBrowseDayDir(e.target.value)}
                title="Browse proxies from this day or any other day"
                className="bg-studio-bg border border-studio-border rounded px-1.5 py-0.5 text-[11px] text-slate-200 max-w-[140px]"
              >
                {days.map((d) => (
                  <option key={d.path} value={d.path}>
                    {d.name} ({d.clipCount})
                  </option>
                ))}
              </select>
            )}
            <button
              onClick={() => runJob("ingest-day", { dayFolder: project?.meta.dayFolder })}
              title="Refresh source manifest"
              className="text-[11px] flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#1A1D25] hover:bg-[#232734] text-slate-300 border border-studio-border"
            >
              <RefreshCw className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Suggested vs All Proxies Toggle */}
        {(tab === "clips" || tab === "photos") && (
          <div className="grid grid-cols-2 gap-1 text-[11px]">
            <button
              onClick={() => setScope("suggested")}
              className={`py-1 rounded border font-semibold transition-colors ${
                scope === "suggested"
                  ? "bg-studio-marigold text-black border-studio-marigold"
                  : "bg-studio-bg border-studio-border text-slate-300 hover:border-studio-marigold"
              }`}
            >
              Suggested {selectedV1Item ? `(${(selectedV1Item.durationInFrames / fps).toFixed(1)}s)` : ""}
            </button>
            <button
              onClick={() => setScope("all")}
              className={`py-1 rounded border font-semibold transition-colors ${
                scope === "all"
                  ? "bg-studio-marigold text-black border-studio-marigold"
                  : "bg-studio-bg border-studio-border text-slate-300 hover:border-studio-marigold"
              }`}
            >
              All Proxies ({videosCount})
            </button>
          </div>
        )}

        {/* Media Type Tabs */}
        <div className="grid grid-cols-4 gap-1 bg-studio-bg p-0.5 rounded-md border border-studio-border text-[11px]">
          <button
            onClick={() => setTab("clips")}
            className={`py-1 rounded flex items-center justify-center gap-1 ${tab === "clips" ? "bg-[#1E222B] text-white font-medium" : "text-slate-400 hover:text-slate-200"}`}
          >
            <Film className="w-3 h-3" />
            <span>{videosCount}</span>
          </button>
          <button
            onClick={() => setTab("photos")}
            className={`py-1 rounded flex items-center justify-center gap-1 ${tab === "photos" ? "bg-[#1E222B] text-white font-medium" : "text-slate-400 hover:text-slate-200"}`}
          >
            <ImageIcon className="w-3 h-3" />
            <span>{photosCount}</span>
          </button>
          <button
            onClick={() => setTab("audio")}
            className={`py-1 rounded flex items-center justify-center gap-1 ${tab === "audio" ? "bg-[#1E222B] text-white font-medium" : "text-slate-400 hover:text-slate-200"}`}
          >
            <Mic className="w-3 h-3" />
            <span>{audioAssets.length}</span>
          </button>
          <button
            onClick={() => setTab("graphics")}
            className={`py-1 rounded flex items-center justify-center gap-1 ${tab === "graphics" ? "bg-[#1E222B] text-white font-medium" : "text-slate-400 hover:text-slate-200"}`}
          >
            <Sparkles className="w-3 h-3" />
            <span>FX</span>
          </button>
        </div>

        {/* Search + Hide Talking */}
        {tab !== "graphics" && (
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter clips, pan, locked…"
                className="w-full bg-studio-bg border border-studio-border rounded pl-7 pr-2 py-1 text-[11px] text-slate-200 placeholder-slate-500 focus:outline-none focus:border-studio-marigold"
              />
            </div>
            {tab === "clips" && (
              <label className="text-[10px] text-slate-400 flex items-center gap-1 shrink-0 cursor-pointer">
                <input type="checkbox" checked={hideTalking} onChange={(e) => setHideTalking(e.target.checked)} />
                Scenic
              </label>
            )}
          </div>
        )}

        {(tab === "clips" || tab === "photos") && (
          <div className="text-[10px] text-slate-400 leading-snug">
            <strong className="text-slate-200">Click</strong> to scrub in <em>Media Bin Item</em> ·{" "}
            <strong className="text-studio-marigold">Right-click</strong> to swap into selected V1 slot.
          </div>
        )}
      </div>

      {/* FULL-HEIGHT SCROLLABLE CONTENT */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2">
        {(tab === "clips" || tab === "photos") && (
          <>
            {loadingProxies ? (
              <div className="text-center text-xs text-slate-400 py-8">Loading proxies…</div>
            ) : displayedVisuals.length === 0 ? (
              <div className="text-center text-xs text-slate-500 py-8">No matching proxies in this folder.</div>
            ) : (
              <div className="grid grid-cols-3 gap-1.5">
                {displayedVisuals.map((item) => {
                  const isActiveBin =
                    (xrayAssetId && xrayAssetId === item.assetId) ||
                    (xrayExternal && xrayExternal.proxyPath === item.proxyPath);
                  const inTimeline = usedAssetIds.has(item.assetId);
                  const frameUrl = `/api/frame?path=${encodeURIComponent(item.keyframePath || item.proxyPath)}&t=${
                    item.keyframePath || item.mediaType === "still_photo" ? "0.00" : item.suggestedInSec.toFixed(2)
                  }`;
                  return (
                    <div
                      key={`${item.sourceDayFolder}:${item.assetId}`}
                      onClick={() => previewTile(item)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setCtxMenu({
                          x: Math.min(e.clientX, window.innerWidth - 240),
                          y: Math.min(e.clientY, window.innerHeight - 160),
                          item,
                        });
                      }}
                      title={`${item.filename} (${item.clipDurationSec.toFixed(1)}s)${item.atomRole ? ` · ${item.atomRole}` : ""}\nClick to preview · Right-click to swap`}
                      className={`aspect-square relative rounded-md overflow-hidden border cursor-pointer bg-black group transition-all ${
                        isActiveBin
                          ? "border-studio-marigold ring-2 ring-studio-marigold/60"
                          : "border-studio-border hover:border-studio-marigold"
                      }`}
                    >
                      <img alt={item.filename} loading="lazy" src={frameUrl} className="w-full h-full object-cover" />
                      <span className="absolute top-1 left-1 px-1 rounded bg-black/75 text-[9px] font-mono text-white">
                        {item.mediaType === "still_photo" ? "IMG" : `${Math.round(item.clipDurationSec)}s`}
                      </span>
                      {inTimeline && (
                        <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-emerald-400 shadow" title="Used in timeline" />
                      )}
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/45 to-transparent px-1 pt-3 pb-0.5">
                        <div className="text-[9px] font-mono text-slate-100 truncate">
                          {item.filename.replace(/\.[^.]+$/, "")}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {tab === "audio" && (
          <div className="space-y-1.5">
            {audioAssets.map((a) => (
              <div key={a.id} className="rounded border border-studio-border bg-studio-bg p-2 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <div className="font-mono text-[11px] text-slate-200 truncate">{a.filename}</div>
                  <div className="text-[10px] text-slate-400">{a.kind}</div>
                </div>
                <button
                  onClick={() => void insertAudioAsset(a)}
                  className="px-2 py-1 rounded bg-[#1E222B] hover:bg-studio-marigold hover:text-black text-[10px] font-semibold flex items-center gap-1 shrink-0"
                >
                  <Volume2 className="w-3 h-3" /> Add
                </button>
              </div>
            ))}
          </div>
        )}

        {tab === "graphics" && (
          <div className="p-2 space-y-2 text-[11px] text-slate-300">
            {project && <BinIndexingHeader />}
            <div className="text-slate-400 text-[10px]">
              Use Tab 3 (<strong className="text-studio-marigold">Color &amp; FX Finish</strong>) for full-res 1080p per-clip color wheels, HSL, Dehaze, and Pure Halation glow.
            </div>
          </div>
        )}
      </div>

      {/* FLOATING RIGHT-CLICK CONTEXT MENU */}
      {ctxMenu && (
        <div
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          className="fixed z-50 w-60 rounded-lg border border-studio-marigold bg-studio-panel shadow-2xl p-1 text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-2.5 py-1 text-[10px] font-mono text-slate-400 border-b border-studio-border truncate">
            {ctxMenu.item.filename} ({ctxMenu.item.dayName})
          </div>
          <button
            disabled={!selectedV1Item}
            onClick={() => {
              const it = ctxMenu.item;
              setCtxMenu(null);
              void swapIntoSelectedSlot(it);
            }}
            className="w-full text-left px-2.5 py-2 rounded hover:bg-studio-marigold hover:text-black font-semibold flex items-center gap-1.5 disabled:opacity-40"
          >
            <Repeat2 className="w-3.5 h-3.5" />
            {selectedV1Item
              ? `Swap Into Slot (Keep ${(selectedV1Item.durationInFrames / fps).toFixed(2)}s)`
              : "Select a V1 Clip First to Swap"}
          </button>
          <button
            onClick={() => {
              const it = ctxMenu.item;
              setCtxMenu(null);
              previewTile(it);
            }}
            className="w-full text-left px-2.5 py-1.5 rounded hover:bg-studio-bg text-slate-200"
          >
            Scrub in Media Bin Item
          </button>
          <button
            onClick={() => {
              const it = ctxMenu.item;
              setCtxMenu(null);
              void appendVisualToTrack(it, "V1_MAIN");
            }}
            className="w-full text-left px-2.5 py-1.5 rounded hover:bg-studio-bg text-slate-200 flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Append to V1 Main
          </button>
          <button
            onClick={() => {
              const it = ctxMenu.item;
              setCtxMenu(null);
              void appendVisualToTrack(it, "V2_OVERLAY");
            }}
            className="w-full text-left px-2.5 py-1.5 rounded hover:bg-studio-bg text-slate-200 flex items-center gap-1.5"
          >
            <Layers className="w-3.5 h-3.5" /> Overlay on V2
          </button>
        </div>
      )}
    </aside>
  );
};
