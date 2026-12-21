import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

import { ALLOWED_MEDIA_ROOTS } from "./config";

const ALLOWED_ROOTS = ALLOWED_MEDIA_ROOTS.map((p) => path.resolve(p));

const MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".webm": "video/webm",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".otio": "application/json; charset=utf-8",
  ".fcpxml": "application/xml; charset=utf-8",
};

export function isAllowedMediaPath(filePath: string): boolean {
  const resolved = path.resolve(filePath);
  for (const root of ALLOWED_ROOTS) {
    if (resolved === root || resolved.startsWith(root + path.sep)) {
      return true;
    }
  }
  return false;
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export async function handleMediaRequest(
  req: IncomingMessage,
  res: ServerResponse,
  rawPathParam: string | null
): Promise<void> {
  if (!rawPathParam) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Missing required ?path= parameter" }));
    return;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPathParam);
  } catch {
    decodedPath = rawPathParam;
  }

  const resolved = path.resolve(decodedPath);
  if (!isAllowedMediaPath(resolved)) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Path outside media allowlist", path: resolved }));
    return;
  }

  let realPath: string;
  let stat: fs.Stats;
  try {
    realPath = await fs.promises.realpath(resolved);
    if (!isAllowedMediaPath(realPath)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Symlink target outside media allowlist" }));
      return;
    }
    stat = await fs.promises.stat(realPath);
    if (!stat.isFile()) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not a file" }));
      return;
    }
  } catch {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Media file not found", path: resolved }));
    return;
  }

  const fileSize = stat.size;
  const contentType = getMimeType(realPath);
  const ext = path.extname(realPath).toLowerCase();
  const cacheControl =
    ext === ".json" ? "no-cache" : "public, max-age=3600, immutable";
  const rangeHeader = req.headers.range;

  const commonHeaders: Record<string, string | number> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": cacheControl,
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
  };

  if (req.method === "HEAD") {
    res.writeHead(200, {
      ...commonHeaders,
      "Content-Length": fileSize,
    });
    res.end();
    return;
  }

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.writeHead(416, {
        ...commonHeaders,
        "Content-Range": `bytes */${fileSize}`,
      });
      res.end();
      return;
    }

    const startStr = match[1];
    const endStr = match[2];
    let start: number;
    let end: number;

    if (startStr === "" && endStr !== "") {
      // Suffix byte range: bytes=-N
      const suffixLen = Number.parseInt(endStr, 10);
      if (Number.isNaN(suffixLen) || suffixLen <= 0) {
        res.writeHead(416, { ...commonHeaders, "Content-Range": `bytes */${fileSize}` });
        res.end();
        return;
      }
      start = Math.max(0, fileSize - suffixLen);
      end = fileSize - 1;
    } else {
      start = Number.parseInt(startStr, 10);
      end = endStr === "" ? fileSize - 1 : Number.parseInt(endStr, 10);
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= fileSize) {
        res.writeHead(416, {
          ...commonHeaders,
          "Content-Range": `bytes */${fileSize}`,
        });
        res.end();
        return;
      }
      end = Math.min(end, fileSize - 1);
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      ...commonHeaders,
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Content-Length": chunkSize,
    });

    const stream = fs.createReadStream(realPath, { start, end });
    res.on("close", () => stream.destroy());
    stream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end();
    });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, {
    ...commonHeaders,
    "Content-Length": fileSize,
  });

  const stream = fs.createReadStream(realPath);
  res.on("close", () => stream.destroy());
  stream.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(500);
    }
    res.end();
  });
  stream.pipe(res);
}
