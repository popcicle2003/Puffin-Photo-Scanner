"""Direct USB scanning for Plustek ePhoto Z300 (0x07b3:0x143d) via pyusb + libusb_package."""

from __future__ import annotations

import sys
import time
import uuid
from pathlib import Path

import numpy as np
import usb.core
import usb.util
from PIL import Image

_DRIVER_DIR = Path(__file__).resolve().parent / "z300_driver"
if str(_DRIVER_DIR) not in sys.path:
    sys.path.insert(0, str(_DRIVER_DIR))

from driver import build_tables, geometry, open_device, paper_present, scan, wait_for_paper  # type: ignore
from postprocess import align_channels, fill_segment_gaps, orient, trim_dark  # type: ignore


def check_z300_paper() -> bool:
    """Quickly poll Z300 paper sensor and release USB handle immediately."""
    try:
        dev = open_device()
    except Exception:
        return False
    try:
        try:
            dev.dev.set_configuration()
        except usb.core.USBError:
            pass
        return bool(paper_present(dev))
    except Exception:
        return False
    finally:
        try:
            usb.util.release_interface(dev.dev, 0)
        except Exception:
            pass
        usb.util.dispose_resources(dev.dev)


def _open_with_recovery():
    dev = open_device()
    try:
        dev.dev.set_configuration()
    except usb.core.USBError:
        pass
    try:
        dev.read_reg(0x00, timeout=1200)
        return dev
    except usb.core.USBError:
        # Attempt a clean USB bus reset if a previous handle was left open
        try:
            dev.dev.reset()
        except Exception:
            pass
        usb.util.dispose_resources(dev.dev)
        time.sleep(0.8)
        dev = open_device()
        try:
            dev.dev.set_configuration()
        except usb.core.USBError:
            pass
        try:
            dev.read_reg(0x00, timeout=1500)
            return dev
        except usb.core.USBError as exc:
            usb.util.dispose_resources(dev.dev)
            raise RuntimeError(
                "Plustek Z300 USB timed out (orange light). Unplug & replug the Z300 USB/power once to reset it."
            ) from exc


def scan_z300_usb(staging_dir: Path, dpi: int = 300, wait_sec: float = 15.0) -> Path:
    """Wait for a photo in the Z300 feed slot, scan at 300 or 600 DPI, and save PNG."""
    if dpi not in (300, 600):
        dpi = 300

    staging_dir.mkdir(parents=True, exist_ok=True)
    dev = _open_with_recovery()

    try:
        if not wait_for_paper(dev, wait_sec):
            raise RuntimeError("No photo detected in the Plustek Z300 feed slot. Insert a photo and click Scan Photo.")

        tables = build_tables(dev, shading="flash", dpi=dpi)
        raw = scan(dev, tables, dpi=dpi)
    finally:
        try:
            usb.util.release_interface(dev.dev, 0)
        except Exception:
            pass
        usb.util.dispose_resources(dev.dev)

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
