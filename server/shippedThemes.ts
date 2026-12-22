import fs from "node:fs";
import path from "node:path";
import type { ShippedStoryTheme } from "../shared/dayAuditSchema";
import { CURIOSITY_EDITS_ROOT, FITNESS_EDITS_ROOT, HRP_EDITS_ROOT, PAPER_EXPLAINERS_ROOT } from "./projectStore";

const STOPWORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "into", "over", "after", "about",
  "your", "have", "just", "when", "what", "where", "there", "their", "they", "been", "were",
  "day", "oct", "hrp", "edit", "video", "reel", "story", "recap", "draft", "tight", "refresh",
  "voiceover", "live", "trail", "cut", "scratch", "visual", "pyrenees",
]);

function extractThemeKeywords(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
  return Array.from(new Set(words)).slice(0, 18);
}

function normalizeDayLeaf(dayDir?: string): string {
  if (!dayDir) return "";
  return path.basename(path.resolve(dayDir)).toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function readThemeFromProjectDir(editDir: string, daySlug: string): ShippedStoryTheme | null {
  const projPath = path.join(editDir, "project.json");
  const briefPath = path.join(editDir, "BRIEF.md");
  let title = "";
  let summary = "";
  let projectId = path.basename(editDir);

  if (fs.existsSync(projPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(projPath, "utf-8")) as {
        projectId?: string;
        meta?: { title?: string };
        tracks?: Array<{ id?: string; items?: Array<{ words?: Array<{ text?: string }> }> }>;
      };
      if (raw.projectId) projectId = raw.projectId;
      if (raw.meta?.title) title = raw.meta.title;
      const subs = raw.tracks?.find((t) => t.id === "S1_SUBS")?.items ?? [];
      if (subs.length > 0) {
        summary = subs
          .slice(0, 8)
          .map((it) => (it.words ?? []).map((w) => w.text ?? "").join(" "))
          .join(" ")
          .trim()
          .slice(0, 260);
      }
    } catch {
      // ignore malformed project.json
    }
  }

  if (fs.existsSync(briefPath)) {
    try {
      const brief = fs.readFileSync(briefPath, "utf-8").slice(0, 500);
      if (!title) {
        const heading = brief.match(/^#\s+(.+)$/m)?.[1]?.trim();
        if (heading) title = heading;
      }
      if (!summary) summary = brief.replace(/\s+/g, " ").trim().slice(0, 260);
    } catch {
      // ignore unreadable brief
    }
  }

  if (!title && !summary) return null;
  const finalTitle = title || path.basename(editDir);
  const keywords = extractThemeKeywords(`${finalTitle} ${summary}`);
  if (keywords.length === 0) return null;
  return {
    projectId,
    daySlug,
    title: finalTitle,
    summary,
    keywords,
  };
}

export function scanShippedStoryThemes(opts?: {
  excludeDayDir?: string;
  roots?: string[];
}): ShippedStoryTheme[] {
  const excludeLeaf = normalizeDayLeaf(opts?.excludeDayDir);
  const roots = opts?.roots ?? [
    HRP_EDITS_ROOT,
    FITNESS_EDITS_ROOT,
    CURIOSITY_EDITS_ROOT,
    PAPER_EXPLAINERS_ROOT,
  ];
  const themes: ShippedStoryTheme[] = [];
  const seen = new Set<string>();

  for (const root of roots) {
    if (!root || !fs.existsSync(root)) continue;
    let groupDirs: fs.Dirent[];
    try {
      groupDirs = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const grp of groupDirs) {
      if (!grp.isDirectory() || grp.name.startsWith(".")) continue;
      const grpSlug = grp.name.toLowerCase();
      if (excludeLeaf && (grpSlug === excludeLeaf || grpSlug.endsWith(`-${excludeLeaf}`) || grpSlug === `day-${excludeLeaf}`)) {
        continue;
      }
      const grpPath = path.join(root, grp.name);
      let children: fs.Dirent[];
      try {
        children = fs.readdirSync(grpPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const child of children) {
        if (!child.isDirectory() || child.name.startsWith(".")) continue;
        // Skip auto-generated pure visual reference/yap folders unless they have a story/BRIEF
        if (/^(ref_|yap_)/i.test(child.name) && !fs.existsSync(path.join(grpPath, child.name, "BRIEF.md"))) {
          continue;
        }
        const theme = readThemeFromProjectDir(path.join(grpPath, child.name), grp.name);
        if (theme && !seen.has(theme.projectId)) {
          seen.add(theme.projectId);
          themes.push(theme);
        }
      }
    }
  }
  return themes;
}
