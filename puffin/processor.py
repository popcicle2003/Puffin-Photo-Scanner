"""Non-destructive image processing pipeline for OPUS."""

from __future__ import annotations

import io
import re
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

import cv2
import numpy as np
import piexif
from PIL import Image


@dataclass
class EditParams:
    auto_crop: bool = True
    auto_deskew: bool = True
    auto_rotate: bool = True
    auto_color: bool = True
    auto_redeye: bool = False
    rotation_deg: int = 0  # 0, 90, 180, 270 clockwise
    crop_margin_px: int = 6
    dpi: int = 300
    # Manual non-destructive adjustments
    crop_rect: Optional[List[float]] = None  # [x1, y1, x2, y2] in 0..1
    fine_angle: float = 0.0
    exposure: float = 0.0
    contrast: float = 0.0
    warmth: float = 0.0
    saturation: float = 0.0


def _estimate_border_color(bgr: np.ndarray) -> Tuple[np.ndarray, float]:
    """Sample a thin border strip around the image to estimate scanner bed color."""
    h, w = bgr.shape[:2]
    strip = max(4, min(16, min(h, w) // 40))
    samples = np.concatenate(
        [
            bgr[:strip, :].reshape(-1, 3),
            bgr[-strip:, :].reshape(-1, 3),
            bgr[:, :strip].reshape(-1, 3),
            bgr[:, -strip:].reshape(-1, 3),
        ],
        axis=0,
    )
    median_color = np.median(samples, axis=0)
    spread = float(np.mean(np.std(samples, axis=0)))
    return median_color, spread


def _build_foreground_mask(small: np.ndarray) -> np.ndarray:
    """Build a binary mask separating photo(s) from the uniform scanner bed."""
    lab = cv2.cvtColor(small, cv2.COLOR_BGR2LAB).astype(np.float32)
    bg_bgr, spread = _estimate_border_color(small)
    bg_lab = cv2.cvtColor(bg_bgr.reshape(1, 1, 3).astype(np.uint8), cv2.COLOR_BGR2LAB).astype(np.float32)[0, 0]

    # Color distance from estimated scanner bed
    dist = np.linalg.norm(lab - bg_lab, axis=2)
    # Tighter threshold when bed is uniform white/black so bright skies aren't lost
    thresh_val = max(10.0, min(32.0, spread * 1.8 + 9.0))
    mask = (dist > thresh_val).astype(np.uint8) * 255

    # Clean up dust/speckles and close small gaps near bright photo edges
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (7, 7))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel, iterations=2)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel, iterations=1)
    return mask


def _find_photo_contour(bgr: np.ndarray) -> Optional[np.ndarray]:
    """Find the largest contour representing the scanned photo on the scanner bed."""
    h, w = bgr.shape[:2]
    total_area = float(h * w)
    if total_area < 1000:
        return None

    scale = min(1.0, 900.0 / max(h, w))
    small = cv2.resize(bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    mask = _build_foreground_mask(small)

    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None

    largest = max(contours, key=cv2.contourArea)
    area_ratio = cv2.contourArea(largest) / float(small.shape[0] * small.shape[1])

    # Allow smaller prints (e.g. 3.5x5 or 4x6 on an 8.5x14 legal flatbed) down to 4%
    if area_ratio < 0.04 or area_ratio > 0.985:
        return None

    return (largest.astype(np.float32) / scale).astype(np.int32)


def split_flatbed_scan(source_path: Path, out_dir: Path, margin_px: int = 16) -> List[Path]:
    """Detect multiple separated photos on a flatbed scan and save each as its own image."""
    bgr = cv2.imread(str(source_path), cv2.IMREAD_COLOR)
    if bgr is None:
        return [source_path]

    h, w = bgr.shape[:2]
    scale = min(1.0, 1000.0 / max(h, w))
    small = cv2.resize(bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    mask = _build_foreground_mask(small)

    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    small_area = float(small.shape[0] * small.shape[1])
    valid = [c for c in contours if 0.04 < (cv2.contourArea(c) / small_area) < 0.92]

    if len(valid) <= 1:
        return [source_path]

    out_dir.mkdir(parents=True, exist_ok=True)
    # Sort top-to-bottom, left-to-right
    boxes = []
    for c in valid:
        x, y, cw, ch = cv2.boundingRect((c.astype(np.float32) / scale).astype(np.int32))
        x1 = max(0, x - margin_px)
        y1 = max(0, y - margin_px)
        x2 = min(w, x + cw + margin_px)
        y2 = min(h, y + ch + margin_px)
        boxes.append((y1 // 100, x1, x1, y1, x2, y2))

    boxes.sort()
    results: List[Path] = []
    for idx, (_, _, x1, y1, x2, y2) in enumerate(boxes):
        crop = bgr[y1:y2, x1:x2]
        part_path = out_dir / f"{source_path.stem}_part{idx + 1}.png"
        cv2.imwrite(str(part_path), crop)
        results.append(part_path)
    return results


def _deskew_and_crop(
    bgr: np.ndarray,
    do_crop: bool,
    do_deskew: bool,
    margin_px: int = 6,
) -> np.ndarray:
    """Detect photo boundary, optionally deskew slight tilts, and crop with safety margin."""
    if not do_crop and not do_deskew:
        return bgr

    contour = _find_photo_contour(bgr)
    if contour is None:
        return bgr

    h, w = bgr.shape[:2]
    working = bgr

    if do_deskew:
        rect = cv2.minAreaRect(contour)
        angle = rect[2]
        # OpenCV minAreaRect angle normalization
        if angle < -45:
            angle += 90
        elif angle > 45:
            angle -= 90

        # Only deskew realistic sheet-feed tilts (0.3 deg to 15 deg)
        if 0.3 < abs(angle) < 15.0:
            center = (w / 2.0, h / 2.0)
            rot_mat = cv2.getRotationMatrix2D(center, angle, 1.0)
            working = cv2.warpAffine(
                working,
                rot_mat,
                (w, h),
                flags=cv2.INTER_CUBIC,
                borderMode=cv2.BORDER_REPLICATE,
            )
            if do_crop:
                # Re-detect contour cleanly on the deskewed image
                new_contour = _find_photo_contour(working)
                if new_contour is not None:
                    contour = new_contour

    if do_crop:
        x, y, cw, ch = cv2.boundingRect(contour)
        x1 = max(0, x - margin_px)
        y1 = max(0, y - margin_px)
        x2 = min(working.shape[1], x + cw + margin_px)
        y2 = min(working.shape[0], y + ch + margin_px)
        if (x2 - x1) > 50 and (y2 - y1) > 50:
            working = working[y1:y2, x1:x2]

    return working


def _auto_color_restore(bgr: np.ndarray) -> np.ndarray:
    """Fast local fade recovery and color-cast neutralization for vintage prints."""
    # 1. Gentle percentile white-balance / fade stretch per channel
    balanced = np.empty_like(bgr, dtype=np.float32)
    for c in range(3):
        ch = bgr[:, :, c].astype(np.float32)
        lo, hi = np.percentile(ch, (1.0, 99.0))
        if hi - lo > 12.0:
            stretched = np.clip((ch - lo) * (255.0 / (hi - lo)), 0, 255)
            # Blend 65% corrected + 35% original to preserve natural skin/film warmth
            balanced[:, :, c] = 0.65 * stretched + 0.35 * ch
        else:
            balanced[:, :, c] = ch
    balanced_u8 = np.clip(balanced, 0, 255).astype(np.uint8)

    # 2. Local contrast recovery on L-channel in LAB space
    lab = cv2.cvtColor(balanced_u8, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=1.6, tileGridSize=(8, 8))
    l_enhanced = clahe.apply(l_ch)
    l_merged = cv2.addWeighted(l_enhanced, 0.55, l_ch, 0.45, 0)
    out = cv2.cvtColor(cv2.merge((l_merged, a_ch, b_ch)), cv2.COLOR_LAB2BGR)

    # 3. Subtle unsharp mask for crisp print texture
    blurred = cv2.GaussianBlur(out, (0, 0), sigmaX=1.2)
    sharpened = cv2.addWeighted(out, 1.15, blurred, -0.15, 0)
    return sharpened


def _rotate_clockwise(bgr: np.ndarray, deg: int) -> np.ndarray:
    deg = deg % 360
    if deg == 90:
        return cv2.rotate(bgr, cv2.ROTATE_90_CLOCKWISE)
    if deg == 180:
        return cv2.rotate(bgr, cv2.ROTATE_180)
    if deg == 270:
        return cv2.rotate(bgr, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return bgr


def _auto_orient_90(bgr: np.ndarray) -> np.ndarray:
    """Detect upright orientation (0/90/180/270) via CoreImage face + eye/mouth geometry."""
    h, w = bgr.shape[:2]
    scale = min(1.0, 1000.0 / max(h, w))
    small = cv2.resize(bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)

    # Boost local contrast on the analysis copy so faded 90s prints are easier to read
    lab = cv2.cvtColor(small, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    l_eq = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8)).apply(l_ch)
    enhanced = cv2.cvtColor(cv2.merge((l_eq, a_ch, b_ch)), cv2.COLOR_LAB2BGR)

    try:
        import Foundation
        import Quartz

        detector = Quartz.CIDetector.detectorOfType_context_options_(
            Quartz.CIDetectorTypeFace,
            None,
            {Quartz.CIDetectorAccuracy: Quartz.CIDetectorAccuracyHigh},
        )
        best_deg = 0
        best_score = 0
        for deg in (0, 90, 180, 270):
            cand = _rotate_clockwise(enhanced, deg)
            ok, buf = cv2.imencode(".jpg", cand)
            if not ok:
                continue
            ns_data = Foundation.NSData.dataWithBytes_length_(buf.tobytes(), len(buf))
            ci_img = Quartz.CIImage.imageWithData_(ns_data)
            if ci_img is None:
                continue
            faces = detector.featuresInImage_(ci_img) or []
            score = 0
            for f in faces:
                # Verify upright eye-above-mouth geometry in CoreImage coordinates (+Y is up)
                has_eyes = bool(f.hasLeftEyePosition() or f.hasRightEyePosition())
                has_mouth = bool(f.hasMouthPosition())
                if has_eyes and has_mouth:
                    if f.hasLeftEyePosition() and f.hasRightEyePosition():
                        eye_x = (f.leftEyePosition().x + f.rightEyePosition().x) / 2.0
                        eye_y = (f.leftEyePosition().y + f.rightEyePosition().y) / 2.0
                    elif f.hasLeftEyePosition():
                        eye_x, eye_y = f.leftEyePosition().x, f.leftEyePosition().y
                    else:
                        eye_x, eye_y = f.rightEyePosition().x, f.rightEyePosition().y
                    mouth_x = f.mouthPosition().x
                    mouth_y = f.mouthPosition().y
                    dy = eye_y - mouth_y
                    dx = abs(eye_x - mouth_x)
                    # Eyes must be strictly above mouth (dy > dx) so sideways faces never score positive
                    if dy > max(4.0, dx * 0.9):
                        score += 5
                    else:
                        score -= 3
                elif f.hasFaceAngle() and abs(float(f.faceAngle())) < 30.0:
                    score += 2
                else:
                    score += 1
            if score > best_score:
                best_score = score
                best_deg = deg

        if best_score > 0:
            return _rotate_clockwise(bgr, best_deg) if best_deg != 0 else bgr
    except Exception:
        pass

    # Fallback when no faces are detected: top-vs-bottom / left-vs-right sky brightness
    gray = cv2.cvtColor(enhanced, cv2.COLOR_BGR2GRAY).astype(np.float32)
    sh, sw = gray.shape
    band_h, band_w = max(10, sh // 4), max(10, sw // 4)
    top_m = float(np.mean(gray[:band_h, :]))
    bot_m = float(np.mean(gray[-band_h:, :]))
    left_m = float(np.mean(gray[:, :band_w]))
    right_m = float(np.mean(gray[:, -band_w:]))

    vert_diff = top_m - bot_m
    horiz_diff = left_m - right_m

    if abs(horiz_diff) > abs(vert_diff) + 14.0 and abs(horiz_diff) > 18.0:
        return _rotate_clockwise(bgr, 90 if horiz_diff > 0 else 270)
    if vert_diff < -22.0:
        return _rotate_clockwise(bgr, 180)

    return bgr


def _remove_red_eye(bgr: np.ndarray) -> np.ndarray:
    """On-device red-eye reduction using localized pupil-redness & circularity filtering."""
    h, w = bgr.shape[:2]
    if h < 60 or w < 60:
        return bgr

    out = bgr.copy()
    # Search inside eye-candidate regions if CoreImage gives face/eye coords on macOS,
    # otherwise scan upper 75% of image with strict circular pupil constraints.
    candidate_boxes: List[Tuple[int, int, int, int]] = []
    try:
        import Foundation
        import Quartz

        scale = min(1.0, 900.0 / max(h, w))
        small = cv2.resize(bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
        ok, buf = cv2.imencode(".jpg", small)
        if ok:
            ns_data = Foundation.NSData.dataWithBytes_length_(buf.tobytes(), len(buf))
            ci_img = Quartz.CIImage.imageWithData_(ns_data)
            det = Quartz.CIDetector.detectorOfType_context_options_(
                Quartz.CIDetectorTypeFace, None, {Quartz.CIDetectorAccuracy: Quartz.CIDetectorAccuracyHigh}
            )
            sh = small.shape[0]
            for f in (det.featuresInImage_(ci_img) or []):
                for has_pt, pt_fn in (
                    (f.hasLeftEyePosition(), f.leftEyePosition),
                    (f.hasRightEyePosition(), f.rightEyePosition),
                ):
                    if has_pt:
                        pt = pt_fn()
                        cx = int(pt.x / scale)
                        cy = int((sh - pt.y) / scale)
                        rad = max(16, int(min(h, w) * 0.045))
                        candidate_boxes.append((max(0, cx - rad), max(0, cy - rad), min(w, cx + rad), min(h, cy + rad)))
    except Exception:
        pass

    if not candidate_boxes:
        candidate_boxes = [(0, 0, w, int(h * 0.8))]

    min_dim = min(h, w)
    min_area = max(6.0, (min_dim * 0.004) ** 2)
    max_area = max(80.0, (min_dim * 0.032) ** 2)

    for (x1, y1, x2, y2) in candidate_boxes:
        roi = out[y1:y2, x1:x2]
        if roi.size == 0:
            continue
        b_ch, g_ch, r_ch = cv2.split(roi.astype(np.float32))
        # Red-eye signature: strong red dominance over green & blue
        red_mask = (
            (r_ch > 75.0)
            & (r_ch > 1.75 * np.maximum(g_ch, 1.0))
            & (r_ch > 1.75 * np.maximum(b_ch, 1.0))
        ).astype(np.uint8) * 255

        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        red_mask = cv2.morphologyEx(red_mask, cv2.MORPH_CLOSE, kernel)
        contours, _ = cv2.findContours(red_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        fix_mask = np.zeros(roi.shape[:2], dtype=np.float32)
        for c in contours:
            area = cv2.contourArea(c)
            if area < min_area or area > max_area:
                continue
            perim = cv2.arcLength(c, True)
            if perim <= 0:
                continue
            circularity = 4.0 * np.pi * area / (perim * perim)
            if circularity < 0.55:
                continue
            cv2.drawContours(fix_mask, [c], -1, 1.0, -1)

        if np.any(fix_mask > 0):
            fix_mask = cv2.GaussianBlur(fix_mask, (5, 5), 0)
            mean_gb = 0.45 * (g_ch + b_ch) * 0.5
            new_r = r_ch * (1.0 - fix_mask) + mean_gb * fix_mask
            roi[:, :, 2] = np.clip(new_r, 0, 255).astype(np.uint8)

    return out


def compute_dhash(pil_img: Image.Image, hash_size: int = 8) -> str:
    """Compute a 64-bit perceptual difference hash (dHash) as a 16-char hex string."""
    gray = pil_img.convert("L").resize((hash_size + 1, hash_size), Image.Resampling.LANCZOS)
    arr = np.asarray(gray, dtype=np.int16)
    diff = arr[:, 1:] > arr[:, :-1]
    bits = 0
    for val in diff.flatten():
        bits = (bits << 1) | int(bool(val))
    return f"{bits:016x}"


def dhash_distance(h1: str, h2: str) -> int:
    """Hamming distance between two 16-char hex dHashes."""
    if not h1 or not h2 or len(h1) != len(h2):
        return 64
    return bin(int(h1, 16) ^ int(h2, 16)).count("1")


def _apply_manual_adjustments(bgr: np.ndarray, params: EditParams) -> np.ndarray:
    """Apply non-destructive manual straighten, crop_rect, exposure, contrast, warmth, saturation."""
    working = bgr

    if abs(params.fine_angle) > 0.05:
        h, w = working.shape[:2]
        rot = cv2.getRotationMatrix2D((w / 2.0, h / 2.0), params.fine_angle, 1.0)
        working = cv2.warpAffine(
            working, rot, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE
        )

    if params.crop_rect and len(params.crop_rect) == 4:
        x1, y1, x2, y2 = params.crop_rect
        h, w = working.shape[:2]
        px1 = max(0, min(w - 10, int(round(x1 * w))))
        py1 = max(0, min(h - 10, int(round(y1 * h))))
        px2 = max(px1 + 10, min(w, int(round(x2 * w))))
        py2 = max(py1 + 10, min(h, int(round(y2 * h))))
        working = working[py1:py2, px1:px2]

    if any(abs(v) > 0.1 for v in (params.exposure, params.contrast, params.warmth, params.saturation)):
        f = working.astype(np.float32)
        # Exposure (-50..50 -> -45..45 brightness) + Contrast (-50..50 -> 0.6..1.4 gain)
        alpha = 1.0 + (params.contrast / 125.0)
        beta = params.exposure * 0.9
        f = (f - 127.5) * alpha + 127.5 + beta

        # Warmth (-50..50 -> shift Red vs Blue)
        if abs(params.warmth) > 0.1:
            shift = params.warmth * 0.55
            f[:, :, 2] += shift   # R
            f[:, :, 0] -= shift   # B

        f = np.clip(f, 0, 255).astype(np.uint8)

        # Saturation (-50..50)
        if abs(params.saturation) > 0.1:
            hsv = cv2.cvtColor(f, cv2.COLOR_BGR2HSV).astype(np.float32)
            hsv[:, :, 1] = np.clip(hsv[:, :, 1] * (1.0 + params.saturation / 80.0), 0, 255)
            f = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)

        working = f

    return working


def process_image(source_path: Path, params: EditParams) -> Image.Image:
    """Load raw negative image and apply non-destructive edits, returning a PIL Image."""
    bgr = cv2.imread(str(source_path), cv2.IMREAD_COLOR)
    if bgr is None:
        raise ValueError(f"Could not read image: {source_path}")

    bgr = _deskew_and_crop(
        bgr,
        do_crop=params.auto_crop,
        do_deskew=params.auto_deskew,
        margin_px=params.crop_margin_px,
    )
    if params.auto_rotate:
        bgr = _auto_orient_90(bgr)
    bgr = _rotate_clockwise(bgr, params.rotation_deg)

    if params.auto_color:
        bgr = _auto_color_restore(bgr)

    if params.auto_redeye:
        bgr = _remove_red_eye(bgr)

    bgr = _apply_manual_adjustments(bgr, params)

    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    return Image.fromarray(rgb)


def parse_flexible_exif_date(date_str: str) -> Optional[str]:
    """Convert YYYY, YYYY-MM, or YYYY-MM-DD into EXIF 'YYYY:MM:DD HH:MM:SS'."""
    cleaned = date_str.strip()
    if not cleaned:
        return None
    m_full = re.match(r"^(\d{4})[-/:](\d{1,2})[-/:](\d{1,2})$", cleaned)
    if m_full:
        y, m, d = int(m_full.group(1)), int(m_full.group(2)), int(m_full.group(3))
        return f"{y:04d}:{m:02d}:{d:02d} 12:00:00"

    m_ym = re.match(r"^(\d{4})[-/:](\d{1,2})$", cleaned)
    if m_ym:
        y, m = int(m_ym.group(1)), int(m_ym.group(2))
        return f"{y:04d}:{m:02d}:01 12:00:00"

    m_y = re.match(r"^(\d{4})$", cleaned)
    if m_y:
        y = int(m_y.group(1))
        return f"{y:04d}:01:01 12:00:00"

    return None


_MONTHS = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}


_SEASONS = {
    "winter": 1,
    "spring": 4,
    "summer": 7,
    "fall": 10,
    "autumn": 10,
}

_HOLIDAYS = {
    "christmas": (12, 25),
    "xmas": (12, 25),
    "halloween": (10, 31),
    "thanksgiving": (11, 24),
    "new year": (1, 1),
    "valentines": (2, 14),
    "valentine": (2, 14),
    "4th of july": (7, 4),
    "fourth of july": (7, 4),
}


def parse_natural_date(text: str) -> Optional[str]:
    """Extract YYYY-MM-DD, YYYY-MM, or YYYY from natural text like 'March 1990 - Beach'."""
    s = text.strip()
    if not s:
        return None

    # 1. Explicit ISO YYYY-MM-DD or YYYY-MM
    m_iso = re.search(r"\b(19\d{2}|20\d{2})[-/](\d{1,2})(?:[-/](\d{1,2}))?\b", s)
    if m_iso:
        y, m = int(m_iso.group(1)), int(m_iso.group(2))
        if 1 <= m <= 12:
            if m_iso.group(3):
                d = int(m_iso.group(3))
                if 1 <= d <= 31:
                    return f"{y:04d}-{m:02d}-{d:02d}"
            return f"{y:04d}-{m:02d}"

    # 2. US numeric MM/DD/YYYY
    m_us = re.search(r"\b(\d{1,2})/(\d{1,2})/(19\d{2}|20\d{2})\b", s)
    if m_us:
        m, d, y = int(m_us.group(1)), int(m_us.group(2)), int(m_us.group(3))
        if 1 <= m <= 12 and 1 <= d <= 31:
            return f"{y:04d}-{m:02d}-{d:02d}"

    # 3. Month name + optional day + 4-digit or '2-digit year (e.g. "March 1990", "July 4, 1992", "Dec '94")
    month_pat = "|".join(_MONTHS.keys())
    m_word = re.search(
        rf"\b({month_pat})\.?\s+(?:of\s+)?(?:(\d{{1,2}})(?:st|nd|rd|th)?,?\s+)?(?:'(\d{{2}})|(\d{{4}}))\b",
        s,
        re.IGNORECASE,
    )
    if m_word:
        mon = _MONTHS[m_word.group(1).lower()]
        day = int(m_word.group(2)) if m_word.group(2) else None
        if m_word.group(4):
            yr = int(m_word.group(4))
        else:
            yr2 = int(m_word.group(3))
            yr = 1900 + yr2 if yr2 >= 30 else 2000 + yr2
        if day and 1 <= day <= 31:
            return f"{yr:04d}-{mon:02d}-{day:02d}"
        return f"{yr:04d}-{mon:02d}"

    # 4. Holiday + year (e.g. "Christmas 1991", "Halloween '93")
    hol_pat = "|".join(_HOLIDAYS.keys())
    m_hol = re.search(
        rf"\b({hol_pat})\s+(?:of\s+)?(?:'(\d{{2}})|(\d{{4}}))\b",
        s,
        re.IGNORECASE,
    )
    if m_hol:
        mon, day = _HOLIDAYS[m_hol.group(1).lower()]
        yr = int(m_hol.group(3)) if m_hol.group(3) else (1900 + int(m_hol.group(2)) if int(m_hol.group(2)) >= 30 else 2000 + int(m_hol.group(2)))
        return f"{yr:04d}-{mon:02d}-{day:02d}"

    # 5. Season + year (e.g. "summer of 1990", "Fall '92")
    season_pat = "|".join(_SEASONS.keys())
    m_sea = re.search(
        rf"\b({season_pat})\s+(?:of\s+)?(?:'(\d{{2}})|(\d{{4}}))\b",
        s,
        re.IGNORECASE,
    )
    if m_sea:
        mon = _SEASONS[m_sea.group(1).lower()]
        yr = int(m_sea.group(3)) if m_sea.group(3) else (1900 + int(m_sea.group(2)) if int(m_sea.group(2)) >= 30 else 2000 + int(m_sea.group(2)))
        return f"{yr:04d}-{mon:02d}"

    # 6. Standalone 4-digit year (1900-2099) or '90s shorthand
    m_yr4 = re.search(r"\b(19\d{2}|20\d{2})\b", s)
    if m_yr4:
        return m_yr4.group(1)

    m_yr2 = re.search(r"'(\d{2})\b", s)
    if m_yr2:
        yr2 = int(m_yr2.group(1))
        return str(1900 + yr2 if yr2 >= 30 else 2000 + yr2)

    return None


def check_date_consistency(date_taken: str, fuzzy_date: str, description: str) -> dict:
    """Compare date_taken with dates/seasons/holidays mentioned in description or fuzzy_date."""
    combined = f"{fuzzy_date} {description}".strip()
    if not combined:
        return {"status": "ok", "suggested_date": None, "reason": ""}

    suggested = parse_natural_date(combined)
    current = (date_taken or "").strip()

    if not suggested:
        return {"status": "ok", "suggested_date": None, "reason": ""}

    if not current:
        return {
            "status": "suggestion",
            "suggested_date": suggested,
            "reason": f"Note mentions '{suggested}' — set EXIF date to {suggested}?",
        }

    # If note gives a more specific date (e.g. 1990-07 vs 1990) or a different year/month
    if suggested != current:
        # More specific in same year (e.g. current='1990', suggested='1990-07')
        if suggested.startswith(current + "-"):
            return {
                "status": "suggestion",
                "suggested_date": suggested,
                "reason": f"Note is more specific ({suggested}) than current date ({current}). Update EXIF to {suggested}?",
            }
        # Different year or month
        if not current.startswith(suggested):
            return {
                "status": "mismatch",
                "suggested_date": suggested,
                "reason": f"Note mentions {suggested}, which differs from EXIF date {current}.",
            }

    return {"status": "ok", "suggested_date": None, "reason": ""}


def build_exif_bytes(
    date_taken: str = "",
    description: str = "",
    fuzzy_date: str = "",
    location: str = "",
    keywords: str = "",
    dpi: int = 300,
) -> bytes:
    """Build EXIF payload with DateTimeOriginal, ImageDescription, UserComment, Keywords, and DPI."""
    zeroth_ifd = {
        piexif.ImageIFD.Software: b"Puffin Photo Scanner",
        piexif.ImageIFD.XResolution: (dpi, 1),
        piexif.ImageIFD.YResolution: (dpi, 1),
        piexif.ImageIFD.ResolutionUnit: 2,  # inches
    }
    exif_ifd = {}

    exif_date = parse_flexible_exif_date(date_taken)
    if exif_date:
        dt_bytes = exif_date.encode("ascii")
        zeroth_ifd[piexif.ImageIFD.DateTime] = dt_bytes
        exif_ifd[piexif.ExifIFD.DateTimeOriginal] = dt_bytes
        exif_ifd[piexif.ExifIFD.DateTimeDigitized] = dt_bytes

    note_parts = []
    if fuzzy_date.strip():
        note_parts.append(f"Date: {fuzzy_date.strip()}")
    if location.strip():
        note_parts.append(f"Location: {location.strip()}")
    if description.strip():
        note_parts.append(description.strip())
    if keywords.strip():
        note_parts.append(f"Keywords: {keywords.strip()}")
    full_note = " | ".join(note_parts)

    if full_note:
        zeroth_ifd[piexif.ImageIFD.ImageDescription] = full_note.encode("utf-8", errors="replace")
        exif_ifd[piexif.ExifIFD.UserComment] = b"ASCII\x00\x00\x00" + full_note.encode(
            "ascii", errors="replace"
        )

    if keywords.strip():
        # XPKeywords (0x9c9e) expects UTF-16LE null-terminated bytes
        kw_clean = "; ".join([k.strip() for k in keywords.split(",") if k.strip()])
        zeroth_ifd[piexif.ImageIFD.XPKeywords] = kw_clean.encode("utf-16le") + b"\x00\x00"

    exif_dict = {"0th": zeroth_ifd, "Exif": exif_ifd, "GPS": {}, "1st": {}, "thumbnail": None}
    return piexif.dump(exif_dict)


def render_jpeg_bytes(
    pil_img: Image.Image,
    date_taken: str = "",
    description: str = "",
    fuzzy_date: str = "",
    location: str = "",
    keywords: str = "",
    dpi: int = 300,
    quality: int = 94,
) -> bytes:
    """Encode PIL Image to JPEG bytes with EXIF metadata and DPI."""
    buf = io.BytesIO()
    exif_bytes = build_exif_bytes(
        date_taken=date_taken,
        description=description,
        fuzzy_date=fuzzy_date,
        location=location,
        keywords=keywords,
        dpi=dpi,
    )
    pil_img.save(buf, format="JPEG", quality=quality, dpi=(dpi, dpi), exif=exif_bytes)
    return buf.getvalue()
