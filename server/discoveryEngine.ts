import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createEmptyProject, ProjectDocumentSchema, type ProjectDocument } from "../shared/schema";
import { ReferenceCardSchema, type ReferenceCard } from "../shared/refSchema";
import type { CleanShot, DayClipIndex, IndexedAsset, YapCandidate } from "../shared/clipIndexSchema";
import type { DayAudit, TokenLedger } from "../shared/dayAuditSchema";
import { runEphemeralAgent } from "./agentRunner";
import { readDailiesManifest, readDayAudit, readHandoffReport, readTokenLedger, writeDayAudit } from "./dayAuditStore";
import { readClipIndex, startIndexJob } from "./indexOrchestrator";
import { RAW_VIDEOS_ROOT, RAW_VOLUME_ROOT } from "./config";
import { HRP_EDITS_ROOT, REFERENCES_ROOT } from "./projectStore";
import { REPO_ROOT, runPythonJob } from "./pythonBridge";
import { compileYapTrialReels } from "./compiler/yapMinerCompiler";
import { jobManager } from "./jobManager";
import { buildRenderStages, renderProjectVideo } from "./remotionRenderer";

const FPS = 30;
const toF = (sec: number) => Math.max(0, Math.round(sec * FPS));

export interface MatchedRefSlot {
  slotIndex: number; startSec: number; durationSec: number; transition: string;
  selectId: string; assetId: string; filename: string; proxyPath: string;
  sourceDayFolder?: string;
  clipDurationSec?: number;
  mediaType?: "video_clip" | "still_photo";
  atomRole?: string; motionClass?: string; keyframePath?: string;
  roleLabel?: string; reason?: string;
  sourceInSec: number; sourceOutSec: number; score: number;
}
export interface DiscoveredRefMatch {
  refId: string; title: string; refVideoPath: string; rotation: number;
  durationSec: number; totalSlots: number; matchedSlots: number; uniqueAssetsUsed: number;
  fitScore: number; fitBadge: "STRONG_FIT" | "GOOD_FIT" | "LOW_FIT" | "NEEDS_STAGE_B";
  stageBVerified: boolean;
  aiCastReady: boolean;
  physicsCompatible?: boolean; aiReason?: string;
  letterboxAspect: number; hasIntroTextHold: boolean; defaultHookText: string;
  pacingSummary: string; sampleThumbs: Array<{ path: string; sec: number; mediaType?: "video_clip" | "still_photo" }>; slots: MatchedRefSlot[];
}
export interface DiscoveredYap {
  yapId: string; assetId: string; filename: string; proxyPath: string;
  inSec: number; outSec: number; rawDurationSec: number; tightenedDurationSec: number;
  cutDeadAirSec: number; hookLine: string; corePoint: string; windContaminated: boolean;
  liveAudioWatchability?: number; aiRank?: number; aiReason?: string;
  internalTrimRangesSec: Array<[number, number]>; previewWords: Array<{ word: string; removed: boolean }>;
}
export interface StoryPitchVariation {
  variationId: string; label: string; hookHeadline: string; scriptText: string; estimatedSec: number;
}
export interface DiscoveredStoryPackage {
  storyId: string; kind: "live_trail_cut" | "vo_concept" | "emergent_story"; title: string; angleSummary: string;
  category?: string; formatHint?: string;
  badge: string; estimatedSec: number;
  liveSegments?: Array<{ assetId: string; filename: string; proxyPath: string; inSec: number; outSec: number; text: string }>;
  variations: StoryPitchVariation[];
  matchedBrollPreview: Array<{ selectId: string; assetId: string; filename: string; path: string; inSec: number; outSec: number }>;
}
export interface AtomStatsSummary {
  lockedLiving: number;
  walkThroughStatic: number;
  forwardWalk: number;
  midPan: number;
  silentHuman: number;
  talkingBites: number;
  stills: number;
}
export interface DayDiscoveryBoard {
  dayFolder: string; dayName: string; indexed: boolean; stageBCommitted: boolean;
  rawClipCount: number; stillCount: number;
  cleanSubShotCount: number; talkingClipCount: number; transcriptSummary: string;
  layer1Warnings: string[];
  handoffReport: Record<string, unknown> | null;
  dayAudit: DayAudit | null;
  tokenLedger: TokenLedger;
  dailiesManifest: Record<string, unknown> | null;
  atomStats: AtomStatsSummary;
  referenceMatches: DiscoveredRefMatch[]; minedYaps: DiscoveredYap[]; storyPackages: DiscoveredStoryPackage[];
}

const MOTION_ALIASES: Record<string, string[]> = {
  locked_living: ["locked_living_texture", "walk_through_static", "static_subject", "still_photo"],
  push_in: ["forward_walk"], tilt_up: ["tilt_up_reveal"], pan_left: ["pan_left"], pan_right: ["pan_right"],
};

export function ensureGranularSubShots(_dir: string, idx: DayClipIndex): DayClipIndex {
  const alreadyCarved = Object.values(idx.assets).some((a) =>
    a.cleanShots.some((s) => Boolean(s.atomRole))
  );
  if (alreadyCarved) return idx;

  // Pure in-memory fallback only for legacy pre-atom indices (zero fs.writeFileSync on GET)
  let upgraded = false;
  const scales: CleanShot["shotScale"][] = ["wide_scale", "pov_walk", "medium_subject", "tight_detail"];
  const nextAssets: Record<string, IndexedAsset> = {};
  for (const [aid, asset] of Object.entries(idx.assets)) {
    if (asset.cleanShots.length === 1 && !asset.cleanShots[0].hasTalkingFace) {
      const s = asset.cleanShots[0];
      const span = Math.min(s.cleanOutSec, asset.durationSec) - s.cleanInSec;
      if (span > 5.2) {
        const nParts = Math.min(8, maxInt(2, Math.round(span / 3.5)));
        const step = span / nParts;
        nextAssets[aid] = {
          ...asset,
          cleanShots: Array.from({ length: nParts }, (_, k) => {
            const w0 = Number((s.cleanInSec + k * step).toFixed(2));
            const w1 = Number((s.cleanInSec + (k + 1) * step).toFixed(2));
            const mid = Number((w0 + 0.52 * (w1 - w0)).toFixed(2));
            return {
              ...s,
              selectId: `${asset.assetId}_s${String(k + 1).padStart(2, "0")}`,
              cleanInSec: w0,
              visualPeakSec: s.visualPeakSec >= w0 && s.visualPeakSec <= w1 ? s.visualPeakSec : mid,
              cleanOutSec: w1,
              shotScale: s.motionClass === "forward_walk" ? (k % 2 === 0 ? "pov_walk" : "wide_scale") : scales[k % scales.length],
              description: `${asset.assetId} · ${s.motionClass.replace(/_/g, " ")} (${w0}s–${w1}s)`,
            };
          }),
        };
        upgraded = true;
        continue;
      }
    }
    nextAssets[aid] = asset;
  }
  return upgraded ? { ...idx, assets: nextAssets } : idx;
}
function maxInt(a: number, b: number) { return a > b ? a : b; }

function loadAllDeepReferences(): ReferenceCard[] {
  const cardsDir = path.join(REFERENCES_ROOT, "cards");
  if (!fs.existsSync(cardsDir)) return [];
  const out: ReferenceCard[] = [];
  for (const e of fs.readdirSync(cardsDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const p = path.join(cardsDir, e.name, "ref.json");
    if (!fs.existsSync(p)) continue;
    try {
      const c = ReferenceCardSchema.parse(JSON.parse(fs.readFileSync(p, "utf-8")));
      if (c.telemetry?.cuts?.length && fs.existsSync(c.files.excerptProxyPath)) out.push(c);
    } catch {}
  }
  return out;
}

const IMAGE_RE = /\.(jpg|jpeg|png|webp|heic)$/i;
function isStillAsset(asset: IndexedAsset, _shot?: CleanShot): boolean {
  if (/\.(mp4|mov|m4v)$/i.test(asset.proxyPath || asset.filename || "")) return false;
  return (
    asset.mediaType === "still_photo" ||
    IMAGE_RE.test(asset.proxyPath || asset.filename || "")
  );
}

export function isScenicEligible(asset: IndexedAsset, shot: CleanShot): boolean {
  if (shot.hasTalkingFace || (shot as any).isSideways) return false;
  if (shot.visualTier === "SKIP_FILLER") return false;
  if (shot.atomRole === "selfie_speech_bite") return false;
  if (shot.confidenceFlag === "CONFIRMED_TALKING_CLIP") return false;
  if (shot.confidenceFlag === "AMBIGUOUS_SELFIE_CHECK") return false;
  // Legacy whole-file fallback ONLY when shot has no phone-native atomRole (preserves carved silent atoms inside talking clips!)
  if (!shot.atomRole) {
    if (asset.confidenceFlag === "CONFIRMED_TALKING_CLIP" || asset.confidenceFlag === "AMBIGUOUS_SELFIE_CHECK") {
      return false;
    }
    if ((asset.transcriptWords?.length ?? 0) >= 8) return false;
  }
  if (((shot as any).cinematicScore ?? 60) < 34) return false;
  return true;
}

function scoreAndMatchReference(idx: DayClipIndex, ref: ReferenceCard): DiscoveredRefMatch {
  const cuts = ref.telemetry.cuts;
  const pool: Array<{ asset: IndexedAsset; shot: CleanShot; availSec: number; isStill: boolean }> = [];
  for (const asset of Object.values(idx.assets)) {
    if (!fs.existsSync(asset.proxyPath)) continue;
    for (const shot of asset.cleanShots) {
      if (!isScenicEligible(asset, shot)) continue;
      const still = isStillAsset(asset, shot);
      const avail = still ? 3.5 : Math.min(shot.cleanOutSec, asset.durationSec) - shot.cleanInSec;
      if (avail >= 0.16) pool.push({ asset, shot, availSec: avail, isStill: still });
    }
  }
  const usedSelects = new Set<string>();
  const assetUsedStarts = new Map<string, number[]>();
  let prevAssetId = "";
  const matched: MatchedRefSlot[] = [];
  const refSeed = ref.refId.split("").reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 997, 7);

  for (let i = 0; i < cuts.length; i++) {
    const c = cuts[i];
    const needSec = Math.max(0.12, c.shotDurSec);
    let best: { asset: IndexedAsset; shot: CleanShot; inSec: number; score: number; isStill: boolean } | null = null;
    for (const item of pool) {
      if (item.availSec < needSec) continue;
      // Don't put static still photos into long (>2.6s) video slots or active walk/pan slots
      if (item.isStill && (needSec > 2.6 || (c.motion && c.motion !== "locked_living"))) continue;
      // Motion-physics lock: NEVER leak handheld pan/tilt into a locked_living slot
      if (
        c.motion === "locked_living" &&
        (item.shot.motionClass === "pan_left" ||
          item.shot.motionClass === "pan_right" ||
          item.shot.motionClass === "tilt_up_reveal" ||
          item.shot.atomRole === "mid_pan_glide")
      ) {
        continue;
      }
      // Respect per-atom stability ceiling (maxHoldSec)
      if (!item.isStill && typeof item.shot.maxHoldSec === "number" && needSec > item.shot.maxHoldSec + 0.35) {
        continue;
      }
      if (item.asset.assetId === prevAssetId && pool.length > 2) continue;
      const prior = assetUsedStarts.get(item.asset.assetId) ?? [];
      const peakStart = item.isStill
        ? 0
        : Math.max(
            item.shot.cleanInSec,
            Math.min(item.shot.visualPeakSec - needSec * 0.5, Math.min(item.shot.cleanOutSec, item.asset.durationSec) - needSec)
          );
      const clashes = item.isStill
        ? prior.length > 0
        : prior.some((st) => Math.abs(st - peakStart) < Math.min(3.4, Math.max(1.1, needSec * 2)));
      const motionOk = c.motion ? (MOTION_ALIASES[c.motion] ?? [c.motion]).includes(item.shot.motionClass) : true;
      const scaleOk = c.scale ? c.scale === item.shot.shotScale : true;
      const cScore = Number((item.shot as any).cinematicScore ?? 55);
      const tierBonus = item.shot.visualTier === "HERO" ? 16 : 0;
      const stillMicroBonus = item.isStill && needSec <= 0.65 ? 14 : 0;
      const jitter = ((item.asset.assetId.charCodeAt(item.asset.assetId.length - 1) + refSeed + i * 7) % 9) - 4;
      let score = Math.round(cScore * 0.5) + tierBonus + stillMicroBonus + (motionOk ? 24 : 0) + (scaleOk ? 16 : 0) + (prior.length === 0 ? 22 : 0) + jitter;
      if (usedSelects.has(item.shot.selectId)) score -= 55;
      if (clashes) score -= 95;
      if (!best || score > best.score) best = { asset: item.asset, shot: item.shot, inSec: Number(peakStart.toFixed(3)), score, isStill: item.isStill };
    }
    if (best && best.score > -20) {
      usedSelects.add(best.shot.selectId);
      assetUsedStarts.set(best.asset.assetId, [...(assetUsedStarts.get(best.asset.assetId) ?? []), best.inSec]);
      prevAssetId = best.asset.assetId;
      matched.push({
        slotIndex: i, startSec: c.relSec, durationSec: needSec, transition: c.transition ?? "hard_cut",
        selectId: best.shot.selectId, assetId: best.asset.assetId, filename: best.asset.filename,
        proxyPath: best.asset.proxyPath, mediaType: best.isStill ? "still_photo" : "video_clip",
        atomRole: best.shot.atomRole, motionClass: best.shot.motionClass, keyframePath: best.shot.keyframePath,
        sourceInSec: best.inSec,
        sourceOutSec: Number((best.inSec + needSec).toFixed(3)), score: Math.max(10, Math.min(100, best.score)),
      });
    }
  }
  const cov = cuts.length ? matched.length / cuts.length : 0;
  const variety = Math.min(1, assetUsedStarts.size / Math.max(1, Math.min(cuts.length, Math.max(4, Math.ceil(cuts.length * 0.35)))));
  const qual = matched.length ? matched.reduce((s, m) => s + m.score, 0) / (matched.length * 100) : 0;
  const singleShotPenalty = cuts.length <= 2 ? 0.72 : cuts.length <= 4 ? 0.88 : 1.0;
  const rawFitScore = Math.round((cov * 0.5 + variety * 0.3 + qual * 0.2) * 100 * singleShotPenalty);
  const stageBVerified = Boolean(idx.stageBCommitted);
  // Never falsely show "100% Fit" before Stage-B multimodal labeling verifies the day's clips!
  const fitScore = stageBVerified ? rawFitScore : Math.min(78, rawFitScore);
  const totalDur = cuts.reduce((s, c) => s + c.shotDurSec, 0);
  const micro = cuts.filter((c) => c.shotDurSec < 0.45).length;
  const fitBadge = !stageBVerified
    ? cov >= 0.85 ? "NEEDS_STAGE_B" : "LOW_FIT"
    : cov >= 0.98 && fitScore >= 76 ? "STRONG_FIT" : cov >= 0.9 && fitScore >= 58 ? "GOOD_FIT" : "LOW_FIT";

  const hasIntroHold = (cuts[0]?.shotDurSec ?? 0) >= 3.2;
  return {
    refId: ref.refId, title: ref.title, refVideoPath: ref.files.excerptProxyPath,
    rotation: ref.telemetry.rotation ?? 0, letterboxAspect: Number((ref.telemetry as any).letterboxAspect ?? 0), hasIntroTextHold: hasIntroHold, defaultHookText: hasIntroHold ? "Pyrenees|feels like a|dream" : "", durationSec: Number(totalDur.toFixed(1)),
    totalSlots: cuts.length, matchedSlots: matched.length, uniqueAssetsUsed: assetUsedStarts.size,
    fitScore, fitBadge, stageBVerified, aiCastReady: false,
    pacingSummary: `${totalDur.toFixed(1)}s · ${cuts.length} cuts (${(totalDur / Math.max(1, cuts.length)).toFixed(2)}s avg${micro > 3 ? ` · ${micro} micro-cuts` : ""})`,
    sampleThumbs: matched.slice(0, 4).map((m) => ({ path: m.proxyPath, sec: m.mediaType === "still_photo" ? 0 : Number((m.sourceInSec + m.durationSec * 0.5).toFixed(2)), mediaType: m.mediaType })),
    slots: matched,
  };
}

function mineYaps(idx: DayClipIndex): DiscoveredYap[] {
  const out: DiscoveredYap[] = [];
  for (const asset of Object.values(idx.assets)) {
    if (!fs.existsSync(asset.proxyPath)) continue;
    const words = (asset.transcriptWords ?? []).filter((w) => w.word?.trim());
    if (words.length < 12) continue;
    const sents: Array<{ start: number; end: number; text: string; words: typeof words }> = [];
    let cur: typeof words = [];
    for (let i = 0; i < words.length; i++) {
      cur.push(words[i]);
      const nxt = words[i + 1];
      const gap = nxt ? nxt.start - words[i].end : 99;
      if (/[.!?…]$/.test(words[i].word.trim()) || gap >= 0.78 || cur.length >= 26) {
        const txt = cur.map((x) => x.word.trim()).join(" ").trim();
        if (!(sents.length === 0 && cur.length <= 5 && gap >= 0.9) && txt.length >= 8) {
          sents.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: txt, words: [...cur] });
        }
        cur = [];
      }
    }
    let grp: typeof sents = [];
    let yIdx = 0;
    const flush = () => {
      if (!grp.length) return;
      const inSec = Math.max(0, Number((grp[0].start - 0.12).toFixed(2)));
      const outSec = Math.min(asset.durationSec, Number((grp[grp.length - 1].end + 0.28).toFixed(2)));
      const allW = grp.flatMap((g) => g.words);
      if (outSec - inSec >= 5.5 && allW.length >= 12) {
        yIdx++;
        const trims: Array<[number, number]> = [];
        for (let k = 0; k < allW.length - 1; k++) {
          if (allW[k + 1].start - allW[k].end > 0.75) {
            trims.push([Number((allW[k].end + 0.12).toFixed(2)), Number((allW[k + 1].start - 0.08).toFixed(2))]);
          }
        }
        const cutSec = trims.reduce((s, [a, b]) => s + Math.max(0, b - a), 0);
        out.push({
          yapId: `${asset.assetId}_yap_${String(yIdx).padStart(2, "0")}`,
          assetId: asset.assetId, filename: asset.filename, proxyPath: asset.proxyPath,
          inSec, outSec, rawDurationSec: Number((outSec - inSec).toFixed(1)),
          tightenedDurationSec: Number(Math.max(8, outSec - inSec - cutSec).toFixed(1)),
          cutDeadAirSec: Number(cutSec.toFixed(1)),
          hookLine: grp[0].text.slice(0, 110),
          corePoint: grp.length > 1 ? `${grp[0].text.slice(0, 80)} → ${grp[grp.length - 1].text.slice(0, 80)}` : grp[0].text.slice(0, 110),
          windContaminated: asset.cleanShots.some((s) => s.audioClass === "wind_contaminated"),
          internalTrimRangesSec: trims,
          previewWords: allW.map((w) => ({ word: w.word.trim(), removed: trims.some(([a, b]) => w.start >= a && w.end <= b) })),
        });
      }
      grp = [];
    };
    for (const s of sents) {
      if (grp.length && s.end - grp[0].start > 48) flush();
      grp.push(s);
      if (s.end - grp[0].start >= 22 && /[.!?]$/.test(s.text)) flush();
    }
    flush();
  }
  return out;
}

export function discoverDay(dir: string): DayDiscoveryBoard {
  const dayName = path.basename(dir);
  const rawClipCount = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => /\.(mp4|mov|m4v)$/i.test(f) && !f.startsWith(".")).length : 0;
  const handoffReport = readHandoffReport(dir);
  const dayAudit = readDayAudit(dir);
  const tokenLedger = readTokenLedger(dir);
  const dailiesManifest = readDailiesManifest(dir);
  const emptyStats: AtomStatsSummary = {
    lockedLiving: 0, walkThroughStatic: 0, forwardWalk: 0, midPan: 0, silentHuman: 0, talkingBites: 0, stills: 0,
  };
  const rawIdx = readClipIndex(dir);
  if (!rawIdx) {
    return {
      dayFolder: dir, dayName, indexed: false, stageBCommitted: false, rawClipCount, stillCount: 0,
      cleanSubShotCount: 0, talkingClipCount: 0, transcriptSummary: "", layer1Warnings: [],
      handoffReport, dayAudit, tokenLedger, dailiesManifest, atomStats: emptyStats,
      referenceMatches: [], minedYaps: [], storyPackages: [],
    };
  }
  const idx = ensureGranularSubShots(dir, rawIdx);
  const assets = Object.values(idx.assets);
  const stillCount = assets.filter((a) => isStillAsset(a)).length;
  const cleanSubShotCount = assets.reduce((s, a) => s + a.cleanShots.filter((c) => isScenicEligible(a, c)).length, 0);
  const talkingClipCount = assets.filter((a) => (a.transcriptWords?.length ?? 0) >= 15 || a.confidenceFlag === "CONFIRMED_TALKING_CLIP").length;
  const rawWarnings = (idx.layer1Health as { warnings?: unknown } | undefined)?.warnings;
  const layer1Warnings = Array.isArray(rawWarnings) ? rawWarnings.map(String) : [];

  const atomStats: AtomStatsSummary = { ...emptyStats, stills: stillCount };
  for (const a of assets) {
    for (const sh of a.cleanShots) {
      if (sh.atomRole === "locked_living") atomStats.lockedLiving++;
      else if (sh.atomRole === "walk_through_static") atomStats.walkThroughStatic++;
      else if (sh.atomRole === "forward_walk_glide") atomStats.forwardWalk++;
      else if (sh.atomRole === "mid_pan_glide") atomStats.midPan++;
      else if (sh.atomRole === "silent_human_reaction") atomStats.silentHuman++;
      else if (sh.atomRole === "selfie_speech_bite" || sh.hasTalkingFace) atomStats.talkingBites++;
      else if (!isStillAsset(a, sh)) {
        if (sh.motionClass === "locked_living_texture" || sh.motionClass === "static_subject") atomStats.lockedLiving++;
        else if (sh.motionClass === "walk_through_static") atomStats.walkThroughStatic++;
        else if (sh.motionClass === "forward_walk") atomStats.forwardWalk++;
        else if (sh.motionClass === "pan_left" || sh.motionClass === "pan_right" || sh.motionClass === "tilt_up_reveal") atomStats.midPan++;
      }
    }
  }

  let referenceMatches = loadAllDeepReferences().map((r) => scoreAndMatchReference(idx, r));
  if (dayAudit?.refRecommendations?.length) {
    const recMap = new Map(dayAudit.refRecommendations.map((r) => [r.refId, r]));
    const refCardMap = new Map(loadAllDeepReferences().map((rc) => [rc.refId, rc]));
    referenceMatches = referenceMatches.map((m) => {
      const rec = recMap.get(m.refId);
      if (!rec) return m;
      let nextSlots = m.slots;
      if (rec.slotOverrides?.length) {
        const refCuts = refCardMap.get(m.refId)?.telemetry.cuts ?? [];
        const crossDayCache = new Map<string, DayClipIndex | null>();
        const getSourceIdx = (dayDir?: string): DayClipIndex | null => {
          if (!dayDir || dayDir === dir) return idx;
          if (!crossDayCache.has(dayDir)) crossDayCache.set(dayDir, readClipIndex(dayDir));
          return crossDayCache.get(dayDir) ?? null;
        };
        const rebuilt: MatchedRefSlot[] = [];
        for (const ov of [...rec.slotOverrides].sort((a, b) => a.slotIndex - b.slotIndex)) {
          const srcIdx = getSourceIdx(ov.sourceDayFolder);
          const a = srcIdx?.assets[ov.assetId] ?? idx.assets[ov.assetId];
          const resolvedProxy = (ov.proxyPath && fs.existsSync(ov.proxyPath)) ? ov.proxyPath : a?.proxyPath;
          if (!resolvedProxy || !fs.existsSync(resolvedProxy)) continue;
          const sh = a?.cleanShots.find((cs) => cs.selectId === ov.selectId);
          const cut = refCuts[ov.slotIndex];
          const durSec = ov.durationSec ?? cut?.shotDurSec ?? Math.max(0.5, ov.sourceOutSec - ov.sourceInSec);
          const startSec = ov.startSec ?? cut?.relSec ?? (rebuilt.length ? rebuilt[rebuilt.length - 1].startSec + rebuilt[rebuilt.length - 1].durationSec : 0);
          const still = a ? isStillAsset(a, sh) : IMAGE_RE.test(resolvedProxy);
          rebuilt.push({
            slotIndex: ov.slotIndex,
            startSec: Number(startSec.toFixed(3)),
            durationSec: Number(durSec.toFixed(3)),
            transition: cut?.transition ?? "hard_cut",
            selectId: ov.selectId,
            assetId: ov.assetId,
            filename: a?.filename ?? path.basename(resolvedProxy),
            proxyPath: resolvedProxy,
            sourceDayFolder: ov.sourceDayFolder ?? dir,
            clipDurationSec: a?.durationSec ?? Math.max(durSec, ov.sourceOutSec + 1),
            mediaType: still ? "still_photo" : "video_clip",
            atomRole: sh?.atomRole,
            motionClass: sh?.motionClass,
            keyframePath: sh?.keyframePath,
            roleLabel: ov.roleLabel,
            reason: ov.reason,
            sourceInSec: Number(ov.sourceInSec.toFixed(3)),
            sourceOutSec: Number(ov.sourceOutSec.toFixed(3)),
            score: 96,
          });
        }
        if (rebuilt.length > 0) nextSlots = rebuilt;
      }
      const aiCastReady = Boolean(rec.recommended && rec.physicsCompatible && (rec.slotOverrides?.length ?? 0) > 0 && nextSlots.length > 0);
      const uniqueCount = new Set(nextSlots.map((s) => s.assetId)).size;
      const totalDur = rec.overrideDurationSec ?? Number(nextSlots.reduce((s, x) => s + x.durationSec, 0).toFixed(1));
      return {
        ...m,
        slots: nextSlots,
        matchedSlots: nextSlots.length,
        totalSlots: rec.slotOverrides?.length ? nextSlots.length : m.totalSlots,
        uniqueAssetsUsed: uniqueCount,
        durationSec: totalDur,
        letterboxAspect: rec.overrideLetterboxAspect ?? m.letterboxAspect,
        sampleThumbs: nextSlots.slice(0, 4).map((s) => ({
          path: s.keyframePath || s.proxyPath,
          sec: s.keyframePath || s.mediaType === "still_photo" ? 0 : Number((s.sourceInSec + s.durationSec * 0.5).toFixed(2)),
          mediaType: s.mediaType,
        })),
        fitScore: Math.round(rec.fitScore),
        stageBVerified: true,
        aiCastReady,
        physicsCompatible: rec.physicsCompatible,
        aiReason: rec.reason,
        fitBadge: !rec.physicsCompatible || !rec.recommended
          ? "LOW_FIT"
          : rec.fitScore >= 76 ? "STRONG_FIT" : "GOOD_FIT",
      };
    });
  }
  referenceMatches.sort((a, b) => b.fitScore - a.fitScore);

  let minedYaps = mineYaps(idx);
  if (dayAudit?.rankedYaps?.length) {
    const yapMap = new Map(dayAudit.rankedYaps.map((y) => [y.yapId, y]));
    minedYaps = minedYaps.map((y) => {
      const r = yapMap.get(y.yapId);
      if (!r) return y;
      return {
        ...y,
        hookLine: r.hookLine || y.hookLine,
        corePoint: r.corePoint || y.corePoint,
        liveAudioWatchability: r.liveAudioWatchability,
        aiRank: r.rank,
        aiReason: r.reason,
      };
    }).sort((a, b) => (a.aiRank ?? 999) - (b.aiRank ?? 999));
  }

  const brollPreview = assets.filter((a) => fs.existsSync(a.proxyPath)).flatMap((a) =>
    a.cleanShots.filter((s) => isScenicEligible(a, s)).slice(0, 1).map((s) => ({
      selectId: s.selectId, assetId: a.assetId, filename: a.filename, path: s.keyframePath || a.proxyPath, inSec: isStillAsset(a, s) ? 0 : s.cleanInSec, outSec: isStillAsset(a, s) ? 0 : s.cleanOutSec,
    }))
  ).slice(0, 10);

  const snippets = assets.filter((a) => (a.transcriptWords?.length ?? 0) >= 10)
    .map((a) => `[${a.filename}] ${a.transcriptWords!.map((w) => w.word.trim()).join(" ").slice(0, 240)}`);
  const transcriptSummary = snippets.join(" | ") || "Visual-only clips — ready for VO scripts or reference cuts.";

  const storyPackages: DiscoveredStoryPackage[] = [];
  if (minedYaps.length > 0) {
    const segs = minedYaps.slice(0, 4).map((y) => ({
      assetId: y.assetId, filename: y.filename, proxyPath: y.proxyPath,
      inSec: y.inSec, outSec: Math.min(y.outSec, Number((y.inSec + 14).toFixed(2))), text: y.hookLine,
    }));
    const est = Math.round(segs.reduce((s, l) => s + (l.outSec - l.inSec), 0) + 4);
    storyPackages.push({
      storyId: "live_trail_doc", kind: "live_trail_cut",
      title: "Watch Now · Live-Trail Story Cut (No VO Needed)",
      angleSummary: "Stitches your cleanest on-trail spoken observations under 75% scenic B-roll sequences.",
      badge: "READY WITHOUT VO", estimatedSec: est, liveSegments: segs,
      variations: [{ variationId: "live_1", label: "Live Trail Spine", hookHeadline: segs[0].text, scriptText: segs.map((l, n) => `[Scene ${n + 1}] "${l.text}"`).join("\n\n"), estimatedSec: est }],
      matchedBrollPreview: brollPreview.slice(0, 6),
    });
  }

  if (dayAudit?.emergentStories?.length) {
    for (const st of dayAudit.emergentStories) {
      storyPackages.push({
        storyId: st.conceptId,
        kind: "emergent_story",
        category: st.category,
        formatHint: st.formatHint,
        title: st.title,
        angleSummary: st.rationale || st.hookHeadline,
        badge: st.category.replace(/_/g, " ").toUpperCase(),
        estimatedSec: st.estimatedSec,
        variations: [
          {
            variationId: `${st.conceptId}_main`,
            label: st.title,
            hookHeadline: st.hookHeadline,
            scriptText: st.draftOutlineOrScript || st.hookHeadline,
            estimatedSec: st.estimatedSec,
          },
        ],
        matchedBrollPreview: brollPreview,
      });
    }
  } else {
    const aiCache = path.join(dir, "cache", "vo_pitches.json");
    let cachedVars: StoryPitchVariation[] | null = null;
    if (fs.existsSync(aiCache)) {
      try { cachedVars = JSON.parse(fs.readFileSync(aiCache, "utf-8")).variations ?? null; } catch {}
    }
    const rawPreviewText = snippets.length
      ? snippets.slice(0, 6).join("\n\n")
      : `No spoken transcripts found in ${dayName} yet. Run local M1 scan (0 tokens) to transcribe speech clips, or draft your VO script directly here.`;

    storyPackages.push({
      storyId: "vo_suite", kind: "vo_concept",
      title: cachedVars ? "Audited Voiceover Scripts & Multi-Take Permuter" : "Raw Transcript Audit Pending · VO Scratchpad",
      angleSummary: cachedVars
        ? "Grounded in today's transcripts. Watch a visual scratch cut, edit any script, or drop 1–5 recorded .m4a takes."
        : "Run 1-pass AI Day Audit via Antigravity MCP (studio_commit_day_audit) to discover Day Recap + emergent standalone videos (e.g. gear reviews) from these real transcripts — zero generic boilerplate.",
      badge: cachedVars ? `${cachedVars.length} AI SCRIPTS` : "AWAITING 1-PASS AUDIT",
      estimatedSec: 45,
      variations: cachedVars?.length
        ? cachedVars
        : [
            {
              variationId: "raw_transcripts",
              label: `Raw Transcripts (${snippets.length} spoken clips)`,
              hookHeadline: minedYaps[0]?.hookLine || `${dayName} raw transcript summary`,
              scriptText: rawPreviewText,
              estimatedSec: 45,
            },
          ],
      matchedBrollPreview: brollPreview,
    });
  }

  return {
    dayFolder: dir, dayName, indexed: true, stageBCommitted: Boolean(idx.stageBCommitted || dayAudit),
    rawClipCount, stillCount, cleanSubShotCount, talkingClipCount, transcriptSummary, layer1Warnings,
    handoffReport, dayAudit, tokenLedger, dailiesManifest, atomStats,
    referenceMatches, minedYaps, storyPackages,
  };
}

export async function generateAiVoScriptsForDay(dir: string): Promise<StoryPitchVariation[]> {
  const board = discoverDay(dir);
  const prompt = `Write 5 distinct, natural, conversational first-person voiceover scripts (30s-60s each, zero YouTube hype) grounded in the creator's raw transcripts from ${board.dayName}:\n${board.transcriptSummary.slice(0, 5000)}\n\nReturn ONLY JSON: {"variations":[{"variationId":"v1","label":"Var 1 · ...","hookHeadline":"...","scriptText":"...","estimatedSec":45}]}`;
  const res = await runEphemeralAgent({ provider: "auto", prompt });
  const parsed = res.parsedJson as { variations?: StoryPitchVariation[] } | undefined;
  if (!parsed?.variations?.length) {
    throw new Error("Agent returned no script variations. Run 1-pass AI Day Audit via Antigravity MCP (studio_commit_day_audit) instead.");
  }
  fs.writeFileSync(path.join(dir, "cache", "vo_pitches.json"), JSON.stringify(parsed, null, 2));
  return parsed.variations;
}

function enqueueProxy(project: ProjectDocument, editDir: string, label: string) {
  fs.mkdirSync(editDir, { recursive: true });
  const projectJsonPath = path.join(editDir, "project.json");
  fs.writeFileSync(projectJsonPath, JSON.stringify(project, null, 2));
  const { job } = jobManager.enqueueJob({
    projectId: project.projectId, jobType: "render-video", label, engine: "VideoToolbox GPU",
    stages: buildRenderStages("proxy"),
    runner: (jobCtx) => renderProjectVideo({ project, projectJsonPath, mode: "proxy", jobCtx }),
  });
  return { jobId: job.jobId, projectId: project.projectId };
}

function buildReferenceProposalDoc(params: {
  board: DayDiscoveryBoard;
  idx: DayClipIndex;
  dayOutRoot: string;
  dir: string;
  refId?: string;
  framingMode?: "auto_ref" | "cinema_5_4" | "cinema_4_3" | "full_9_16";
  hookText?: string;
}) {
  const { board, idx, dayOutRoot, dir } = params;
  const match = board.referenceMatches.find((r) => r.refId === params.refId);
  if (!match?.slots.length) throw new Error("Reference match not found.");
  // Hard Invariant #2: Block blind-JS reference remakes unless a multimodal AI cast exists in day_audit.json.
  if (!match.aiCastReady) {
    throw new Error(
      `Reference "${match.title}" has no verified multimodal blueprint + AI cast yet. Blind-JS reference rendering is disabled — commit an AI cast via studio_commit_day_audit first.`
    );
  }
  const projectId = `ref_${match.refId.slice(-8)}_${randomUUID().slice(0, 5)}`;
  const editDir = path.join(dayOutRoot, projectId);
  const rawOricoDay = path.join(RAW_VIDEOS_ROOT, path.basename(dir));
  const doc = createEmptyProject({ projectId, title: `${board.dayName} × ${match.title}`, dayFolder: dir, rawDayFolder: rawOricoDay, editDir, fps: FPS });
  doc.subtitleStyle.yPercent = 68;
  doc.references.pinnedRefIds = [match.refId];
  const lb = params.framingMode === "full_9_16" ? 0 : params.framingMode === "cinema_4_3" ? 1.333 : params.framingMode === "cinema_5_4" ? 1.22 : (match.letterboxAspect || 0);
  (doc.meta as any).letterboxAspect = lb;
  // Hard Invariant #1: Proxy rough cuts are strictly ungraded Rec.709.
  (doc.meta as any).gradeMode = "none";
  const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
  let curF = 0;
  match.slots.forEach((s, i) => {
    const durF = Math.max(2, toF(s.durationSec));
    const crossIdx = s.sourceDayFolder && s.sourceDayFolder !== dir ? readClipIndex(s.sourceDayFolder) : idx;
    const idxAsset = crossIdx?.assets[s.assetId] ?? idx.assets[s.assetId];
    const still = s.mediaType === "still_photo" || (idxAsset ? isStillAsset(idxAsset) : IMAGE_RE.test(s.proxyPath));
    // Namespace assetId if pulled from another day so identical IMG_XXXX names never collide
    const docAssetId = s.sourceDayFolder && s.sourceDayFolder !== dir
      ? `${path.basename(s.sourceDayFolder).replace(/[^a-z0-9]+/gi, "_")}__${s.assetId}`
      : s.assetId;
    if (!doc.assets[docAssetId]) {
      doc.assets[docAssetId] = still
        ? { id: docAssetId, filename: s.filename, kind: "photo", proxyPath: s.proxyPath, masterPath: s.proxyPath, durationFrames: 1, width: 1080, height: 1920 }
        : { id: docAssetId, filename: s.filename, kind: "video", proxyPath: s.proxyPath, durationFrames: toF(idxAsset?.durationSec ?? s.clipDurationSec ?? s.sourceOutSec + 2), sourceFps: FPS, width: 540, height: 960 };
    }
    const shotMeta: any = idxAsset?.cleanShots.find((cs) => cs.selectId === s.selectId) ?? {};
    const itemObj: any = still
      ? {
          id: `slot_${i + 1}`, trackId: "V1_MAIN", type: "photo", assetId: docAssetId,
          startFrame: curF, durationInFrames: durF,
          transform: { scale: 1.0, xPct: 0, yPct: 0, focalX: shotMeta.focalX ?? 0.5, focalY: shotMeta.focalY ?? 0.45 },
          ...(durF / FPS > 2.6 ? { kenBurns: { startScale: 1.0, endScale: 1.05, startXPct: 0, startYPct: 0, endXPct: 0, endYPct: 0 } } : {}),
        }
      : {
          id: `slot_${i + 1}`, trackId: "V1_MAIN", type: "video", assetId: docAssetId,
          startFrame: curF, durationInFrames: durF, trimBeforeFrames: toF(s.sourceInSec), playbackRate: 1,
          transform: { scale: 1.0, xPct: 0, yPct: 0, focalX: shotMeta.focalX ?? 0.5, focalY: shotMeta.focalY ?? 0.45 },
        };
    const rawHookStr = (params.hookText && params.hookText.trim())
      ? params.hookText.trim()
      : (match.hasIntroTextHold ? match.defaultHookText : "");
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
          typography: {
            fontFamily: "Georgia",
            headlineSizePx: 54,
            yPercent: 45,
            colorHex: "#F8F6F0",
            opacity: 0.96,
          },
          label: `Title: ${hkWords.join(" ")}`,
        });
      }
    }
    v1.items.push(itemObj);
    curF += durF;
  });
  if (fs.existsSync(match.refVideoPath) && curF > 0) {
    doc.assets.ref_audio = { id: "ref_audio", filename: path.basename(match.refVideoPath), kind: "music", proxyPath: match.refVideoPath, durationFrames: curF, sourceFps: FPS, width: 0, height: 0 };
    doc.tracks.find((t) => t.id === "A3_MUSIC")!.items.push({ id: "a3_ref", type: "audio", trackId: "A3_MUSIC", assetId: "ref_audio", startFrame: 0, durationInFrames: curF, trimBeforeFrames: 0, gainDb: -1.5, fadeInFrames: 0, fadeOutFrames: 12, dspProfile: "music_rhodes_bed" });
  }
  const parsed = ProjectDocumentSchema.parse(doc);
  return { parsed, editDir, match };
}

export async function renderDiscoveredProposal(body: {
  dir: string; kind: "reference" | "yap" | "live_story" | "vo_scratch" | "vo_recorded";
  refId?: string; yapId?: string; scriptText?: string; title?: string; voPaths?: string[]; framingMode?: "auto_ref" | "cinema_5_4" | "cinema_4_3" | "full_9_16"; gradeMode?: "ref_moody" | "alpine_crisp" | "none"; hookText?: string;
}) {
  const board = discoverDay(body.dir);
  if (!board.indexed) throw new Error("Index this folder first.");
  const idx = readClipIndex(body.dir)!;
  const slug = path.basename(body.dir).toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const dayOutRoot = path.join(HRP_EDITS_ROOT, slug.startsWith("day-") ? slug : `day-${slug}`);

  if (body.kind === "reference") {
    const { parsed, editDir, match } = buildReferenceProposalDoc({
      board, idx, dayOutRoot, dir: body.dir, refId: body.refId, framingMode: body.framingMode, hookText: body.hookText,
    });
    return { jobs: [{ ...enqueueProxy(parsed, editDir, `Ref · ${match.title}`), title: parsed.meta.title, bucket: "ref_template", refVideoPath: match.refVideoPath, rotation: match.rotation }] };
  }

  if (body.kind === "yap") {
    const yap = board.minedYaps.find((y) => y.yapId === body.yapId);
    if (!yap) throw new Error("Yap not found.");
    const cloned: DayClipIndex = JSON.parse(JSON.stringify(idx));
    cloned.assets[yap.assetId].yapCandidates = [{ yapId: yap.yapId, assetId: yap.assetId, inSec: yap.inSec, outSec: yap.outSec, hookLine: yap.hookLine, corePoint: yap.corePoint, internalTrimRangesSec: yap.internalTrimRangesSec, windContaminated: yap.windContaminated } as YapCandidate];
    const comp = compileYapTrialReels(body.dir, dayOutRoot, cloned, FPS).find((c) => c.yapId === yap.yapId);
    if (!comp) throw new Error("Could not compile yap.");
    const projectId = `yap_${yap.yapId}_${randomUUID().slice(0, 5)}`;
    const editDir = path.join(dayOutRoot, projectId);
    comp.project.projectId = projectId;
    comp.project.meta.editDir = editDir;
    comp.project.subtitleStyle.yPercent = 68;
    const parsed = ProjectDocumentSchema.parse(comp.project);
    return { jobs: [{ ...enqueueProxy(parsed, editDir, `Yap · ${yap.hookLine.slice(0, 36)}`), title: yap.hookLine.slice(0, 60), bucket: "yap" }] };
  }

  const broll = Object.values(idx.assets)
    .filter((a) => !isStillAsset(a) && fs.existsSync(a.proxyPath) && !a.proxyPath.startsWith(RAW_VOLUME_ROOT))
    .flatMap((a) =>
      a.cleanShots
        .filter((s) => isScenicEligible(a, s) && Math.min(s.cleanOutSec, a.durationSec) - s.cleanInSec >= 1.5)
        .map((s) => ({ a, s }))
    );

  if (body.kind === "live_story") {
    const pkg = board.storyPackages.find((p) => p.kind === "live_trail_cut");
    if (!pkg?.liveSegments?.length) throw new Error("No live segments.");
    const projectId = `live_${randomUUID().slice(0, 6)}`;
    const editDir = path.join(dayOutRoot, projectId);
    const doc = createEmptyProject({ projectId, title: `${board.dayName} · Live Trail Story`, dayFolder: body.dir, rawDayFolder: path.join(RAW_VIDEOS_ROOT, path.basename(body.dir)), editDir, fps: FPS });
    doc.subtitleStyle.yPercent = 68;
    const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
    const a1 = doc.tracks.find((t) => t.id === "A1_LIVE")!;
    let curF = 0, bIdx = 0;
    pkg.liveSegments.forEach((seg, si) => {
      const segF = Math.max(45, toF(seg.outSec - seg.inSec));
      if (!doc.assets[seg.assetId]) doc.assets[seg.assetId] = { id: seg.assetId, filename: seg.filename, kind: "video", proxyPath: seg.proxyPath, durationFrames: toF(idx.assets[seg.assetId]?.durationSec ?? seg.outSec + 2), sourceFps: FPS, width: 540, height: 960 };
      a1.items.push({ id: `a1_${si}`, type: "audio", trackId: "A1_LIVE", assetId: seg.assetId, startFrame: curF, durationInFrames: segF, trimBeforeFrames: toF(seg.inSec), gainDb: 0, fadeInFrames: 5, fadeOutFrames: 8, dspProfile: "voiceover_clean" });
      const camF = si === 0 && broll.length ? Math.min(75, segF) : 0;
      if (camF > 0) v1.items.push({ id: `v1_cam_${si}`, trackId: "V1_MAIN", type: "video", assetId: seg.assetId, startFrame: curF, durationInFrames: camF, trimBeforeFrames: toF(seg.inSec), playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 } });
      let remF = segF - camF + (si < pkg.liveSegments!.length - 1 ? 45 : 0);
      let vCur = curF + camF;
      while (remF > 0 && broll.length) {
        const p = broll[bIdx++ % broll.length];
        if (!doc.assets[p.a.assetId]) doc.assets[p.a.assetId] = { id: p.a.assetId, filename: p.a.filename, kind: "video", proxyPath: p.a.proxyPath, durationFrames: toF(p.a.durationSec), sourceFps: FPS, width: 540, height: 960 };
        const takeF = Math.min(remF, Math.min(96, Math.max(42, toF(Math.min(p.s.cleanOutSec, p.a.durationSec) - p.s.cleanInSec))));
        v1.items.push({ id: `v1_b_${si}_${bIdx}`, trackId: "V1_MAIN", type: "video", assetId: p.a.assetId, startFrame: vCur, durationInFrames: takeF, trimBeforeFrames: toF(p.s.cleanInSec), playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 } });
        vCur += takeF; remF -= takeF;
      }
      curF = vCur;
    });
    const parsed = ProjectDocumentSchema.parse(doc);
    return { jobs: [{ ...enqueueProxy(parsed, editDir, parsed.meta.title), title: parsed.meta.title, bucket: "narrative" }] };
  }

  if (!broll.length) throw new Error("No B-roll shots available.");
  const voList = body.voPaths?.length ? body.voPaths : [null];
  const jobs: any[] = [];
  for (let vi = 0; vi < voList.length; vi++) {
    const rawVo = voList[vi];
    const projectId = `${rawVo ? "vo_var" : "vo_scratch"}_${vi + 1}_${randomUUID().slice(0, 5)}`;
    const editDir = path.join(dayOutRoot, projectId);
    let polished: string | null = null;
    let totF = toF(Math.max(20, Math.min(90, Math.round(((body.scriptText || "").split(/\s+/).length || 80) / 2.5))));
    if (rawVo) {
      polished = path.join(REPO_ROOT, "data", "cache", "voice-takes", `${projectId}.wav`);
      fs.mkdirSync(path.dirname(polished), { recursive: true });
      await runPythonJob({ script: "vo_polisher.py", subcommand: "polish", args: { inputPath: rawVo, outputPath: polished }, jobType: "vo-polish" });
      const info = await runPythonJob<{ durationSec: number }>({ script: "vo_polisher.py", subcommand: "audit-only", args: { inputPath: polished }, jobType: "vo-audit" });
      totF = Math.max(90, toF(info.durationSec + 1.6));
    }
    const title = rawVo ? `${board.dayName} · VO #${vi + 1} (${path.basename(rawVo)})` : `${board.dayName} · Visual Scratch Cut`;
    const doc = createEmptyProject({ projectId, title, dayFolder: body.dir, rawDayFolder: path.join(RAW_VIDEOS_ROOT, path.basename(body.dir)), editDir, fps: FPS });
    doc.subtitleStyle.yPercent = 68;
    const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
    let curF = 0, step = vi * 3, prev = "";
    while (curF < totF) {
      let p = broll[step++ % broll.length];
      if (p.a.assetId === prev && broll.length > 1) p = broll[step++ % broll.length];
      prev = p.a.assetId;
      if (!doc.assets[p.a.assetId]) doc.assets[p.a.assetId] = { id: p.a.assetId, filename: p.a.filename, kind: "video", proxyPath: p.a.proxyPath, durationFrames: toF(p.a.durationSec), sourceFps: FPS, width: 540, height: 960 };
      const availF = Math.max(15, toF(Math.min(p.s.cleanOutSec, p.a.durationSec) - p.s.cleanInSec));
      const durF = Math.min(totF - curF, Math.min(availF, step % 3 === 0 ? 96 : 66));
      v1.items.push({ id: `v1_${curF}`, trackId: "V1_MAIN", type: "video", assetId: p.a.assetId, startFrame: curF, durationInFrames: durF, trimBeforeFrames: toF(p.s.cleanInSec), playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 } });
      curF += durF;
    }
    if (polished && fs.existsSync(polished)) {
      doc.assets.vo_m = { id: "vo_m", kind: "vo", filename: path.basename(polished), proxyPath: polished, durationFrames: totF, width: 0, height: 0 };
      doc.tracks.find((t) => t.id === "A2_VO")!.items.push({ id: "a2_m", type: "audio", trackId: "A2_VO", assetId: "vo_m", startFrame: 12, durationInFrames: Math.max(30, totF - 20), trimBeforeFrames: 0, gainDb: 0, fadeInFrames: 4, fadeOutFrames: 10, dspProfile: "voiceover_clean" });
    }
    const parsed = ProjectDocumentSchema.parse(doc);
    jobs.push({ ...enqueueProxy(parsed, editDir, title), title, bucket: vi === 0 ? "narrative" : "vo_variant" });
  }
  return { jobs };
}

export async function exportDiscoveredProposalToFcpxml(body: {
  dir: string;
  kind: "reference" | "yap";
  refId?: string;
  yapId?: string;
  framingMode?: "auto_ref" | "cinema_5_4" | "cinema_4_3" | "full_9_16";
  hookText?: string;
  openInFcp?: boolean;
}) {
  const board = discoverDay(body.dir);
  if (!board.indexed) throw new Error("Index this folder first.");
  const idx = readClipIndex(body.dir)!;
  const slug = path.basename(body.dir).toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const dayOutRoot = path.join(HRP_EDITS_ROOT, slug.startsWith("day-") ? slug : `day-${slug}`);

  let parsed: ProjectDocument;
  let editDir: string;
  let basename: string;

  if (body.kind === "reference") {
    const built = buildReferenceProposalDoc({
      board, idx, dayOutRoot, dir: body.dir, refId: body.refId, framingMode: body.framingMode, hookText: body.hookText,
    });
    parsed = built.parsed;
    editDir = built.editDir;
    const refSlug = built.match.refId.replace(/[^a-z0-9]+/gi, "_").toLowerCase();
    basename = `${slug}_${refSlug}`;
  } else {
    const yap = board.minedYaps.find((y) => y.yapId === body.yapId);
    if (!yap) throw new Error("Yap not found.");
    const cloned: DayClipIndex = JSON.parse(JSON.stringify(idx));
    cloned.assets[yap.assetId].yapCandidates = [{
      yapId: yap.yapId, assetId: yap.assetId, inSec: yap.inSec, outSec: yap.outSec,
      hookLine: yap.hookLine, corePoint: yap.corePoint, internalTrimRangesSec: yap.internalTrimRangesSec,
      windContaminated: yap.windContaminated,
    } as YapCandidate];
    const comp = compileYapTrialReels(body.dir, dayOutRoot, cloned, FPS).find((c) => c.yapId === yap.yapId);
    if (!comp) throw new Error("Could not compile yap.");
    const projectId = `yap_${yap.yapId}_${randomUUID().slice(0, 5)}`;
    editDir = path.join(dayOutRoot, projectId);
    comp.project.projectId = projectId;
    comp.project.meta.editDir = editDir;
    comp.project.subtitleStyle.yPercent = 68;
    parsed = ProjectDocumentSchema.parse(comp.project);
    basename = `${slug}_yap_${yap.yapId.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}`;
  }

  fs.mkdirSync(editDir, { recursive: true });
  const projectJsonPath = path.join(editDir, "project.json");
  fs.writeFileSync(projectJsonPath, JSON.stringify(parsed, null, 2));

  const fcpRes = await runPythonJob<{
    fcpxmlPath: string;
    fcpxmlVersion: string;
    originalsLinked: number;
    proxiesLinked: number;
    v1AudioMuted?: boolean;
    extractedAudioFiles?: number;
    poeticHookTitles?: number;
    subtitleTitles?: number;
  }>({
    script: "otio_export.py",
    subcommand: "export",
    args: {
      projectPath: projectJsonPath,
      outputDir: dayOutRoot,
      basename,
      onlyFcpxml: true,
      preferOriginals: true,
    },
    jobType: "export-fcpxml",
    projectId: parsed.projectId,
  });

  let openedInFcp = false;
  if (body.openInFcp !== false && fcpRes.fcpxmlPath && fs.existsSync(fcpRes.fcpxmlPath)) {
    const fcpInstalled = fs.existsSync("/Applications/Final Cut Pro.app");
    const openArgs = fcpInstalled
      ? ["-a", "Final Cut Pro", fcpRes.fcpxmlPath]
      : ["-R", fcpRes.fcpxmlPath];
    const child = spawn("open", openArgs, { detached: true, stdio: "ignore" });
    child.unref();
    openedInFcp = fcpInstalled;
  }

  return {
    projectId: parsed.projectId,
    projectJsonPath,
    title: parsed.meta.title,
    openedInFcp,
    ...fcpRes,
  };
}

export interface SlotCandidateItem {
  assetId: string;
  filename: string;
  proxyPath: string;
  sourceDayFolder: string;
  dayName: string;
  mediaType: "video_clip" | "still_photo";
  clipDurationSec: number;
  suggestedInSec: number;
  suggestedOutSec: number;
  atomRole?: string;
  motionClass?: string;
  keyframePath?: string;
  hasTalkingFace?: boolean;
  reason?: string;
  sourceTag: "ai_alternate" | "motion_match" | "proxy_library";
  alreadyUsedInReel: boolean;
}

export function listSlotCandidates(params: {
  dir: string;
  refId: string;
  slotIndex: number;
  sourceDayDir?: string;
}) {
  const board = discoverDay(params.dir);
  if (!board.indexed) throw new Error("Index this folder first.");
  const match = board.referenceMatches.find((r) => r.refId === params.refId);
  if (!match) throw new Error("Reference match not found.");
  const slot = match.slots.find((s) => s.slotIndex === params.slotIndex);
  if (!slot) throw new Error(`Slot ${params.slotIndex} not found.`);

  const targetDayDir = params.sourceDayDir && fs.existsSync(params.sourceDayDir) ? params.sourceDayDir : params.dir;
  const targetIdx = readClipIndex(targetDayDir);
  const usedIds = new Set(match.slots.map((s) => s.assetId));

  // Infer preferred motion category from current slot roleLabel / atomRole / motionClass
  const roleHint = `${slot.roleLabel ?? ""} ${slot.atomRole ?? ""} ${slot.motionClass ?? ""}`.toLowerCase();
  const wantsLocked = /locked|tripod|static|walk|sit|profile|loop|still/.test(roleHint);
  const wantsPan = /pan|tilt|sweep|glide|cascade|reveal/.test(roleHint);

  const recommended: SlotCandidateItem[] = [];
  const seenRecKey = new Set<string>();

  // 1. Any explicit AI alternates from day_audit.json first
  const auditRec = board.dayAudit?.refRecommendations?.find((r) => r.refId === params.refId);
  const auditSlot = auditRec?.slotOverrides?.find((ov) => ov.slotIndex === params.slotIndex);
  for (const alt of auditSlot?.alternates ?? []) {
    const altDay = alt.sourceDayFolder ?? params.dir;
    const altIdx = altDay === targetDayDir ? targetIdx : readClipIndex(altDay);
    const a = altIdx?.assets[alt.assetId];
    const pPath = (alt.proxyPath && fs.existsSync(alt.proxyPath)) ? alt.proxyPath : a?.proxyPath;
    if (!pPath || !fs.existsSync(pPath)) continue;
    const key = `${alt.assetId}:${Math.round(alt.sourceInSec * 10)}`;
    if (seenRecKey.has(key)) continue;
    seenRecKey.add(key);
    const dur = a?.durationSec ?? Math.max(slot.durationSec, alt.sourceOutSec + 1);
    const inSec = Math.max(0, Math.min(alt.sourceInSec, Math.max(0, dur - slot.durationSec)));
    recommended.push({
      assetId: alt.assetId,
      filename: a?.filename ?? path.basename(pPath),
      proxyPath: pPath,
      sourceDayFolder: altDay,
      dayName: path.basename(altDay),
      mediaType: IMAGE_RE.test(pPath) ? "still_photo" : "video_clip",
      clipDurationSec: Number(dur.toFixed(2)),
      suggestedInSec: Number(inSec.toFixed(2)),
      suggestedOutSec: Number((inSec + slot.durationSec).toFixed(2)),
      reason: alt.reason || alt.roleLabel || "AI runner-up for this slot",
      sourceTag: "ai_alternate",
      alreadyUsedInReel: usedIds.has(alt.assetId),
    });
  }

  // 2. Motion-matched local scenic sub-atoms (0 AI tokens, instant)
  const scored: Array<{ score: number; item: SlotCandidateItem }> = [];
  const allProxies: SlotCandidateItem[] = [];

  if (targetIdx) {
    const dayLabel = path.basename(targetDayDir);
    for (const a of Object.values(targetIdx.assets)) {
      if (!a.proxyPath || !fs.existsSync(a.proxyPath)) continue;
      const still = isStillAsset(a);
      const clipDur = still ? slot.durationSec : Math.max(0.5, a.durationSec || 5);
      const scenicShots = a.cleanShots.filter((sh) => isScenicEligible(a, sh));
      const bestShot = scenicShots[0] ?? a.cleanShots[0];
      const baseIn = still ? 0 : Math.max(0, Math.min(bestShot?.cleanInSec ?? 0, Math.max(0, clipDur - slot.durationSec)));

      allProxies.push({
        assetId: a.assetId,
        filename: a.filename,
        proxyPath: a.proxyPath,
        sourceDayFolder: targetDayDir,
        dayName: dayLabel,
        mediaType: still ? "still_photo" : "video_clip",
        clipDurationSec: Number(clipDur.toFixed(2)),
        suggestedInSec: Number(baseIn.toFixed(2)),
        suggestedOutSec: Number((baseIn + slot.durationSec).toFixed(2)),
        atomRole: bestShot?.atomRole,
        motionClass: bestShot?.motionClass,
        keyframePath: bestShot?.keyframePath,
        hasTalkingFace: Boolean(a.confidenceFlag === "CONFIRMED_TALKING_CLIP" || (a.transcriptWords?.length ?? 0) >= 15),
        sourceTag: "proxy_library",
        alreadyUsedInReel: usedIds.has(a.assetId),
      });

      if (!still && clipDur < slot.durationSec) continue;
      // Pick up to 1 best motion-matched window per clip for the recommended strip
      let topShot: CleanShot | null = null;
      let topScore = -999;
      for (const sh of scenicShots) {
        const span = Math.min(sh.cleanOutSec, clipDur) - sh.cleanInSec;
        if (!still && span < Math.min(0.75, slot.durationSec * 0.6)) continue;
        let sc = Number(sh.cinematicScore ?? 65);
        const ar = String(sh.atomRole ?? "");
        const mc = String(sh.motionClass ?? "");
        if (wantsLocked && (ar === "locked_living" || ar === "walk_through_static" || mc === "locked_living_texture" || mc === "walk_through_static")) sc += 30;
        if (wantsPan && (ar === "mid_pan_glide" || mc === "pan_left" || mc === "pan_right" || mc === "tilt_up_reveal")) sc += 30;
        if (usedIds.has(a.assetId)) sc -= 18;
        if (a.assetId === slot.assetId) sc -= 40;
        if (sc > topScore) {
          topScore = sc;
          topShot = sh;
        }
      }
      if (topShot) {
        const inSec = still ? 0 : Math.max(0, Math.min(topShot.cleanInSec, Math.max(0, clipDur - slot.durationSec)));
        const key = `${a.assetId}:${Math.round(inSec * 10)}`;
        if (!seenRecKey.has(key)) {
          scored.push({
            score: topScore,
            item: {
              assetId: a.assetId,
              filename: a.filename,
              proxyPath: a.proxyPath,
              sourceDayFolder: targetDayDir,
              dayName: dayLabel,
              mediaType: still ? "still_photo" : "video_clip",
              clipDurationSec: Number(clipDur.toFixed(2)),
              suggestedInSec: Number(inSec.toFixed(2)),
              suggestedOutSec: Number((inSec + slot.durationSec).toFixed(2)),
              atomRole: topShot.atomRole,
              motionClass: topShot.motionClass,
              keyframePath: topShot.keyframePath,
              hasTalkingFace: false,
              reason: `${(topShot.atomRole || topShot.motionClass || "scenic").replace(/_/g, " ")} · ${clipDur.toFixed(0)}s clip`,
              sourceTag: "motion_match",
              alreadyUsedInReel: usedIds.has(a.assetId),
            },
          });
        }
      }
    }
  } else {
    // Fallback for unindexed day folder: list raw video/still proxies on disk directly
    const dayLabel = path.basename(targetDayDir);
    for (const f of fs.readdirSync(targetDayDir).sort()) {
      if (f.startsWith(".")) continue;
      if (!/\.(mp4|mov|m4v|jpg|jpeg|png|webp|heic)$/i.test(f)) continue;
      const full = path.join(targetDayDir, f);
      const still = IMAGE_RE.test(f);
      const aid = path.parse(f).name;
      allProxies.push({
        assetId: aid,
        filename: f,
        proxyPath: full,
        sourceDayFolder: targetDayDir,
        dayName: dayLabel,
        mediaType: still ? "still_photo" : "video_clip",
        clipDurationSec: still ? slot.durationSec : 15,
        suggestedInSec: 0,
        suggestedOutSec: slot.durationSec,
        sourceTag: "proxy_library",
        alreadyUsedInReel: usedIds.has(aid),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  for (const s of scored.slice(0, 12)) recommended.push(s.item);
  allProxies.sort((a, b) => Number(a.hasTalkingFace) - Number(b.hasTalkingFace) || a.filename.localeCompare(b.filename));

  return {
    slot,
    sourceDayDir: targetDayDir,
    recommended,
    allProxies,
  };
}

export function updateDiscoveredSlot(body: {
  dir: string;
  refId: string;
  slotIndex: number;
  assetId: string;
  proxyPath?: string;
  sourceDayFolder?: string;
  sourceInSec: number;
  roleLabel?: string;
  reason?: string;
}) {
  const prev = readDayAudit(body.dir);
  if (!prev) throw new Error("No day_audit.json found for this day.");
  const recIdx = prev.refRecommendations.findIndex((r) => r.refId === body.refId);
  if (recIdx === -1) throw new Error(`Reference ${body.refId} is not in day_audit.json.`);
  const rec = prev.refRecommendations[recIdx];
  const slots = [...(rec.slotOverrides ?? [])];
  const sIdx = slots.findIndex((s) => s.slotIndex === body.slotIndex);
  if (sIdx === -1) throw new Error(`Slot ${body.slotIndex} not found in day_audit.json.`);

  const cur = slots[sIdx];
  // Strictly lock slot beat duration so swapping clips / slipping windows never drifts off music beats
  const lockedDur = cur.durationSec ?? Math.max(0.2, cur.sourceOutSec - cur.sourceInSec);
  const srcDay = body.sourceDayFolder || body.dir;
  const srcIdx = readClipIndex(srcDay);
  const asset = srcIdx?.assets[body.assetId];
  const resolvedProxy = (body.proxyPath && fs.existsSync(body.proxyPath)) ? body.proxyPath : asset?.proxyPath;
  if (!resolvedProxy || !fs.existsSync(resolvedProxy)) {
    throw new Error(`Proxy file not found for ${body.assetId}`);
  }
  const still = IMAGE_RE.test(resolvedProxy) || (asset ? isStillAsset(asset) : false);
  const clipDur = still ? lockedDur : (asset?.durationSec ?? Math.max(body.sourceInSec + lockedDur, lockedDur));
  const clampedIn = still ? 0 : Math.max(0, Math.min(Number(body.sourceInSec) || 0, Math.max(0, clipDur - lockedDur)));
  const clampedOut = still ? lockedDur : Number((clampedIn + lockedDur).toFixed(3));

  slots[sIdx] = {
    ...cur,
    selectId: `manual_${body.slotIndex}_${body.assetId}`,
    assetId: body.assetId,
    proxyPath: resolvedProxy,
    sourceDayFolder: srcDay,
    sourceInSec: Number(clampedIn.toFixed(3)),
    sourceOutSec: clampedOut,
    durationSec: Number(lockedDur.toFixed(3)),
    roleLabel: body.roleLabel ?? cur.roleLabel,
    reason: body.reason ?? (body.assetId === cur.assetId ? `Slipped window to ${clampedIn.toFixed(2)}–${clampedOut.toFixed(2)}s` : `Swapped to ${path.basename(resolvedProxy)} (${path.basename(srcDay)})`),
  };

  const nextRecs = [...prev.refRecommendations];
  nextRecs[recIdx] = { ...rec, slotOverrides: slots };
  writeDayAudit(body.dir, { ...prev, refRecommendations: nextRecs });
  return { board: discoverDay(body.dir), updatedSlot: slots[sIdx] };
}

export function updateEmergentStoryFeedback(body: {
  dir: string;
  conceptId: string;
  estimatedSec?: number;
  draftOutlineOrScript?: string;
  userFeedback?: string;
}) {
  const prev = readDayAudit(body.dir);
  if (!prev) throw new Error("No day_audit.json found for this day.");
  const nextStories = prev.emergentStories.map((st) =>
    st.conceptId === body.conceptId
      ? {
          ...st,
          ...(typeof body.estimatedSec === "number" && body.estimatedSec > 0 ? { estimatedSec: body.estimatedSec } : {}),
          ...(typeof body.draftOutlineOrScript === "string" ? { draftOutlineOrScript: body.draftOutlineOrScript } : {}),
          ...(typeof body.userFeedback === "string" ? { userFeedback: body.userFeedback } : {}),
        }
      : st
  );
  writeDayAudit(body.dir, { ...prev, emergentStories: nextStories });
  return { board: discoverDay(body.dir) };
}

export async function openDiscoveredProposalInEditor(body: {
  dir: string;
  kind: "reference" | "yap" | "vo_scratch";
  refId?: string;
  yapId?: string;
  scriptText?: string;
  title?: string;
  framingMode?: "auto_ref" | "cinema_5_4" | "cinema_4_3" | "full_9_16";
  hookText?: string;
  flaggedSlotIndices?: number[];
}) {
  const board = discoverDay(body.dir);
  if (!board.indexed) throw new Error("Index this folder first.");
  const idx = readClipIndex(body.dir)!;
  const slug = path.basename(body.dir).toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const dayOutRoot = path.join(HRP_EDITS_ROOT, slug.startsWith("day-") ? slug : `day-${slug}`);

  let parsed: ProjectDocument;
  let editDir: string;

  if (body.kind === "reference") {
    const built = buildReferenceProposalDoc({
      board, idx, dayOutRoot, dir: body.dir, refId: body.refId, framingMode: body.framingMode, hookText: body.hookText,
    });
    parsed = built.parsed;
    editDir = built.editDir;
    if (Array.isArray(body.flaggedSlotIndices) && body.flaggedSlotIndices.length > 0) {
      const flaggedIds = new Set(body.flaggedSlotIndices.map((i) => `slot_${i + 1}`));
      const v1 = parsed.tracks.find((t) => t.id === "V1_MAIN");
      if (v1) {
        for (const it of v1.items) {
          if (flaggedIds.has(it.id)) {
            it.needsChange = true;
          }
        }
      }
    }
  } else if (body.kind === "yap") {
    const yap = board.minedYaps.find((y) => y.yapId === body.yapId);
    if (!yap) throw new Error("Yap not found.");
    const cloned: DayClipIndex = JSON.parse(JSON.stringify(idx));
    cloned.assets[yap.assetId].yapCandidates = [{
      yapId: yap.yapId, assetId: yap.assetId, inSec: yap.inSec, outSec: yap.outSec,
      hookLine: yap.hookLine, corePoint: yap.corePoint, internalTrimRangesSec: yap.internalTrimRangesSec,
      windContaminated: yap.windContaminated,
    } as YapCandidate];
    const comp = compileYapTrialReels(body.dir, dayOutRoot, cloned, FPS).find((c) => c.yapId === yap.yapId);
    if (!comp) throw new Error("Could not compile yap.");
    const projectId = `yap_${yap.yapId}_${randomUUID().slice(0, 5)}`;
    editDir = path.join(dayOutRoot, projectId);
    comp.project.projectId = projectId;
    comp.project.meta.editDir = editDir;
    comp.project.subtitleStyle.yPercent = 68;
    parsed = ProjectDocumentSchema.parse(comp.project);
  } else {
    const broll = Object.values(idx.assets)
      .filter((a) => !isStillAsset(a) && fs.existsSync(a.proxyPath) && !a.proxyPath.startsWith(RAW_VOLUME_ROOT))
      .flatMap((a) =>
        a.cleanShots
          .filter((s) => isScenicEligible(a, s) && Math.min(s.cleanOutSec, a.durationSec) - s.cleanInSec >= 1.5)
          .map((s) => ({ a, s }))
      );
    const projectId = `story_${randomUUID().slice(0, 6)}`;
    editDir = path.join(dayOutRoot, projectId);
    const totF = toF(Math.max(30, Math.min(120, Math.round(((body.scriptText || "").split(/\s+/).length || 140) / 2.4))));
    const doc = createEmptyProject({ projectId, title: body.title || `${board.dayName} · Day Recap`, dayFolder: body.dir, rawDayFolder: path.join(RAW_VIDEOS_ROOT, path.basename(body.dir)), editDir, fps: FPS });
    doc.subtitleStyle.yPercent = 68;
    const v1 = doc.tracks.find((t) => t.id === "V1_MAIN")!;
    let curF = 0, step = 0;
    while (curF < totF && broll.length) {
      const p = broll[step++ % broll.length];
      if (!doc.assets[p.a.assetId]) {
        doc.assets[p.a.assetId] = { id: p.a.assetId, filename: p.a.filename, kind: "video", proxyPath: p.a.proxyPath, durationFrames: toF(p.a.durationSec), sourceFps: FPS, width: 540, height: 960 };
      }
      const availF = Math.max(15, toF(Math.min(p.s.cleanOutSec, p.a.durationSec) - p.s.cleanInSec));
      const durF = Math.min(totF - curF, Math.min(availF, step % 3 === 0 ? 96 : 66));
      v1.items.push({ id: `v1_${curF}`, trackId: "V1_MAIN", type: "video", assetId: p.a.assetId, startFrame: curF, durationInFrames: durF, trimBeforeFrames: toF(p.s.cleanInSec), playbackRate: 1, transform: { scale: 1, xPct: 0, yPct: 0 } });
      curF += durF;
    }
    parsed = ProjectDocumentSchema.parse(doc);
  }

  fs.mkdirSync(editDir, { recursive: true });
  const projectJsonPath = path.join(editDir, "project.json");
  fs.writeFileSync(projectJsonPath, JSON.stringify(parsed, null, 2));
  return { projectId: parsed.projectId, projectJsonPath, project: parsed };
}

export function listDayProxies(dayDir: string): SlotCandidateItem[] {
  if (!dayDir || !fs.existsSync(dayDir)) return [];
  const idx = readClipIndex(dayDir);
  const dayLabel = path.basename(dayDir);
  const out: SlotCandidateItem[] = [];
  if (idx) {
    for (const a of Object.values(idx.assets)) {
      if (!a.proxyPath || !fs.existsSync(a.proxyPath)) continue;
      const still = isStillAsset(a);
      const clipDur = still ? 3 : Math.max(0.5, a.durationSec || 5);
      const scenic = a.cleanShots.filter((sh) => isScenicEligible(a, sh));
      const best = scenic[0] ?? a.cleanShots[0];
      const inSec = still ? 0 : Math.max(0, best?.cleanInSec ?? 0);
      out.push({
        assetId: a.assetId,
        filename: a.filename,
        proxyPath: a.proxyPath,
        sourceDayFolder: dayDir,
        dayName: dayLabel,
        mediaType: still ? "still_photo" : "video_clip",
        clipDurationSec: Number(clipDur.toFixed(2)),
        suggestedInSec: Number(inSec.toFixed(2)),
        suggestedOutSec: Number(Math.min(clipDur, inSec + 2).toFixed(2)),
        atomRole: best?.atomRole,
        motionClass: best?.motionClass,
        keyframePath: best?.keyframePath,
        hasTalkingFace: Boolean(a.confidenceFlag === "CONFIRMED_TALKING_CLIP" || (a.transcriptWords?.length ?? 0) >= 15),
        sourceTag: "proxy_library",
        alreadyUsedInReel: false,
      });
    }
  } else {
    for (const f of fs.readdirSync(dayDir).sort()) {
      if (f.startsWith(".") || !/\.(mp4|mov|m4v|jpg|jpeg|png|webp|heic)$/i.test(f)) continue;
      const full = path.join(dayDir, f);
      const still = IMAGE_RE.test(f);
      out.push({
        assetId: path.parse(f).name,
        filename: f,
        proxyPath: full,
        sourceDayFolder: dayDir,
        dayName: dayLabel,
        mediaType: still ? "still_photo" : "video_clip",
        clipDurationSec: still ? 3 : 15,
        suggestedInSec: 0,
        suggestedOutSec: 2,
        sourceTag: "proxy_library",
        alreadyUsedInReel: false,
      });
    }
  }
  out.sort((a, b) => Number(a.hasTalkingFace) - Number(b.hasTalkingFace) || a.filename.localeCompare(b.filename));
  return out;
}

export function triggerDayIndex(dir: string, force = false) {
  return startIndexJob({ dir, provider: "auto", force });
}
