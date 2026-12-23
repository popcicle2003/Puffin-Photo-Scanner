"""Storage manager for separate Scanned Photos and Negatives hierarchies."""

from __future__ import annotations

import re
import shutil
import time
import uuid
from pathlib import Path
from typing import List, Tuple

from PIL import Image

from puffin.processor import EditParams, process_image, render_jpeg_bytes


def sanitize_segment(name: str, fallback: str = "Unsorted") -> str:
    """Sanitize a folder segment while preserving spaces, dashes, and readability."""
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip().strip(".")
    return cleaned if cleaned else fallback


def resolve_output_paths(
    photo_root: Path,
    box_name: str,
    divider_name: str,
    filename_stem: str,
    live_ext: str = ".jpg",
    negative_ext: str = ".png",
) -> Tuple[Path, Path]:
    """Return (live_path, negative_path) under Scanned Photos/ and Negatives/."""
    box_seg = sanitize_segment(box_name, "Default Box")
    div_seg = sanitize_segment(divider_name, "")

    live_dir = photo_root / "Scanned Photos" / box_seg
    neg_dir = photo_root / "Negatives" / box_seg
    if div_seg:
        live_dir = live_dir / div_seg
        neg_dir = neg_dir / div_seg

    live_dir.mkdir(parents=True, exist_ok=True)
    neg_dir.mkdir(parents=True, exist_ok=True)

    stem = sanitize_segment(filename_stem, "photo")
    candidate_live = live_dir / f"{stem}{live_ext}"
    candidate_neg = neg_dir / f"{stem}_raw{negative_ext}"

    counter = 1
    while candidate_live.exists() or candidate_neg.exists():
        candidate_live = live_dir / f"{stem}_{counter:03d}{live_ext}"
        candidate_neg = neg_dir / f"{stem}_{counter:03d}_raw{negative_ext}"
        counter += 1

    return candidate_live, candidate_neg


def _slugify_words(text: str, max_words: int = 3, max_len: int = 24) -> str:
    words = re.findall(r"[A-Za-z0-9]+", text)
    if not words:
        return "photo"
    slug = "-".join(words[:max_words])[:max_len].strip("-")
    return slug or "photo"


def next_photo_stem(
    photo_root: Path,
    box_name: str,
    divider_name: str,
    date_taken: str = "",
    description: str = "",
) -> str:
    """Generate a chronological, readable, globally unique stem (no resets/collisions)."""
    date_part = sanitize_segment(date_taken, "undated").replace(":", "-")
    label_src = description.strip() or divider_name.strip() or box_name.strip()
    slug = _slugify_words(label_src)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    uid = uuid.uuid4().hex[:4]
    return f"{date_part}_{slug}_{stamp}_{uid}"


def save_scan_pair(
    raw_source: Path,
    photo_root: Path,
    box_name: str,
    divider_name: str,
    params: EditParams,
    date_taken: str = "",
    description: str = "",
    fuzzy_date: str = "",
    location: str = "",
    keywords: str = "",
    restored_override_path: Path | None = None,
) -> Tuple[Path, Path]:
    """Save archival negative to Negatives/ and processed JPEG to Scanned Photos/."""
    stem = next_photo_stem(
        photo_root=photo_root,
        box_name=box_name,
        divider_name=divider_name,
        date_taken=date_taken,
        description=description,
    )
    neg_ext = raw_source.suffix.lower() if raw_source.suffix else ".png"
    live_path, neg_path = resolve_output_paths(
        photo_root=photo_root,
        box_name=box_name,
        divider_name=divider_name,
        filename_stem=stem,
        live_ext=".jpg",
        negative_ext=neg_ext,
    )

    # 1. Copy untouched archival negative
    shutil.copy2(raw_source, neg_path)

    # 2. Render processed live image (or use Gemini restored override if present)
    if restored_override_path and restored_override_path.exists():
        pil_img = Image.open(restored_override_path).convert("RGB")
    else:
        pil_img = process_image(raw_source, params)

    jpeg_bytes = render_jpeg_bytes(
        pil_img=pil_img,
        date_taken=date_taken,
        description=description,
        fuzzy_date=fuzzy_date,
        location=location,
        keywords=keywords,
        dpi=params.dpi,
    )
    live_path.write_bytes(jpeg_bytes)
    return live_path, neg_path


def list_boxes(photo_root: Path) -> List[str]:
    scanned = photo_root / "Scanned Photos"
    if not scanned.exists():
        return []
    return sorted([p.name for p in scanned.iterdir() if p.is_dir() and not p.name.startswith(".")])


def list_dividers(photo_root: Path, box_name: str) -> List[str]:
    box_dir = photo_root / "Scanned Photos" / sanitize_segment(box_name, "Default Box")
    if not box_dir.exists():
        return []
    return sorted([p.name for p in box_dir.iterdir() if p.is_dir() and not p.name.startswith(".")])
