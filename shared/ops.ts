import type {
  AudioClipItem,
  AudioFxConfig,
  ProjectDocument,
  StudioOp,
  SubtitlePhraseItem,
  TimelineItem,
  Track,
  TrackId,
  VideoClipItem,
} from "./schema.js";

export interface ApplyStudioOpsResult {
  nextDoc: ProjectDocument;
  inverseOps: StudioOp[];
  summary: string;
}

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

function findTrack(doc: ProjectDocument, trackId: TrackId): Track {
  const track = doc.tracks.find((t) => t.id === trackId);
  if (!track) {
    throw new Error(`Track not found: ${trackId}`);
  }
  return track;
}

function findItemLocation(
  doc: ProjectDocument,
  itemId: string
): { track: Track; index: number; item: TimelineItem } | null {
  for (const track of doc.tracks) {
    const index = track.items.findIndex((i) => i.id === itemId);
    if (index !== -1) {
      return { track, index, item: track.items[index] };
    }
  }
  return null;
}

function sortTrackItems(track: Track): void {
  track.items.sort((a, b) => a.startFrame - b.startFrame || a.id.localeCompare(b.id));
}

function generateUniqueId(doc: ProjectDocument, baseId: string): string {
  const existing = new Set<string>();
  for (const t of doc.tracks) {
    for (const item of t.items) {
      existing.add(item.id);
    }
  }
  if (!existing.has(baseId)) return baseId;
  let counter = 2;
  while (existing.has(`${baseId}_${counter}`)) {
    counter++;
  }
  return `${baseId}_${counter}`;
}

function applySingleOp(
  doc: ProjectDocument,
  op: StudioOp
): { inverseOps: StudioOp[]; summary: string } {
  switch (op.op) {
    case "insert_item": {
      const targetTrackId = op.trackId ?? op.item.trackId;
      const track = findTrack(doc, targetTrackId);
      const existing = findItemLocation(doc, op.item.id);
      if (existing) {
        throw new Error(`Item already exists: ${op.item.id}`);
      }
      const itemToInsert = deepClone(op.item);
      itemToInsert.trackId = targetTrackId;
      track.items.push(itemToInsert);
      sortTrackItems(track);
      return {
        inverseOps: [{ op: "delete_item", itemId: itemToInsert.id, deleteLinkedAudio: false }],
        summary: `Inserted ${itemToInsert.type} ${itemToInsert.id} on ${targetTrackId}`,
      };
    }

    case "update_item": {
      const loc = findItemLocation(doc, op.itemId);
      if (!loc) {
        throw new Error(`Item not found: ${op.itemId}`);
      }
      const prevSnapshot = deepClone(loc.item) as Record<string, unknown>;
      const prevPatch: Record<string, unknown> = {};
      for (const key of Object.keys(op.patch)) {
        prevPatch[key] = prevSnapshot[key];
      }

      const targetItem = loc.item as Record<string, unknown>;
      for (const [key, val] of Object.entries(op.patch)) {
        if (key === "id" || key === "type") continue;
        if (val === undefined) {
          delete targetItem[key];
        } else {
          targetItem[key] = deepClone(val);
        }
      }

      // If trackId changed via patch, move between tracks
      const newTrackId = targetItem.trackId as TrackId;
      if (newTrackId !== loc.track.id) {
        loc.track.items.splice(loc.index, 1);
        const destTrack = findTrack(doc, newTrackId);
        destTrack.items.push(loc.item);
        sortTrackItems(destTrack);
      } else {
        sortTrackItems(loc.track);
      }

      return {
        inverseOps: [{ op: "update_item", itemId: op.itemId, patch: prevPatch }],
        summary: `Updated ${op.itemId}`,
      };
    }

    case "move_item": {
      const loc = findItemLocation(doc, op.itemId);
      if (!loc) {
        throw new Error(`Item not found: ${op.itemId}`);
      }
      const prevStartFrame = loc.item.startFrame;
      const prevTrackId = loc.track.id;
      const delta = op.startFrame - prevStartFrame;
      const destTrackId = op.trackId ?? prevTrackId;

      loc.item.startFrame = Math.max(0, Math.round(op.startFrame));
      if (destTrackId !== prevTrackId) {
        loc.track.items.splice(loc.index, 1);
        loc.item.trackId = destTrackId;
        const destTrack = findTrack(doc, destTrackId);
        destTrack.items.push(loc.item);
        sortTrackItems(destTrack);
      } else {
        sortTrackItems(loc.track);
      }

      const inverseOps: StudioOp[] = [
        {
          op: "move_item",
          itemId: op.itemId,
          startFrame: prevStartFrame,
          trackId: prevTrackId,
          moveLinkedAudio: false,
        },
      ];

      if (op.moveLinkedAudio && loc.item.type === "video" && loc.item.linkedAudioClipId) {
        const audioLoc = findItemLocation(doc, loc.item.linkedAudioClipId);
        if (audioLoc) {
          const prevAudioStart = audioLoc.item.startFrame;
          audioLoc.item.startFrame = Math.max(0, prevAudioStart + delta);
          sortTrackItems(audioLoc.track);
          inverseOps.push({
            op: "move_item",
            itemId: audioLoc.item.id,
            startFrame: prevAudioStart,
            trackId: audioLoc.track.id,
            moveLinkedAudio: false,
          });
        }
      }

      return {
        inverseOps,
        summary: `Moved ${op.itemId} to frame ${loc.item.startFrame}`,
      };
    }

    case "trim_item": {
      const loc = findItemLocation(doc, op.itemId);
      if (!loc) {
        throw new Error(`Item not found: ${op.itemId}`);
      }
      const prevStart = loc.item.startFrame;
      const prevDur = loc.item.durationInFrames;
      const prevTrimBefore =
        loc.item.type === "video" || loc.item.type === "audio"
          ? loc.item.trimBeforeFrames
          : undefined;

      const deltaStart = op.startFrame !== undefined ? op.startFrame - prevStart : 0;
      const deltaDur = op.durationInFrames !== undefined ? op.durationInFrames - prevDur : 0;
      const deltaTrim =
        op.trimBeforeFrames !== undefined && prevTrimBefore !== undefined
          ? op.trimBeforeFrames - prevTrimBefore
          : 0;

      if (op.startFrame !== undefined) {
        loc.item.startFrame = Math.max(0, Math.round(op.startFrame));
      }
      if (op.durationInFrames !== undefined) {
        loc.item.durationInFrames = Math.max(1, Math.round(op.durationInFrames));
      }
      if (
        op.trimBeforeFrames !== undefined &&
        (loc.item.type === "video" || loc.item.type === "audio")
      ) {
        loc.item.trimBeforeFrames = Math.max(0, Math.round(op.trimBeforeFrames));
      }
      sortTrackItems(loc.track);

      const inverseOps: StudioOp[] = [
        {
          op: "trim_item",
          itemId: op.itemId,
          startFrame: prevStart,
          durationInFrames: prevDur,
          ...(prevTrimBefore !== undefined ? { trimBeforeFrames: prevTrimBefore } : {}),
          trimLinkedAudio: false,
        },
      ];

      if (op.trimLinkedAudio && loc.item.type === "video" && loc.item.linkedAudioClipId) {
        const audioLoc = findItemLocation(doc, loc.item.linkedAudioClipId);
        if (audioLoc && audioLoc.item.type === "audio") {
          const prevAudioStart = audioLoc.item.startFrame;
          const prevAudioDur = audioLoc.item.durationInFrames;
          const prevAudioTrim = audioLoc.item.trimBeforeFrames;
          if (op.startFrame !== undefined) {
            audioLoc.item.startFrame = Math.max(0, prevAudioStart + deltaStart);
          }
          if (op.durationInFrames !== undefined) {
            audioLoc.item.durationInFrames = Math.max(1, prevAudioDur + deltaDur);
          }
          if (op.trimBeforeFrames !== undefined) {
            audioLoc.item.trimBeforeFrames = Math.max(0, prevAudioTrim + deltaTrim);
          }
          sortTrackItems(audioLoc.track);
          inverseOps.push({
            op: "trim_item",
            itemId: audioLoc.item.id,
            startFrame: prevAudioStart,
            durationInFrames: prevAudioDur,
            trimBeforeFrames: prevAudioTrim,
            trimLinkedAudio: false,
          });
        }
      }

      return {
        inverseOps,
        summary: `Trimmed ${op.itemId} (${loc.item.durationInFrames}f)`,
      };
    }

    case "split_item": {
      const loc = findItemLocation(doc, op.itemId);
      if (!loc) {
        throw new Error(`Item not found: ${op.itemId}`);
      }
      const item = loc.item;
      const itemEnd = item.startFrame + item.durationInFrames;
      if (op.splitFrame <= item.startFrame || op.splitFrame >= itemEnd) {
        throw new Error(
          `splitFrame ${op.splitFrame} must be strictly inside (${item.startFrame}, ${itemEnd})`
        );
      }

      const prevSnapshot = deepClone(item);
      const leftDur = op.splitFrame - item.startFrame;
      const rightDur = itemEnd - op.splitFrame;
      const rightId = op.rightItemId ?? generateUniqueId(doc, `${item.id}_r`);

      const rightItem = deepClone(item);
      rightItem.id = rightId;
      rightItem.startFrame = op.splitFrame;
      rightItem.durationInFrames = rightDur;

      if (rightItem.type === "video") {
        rightItem.trimBeforeFrames =
          item.type === "video"
            ? item.trimBeforeFrames + Math.round(leftDur * item.playbackRate)
            : 0;
        delete rightItem.transitionIn;
        delete rightItem.linkedAudioClipId;
      } else if (rightItem.type === "photo") {
        delete rightItem.transitionIn;
      } else if (rightItem.type === "audio") {
        rightItem.trimBeforeFrames =
          item.type === "audio" ? item.trimBeforeFrames + leftDur : 0;
        delete rightItem.linkedVideoClipId;
      } else if (rightItem.type === "subtitle_phrase" && item.type === "subtitle_phrase") {
        const leftWords = item.words.filter((w) => w.relStartFrame < leftDur);
        const rightWords = item.words
          .filter((w) => w.relStartFrame >= leftDur)
          .map((w) => ({
            ...w,
            relStartFrame: Math.max(0, w.relStartFrame - leftDur),
            relEndFrame: Math.max(0, w.relEndFrame - leftDur),
          }));
        item.words = leftWords;
        rightItem.words = rightWords;
      }

      item.durationInFrames = leftDur;
      loc.track.items.push(rightItem);
      sortTrackItems(loc.track);

      const inverseOps: StudioOp[] = [
        { op: "delete_item", itemId: rightId, deleteLinkedAudio: false },
        { op: "update_item", itemId: item.id, patch: prevSnapshot as Record<string, unknown> },
      ];

      if (op.splitLinkedAudio && item.type === "video" && item.linkedAudioClipId) {
        const audioLoc = findItemLocation(doc, item.linkedAudioClipId);
        if (
          audioLoc &&
          audioLoc.item.type === "audio" &&
          op.splitFrame > audioLoc.item.startFrame &&
          op.splitFrame < audioLoc.item.startFrame + audioLoc.item.durationInFrames
        ) {
          const prevAudioSnap = deepClone(audioLoc.item);
          const audioLeftDur = op.splitFrame - audioLoc.item.startFrame;
          const audioRightDur =
            audioLoc.item.startFrame + audioLoc.item.durationInFrames - op.splitFrame;
          const rightAudioId =
            op.rightAudioItemId ?? generateUniqueId(doc, `${audioLoc.item.id}_r`);

          const rightAudio: AudioClipItem = {
            ...deepClone(audioLoc.item),
            id: rightAudioId,
            startFrame: op.splitFrame,
            durationInFrames: audioRightDur,
            trimBeforeFrames: audioLoc.item.trimBeforeFrames + audioLeftDur,
            linkedVideoClipId: rightId,
          };
          audioLoc.item.durationInFrames = audioLeftDur;
          if (rightItem.type === "video") {
            rightItem.linkedAudioClipId = rightAudioId;
          }
          audioLoc.track.items.push(rightAudio);
          sortTrackItems(audioLoc.track);

          inverseOps.unshift({
            op: "delete_item",
            itemId: rightAudioId,
            deleteLinkedAudio: false,
          });
          inverseOps.push({
            op: "update_item",
            itemId: audioLoc.item.id,
            patch: prevAudioSnap as Record<string, unknown>,
          });
        }
      }

      return {
        inverseOps,
        summary: `Split ${op.itemId} at frame ${op.splitFrame}`,
      };
    }

    case "delete_item": {
      const loc = findItemLocation(doc, op.itemId);
      if (!loc) {
        throw new Error(`Item not found: ${op.itemId}`);
      }
      const deleted = deepClone(loc.item);
      loc.track.items.splice(loc.index, 1);

      const inverseOps: StudioOp[] = [
        { op: "insert_item", trackId: loc.track.id, item: deleted },
      ];

      if (op.deleteLinkedAudio && deleted.type === "video" && deleted.linkedAudioClipId) {
        const audioLoc = findItemLocation(doc, deleted.linkedAudioClipId);
        if (audioLoc) {
          const deletedAudio = deepClone(audioLoc.item);
          audioLoc.track.items.splice(audioLoc.index, 1);
          inverseOps.push({
            op: "insert_item",
            trackId: audioLoc.track.id,
            item: deletedAudio,
          });
        }
      }

      return {
        inverseOps,
        summary: `Deleted ${op.itemId}`,
      };
    }

    case "ripple_delete_v1": {
      const v1Track = findTrack(doc, "V1_MAIN");
      const index = v1Track.items.findIndex((i) => i.id === op.itemId);
      if (index === -1) {
        throw new Error(`Item not found on V1_MAIN: ${op.itemId}`);
      }
      const deleted = deepClone(v1Track.items[index]);
      const shiftAmount = deleted.durationInFrames;
      const cutoffFrame = deleted.startFrame;

      v1Track.items.splice(index, 1);

      const movedV1: Array<{ id: string; prevStart: number }> = [];
      const movedLinkedAudioIds = new Set<string>();

      for (const item of v1Track.items) {
        if (item.startFrame > cutoffFrame) {
          movedV1.push({ id: item.id, prevStart: item.startFrame });
          item.startFrame = Math.max(0, item.startFrame - shiftAmount);
          if (op.rippleLinkedAudio && item.type === "video" && item.linkedAudioClipId) {
            movedLinkedAudioIds.add(item.linkedAudioClipId);
          }
        }
      }
      sortTrackItems(v1Track);

      const inverseOps: StudioOp[] = [];
      // Reverse order: shift downstream items back right first, then re-insert deleted item
      for (const m of movedV1.reverse()) {
        inverseOps.push({
          op: "move_item",
          itemId: m.id,
          startFrame: m.prevStart,
          trackId: "V1_MAIN",
          moveLinkedAudio: false,
        });
      }

      if (op.rippleLinkedAudio) {
        for (const audioId of movedLinkedAudioIds) {
          const audioLoc = findItemLocation(doc, audioId);
          if (audioLoc) {
            const prevAudioStart = audioLoc.item.startFrame;
            audioLoc.item.startFrame = Math.max(0, prevAudioStart - shiftAmount);
            sortTrackItems(audioLoc.track);
            inverseOps.push({
              op: "move_item",
              itemId: audioId,
              startFrame: prevAudioStart,
              trackId: audioLoc.track.id,
              moveLinkedAudio: false,
            });
          }
        }
        if (deleted.type === "video" && deleted.linkedAudioClipId) {
          const audioLoc = findItemLocation(doc, deleted.linkedAudioClipId);
          if (audioLoc) {
            const deletedAudio = deepClone(audioLoc.item);
            audioLoc.track.items.splice(audioLoc.index, 1);
            inverseOps.push({
              op: "insert_item",
              trackId: audioLoc.track.id,
              item: deletedAudio,
            });
          }
        }
      }

      inverseOps.push({ op: "insert_item", trackId: "V1_MAIN", item: deleted });

      return {
        inverseOps,
        summary: `Ripple-deleted ${op.itemId} (-${shiftAmount}f)`,
      };
    }

    case "set_transition": {
      const loc = findItemLocation(doc, op.itemId);
      if (!loc) {
        throw new Error(`Item not found: ${op.itemId}`);
      }
      if (loc.item.type !== "video" && loc.item.type !== "photo") {
        throw new Error(`Transitions only supported on video/photo clips: ${op.itemId}`);
      }
      const prevTransition = loc.item.transitionIn ? deepClone(loc.item.transitionIn) : null;
      if (op.transition === null) {
        delete loc.item.transitionIn;
      } else {
        loc.item.transitionIn = deepClone(op.transition);
      }

      return {
        inverseOps: [{ op: "set_transition", itemId: op.itemId, transition: prevTransition }],
        summary: op.transition
          ? `Set ${op.transition.type} (${op.transition.durationInFrames}f) on ${op.itemId}`
          : `Removed transition on ${op.itemId}`,
      };
    }

    case "unlink_audio": {
      const videoLoc = findItemLocation(doc, op.videoClipId);
      if (!videoLoc || videoLoc.item.type !== "video") {
        throw new Error(`Video clip not found: ${op.videoClipId}`);
      }
      const videoItem = videoLoc.item as VideoClipItem;
      const prevLinkedAudioId = videoItem.linkedAudioClipId ?? null;

      if (op.relinkAudioClipId) {
        const audioLoc = findItemLocation(doc, op.relinkAudioClipId);
        if (!audioLoc || audioLoc.item.type !== "audio") {
          throw new Error(`Audio clip not found: ${op.relinkAudioClipId}`);
        }
        videoItem.linkedAudioClipId = audioLoc.item.id;
        audioLoc.item.linkedVideoClipId = videoItem.id;
        return {
          inverseOps: [
            {
              op: "unlink_audio",
              videoClipId: videoItem.id,
              relinkAudioClipId: prevLinkedAudioId,
            },
          ],
          summary: `Linked ${videoItem.id} with ${audioLoc.item.id}`,
        };
      }

      // Unlink
      if (prevLinkedAudioId) {
        const audioLoc = findItemLocation(doc, prevLinkedAudioId);
        if (audioLoc && audioLoc.item.type === "audio") {
          delete audioLoc.item.linkedVideoClipId;
        }
      }
      delete videoItem.linkedAudioClipId;

      return {
        inverseOps: [
          {
            op: "unlink_audio",
            videoClipId: videoItem.id,
            relinkAudioClipId: prevLinkedAudioId,
          },
        ],
        summary: `Unlinked audio from ${videoItem.id}`,
      };
    }

    case "set_subtitle_style": {
      const prevPatch: Partial<ProjectDocument["subtitleStyle"]> = {};
      const styleRec = doc.subtitleStyle as Record<string, unknown>;
      for (const key of Object.keys(op.patch)) {
        (prevPatch as Record<string, unknown>)[key] = deepClone(styleRec[key]);
      }
      Object.assign(doc.subtitleStyle, deepClone(op.patch));
      return {
        inverseOps: [{ op: "set_subtitle_style", patch: prevPatch }],
        summary: "Updated subtitle style",
      };
    }

    case "replace_subtitles": {
      const subTrack = findTrack(doc, "S1_SUBS");
      const prevItems = deepClone(subTrack.items) as SubtitlePhraseItem[];

      if (op.rangeStartFrame !== undefined && op.rangeEndFrame !== undefined) {
        const start = op.rangeStartFrame;
        const end = op.rangeEndFrame;
        const removed = prevItems.filter(
          (item) => item.startFrame < end && item.startFrame + item.durationInFrames > start
        );
        const kept = subTrack.items.filter(
          (item) => !(item.startFrame < end && item.startFrame + item.durationInFrames > start)
        );
        const added = deepClone(op.items).map((item) => ({
          ...item,
          trackId: "S1_SUBS" as const,
        }));
        subTrack.items = [...kept, ...added];
        sortTrackItems(subTrack);
        return {
          inverseOps: [
            {
              op: "replace_subtitles",
              items: removed,
              rangeStartFrame: start,
              rangeEndFrame: end,
            },
          ],
          summary: `Replaced ${added.length} subtitle phrases in [${start}..${end})`,
        };
      }

      subTrack.items = deepClone(op.items).map((item) => ({
        ...item,
        trackId: "S1_SUBS" as const,
      }));
      sortTrackItems(subTrack);
      return {
        inverseOps: [{ op: "replace_subtitles", items: prevItems }],
        summary: `Replaced subtitles (${subTrack.items.length} phrases)`,
      };
    }

    case "edit_subtitle_words": {
      const loc = findItemLocation(doc, op.itemId);
      if (!loc || loc.item.type !== "subtitle_phrase") {
        throw new Error(`Subtitle phrase not found: ${op.itemId}`);
      }
      const prevWords = deepClone(loc.item.words);
      loc.item.words = deepClone(op.words);
      return {
        inverseOps: [{ op: "edit_subtitle_words", itemId: op.itemId, words: prevWords }],
        summary: `Edited subtitle words on ${op.itemId}`,
      };
    }

    case "upsert_asset": {
      const prevAsset = doc.assets[op.asset.id] ? deepClone(doc.assets[op.asset.id]) : null;
      doc.assets[op.asset.id] = deepClone(op.asset);
      return {
        inverseOps: prevAsset
          ? [{ op: "upsert_asset", asset: prevAsset }]
          : [{ op: "remove_asset", assetId: op.asset.id }],
        summary: `${prevAsset ? "Updated" : "Added"} asset ${op.asset.id}`,
      };
    }

    case "remove_asset": {
      const prevAsset = doc.assets[op.assetId] ? deepClone(doc.assets[op.assetId]) : null;
      if (!prevAsset) {
        return { inverseOps: [], summary: `Asset ${op.assetId} already absent` };
      }
      delete doc.assets[op.assetId];
      return {
        inverseOps: [{ op: "upsert_asset", asset: prevAsset }],
        summary: `Removed asset ${op.assetId}`,
      };
    }

    case "pin_reference": {
      const idx = doc.references.pins.findIndex((p) => p.id === op.pin.id);
      const prevPin = idx !== -1 ? deepClone(doc.references.pins[idx]) : null;
      if (idx !== -1) {
        doc.references.pins[idx] = deepClone(op.pin);
      } else {
        doc.references.pins.push(deepClone(op.pin));
      }
      if (op.addToPinnedRefs !== false && !doc.references.pinnedRefIds.includes(op.pin.refId)) {
        doc.references.pinnedRefIds.push(op.pin.refId);
      }
      return {
        inverseOps: prevPin
          ? [{ op: "pin_reference", pin: prevPin, addToPinnedRefs: false }]
          : [{ op: "remove_reference_pin", pinId: op.pin.id }],
        summary: `Pinned reference ${op.pin.refId} at frame ${op.pin.frame}`,
      };
    }

    case "remove_reference_pin": {
      const idx = doc.references.pins.findIndex((p) => p.id === op.pinId);
      if (idx === -1) {
        throw new Error(`Reference pin not found: ${op.pinId}`);
      }
      const prevPin = deepClone(doc.references.pins[idx]);
      doc.references.pins.splice(idx, 1);
      return {
        inverseOps: [{ op: "pin_reference", pin: prevPin, addToPinnedRefs: false }],
        summary: `Removed reference pin ${op.pinId}`,
      };
    }

    case "set_ghost_pacing": {
      const prevGhost = doc.references.ghostPacing
        ? deepClone(doc.references.ghostPacing)
        : null;
      if (op.ghostPacing === null) {
        delete doc.references.ghostPacing;
      } else {
        doc.references.ghostPacing = deepClone(op.ghostPacing);
      }
      return {
        inverseOps: [{ op: "set_ghost_pacing", ghostPacing: prevGhost }],
        summary: op.ghostPacing
          ? `Set ghost pacing to ${op.ghostPacing.refId}`
          : "Cleared ghost pacing",
      };
    }

    case "update_cover": {
      const prevPatch: Partial<ProjectDocument["cover"]> = {};
      const coverRec = doc.cover as Record<string, unknown>;
      for (const key of Object.keys(op.patch)) {
        (prevPatch as Record<string, unknown>)[key] = deepClone(coverRec[key]);
      }
      for (const [key, val] of Object.entries(op.patch)) {
        if (val === undefined) {
          delete coverRec[key];
        } else {
          coverRec[key] = deepClone(val);
        }
      }
      return {
        inverseOps: [{ op: "update_cover", patch: prevPatch }],
        summary: "Updated cover configuration",
      };
    }

    case "update_editorial_brief": {
      const prevPatch: Partial<ProjectDocument["editorialReview"]["brief"]> = {};
      const briefRec = doc.editorialReview.brief as Record<string, unknown>;
      for (const key of Object.keys(op.patch)) {
        (prevPatch as Record<string, unknown>)[key] = deepClone(briefRec[key]);
      }
      for (const [key, val] of Object.entries(op.patch)) {
        if (val === undefined) {
          delete briefRec[key];
        } else {
          briefRec[key] = deepClone(val);
        }
      }
      return {
        inverseOps: [{ op: "update_editorial_brief", patch: prevPatch }],
        summary: "Updated editorial brief",
      };
    }

    case "publish_review_notes": {
      const prevNotes = deepClone(doc.editorialReview.notes);
      const prevAuditedRev = doc.editorialReview.lastAuditedRevision;
      const prevPacketPath = doc.editorialReview.lastAuditPacketPath;
      const mode = op.mode ?? "replace";

      if (mode === "replace") {
        doc.editorialReview.notes = deepClone(op.notes);
      } else if (mode === "append") {
        doc.editorialReview.notes.push(...deepClone(op.notes));
      } else if (mode === "merge") {
        const byId = new Map(doc.editorialReview.notes.map((n) => [n.id, n]));
        for (const n of deepClone(op.notes)) {
          byId.set(n.id, n);
        }
        doc.editorialReview.notes = Array.from(byId.values());
      }

      if (op.lastAuditedRevision === null) {
        delete doc.editorialReview.lastAuditedRevision;
      } else if (op.lastAuditedRevision !== undefined) {
        doc.editorialReview.lastAuditedRevision = op.lastAuditedRevision;
      }
      if (op.lastAuditPacketPath === null) {
        delete doc.editorialReview.lastAuditPacketPath;
      } else if (op.lastAuditPacketPath !== undefined) {
        doc.editorialReview.lastAuditPacketPath = op.lastAuditPacketPath;
      }

      return {
        inverseOps: [
          {
            op: "publish_review_notes",
            notes: prevNotes,
            mode: "replace",
            lastAuditedRevision: prevAuditedRev ?? null,
            lastAuditPacketPath: prevPacketPath ?? null,
          },
        ],
        summary: `Published ${op.notes.length} editorial review notes`,
      };
    }

    case "set_review_note_status": {
      const note = doc.editorialReview.notes.find((n) => n.id === op.noteId);
      if (!note) {
        throw new Error(`Editorial review note not found: ${op.noteId}`);
      }
      const prevStatus = note.status;
      note.status = op.status;
      return {
        inverseOps: [{ op: "set_review_note_status", noteId: op.noteId, status: prevStatus }],
        summary: `Marked review note ${op.noteId} as ${op.status}`,
      };
    }

    case "add_track": {
      const existing = doc.tracks.find((t) => t.id === op.track.id);
      if (existing) {
        return {
          inverseOps: [],
          summary: `Track ${op.track.id} already exists`,
        };
      }
      const newTrack: Track = {
        id: op.track.id,
        name: op.track.name,
        kind: op.track.kind,
        items: [],
      };
      doc.tracks.push(newTrack);
      return {
        inverseOps: [{ op: "remove_track", trackId: op.track.id }],
        summary: `Added track ${op.track.name} (${op.track.id})`,
      };
    }

    case "remove_track": {
      const idx = doc.tracks.findIndex((t) => t.id === op.trackId);
      if (idx === -1) {
        return {
          inverseOps: [],
          summary: `Track ${op.trackId} already absent`,
        };
      }
      const removed = deepClone(doc.tracks[idx]);
      doc.tracks.splice(idx, 1);
      const restoreFlags: {
        muted?: boolean;
        locked?: boolean;
        visible?: boolean;
        gainDb?: number;
        audioFx?: AudioFxConfig;
      } = {};
      if (removed.muted !== undefined) restoreFlags.muted = removed.muted;
      if (removed.locked !== undefined) restoreFlags.locked = removed.locked;
      if (removed.visible !== undefined) restoreFlags.visible = removed.visible;
      if (removed.gainDb !== undefined) restoreFlags.gainDb = removed.gainDb;
      if (removed.audioFx !== undefined) restoreFlags.audioFx = deepClone(removed.audioFx);
      const inverseOps: StudioOp[] = [
        {
          op: "add_track",
          track: { id: removed.id, name: removed.name, kind: removed.kind },
        },
        ...(Object.keys(restoreFlags).length > 0
          ? [{ op: "update_track" as const, trackId: removed.id, patch: restoreFlags }]
          : []),
        ...removed.items.map(
          (item): StudioOp => ({
            op: "insert_item",
            trackId: removed.id,
            item,
          })
        ),
      ];
      return {
        inverseOps,
        summary: `Removed track ${removed.name} (${removed.id})`,
      };
    }

    case "update_track": {
      const track = findTrack(doc, op.trackId);
      const prevPatch: {
        name?: string;
        muted?: boolean | null;
        locked?: boolean | null;
        visible?: boolean | null;
        gainDb?: number | null;
        audioFx?: AudioFxConfig | null;
      } = {};
      if (op.patch.name !== undefined) {
        prevPatch.name = track.name;
        track.name = op.patch.name;
      }
      if (op.patch.muted !== undefined) {
        prevPatch.muted = track.muted === undefined ? null : track.muted;
        if (op.patch.muted === null) delete track.muted;
        else track.muted = op.patch.muted;
      }
      if (op.patch.locked !== undefined) {
        prevPatch.locked = track.locked === undefined ? null : track.locked;
        if (op.patch.locked === null) delete track.locked;
        else track.locked = op.patch.locked;
      }
      if (op.patch.visible !== undefined) {
        prevPatch.visible = track.visible === undefined ? null : track.visible;
        if (op.patch.visible === null) delete track.visible;
        else track.visible = op.patch.visible;
      }
      if (op.patch.gainDb !== undefined) {
        prevPatch.gainDb = track.gainDb === undefined ? null : track.gainDb;
        if (op.patch.gainDb === null) delete track.gainDb;
        else track.gainDb = op.patch.gainDb;
      }
      if (op.patch.audioFx !== undefined) {
        prevPatch.audioFx = track.audioFx === undefined ? null : deepClone(track.audioFx);
        if (op.patch.audioFx === null) delete track.audioFx;
        else track.audioFx = deepClone(op.patch.audioFx);
      }
      const gainSummary =
        op.patch.gainDb !== undefined
          ? ` (${op.patch.gainDb === null ? "0" : op.patch.gainDb > 0 ? `+${op.patch.gainDb}` : op.patch.gainDb} dB)`
          : "";
      return {
        inverseOps: [{ op: "update_track", trackId: op.trackId, patch: prevPatch }],
        summary: `Updated track ${track.name}${gainSummary}`,
      };
    }

    case "set_optical_finish": {
      const prevOptical = doc.meta.opticalFinish ? deepClone(doc.meta.opticalFinish) : null;
      if (op.opticalFinish === null) {
        delete doc.meta.opticalFinish;
      } else {
        doc.meta.opticalFinish = deepClone(op.opticalFinish);
      }
      return {
        inverseOps: [{ op: "set_optical_finish", opticalFinish: prevOptical }],
        summary: op.opticalFinish
          ? `Optical finish: ${op.opticalFinish.preset}`
          : "Cleared optical finish",
      };
    }

    case "set_clip_wgpu_grade": {
      const loc = findItemLocation(doc, op.itemId);
      if (!loc) {
        throw new Error(`Item not found: ${op.itemId}`);
      }
      if (loc.item.type !== "video" && loc.item.type !== "photo") {
        throw new Error(`Item ${op.itemId} (${loc.item.type}) does not support wgpuGrade`);
      }
      const prevGrade = loc.item.wgpuGrade ? deepClone(loc.item.wgpuGrade) : null;
      if (op.wgpuGrade === null) {
        delete loc.item.wgpuGrade;
      } else {
        loc.item.wgpuGrade = deepClone(op.wgpuGrade);
      }
      return {
        inverseOps: [{ op: "set_clip_wgpu_grade", itemId: op.itemId, wgpuGrade: prevGrade }],
        summary: op.wgpuGrade
          ? `Updated WebGPU grade on ${op.itemId}`
          : `Cleared WebGPU grade on ${op.itemId}`,
      };
    }

    case "set_wgpu_optical": {
      const prevOptical = doc.meta.wgpuOptical ? deepClone(doc.meta.wgpuOptical) : null;
      if (op.wgpuOptical === null) {
        delete doc.meta.wgpuOptical;
      } else {
        doc.meta.wgpuOptical = deepClone(op.wgpuOptical);
      }
      return {
        inverseOps: [{ op: "set_wgpu_optical", wgpuOptical: prevOptical }],
        summary: op.wgpuOptical
          ? "Updated WebGPU optical finish"
          : "Cleared WebGPU optical finish",
      };
    }
  }
}

export function applyStudioOps(
  doc: ProjectDocument,
  ops: StudioOp[]
): ApplyStudioOpsResult {
  const nextDoc = deepClone(doc);
  const allInverseOps: StudioOp[] = [];
  const summaries: string[] = [];

  for (const op of ops) {
    const res = applySingleOp(nextDoc, op);
    // Prepend so inverseOps unwind in exact reverse order
    allInverseOps.unshift(...res.inverseOps);
    summaries.push(res.summary);
  }

  nextDoc.revision = doc.revision + 1;
  nextDoc.updatedAt = new Date().toISOString();

  const summary =
    summaries.length === 0
      ? "No-op"
      : summaries.length === 1
      ? summaries[0]
      : `${summaries.length} ops: ${summaries.slice(0, 3).join("; ")}${
          summaries.length > 3 ? "…" : ""
        }`;

  return {
    nextDoc,
    inverseOps: allInverseOps,
    summary,
  };
}
