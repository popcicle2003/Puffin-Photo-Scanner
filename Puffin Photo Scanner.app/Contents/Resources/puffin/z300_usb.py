"""Direct USB scanning for Plustek ePhoto Z300 (0x07b3:0x143d) via pyusb + libusb_package."""

from __future__ import annotations

import sys
import uuid
from pathlib import Path

import numpy as np
from PIL import Image

_DRIVER_DIR = Path(__file__).resolve().parent / "z300_driver"
if str(_DRIVER_DIR) not in sys.path:
    sys.path.insert(0, str(_DRIVER_DIR))

from driver import build_tables, geometry, open_device, scan, wait_for_paper  # type: ignore
from postprocess import align_channels, fill_segment_gaps, orient, trim_dark  # type: ignore


def scan_z300_usb(staging_dir: Path, dpi: int = 300, wait_sec: float = 15.0) -> Path:
    """Wait for a photo in the Z300 feed slot, scan at 300 or 600 DPI, and save PNG."""
    if dpi not in (300, 600):
        dpi = 300

    staging_dir.mkdir(parents=True, exist_ok=True)
    dev = open_device()

    if not wait_for_paper(dev, wait_sec):
        raise RuntimeError("No photo detected in the Plustek Z300 feed slot. Insert a photo and click Scan Photo.")

    tables = build_tables(dev, shading="flash", dpi=dpi)
    raw = scan(dev, tables, dpi=dpi)

    g = geometry(dpi)
    lines = len(raw) // g["stride"]
    if lines < 20:
        raise RuntimeError("Z300 scan returned empty image data.")

    img = np.frombuffer(raw[: lines * g["stride"]], dtype=np.uint8)
    img = img.reshape(lines, g["pixels"], 3)
    img = fill_segment_gaps(img)
    img = align_channels(img)
    img = orient(img)
    img, _, _ = trim_dark(img)

    out_path = staging_dir / f"z300_{uuid.uuid4().hex[:8]}.png"
    Image.fromarray(img).save(out_path, format="PNG")
    return out_path
