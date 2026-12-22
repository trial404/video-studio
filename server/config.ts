import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..");

function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Zero-dependency `.env` loader (does not overwrite explicit process.env variables). */
function loadDotEnv(): void {
  const envFile = path.join(REPO_ROOT, ".env");
  if (!fs.existsSync(envFile)) return;
  try {
    const raw = fs.readFileSync(envFile, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {
    // ignore unreadable .env
  }
}

loadDotEnv();

function envPath(key: string, fallback: string): string {
  const val = process.env[key]?.trim();
  return path.resolve(expandHome(val && val.length > 0 ? val : fallback));
}

export const MEDIA_ROOT = envPath("VIDEO_STUDIO_MEDIA_ROOT", "~/video-studio-media");
export const PROXIES_ROOT = envPath("VIDEO_STUDIO_PROXIES_ROOT", path.join(MEDIA_ROOT, "proxies"));
export const REFERENCES_ROOT = envPath("VIDEO_STUDIO_REFS_ROOT", path.join(MEDIA_ROOT, "references"));
export const IG_REFS_ROOT = envPath(
  "VIDEO_STUDIO_IG_REFS_ROOT",
  path.join(MEDIA_ROOT, "video", "instagram references")
);
export const RAW_VOLUME_ROOT = envPath("VIDEO_STUDIO_RAW_VOLUME", "/Volumes/EXTERNAL_SSD");
export const RAW_VIDEOS_ROOT = envPath("VIDEO_STUDIO_RAW_ROOT", path.join(RAW_VOLUME_ROOT, "videos"));
export const RAW_DRIVE_LABEL = (() => {
  const m = /^\/Volumes\/([^/]+)/i.exec(RAW_VOLUME_ROOT);
  return m ? m[1] : path.basename(RAW_VOLUME_ROOT) || "Raw Drive";
})();
export const SOUND_BANK_ROOT = envPath(
  "VIDEO_STUDIO_SOUND_BANK_ROOT",
  path.join(MEDIA_ROOT, "sound-bank", "harvested")
);

export const EXTRA_MEDIA_ROOTS: string[] = (process.env.VIDEO_STUDIO_EXTRA_MEDIA_ROOTS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => path.resolve(expandHome(s)));

export const ALLOWED_MEDIA_ROOTS: string[] = Array.from(
  new Set([
    MEDIA_ROOT,
    PROXIES_ROOT,
    REFERENCES_ROOT,
    RAW_VOLUME_ROOT,
    RAW_VIDEOS_ROOT,
    path.join(REPO_ROOT, "data", "cache"),
    ...EXTRA_MEDIA_ROOTS,
  ])
);

export const ALLOWED_REVEAL_ROOTS: string[] = Array.from(
  new Set([REPO_ROOT, ...ALLOWED_MEDIA_ROOTS])
);
