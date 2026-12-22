#!/usr/bin/env python3
"""
Cross-Domain SQLite + FTS5 Media Brain (`data/library.db`).

Indexes all scanned day/session `clip_index.json` files across domains
(`outdoor`, `fitness`, `reflection`, `explainer`) with persistent `visualVetted`
and `rejectedAsset` flags so cross-day search runs in milliseconds instead of
re-parsing every JSON file on disk.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from common import REPO_ROOT, build_cli_parser, emit_error, emit_result, parse_json_args

DEFAULT_DB_PATH = Path(os.environ.get("VIDEO_STUDIO_LIBRARY_DB") or (REPO_ROOT / "data" / "library.db"))

SCHEMA_SQL = """
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;

CREATE TABLE IF NOT EXISTS days (
    day_folder TEXT PRIMARY KEY,
    day_name TEXT NOT NULL,
    domain TEXT NOT NULL,
    scanned_at TEXT,
    index_mtime REAL DEFAULT 0,
    asset_count INTEGER DEFAULT 0,
    stage_b_committed INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS assets (
    asset_key TEXT PRIMARY KEY,
    day_folder TEXT NOT NULL,
    day_name TEXT NOT NULL,
    domain TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    proxy_path TEXT NOT NULL,
    media_type TEXT NOT NULL,
    duration_sec REAL DEFAULT 0,
    source_fps REAL DEFAULT 30,
    confidence_flag TEXT DEFAULT '',
    transcript_text TEXT DEFAULT '',
    visual_vetted INTEGER DEFAULT 0,
    rejected_asset INTEGER DEFAULT 0,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS shots (
    select_key TEXT PRIMARY KEY,
    asset_key TEXT NOT NULL,
    day_folder TEXT NOT NULL,
    day_name TEXT NOT NULL,
    domain TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    select_id TEXT NOT NULL,
    proxy_path TEXT NOT NULL,
    media_type TEXT NOT NULL,
    source_fps REAL DEFAULT 30,
    clean_in_sec REAL DEFAULT 0,
    visual_peak_sec REAL DEFAULT 0,
    clean_out_sec REAL DEFAULT 0,
    duration_sec REAL DEFAULT 0,
    shot_scale TEXT DEFAULT '',
    motion_class TEXT DEFAULT '',
    atom_role TEXT DEFAULT '',
    visual_tier TEXT DEFAULT 'USABLE',
    cinematic_score REAL DEFAULT 50,
    has_talking_face INTEGER DEFAULT 0,
    has_visible_water INTEGER DEFAULT 0,
    is_walking_shot INTEGER DEFAULT 0,
    focal_x REAL DEFAULT 0.5,
    focal_y REAL DEFAULT 0.45,
    top_third_brightness TEXT DEFAULT 'medium',
    description TEXT DEFAULT '',
    keywords_json TEXT DEFAULT '[]',
    grid_path TEXT DEFAULT '',
    visual_vetted INTEGER DEFAULT 0,
    rejected_asset INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_shots_domain ON shots(domain);
CREATE INDEX IF NOT EXISTS idx_shots_day ON shots(day_folder);
CREATE INDEX IF NOT EXISTS idx_shots_asset ON shots(asset_id);
CREATE INDEX IF NOT EXISTS idx_shots_flags ON shots(rejected_asset, visual_vetted, has_talking_face);

CREATE VIRTUAL TABLE IF NOT EXISTS shots_fts USING fts5(
    select_key UNINDEXED,
    day_name,
    domain,
    asset_id,
    description,
    keywords,
    motion_class,
    shot_scale,
    transcript_text
);
"""


def infer_domain(day_folder: str | Path) -> str:
    low = str(day_folder).replace("\\", "/").lower()
    if any(tok in low for tok in ("/training", "/workout", "/fitness", "training-proxies", "/gym")):
        return "fitness"
    if any(tok in low for tok in ("/curiosity", "/reflection", "/musings", "curiosity-proxies")):
        return "reflection"
    if any(tok in low for tok in ("/paper-explainer", "/explainer", "explainer-proxies")):
        return "explainer"
    return "outdoor"


def open_brain(db_path: Optional[Path] = None) -> sqlite3.Connection:
    target = Path(db_path) if db_path else DEFAULT_DB_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(target), timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA_SQL)
    return conn


def sync_day_index_to_brain(
    day_folder: str | Path,
    doc: Dict[str, Any],
    db_path: Optional[Path] = None,
    index_mtime: float = 0.0,
) -> Dict[str, int]:
    day_str = str(Path(day_folder).resolve())
    day_name = Path(day_str).name
    domain = infer_domain(day_str)
    now_iso = datetime.now(timezone.utc).isoformat()
    assets_map = doc.get("assets") or {}

    conn = open_brain(db_path)
    try:
        # Preserve human/AI visualVetted and rejectedAsset flags across re-scans
        prev_flags: Dict[str, tuple[int, int]] = {}
        for row in conn.execute(
            "SELECT asset_key, visual_vetted, rejected_asset FROM assets WHERE day_folder = ?",
            (day_str,),
        ):
            prev_flags[row["asset_key"]] = (int(row["visual_vetted"] or 0), int(row["rejected_asset"] or 0))

        with conn:
            conn.execute("DELETE FROM shots_fts WHERE select_key IN (SELECT select_key FROM shots WHERE day_folder = ?)", (day_str,))
            conn.execute("DELETE FROM shots WHERE day_folder = ?", (day_str,))
            conn.execute("DELETE FROM assets WHERE day_folder = ?", (day_str,))

            conn.execute(
                """
                INSERT INTO days (day_folder, day_name, domain, scanned_at, index_mtime, asset_count, stage_b_committed)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(day_folder) DO UPDATE SET
                    day_name=excluded.day_name,
                    domain=excluded.domain,
                    scanned_at=excluded.scanned_at,
                    index_mtime=excluded.index_mtime,
                    asset_count=excluded.asset_count,
                    stage_b_committed=excluded.stage_b_committed
                """,
                (
                    day_str,
                    day_name,
                    domain,
                    str(doc.get("scannedAt") or now_iso),
                    float(index_mtime),
                    len(assets_map),
                    1 if doc.get("stageBCommitted") else 0,
                ),
            )

            shot_count = 0
            stage_b_default = 1 if doc.get("stageBCommitted") else 0
            for aid, asset in assets_map.items():
                asset_key = f"{day_str}::{aid}"
                prev_vetted, prev_rejected = prev_flags.get(asset_key, (0, 0))
                vetted = 1 if (prev_vetted or stage_b_default) else 0
                words = asset.get("transcriptWords") or []
                transcript_text = " ".join(str(w.get("word") or "").strip() for w in words).strip()
                asset_mtype = str(asset.get("mediaType") or "video_clip")
                proxy_path = str(asset.get("proxyPath") or "")
                source_fps = float(asset.get("sourceFps") or 30.0)
                duration_sec = float(asset.get("durationSec") or 0.0)

                conn.execute(
                    """
                    INSERT INTO assets (
                        asset_key, day_folder, day_name, domain, asset_id, filename, proxy_path,
                        media_type, duration_sec, source_fps, confidence_flag, transcript_text,
                        visual_vetted, rejected_asset, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        asset_key, day_str, day_name, domain, aid,
                        str(asset.get("filename") or Path(proxy_path).name),
                        proxy_path, asset_mtype, duration_sec, source_fps,
                        str(asset.get("confidenceFlag") or ""),
                        transcript_text, vetted, prev_rejected, now_iso,
                    ),
                )

                for sh in (asset.get("cleanShots") or []):
                    select_id = str(sh.get("selectId") or f"{aid}_s01")
                    select_key = f"{day_str}::{select_id}"
                    sh_mtype = str(
                        sh.get("mediaType")
                        or ("still_photo" if sh.get("motionClass") == "still_photo" else asset_mtype)
                    )
                    in_sec = float(sh.get("cleanInSec") or 0.0)
                    out_sec = float(sh.get("cleanOutSec") or 0.0)
                    span = max(0.0, out_sec - in_sec)
                    kws = [str(k) for k in (sh.get("keywords") or [])]
                    desc = str(sh.get("description") or "")

                    conn.execute(
                        """
                        INSERT INTO shots (
                            select_key, asset_key, day_folder, day_name, domain, asset_id, select_id,
                            proxy_path, media_type, source_fps, clean_in_sec, visual_peak_sec,
                            clean_out_sec, duration_sec, shot_scale, motion_class, atom_role,
                            visual_tier, cinematic_score, has_talking_face, has_visible_water,
                            is_walking_shot, focal_x, focal_y, top_third_brightness,
                            description, keywords_json, grid_path, visual_vetted, rejected_asset
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            select_key, asset_key, day_str, day_name, domain, aid, select_id,
                            proxy_path, sh_mtype, source_fps, in_sec,
                            float(sh.get("visualPeakSec") or in_sec), out_sec, round(span, 2),
                            str(sh.get("shotScale") or ""), str(sh.get("motionClass") or ""),
                            str(sh.get("atomRole") or ""), str(sh.get("visualTier") or "USABLE"),
                            float(sh.get("cinematicScore") or 50.0),
                            1 if sh.get("hasTalkingFace") else 0,
                            1 if sh.get("hasVisibleWater") else 0,
                            1 if sh.get("isWalkingShot") else 0,
                            float(sh.get("focalX") if sh.get("focalX") is not None else 0.5),
                            float(sh.get("focalY") if sh.get("focalY") is not None else 0.45),
                            str(sh.get("topThirdBrightness") or "medium"),
                            desc, json.dumps(kws), str(sh.get("gridPath") or ""),
                            vetted, prev_rejected,
                        ),
                    )
                    conn.execute(
                        """
                        INSERT INTO shots_fts (
                            select_key, day_name, domain, asset_id, description, keywords,
                            motion_class, shot_scale, transcript_text
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            select_key, day_name, domain, aid, desc, " ".join(kws),
                            str(sh.get("motionClass") or ""), str(sh.get("shotScale") or ""),
                            transcript_text,
                        ),
                    )
                    shot_count += 1

        return {"assets": len(assets_map), "shots": shot_count}
    finally:
        conn.close()


def sync_all_roots_to_brain(roots: Sequence[Path], db_path: Optional[Path] = None) -> List[str]:
    index_files: List[Path] = []
    for root in roots:
        if not root.exists():
            continue
        direct = root / "cache" / "clip_index.json"
        if direct.is_file():
            index_files.append(direct)
        for p in sorted(root.glob("*/cache/clip_index.json")):
            if p not in index_files:
                index_files.append(p)

    conn = open_brain(db_path)
    existing_mtimes: Dict[str, float] = {}
    try:
        for row in conn.execute("SELECT day_folder, index_mtime FROM days"):
            existing_mtimes[row["day_folder"]] = float(row["index_mtime"] or 0.0)
    finally:
        conn.close()

    for idx_path in index_files:
        try:
            mtime = idx_path.stat().st_mtime
            day_str = str(idx_path.parent.parent.resolve())
            if abs(existing_mtimes.get(day_str, -1.0) - mtime) < 1e-4:
                continue
            doc = json.loads(idx_path.read_text(encoding="utf-8"))
            sync_day_index_to_brain(doc.get("dayFolder") or day_str, doc, db_path=db_path, index_mtime=mtime)
        except Exception:
            continue
    return [str(p) for p in index_files]


def set_asset_vetting_flags(
    day_folder: str | Path,
    asset_id: str,
    *,
    visual_vetted: Optional[bool] = None,
    rejected_asset: Optional[bool] = None,
    db_path: Optional[Path] = None,
) -> Dict[str, Any]:
    day_str = str(Path(day_folder).resolve())
    asset_key = f"{day_str}::{asset_id}"
    conn = open_brain(db_path)
    try:
        with conn:
            if visual_vetted is not None:
                v = 1 if visual_vetted else 0
                conn.execute("UPDATE assets SET visual_vetted = ? WHERE asset_key = ?", (v, asset_key))
                conn.execute("UPDATE shots SET visual_vetted = ? WHERE asset_key = ?", (v, asset_key))
            if rejected_asset is not None:
                r = 1 if rejected_asset else 0
                conn.execute("UPDATE assets SET rejected_asset = ? WHERE asset_key = ?", (r, asset_key))
                conn.execute("UPDATE shots SET rejected_asset = ? WHERE asset_key = ?", (r, asset_key))
        row = conn.execute(
            "SELECT asset_key, visual_vetted, rejected_asset FROM assets WHERE asset_key = ?",
            (asset_key,),
        ).fetchone()
        return {
            "assetKey": asset_key,
            "found": bool(row),
            "visualVetted": bool(row["visual_vetted"]) if row else False,
            "rejectedAsset": bool(row["rejected_asset"]) if row else False,
        }
    finally:
        conn.close()


def _build_fts_query(raw_query: str) -> str:
    tokens = [re.sub(r"[^a-z0-9_]+", "", t) for t in raw_query.lower().replace(",", " ").split()]
    tokens = [t for t in tokens if t]
    if not tokens:
        return ""
    return " OR ".join(f'"{t}"*' for t in tokens)


def search_media_brain(jargs: Dict[str, Any], db_path: Optional[Path] = None, searched_indexes: Optional[List[str]] = None) -> Dict[str, Any]:
    query = str(jargs.get("query") or "").strip().lower()
    terms = [t for t in query.replace(",", " ").split() if t]
    domain_filter = str(jargs.get("domain") or "").strip().lower() or None
    media_type_filter = str(jargs.get("mediaType") or "").strip().lower() or None
    shot_scale_filter = str(jargs.get("shotScale") or "").strip().lower() or None
    talking_filter = jargs.get("hasTalkingFace")
    water_filter = jargs.get("hasVisibleWater")
    exclude_rejected = bool(jargs.get("excludeRejected", True))
    only_vetted = bool(jargs.get("onlyVetted", False))
    min_dur = float(jargs.get("minDurationSec") or 0.0)
    exclude_assets = {str(x) for x in (jargs.get("excludeAssetIds") or [])}
    dedupe_by_asset = bool(jargs.get("dedupeByAsset", True))
    limit = max(1, min(100, int(jargs.get("limit") or 20)))

    where: List[str] = ["1=1"]
    params: List[Any] = []
    if domain_filter:
        where.append("s.domain = ?")
        params.append(domain_filter)
    if media_type_filter:
        where.append("s.media_type = ?")
        params.append(media_type_filter)
    if shot_scale_filter:
        where.append("LOWER(s.shot_scale) = ?")
        params.append(shot_scale_filter)
    if talking_filter is not None:
        where.append("s.has_talking_face = ?")
        params.append(1 if talking_filter else 0)
    if water_filter is not None:
        where.append("s.has_visible_water = ?")
        params.append(1 if water_filter else 0)
    if exclude_rejected:
        where.append("s.rejected_asset = 0")
    if only_vetted:
        where.append("s.visual_vetted = 1")
    if min_dur > 0:
        where.append("(s.media_type != 'video_clip' OR s.duration_sec >= ?)")
        params.append(min_dur)

    fts_expr = _build_fts_query(query)
    if fts_expr:
        sql = f"""
            SELECT s.*, a.transcript_text
            FROM shots_fts f
            JOIN shots s ON s.select_key = f.select_key
            LEFT JOIN assets a ON a.asset_key = s.asset_key
            WHERE shots_fts MATCH ? AND {' AND '.join(where)}
            LIMIT 600
        """
        query_params = [fts_expr, *params]
    else:
        sql = f"""
            SELECT s.*, a.transcript_text
            FROM shots s
            LEFT JOIN assets a ON a.asset_key = s.asset_key
            WHERE {' AND '.join(where)}
            ORDER BY s.cinematic_score DESC
            LIMIT 600
        """
        query_params = params

    conn = open_brain(db_path)
    try:
        rows = conn.execute(sql, query_params).fetchall()
    finally:
        conn.close()

    results: List[Dict[str, Any]] = []
    for row in rows:
        aid = str(row["asset_id"])
        if aid in exclude_assets:
            continue
        kws = json.loads(row["keywords_json"] or "[]")
        transcript_text = str(row["transcript_text"] or "")
        haystack = " ".join([
            str(row["day_name"]), str(row["domain"]), aid, str(row["description"] or ""),
            " ".join(kws), str(row["motion_class"] or ""), str(row["shot_scale"] or ""), transcript_text,
        ]).lower()

        score = float(row["cinematic_score"] or 50.0) * 0.25
        if row["visual_tier"] == "HERO":
            score += 35.0
        elif row["visual_tier"] == "SKIP_FILLER":
            score -= 40.0
        if row["visual_vetted"]:
            score += 6.0
        if terms:
            hits = sum(1 for t in terms if t in haystack)
            if hits == 0:
                continue
            score += hits * 25.0 + (15.0 if hits == len(terms) else 0.0)
        if float(row["source_fps"] or 30.0) >= 50.0 and row["media_type"] == "video_clip":
            score += 4.0

        results.append({
            "score": round(score, 1),
            "domain": row["domain"],
            "dayName": row["day_name"],
            "dayFolder": row["day_folder"],
            "selectId": row["select_id"],
            "assetId": aid,
            "proxyPath": row["proxy_path"],
            "mediaType": row["media_type"],
            "sourceFps": row["source_fps"],
            "cleanInSec": row["clean_in_sec"],
            "visualPeakSec": row["visual_peak_sec"],
            "cleanOutSec": row["clean_out_sec"],
            "durationSec": row["duration_sec"],
            "shotScale": row["shot_scale"],
            "motionClass": row["motion_class"],
            "hasTalkingFace": bool(row["has_talking_face"]),
            "hasVisibleWater": bool(row["has_visible_water"]),
            "focalX": row["focal_x"],
            "focalY": row["focal_y"],
            "topThirdBrightness": row["top_third_brightness"],
            "visualTier": row["visual_tier"],
            "visualVetted": bool(row["visual_vetted"]),
            "rejectedAsset": bool(row["rejected_asset"]),
            "description": row["description"],
            "keywords": kws,
            "gridPath": row["grid_path"] or None,
            "transcriptSnippet": transcript_text[:160] if transcript_text else "",
        })

    results.sort(key=lambda r: (-r["score"], -r["durationSec"]))
    if dedupe_by_asset:
        deduped: List[Dict[str, Any]] = []
        seen_keys: set[tuple[str, str]] = set()
        for r in results:
            key = (str(r["dayName"]), str(r["assetId"]))
            if key in seen_keys:
                continue
            seen_keys.add(key)
            deduped.append(r)
        final_results = deduped
    else:
        final_results = results

    return {
        "engine": "sqlite_fts5",
        "dbPath": str(Path(db_path) if db_path else DEFAULT_DB_PATH),
        "searchedIndexes": searched_indexes or [],
        "totalMatches": len(final_results),
        "dedupeByAsset": dedupe_by_asset,
        "results": final_results[:limit],
    }


def main() -> None:
    parser = build_cli_parser("Video Studio SQLite Cross-Domain Media Brain", ["sync", "search", "flag"])
    args = parser.parse_args()
    jargs = parse_json_args(args.json_args)
    db_path = Path(str(jargs["dbPath"])) if jargs.get("dbPath") else None
    try:
        if args.subcommand == "sync":
            roots = [Path(str(r)) for r in (jargs.get("roots") or [])]
            synced = sync_all_roots_to_brain(roots, db_path=db_path)
            emit_result({"syncedIndexes": synced, "dbPath": str(db_path or DEFAULT_DB_PATH)})
        elif args.subcommand == "search":
            emit_result(search_media_brain(jargs, db_path=db_path))
        elif args.subcommand == "flag":
            emit_result(
                set_asset_vetting_flags(
                    day_folder=str(jargs["dayFolder"]),
                    asset_id=str(jargs["assetId"]),
                    visual_vetted=jargs.get("visualVetted"),
                    rejected_asset=jargs.get("rejectedAsset"),
                    db_path=db_path,
                )
            )
    except Exception as exc:
        emit_error(str(exc), {"exception": type(exc).__name__})
        sys.exit(1)


if __name__ == "__main__":
    main()
