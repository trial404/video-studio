import { conformLockedCutForFinish, renderFinishPreviewFrame } from "../finishService";
import { readJsonBody, sendJson, type RouteContext } from "./httpUtils";

/** Handles Tab 3 Color & FX Finish project sub-routes (`finish/conform`, `finish/preview-frame`). */
export async function handleFinishSubRoutes(
  ctx: RouteContext,
  projectId: string,
  sub: string
): Promise<boolean> {
  const { req, res, method, url } = ctx;

  if (method === "POST" && sub === "finish/conform") {
    const body = await readJsonBody<{ conformSlices?: boolean; stream?: boolean }>(req);
    const wantStream = body.stream === true || url.searchParams.get("stream") === "1";
    if (wantStream) {
      res.writeHead(200, {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache",
        "Access-Control-Allow-Origin": "*",
      });
      try {
        const out = await conformLockedCutForFinish(projectId, {
          conformSlices: body.conformSlices,
          onProgress: (ev) => {
            res.write(JSON.stringify({ type: "progress", ...ev }) + "\n");
          },
        });
        res.write(JSON.stringify({ type: "done", result: out }) + "\n");
      } catch (e: any) {
        res.write(JSON.stringify({ type: "error", error: e?.message || String(e) }) + "\n");
      }
      res.end();
      return true;
    }
    try {
      const out = await conformLockedCutForFinish(projectId, { conformSlices: body.conformSlices });
      sendJson(res, 200, out);
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  if (method === "POST" && sub === "finish/preview-frame") {
    const body = await readJsonBody<any>(req);
    try {
      const out = await renderFinishPreviewFrame(projectId, body);
      sendJson(res, 200, out);
    } catch (e: any) {
      sendJson(res, 422, { ok: false, error: e?.message || String(e) });
    }
    return true;
  }

  return false;
}
