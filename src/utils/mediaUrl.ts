/**
 * Pure URL helper for Video Studio's byte-range `/media` endpoint.
 * Kept outside `src/remotion/EpisodeComposition.tsx` so lightweight UI workspaces
 * never drag Remotion into their JS bundle chunk.
 */
export function resolveMediaUrl(filePath: string, mediaBaseUrl?: string): string {
  if (!filePath) return "";
  if (/^(https?:|data:|blob:)/i.test(filePath)) {
    return filePath;
  }
  const base = mediaBaseUrl ? mediaBaseUrl.replace(/\/$/, "") : "";
  if (filePath.startsWith("/media?")) {
    return `${base}${filePath}`;
  }
  return `${base}/media?path=${encodeURIComponent(filePath)}`;
}
