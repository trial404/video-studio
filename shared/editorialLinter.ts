import type { DayClipIndex } from "./clipIndexSchema";
import type { StyleLane } from "./editIrSchema";
import type {
  AudioClipItem,
  MediaAsset,
  PhotoClipItem,
  ProjectDocument,
  Track,
  VideoClipItem,
} from "./schema";

export type LinterSeverity = "FAIL" | "WARN";

export type LinterRuleId =
  | "QUARANTINED_ZONE_LEAK"
  | "MUTED_TALKING_FACE"
  | "SPEECH_PHONEME_CLIPPED"
  | "UNBRIDGED_LIVE_BREAKOUT"
  | "DEAD_STATIC_PHOTO_HOLD"
  | "DUPLICATE_SOURCE_WINDOW"
  | "PHANTOM_ENVIRONMENT_SFX"
  | "VOICE_TO_MUSIC_MASKING"
  | "VO_CADENCE_VIOLATION"
  | "SAFE_ZONE_VIOLATION"
  | "TIMELINE_GAP_OR_HANDLE_OVERRUN"
  | "CONSECUTIVE_SAME_SCALE"
  | "VISUAL_PEAK_CHOPPED"
  | "SAME_SCALE_JUMP_CUT";

export interface LintIssue {
  ruleId: LinterRuleId;
  severity: LinterSeverity;
  trackId?: string;
  itemId?: string;
  startSec?: number;
  endSec?: number;
  message: string;
}

export interface LintOptions {
  lane?: StyleLane;
  clipIndex?: DayClipIndex;
  siblingUsedWindows?: Array<{ assetId: string; startSec: number; endSec: number; projectId: string }>;
}

export interface LintReport {
  status: "PASS" | "FAIL";
  failCount: number;
  warnCount: number;
  issues: LintIssue[];
}

function getTrack(project: ProjectDocument, id: string): Track | undefined {
  return project.tracks.find((t) => t.id === id);
}

function overlapSec(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

function getVideoSourceWindowSec(item: VideoClipItem, fps: number): [number, number] {
  const s0 = item.trimBeforeFrames / fps;
  const dur = (item.durationInFrames / fps) * (item.playbackRate || 1);
  return [s0, s0 + dur];
}

function getAudioSourceWindowSec(item: AudioClipItem, fps: number): [number, number] {
  const s0 = item.trimBeforeFrames / fps;
  const dur = item.durationInFrames / fps;
  return [s0, s0 + dur];
}

export function lintProject(project: ProjectDocument, opts: LintOptions = {}): LintReport {
  const fps = project.meta.fps || 24;
  const issues: LintIssue[] = [];
  const lane = opts.lane ?? "lane_1";
  const clipIndex = opts.clipIndex;

  const v1 = getTrack(project, "V1_MAIN");
  const v2 = getTrack(project, "V2_OVERLAY");
  const a1 = getTrack(project, "A1_LIVE");
  const a2 = getTrack(project, "A2_VO");
  const a3 = getTrack(project, "A3_MUSIC");
  const sfxTracks = project.tracks.filter((t) => t.kind === "audio_sfx" && !t.muted);

  const v1Items = [...(v1?.items ?? [])]
    .filter((i) => !i.muted)
    .sort((a, b) => a.startFrame - b.startFrame);
  const v2Items = [...(v2?.items ?? [])].filter((i) => !i.muted);
  const a1Items = [...(a1?.items ?? [])]
    .filter((i): i is AudioClipItem => i.type === "audio" && !i.muted && !a1?.muted)
    .sort((a, b) => a.startFrame - b.startFrame);
  const a2Items = [...(a2?.items ?? [])]
    .filter((i): i is AudioClipItem => i.type === "audio" && !i.muted && !a2?.muted)
    .sort((a, b) => a.startFrame - b.startFrame);
  const a3Items = [...(a3?.items ?? [])].filter(
    (i): i is AudioClipItem => i.type === "audio" && !i.muted && !a3?.muted
  );

  // 10. SAFE_ZONE_VIOLATION
  const s1 = getTrack(project, "S1_SUBS");
  const hasSubs = Boolean(s1 && s1.visible !== false && s1.items.some((i) => !i.muted));
  if (hasSubs) {
    const yPct = project.subtitleStyle?.yPercent ?? 68;
    if (yPct > 76 || yPct < 14) {
      issues.push({
        ruleId: "SAFE_ZONE_VIOLATION",
        severity: "FAIL",
        trackId: "S1_SUBS",
        message: `subtitleStyle.yPercent=${yPct}% violates IG Reels safe zone [14%..76%]`,
      });
    }
  }

  // 11. TIMELINE_GAP_OR_HANDLE_OVERRUN (V1_MAIN gaps + duration overrun)
  let cursor = 0;
  for (const it of v1Items) {
    if (it.startFrame > cursor) {
      issues.push({
        ruleId: "TIMELINE_GAP_OR_HANDLE_OVERRUN",
        severity: "FAIL",
        trackId: "V1_MAIN",
        itemId: it.id,
        startSec: cursor / fps,
        endSec: it.startFrame / fps,
        message: `Black gap on V1_MAIN from ${(cursor / fps).toFixed(2)}s to ${(it.startFrame / fps).toFixed(2)}s`,
      });
    }
    cursor = Math.max(cursor, it.startFrame + it.durationInFrames);

    if (it.type === "video") {
      const asset = project.assets[it.assetId];
      if (asset && asset.durationFrames > 0) {
        const neededEnd = it.trimBeforeFrames + Math.round(it.durationInFrames * (it.playbackRate || 1));
        if (neededEnd > asset.durationFrames + 2) {
          issues.push({
            ruleId: "TIMELINE_GAP_OR_HANDLE_OVERRUN",
            severity: "FAIL",
            trackId: "V1_MAIN",
            itemId: it.id,
            message: `Clip ${it.id} exceeds asset ${it.assetId} duration (${neededEnd}f > ${asset.durationFrames}f)`,
          });
        }
      }
    }
  }

  // 5. DEAD_STATIC_PHOTO_HOLD
  for (const it of [...v1Items, ...v2Items]) {
    if (it.type === "photo") {
      const photo = it as PhotoClipItem;
      const durSec = photo.durationInFrames / fps;
      const hasMotion = Boolean(
        photo.kenBurns &&
          (Math.abs(photo.kenBurns.endScale - photo.kenBurns.startScale) > 0.01 ||
            Math.abs(photo.kenBurns.endXPct - photo.kenBurns.startXPct) > 0.5 ||
            Math.abs(photo.kenBurns.endYPct - photo.kenBurns.startYPct) > 0.5)
      );
      if (durSec > 3.0 && !hasMotion) {
        issues.push({
          ruleId: "DEAD_STATIC_PHOTO_HOLD",
          severity: "FAIL",
          trackId: photo.trackId,
          itemId: photo.id,
          startSec: photo.startFrame / fps,
          endSec: (photo.startFrame + photo.durationInFrames) / fps,
          message: `Static photo ${photo.id} held ${durSec.toFixed(2)}s (>3.0s) without crop/KenBurns motion`,
        });
      }
    }
  }

  // 6. DUPLICATE_SOURCE_WINDOW (within project + sibling pool)
  const seenVideoWindows: Array<{ assetId: string; s0: number; s1: number; itemId: string }> = [];
  for (const it of [...v1Items, ...v2Items]) {
    if (it.type !== "video") continue;
    const [s0, s1] = getVideoSourceWindowSec(it, fps);
    for (const prev of seenVideoWindows) {
      if (prev.assetId === it.assetId && overlapSec(s0, s1, prev.s0, prev.s1) > 0.25) {
        issues.push({
          ruleId: "DUPLICATE_SOURCE_WINDOW",
          severity: "FAIL",
          trackId: it.trackId,
          itemId: it.id,
          startSec: it.startFrame / fps,
          message: `Duplicate source window on ${it.assetId} (${s0.toFixed(2)}-${s1.toFixed(2)}s overlaps ${prev.itemId})`,
        });
      }
    }
    if (opts.siblingUsedWindows) {
      for (const sib of opts.siblingUsedWindows) {
        if (sib.assetId === it.assetId && overlapSec(s0, s1, sib.startSec, sib.endSec) > 0.25) {
          issues.push({
            ruleId: "DUPLICATE_SOURCE_WINDOW",
            severity: "FAIL",
            trackId: it.trackId,
            itemId: it.id,
            message: `Clip ${it.assetId} (${s0.toFixed(2)}-${s1.toFixed(2)}s) already used in ${sib.projectId}`,
          });
        }
      }
    }
    seenVideoWindows.push({ assetId: it.assetId, s0, s1, itemId: it.id });
  }

  // 1. QUARANTINED_ZONE_LEAK & 2. MUTED_TALKING_FACE
  for (const it of [...v1Items, ...v2Items]) {
    if (it.type !== "video") continue;
    const [s0, s1] = getVideoSourceWindowSec(it, fps);
    const tl0 = it.startFrame / fps;
    const tl1 = (it.startFrame + it.durationInFrames) / fps;
    const idxAsset = clipIndex?.assets[it.assetId];

    if (idxAsset) {
      for (const qz of idxAsset.quarantinedZones) {
        if (overlapSec(s0, s1, qz.startSec, qz.endSec) > 0.1) {
          issues.push({
            ruleId: "QUARANTINED_ZONE_LEAK",
            severity: "FAIL",
            trackId: it.trackId,
            itemId: it.id,
            startSec: tl0,
            endSec: tl1,
            message: `${it.id} (${it.assetId} ${s0.toFixed(2)}-${s1.toFixed(2)}s) overlaps quarantined ${qz.reason} (${qz.startSec}-${qz.endSec}s)`,
          });
        }
      }
    }

    // Check talking face muted or under VO
    const cleanMatch = idxAsset?.cleanShots.find((cs) => overlapSec(s0, s1, cs.cleanInSec, cs.cleanOutSec) > 0.2);
    const assetMeta: MediaAsset | undefined = project.assets[it.assetId];
    const isTalkingFace =
      cleanMatch?.hasTalkingFace ??
      Boolean(assetMeta?.shotLog?.hasVerifiedSpeech && !it.linkedAudioClipId);

    if (isTalkingFace) {
      const voOverlaps = a2Items.some((vo) =>
        overlapSec(tl0, tl1, vo.startFrame / fps, (vo.startFrame + vo.durationInFrames) / fps) > 0.2
      );
      const liveMatches = a1Items.some((lv) =>
        overlapSec(tl0, tl1, lv.startFrame / fps, (lv.startFrame + lv.durationInFrames) / fps) > 0.2
      );
      if (voOverlaps || !liveMatches) {
        issues.push({
          ruleId: "MUTED_TALKING_FACE",
          severity: "FAIL",
          trackId: it.trackId,
          itemId: it.id,
          startSec: tl0,
          endSec: tl1,
          message: `Talking-face clip ${it.id} (${it.assetId}) is muted or covered by VO`,
        });
      }
    }
  }

  // 3. SPEECH_PHONEME_CLIPPED
  for (const sp of [...a1Items, ...a2Items]) {
    const asset = project.assets[sp.assetId];
    const words = asset?.transcriptWords;
    if (!words || words.length === 0) continue;
    const [s0, s1] = getAudioSourceWindowSec(sp, fps);
    for (const w of words) {
      // Mid-word cut if boundary falls strictly inside [w.start + 0.02, w.end - 0.02] or within <100ms of active word
      if (s0 > w.start + 0.02 && s0 < w.end - 0.02) {
        issues.push({
          ruleId: "SPEECH_PHONEME_CLIPPED",
          severity: "FAIL",
          trackId: sp.trackId,
          itemId: sp.id,
          startSec: sp.startFrame / fps,
          message: `Speech clip ${sp.id} starts mid-word ("${w.word}" ${w.start.toFixed(2)}-${w.end.toFixed(2)}s)`,
        });
        break;
      }
      if (s1 > w.start + 0.02 && s1 < w.end - 0.02) {
        issues.push({
          ruleId: "SPEECH_PHONEME_CLIPPED",
          severity: "FAIL",
          trackId: sp.trackId,
          itemId: sp.id,
          endSec: (sp.startFrame + sp.durationInFrames) / fps,
          message: `Speech clip ${sp.id} cuts mid-word ("${w.word}" ${w.start.toFixed(2)}-${w.end.toFixed(2)}s)`,
        });
        break;
      }
    }
  }

  // 4. UNBRIDGED_LIVE_BREAKOUT (A2_VO <-> A1_LIVE <250ms J-cut/fade gap)
  for (const vo of a2Items) {
    const v0 = vo.startFrame / fps;
    const v1Sec = (vo.startFrame + vo.durationInFrames) / fps;
    for (const lv of a1Items) {
      const l0 = lv.startFrame / fps;
      const l1 = (lv.startFrame + lv.durationInFrames) / fps;
      const gapVoToLive = l0 - v1Sec;
      const gapLiveToVo = v0 - l1;
      if (gapVoToLive >= 0 && gapVoToLive < 0.25 && lv.fadeInFrames / fps < 0.2) {
        issues.push({
          ruleId: "UNBRIDGED_LIVE_BREAKOUT",
          severity: "FAIL",
          trackId: "A1_LIVE",
          itemId: lv.id,
          startSec: l0,
          message: `Hard slam from VO ${vo.id} to live ${lv.id} (gap ${(gapVoToLive * 1000).toFixed(0)}ms, no >=250ms J-cut/fade)`,
        });
      }
      if (gapLiveToVo >= 0 && gapLiveToVo < 0.25 && vo.fadeInFrames / fps < 0.2) {
        issues.push({
          ruleId: "UNBRIDGED_LIVE_BREAKOUT",
          severity: "FAIL",
          trackId: "A2_VO",
          itemId: vo.id,
          startSec: v0,
          message: `Hard slam from live ${lv.id} to VO ${vo.id} (gap ${(gapLiveToVo * 1000).toFixed(0)}ms, no >=250ms J-cut/fade)`,
        });
      }
    }
  }

  // 7. PHANTOM_ENVIRONMENT_SFX (water SFX without visible water; footsteps without walking shot)
  if (clipIndex) {
    for (const tr of sfxTracks) {
      for (const it of tr.items) {
        if (it.type !== "audio" || it.muted) continue;
        const label = `${it.label ?? ""} ${it.assetId}`.toLowerCase();
        const isWaterSfx = /river|creek|stream|waterfall|water/.test(label);
        const isFootstepSfx = /footstep|step|gravel|scree|crunch/.test(label);
        if (!isWaterSfx && !isFootstepSfx) continue;

        const t0 = it.startFrame / fps;
        const t1 = (it.startFrame + it.durationInFrames) / fps;
        const overlappingV1 = v1Items.filter(
          (v): v is VideoClipItem =>
            v.type === "video" && overlapSec(t0, t1, v.startFrame / fps, (v.startFrame + v.durationInFrames) / fps) > 0.2
        );
        if (overlappingV1.length > 0) {
          const shots = overlappingV1.map((v) => {
            const [s0, s1] = getVideoSourceWindowSec(v, fps);
            return clipIndex.assets[v.assetId]?.cleanShots.find(
              (cs) => overlapSec(s0, s1, cs.cleanInSec, cs.cleanOutSec) > 0.1
            );
          });
          if (isWaterSfx && shots.every((s) => s && !s.hasVisibleWater)) {
            issues.push({
              ruleId: "PHANTOM_ENVIRONMENT_SFX",
              severity: "FAIL",
              trackId: tr.id,
              itemId: it.id,
              startSec: t0,
              message: `Water SFX ${it.id} plays over shots with hasVisibleWater=false`,
            });
          }
          if (isFootstepSfx && shots.every((s) => s && !s.isWalkingShot)) {
            issues.push({
              ruleId: "PHANTOM_ENVIRONMENT_SFX",
              severity: "FAIL",
              trackId: tr.id,
              itemId: it.id,
              startSec: t0,
              message: `Footstep SFX ${it.id} plays over non-walking shots`,
            });
          }
        }
      }
    }
  }

  // 8. VOICE_TO_MUSIC_MASKING
  const a3MasterGain = a3?.gainDb ?? 0;
  const duckAmt = project.audioMix?.musicDuckUnderSpeech ?? 0;
  for (const mus of a3Items) {
    const m0 = mus.startFrame / fps;
    const m1 = (mus.startFrame + mus.durationInFrames) / fps;
    const effMusDb = a3MasterGain + mus.gainDb - duckAmt * 18;
    const overlapsVoice = [...a1Items, ...a2Items].some(
      (sp) => overlapSec(m0, m1, sp.startFrame / fps, (sp.startFrame + sp.durationInFrames) / fps) > 0.3
    );
    if (overlapsVoice && effMusDb > -15) {
      issues.push({
        ruleId: "VOICE_TO_MUSIC_MASKING",
        severity: "FAIL",
        trackId: "A3_MUSIC",
        itemId: mus.id,
        startSec: m0,
        message: `Music ${mus.id} effective level under speech (${effMusDb.toFixed(1)} dB) leaves <15 dB margin`,
      });
    }
  }

  // 9. VO_CADENCE_VIOLATION
  for (let i = 1; i < a2Items.length; i++) {
    const prevEnd = (a2Items[i - 1].startFrame + a2Items[i - 1].durationInFrames) / fps;
    const curStart = a2Items[i].startFrame / fps;
    const gap = curStart - prevEnd;
    if (gap >= 0 && gap < 0.2) {
      issues.push({
        ruleId: "VO_CADENCE_VIOLATION",
        severity: "FAIL",
        trackId: "A2_VO",
        itemId: a2Items[i].id,
        startSec: curStart,
        message: `Zero-breath VO splice (${(gap * 1000).toFixed(0)}ms < 200ms) between ${a2Items[i - 1].id} and ${a2Items[i].id}`,
      });
    }
  }

  // Advisory / Lane-scoped: consecutive same shotScale without angle change,
  // plus VISUAL_PEAK_CHOPPED and SAME_SCALE_JUMP_CUT craft gates.
  if (clipIndex && v1Items.length >= 2) {
    const fastVisualLanes = new Set<StyleLane>(["lane_2", "lane_3", "lane_7"]);
    const scaleSeverity: LinterSeverity = fastVisualLanes.has(lane) ? "FAIL" : "WARN";
    let run = 0;
    let prevScale: string | undefined;
    let prevWasTalkingFace = false;

    for (const it of v1Items) {
      if (it.type !== "video") {
        run = 0;
        prevScale = undefined;
        prevWasTalkingFace = false;
        continue;
      }
      const [s0, s1] = getVideoSourceWindowSec(it, fps);
      const matchedShot = clipIndex.assets[it.assetId]?.cleanShots.find(
        (cs) => overlapSec(s0, s1, cs.cleanInSec, cs.cleanOutSec) > 0.1
      );

      // 12. VISUAL_PEAK_CHOPPED: cut leaves the shot before its marked visualPeakSec settles
      if (
        matchedShot &&
        typeof matchedShot.visualPeakSec === "number" &&
        matchedShot.visualPeakSec > s0 + 0.15 &&
        s1 < matchedShot.visualPeakSec + 0.25 &&
        matchedShot.cleanOutSec >= matchedShot.visualPeakSec + 0.25
      ) {
        issues.push({
          ruleId: "VISUAL_PEAK_CHOPPED",
          severity: "WARN",
          trackId: "V1_MAIN",
          itemId: it.id,
          startSec: it.startFrame / fps,
          endSec: (it.startFrame + it.durationInFrames) / fps,
          message: `Clip ${it.id} (${it.assetId}) cuts out at ${s1.toFixed(2)}s before visualPeakSec=${matchedShot.visualPeakSec.toFixed(2)}s settles`,
        });
      }

      // 13. SAME_SCALE_JUMP_CUT: back-to-back talking heads of identical scale without B-roll or angle relief
      const curTalkingFace = Boolean(matchedShot?.hasTalkingFace);
      const scale = matchedShot?.shotScale;
      if (
        curTalkingFace &&
        prevWasTalkingFace &&
        scale &&
        scale === prevScale &&
        lane !== "lane_5" &&
        lane !== "lane_8a" &&
        lane !== "lane_8c"
      ) {
        issues.push({
          ruleId: "SAME_SCALE_JUMP_CUT",
          severity: "WARN",
          trackId: "V1_MAIN",
          itemId: it.id,
          startSec: it.startFrame / fps,
          message: `Back-to-back ${scale} talking-head jump cut at ${it.id} without B-roll or scale relief`,
        });
      }

      if (scale && scale === prevScale) {
        run++;
        if (run >= 3) {
          issues.push({
            ruleId: "CONSECUTIVE_SAME_SCALE",
            severity: scaleSeverity,
            trackId: "V1_MAIN",
            itemId: it.id,
            startSec: it.startFrame / fps,
            message: `3+ consecutive ${scale} shots on V1_MAIN without scale contrast`,
          });
        }
      } else {
        run = 1;
        prevScale = scale;
      }
      prevWasTalkingFace = curTalkingFace;
    }
  }

  const failCount = issues.filter((i) => i.severity === "FAIL").length;
  const warnCount = issues.filter((i) => i.severity === "WARN").length;
  return {
    status: failCount > 0 ? "FAIL" : "PASS",
    failCount,
    warnCount,
    issues,
  };
}
