"""End-to-end verification for Puffin Photo Scanner."""

import sys
import tempfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

import piexif
from fastapi.testclient import TestClient

from puffin.processor import (
    EditParams,
    check_date_consistency,
    compute_dhash,
    dhash_distance,
    parse_natural_date,
    process_image,
    split_flatbed_scan,
)
from puffin.scanner import generate_simulated_scan
from puffin.server import app
from puffin.storage import save_scan_pair


def test_processor_and_storage() -> None:
    sim_path = generate_simulated_scan(0)
    try:
        params = EditParams(auto_crop=True, auto_deskew=True, auto_color=True, dpi=300)
        edited = process_image(sim_path, params)
        assert edited.width < 1200 and edited.height < 850, f"Unexpected size: {edited.size}"

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            live_path, neg_path = save_scan_pair(
                raw_source=sim_path,
                photo_root=root,
                box_name="1990 - Box 1",
                divider_name="07 - July",
                params=params,
                date_taken="1990-07",
                fuzzy_date="July 1990",
                description="Beach trip",
                location="Germany",
                keywords="castle, travel",
            )
            assert live_path.exists()
            assert neg_path.exists()
            assert "Scanned Photos/1990 - Box 1/07 - July" in live_path.as_posix()
            assert "Negatives/1990 - Box 1/07 - July" in neg_path.as_posix()

            exif_data = piexif.load(str(live_path))
            assert exif_data["Exif"][piexif.ExifIFD.DateTimeOriginal] == b"1990:07:01 12:00:00"
            desc = exif_data["0th"][piexif.ImageIFD.ImageDescription].decode("utf-8")
            assert "July 1990" in desc and "Beach trip" in desc and "Germany" in desc
    finally:
        sim_path.unlink(missing_ok=True)


def test_api_flow() -> None:
    client = TestClient(app)
    r = client.get("/")
    assert r.status_code == 200
    assert "Puffin" in r.text

    r_state = client.get("/api/state")
    assert r_state.status_code == 200
    assert "scanner" in r_state.json()

    r_sim = client.post("/api/scan/simulate")
    assert r_sim.status_code == 200
    item_id = r_sim.json()["item"]["id"]

    r_prev = client.get(f"/api/queue/{item_id}/preview")
    assert r_prev.status_code == 200
    assert r_prev.headers["content-type"] == "image/jpeg"

    assert parse_natural_date("March 1990 - Beach trip") == "1990-03"
    assert parse_natural_date("July 4, 1992") == "1992-07-04"
    assert parse_natural_date("Summer '89") == "1989-07"
    assert parse_natural_date("Jean, Alan, and Heather Breckenridge in summer of 1990") == "1990-07"

    # Multi-photo flatbed split test
    import cv2, numpy as np
    with tempfile.TemporaryDirectory() as tmp:
        bed = np.full((1000, 1400, 3), (240, 240, 240), dtype=np.uint8)
        bed[100:450, 100:600] = (60, 120, 180)
        bed[520:900, 750:1280] = (180, 90, 60)
        bed_path = Path(tmp) / "bed.png"
        cv2.imwrite(str(bed_path), bed)
        parts = split_flatbed_scan(bed_path, Path(tmp) / "parts")
        assert len(parts) == 2, f"Expected 2 split photos, got {len(parts)}"

        # Small 4x6 photo in corner of large 14-inch white flatbed (like Canon MF650C)
        legal_bed = np.full((2100, 1400, 3), (252, 252, 252), dtype=np.uint8)
        legal_bed[0:620, 950:1400] = (140, 165, 190)
        legal_path = Path(tmp) / "legal_bed.png"
        cv2.imwrite(str(legal_path), legal_bed)
        cropped = process_image(legal_path, EditParams(auto_crop=True, auto_deskew=True, auto_color=True))
        assert cropped.width < 600 and cropped.height < 800, f"Corner photo not cropped: {cropped.size}"

    dc = check_date_consistency("1990", "", "Jean, Alan, and Heather Breckenridge in summer of 1990")
    assert dc["status"] == "suggestion" and dc["suggested_date"] == "1990-07"

    r_ctx = client.post("/api/queue/apply-context")
    assert r_ctx.status_code == 200

    r_note = client.post(
        f"/api/queue/{item_id}/params",
        json={"smart_note": "March 1990 - Grandma's house"},
    )
    assert r_note.status_code == 200
    assert r_note.json()["item"]["date_taken"] == "1990-03"
    assert r_note.json()["item"]["description"] == "March 1990 - Grandma's house"

    r_hist = client.get("/api/history")
    assert r_hist.status_code == 200
    assert "history" in r_hist.json()

    # Duplicate hash + Red-Eye test
    from PIL import Image
    h1 = compute_dhash(Image.new("RGB", (64, 64), (100, 140, 180)))
    h2 = compute_dhash(Image.new("RGB", (64, 64), (100, 140, 180)))
    assert dhash_distance(h1, h2) == 0

    r_redeye = client.post(f"/api/queue/{item_id}/params", json={"auto_redeye": True})
    assert r_redeye.status_code == 200 and r_redeye.json()["item"]["params"]["auto_redeye"] is True

    r_manual = client.post(
        f"/api/queue/{item_id}/params",
        json={
            "fine_angle": 2.5,
            "exposure": 10,
            "contrast": 15,
            "warmth": -10,
            "saturation": 12,
            "crop_rect": [0.1, 0.1, 0.9, 0.9],
        },
    )
    assert r_manual.status_code == 200
    p = r_manual.json()["item"]["params"]
    assert p["fine_angle"] == 2.5 and p["exposure"] == 10 and p["crop_rect"] == [0.1, 0.1, 0.9, 0.9]
    assert client.get(f"/api/queue/{item_id}/preview").status_code == 200

    r_del = client.delete(f"/api/queue/{item_id}")
    assert r_del.status_code == 200

    r_undel = client.post(f"/api/queue/{item_id}/restore-discarded")
    assert r_undel.status_code == 200
    assert r_undel.json()["item"]["id"] == item_id

    r_del2 = client.delete(f"/api/queue/{item_id}")
    assert r_del2.status_code == 200


if __name__ == "__main__":
    test_processor_and_storage()
    test_api_flow()
    print("ALL PUFFIN TESTS PASSED!")
