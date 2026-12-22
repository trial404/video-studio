#!/usr/bin/env python3
"""
Standalone Bulk Library Semantic Tagging Worker (`gemini-4-hydrogen`, `thinking: "low"`, Batch/Flex API).

Strictly opt-in CLI script (zero silent AI spend during local M1 scans).
Subcommands:
  prepare --db data/library.db --out data/cache/batch_tag_requests.jsonl [--domain outdoor] [--limit 200]
  submit  --jsonl data/cache/batch_tag_requests.jsonl --confirm-spend
  apply   --results data/cache/batch_tag_results.jsonl [--db data/library.db]
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "python"))

from media_brain import DEFAULT_DB_PATH, open_brain, set_asset_vetting_flags, sync_day_index_to_brain  # noqa: E402

MODEL_ID = "gemini-4-hydrogen"
THINKING_LEVEL = "low"

TAG_PROMPT = (
    "Inspect this 4x4 video contact grid or still photo from a solo creator's media library. "
    "Return ONLY valid JSON with keys: "
    '{"shotScale":"tight_detail"|"pov_walk"|"medium_subject"|"wide_scale",'
    '"hasTalkingFace":boolean,"visualTier":"HERO"|"USABLE"|"SKIP_FILLER",'
    '"hasVisibleWater":boolean,"isWalkingShot":boolean,'
    '"description":"concise 1-sentence visual description",'
    '"keywords":["3-6 concrete lowercase nouns/actions"]}.'
)


def prepare_batch_jsonl(
    db_path: Path,
    out_jsonl: Path,
    *,
    domain: Optional[str] = None,
    limit: int = 200,
    include_inline_image: bool = True,
) -> Dict[str, Any]:
    conn = open_brain(db_path)
    try:
        where = ["s.visual_vetted = 0", "s.rejected_asset = 0"]
        params: List[Any] = []
        if domain:
            where.append("s.domain = ?")
            params.append(domain.lower())
        rows = conn.execute(
            f"""
            SELECT s.select_key, s.day_folder, s.day_name, s.domain, s.asset_id, s.select_id,
                   s.grid_path, s.proxy_path, s.media_type, s.clean_in_sec, s.clean_out_sec
            FROM shots s
            WHERE {' AND '.join(where)}
            ORDER BY s.cinematic_score DESC
            LIMIT ?
            """,
            (*params, max(1, limit)),
        ).fetchall()
    finally:
        conn.close()

    out_jsonl.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    skipped = 0
    with out_jsonl.open("w", encoding="utf-8") as fh:
        for row in rows:
            img_candidate = str(row["grid_path"] or "")
            if not img_candidate or not Path(img_candidate).is_file():
                if row["media_type"] == "still_photo" and Path(str(row["proxy_path"] or "")).is_file():
                    img_candidate = str(row["proxy_path"])
                else:
                    skipped += 1
                    continue

            parts: List[Dict[str, Any]] = [
                {
                    "text": (
                        f"Domain: {row['domain']} | Day: {row['day_name']} | "
                        f"Select: {row['select_id']} ({row['clean_in_sec']}s-{row['clean_out_sec']}s)\n{TAG_PROMPT}"
                    )
                }
            ]
            if include_inline_image:
                raw_bytes = Path(img_candidate).read_bytes()
                mime = "image/png" if img_candidate.lower().endswith(".png") else "image/jpeg"
                parts.append({
                    "inline_data": {
                        "mime_type": mime,
                        "data": base64.b64encode(raw_bytes).decode("ascii"),
                    }
                })

            request_line = {
                "key": row["select_key"],
                "request": {
                    "model": MODEL_ID,
                    "contents": [{"role": "user", "parts": parts}],
                    "generation_config": {
                        "temperature": 0.1,
                        "response_mime_type": "application/json",
                        "thinking_config": {"thinking_level": THINKING_LEVEL},
                    },
                },
            }
            fh.write(json.dumps(request_line) + "\n")
            written += 1

    return {
        "ok": True,
        "model": MODEL_ID,
        "thinkingLevel": THINKING_LEVEL,
        "dbPath": str(db_path),
        "outJsonl": str(out_jsonl),
        "requestsWritten": written,
        "skippedMissingImage": skipped,
    }


def submit_batch_jsonl(jsonl_path: Path, confirm_spend: bool) -> Dict[str, Any]:
    if not confirm_spend:
        raise RuntimeError(
            "Refusing to incur cloud API spend without --confirm-spend. Run `prepare` to inspect the JSONL first."
        )
    if not jsonl_path.is_file():
        raise FileNotFoundError(f"Batch JSONL not found: {jsonl_path}")
    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    if not api_key:
        raise RuntimeError("Set GEMINI_API_KEY in environment before running `submit`.")

    from google import genai  # type: ignore

    client = genai.Client(api_key=api_key)
    uploaded = client.files.upload(file=str(jsonl_path), config={"mime_type": "application/jsonl"})
    batch_job = client.batches.create(
        model=MODEL_ID,
        src=uploaded.name,
        config={"display_name": f"video-studio-library-tag-{jsonl_path.stem}"},
    )
    return {
        "ok": True,
        "model": MODEL_ID,
        "thinkingLevel": THINKING_LEVEL,
        "batchName": getattr(batch_job, "name", str(batch_job)),
        "uploadedFile": getattr(uploaded, "name", ""),
    }


def apply_batch_results(results_jsonl: Path, db_path: Path) -> Dict[str, Any]:
    if not results_jsonl.is_file():
        raise FileNotFoundError(f"Batch results JSONL not found: {results_jsonl}")

    updates_by_day: Dict[str, Dict[str, Dict[str, Any]]] = {}
    parsed_count = 0
    for line in results_jsonl.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        item = json.loads(line)
        select_key = str(item.get("key") or "")
        if "::" not in select_key:
            continue
        day_folder, select_id = select_key.split("::", 1)

        payload = item.get("parsed")
        if not isinstance(payload, dict):
            # Standard Gemini Batch API response envelope
            candidates = (item.get("response") or {}).get("candidates") or []
            parts = ((candidates[0] if candidates else {}).get("content") or {}).get("parts") or []
            txt = "".join(str(p.get("text") or "") for p in parts).strip()
            if not txt:
                continue
            payload = json.loads(txt)

        if isinstance(payload, dict):
            updates_by_day.setdefault(day_folder, {})[select_id] = payload
            parsed_count += 1

    updated_shots = 0
    vetted_assets = 0
    for day_folder, sel_updates in updates_by_day.items():
        idx_path = Path(day_folder) / "cache" / "clip_index.json"
        if not idx_path.is_file():
            continue
        doc = json.loads(idx_path.read_text(encoding="utf-8"))
        touched_assets: set[str] = set()
        for aid, asset in (doc.get("assets") or {}).items():
            for sh in (asset.get("cleanShots") or []):
                upd = sel_updates.get(str(sh.get("selectId") or ""))
                if not upd:
                    continue
                if isinstance(upd.get("shotScale"), str):
                    sh["shotScale"] = upd["shotScale"]
                if isinstance(upd.get("hasTalkingFace"), bool):
                    sh["hasTalkingFace"] = upd["hasTalkingFace"]
                if upd.get("visualTier") in ("HERO", "USABLE", "SKIP_FILLER"):
                    sh["visualTier"] = upd["visualTier"]
                    sh["cinematicScore"] = 90.0 if upd["visualTier"] == "HERO" else (65.0 if upd["visualTier"] == "USABLE" else 22.0)
                if isinstance(upd.get("hasVisibleWater"), bool):
                    sh["hasVisibleWater"] = upd["hasVisibleWater"]
                if isinstance(upd.get("isWalkingShot"), bool):
                    sh["isWalkingShot"] = upd["isWalkingShot"]
                if isinstance(upd.get("description"), str) and upd["description"].strip():
                    sh["description"] = upd["description"].strip()
                if isinstance(upd.get("keywords"), list):
                    sh["keywords"] = [str(k) for k in upd["keywords"]]
                touched_assets.add(aid)
                updated_shots += 1

        tmp = idx_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(doc, indent=2), encoding="utf-8")
        tmp.replace(idx_path)
        sync_day_index_to_brain(day_folder, doc, db_path=db_path, index_mtime=idx_path.stat().st_mtime)
        for aid in touched_assets:
            set_asset_vetting_flags(day_folder, aid, visual_vetted=True, db_path=db_path)
            vetted_assets += 1

    return {
        "ok": True,
        "parsedEntries": parsed_count,
        "updatedShots": updated_shots,
        "vettedAssets": vetted_assets,
        "dbPath": str(db_path),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Opt-in Gemini 4 Hydrogen Batch Library Tagger")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_prep = sub.add_parser("prepare")
    p_prep.add_argument("--db", default=str(DEFAULT_DB_PATH))
    p_prep.add_argument("--out", default=str(REPO_ROOT / "data" / "cache" / "batch_tag_requests.jsonl"))
    p_prep.add_argument("--domain", default=None)
    p_prep.add_argument("--limit", type=int, default=200)
    p_prep.add_argument("--no-inline-image", action="store_true")

    p_sub = sub.add_parser("submit")
    p_sub.add_argument("--jsonl", required=True)
    p_sub.add_argument("--confirm-spend", action="store_true")

    p_app = sub.add_parser("apply")
    p_app.add_argument("--results", required=True)
    p_app.add_argument("--db", default=str(DEFAULT_DB_PATH))

    ns = parser.parse_args()
    if ns.cmd == "prepare":
        res = prepare_batch_jsonl(
            Path(ns.db),
            Path(ns.out),
            domain=ns.domain,
            limit=ns.limit,
            include_inline_image=not ns.no_inline_image,
        )
    elif ns.cmd == "submit":
        res = submit_batch_jsonl(Path(ns.jsonl), confirm_spend=bool(ns.confirm_spend))
    else:
        res = apply_batch_results(Path(ns.results), Path(ns.db))
    print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
