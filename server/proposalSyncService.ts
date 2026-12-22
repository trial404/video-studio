import fs from "node:fs";
import path from "node:path";
import type { CleanShot, DayClipIndex, IndexedAsset, YapCandidate } from "../shared/clipIndexSchema";
import {
  resolveDeterministicProposalId,
  type ContentDomain,
  type DeterministicProposalId,
  type ProposalIdentityInput,
} from "../shared/proposalId";
import {
  createEmptyProject,
  ProjectDocumentSchema,
  type MediaAsset,
  type PhotoClipItem,
  type ProjectDocument,
  type StudioOp,
  type TimelineItem,
  type VideoClipItem,
} from "../shared/schema";
import { applyReferenceAudioContract } from "./compiler/referenceAudioHelper";
import { attachBlankSlotAsset } from "./compiler/blankTemplateHelper";
import { populateStoryTimeline } from "./compiler/storyProposalBuilder";
import { compileYapTrialReels } from "./compiler/yapMinerCompiler";
import { RAW_VIDEOS_ROOT, RAW_VOLUME_ROOT } from "./config";
import { mineYaps, normalizeYapIdAlias, type DayDiscoveryBoard, type DiscoveredRefMatch, type MatchedRefSlot } from "./discoveryEngine";
import { readClipIndex } from "./indexOrchestrator";
import { CURIOSITY_EDITS_ROOT, FITNESS_EDITS_ROOT, HRP_EDITS_ROOT, PAPER_EXPLAINERS_ROOT, projectStore } from "./projectStore";
import { REPO_ROOT, runPythonJob } from "./pythonBridge";

const FPS = 30;
const IMAGE_RE = /\.(jpg|jpeg|png|webp|heic)$/i;
const toF = (sec: number) => Math.max(0, Math.round(sec * FPS));

export interface ResolvedProposalPaths extends DeterministicProposalId {
  domainRootDir: string;
  groupOutRoot: string;
  editDir: string;
  projectJsonPath: string;
  rawDayFolder: string;
}

function isStillMedia(proxyPath: string, asset?: IndexedAsset): boolean {
  if (/\.(mp4|mov|m4v)$/i.test(proxyPath || asset?.filename || "")) return false;
  return asset?.mediaType === "still_photo" || IMAGE_RE.test(proxyPath || asset?.filename || "");
}

function domainRootFor(domain: ContentDomain): string {
  if (domain === "fitness") return FITNESS_EDITS_ROOT;
  if (domain === "reflection") return CURIOSITY_EDITS_ROOT;
  if (domain === "explainer") return PAPER_EXPLAINERS_ROOT;
  return HRP_EDITS_ROOT;
}

export function resolveProposalPaths(input: ProposalIdentityInput): ResolvedProposalPaths {
  const det = resolveDeterministicProposalId(input);
  const domainRootDir = domainRootFor(det.domain);
  const groupOutRoot = path.join(domainRootDir, det.groupSlug);
  const editDir = path.join(groupOutRoot, det.proposalSlug);
  const projectJsonPath = path.join(editDir, "project.json");

  const leaf = path.basename(path.resolve(input.dir));
  const domainRaw = path.join(RAW_VOLUME_ROOT, det.domain, leaf);
  const rawDayFolder =
    det.domain !== "outdoor" && fs.existsSync(domainRaw) ? domainRaw : path.join(RAW_VIDEOS_ROOT, leaf);
  const normDir = path.resolve(input.dir);
  const normRaw = path.resolve(rawDayFolder);
  if (normRaw === normDir || /(?:^|[\\/])[^\\/]*-proxies(?:[\\/]|$)/i.test(normRaw)) {
    throw new Error(`Invariant #2 violation: rawDayFolder (${normRaw}) must point under RAW_VOLUME_ROOT, never proxies.`);
  }
  return { ...det, domainRootDir, groupOutRoot, editDir, projectJsonPath, rawDayFolder };
}

function namespaceCrossDayAssetId(dir: string, sourceDayFolder: string | undefined, assetId: string): string {
  return sourceDayFolder && sourceDayFolder !== dir
    ? `${path.basename(sourceDayFolder).replace(/[^a-z0-9]+/gi, "_")}__${assetId}`
    : assetId;
}

function copyReferencedAssets(srcDoc: ProjectDocument, dstDoc: ProjectDocument, item: TimelineItem): void {
  if ("assetId" in item && typeof item.assetId === "string" && srcDoc.assets[item.assetId]) {
    dstDoc.assets[item.assetId] = structuredClone(srcDoc.assets[item.assetId]);
  }
  if (item.type === "graphic" && Array.isArray(item.assetIds)) {
    for (const aid of item.assetIds) {
      if (srcDoc.assets[aid]) dstDoc.assets[aid] = structuredClone(srcDoc.assets[aid]);
    }
  }
}

function carryForwardFinishMeta(existing: ProjectDocument, dst: ProjectDocument): void {
  dst.revision = existing.revision + 1;
  dst.editorialReview = structuredClone(existing.editorialReview);
  if (existing.meta.wgpuOptical) dst.meta.wgpuOptical = structuredClone(existing.meta.wgpuOptical);
  if (existing.meta.opticalFinish) dst.meta.opticalFinish = structuredClone(existing.meta.opticalFinish);
  if (existing.meta.gradedClipsByClipId) dst.meta.gradedClipsByClipId = structuredClone(existing.meta.gradedClipsByClipId);
  if (existing.meta.colorStripManifestPath) dst.meta.colorStripManifestPath = existing.meta.colorStripManifestPath;
}

function normalizeDocForIdempotency(doc: ProjectDocument): string {
  const copy = structuredClone(doc) as Record<string, unknown>;
  delete copy.revision;
  delete copy.updatedAt;
  return JSON.stringify(copy);
}

function hasUserTimelineOrFinishWork(doc: ProjectDocument): boolean {
  if (doc.revision > 1 || doc.meta.wgpuOptical || doc.meta.opticalFinish) return true;
  return doc.tracks.some((tr) =>
    tr.items.some((it) => Boolean(it.humanLocked || ((it.type === "video" || it.type === "photo") && (it.wgpuGrade || it.grade))))
  );
}

function buildMediaAsset(id: string, filename: string, proxyPath: string, isStill: boolean, durFrames: number, fps = FPS): MediaAsset {
  return isStill
    ? { id, filename, kind: "photo", proxyPath, masterPath: proxyPath, durationFrames: 1, width: 1080, height: 1920 }
    : { id, filename, kind: "video", proxyPath, durationFrames: Math.max(1, durFrames), sourceFps: fps, width: 540, height: 960 };
}

export async function upsertReferenceProposalProject(params: {
  dir: string;
  board: DayDiscoveryBoard;
  idx: DayClipIndex;
  refId?: string;
  framingMode?: "auto_ref" | "cinema_5_4" | "cinema_4_3" | "full_9_16";
  hookText?: string;
  flaggedSlotIndices?: number[];
  domain?: ContentDomain;
  allowManualTemplate?: boolean;
  blankTemplate?: boolean;
}) {
  const { dir, board, idx } = params;
  const match = board.referenceMatches.find((r) => r.refId === params.refId);
  if (!match?.slots.length) throw new Error("Reference match not found.");
  if (!match.aiCastReady && !params.allowManualTemplate && !params.blankTemplate) {
    throw new Error(
      `Reference "${match.title}" has no verified multimodal blueprint + AI cast yet. Blind-JS reference rendering is disabled — commit an AI cast via studio_commit_day_audit first.`
    );
  }

  const target = resolveProposalPaths({ dir, domain: params.domain, kind: "reference", refId: match.refId });
  const doc = createEmptyProject({
    projectId: target.projectId,
    title: `${board.dayName} × ${match.title}`,
    dayFolder: dir,
    rawDayFolder: target.rawDayFolder,
    editDir: target.editDir,
    fps: FPS,
  });
  doc.meta.domain = target.domain;
  doc.subtitleStyle.yPercent = 68;
  doc.references.pinnedRefIds = [match.refId];
  doc.meta.letterboxAspect =
    params.framingMode === "full_9_16" ? 0
    : params.framingMode === "cinema_4_3" ? 1.333
    : params.framingMode === "cinema_5_4" ? 1.22
    : match.letterboxAspect || 0;
  doc.meta.gradeMode = "none";

  const flaggedSet = Array.isArray(params.flaggedSlotIndices) ? new Set(params.flaggedSlotIndices) : null;
  const explicitHook = typeof params.hookText === "string" && params.hookText.trim().length > 0;
  const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
  let curF = 0;

  match.slots.forEach((s, i) => {
    const durF = Math.max(2, toF(s.durationSec));
    const isBlankSlot = Boolean(params.blankTemplate || s.unfilled || !s.assetId);
    let itemObj: VideoClipItem | PhotoClipItem;
    if (isBlankSlot) {
      const blankAssetId = attachBlankSlotAsset(doc);
      itemObj = {
        id: `slot_${i + 1}`, trackId: "V1_MAIN", sourceBeatId: `ref_slot_${i}`, startFrame: curF, durationInFrames: durF,
        type: "video", assetId: blankAssetId, trimBeforeFrames: 0, playbackRate: 1, needsChange: true,
        label: s.roleLabel ? `BLANK · ${s.roleLabel.slice(0, 34)}` : `BLANK · Slot #${i + 1}`,
        transform: { scale: 1.0, xPct: 0, yPct: 0, focalX: 0.5, focalY: 0.45 },
      };
    } else {
      const crossIdx = s.sourceDayFolder && s.sourceDayFolder !== dir ? readClipIndex(s.sourceDayFolder) : idx;
      const idxAsset = crossIdx?.assets[s.assetId] ?? idx.assets[s.assetId];
      const still = s.mediaType === "still_photo" || isStillMedia(s.proxyPath, idxAsset);
      const docAssetId = namespaceCrossDayAssetId(dir, s.sourceDayFolder, s.assetId);
      if (!doc.assets[docAssetId]) {
        doc.assets[docAssetId] = buildMediaAsset(docAssetId, s.filename, s.proxyPath, still, toF(idxAsset?.durationSec ?? s.clipDurationSec ?? s.sourceOutSec + 2));
      }
      const shotMeta = (idxAsset?.cleanShots.find((cs) => cs.selectId === s.selectId) ?? {}) as { focalX?: number; focalY?: number };
      const common = {
        id: `slot_${i + 1}`, trackId: "V1_MAIN" as const, sourceBeatId: `ref_slot_${i}`, startFrame: curF, durationInFrames: durF,
        transform: { scale: 1.0, xPct: 0, yPct: 0, focalX: shotMeta.focalX ?? 0.5, focalY: shotMeta.focalY ?? 0.45 },
        ...(s.humanLocked || s.selectId.startsWith("manual_") ? { humanLocked: true } : {}),
        ...(flaggedSet?.has(i) ? { needsChange: true } : {}),
      };
      itemObj = still
        ? { ...common, type: "photo", assetId: docAssetId, ...(durF / FPS > 2.6 ? { kenBurns: { startScale: 1.0, endScale: 1.05, startXPct: 0, startYPct: 0, endXPct: 0, endYPct: 0 } } : {}) }
        : { ...common, type: "video", assetId: docAssetId, trimBeforeFrames: toF(s.sourceInSec), playbackRate: s.playbackRate ?? 1 };
    }

    const rawHookStr = explicitHook ? params.hookText!.trim() : match.hasIntroTextHold ? match.defaultHookText : "";
    const hkWords = rawHookStr.split("|").map((w) => w.trim()).filter(Boolean);
    if (i === 0 && match.hasIntroTextHold && hkWords.length >= 2) {
      itemObj.poeticHook = { words: hkWords };
      const v3 = doc.tracks.find((t) => t.id === "V3_TITLES");
      if (v3 && v3.items.length === 0) {
        v3.items.push({
          id: "v3_intro_hook",
          trackId: "V3_TITLES",
          type: "depth_title",
          targetVideoClipId: itemObj.id,
          startFrame: Math.min(8, Math.floor(durF * 0.1)),
          durationInFrames: Math.max(24, durF - Math.min(12, Math.floor(durF * 0.12))),
          maskMode: "none",
          depthCutoff: 0.5,
          depthFeather: 0.04,
          headline: hkWords.join(" "),
          animation: "fade_track_wide",
          typography: { fontFamily: "Georgia", headlineSizePx: 54, yPercent: 45, colorHex: "#F8F6F0", opacity: 0.96 },
          label: `Title: ${hkWords.join(" ")}`,
        });
      }
    }
    v1.items.push(itemObj);
    curF += durF;
  });

  applyReferenceAudioContract({
    doc,
    idx,
    refVideoPath: match.refVideoPath,
    audioContract: match.audioContract,
    refAudioLufs: match.refAudioLufs,
    durationFrames: curF,
    fps: FPS,
  });

  const existing = await projectStore.getProject(target.projectId);
  if (existing) {
    carryForwardFinishMeta(existing, doc);
    if (!params.framingMode && existing.meta.letterboxAspect !== undefined) {
      doc.meta.letterboxAspect = existing.meta.letterboxAspect;
    }
    const prevV1 = existing.tracks.find((t) => t.id === "V1_MAIN");
    if (prevV1) {
      const mergedV1: TimelineItem[] = [];
      let tlCur = 0;
      for (let i = 0; i < v1.items.length; i++) {
        const freshItem = v1.items[i] as VideoClipItem | PhotoClipItem;
        const beatKey = `ref_slot_${i}`;
        const prevSlot = prevV1.items.find((it) => it.sourceBeatId === beatKey || it.id === `slot_${i + 1}`) as
          | VideoClipItem
          | PhotoClipItem
          | undefined;
        if (prevSlot?.humanLocked) {
          const kept = structuredClone(prevSlot);
          kept.startFrame = tlCur;
          kept.sourceBeatId = beatKey;
          if (flaggedSet !== null) {
            if (flaggedSet.has(i)) kept.needsChange = true;
            else delete kept.needsChange;
          }
          copyReferencedAssets(existing, doc, kept);
          mergedV1.push(kept);
          tlCur += kept.durationInFrames;
        } else {
          if (prevSlot && prevSlot.assetId === freshItem.assetId) {
            if (prevSlot.wgpuGrade) freshItem.wgpuGrade = structuredClone(prevSlot.wgpuGrade);
            if (prevSlot.grade) freshItem.grade = structuredClone(prevSlot.grade);
            if (prevSlot.gradeMode) freshItem.gradeMode = prevSlot.gradeMode;
            if (prevSlot.transitionIn) freshItem.transitionIn = structuredClone(prevSlot.transitionIn);
            if (existing.assets[freshItem.assetId]?.cache) {
              doc.assets[freshItem.assetId].cache = structuredClone(existing.assets[freshItem.assetId].cache);
            }
          }
          freshItem.startFrame = tlCur;
          mergedV1.push(freshItem);
          tlCur += freshItem.durationInFrames;
        }
      }
      v1.items = mergedV1;
      curF = tlCur;
    }

    for (const nextTrack of doc.tracks) {
      if (nextTrack.id === "V1_MAIN") continue;
      const prevTrack = existing.tracks.find((t) => t.id === nextTrack.id);
      if (!prevTrack?.items.length) continue;
      if (nextTrack.id === "V3_TITLES") {
        const freshHook = nextTrack.items.find((it) => it.id === "v3_intro_hook");
        const preserved = prevTrack.items
          .filter((it) => it.id !== "v3_intro_hook" || it.humanLocked || !explicitHook)
          .map((it) => structuredClone(it));
        if (explicitHook && freshHook && !preserved.some((it) => it.id === "v3_intro_hook")) preserved.push(freshHook);
        for (const it of preserved) copyReferencedAssets(existing, doc, it);
        nextTrack.items = preserved.sort((a, b) => a.startFrame - b.startFrame);
      } else {
        const existingIds = new Set(nextTrack.items.map((it) => it.id));
        for (const prevIt of prevTrack.items) {
          if (prevIt.id === "a3_ref" && !prevIt.humanLocked) continue;
          const cloned = structuredClone(prevIt);
          copyReferencedAssets(existing, doc, cloned);
          nextTrack.items = existingIds.has(cloned.id)
            ? nextTrack.items.map((x) => (x.id === cloned.id ? cloned : x))
            : [...nextTrack.items, cloned];
        }
        const a3Ref = nextTrack.items.find((it) => it.id === "a3_ref" && !it.humanLocked);
        if (a3Ref && curF > 0) a3Ref.durationInFrames = curF;
        nextTrack.items.sort((a, b) => a.startFrame - b.startFrame);
      }
    }
  }

  const parsed = ProjectDocumentSchema.parse(doc);
  if (existing && normalizeDocForIdempotency(existing) === normalizeDocForIdempotency(parsed)) {
    const existingPath = (await projectStore.resolveProjectPath(target.projectId)) ?? target.projectJsonPath;
    return {
      project: existing,
      projectJsonPath: existingPath,
      editDir: target.editDir,
      groupOutRoot: target.groupOutRoot,
      match: match as DiscoveredRefMatch,
      created: false,
    };
  }
  const upserted = await projectStore.upsertProjectDocument(parsed, {
    actor: "agent",
    summary: existing ? `Synced ${parsed.meta.title}` : `Created ${parsed.meta.title}`,
  });
  return {
    project: upserted.project,
    projectJsonPath: upserted.projectJsonPath,
    editDir: target.editDir,
    groupOutRoot: target.groupOutRoot,
    match: match as DiscoveredRefMatch,
    created: upserted.created,
  };
}

export async function upsertYapProposalProject(params: {
  dir: string;
  yapId?: string;
  board?: DayDiscoveryBoard;
  idx?: DayClipIndex;
  fps?: 24 | 30;
  domain?: ContentDomain;
}) {
  const idx = params.idx ?? readClipIndex(params.dir);
  if (!idx) throw new Error(`No clip_index.json in ${params.dir}`);
  const wantId = params.yapId || "";
  const normWantId = normalizeYapIdAlias(wantId);
  const fromBoard = params.board?.minedYaps.find((y) => normalizeYapIdAlias(y.yapId) === normWantId);
  let resolvedYap: YapCandidate | null = fromBoard
    ? {
        yapId: normWantId, assetId: fromBoard.assetId, inSec: fromBoard.inSec, outSec: fromBoard.outSec,
        hookLine: fromBoard.hookLine, corePoint: fromBoard.corePoint,
        internalTrimRangesSec: fromBoard.internalTrimRangesSec, windContaminated: fromBoard.windContaminated,
      }
    : null;
  if (!resolvedYap) {
    for (const a of Object.values(idx.assets)) {
      const yc = a.yapCandidates.find((c) => normalizeYapIdAlias(c.yapId) === normWantId);
      if (yc) {
        resolvedYap = { ...yc, yapId: normWantId };
        break;
      }
    }
  }
  if (!resolvedYap) {
    const mined = mineYaps(idx).find((y) => normalizeYapIdAlias(y.yapId) === normWantId);
    if (mined) {
      resolvedYap = {
        yapId: normWantId, assetId: mined.assetId, inSec: mined.inSec, outSec: mined.outSec,
        hookLine: mined.hookLine, corePoint: mined.corePoint,
        internalTrimRangesSec: mined.internalTrimRangesSec, windContaminated: mined.windContaminated,
      };
    }
  }
  if (!resolvedYap) throw new Error(`Yap ${wantId || "(missing)"} not found.`);

  const target = resolveProposalPaths({ dir: params.dir, domain: params.domain, kind: "yap", yapId: resolvedYap.yapId });
  const existing = await projectStore.getProject(target.projectId);
  if (existing && hasUserTimelineOrFinishWork(existing)) {
    const projectJsonPath = (await projectStore.resolveProjectPath(target.projectId)) ?? target.projectJsonPath;
    return { project: existing, projectJsonPath, editDir: target.editDir, groupOutRoot: target.groupOutRoot, hookLine: resolvedYap.hookLine };
  }

  const cloned: DayClipIndex = structuredClone(idx);
  if (!cloned.assets[resolvedYap.assetId]) throw new Error(`Asset ${resolvedYap.assetId} missing from index.`);
  cloned.assets[resolvedYap.assetId].yapCandidates = [resolvedYap];
  const comp = compileYapTrialReels(params.dir, target.groupOutRoot, cloned, params.fps ?? FPS).find(
    (c) => c.yapId === resolvedYap!.yapId
  );
  if (!comp) throw new Error(`Short candidate ${resolvedYap.yapId} is outside 12–75s or could not compile.`);

  comp.project.projectId = target.projectId;
  comp.project.meta.editDir = target.editDir;
  comp.project.meta.rawDayFolder = target.rawDayFolder;
  comp.project.meta.domain = target.domain;
  comp.project.subtitleStyle.yPercent = 68;
  if (existing) carryForwardFinishMeta(existing, comp.project);
  const parsed = ProjectDocumentSchema.parse(comp.project);
  if (existing && normalizeDocForIdempotency(existing) === normalizeDocForIdempotency(parsed)) {
    const projectJsonPath = (await projectStore.resolveProjectPath(target.projectId)) ?? target.projectJsonPath;
    return { project: existing, projectJsonPath, editDir: target.editDir, groupOutRoot: target.groupOutRoot, hookLine: resolvedYap.hookLine };
  }
  const saved = await projectStore.upsertProjectDocument(parsed, {
    actor: "agent",
    summary: existing ? `Synced ${parsed.meta.title}` : `Created ${parsed.meta.title}`,
  });
  return { project: saved.project, projectJsonPath: saved.projectJsonPath, editDir: target.editDir, groupOutRoot: target.groupOutRoot, hookLine: resolvedYap.hookLine };
}

export async function upsertStoryProposalProject(params: {
  dir: string;
  board: DayDiscoveryBoard;
  idx: DayClipIndex;
  kind: "live_story" | "vo_scratch" | "vo_recorded" | "emergent_story";
  storyId?: string;
  title?: string;
  scriptText?: string;
  rawVoPath?: string | null;
  takeIndex?: number;
  isScenicEligibleFn: (asset: IndexedAsset, shot: CleanShot) => boolean;
  domain?: ContentDomain;
}) {
  const { dir, board, idx } = params;
  const matchedPkg =
    params.kind === "live_story"
      ? board.storyPackages.find((p) => p.kind === "live_trail_cut")
      : board.storyPackages.find((p) => params.storyId && p.storyId === params.storyId) ??
        board.storyPackages.find(
          (p) =>
            params.title &&
            (p.title.trim().toLowerCase() === params.title.trim().toLowerCase() ||
              p.variations.some((v) => v.label.trim().toLowerCase() === params.title!.trim().toLowerCase()))
        ) ??
        board.storyPackages.find((p) => p.kind !== "live_trail_cut");

  const canonicalStoryId =
    params.kind === "live_story" ? "live_trail_doc" : params.storyId || matchedPkg?.storyId || params.title || "vo_scratch";
  const target = resolveProposalPaths({
    dir, domain: params.domain, kind: params.kind, storyId: canonicalStoryId, title: params.title, takeIndex: params.takeIndex,
  });

  const existing = await projectStore.getProject(target.projectId);
  if (existing && !params.rawVoPath && hasUserTimelineOrFinishWork(existing)) {
    const projectJsonPath = (await projectStore.resolveProjectPath(target.projectId)) ?? target.projectJsonPath;
    return { project: existing, projectJsonPath, editDir: target.editDir, title: existing.meta.title };
  }

  const broll = Object.values(idx.assets)
    .filter((a) => !isStillMedia(a.proxyPath, a) && fs.existsSync(a.proxyPath) && !a.proxyPath.startsWith(RAW_VOLUME_ROOT))
    .flatMap((a) =>
      a.cleanShots
        .filter((s) => params.isScenicEligibleFn(a, s) && Math.min(s.cleanOutSec, a.durationSec) - s.cleanInSec >= 1.5)
        .map((s) => ({ a, s }))
    );

  let title = params.title || matchedPkg?.title || `${board.dayName} · Day Recap`;
  let doc: ProjectDocument;
  if (params.kind === "live_story") {
    if (!matchedPkg?.liveSegments?.length) throw new Error("No live segments.");
    title = `${board.dayName} · Live Trail Story`;
    doc = createEmptyProject({ projectId: target.projectId, title, dayFolder: dir, rawDayFolder: target.rawDayFolder, editDir: target.editDir, fps: FPS });
    doc.meta.domain = target.domain;
    doc.subtitleStyle.yPercent = 68;
    const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
    const a1 = doc.tracks.find((t) => t.id === "A1_LIVE")!;
    let curF = 0, bIdx = 0;
    matchedPkg.liveSegments.forEach((seg, si) => {
      const segF = Math.max(45, toF(seg.outSec - seg.inSec));
      if (!doc.assets[seg.assetId]) {
        doc.assets[seg.assetId] = buildMediaAsset(seg.assetId, seg.filename, seg.proxyPath, false, toF(idx.assets[seg.assetId]?.durationSec ?? seg.outSec + 2));
      }
      a1.items.push({
        id: `a1_${si}`, type: "audio", trackId: "A1_LIVE", assetId: seg.assetId, startFrame: curF, durationInFrames: segF,
        trimBeforeFrames: toF(seg.inSec), gainDb: 0, fadeInFrames: 5, fadeOutFrames: 8, dspProfile: "voiceover_clean",
      });
      const camF = si === 0 && broll.length ? Math.min(75, segF) : 0;
      if (camF > 0) {
        v1.items.push({
          id: `v1_cam_${si}`, trackId: "V1_MAIN", type: "video", assetId: seg.assetId, startFrame: curF, durationInFrames: camF,
          trimBeforeFrames: toF(seg.inSec), playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 },
        });
      }
      let remF = segF - camF + (si < matchedPkg.liveSegments!.length - 1 ? 45 : 0);
      let vCur = curF + camF;
      while (remF > 0 && broll.length) {
        const p = broll[bIdx++ % broll.length];
        if (!doc.assets[p.a.assetId]) doc.assets[p.a.assetId] = buildMediaAsset(p.a.assetId, p.a.filename, p.a.proxyPath, false, toF(p.a.durationSec));
        const takeF = Math.min(remF, Math.min(96, Math.max(42, toF(Math.min(p.s.cleanOutSec, p.a.durationSec) - p.s.cleanInSec))));
        v1.items.push({
          id: `v1_b_${si}_${bIdx}`, trackId: "V1_MAIN", type: "video", assetId: p.a.assetId, startFrame: vCur, durationInFrames: takeF,
          trimBeforeFrames: toF(p.s.cleanInSec), playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 },
        });
        vCur += takeF; remF -= takeF;
      }
      curF = vCur;
    });
  } else {
    const auditStory =
      board.dayAudit?.emergentStories.find((s) => s.conceptId === canonicalStoryId) ??
      board.dayAudit?.emergentStories.find((s) => params.title && s.title.trim().toLowerCase() === params.title.trim().toLowerCase());

    let polished: string | null = null;
    const baseSec = auditStory?.estimatedSec ?? Math.round(((params.scriptText || "").split(/\s+/).length || 100) / 2.4);
    let totF = toF(Math.max(20, Math.min(120, baseSec)));
    if (params.rawVoPath) {
      if (!broll.length) throw new Error("No B-roll shots available.");
      polished = path.join(REPO_ROOT, "data", "cache", "voice-takes", `${target.projectId}.wav`);
      fs.mkdirSync(path.dirname(polished), { recursive: true });
      await runPythonJob({ script: "vo_polisher.py", subcommand: "polish", args: { inputPath: params.rawVoPath, outputPath: polished }, jobType: "vo-polish" });
      const info = await runPythonJob<{ durationSec: number }>({ script: "vo_polisher.py", subcommand: "audit-only", args: { inputPath: polished }, jobType: "vo-audit" });
      totF = Math.max(90, toF(info.durationSec + 1.6));
      title = `${board.dayName} · VO #${(params.takeIndex ?? 0) + 1} (${path.basename(params.rawVoPath)})`;
    } else if (!params.title && params.kind === "vo_scratch") {
      title = `${board.dayName} · Visual Scratch Cut`;
    }
    doc = createEmptyProject({ projectId: target.projectId, title, dayFolder: dir, rawDayFolder: target.rawDayFolder, editDir: target.editDir, fps: FPS });
    doc.meta.domain = target.domain;
    doc.subtitleStyle.yPercent = 68;
    const storyBuild = populateStoryTimeline({
      doc,
      idx,
      broll,
      auditStory,
      totF,
      fps: FPS,
      takeIndex: params.takeIndex,
      hasPolishedVo: Boolean(polished),
      buildAsset: buildMediaAsset,
    });
    if (polished && fs.existsSync(polished)) {
      const timelineEndF = Math.max(totF, storyBuild.endFrame);
      doc.assets.vo_m = { id: "vo_m", kind: "vo", filename: path.basename(polished), proxyPath: polished, durationFrames: timelineEndF, width: 0, height: 0 };
      const a2 = doc.tracks.find((t) => t.id === "A2_VO")!;
      const breakouts = [...storyBuild.liveBreakoutWindows].sort((a, b) => a.startFrame - b.startFrame);
      if (breakouts.length === 0) {
        a2.items.push({
          id: "a2_m", type: "audio", trackId: "A2_VO", assetId: "vo_m", startFrame: 12, durationInFrames: Math.max(30, timelineEndF - 20),
          trimBeforeFrames: 0, gainDb: 0, fadeInFrames: 4, fadeOutFrames: 10, dspProfile: "voiceover_clean",
        });
      } else {
        // Split VO around live trail quote breakouts with 6f breath margin so VO never talks over A1_LIVE
        const breathF = 6;
        let tlStart = 12;
        let voOffset = 0;
        let segIdx = 0;
        for (const win of breakouts) {
          const segEnd = Math.max(tlStart, win.startFrame - breathF);
          const segDur = segEnd - tlStart;
          if (segDur >= 15) {
            a2.items.push({
              id: `a2_m_${segIdx++}`, type: "audio", trackId: "A2_VO", assetId: "vo_m",
              startFrame: tlStart, durationInFrames: segDur, trimBeforeFrames: voOffset,
              gainDb: 0, fadeInFrames: 4, fadeOutFrames: 6, dspProfile: "voiceover_clean",
            });
            voOffset += segDur;
          }
          tlStart = Math.max(tlStart, win.endFrame + breathF);
        }
        const tailDur = Math.max(0, timelineEndF - 8 - tlStart);
        if (tailDur >= 15) {
          a2.items.push({
            id: `a2_m_${segIdx++}`, type: "audio", trackId: "A2_VO", assetId: "vo_m",
            startFrame: tlStart, durationInFrames: tailDur, trimBeforeFrames: voOffset,
            gainDb: 0, fadeInFrames: 4, fadeOutFrames: 10, dspProfile: "voiceover_clean",
          });
        }
      }
    }
  }

  if (existing) carryForwardFinishMeta(existing, doc);
  const parsed = ProjectDocumentSchema.parse(doc);
  if (existing && !params.rawVoPath && normalizeDocForIdempotency(existing) === normalizeDocForIdempotency(parsed)) {
    const projectJsonPath = (await projectStore.resolveProjectPath(target.projectId)) ?? target.projectJsonPath;
    return { project: existing, projectJsonPath, editDir: target.editDir, title: existing.meta.title };
  }
  const saved = await projectStore.upsertProjectDocument(parsed, {
    actor: "agent",
    summary: existing ? `Synced ${parsed.meta.title}` : `Created ${parsed.meta.title}`,
  });
  return { project: saved.project, projectJsonPath: saved.projectJsonPath, editDir: target.editDir, title };
}

export async function syncTab1SlotToProject(params: {
  dir: string;
  refId: string;
  slotIndex: number;
  updatedSlot: { assetId: string; proxyPath?: string; sourceDayFolder?: string; sourceInSec: number; sourceOutSec: number; durationSec?: number };
  asset?: IndexedAsset;
  isStill: boolean;
}): Promise<ProjectDocument | null> {
  const target = resolveProposalPaths({ dir: params.dir, kind: "reference", refId: params.refId });
  const existing = await projectStore.getProject(target.projectId);
  if (!existing) return null;

  const beatKey = `ref_slot_${params.slotIndex}`;
  const prevItem = existing.tracks.find((t) => t.id === "V1_MAIN")?.items.find(
    (it) => it.sourceBeatId === beatKey || it.id === `slot_${params.slotIndex + 1}`
  );
  if (!prevItem) return existing;

  const fps = existing.meta.fps || FPS;
  const proxyPath = params.updatedSlot.proxyPath || params.asset?.proxyPath || "";
  const docAssetId = namespaceCrossDayAssetId(params.dir, params.updatedSlot.sourceDayFolder, params.updatedSlot.assetId);
  const filename = params.asset?.filename ?? path.basename(proxyPath);
  const durFrames = Math.round((params.asset?.durationSec ?? Math.max(params.updatedSlot.durationSec ?? 2, params.updatedSlot.sourceOutSec + 2)) * fps);
  const resolvedMediaAsset: MediaAsset = {
    ...buildMediaAsset(docAssetId, filename, proxyPath, params.isStill, durFrames, fps),
    ...(existing.assets[docAssetId]?.cache ? { cache: existing.assets[docAssetId].cache } : {}),
  };

  const ops: StudioOp[] = [{ op: "upsert_asset", asset: resolvedMediaAsset }];
  const nextType = params.isStill ? "photo" : "video";
  const sameAsset = "assetId" in prevItem && prevItem.assetId === docAssetId;
  const trimF = Math.max(0, Math.round(params.updatedSlot.sourceInSec * fps));

  if (prevItem.type === nextType) {
    ops.push({
      op: "update_item",
      itemId: prevItem.id,
      patch: params.isStill
        ? { assetId: docAssetId, sourceBeatId: beatKey, humanLocked: true, needsChange: false, ...(sameAsset ? {} : { wgpuGrade: undefined, grade: undefined }) }
        : { assetId: docAssetId, trimBeforeFrames: trimF, sourceBeatId: beatKey, humanLocked: true, needsChange: false, ...(sameAsset ? {} : { wgpuGrade: undefined, grade: undefined, stabilizedPath: undefined, bakedRampPath: undefined }) },
    });
  } else {
    ops.push({ op: "delete_item", itemId: prevItem.id, deleteLinkedAudio: false });
    const hook = (prevItem.type === "video" || prevItem.type === "photo") && prevItem.poeticHook ? { poeticHook: prevItem.poeticHook } : {};
    const common = {
      id: prevItem.id, trackId: "V1_MAIN" as const, assetId: docAssetId, sourceBeatId: beatKey,
      startFrame: prevItem.startFrame, durationInFrames: prevItem.durationInFrames, humanLocked: true, needsChange: false,
      transform: { scale: 1, xPct: 0, yPct: 0, focalX: 0.5, focalY: 0.45 }, ...hook,
    };
    const replacement: VideoClipItem | PhotoClipItem = params.isStill
      ? { ...common, type: "photo", ...(prevItem.durationInFrames / fps > 2.6 ? { kenBurns: { startScale: 1, endScale: 1.05, startXPct: 0, startYPct: 0, endXPct: 0, endYPct: 0 } } : {}) }
      : { ...common, type: "video", trimBeforeFrames: trimF, playbackRate: 1 };
    ops.push({ op: "insert_item", trackId: "V1_MAIN", item: replacement });
  }

  const applied = await projectStore.applyOperations(target.projectId, {
    actor: "user",
    ops,
    summary: `Tab 1 swapped slot ${params.slotIndex + 1} to ${resolvedMediaAsset.filename}`,
  });
  return applied.project ?? existing;
}

export function overlayLinkedProjectOntoBoard(dir: string, board: DayDiscoveryBoard, idx: DayClipIndex): void {
  for (const match of board.referenceMatches) {
    const target = resolveProposalPaths({ dir, kind: "reference", refId: match.refId });
    const linked = projectStore.peekProjectSync(target.projectId, target.projectJsonPath);
    if (!linked) continue;
    match.linkedProjectId = linked.projectId;
    match.linkedRevision = linked.revision;
    const fps = linked.meta.fps || FPS;
    const v1 = linked.tracks.find((t) => t.id === "V1_MAIN");
    if (!v1) continue;
    match.slots = match.slots.map((s): MatchedRefSlot => {
      const v1Item = v1.items.find((it) => it.sourceBeatId === `ref_slot_${s.slotIndex}` || it.id === `slot_${s.slotIndex + 1}`);
      if (!v1Item || (v1Item.type !== "video" && v1Item.type !== "photo")) return s;
      const assetMeta = linked.assets[v1Item.assetId];
      const rawAid = idx.assets[v1Item.assetId] ? v1Item.assetId : v1Item.assetId.includes("__") ? v1Item.assetId.split("__").slice(1).join("__") : v1Item.assetId;
      const durSec = Number((v1Item.durationInFrames / fps).toFixed(3));
      const inSec = v1Item.type === "video" ? Number(((v1Item.trimBeforeFrames ?? 0) / fps).toFixed(3)) : 0;
      const nextKf = rawAid !== s.assetId ? idx.assets[rawAid]?.cleanShots[0]?.keyframePath : s.keyframePath;
      return {
        ...s, assetId: rawAid, filename: assetMeta?.filename ?? s.filename, proxyPath: assetMeta?.proxyPath ?? s.proxyPath,
        mediaType: v1Item.type === "photo" ? "still_photo" : "video_clip", keyframePath: nextKf,
        startSec: Number((v1Item.startFrame / fps).toFixed(3)), durationSec: durSec,
        sourceInSec: inSec, sourceOutSec: Number((inSec + durSec).toFixed(3)),
        humanLocked: Boolean(v1Item.humanLocked), needsChange: Boolean(v1Item.needsChange),
      };
    });
    match.uniqueAssetsUsed = new Set(match.slots.map((x) => x.assetId)).size;
    match.durationSec = Number(match.slots.reduce((sum, x) => sum + x.durationSec, 0).toFixed(1));
    match.sampleThumbs = match.slots.slice(0, 4).map((x) => ({
      path: x.keyframePath || x.proxyPath,
      sec: x.keyframePath || x.mediaType === "still_photo" ? 0 : Number((x.sourceInSec + x.durationSec * 0.5).toFixed(2)),
      mediaType: x.mediaType,
    }));
  }

  for (const yap of board.minedYaps) {
    const target = resolveProposalPaths({ dir, kind: "yap", yapId: yap.yapId });
    const linked = projectStore.peekProjectSync(target.projectId, target.projectJsonPath);
    if (linked) { yap.linkedProjectId = linked.projectId; yap.linkedRevision = linked.revision; }
  }

  for (const pkg of board.storyPackages) {
    const kind = pkg.kind === "live_trail_cut" ? "live_story" : pkg.kind === "emergent_story" ? "emergent_story" : "vo_scratch";
    const target = resolveProposalPaths({ dir, kind, storyId: pkg.storyId, title: pkg.title });
    const linked = projectStore.peekProjectSync(target.projectId, target.projectJsonPath);
    if (linked) { pkg.linkedProjectId = linked.projectId; pkg.linkedRevision = linked.revision; }
  }
}
