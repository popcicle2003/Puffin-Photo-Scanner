"""Persistent configuration and session state for Puffin Photo Scanner."""

from __future__ import annotations

import json
import os
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Optional

DEFAULT_ROOT_DIR = Path.home() / "Pictures" / "Puffin Photos"
DEFAULT_HOT_FOLDER = Path.home() / "Pictures" / "Puffin Inbox"


def get_app_support_dir() -> Path:
    """Return persistent user data dir outside the app bundle (macOS, Windows, Linux)."""
    if sys.platform == "darwin":
        target = Path.home() / "Library" / "Application Support" / "Puffin Photo Scanner"
    elif sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
        target = base / "Puffin Photo Scanner"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
        target = base / "puffin-photo-scanner"

    try:
        target.mkdir(parents=True, exist_ok=True)
        probe = target / ".write_test"
        probe.touch()
        probe.unlink(missing_ok=True)
        return target
    except Exception:
        fallback = Path(__file__).resolve().parent.parent / ".puffin_data"
        fallback.mkdir(parents=True, exist_ok=True)
        return fallback


APP_SUPPORT_DIR = get_app_support_dir()
CONFIG_PATH = APP_SUPPORT_DIR / "config.json"
LEGACY_CONFIG_PATH = Path(__file__).resolve().parent.parent / "puffin_config.json"


@dataclass
class ProcessingDefaults:
    auto_crop: bool = True
    auto_deskew: bool = True
    auto_rotate: bool = True
    auto_color: bool = True
    auto_redeye: bool = False
    auto_describe: bool = False
    auto_feed_usb: bool = False
    auto_save_usb: bool = False
    dpi: int = 300
    crop_margin_px: int = 6
    mom_mode: bool = False


@dataclass
class SessionContext:
    box_name: str = ""
    divider_name: str = ""
    default_date: str = ""
    fuzzy_date_label: str = ""
    default_location: str = ""
    default_keywords: str = ""


@dataclass
class AppConfig:
    photo_root_dir: str = str(DEFAULT_ROOT_DIR)
    hot_folder_dir: str = str(DEFAULT_HOT_FOLDER)
    hot_folder_enabled: bool = True
    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash-image"
    gemini_vision_model: str = "gemini-2.5-flash"
    onboarded: bool = False
    processing: ProcessingDefaults = field(default_factory=ProcessingDefaults)
    session: SessionContext = field(default_factory=SessionContext)

    def ensure_directories(self) -> None:
        try:
            root = Path(self.photo_root_dir)
            (root / "Scanned Photos").mkdir(parents=True, exist_ok=True)
            (root / "Negatives").mkdir(parents=True, exist_ok=True)
            Path(self.hot_folder_dir).mkdir(parents=True, exist_ok=True)
        except PermissionError:
            base = Path(__file__).resolve().parent.parent / "Puffin Library"
            self.photo_root_dir = str(base)
            self.hot_folder_dir = str(base / "Inbox")
            (base / "Scanned Photos").mkdir(parents=True, exist_ok=True)
            (base / "Negatives").mkdir(parents=True, exist_ok=True)
            Path(self.hot_folder_dir).mkdir(parents=True, exist_ok=True)


def load_config(path: Optional[Path] = None) -> AppConfig:
    target = path or CONFIG_PATH
    if not target.exists() and LEGACY_CONFIG_PATH.exists():
        # Migrate legacy in-bundle config once
        try:
            target.write_text(LEGACY_CONFIG_PATH.read_text(encoding="utf-8"), encoding="utf-8")
        except OSError:
            pass
    if not target.exists():
        cfg = AppConfig()
        cfg.ensure_directories()
        save_config(cfg, target)
        return cfg

    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        cfg = AppConfig()
        cfg.ensure_directories()
        return cfg

    proc_raw = raw.get("processing", {})
    sess_raw = raw.get("session", {})
    cfg = AppConfig(
        photo_root_dir=raw.get("photo_root_dir", str(DEFAULT_ROOT_DIR)),
        hot_folder_dir=raw.get("hot_folder_dir", str(DEFAULT_HOT_FOLDER)),
        hot_folder_enabled=bool(raw.get("hot_folder_enabled", True)),
        gemini_api_key=raw.get("gemini_api_key", ""),
        gemini_model=raw.get("gemini_model", "gemini-2.5-flash-image"),
        gemini_vision_model=raw.get("gemini_vision_model", "gemini-2.5-flash"),
        onboarded=bool(raw.get("onboarded", False)),
        processing=ProcessingDefaults(
            auto_crop=bool(proc_raw.get("auto_crop", True)),
            auto_deskew=bool(proc_raw.get("auto_deskew", True)),
            auto_rotate=bool(proc_raw.get("auto_rotate", True)),
            auto_color=bool(proc_raw.get("auto_color", True)),
            auto_redeye=bool(proc_raw.get("auto_redeye", False)),
            auto_describe=bool(proc_raw.get("auto_describe", False)),
            auto_feed_usb=bool(proc_raw.get("auto_feed_usb", False)),
            auto_save_usb=bool(proc_raw.get("auto_save_usb", False)),
            dpi=int(proc_raw.get("dpi", 300)),
            crop_margin_px=int(proc_raw.get("crop_margin_px", 6)),
            mom_mode=bool(proc_raw.get("mom_mode", False)),
        ),
        session=SessionContext(
            box_name=sess_raw.get("box_name", ""),
            divider_name=sess_raw.get("divider_name", ""),
            default_date=sess_raw.get("default_date", ""),
            fuzzy_date_label=sess_raw.get("fuzzy_date_label", ""),
            default_location=sess_raw.get("default_location", ""),
            default_keywords=sess_raw.get("default_keywords", ""),
        ),
    )
    cfg.ensure_directories()
    return cfg


def save_config(cfg: AppConfig, path: Optional[Path] = None) -> None:
    target = path or CONFIG_PATH
    target.write_text(json.dumps(asdict(cfg), indent=2), encoding="utf-8")
