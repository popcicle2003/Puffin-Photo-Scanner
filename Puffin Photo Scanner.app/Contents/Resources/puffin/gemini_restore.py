"""Optional Gemini API heavy photo restoration (scratches, creases, severe fading)."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path

import httpx
from PIL import Image

RESTORE_PROMPT = (
    "Restore this vintage scanned photograph. Remove dust, scratches, creases, stains, "
    "and severe color fading. Recover natural, balanced colors and crisp detail while "
    "strictly preserving the original people, faces, expressions, clothing, and composition. "
    "Do not invent new objects or alter anyone's identity."
)


async def restore_photo_with_gemini(
    pil_img: Image.Image,
    api_key: str,
    model: str = "gemini-2.5-flash-image",
    output_path: Path | None = None,
) -> Path:
    """Send image to Gemini image-editing endpoint and save restored PNG."""
    if not api_key.strip():
        raise ValueError("Gemini API key is not configured in Settings.")

    buf = io.BytesIO()
    pil_img.save(buf, format="PNG")
    b64_img = base64.b64encode(buf.getvalue()).decode("ascii")

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = {
        "contents": [
            {
                "parts": [
                    {"text": RESTORE_PROMPT},
                    {"inline_data": {"mime_type": "image/png", "data": b64_img}},
                ]
            }
        ],
        "generationConfig": {"responseModalities": ["IMAGE"]},
    }

    async with httpx.AsyncClient(timeout=90.0) as client:
        resp = await client.post(
            url,
            params={"key": api_key.strip()},
            json=payload,
        )

    if resp.status_code != 200:
        detail = resp.text[:400]
        raise RuntimeError(f"Gemini API error ({resp.status_code}): {detail}")

    data = resp.json()
    candidates = data.get("candidates", [])
    for cand in candidates:
        parts = cand.get("content", {}).get("parts", [])
        for part in parts:
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                raw_bytes = base64.b64decode(inline["data"])
                target = output_path or Path("/tmp/opus_restored.png")
                target.write_bytes(raw_bytes)
                return target

    raise RuntimeError("Gemini did not return a restored image in the response.")


DESCRIBE_PROMPT = (
    "You are helping archive vintage family photographs. Look at this photo and return JSON with:\n"
    '1. "description": A concise 1-sentence caption describing the scene, landmark, or activity.\n'
    '2. "location": If a specific famous landmark, castle, city, or country is recognizable (or hinted by context), name it; otherwise empty string "".\n'
    '3. "keywords": 3 to 6 comma-separated search keywords (e.g. "castle, Germany, architecture, travel").'
)


async def describe_photo_with_gemini(
    pil_img: Image.Image,
    api_key: str,
    model: str = "gemini-2.5-flash",
    context_hint: str = "",
) -> dict:
    """Use Gemini Vision to identify landmarks/locations and suggest caption + keywords."""
    if not api_key.strip():
        raise ValueError("Gemini API key is not configured in Settings.")

    # Downscale to max 1024px for fast, ultra-cheap vision analysis
    copy_img = pil_img.copy()
    copy_img.thumbnail((1024, 1024))
    buf = io.BytesIO()
    copy_img.save(buf, format="JPEG", quality=85)
    b64_img = base64.b64encode(buf.getvalue()).decode("ascii")

    prompt = DESCRIBE_PROMPT
    if context_hint.strip():
        prompt += f"\nBox/Trip context hint: {context_hint.strip()}"

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {"inline_data": {"mime_type": "image/jpeg", "data": b64_img}},
                ]
            }
        ],
        "generationConfig": {"responseMimeType": "application/json"},
    }

    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(url, params={"key": api_key.strip()}, json=payload)

    if resp.status_code != 200:
        raise RuntimeError(f"Gemini Vision error ({resp.status_code}): {resp.text[:300]}")

    data = resp.json()
    text = data["candidates"][0]["content"]["parts"][0]["text"]
    parsed = json.loads(text)
    return {
        "description": str(parsed.get("description", "")).strip(),
        "location": str(parsed.get("location", "")).strip(),
        "keywords": str(parsed.get("keywords", "")).strip(),
    }
