"""Scanner queue, hot-folder watcher, hardware probe, and test simulator."""

from __future__ import annotations

import shutil
import subprocess
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional

import cv2
import numpy as np

from puffin.config import APP_SUPPORT_DIR
from puffin.processor import EditParams

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".bmp"}
STAGING_DIR = APP_SUPPORT_DIR / "staging"


@dataclass
class QueueItem:
    id: str
    source_path: str
    original_name: str
    created_at: float
    box_name: str
    divider_name: str
    date_taken: str
    fuzzy_date: str = ""
    description: str = ""
    location: str = ""
    keywords: str = ""
    params: EditParams = field(default_factory=EditParams)
    restored_path: Optional[str] = None
    dhash: str = ""
    duplicate_of: Optional[dict] = None
    source_kind: str = "hot_folder"  # hot_folder | upload | simulator | usb | history
    replacing_live_path: Optional[str] = None
    existing_neg_path: Optional[str] = None


class ScanQueue:
    def __init__(self) -> None:
        STAGING_DIR.mkdir(parents=True, exist_ok=True)
        self.items: Dict[str, QueueItem] = {}
        self.order: List[str] = []
        self.trash: Dict[str, QueueItem] = {}
        self._seen_hot_files: set[str] = set()

    def add_file(
        self,
        file_path: Path,
        box_name: str,
        divider_name: str,
        date_taken: str,
        fuzzy_date: str,
        defaults: EditParams,
        location: str = "",
        keywords: str = "",
        source_kind: str = "upload",
        move_file: bool = False,
    ) -> QueueItem:
        item_id = uuid.uuid4().hex[:10]
        ext = file_path.suffix.lower() or ".png"
        staged = STAGING_DIR / f"{item_id}{ext}"
        if move_file:
            shutil.move(str(file_path), str(staged))
        else:
            shutil.copy2(str(file_path), str(staged))

        item = QueueItem(
            id=item_id,
            source_path=str(staged),
            original_name=file_path.name,
            created_at=time.time(),
            box_name=box_name,
            divider_name=divider_name,
            date_taken=date_taken,
            fuzzy_date=fuzzy_date,
            location=location,
            keywords=keywords,
            params=EditParams(
                auto_crop=defaults.auto_crop,
                auto_deskew=defaults.auto_deskew,
                auto_rotate=defaults.auto_rotate,
                auto_color=defaults.auto_color,
                auto_redeye=defaults.auto_redeye,
                rotation_deg=0,
                crop_margin_px=defaults.crop_margin_px,
                dpi=defaults.dpi,
            ),
            source_kind=source_kind,
        )
        self.items[item_id] = item
        self.order.append(item_id)
        return item

    def get(self, item_id: str) -> Optional[QueueItem]:
        return self.items.get(item_id)

    def remove(self, item_id: str, soft: bool = False) -> None:
        item = self.items.pop(item_id, None)
        if item_id in self.order:
            self.order.remove(item_id)
        if item and soft:
            self.trash[item_id] = item
            return
        if item:
            for p_str in (item.source_path, item.restored_path):
                if p_str:
                    p = Path(p_str)
                    if p.exists() and p.parent == STAGING_DIR:
                        p.unlink(missing_ok=True)

    def restore_from_trash(self, item_id: str) -> Optional[QueueItem]:
        item = self.trash.pop(item_id, None)
        if not item:
            return None
        self.items[item.id] = item
        self.order.append(item.id)
        return item

    def list_items(self) -> List[QueueItem]:
        return [self.items[i] for i in self.order if i in self.items]

    def poll_hot_folder(
        self,
        hot_folder: Path,
        box_name: str,
        divider_name: str,
        date_taken: str,
        fuzzy_date: str,
        defaults: EditParams,
        location: str = "",
        keywords: str = "",
    ) -> List[QueueItem]:
        if not hot_folder.exists():
            return []
        added: List[QueueItem] = []
        for entry in sorted(hot_folder.iterdir()):
            if not entry.is_file() or entry.name.startswith("."):
                continue
            if entry.suffix.lower() not in IMAGE_EXTS:
                continue
            key = f"{entry.name}:{entry.stat().st_size}"
            if key in self._seen_hot_files:
                continue
            # Wait briefly to ensure file write is complete
            if (time.time() - entry.stat().st_mtime) < 0.6:
                continue
            self._seen_hot_files.add(key)
            item = self.add_file(
                file_path=entry,
                box_name=box_name,
                divider_name=divider_name,
                date_taken=date_taken,
                fuzzy_date=fuzzy_date,
                defaults=defaults,
                location=location,
                keywords=keywords,
                source_kind="hot_folder",
                move_file=True,
            )
            added.append(item)
        return added


def detect_plustek_z300() -> dict:
    """Cross-platform USB detection for Plustek ePhoto Z300 (0x07b3:0x143d)."""
    import sys

    try:
        import libusb_package
        if libusb_package.find(idVendor=0x07B3, idProduct=0x143D) is not None:
            return {
                "connected": True,
                "model": "Plustek ePhoto Z300",
                "mode": "USB Connected (Plustek Z300)",
            }
    except Exception:
        pass

    if sys.platform == "darwin":
        try:
            res = subprocess.run(
                ["ioreg", "-rc", "IOUSBHostDevice", "-l"],
                capture_output=True,
                text=True,
                timeout=3,
            )
            lower = (res.stdout or "").lower()
            found = (
                ("plustek" in lower)
                or ("photo scanner(m21)" in lower)
                or ('"idvendor" = 1971' in lower)
                or ("0x07b3" in lower)
            )
            if found:
                return {
                    "connected": True,
                    "model": "Plustek ePhoto Z300",
                    "mode": "USB Connected (Plustek Z300)",
                }
        except Exception:
            pass

    return {
        "connected": False,
        "model": None,
        "mode": "Hot-Folder / AirScan",
    }


def generate_simulated_scan(variant: int = 0) -> Path:
    """Create a realistic tilted, faded vintage photo on a scanner bed for testing."""
    STAGING_DIR.mkdir(parents=True, exist_ok=True)
    bed_w, bed_h = 1400, 1000
    # Light off-white scanner bed
    bed = np.full((bed_h, bed_w, 3), (238, 240, 242), dtype=np.uint8)

    # Create a vintage 4x6 photo canvas with warm faded 1990s cast
    pw, ph = 980, 660
    photo = np.zeros((ph, pw, 3), dtype=np.uint8)

    if variant % 2 == 0:
        # Sunset / beach scene with warm faded cast
        for y in range(ph):
            t = y / float(ph)
            if t < 0.55:
                # Faded golden sky
                photo[y, :] = (145 + int(40 * t), 175 + int(30 * t), 220)
            else:
                # Ocean + sand
                photo[y, :] = (165 - int(40 * t), 140, 135 + int(50 * t))
        cv2.circle(photo, (pw // 2, int(ph * 0.42)), 75, (110, 175, 245), -1)
        # People silhouettes
        cv2.circle(photo, (pw // 2 - 140, int(ph * 0.58)), 34, (75, 65, 80), -1)
        cv2.rectangle(photo, (pw // 2 - 175, int(ph * 0.62)), (pw // 2 - 105, int(ph * 0.85)), (85, 70, 95), -1)
        cv2.circle(photo, (pw // 2 + 120, int(ph * 0.60)), 30, (75, 65, 80), -1)
        cv2.rectangle(photo, (pw // 2 + 90, int(ph * 0.64)), (pw // 2 + 150, int(ph * 0.85)), (70, 90, 110), -1)
        cv2.putText(photo, "JULY '90", (pw - 210, ph - 28), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (90, 130, 220), 2)
    else:
        # Living room / birthday scene with yellow-magenta fade
        photo[:, :] = (150, 175, 195)
        cv2.rectangle(photo, (120, 120), (860, 560), (135, 155, 180), -1)
        cv2.circle(photo, (490, 270), 85, (130, 165, 225), -1)
        cv2.rectangle(photo, (380, 360), (600, 540), (110, 120, 165), -1)
        cv2.putText(photo, "SUMMER 1990", (40, ph - 30), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (80, 125, 210), 2)

    # Add subtle film grain
    rng = np.random.default_rng(int(time.time() * 1000) % 100000)
    noise = rng.normal(0, 5, photo.shape).astype(np.int16)
    photo = np.clip(photo.astype(np.int16) + noise, 0, 255).astype(np.uint8)

    # Place photo onto scanner bed with slight tilt (e.g., 3.2 deg)
    x_off = (bed_w - pw) // 2
    y_off = (bed_h - ph) // 2
    bed[y_off : y_off + ph, x_off : x_off + pw] = photo

    angle = -3.4 if variant % 2 == 0 else 2.8
    rot = cv2.getRotationMatrix2D((bed_w / 2.0, bed_h / 2.0), angle, 1.0)
    tilted = cv2.warpAffine(bed, rot, (bed_w, bed_h), borderValue=(238, 240, 242))

    out_path = STAGING_DIR / f"sim_{uuid.uuid4().hex[:6]}.png"
    cv2.imwrite(str(out_path), tilted)
    return out_path
