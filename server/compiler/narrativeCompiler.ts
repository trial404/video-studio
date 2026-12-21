import path from "node:path";
import type { CleanShot, DayClipIndex, IndexedAsset } from "../../shared/clipIndexSchema";
import type { BeatShotRef, EditScript, EditorialBeat } from "../../shared/editIrSchema";
import { lintProject, type LintReport } from "../../shared/editorialLinter";
import {
  createEmptyProject,
  type AudioClipItem,
  type DepthTitleItem,
  type PhotoClipItem,
  type ProjectDocument,
  type TimelineItem,
  type VideoClipItem,
} from "../../shared/schema";

export interface CompileOptions {
  existingProject?: ProjectDocument;
  siblingUsedWindows?: Array<{ assetId: string; startSec: number; endSec: number; projectId: string }>;
}

export interface CompileResult {
  project: ProjectDocument;
  lint: LintReport;
  usedWindows: Array<{ assetId: string; startSec: number; endSec: number; projectId: string }>;
}

/** Merge multiple day/training clip_index.json files into one searchable index for cross-library compilation. */
export function mergeClipIndices(indices: DayClipIndex[]): DayClipIndex | undefined {
  if (indices.length === 0) return undefined;
  if (indices.length === 1) return indices[0];
  const mergedAssets: Record<string, IndexedAsset> = {};
  for (const idx of indices) {
    for (const [key, asset] of Object.entries(idx.assets)) {
      if (!mergedAssets[key]) {
        mergedAssets[key] = asset;
      } else {
        mergedAssets[`${path.basename(idx.dayFolder)}__${key}`] = asset;
      }
    }
  }
  return {
    ...indices[0],
    assets: mergedAssets,
  };
}

function findShot(
  index: DayClipIndex | undefined,
  selectId: string
): { asset: IndexedAsset; shot: CleanShot } | undefined {
  if (!index) return undefined;
  for (const asset of Object.values(index.assets)) {
    const shot = asset.cleanShots.find((s) => s.selectId === selectId);
    if (shot) return { asset, shot };
  }
  // Fallback: match direct assetId (convenient for still photos or single-shot clips)
  const direct = index.assets[selectId];
  if (direct && direct.cleanShots.length > 0) {
    return { asset: direct, shot: direct.cleanShots[0] };
  }
  return undefined;
}

function pickCleanShotByKeywords(
  index: DayClipIndex | undefined,
  keywords: string[],
  usedSelectIds: Set<string>,
  avoidScale?: string
): { asset: IndexedAsset; shot: CleanShot } | undefined {
  if (!index) return undefined;
  const kwLower = keywords.map((k) => k.toLowerCase());
  const candidates: Array<{ asset: IndexedAsset; shot: CleanShot; score: number }> = [];
  for (const asset of Object.values(index.assets)) {
    for (const shot of asset.cleanShots) {
      if (usedSelectIds.has(shot.selectId)) continue;
      if (shot.hasTalkingFace) continue; // Never place talking-face clips under VO!
      const hay = `${shot.description} ${shot.keywords.join(" ")}`.toLowerCase();
      let score = kwLower.reduce((s, k) => s + (hay.includes(k) ? 2 : 0), 0);
      if (avoidScale && shot.shotScale !== avoidScale) score += 1;
      if (shot.cleanOutSec - shot.cleanInSec >= 1.5) score += 0.5;
      candidates.push({ asset, shot, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0];
}

function computePeakWindowFrames(
  shot: CleanShot,
  targetFrames: number,
  fps: number,
  anchorMode: "peak" | "start" | "impact" = "peak"
): { trimBeforeFrames: number; durationInFrames: number } {
  const cleanInF = Math.round(shot.cleanInSec * fps);
  const cleanOutF = Math.max(cleanInF + 1, Math.round(shot.cleanOutSec * fps));
  const maxAvail = cleanOutF - cleanInF;
  const durF = Math.min(maxAvail, Math.max(1, targetFrames));
  if (anchorMode === "start") {
    return { trimBeforeFrames: cleanInF, durationInFrames: durF };
  }
  const peakF = Math.round(shot.visualPeakSec * fps);
  let startF = Math.max(cleanInF, peakF - Math.round(durF / 2));
  if (startF + durF > cleanOutF) {
    startF = Math.max(cleanInF, cleanOutF - durF);
  }
  return { trimBeforeFrames: startF, durationInFrames: durF };
}

export function compileNarrativeEdit(
  script: EditScript,
  index?: DayClipIndex,
  opts: CompileOptions = {}
): CompileResult {
  const fps = script.fps || 24;
  const doc = createEmptyProject({
    projectId: script.episodeId,
    title: script.title || script.episodeId,
    dayFolder: script.dayFolder,
    rawDayFolder: script.rawDayFolder || script.dayFolder,
    editDir: script.editDir,
    fps,
  });

  if (opts.existingProject) {
    doc.revision = opts.existingProject.revision + 1;
    doc.editorialReview = structuredClone(opts.existingProject.editorialReview);
    if (opts.existingProject.meta.gradedClipsByClipId) {
      doc.meta.gradedClipsByClipId = structuredClone(opts.existingProject.meta.gradedClipsByClipId);
    }
    if (opts.existingProject.meta.colorStripManifestPath) {
      doc.meta.colorStripManifestPath = opts.existingProject.meta.colorStripManifestPath;
    }
    if (opts.existingProject.meta.wgpuOptical) {
      doc.meta.wgpuOptical = structuredClone(opts.existingProject.meta.wgpuOptical);
    }
    if (opts.existingProject.meta.opticalFinish && !script.opticalFinish) {
      doc.meta.opticalFinish = structuredClone(opts.existingProject.meta.opticalFinish);
    }
  }

  // Domain-agnostic metadata propagation
  doc.meta.domain = script.domain ?? "outdoor";
  if (script.letterboxAspect !== undefined) doc.meta.letterboxAspect = script.letterboxAspect;
  if (script.opticalFinish) doc.meta.opticalFinish = script.opticalFinish;
  if (script.conceptBriefPath) doc.meta.conceptBriefPath = script.conceptBriefPath;
  if (script.audioDesign.dualStemTrendingExport) doc.meta.dualStemTrendingExport = true;
  if (script.referenceId && !doc.references.pinnedRefIds.includes(script.referenceId)) {
    doc.references.pinnedRefIds.push(script.referenceId);
  }

  // 3-Tier Audio Defaults (domain-agnostic)
  doc.audioMix = {
    targetLufs: -14.0,
    truePeakDb: -1.5,
    musicDuckUnderSpeech: 0.45,
    airBedAssetId: script.audioDesign.biomeBed === "none" ? undefined : script.audioDesign.biomeBed,
    airBedGainDb: script.audioDesign.biomeBedGainDb ?? -26.0,
  };
  doc.subtitleStyle.yPercent = 68;

  // Preserve any humanLocked items keyed by sourceBeatId or itemId
  const lockedByBeat = new Map<string, TimelineItem[]>();
  if (opts.existingProject) {
    for (const tr of opts.existingProject.tracks) {
      for (const it of tr.items) {
        if (it.humanLocked && it.sourceBeatId) {
          const arr = lockedByBeat.get(it.sourceBeatId) ?? [];
          arr.push(structuredClone(it));
          lockedByBeat.set(it.sourceBeatId, arr);
        }
      }
    }
  }

  const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
  const v3 = doc.tracks.find((t) => t.id === "V3_TITLES")!;
  const a1 = doc.tracks.find((t) => t.id === "A1_LIVE")!;
  const a2 = doc.tracks.find((t) => t.id === "A2_VO")!;
  const a3 = doc.tracks.find((t) => t.id === "A3_MUSIC")!;
  const a4 = doc.tracks.find((t) => t.id === "A4_SFX")!;

  const usedSelectIds = new Set<string>();
  const usedWindows: Array<{ assetId: string; startSec: number; endSec: number; projectId: string }> = [];
  let cursorF = 0;
  let prevScale: string | undefined;
  let lastBreathEndF = 0;

  const ensureAsset = (asset: IndexedAsset) => {
    if (!doc.assets[asset.assetId]) {
      const isPhoto = asset.mediaType === "still_photo";
      doc.assets[asset.assetId] = {
        id: asset.assetId,
        filename: asset.filename,
        kind: isPhoto ? "photo" : "video",
        proxyPath: asset.proxyPath,
        durationFrames: isPhoto ? 1 : Math.max(1, Math.round(asset.durationSec * fps)),
        sourceFps: asset.sourceFps ?? fps,
        width: isPhoto ? 1080 : 540,
        height: isPhoto ? 1920 : 960,
      };
    }
  };

  const ensureDirectAsset = (ref: BeatShotRef, fallbackId: string, neededEndF: number): { id: string; isPhoto: boolean } => {
    const assetPath = ref.assetPath!;
    const ext = path.extname(assetPath).toLowerCase();
    const isPhoto = ref.kind === "photo" || [".jpg", ".jpeg", ".png", ".heic", ".webp"].includes(ext);
    const id = ref.assetId || path.parse(assetPath).name || fallbackId;
    if (!doc.assets[id]) {
      doc.assets[id] = {
        id,
        filename: path.basename(assetPath),
        kind: isPhoto ? "photo" : "video",
        proxyPath: assetPath,
        ...(ref.masterPath ? { masterPath: ref.masterPath } : {}),
        durationFrames: isPhoto ? 1 : Math.max(neededEndF + fps, fps * 10),
        sourceFps: fps,
        width: 1080,
        height: 1920,
      };
    } else if (!isPhoto) {
      doc.assets[id].durationFrames = Math.max(doc.assets[id].durationFrames, neededEndF + 4);
      if (ref.masterPath && !doc.assets[id].masterPath) {
        doc.assets[id].masterPath = ref.masterPath;
      }
    }
    return { id, isPhoto };
  };

  const voOffsets = new Map<string, number>();
  const pushBeat = (beat: EditorialBeat) => {
    // Preserve human-locked beat items verbatim if present
    const lockedItems = lockedByBeat.get(beat.beatId);
    if (lockedItems && lockedItems.length > 0) {
      let maxEnd = cursorF;
      for (const li of lockedItems) {
        const tr = doc.tracks.find((t) => t.id === li.trackId);
        if (tr) tr.items.push(li);
        if ("assetId" in li && li.assetId && opts.existingProject?.assets[li.assetId] && !doc.assets[li.assetId]) {
          doc.assets[li.assetId] = structuredClone(opts.existingProject.assets[li.assetId]);
        }
        maxEnd = Math.max(maxEnd, li.startFrame + li.durationInFrames);
      }
      cursorF = maxEnd;
      return;
    }

    const beatStartF = cursorF;
    const totalBeatF = Math.max(fps, Math.round((beat.targetDurationSec ?? 3.2) * fps));

    // Photo reveal or stack (>2.8s gets subtle 2-step crop motion so DEAD_STATIC_PHOTO_HOLD never triggers)
    if (beat.kind === "photo_reveal_or_stack" && beat.photoAssetIds.length > 0) {
      const pid = beat.photoAssetIds[0];
      if (!doc.assets[pid]) {
        doc.assets[pid] = {
          id: pid,
          filename: path.basename(pid),
          kind: "photo",
          proxyPath: pid,
          durationFrames: 1,
          width: 1080,
          height: 1920,
        };
      }
      const pItem: PhotoClipItem = {
        id: `v1_${beat.beatId}`,
        trackId: "V1_MAIN",
        type: "photo",
        assetId: pid,
        startFrame: beatStartF,
        durationInFrames: totalBeatF,
        transform: { scale: 1, xPct: 0, yPct: 0 },
        kenBurns: {
          startScale: 1.0,
          endScale: 1.08,
          startXPct: 0,
          startYPct: 0,
          endXPct: 0,
          endYPct: -1.5,
        },
        sourceBeatId: beat.beatId,
      };
      v1.items.push(pItem);
      cursorF += totalBeatF;
      return;
    }

    // Resolve shots (explicit or keyword-matched with scale contrast)
    const shotRefs: BeatShotRef[] =
      beat.shots.length > 0
        ? beat.shots
        : (() => {
            const picked = pickCleanShotByKeywords(index, beat.keywords, usedSelectIds, prevScale);
            return picked
              ? [{ selectId: picked.shot.selectId, anchorMode: "peak" as const, kenBurns: "none" as const }]
              : [];
          })();

    if (shotRefs.length === 0) {
      return;
    }

    const perShotF = Math.max(4, Math.round(totalBeatF / shotRefs.length));
    let localCursor = beatStartF;

    for (let i = 0; i < shotRefs.length; i++) {
      const ref = shotRefs[i];
      const reqF =
        ref.durationFrames ??
        (ref.durationSec ? Math.max(1, Math.round(ref.durationSec * fps)) : perShotF);

      // Path A: Direct external / cross-library file shot (supports ConceptBrief foils, mixed-day assets, stills)
      if (ref.assetPath && !ref.selectId) {
        const trimBeforeFrames = Math.round((ref.inSec ?? 0) * fps);
        const rate = ref.playbackRate ?? 1;
        const neededEndF = trimBeforeFrames + Math.round(reqF * rate);
        const { id: directId, isPhoto } = ensureDirectAsset(ref, `${beat.beatId}_${i}`, neededEndF);

        if (isPhoto) {
          const needsKb = ref.kenBurns !== "none" || reqF / fps > 2.8;
          const pItem: PhotoClipItem = {
            id: `v1_${beat.beatId}_${i}`,
            trackId: "V1_MAIN",
            type: "photo",
            assetId: directId,
            startFrame: localCursor,
            durationInFrames: reqF,
            transform: { scale: 1, xPct: 0, yPct: 0 },
            ...(needsKb
              ? {
                  kenBurns: {
                    startScale: ref.kenBurns === "subtle_pull_out" ? 1.06 : 1.0,
                    endScale: ref.kenBurns === "subtle_pull_out" ? 1.0 : 1.06,
                    startXPct: 0,
                    startYPct: 0,
                    endXPct: 0,
                    endYPct: 0,
                  },
                }
              : {}),
            ...(ref.whySelected ? { whySelected: ref.whySelected } : {}),
            sourceBeatId: beat.beatId,
          };
          v1.items.push(pItem);
        } else {
          const vItem: VideoClipItem = {
            id: `v1_${beat.beatId}_${i}`,
            trackId: "V1_MAIN",
            type: "video",
            assetId: directId,
            startFrame: localCursor,
            durationInFrames: reqF,
            trimBeforeFrames,
            playbackRate: rate,
            transform: { scale: 1, xPct: 0, yPct: 0 },
            ...(ref.kenBurns !== "none"
              ? {
                  kenBurns: {
                    startScale: ref.kenBurns === "subtle_push_in" ? 1.0 : 1.05,
                    endScale: ref.kenBurns === "subtle_push_in" ? 1.05 : 1.0,
                    startXPct: 0,
                    startYPct: 0,
                    endXPct: 0,
                    endYPct: 0,
                  },
                }
              : {}),
            ...(ref.whySelected ? { whySelected: ref.whySelected } : {}),
            sourceBeatId: beat.beatId,
          };
          v1.items.push(vItem);
          usedWindows.push({
            assetId: directId,
            startSec: trimBeforeFrames / fps,
            endSec: (trimBeforeFrames + Math.round(reqF * rate)) / fps,
            projectId: script.episodeId,
          });

          if (ref.includeAudio || beat.kind === "external_foil_clip" || beat.kind === "live_breakout_jl") {
            const fadeF = Math.max(2, Math.round(0.08 * fps));
            const liveItem: AudioClipItem = {
              id: `a1_${beat.beatId}_${i}`,
              trackId: "A1_LIVE",
              type: "audio",
              assetId: directId,
              startFrame: localCursor,
              durationInFrames: reqF,
              trimBeforeFrames,
              gainDb: ref.audioGainDb ?? 0,
              fadeInFrames: fadeF,
              fadeOutFrames: fadeF,
              dspProfile: "raw_sfx",
              linkedVideoClipId: vItem.id,
              sourceBeatId: beat.beatId,
            };
            vItem.linkedAudioClipId = liveItem.id;
            a1.items.push(liveItem);
            lastBreathEndF = Math.max(lastBreathEndF, localCursor + reqF);
          }
        }

        localCursor += reqF;
        continue;
      }

      // Path B: Indexed clip_index.json shot (video OR still_photo!)
      const found = ref.selectId ? findShot(index, ref.selectId) : undefined;
      if (!found) continue;
      usedSelectIds.add(found.shot.selectId);
      ensureAsset(found.asset);
      prevScale = found.shot.shotScale;

      if (found.asset.mediaType === "still_photo") {
        const needsKb = ref.kenBurns !== "none" || reqF / fps > 2.8;
        const pItem: PhotoClipItem = {
          id: `v1_${beat.beatId}_${i}`,
          trackId: "V1_MAIN",
          type: "photo",
          assetId: found.asset.assetId,
          startFrame: localCursor,
          durationInFrames: reqF,
          transform: { scale: 1, xPct: 0, yPct: 0 },
          ...(needsKb
            ? {
                kenBurns: {
                  startScale: ref.kenBurns === "subtle_pull_out" ? 1.06 : 1.0,
                  endScale: ref.kenBurns === "subtle_pull_out" ? 1.0 : 1.06,
                  startXPct: 0,
                  startYPct: 0,
                  endXPct: 0,
                  endYPct: 0,
                },
              }
            : {}),
          ...(ref.whySelected ? { whySelected: ref.whySelected } : {}),
          sourceBeatId: beat.beatId,
        };
        v1.items.push(pItem);
        localCursor += reqF;
        continue;
      }

      const rate = ref.playbackRate ?? 1;
      const { trimBeforeFrames, durationInFrames } =
        typeof ref.inSec === "number"
          ? { trimBeforeFrames: Math.round(ref.inSec * fps), durationInFrames: reqF }
          : computePeakWindowFrames(found.shot, reqF, fps, ref.anchorMode);

      const vItem: VideoClipItem = {
        id: `v1_${beat.beatId}_${i}`,
        trackId: "V1_MAIN",
        type: "video",
        assetId: found.asset.assetId,
        startFrame: localCursor,
        durationInFrames,
        trimBeforeFrames,
        playbackRate: rate,
        transform: { scale: 1, xPct: 0, yPct: 0 },
        ...(ref.kenBurns !== "none"
          ? {
              kenBurns: {
                startScale: ref.kenBurns === "subtle_push_in" ? 1.0 : 1.05,
                endScale: ref.kenBurns === "subtle_push_in" ? 1.05 : 1.0,
                startXPct: 0,
                startYPct: 0,
                endXPct: 0,
                endYPct: 0,
              },
            }
          : {}),
        ...(ref.whySelected ? { whySelected: ref.whySelected } : {}),
        sourceBeatId: beat.beatId,
      };
      v1.items.push(vItem);
      usedWindows.push({
        assetId: found.asset.assetId,
        startSec: trimBeforeFrames / fps,
        endSec: (trimBeforeFrames + Math.round(durationInFrames * rate)) / fps,
        projectId: script.episodeId,
      });

      // Clean B-roll texture audio (-25 dB, 250ms cosine fade-in/out; muted if wind_contaminated or pure music lane)
      if (
        found.shot.audioClass !== "wind_contaminated" &&
        beat.kind !== "live_breakout_jl" &&
        beat.kind !== "rhythmic_texture_burst" &&
        script.lane !== "lane_3" &&
        script.lane !== "lane_7"
      ) {
        const fadeF = Math.max(4, Math.round(0.25 * fps));
        const ambItem: AudioClipItem = {
          id: `a4_${beat.beatId}_${i}`,
          trackId: "A4_SFX",
          type: "audio",
          assetId: found.asset.assetId,
          startFrame: localCursor,
          durationInFrames,
          trimBeforeFrames,
          gainDb: -25,
          fadeInFrames: fadeF,
          fadeOutFrames: fadeF,
          dspProfile: "raw_sfx",
          sourceBeatId: beat.beatId,
        };
        a4.items.push(ambItem);
      }

      // Live breakout J-cut audio (8-frame pre-lap + 250ms crossfade)
      if (beat.kind === "live_breakout_jl" && i === 0) {
        const preLap = Math.min(localCursor, trimBeforeFrames, beat.jlPreLapFrames ?? 8);
        const fadeF = Math.max(6, Math.round(0.25 * fps));
        const liveItem: AudioClipItem = {
          id: `a1_${beat.beatId}`,
          trackId: "A1_LIVE",
          type: "audio",
          assetId: found.asset.assetId,
          startFrame: localCursor - preLap,
          durationInFrames: durationInFrames + preLap,
          trimBeforeFrames: Math.max(0, trimBeforeFrames - preLap),
          gainDb: 0,
          fadeInFrames: fadeF,
          fadeOutFrames: fadeF,
          dspProfile: found.shot.audioClass === "wind_contaminated" ? "live_trail_48k" : "raw_sfx",
          sourceBeatId: beat.beatId,
        };
        liveItem.linkedVideoClipId = vItem.id;
        vItem.linkedAudioClipId = liveItem.id;
        a1.items.push(liveItem);
      }

      localCursor += durationInFrames;
    }

    // VO spine with J/L offset (or explicit voPath + voStartOffsetSec for ConceptBriefs) & 200ms+ breath spacing
    const voKey = beat.voAssetId || beat.voPath;
    if (voKey) {
      const voFilePath = beat.voPath || beat.voAssetId!;
      const explicitOffsetF =
        typeof beat.voStartOffsetSec === "number"
          ? Math.round(beat.voStartOffsetSec * fps)
          : 8;
      const voStart = Math.max(lastBreathEndF + Math.round(0.26 * fps), beatStartF + explicitOffsetF);
      const voDur =
        typeof beat.voDurationSec === "number"
          ? Math.max(1, Math.round(beat.voDurationSec * fps))
          : Math.max(fps, localCursor - beatStartF - explicitOffsetF);
      const voTrimF =
        typeof beat.voInSec === "number"
          ? Math.round(beat.voInSec * fps)
          : voOffsets.get(voKey) ?? 0;

      if (!doc.assets[voKey]) {
        doc.assets[voKey] = {
          id: voKey,
          filename: path.basename(voFilePath),
          kind: "vo",
          proxyPath: voFilePath,
          durationFrames: voTrimF + voDur + fps,
          sourceFps: fps,
          width: 0,
          height: 0,
        };
      }
      if (typeof beat.voInSec !== "number") {
        voOffsets.set(voKey, voTrimF + voDur);
      }
      doc.assets[voKey].durationFrames = Math.max(doc.assets[voKey].durationFrames, voTrimF + voDur);
      a2.items.push({
        id: `a2_${beat.beatId}`,
        trackId: "A2_VO",
        type: "audio",
        assetId: voKey,
        startFrame: voStart,
        durationInFrames: voDur,
        trimBeforeFrames: voTrimF,
        gainDb: 0,
        fadeInFrames: Math.max(2, Math.round(0.08 * fps)),
        fadeOutFrames: Math.max(4, Math.round(0.15 * fps)),
        dspProfile: "voiceover_clean",
        sourceBeatId: beat.beatId,
      });
      lastBreathEndF = voStart + voDur;
    }

    cursorF = localCursor;
  };

  for (const scene of script.scenes) {
    for (const beat of scene.beats) {
      pushBeat(beat);
    }
    if (scene.breathAfterSec && scene.breathAfterSec > 0) {
      lastBreathEndF = Math.max(lastBreathEndF, cursorF + Math.round(scene.breathAfterSec * fps));
    }
  }

  // Optional static centered micro-caption on V3_TITLES (e.g. Ref #17 "the art of pausing for a while")
  if (script.microTitle && cursorF > 0) {
    const tStartF = Math.round((script.microTitle.startSec ?? 0) * fps);
    const tEndF =
      typeof script.microTitle.endSec === "number"
        ? Math.min(cursorF, Math.round(script.microTitle.endSec * fps))
        : cursorF;
    if (tEndF > tStartF) {
      const targetClipId = v1.items[0]?.id || "v1_0";
      const titleItem: DepthTitleItem = {
        id: "v3_micro_title",
        trackId: "V3_TITLES",
        type: "depth_title",
        targetVideoClipId: targetClipId,
        startFrame: tStartF,
        durationInFrames: tEndF - tStartF,
        headline: script.microTitle.text,
        maskMode: "none",
        depthCutoff: 0.5,
        depthFeather: 0.04,
        animation: "fade_track_wide",
        typography: {
          fontFamily: "Avenir Next",
          headlineSizePx: script.microTitle.fontSizePx,
          yPercent: script.microTitle.yPercent,
          colorHex: script.microTitle.colorHex,
          opacity: 0.96,
        },
      };
      v3.items.push(titleItem);
    }
  }

  // Optional room-tone / ambience bed file across timeline (e.g. mountain wind or indoor room tone)
  if (script.audioDesign.biomeBedPath && cursorF > 0) {
    const bedId = `bed_${script.audioDesign.biomeBed}`;
    doc.assets[bedId] = {
      id: bedId,
      filename: path.basename(script.audioDesign.biomeBedPath),
      kind: "sfx",
      proxyPath: script.audioDesign.biomeBedPath,
      durationFrames: cursorF,
      sourceFps: fps,
      width: 0,
      height: 0,
    };
    a4.items.push({
      id: "a4_biome_bed_main",
      trackId: "A4_SFX",
      type: "audio",
      assetId: bedId,
      startFrame: 0,
      durationInFrames: cursorF,
      trimBeforeFrames: 0,
      gainDb: script.audioDesign.biomeBedGainDb ?? -22,
      fadeInFrames: Math.round(fps * 0.4),
      fadeOutFrames: Math.round(fps * 0.6),
      dspProfile: "raw_sfx",
    });
  }

  // Score bed across full timeline (respects explicit scoreGainDb or defaults to -23 dB under voice / -2 dB for pure music lanes)
  if (script.audioDesign.scorePath && cursorF > 0) {
    const scoreId = script.audioDesign.scoreAssetId || "score_main";
    const defaultScoreDb = script.lane === "lane_3" || script.lane === "lane_7" ? -2 : -23;
    doc.assets[scoreId] = {
      id: scoreId,
      filename: path.basename(script.audioDesign.scorePath),
      kind: "music",
      proxyPath: script.audioDesign.scorePath,
      durationFrames: cursorF,
      sourceFps: fps,
      width: 0,
      height: 0,
    };
    a3.items.push({
      id: "a3_score_main",
      trackId: "A3_MUSIC",
      type: "audio",
      assetId: scoreId,
      startFrame: 0,
      durationInFrames: cursorF,
      trimBeforeFrames: 0,
      gainDb: script.audioDesign.scoreGainDb ?? defaultScoreDb,
      fadeInFrames: Math.round(fps * 0.5),
      fadeOutFrames: Math.round(fps * 1.2),
      dspProfile: "music_rhodes_bed",
    });
  }

  if (opts.existingProject) {
    const prevV1 = opts.existingProject.tracks.find((t) => t.id === "V1_MAIN");
    if (prevV1) {
      for (const item of v1.items) {
        if ((item.type === "video" || item.type === "photo") && !item.wgpuGrade) {
          const prevMatch = prevV1.items.find(
            (p) =>
              (p.type === "video" || p.type === "photo") &&
              p.assetId === item.assetId &&
              ((item.sourceBeatId && p.sourceBeatId === item.sourceBeatId) || p.id === item.id)
          );
          if (prevMatch && (prevMatch.type === "video" || prevMatch.type === "photo")) {
            if (prevMatch.wgpuGrade) item.wgpuGrade = structuredClone(prevMatch.wgpuGrade);
            if (prevMatch.grade && !item.grade) item.grade = structuredClone(prevMatch.grade);
          }
        }
      }
    }
  }

  const lint = lintProject(doc, {
    lane: script.lane,
    clipIndex: index,
    siblingUsedWindows: opts.siblingUsedWindows,
  });

  return { project: doc, lint, usedWindows };
}

/**
 * Elastic Multi-VO Batch Permuter:
 * Takes 1 day's visual script + 3-5 VO files, rotates a unique 0:00-0:03 cold hook shot
 * per variant to defeat Meta perceptual duplicate hashing, and compiles each variant.
 */
export function compileVoPermutations(
  baseScript: EditScript,
  voPaths: string[],
  index: DayClipIndex
): CompileResult[] {
  const hookPool: string[] = [];
  for (const asset of Object.values(index.assets)) {
    for (const cs of asset.cleanShots) {
      if (!cs.hasTalkingFace && cs.cleanOutSec - cs.cleanInSec >= 2.5) {
        hookPool.push(cs.selectId);
      }
    }
  }

  return voPaths.map((voPath, idx) => {
    const cloned = structuredClone(baseScript);
    cloned.episodeId = `${baseScript.episodeId}__vo_v${idx + 1}`;
    cloned.editDir = path.join(path.dirname(baseScript.editDir), cloned.episodeId);
    if (cloned.scenes[0]?.beats[0] && hookPool.length > 0) {
      const hookSelect = hookPool[idx % hookPool.length];
      cloned.scenes[0].beats[0].shots = [
        { selectId: hookSelect, durationSec: 2.8, anchorMode: "peak", kenBurns: "subtle_push_in" },
      ];
    }
    for (const scene of cloned.scenes) {
      for (const beat of scene.beats) {
        if (beat.voAssetId) beat.voAssetId = voPath;
      }
    }
    return compileNarrativeEdit(cloned, index);
  });
}
