"""SQLite database for permanent, searchable scan history in Application Support."""

from __future__ import annotations

import json
import sqlite3
import time
import uuid
from dataclasses import asdict
from pathlib import Path
from typing import Dict, List, Optional

from puffin.config import APP_SUPPORT_DIR
from puffin.processor import EditParams

DB_PATH = APP_SUPPORT_DIR / "puffin.db"


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS scans (
                id TEXT PRIMARY KEY,
                saved_at REAL NOT NULL,
                live_path TEXT UNIQUE NOT NULL,
                neg_path TEXT NOT NULL,
                filename TEXT NOT NULL,
                box_name TEXT DEFAULT '',
                divider_name TEXT DEFAULT '',
                date_taken TEXT DEFAULT '',
                fuzzy_date TEXT DEFAULT '',
                location TEXT DEFAULT '',
                keywords TEXT DEFAULT '',
                description TEXT DEFAULT '',
                dhash TEXT DEFAULT '',
                params_json TEXT NOT NULL
            )
            """
        )
        # Safely migrate existing DBs without dhash column
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(scans)").fetchall()]
        if "dhash" not in cols:
            conn.execute("ALTER TABLE scans ADD COLUMN dhash TEXT DEFAULT ''")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_scans_saved_at ON scans(saved_at DESC)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_scans_box ON scans(box_name)")


def upsert_scan(
    live_path: Path,
    neg_path: Path,
    box_name: str,
    divider_name: str,
    date_taken: str,
    fuzzy_date: str,
    location: str,
    keywords: str,
    description: str,
    params: EditParams,
    dhash: str = "",
) -> Dict:
    init_db()
    scan_id = uuid.uuid4().hex[:10]
    now = time.time()
    params_json = json.dumps(asdict(params))

    with _connect() as conn:
        existing = conn.execute(
            "SELECT id FROM scans WHERE live_path = ?", (str(live_path),)
        ).fetchone()
        if existing:
            scan_id = existing["id"]
            conn.execute(
                """
                UPDATE scans SET
                    saved_at = ?, neg_path = ?, filename = ?,
                    box_name = ?, divider_name = ?, date_taken = ?,
                    fuzzy_date = ?, location = ?, keywords = ?,
                    description = ?, dhash = ?, params_json = ?
                WHERE id = ?
                """,
                (
                    now, str(neg_path), live_path.name,
                    box_name, divider_name, date_taken,
                    fuzzy_date, location, keywords,
                    description, dhash, params_json, scan_id,
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO scans (
                    id, saved_at, live_path, neg_path, filename,
                    box_name, divider_name, date_taken, fuzzy_date,
                    location, keywords, description, dhash, params_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    scan_id, now, str(live_path), str(neg_path), live_path.name,
                    box_name, divider_name, date_taken, fuzzy_date,
                    location, keywords, description, dhash, params_json,
                ),
            )
    return get_scan(scan_id) or {}


def find_similar_scan(dhash: str, max_distance: int = 6) -> Optional[Dict]:
    """Check if a perceptually similar photo already exists in puffin.db."""
    if not dhash:
        return None
    from puffin.processor import dhash_distance

    init_db()
    with _connect() as conn:
        rows = conn.execute("SELECT id, filename, box_name, live_path, dhash FROM scans WHERE dhash != ''").fetchall()
    for r in rows:
        if dhash_distance(dhash, r["dhash"]) <= max_distance and Path(r["live_path"]).exists():
            return dict(r)
    return None


def _row_to_dict(row: sqlite3.Row) -> Dict:
    d = dict(row)
    try:
        d["params"] = json.loads(d.pop("params_json", "{}"))
    except Exception:
        d["params"] = {}
    return d


def get_scan(scan_id: str) -> Optional[Dict]:
    init_db()
    with _connect() as conn:
        row = conn.execute("SELECT * FROM scans WHERE id = ?", (scan_id,)).fetchone()
    return _row_to_dict(row) if row else None


def query_scans(search: str = "", box: str = "", limit: int = 200) -> List[Dict]:
    init_db()
    clauses = []
    args: list = []
    if box.strip():
        clauses.append("box_name = ?")
        args.append(box.strip())
    if search.strip():
        q = f"%{search.strip()}%"
        clauses.append(
            "(filename LIKE ? OR box_name LIKE ? OR divider_name LIKE ? "
            "OR date_taken LIKE ? OR location LIKE ? OR keywords LIKE ? OR description LIKE ?)"
        )
        args.extend([q, q, q, q, q, q, q])

    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    sql = f"SELECT * FROM scans {where} ORDER BY saved_at DESC LIMIT ?"
    args.append(limit)

    with _connect() as conn:
        rows = conn.execute(sql, args).fetchall()

    results = []
    for r in rows:
        d = _row_to_dict(r)
        if Path(d["live_path"]).exists():
            results.append(d)
    return results


def sync_existing_library(photo_root: Path) -> int:
    """Import any already-saved photos from Scanned Photos/ and legacy .puffin_history.json into SQLite."""
    init_db()
    imported = 0

    # 1. Import legacy .puffin_history.json if present
    legacy_hf = photo_root / ".puffin_history.json"
    if legacy_hf.exists():
        try:
            items = json.loads(legacy_hf.read_text(encoding="utf-8"))
            for it in items:
                lp = Path(it.get("live_path", ""))
                np_ = Path(it.get("neg_path", ""))
                if lp.exists() and not _exists_live_path(lp):
                    p_raw = it.get("params", {})
                    upsert_scan(
                        live_path=lp,
                        neg_path=np_ if np_.exists() else lp,
                        box_name=it.get("box_name", ""),
                        divider_name=it.get("divider_name", ""),
                        date_taken=it.get("date_taken", ""),
                        fuzzy_date=it.get("fuzzy_date", ""),
                        location=it.get("location", ""),
                        keywords=it.get("keywords", ""),
                        description=it.get("description", ""),
                        params=EditParams(**{k: v for k, v in p_raw.items() if k in EditParams.__dataclass_fields__}),
                    )
                    imported += 1
        except Exception:
            pass

    # 2. Walk Scanned Photos/ for any untracked JPEGs
    scanned_dir = photo_root / "Scanned Photos"
    neg_dir = photo_root / "Negatives"
    if scanned_dir.exists():
        for img_path in scanned_dir.rglob("*.jpg"):
            if _exists_live_path(img_path):
                continue
            rel = img_path.relative_to(scanned_dir)
            parts = rel.parts
            box_name = parts[0] if len(parts) >= 2 else ""
            divider_name = parts[1] if len(parts) >= 3 else ""
            # Try to find matching negative
            neg_candidate = neg_dir / rel.with_name(f"{img_path.stem}_raw.png")
            if not neg_candidate.exists():
                neg_candidate = neg_dir / rel.with_name(f"{img_path.stem}_raw.jpg")
            upsert_scan(
                live_path=img_path,
                neg_path=neg_candidate if neg_candidate.exists() else img_path,
                box_name=box_name,
                divider_name=divider_name,
                date_taken="",
                fuzzy_date="",
                location="",
                keywords="",
                description="",
                params=EditParams(),
            )
            imported += 1
    return imported


def _exists_live_path(live_path: Path) -> bool:
    with _connect() as conn:
        row = conn.execute("SELECT 1 FROM scans WHERE live_path = ?", (str(live_path),)).fetchone()
    return row is not None
