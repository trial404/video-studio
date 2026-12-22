import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { CleanShot, DayClipIndex, IndexedAsset } from "../shared/clipIndexSchema";
import type { DayAudit, ShippedStoryTheme, TokenLedger } from "../shared/dayAuditSchema";
import type { ContentDomain } from "../shared/proposalId";
import {
  ReferenceCardSchema,
  type AudioContract,
  type CollaborativeLens,
  type EditorCraftRead,
  type ReferenceCard,
  type ReferenceHumanSpec,
  type RefSlotSpec,
} from "../shared/refSchema";
import type { ProjectDocument } from "../shared/schema";
import { runEphemeralAgent } from "./agentRunner";
import { readDailiesManifest, readDayAudit, readDayMemory, readHandoffReport, readTokenLedger, writeDayAudit } from "./dayAuditStore";
import { readClipIndex, startIndexJob } from "./indexOrchestrator";
import { jobManager } from "./jobManager";
import { REFERENCES_ROOT } from "./projectStore";
import {
  overlayLinkedProjectOntoBoard,
  syncTab1SlotToProject,
  upsertReferenceProposalProject,
  upsertStoryProposalProject,
  upsertYapProposalProject,
} from "./proposalSyncService";
import { runPythonJob } from "./pythonBridge";
import { scanShippedStoryThemes } from "./shippedThemes";
import { buildRenderStages, renderProjectVideo } from "./remotionRenderer";

export interface MatchedRefSlot {
  slotIndex: number; startSec: number; durationSec: number; transition: string;
  selectId: string; assetId: string; filename: string; proxyPath: string;
  sourceDayFolder?: string;
  clipDurationSec?: number;
  mediaType?: "video_clip" | "still_photo";
  atomRole?: string; motionClass?: string; keyframePath?: string;
  roleLabel?: string; reason?: string;
  sourceInSec: number; sourceOutSec: number; score: number;
  playbackRate?: number;
  clipNativeFps?: number;
  humanLocked?: boolean;
  needsChange?: boolean;
  unfilled?: boolean;
  refStartSec?: number;
  refVisualIntent?: string;
  refEmotionalBeat?: string;
  refMustHave?: string;
  refRejectIf?: string;
  whyPicked?: string;
  whyLeftBlank?: string;
  criticNote?: string;
  clipDescription?: string;
  clipSpatialFeel?: string;
  clipExperientialVibes?: string[];
  clipVisualTier?: string;
  clipHumanNote?: string;
}
export interface DiscoveredRefMatch {
  refId: string; title: string; refVideoPath: string; rotation: number;
  durationSec: number; totalSlots: number; matchedSlots: number; uniqueAssetsUsed: number;
  fitScore: number; fitBadge: "STRONG_FIT" | "GOOD_FIT" | "LOW_FIT" | "NEEDS_STAGE_B";
  stageBVerified: boolean;
  aiCastReady: boolean;
  partialCast?: boolean;
  filledSlots?: number;
  blankSlots?: number;
  criticReviewed?: boolean;
  pairedRefFrames?: boolean;
  physicsCompatible?: boolean; aiReason?: string;
  letterboxAspect: number; hasIntroTextHold: boolean; defaultHookText: string;
  pacingSummary: string; sampleThumbs: Array<{ path: string; sec: number; mediaType?: "video_clip" | "still_photo" }>; slots: MatchedRefSlot[];
  audioContract?: AudioContract;
  refAudioLufs?: number;
  humanSpec?: ReferenceHumanSpec;
  editorCraftRead?: EditorCraftRead;
  collaborativeLens?: CollaborativeLens;
  slotSpecs?: RefSlotSpec[];
  audioContractNote?: string;
  linkedProjectId?: string;
  linkedRevision?: number;
}
export interface DiscoveredYap {
  yapId: string; assetId: string; filename: string; proxyPath: string;
  inSec: number; outSec: number; rawDurationSec: number; tightenedDurationSec: number;
  cutDeadAirSec: number; hookLine: string; corePoint: string; windContaminated: boolean;
  liveAudioWatchability?: number; aiRank?: number; aiReason?: string;
  yapArchetype?: "strong_take" | "strong_take_education" | "small_epiphany" | "humor_scenario" | "story_time";
  yapStyle?: "walking_candid" | "visual_overlay";
  keptSpans?: Array<[number, number]>;
  brollAssetIds?: string[];
  bridgeTitles?: Array<{ atSpanIndex: number; text: string }>;
  internalTrimRangesSec: Array<[number, number]>; previewWords: Array<{ word: string; removed: boolean }>;
  linkedProjectId?: string;
  linkedRevision?: number;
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
  linkedProjectId?: string;
  linkedRevision?: number;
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
  dayMemory: string;
  shippedStoryThemes: ShippedStoryTheme[];
  chronologicalStrip: Array<{ assetId: string; filename: string; thumbPath: string; sec: number; label: string }>;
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

function parseHardDisqualifiers(spec?: ReferenceHumanSpec): {
  noStills: boolean;
  noWalking: boolean;
  noPan: boolean;
  noHumanFace: boolean;
} {
  const txt = `${spec?.hardDisqualifiers ?? ""}`.toLowerCase();
  if (!txt.trim()) return { noStills: false, noWalking: false, noPan: false, noHumanFace: false };
  return {
    noStills: /\b(no|avoid|never|ban)\b[^.;,\n]{0,24}\b(still|stills|photo|photos)\b/.test(txt),
    noWalking: /\b(no|avoid|never|ban)\b[^.;,\n]{0,24}\b(walk|walking|pov_walk|forward_walk)\b/.test(txt),
    noPan: /\b(no|avoid|never|ban)\b[^.;,\n]{0,24}\b(pan|panning|tilt|handheld pan)\b/.test(txt),
    noHumanFace: /\b(no|avoid|never|ban)\b[^.;,\n]{0,24}\b(selfie|selfies|face|faces|talking)\b/.test(txt),
  };
}

function scoreAndMatchReference(idx: DayClipIndex, ref: ReferenceCard): DiscoveredRefMatch {
  const cuts = ref.telemetry.cuts;
  const disq = parseHardDisqualifiers(ref.humanSpec);
  const pool: Array<{ asset: IndexedAsset; shot: CleanShot; availSec: number; isStill: boolean }> = [];
  for (const asset of Object.values(idx.assets)) {
    if (!fs.existsSync(asset.proxyPath)) continue;
    for (const shot of asset.cleanShots) {
      if (!isScenicEligible(asset, shot)) continue;
      const still = isStillAsset(asset, shot);
      if (disq.noStills && still) continue;
      if (disq.noWalking && (shot.motionClass === "forward_walk" || shot.isWalkingShot || shot.atomRole === "forward_walk_glide")) continue;
      if (disq.noPan && (shot.motionClass === "pan_left" || shot.motionClass === "pan_right" || shot.motionClass === "tilt_up_reveal" || shot.atomRole === "mid_pan_glide")) continue;
      if (disq.noHumanFace && (shot.hasTalkingFace || shot.atomRole === "silent_human_reaction")) continue;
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
      const spec = ref.slotSpecs?.find((sp) => sp.slotIndex === i);
      matched.push({
        slotIndex: i, startSec: c.relSec, durationSec: needSec, transition: c.transition ?? "hard_cut",
        selectId: best.shot.selectId, assetId: best.asset.assetId, filename: best.asset.filename,
        proxyPath: best.asset.proxyPath, mediaType: best.isStill ? "still_photo" : "video_clip",
        atomRole: best.shot.atomRole, motionClass: best.shot.motionClass, keyframePath: best.shot.keyframePath,
        sourceInSec: best.inSec,
        sourceOutSec: Number((best.inSec + needSec).toFixed(3)), score: Math.max(10, Math.min(100, best.score)),
        refStartSec: c.relSec,
        ...(spec ? { refVisualIntent: spec.visualIntent, refEmotionalBeat: spec.emotionalBeat, refMustHave: spec.mustHave, refRejectIf: spec.rejectIf } : {}),
        clipDescription: best.shot.description,
        clipSpatialFeel: best.shot.spatialFeel,
        clipExperientialVibes: best.shot.experientialVibes,
        clipVisualTier: best.shot.visualTier,
        clipHumanNote: best.shot.humanNote,
        clipNativeFps: best.asset.nativeFps,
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
  const refLufs = typeof ref.telemetry.audio?.integratedLufs === "number" ? ref.telemetry.audio.integratedLufs : undefined;
  const effectiveContract: AudioContract | undefined =
    ref.audioContract ?? (refLufs !== undefined && refLufs <= -32 ? "platform_native_audio" : undefined);
  const audioContractNote =
    effectiveContract === "platform_native_audio"
      ? "Platform-native audio contract: screen-recorded ref audio omitted from A3_MUSIC (dual-stem trending export enabled)."
      : effectiveContract === "clean_local_track"
        ? "Clean local track contract: attach a verified local track on A3_MUSIC (ref video audio omitted)."
        : effectiveContract === "voice_plus_bed"
          ? "Voice + bed contract: ref bed attenuated to -18 dB under voice."
          : undefined;

  return {
    refId: ref.refId, title: ref.title, refVideoPath: ref.files.excerptProxyPath,
    rotation: ref.telemetry.rotation ?? 0, letterboxAspect: Number((ref.telemetry as any).letterboxAspect ?? 0), hasIntroTextHold: hasIntroHold, defaultHookText: hasIntroHold ? "Pyrenees|feels like a|dream" : "", durationSec: Number(totalDur.toFixed(1)),
    totalSlots: cuts.length, matchedSlots: matched.length, uniqueAssetsUsed: assetUsedStarts.size,
    fitScore, fitBadge, stageBVerified, aiCastReady: false,
    pacingSummary: `${totalDur.toFixed(1)}s · ${cuts.length} cuts (${(totalDur / Math.max(1, cuts.length)).toFixed(2)}s avg${micro > 3 ? ` · ${micro} micro-cuts` : ""})`,
    sampleThumbs: matched.slice(0, 4).map((m) => ({ path: m.proxyPath, sec: m.mediaType === "still_photo" ? 0 : Number((m.sourceInSec + m.durationSec * 0.5).toFixed(2)), mediaType: m.mediaType })),
    slots: matched,
    ...(effectiveContract ? { audioContract: effectiveContract } : {}),
    ...(refLufs !== undefined ? { refAudioLufs: refLufs } : {}),
    ...(ref.humanSpec ? { humanSpec: ref.humanSpec } : {}),
    ...(ref.editorCraftRead ? { editorCraftRead: ref.editorCraftRead } : {}),
    ...(ref.collaborativeLens ? { collaborativeLens: ref.collaborativeLens } : {}),
    ...(ref.slotSpecs?.length ? { slotSpecs: ref.slotSpecs } : {}),
    ...(audioContractNote ? { audioContractNote } : {}),
  };
}

export function normalizeYapIdAlias(yapId: string): string {
  return yapId.replace(/_y(\d{2})$/, "_yap_$1");
}

function computeDeadAirTrims(
  words: Array<{ word: string; start: number; end: number }>,
  inSec: number,
  outSec: number
): { trims: Array<[number, number]>; cutSec: number } {
  const winWords = words.filter((w) => w.word?.trim() && w.end > inSec && w.start < outSec);
  const trims: Array<[number, number]> = [];
  for (let k = 0; k < winWords.length - 1; k++) {
    if (winWords[k + 1].start - winWords[k].end > 0.75) {
      const t0 = Number((winWords[k].end + 0.12).toFixed(2));
      const t1 = Number((winWords[k + 1].start - 0.08).toFixed(2));
      if (t1 > t0 + 0.15) trims.push([t0, t1]);
    }
  }
  const cutSec = Number(trims.reduce((s, [a, b]) => s + Math.max(0, b - a), 0).toFixed(1));
  return { trims, cutSec };
}

function mergeTrimRanges(
  inSec: number,
  outSec: number,
  ...lists: Array<Array<[number, number]> | undefined>
): { trims: Array<[number, number]>; cutSec: number } {
  const flat: Array<[number, number]> = [];
  for (const list of lists) {
    for (const [a, b] of list ?? []) {
      const t0 = Math.max(inSec, Number(a));
      const t1 = Math.min(outSec, Number(b));
      if (t1 > t0 + 0.1) flat.push([Number(t0.toFixed(2)), Number(t1.toFixed(2))]);
    }
  }
  flat.sort((x, y) => x[0] - y[0]);
  const merged: Array<[number, number]> = [];
  for (const [t0, t1] of flat) {
    const prev = merged[merged.length - 1];
    if (prev && t0 <= prev[1] + 0.05) prev[1] = Math.max(prev[1], t1);
    else merged.push([t0, t1]);
  }
  const cutSec = Number(merged.reduce((s, [a, b]) => s + Math.max(0, b - a), 0).toFixed(1));
  return { trims: merged, cutSec };
}

export function mineYaps(idx: DayClipIndex): DiscoveredYap[] {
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
        const { trims, cutSec } = computeDeadAirTrims(allW, inSec, outSec);
        out.push({
          yapId: `${asset.assetId}_yap_${String(yIdx).padStart(2, "0")}`,
          assetId: asset.assetId, filename: asset.filename, proxyPath: asset.proxyPath,
          inSec, outSec, rawDurationSec: Number((outSec - inSec).toFixed(1)),
          tightenedDurationSec: Number(Math.max(8, outSec - inSec - cutSec).toFixed(1)),
          cutDeadAirSec: cutSec,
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

export function discoverDay(dir: string, opts?: { skipProjectOverlay?: boolean }): DayDiscoveryBoard {
  const dayName = path.basename(dir);
  const rawClipCount = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => /\.(mp4|mov|m4v)$/i.test(f) && !f.startsWith(".")).length : 0;
  const handoffReport = readHandoffReport(dir);
  const dayAudit = readDayAudit(dir);
  const dayMemory = readDayMemory(dir);
  const shippedStoryThemes = scanShippedStoryThemes({ excludeDayDir: dir });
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
      handoffReport, dayAudit, dayMemory, shippedStoryThemes, chronologicalStrip: [], tokenLedger, dailiesManifest, atomStats: emptyStats,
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
        const refCard = refCardMap.get(m.refId);
        const refCuts = refCard?.telemetry.cuts ?? [];
        const specByIdx = new Map((refCard?.slotSpecs ?? []).map((sp) => [sp.slotIndex, sp]));
        const crossDayCache = new Map<string, DayClipIndex | null>();
        const getSourceIdx = (dayDir?: string): DayClipIndex | null => {
          if (!dayDir || dayDir === dir) return idx;
          if (!crossDayCache.has(dayDir)) crossDayCache.set(dayDir, readClipIndex(dayDir));
          return crossDayCache.get(dayDir) ?? null;
        };
        const rebuilt: MatchedRefSlot[] = [];
        for (const ov of [...rec.slotOverrides].sort((a, b) => a.slotIndex - b.slotIndex)) {
          const cut = refCuts[ov.slotIndex];
          const spec = specByIdx.get(ov.slotIndex);
          const refStart = cut?.relSec ?? ov.startSec ?? 0;
          const durSec = ov.durationSec ?? cut?.shotDurSec ?? Math.max(0.5, (ov.sourceOutSec ?? 0) - (ov.sourceInSec ?? 0));
          const startSec = ov.startSec ?? cut?.relSec ?? (rebuilt.length ? rebuilt[rebuilt.length - 1].startSec + rebuilt[rebuilt.length - 1].durationSec : 0);
          if (ov.unfilled || !ov.assetId) {
            rebuilt.push({
              slotIndex: ov.slotIndex,
              startSec: Number(startSec.toFixed(3)),
              durationSec: Number(durSec.toFixed(3)),
              transition: cut?.transition ?? "hard_cut",
              selectId: "",
              assetId: "",
              filename: "BLANK SLOT",
              proxyPath: "",
              sourceDayFolder: dir,
              mediaType: "video_clip",
              roleLabel: ov.roleLabel || spec?.visualIntent,
              reason: ov.whyLeftBlank || ov.reason,
              whyLeftBlank: ov.whyLeftBlank || ov.reason,
              criticNote: ov.criticNote,
              refStartSec: Number(refStart.toFixed(3)),
              refVisualIntent: spec?.visualIntent,
              refMustHave: spec?.mustHave,
              refRejectIf: spec?.rejectIf,
              sourceInSec: 0,
              sourceOutSec: 0,
              score: 0,
              unfilled: true,
              needsChange: true,
            });
            continue;
          }
          const srcIdx = getSourceIdx(ov.sourceDayFolder);
          const a = srcIdx?.assets[ov.assetId] ?? idx.assets[ov.assetId];
          const resolvedProxy = (ov.proxyPath && fs.existsSync(ov.proxyPath)) ? ov.proxyPath : a?.proxyPath;
          if (!resolvedProxy || !fs.existsSync(resolvedProxy)) continue;
          const sh = a?.cleanShots.find((cs) => cs.selectId === ov.selectId) ?? a?.cleanShots[0];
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
            roleLabel: ov.roleLabel || spec?.visualIntent,
            reason: ov.whyPicked || ov.reason,
            whyPicked: ov.whyPicked || ov.reason,
            criticNote: ov.criticNote,
            refStartSec: Number(refStart.toFixed(3)),
            refVisualIntent: spec?.visualIntent,
            refEmotionalBeat: spec?.emotionalBeat,
            refMustHave: spec?.mustHave,
            refRejectIf: spec?.rejectIf,
            clipDescription: sh?.description,
            clipSpatialFeel: sh?.spatialFeel,
            clipExperientialVibes: sh?.experientialVibes,
            clipVisualTier: sh?.visualTier,
            clipHumanNote: sh?.humanNote,
            clipNativeFps: a?.nativeFps,
            ...(typeof ov.playbackRate === "number" ? { playbackRate: ov.playbackRate } : {}),
            sourceInSec: Number(ov.sourceInSec.toFixed(3)),
            sourceOutSec: Number(ov.sourceOutSec.toFixed(3)),
            score: 96,
          });
        }
        if (rebuilt.length > 0) nextSlots = rebuilt;
      }
      const filledCount = nextSlots.filter((s) => !s.unfilled && Boolean(s.assetId)).length;
      const blankCount = nextSlots.length - filledCount;
      const isPartial = Boolean(rec.partialCast || (blankCount > 0 && filledCount > 0));
      const aiCastReady = Boolean((rec.recommended || isPartial) && rec.physicsCompatible && (rec.slotOverrides?.length ?? 0) > 0 && filledCount > 0);
      const uniqueCount = new Set(nextSlots.filter((s) => !s.unfilled && s.assetId).map((s) => s.assetId)).size;
      const totalDur = rec.overrideDurationSec ?? Number(nextSlots.reduce((s, x) => s + x.durationSec, 0).toFixed(1));
      return {
        ...m,
        slots: nextSlots,
        matchedSlots: filledCount,
        totalSlots: rec.slotOverrides?.length ? nextSlots.length : m.totalSlots,
        filledSlots: filledCount,
        blankSlots: blankCount,
        partialCast: isPartial,
        criticReviewed: rec.verification?.criticReviewed,
        pairedRefFrames: rec.verification?.pairedRefFrames,
        uniqueAssetsUsed: uniqueCount,
        durationSec: totalDur,
        letterboxAspect: rec.overrideLetterboxAspect ?? m.letterboxAspect,
        sampleThumbs: nextSlots.filter((s) => !s.unfilled && s.proxyPath).slice(0, 4).map((s) => ({
          path: s.keyframePath || s.proxyPath,
          sec: s.keyframePath || s.mediaType === "still_photo" ? 0 : Number((s.sourceInSec + s.durationSec * 0.5).toFixed(2)),
          mediaType: s.mediaType,
        })),
        fitScore: Math.round(rec.fitScore),
        stageBVerified: true,
        aiCastReady,
        physicsCompatible: rec.physicsCompatible,
        aiReason: rec.reason,
        fitBadge: !rec.physicsCompatible || (!rec.recommended && !isPartial)
          ? "LOW_FIT"
          : rec.fitScore >= 76 ? "STRONG_FIT" : "GOOD_FIT",
      };
    });
  }
  referenceMatches.sort((a, b) => b.fitScore - a.fitScore);

  let minedYaps = mineYaps(idx);
  if (dayAudit?.rankedYaps?.length) {
    const yapMap = new Map(dayAudit.rankedYaps.map((y) => [normalizeYapIdAlias(y.yapId), y]));
    for (const r of dayAudit.rankedYaps) {
      const a = idx.assets[r.assetId];
      const { inSec, outSec } = r;
      if (!a || inSec == null || outSec == null || outSec <= inSec || outSec > a.durationSec) continue;
      const normId = normalizeYapIdAlias(r.yapId);
      const candidate =
        a.yapCandidates.find((c) => normalizeYapIdAlias(c.yapId) === normId) ??
        minedYaps.find((y) => normalizeYapIdAlias(y.yapId) === normId);
      if (!candidate) continue;
      const duration = Number((outSec - inSec).toFixed(2));
      const deadAir = computeDeadAirTrims(a.transcriptWords ?? [], inSec, outSec);
      const { trims, cutSec } = mergeTrimRanges(inSec, outSec, deadAir.trims, r.dropSpans);
      const validKept = r.keptSpans?.filter(([k0, k1]) => k1 > k0 + 0.3 && k1 <= a.durationSec);
      const keptDur = validKept?.length
        ? Number(validKept.reduce((s, [k0, k1]) => s + (k1 - k0), 0).toFixed(1))
        : Number(Math.max(5.5, duration - cutSec).toFixed(1));
      minedYaps = minedYaps.filter((y) => normalizeYapIdAlias(y.yapId) !== normId);
      minedYaps.push({
        yapId: normId,
        assetId: a.assetId,
        filename: a.filename,
        proxyPath: a.proxyPath,
        inSec,
        outSec,
        hookLine: r.hookLine || candidate.hookLine,
        corePoint: r.corePoint || candidate.corePoint,
        windContaminated: candidate.windContaminated,
        yapArchetype: r.yapArchetype,
        yapStyle: r.yapStyle,
        ...(validKept?.length ? { keptSpans: validKept } : {}),
        ...(r.brollAssetIds?.length ? { brollAssetIds: r.brollAssetIds } : {}),
        ...(r.bridgeTitles?.length ? { bridgeTitles: r.bridgeTitles } : {}),
        rawDurationSec: duration,
        tightenedDurationSec: keptDur,
        cutDeadAirSec: cutSec,
        internalTrimRangesSec: trims,
        previewWords: (a.transcriptWords ?? [])
          .filter((w) => w.word?.trim() && w.end > inSec && w.start < outSec)
          .map((w) => ({
            word: w.word.trim(),
            removed: trims.some(([t0, t1]) => w.start >= t0 && w.end <= t1),
          })),
      });
    }
    minedYaps = minedYaps.map((y) => {
      const r = yapMap.get(normalizeYapIdAlias(y.yapId));
      if (!r) return y;
      return {
        ...y,
        hookLine: r.hookLine || y.hookLine,
        corePoint: r.corePoint || y.corePoint,
        liveAudioWatchability: r.liveAudioWatchability,
        aiRank: r.rank,
        aiReason: r.reason,
        ...(r.yapArchetype ? { yapArchetype: r.yapArchetype } : {}),
        ...(r.yapStyle ? { yapStyle: r.yapStyle } : {}),
        ...(r.keptSpans?.length ? { keptSpans: r.keptSpans } : {}),
        ...(r.brollAssetIds?.length ? { brollAssetIds: r.brollAssetIds } : {}),
        ...(r.bridgeTitles?.length ? { bridgeTitles: r.bridgeTitles } : {}),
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

  const sortedAssets = [...assets]
    .filter((a) => a.proxyPath && fs.existsSync(a.proxyPath))
    .sort((a, b) => a.filename.localeCompare(b.filename));
  const stripTarget = Math.min(14, sortedAssets.length);
  const chronologicalStrip: DayDiscoveryBoard["chronologicalStrip"] = [];
  for (let i = 0; i < stripTarget; i++) {
    const idxPos = stripTarget === 1 ? 0 : Math.round((i * (sortedAssets.length - 1)) / (stripTarget - 1));
    const a = sortedAssets[idxPos];
    const bestShot = a.cleanShots.find((s) => s.keyframePath && fs.existsSync(s.keyframePath)) ?? a.cleanShots[0];
    const thumbPath = bestShot?.keyframePath && fs.existsSync(bestShot.keyframePath) ? bestShot.keyframePath : a.proxyPath;
    const sec = thumbPath === a.proxyPath && !isStillAsset(a) ? Number(((bestShot?.visualPeakSec ?? a.durationSec * 0.35)).toFixed(2)) : 0;
    const label = a.transcriptWords?.length ? `${a.assetId} · talk` : a.assetId;
    chronologicalStrip.push({ assetId: a.assetId, filename: a.filename, thumbPath, sec, label });
  }

  const board: DayDiscoveryBoard = {
    dayFolder: dir, dayName, indexed: true, stageBCommitted: Boolean(idx.stageBCommitted),
    rawClipCount, stillCount, cleanSubShotCount, talkingClipCount, transcriptSummary, layer1Warnings,
    handoffReport, dayAudit, dayMemory, shippedStoryThemes, chronologicalStrip, tokenLedger, dailiesManifest, atomStats,
    referenceMatches, minedYaps, storyPackages,
  };
  if (!opts?.skipProjectOverlay) {
    overlayLinkedProjectOntoBoard(dir, board, idx);
  }
  return board;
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

function enqueueProxyRender(project: ProjectDocument, projectJsonPath: string, label: string) {
  const { job } = jobManager.enqueueJob({
    projectId: project.projectId, jobType: "render-video", label, engine: "VideoToolbox GPU",
    stages: buildRenderStages("proxy"),
    runner: (jobCtx) => renderProjectVideo({ project, projectJsonPath, mode: "proxy", jobCtx }),
  });
  return { jobId: job.jobId, projectId: project.projectId };
}

export async function renderDiscoveredProposal(body: {
  dir: string; kind: "reference" | "yap" | "live_story" | "vo_scratch" | "vo_recorded" | "emergent_story";
  refId?: string; yapId?: string; storyId?: string; scriptText?: string; title?: string; voPaths?: string[];
  framingMode?: "auto_ref" | "cinema_5_4" | "cinema_4_3" | "full_9_16";
  gradeMode?: "ref_moody" | "alpine_crisp" | "none"; hookText?: string; domain?: ContentDomain; allowManualTemplate?: boolean;
}) {
  const board = discoverDay(body.dir, { skipProjectOverlay: true });
  if (!board.indexed) throw new Error("Index this folder first.");
  const idx = readClipIndex(body.dir)!;

  if (body.kind === "reference") {
    const up = await upsertReferenceProposalProject({
      dir: body.dir, board, idx, refId: body.refId, framingMode: body.framingMode, hookText: body.hookText, domain: body.domain, allowManualTemplate: body.allowManualTemplate,
    });
    return {
      jobs: [{ ...enqueueProxyRender(up.project, up.projectJsonPath, `Ref · ${up.match.title}`), title: up.project.meta.title, bucket: "ref_template", refVideoPath: up.match.refVideoPath, rotation: up.match.rotation }],
    };
  }
  if (body.kind === "yap") {
    const up = await upsertYapProposalProject({ dir: body.dir, yapId: body.yapId, board, idx, domain: body.domain });
    return {
      jobs: [{ ...enqueueProxyRender(up.project, up.projectJsonPath, `Yap · ${up.hookLine.slice(0, 36)}`), title: up.hookLine.slice(0, 60), bucket: "yap" }],
    };
  }
  if (body.kind === "live_story") {
    const up = await upsertStoryProposalProject({ dir: body.dir, board, idx, kind: "live_story", isScenicEligibleFn: isScenicEligible, domain: body.domain });
    return {
      jobs: [{ ...enqueueProxyRender(up.project, up.projectJsonPath, up.project.meta.title), title: up.project.meta.title, bucket: "narrative" }],
    };
  }

  const voList = body.voPaths?.length ? body.voPaths : [null];
  const jobs: Array<{ jobId: string; projectId: string; title: string; bucket: string }> = [];
  for (let vi = 0; vi < voList.length; vi++) {
    const rawVo = voList[vi];
    const up = await upsertStoryProposalProject({
      dir: body.dir, board, idx, kind: rawVo ? "vo_recorded" : body.kind, storyId: body.storyId, title: body.title,
      scriptText: body.scriptText, rawVoPath: rawVo, takeIndex: rawVo || voList.length > 1 ? vi : undefined,
      isScenicEligibleFn: isScenicEligible, domain: body.domain,
    });
    if (up.project.tracks.find((t) => t.id === "V1_MAIN")!.items.length === 0) throw new Error("No B-roll shots available.");
    jobs.push({ ...enqueueProxyRender(up.project, up.projectJsonPath, up.title), title: up.title, bucket: vi === 0 ? "narrative" : "vo_variant" });
  }
  return { jobs };
}

export async function exportDiscoveredProposalToFcpxml(body: {
  dir: string; kind: "reference" | "yap"; refId?: string; yapId?: string;
  framingMode?: "auto_ref" | "cinema_5_4" | "cinema_4_3" | "full_9_16"; hookText?: string; openInFcp?: boolean; domain?: ContentDomain; allowManualTemplate?: boolean;
}) {
  const board = discoverDay(body.dir, { skipProjectOverlay: true });
  if (!board.indexed) throw new Error("Index this folder first.");
  const idx = readClipIndex(body.dir)!;
  const up = body.kind === "reference"
    ? await upsertReferenceProposalProject({ dir: body.dir, board, idx, refId: body.refId, framingMode: body.framingMode, hookText: body.hookText, domain: body.domain, allowManualTemplate: body.allowManualTemplate })
    : await upsertYapProposalProject({ dir: body.dir, yapId: body.yapId, board, idx, domain: body.domain });

  const basename = up.project.projectId.replace(/[^a-z0-9_-]+/gi, "_");
  const fcpRes = await runPythonJob<{
    fcpxmlPath: string; fcpxmlVersion: string; originalsLinked: number; proxiesLinked: number;
    v1AudioMuted?: boolean; extractedAudioFiles?: number; poeticHookTitles?: number; subtitleTitles?: number;
  }>({
    script: "otio_export.py", subcommand: "export",
    args: { projectPath: up.projectJsonPath, outputDir: up.groupOutRoot, basename, onlyFcpxml: true, preferOriginals: true },
    jobType: "export-fcpxml", projectId: up.project.projectId,
  });

  let openedInFcp = false;
  if (body.openInFcp !== false && fcpRes.fcpxmlPath && fs.existsSync(fcpRes.fcpxmlPath)) {
    const fcpInstalled = fs.existsSync("/Applications/Final Cut Pro.app");
    const child = spawn("open", fcpInstalled ? ["-a", "Final Cut Pro", fcpRes.fcpxmlPath] : ["-R", fcpRes.fcpxmlPath], { detached: true, stdio: "ignore" });
    child.unref();
    openedInFcp = fcpInstalled;
  }
  return { projectId: up.project.projectId, projectJsonPath: up.projectJsonPath, title: up.project.meta.title, openedInFcp, ...fcpRes };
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
  visualTier?: "HERO" | "USABLE" | "SKIP_FILLER";
  spatialFeel?: string;
  description?: string;
  humanNote?: string;
  keywords?: string[];
  discardZones?: Array<{ startSec: number; endSec: number; reason: string; detail?: string }>;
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

export async function updateDiscoveredSlot(body: {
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

  const { unfilled: _u, whyLeftBlank: _w, playbackRate: prevRate, ...restCur } = cur;
  slots[sIdx] = {
    ...restCur,
    unfilled: false,
    ...(body.assetId === cur.assetId && prevRate ? { playbackRate: prevRate } : {}),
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
  writeDayAudit(body.dir, { ...prev, refRecommendations: nextRecs }, { recordLedger: false });
  await syncTab1SlotToProject({
    dir: body.dir,
    refId: body.refId,
    slotIndex: body.slotIndex,
    updatedSlot: slots[sIdx],
    asset,
    isStill: still,
  });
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
  writeDayAudit(body.dir, { ...prev, emergentStories: nextStories }, { recordLedger: false });
  return { board: discoverDay(body.dir) };
}

export async function openDiscoveredProposalInEditor(body: {
  dir: string; kind: "reference" | "yap" | "vo_scratch" | "live_story" | "emergent_story" | "vo_recorded";
  refId?: string; yapId?: string; storyId?: string; scriptText?: string; title?: string;
  framingMode?: "auto_ref" | "cinema_5_4" | "cinema_4_3" | "full_9_16";
  hookText?: string; flaggedSlotIndices?: number[]; domain?: ContentDomain; allowManualTemplate?: boolean; blankTemplate?: boolean;
}) {
  const board = discoverDay(body.dir, { skipProjectOverlay: true });
  if (!board.indexed) throw new Error("Index this folder first.");
  const idx = readClipIndex(body.dir)!;
  const up = body.kind === "reference"
    ? await upsertReferenceProposalProject({
        dir: body.dir, board, idx, refId: body.refId, framingMode: body.framingMode,
        hookText: body.hookText, flaggedSlotIndices: body.flaggedSlotIndices, domain: body.domain,
        allowManualTemplate: body.allowManualTemplate, blankTemplate: body.blankTemplate,
      })
    : body.kind === "yap"
      ? await upsertYapProposalProject({ dir: body.dir, yapId: body.yapId, board, idx, domain: body.domain })
      : await upsertStoryProposalProject({
          dir: body.dir, board, idx, kind: body.kind, storyId: body.storyId,
          title: body.title, scriptText: body.scriptText, isScenicEligibleFn: isScenicEligible, domain: body.domain,
        });
  return { projectId: up.project.projectId, projectJsonPath: up.projectJsonPath, project: up.project };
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
        visualTier: best?.visualTier,
        spatialFeel: best?.spatialFeel,
        description: best?.description,
        humanNote: best?.humanNote,
        keywords: best?.keywords,
        discardZones: (a.quarantinedZones ?? []).map((q) => ({
          startSec: q.startSec,
          endSec: q.endSec,
          reason: q.reason,
          detail: q.detail,
        })),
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
