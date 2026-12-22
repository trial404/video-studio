import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { REPO_ROOT } from "../pythonBridge";

export const BLANK_SLOT_ASSET_ID = "__blank_slot__";

let cachedPlaceholderPath: string | null = null;

/**
 * Ensures a tiny local dark-slate video placeholder exists on disk so truly blank
 * reference templates and unfilled partial-cast slots are real `type: "video"` items
 * on V1_MAIN that swap seamlessly with 1 click in Editor without fake JS clip guesses.
 */
export function ensureBlankSlotPlaceholderMp4(): string {
  const outPath = path.join(REPO_ROOT, "data", "cache", "blank_slot_placeholder.mp4");
  if (cachedPlaceholderPath === outPath && fs.existsSync(outPath)) {
    return outPath;
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  if (!fs.existsSync(outPath)) {
    try {
      execFileSync(
        "ffmpeg",
        [
          "-y",
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "color=c=0x16141f:s=540x960:r=30:d=12",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          "-movflags",
          "+faststart",
          outPath,
        ],
        { stdio: "ignore", timeout: 10_000 }
      );
    } catch {
      // Fallback: write an empty marker only if ffmpeg is unavailable in a restricted test env
      if (!fs.existsSync(outPath)) fs.writeFileSync(outPath, "");
    }
  }
  cachedPlaceholderPath = outPath;
  return outPath;
}

export function attachBlankSlotAsset(doc: { assets: Record<string, any> }): string {
  const placeholderPath = ensureBlankSlotPlaceholderMp4();
  if (!doc.assets[BLANK_SLOT_ASSET_ID]) {
    doc.assets[BLANK_SLOT_ASSET_ID] = {
      id: BLANK_SLOT_ASSET_ID,
      filename: "BLANK · Drop Clip",
      kind: "video",
      proxyPath: placeholderPath,
      durationFrames: 360,
      sourceFps: 30,
      width: 540,
      height: 960,
    };
  }
  return BLANK_SLOT_ASSET_ID;
}
