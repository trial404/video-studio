export type ContentDomain = "outdoor" | "fitness" | "reflection" | "explainer";

export type ProposalKind =
  | "reference"
  | "yap"
  | "live_story"
  | "vo_scratch"
  | "vo_recorded"
  | "emergent_story";

export interface ProposalIdentityInput {
  dir: string;
  domain?: ContentDomain;
  kind: ProposalKind;
  refId?: string;
  yapId?: string;
  storyId?: string;
  title?: string;
  takeIndex?: number;
}

export interface DeterministicProposalId {
  domain: ContentDomain;
  /** Hyphen-only group slug (no underscores), e.g. "day-oct-9" or "push-day" */
  groupSlug: string;
  /** Single-underscore proposal slug (no "__"), e.g. "ref_20261217_02_nature" */
  proposalSlug: string;
  /** Canonical "<groupSlug>__<proposalSlug>" with exactly one "__" delimiter */
  projectId: string;
}

function cleanHyphenSlug(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "default";
}

function cleanUnderscoreSlug(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "") || "item";
}

function basenameCrossPlatform(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function inferDomainFromFolderPath(dir: string, explicitDomain?: ContentDomain): ContentDomain {
  if (explicitDomain) return explicitDomain;
  const lower = dir.toLowerCase();
  if (/(?:^|[\\/])(training-proxies|fitness-edits|fitness|workout|gym)(?:[\\/]|$|-|_)/.test(lower)) {
    return "fitness";
  }
  if (/(?:^|[\\/])(curiosity-edits|curiosity|reflection|reflections)(?:[\\/]|$|-|_)/.test(lower)) {
    return "reflection";
  }
  if (/(?:^|[\\/])(paper-explainers|explainer|explainers|papers)(?:[\\/]|$|-|_)/.test(lower)) {
    return "explainer";
  }
  return "outdoor";
}

export function sanitizeGroupSlug(dir: string, domain: ContentDomain): string {
  const base = cleanHyphenSlug(basenameCrossPlatform(dir));
  return domain === "outdoor" ? (base.startsWith("day-") ? base : `day-${base}`) : base;
}

export function buildProposalSlug(input: Omit<ProposalIdentityInput, "dir" | "domain">): string {
  switch (input.kind) {
    case "reference":
      return `ref_${cleanUnderscoreSlug((input.refId || "ref").replace(/^ref[-_]+/i, ""))}`;
    case "yap":
      return `yap_${cleanUnderscoreSlug((input.yapId || "yap").replace(/^yap[-_]+/i, ""))}`;
    case "live_story":
      return "story_live_trail_doc";
    case "emergent_story":
    case "vo_scratch":
    case "vo_recorded": {
      const base = `story_${cleanUnderscoreSlug(input.storyId || input.title || "vo_scratch").slice(0, 48)}`;
      return typeof input.takeIndex === "number" ? `${base}_take_${input.takeIndex + 1}` : base;
    }
  }
}

export function resolveDeterministicProposalId(input: ProposalIdentityInput): DeterministicProposalId {
  const domain = inferDomainFromFolderPath(input.dir, input.domain);
  const groupSlug = sanitizeGroupSlug(input.dir, domain);
  const proposalSlug = buildProposalSlug(input);
  return { domain, groupSlug, proposalSlug, projectId: `${groupSlug}__${proposalSlug}` };
}

export function splitDeterministicProjectId(projectId: string): { groupSlug: string; proposalSlug: string } | null {
  const sep = projectId.indexOf("__");
  if (sep <= 0 || sep >= projectId.length - 2) return null;
  return { groupSlug: projectId.slice(0, sep), proposalSlug: projectId.slice(sep + 2) };
}
