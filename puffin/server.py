"""FastAPI backend server for Puffin Photo Scanner."""

from __future__ import annotations

import asyncio
import io
import os
import signal
import subprocess
import sys
import time
import zipfile
from dataclasses import asdict
from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from puffin import __version__
from puffin.airscan import discover_escl_scanners, scan_escl_platen
from puffin.config import AppConfig, load_config, save_config
from puffin.db import find_similar_scan, get_scan, init_db, query_scans, sync_existing_library, upsert_scan
from puffin.gemini_restore import describe_photo_with_gemini, restore_photo_with_gemini
from puffin.processor import (
    EditParams,
    check_date_consistency,
    compute_dhash,
    parse_natural_date,
    process_image,
    render_jpeg_bytes,
    split_flatbed_scan,
)
from puffin.scanner import (
    STAGING_DIR,
    ScanQueue,
    detect_plustek_z300,
    generate_simulated_scan,
)
from puffin.storage import (
    list_boxes,
    list_dividers,
    re_render_existing_live,
    sanitize_segment,
    save_scan_pair,
)
from puffin.updater import apply_update, check_for_updates

STATIC_DIR = Path(__file__).resolve().parent / "static"

app = FastAPI(title="Puffin Photo Scanner", version=__version__)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

config: AppConfig = load_config()
queue = ScanQueue()
_sim_counter = 0
_airscan_lock: Optional[asyncio.Lock] = None
_usb_lock: Optional[asyncio.Lock] = None


def _get_airscan_lock() -> asyncio.Lock:
    global _airscan_lock
    if _airscan_lock is None:
        _airscan_lock = asyncio.Lock()
    return _airscan_lock


def _get_usb_lock() -> asyncio.Lock:
    global _usb_lock
    if _usb_lock is None:
        _usb_lock = asyncio.Lock()
    return _usb_lock
_usb_cache = {"ts": 0.0, "data": {"connected": False, "model": None, "mode": "Hot-Folder + AirScan"}}


class ConfigUpdate(BaseModel):
    photo_root_dir: Optional[str] = None
    hot_folder_dir: Optional[str] = None
    hot_folder_enabled: Optional[bool] = None
    gemini_api_key: Optional[str] = None
    onboarded: Optional[bool] = None
    auto_crop: Optional[bool] = None
    auto_deskew: Optional[bool] = None
    auto_rotate: Optional[bool] = None
    auto_color: Optional[bool] = None
    auto_redeye: Optional[bool] = None
    auto_describe: Optional[bool] = None
    auto_feed_usb: Optional[bool] = None
    auto_save_usb: Optional[bool] = None
    dpi: Optional[int] = None
    mom_mode: Optional[bool] = None
    box_name: Optional[str] = None
    divider_name: Optional[str] = None
    default_date: Optional[str] = None
    fuzzy_date_label: Optional[str] = None
    default_location: Optional[str] = None
    default_keywords: Optional[str] = None


class ItemUpdate(BaseModel):
    auto_crop: Optional[bool] = None
    auto_deskew: Optional[bool] = None
    auto_rotate: Optional[bool] = None
    auto_color: Optional[bool] = None
    auto_redeye: Optional[bool] = None
    rotation_deg: Optional[int] = None
    box_name: Optional[str] = None
    divider_name: Optional[str] = None
    date_taken: Optional[str] = None
    fuzzy_date: Optional[str] = None
    description: Optional[str] = None
    location: Optional[str] = None
    keywords: Optional[str] = None
    smart_note: Optional[str] = None
    crop_rect: Optional[List[float]] = None
    clear_crop_rect: Optional[bool] = None
    clear_restored: Optional[bool] = None
    fine_angle: Optional[float] = None
    exposure: Optional[float] = None
    contrast: Optional[float] = None
    warmth: Optional[float] = None
    saturation: Optional[float] = None


class NetworkScanRequest(BaseModel):
    base_url: str
    dpi: Optional[int] = None
    split_bed: bool = True


class UsbScanRequest(BaseModel):
    dpi: Optional[int] = None
    wait_sec: float = 15.0


class OpenFolderRequest(BaseModel):
    target: str = "scanned"  # "root" | "scanned" | "negatives" | "box" | "neg_box"
    box_name: Optional[str] = None
    divider_name: Optional[str] = None


async def _hot_folder_loop() -> None:
    while True:
        try:
            if config.hot_folder_enabled:
                defaults = EditParams(
                    auto_crop=config.processing.auto_crop,
                    auto_deskew=config.processing.auto_deskew,
                    auto_color=config.processing.auto_color,
                    crop_margin_px=config.processing.crop_margin_px,
                    dpi=config.processing.dpi,
                )
                added = queue.poll_hot_folder(
                    hot_folder=Path(config.hot_folder_dir),
                    box_name=config.session.box_name,
                    divider_name=config.session.divider_name,
                    date_taken=config.session.default_date,
                    fuzzy_date=config.session.fuzzy_date_label,
                    defaults=defaults,
                    location=config.session.default_location,
                    keywords=config.session.default_keywords,
                )
                if config.processing.auto_describe and config.gemini_api_key.strip():
                    for it in added:
                        asyncio.create_task(_auto_describe_item(it.id))
        except Exception:
            pass
        await asyncio.sleep(1.2)


async def _usb_auto_feed_loop() -> None:
    """Poll Z300 paper sensor when Auto-Feed is enabled and scan automatically on insert."""
    while True:
        try:
            if config.processing.auto_feed_usb:
                lock = _get_usb_lock()
                if not lock.locked():
                    from puffin.z300_usb import check_z300_paper, scan_z300_usb
                    has_paper = await asyncio.to_thread(check_z300_paper)
                    if has_paper and not lock.locked():
                        async with lock:
                            raw_path = await asyncio.to_thread(
                                scan_z300_usb,
                                STAGING_DIR,
                                config.processing.dpi,
                                1.0,
                            )
                        item = queue.add_file(
                            file_path=raw_path,
                            box_name=config.session.box_name,
                            divider_name=config.session.divider_name,
                            date_taken=config.session.default_date,
                            fuzzy_date=config.session.fuzzy_date_label,
                            defaults=_current_defaults(),
                            location=config.session.default_location,
                            keywords=config.session.default_keywords,
                            source_kind="usb",
                            move_file=True,
                        )
                        if config.processing.auto_save_usb:
                            # Beta Auto-Save: immediately process & save to disk + history DB
                            root = Path(config.photo_root_dir)
                            live_path, neg_path = save_scan_pair(
                                raw_source=Path(item.source_path),
                                photo_root=root,
                                box_name=item.box_name,
                                divider_name=item.divider_name,
                                params=item.params,
                                date_taken=item.date_taken,
                                description=item.description,
                                fuzzy_date=item.fuzzy_date,
                                location=item.location,
                                keywords=item.keywords,
                            )
                            from PIL import Image
                            dhash_val = compute_dhash(Image.open(live_path))
                            upsert_scan(
                                live_path=live_path,
                                neg_path=neg_path,
                                box_name=item.box_name,
                                divider_name=item.divider_name,
                                date_taken=item.date_taken,
                                fuzzy_date=item.fuzzy_date,
                                location=item.location,
                                keywords=item.keywords,
                                description=item.description,
                                params=item.params,
                                dhash=dhash_val,
                            )
                            queue.remove(item.id)
                        elif config.processing.auto_describe and config.gemini_api_key.strip():
                            asyncio.create_task(_auto_describe_item(item.id))
                        await asyncio.sleep(1.0)
        except Exception:
            await asyncio.sleep(1.5)
        await asyncio.sleep(0.45)


@app.on_event("startup")
async def on_startup() -> None:
    init_db()
    sync_existing_library(Path(config.photo_root_dir))
    asyncio.create_task(_hot_folder_loop())
    asyncio.create_task(_usb_auto_feed_loop())


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(
        str(STATIC_DIR / "index.html"),
        headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
    )


def _check_queue_duplicate(item) -> None:
    if item.replacing_live_path:
        item.duplicate_of = None
        return
    try:
        if not item.dhash:
            img = process_image(Path(item.source_path), item.params)
            item.dhash = compute_dhash(img)
        item.duplicate_of = find_similar_scan(item.dhash)
    except Exception:
        item.duplicate_of = None


def _serialize_item(item) -> dict:
    if not item.dhash and not item.replacing_live_path:
        _check_queue_duplicate(item)
    return {
        "id": item.id,
        "original_name": item.original_name,
        "created_at": item.created_at,
        "box_name": item.box_name,
        "divider_name": item.divider_name,
        "date_taken": item.date_taken,
        "fuzzy_date": item.fuzzy_date,
        "description": item.description,
        "location": item.location,
        "keywords": item.keywords,
        "params": asdict(item.params),
        "has_restored": bool(item.restored_path and Path(item.restored_path).exists()),
        "duplicate_of": item.duplicate_of,
        "source_kind": item.source_kind,
        "date_check": check_date_consistency(item.date_taken, item.fuzzy_date, item.description),
    }


@app.get("/api/state")
async def get_state() -> dict:
    root = Path(config.photo_root_dir)
    cfg_dict = asdict(config)
    # Mask API key in general state payload
    has_key = bool(config.gemini_api_key.strip())
    cfg_dict["gemini_api_key"] = "••••" + config.gemini_api_key[-4:] if has_key else ""
    cfg_dict["has_gemini_key"] = has_key

    now = time.time()
    if now - _usb_cache["ts"] > 10.0:
        _usb_cache["data"] = detect_plustek_z300()
        _usb_cache["ts"] = now

    return {
        "version": __version__,
        "config": cfg_dict,
        "scanner": _usb_cache["data"],
        "queue": [_serialize_item(i) for i in queue.list_items()],
        "history": query_scans(limit=120),
        "boxes": list_boxes(root),
        "dividers": list_dividers(root, config.session.box_name),
    }


@app.post("/api/config")
async def update_config(body: ConfigUpdate) -> dict:
    if body.photo_root_dir is not None:
        config.photo_root_dir = body.photo_root_dir
    if body.hot_folder_dir is not None:
        config.hot_folder_dir = body.hot_folder_dir
    if body.hot_folder_enabled is not None:
        config.hot_folder_enabled = body.hot_folder_enabled
    if body.gemini_api_key is not None and not body.gemini_api_key.startswith("••••"):
        config.gemini_api_key = body.gemini_api_key.strip()
    if body.onboarded is not None:
        config.onboarded = body.onboarded

    if body.auto_crop is not None:
        config.processing.auto_crop = body.auto_crop
    if body.auto_deskew is not None:
        config.processing.auto_deskew = body.auto_deskew
    if body.auto_rotate is not None:
        config.processing.auto_rotate = body.auto_rotate
    if body.auto_color is not None:
        config.processing.auto_color = body.auto_color
    if body.auto_redeye is not None:
        config.processing.auto_redeye = body.auto_redeye
    if body.auto_describe is not None:
        config.processing.auto_describe = body.auto_describe
    if body.auto_feed_usb is not None:
        config.processing.auto_feed_usb = body.auto_feed_usb
    if body.auto_save_usb is not None:
        config.processing.auto_save_usb = body.auto_save_usb
    if body.dpi is not None:
        config.processing.dpi = body.dpi
    if body.mom_mode is not None:
        config.processing.mom_mode = body.mom_mode

    if body.box_name is not None:
        config.session.box_name = body.box_name
    if body.divider_name is not None:
        config.session.divider_name = body.divider_name
    if body.default_date is not None:
        config.session.default_date = body.default_date
    if body.fuzzy_date_label is not None:
        config.session.fuzzy_date_label = body.fuzzy_date_label
    if body.default_location is not None:
        config.session.default_location = body.default_location
    if body.default_keywords is not None:
        config.session.default_keywords = body.default_keywords

    config.ensure_directories()
    save_config(config)
    return await get_state()


def _current_defaults() -> EditParams:
    return EditParams(
        auto_crop=config.processing.auto_crop,
        auto_deskew=config.processing.auto_deskew,
        auto_rotate=config.processing.auto_rotate,
        auto_color=config.processing.auto_color,
        auto_redeye=config.processing.auto_redeye,
        crop_margin_px=config.processing.crop_margin_px,
        dpi=config.processing.dpi,
    )


async def _auto_describe_item(item_id: str) -> None:
    item = queue.get(item_id)
    if not item or not config.gemini_api_key.strip():
        return
    try:
        base_img = process_image(Path(item.source_path), item.params)
        hint = f"{item.box_name} {item.divider_name} {item.location}".strip()
        res = await describe_photo_with_gemini(
            pil_img=base_img,
            api_key=config.gemini_api_key,
            model=config.gemini_vision_model,
            context_hint=hint,
        )
        if res["description"] and not item.description:
            item.description = res["description"]
        if res["location"]:
            item.location = res["location"] if not item.location else f"{res['location']} ({item.location})"
        if res["keywords"]:
            existing = [k.strip() for k in item.keywords.split(",") if k.strip()]
            new_kws = [k.strip() for k in res["keywords"].split(",") if k.strip()]
            merged = list(dict.fromkeys(existing + new_kws))
            item.keywords = ", ".join(merged)
    except Exception:
        pass


@app.get("/api/scanners/network")
async def list_network_scanners() -> dict:
    scanners = await discover_escl_scanners()
    return {"scanners": scanners}


@app.post("/api/scan/network")
async def scan_from_network(body: NetworkScanRequest) -> dict:
    lock = _get_airscan_lock()
    if lock.locked():
        raise HTTPException(status_code=429, detail="A scan is already in progress. Please wait.")
    dpi = body.dpi or config.processing.dpi
    async with lock:
        try:
            raw_path = await scan_escl_platen(
                base_url=body.base_url,
                staging_dir=STAGING_DIR,
                dpi=dpi,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    parts = split_flatbed_scan(raw_path, STAGING_DIR) if body.split_bed else [raw_path]
    if len(parts) > 1 and raw_path.exists():
        raw_path.unlink(missing_ok=True)

    added = []
    for p in parts:
        item = queue.add_file(
            file_path=p,
            box_name=config.session.box_name,
            divider_name=config.session.divider_name,
            date_taken=config.session.default_date,
            fuzzy_date=config.session.fuzzy_date_label,
            defaults=_current_defaults(),
            location=config.session.default_location,
            keywords=config.session.default_keywords,
            source_kind="airscan",
            move_file=True,
        )
        if config.processing.auto_describe and config.gemini_api_key.strip():
            asyncio.create_task(_auto_describe_item(item.id))
        added.append(_serialize_item(item))
    return {"added": added}


@app.post("/api/scan/usb")
async def scan_from_usb(body: UsbScanRequest) -> dict:
    lock = _get_usb_lock()
    if lock.locked():
        raise HTTPException(status_code=429, detail="A USB scan is already in progress.")
    dpi = body.dpi or config.processing.dpi
    async with lock:
        try:
            from puffin.z300_usb import scan_z300_usb
            raw_path = await asyncio.to_thread(
                scan_z300_usb,
                STAGING_DIR,
                dpi,
                body.wait_sec,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    item = queue.add_file(
        file_path=raw_path,
        box_name=config.session.box_name,
        divider_name=config.session.divider_name,
        date_taken=config.session.default_date,
        fuzzy_date=config.session.fuzzy_date_label,
        defaults=_current_defaults(),
        location=config.session.default_location,
        keywords=config.session.default_keywords,
        source_kind="usb",
        move_file=True,
    )
    if config.processing.auto_describe and config.gemini_api_key.strip():
        asyncio.create_task(_auto_describe_item(item.id))
    return {"item": _serialize_item(item)}


@app.post("/api/scan/simulate")
async def simulate_scan() -> dict:
    global _sim_counter
    sim_path = generate_simulated_scan(_sim_counter)
    _sim_counter += 1
    item = queue.add_file(
        file_path=sim_path,
        box_name=config.session.box_name,
        divider_name=config.session.divider_name,
        date_taken=config.session.default_date,
        fuzzy_date=config.session.fuzzy_date_label,
        defaults=_current_defaults(),
        location=config.session.default_location,
        keywords=config.session.default_keywords,
        source_kind="simulator",
        move_file=True,
    )
    if config.processing.auto_describe and config.gemini_api_key.strip():
        asyncio.create_task(_auto_describe_item(item.id))
    return {"item": _serialize_item(item)}


@app.post("/api/scan/upload")
async def upload_scans(files: List[UploadFile] = File(...)) -> dict:
    added = []
    for f in files:
        tmp = STAGING_DIR / f"upload_{f.filename}"
        tmp.write_bytes(await f.read())
        item = queue.add_file(
            file_path=tmp,
            box_name=config.session.box_name,
            divider_name=config.session.divider_name,
            date_taken=config.session.default_date,
            fuzzy_date=config.session.fuzzy_date_label,
            defaults=_current_defaults(),
            location=config.session.default_location,
            keywords=config.session.default_keywords,
            source_kind="upload",
            move_file=True,
        )
        if config.processing.auto_describe and config.gemini_api_key.strip():
            asyncio.create_task(_auto_describe_item(item.id))
        added.append(_serialize_item(item))
    return {"added": added}


@app.get("/api/queue/{item_id}/preview")
async def preview_item(
    item_id: str,
    raw: bool = False,
    use_restored: bool = True,
    ignore_crop_rect: bool = False,
) -> Response:
    item = queue.get(item_id)
    if not item:
        raise HTTPException(status_code=404, detail="Queue item not found")

    src = Path(item.source_path)
    if raw:
        from PIL import Image
        img = Image.open(src).convert("RGB")
        data = render_jpeg_bytes(img, quality=88)
        return Response(content=data, media_type="image/jpeg")

    if use_restored and item.restored_path and Path(item.restored_path).exists():
        from PIL import Image
        img = Image.open(item.restored_path).convert("RGB")
        data = render_jpeg_bytes(img, quality=90)
        return Response(content=data, media_type="image/jpeg")

    params = item.params
    if ignore_crop_rect:
        params = EditParams(
            auto_crop=False,
            auto_deskew=params.auto_deskew,
            auto_rotate=params.auto_rotate,
            auto_color=params.auto_color,
            rotation_deg=params.rotation_deg,
            crop_margin_px=params.crop_margin_px,
            dpi=params.dpi,
            crop_rect=None,
            fine_angle=params.fine_angle,
            exposure=params.exposure,
            contrast=params.contrast,
            warmth=params.warmth,
            saturation=params.saturation,
        )
    img = process_image(src, params)
    data = render_jpeg_bytes(img, quality=90)
    return Response(content=data, media_type="image/jpeg")


@app.post("/api/queue/{item_id}/params")
async def update_item_params(item_id: str, body: ItemUpdate) -> dict:
    item = queue.get(item_id)
    if not item:
        raise HTTPException(status_code=404, detail="Queue item not found")

    if body.auto_crop is not None:
        item.params.auto_crop = body.auto_crop
    if body.auto_deskew is not None:
        item.params.auto_deskew = body.auto_deskew
    if body.auto_rotate is not None:
        item.params.auto_rotate = body.auto_rotate
    if body.auto_color is not None:
        item.params.auto_color = body.auto_color
    if body.auto_redeye is not None:
        item.params.auto_redeye = body.auto_redeye
    if body.rotation_deg is not None:
        item.params.rotation_deg = body.rotation_deg % 360
    if body.box_name is not None:
        item.box_name = body.box_name
    if body.divider_name is not None:
        item.divider_name = body.divider_name
    if body.smart_note is not None:
        item.description = body.smart_note
        parsed = parse_natural_date(body.smart_note)
        if parsed:
            item.date_taken = parsed
            item.fuzzy_date = body.smart_note
    if body.date_taken is not None:
        item.date_taken = body.date_taken
    if body.fuzzy_date is not None:
        item.fuzzy_date = body.fuzzy_date
    if body.description is not None:
        item.description = body.description
    if body.location is not None:
        item.location = body.location
    if body.keywords is not None:
        item.keywords = body.keywords
    if body.clear_crop_rect:
        item.params.crop_rect = None
    elif body.crop_rect is not None and len(body.crop_rect) == 4:
        item.params.crop_rect = body.crop_rect
    if body.clear_restored:
        item.restored_path = None
    if body.fine_angle is not None:
        item.params.fine_angle = float(body.fine_angle)
    if body.exposure is not None:
        item.params.exposure = float(body.exposure)
    if body.contrast is not None:
        item.params.contrast = float(body.contrast)
    if body.warmth is not None:
        item.params.warmth = float(body.warmth)
    if body.saturation is not None:
        item.params.saturation = float(body.saturation)

    return {"item": _serialize_item(item)}


@app.post("/api/queue/{item_id}/describe")
async def ai_describe_item(item_id: str) -> dict:
    item = queue.get(item_id)
    if not item:
        raise HTTPException(status_code=404, detail="Queue item not found")
    try:
        base_img = process_image(Path(item.source_path), item.params)
        hint = f"{item.box_name} {item.divider_name} {item.location}".strip()
        res = await describe_photo_with_gemini(
            pil_img=base_img,
            api_key=config.gemini_api_key,
            model=config.gemini_vision_model,
            context_hint=hint,
        )
        if res["description"]:
            item.description = res["description"]
        if res["location"]:
            item.location = res["location"]
        if res["keywords"]:
            existing = [k.strip() for k in item.keywords.split(",") if k.strip()]
            new_kws = [k.strip() for k in res["keywords"].split(",") if k.strip()]
            item.keywords = ", ".join(list(dict.fromkeys(existing + new_kws)))
        return {"ok": True, "item": _serialize_item(item)}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/queue/apply-context")
async def apply_context_to_queue() -> dict:
    """Update all pending queue items to match the current Box, Divider, and Default Date."""
    for item in queue.list_items():
        item.box_name = config.session.box_name
        item.divider_name = config.session.divider_name
        if config.session.default_date:
            item.date_taken = config.session.default_date
        if config.session.fuzzy_date_label:
            item.fuzzy_date = config.session.fuzzy_date_label
        if config.session.default_location:
            item.location = config.session.default_location
        if config.session.default_keywords:
            item.keywords = config.session.default_keywords
    return await get_state()


@app.post("/api/queue/{item_id}/restore")
async def ai_restore_item(item_id: str) -> dict:
    item = queue.get(item_id)
    if not item:
        raise HTTPException(status_code=404, detail="Queue item not found")

    try:
        base_img = process_image(Path(item.source_path), item.params)
        out_path = STAGING_DIR / f"{item.id}_restored.png"
        await restore_photo_with_gemini(
            pil_img=base_img,
            api_key=config.gemini_api_key,
            model=config.gemini_model,
            output_path=out_path,
        )
        item.restored_path = str(out_path)
        return {"ok": True, "item": _serialize_item(item)}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/queue/{item_id}/accept")
async def accept_item(item_id: str) -> dict:
    item = queue.get(item_id)
    if not item:
        raise HTTPException(status_code=404, detail="Queue item not found")

    root = Path(config.photo_root_dir)
    restored = Path(item.restored_path) if item.restored_path else None

    if item.replacing_live_path and item.existing_neg_path:
        live_path = Path(item.replacing_live_path)
        neg_path = Path(item.existing_neg_path)
        re_render_existing_live(
            neg_source=neg_path,
            live_target=live_path,
            params=item.params,
            date_taken=item.date_taken,
            description=item.description,
            fuzzy_date=item.fuzzy_date,
            location=item.location,
            keywords=item.keywords,
            restored_override_path=restored,
        )
    else:
        live_path, neg_path = save_scan_pair(
            raw_source=Path(item.source_path),
            photo_root=root,
            box_name=item.box_name,
            divider_name=item.divider_name,
            params=item.params,
            date_taken=item.date_taken,
            description=item.description,
            fuzzy_date=item.fuzzy_date,
            location=item.location,
            keywords=item.keywords,
            restored_override_path=restored,
        )

    from PIL import Image
    dhash_val = compute_dhash(Image.open(live_path))
    upsert_scan(
        live_path=live_path,
        neg_path=neg_path,
        box_name=item.box_name,
        divider_name=item.divider_name,
        date_taken=item.date_taken,
        fuzzy_date=item.fuzzy_date,
        location=item.location,
        keywords=item.keywords,
        description=item.description,
        params=item.params,
        dhash=dhash_val,
    )
    queue.remove(item_id)
    return {
        "ok": True,
        "live_path": str(live_path),
        "negative_path": str(neg_path),
    }


@app.get("/api/history")
async def list_history(search: str = "", box: str = "", limit: int = 200) -> dict:
    return {"history": query_scans(search=search, box=box, limit=limit)}


@app.get("/api/history/{hist_id}/image")
async def history_image(hist_id: str) -> Response:
    entry = get_scan(hist_id)
    if entry:
        p = Path(entry["live_path"])
        if p.exists():
            return Response(content=p.read_bytes(), media_type="image/jpeg")
    raise HTTPException(status_code=404, detail="History item not found")


@app.post("/api/history/{hist_id}/reedit")
async def history_reedit(hist_id: str) -> dict:
    entry = get_scan(hist_id)
    if not entry:
        raise HTTPException(status_code=404, detail="History item not found")

    neg = Path(entry.get("neg_path", ""))
    src = neg if neg.exists() else Path(entry["live_path"])
    p_raw = entry.get("params", {})
    params = EditParams(
        auto_crop=bool(p_raw.get("auto_crop", True)),
        auto_deskew=bool(p_raw.get("auto_deskew", True)),
        auto_rotate=bool(p_raw.get("auto_rotate", True)),
        auto_color=bool(p_raw.get("auto_color", True)),
        rotation_deg=int(p_raw.get("rotation_deg", 0)),
        crop_margin_px=int(p_raw.get("crop_margin_px", 6)),
        dpi=int(p_raw.get("dpi", 300)),
        crop_rect=p_raw.get("crop_rect"),
        fine_angle=float(p_raw.get("fine_angle", 0.0)),
        exposure=float(p_raw.get("exposure", 0.0)),
        contrast=float(p_raw.get("contrast", 0.0)),
        warmth=float(p_raw.get("warmth", 0.0)),
        saturation=float(p_raw.get("saturation", 0.0)),
    )
    item = queue.add_file(
        file_path=src,
        box_name=entry.get("box_name", config.session.box_name),
        divider_name=entry.get("divider_name", ""),
        date_taken=entry.get("date_taken", ""),
        fuzzy_date=entry.get("fuzzy_date", ""),
        defaults=params,
        location=entry.get("location", ""),
        keywords=entry.get("keywords", ""),
        source_kind="history",
        move_file=False,
    )
    item.params.rotation_deg = params.rotation_deg
    item.description = entry.get("description", "")
    item.replacing_live_path = entry["live_path"]
    item.existing_neg_path = str(neg) if neg.exists() else None
    return {"item": _serialize_item(item)}


@app.delete("/api/queue/{item_id}")
async def discard_item(item_id: str) -> dict:
    queue.remove(item_id, soft=True)
    return {"ok": True}


@app.post("/api/queue/{item_id}/restore-discarded")
async def restore_discarded_item(item_id: str) -> dict:
    item = queue.restore_from_trash(item_id)
    if not item:
        raise HTTPException(status_code=404, detail="Discarded item not found")
    return {"item": _serialize_item(item)}


@app.get("/api/updates/check")
async def api_check_updates() -> dict:
    return check_for_updates()


@app.get("/api/export-box")
async def export_box_zip(box: str = "") -> Response:
    """Bundle Scanned Photos (or a specific Box) into a downloadable .zip archive."""
    root = Path(config.photo_root_dir) / "Scanned Photos"
    if box.strip():
        target = root / sanitize_segment(box, "Default Box")
        zip_name = f"{sanitize_segment(box, 'Puffin_Box')}.zip"
    else:
        target = root
        zip_name = "Puffin_Scanned_Photos.zip"

    if not target.exists():
        raise HTTPException(status_code=404, detail="Selected box folder does not exist yet.")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(target.rglob("*")):
            if file_path.is_file() and not file_path.name.startswith("."):
                zf.write(file_path, arcname=str(file_path.relative_to(root)))

    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{zip_name}"'},
    )


@app.post("/api/open-folder")
async def open_output_folder(body: OpenFolderRequest) -> dict:
    root = Path(config.photo_root_dir)
    box = sanitize_segment(body.box_name or config.session.box_name, "Default Box")
    div = sanitize_segment(body.divider_name or config.session.divider_name, "")

    if body.target == "root":
        target = root
    elif body.target == "negatives":
        target = root / "Negatives"
    elif body.target == "box":
        target = root / "Scanned Photos" / box
        if div and (target / div).exists():
            target = target / div
    elif body.target == "neg_box":
        target = root / "Negatives" / box
        if div and (target / div).exists():
            target = target / div
    else:
        target = root / "Scanned Photos"

    target.mkdir(parents=True, exist_ok=True)
    if sys.platform == "win32":
        os.startfile(str(target))  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(target)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        subprocess.Popen(["xdg-open", str(target)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return {"ok": True, "path": str(target)}


@app.post("/api/updates/apply")
async def api_apply_update() -> dict:
    res = apply_update()
    if res.get("ok"):
        asyncio.get_event_loop().call_later(0.8, lambda: os.kill(os.getpid(), signal.SIGTERM))
    return res
