<p align="center">
  <img src="Puffin%20Photo%20Scanner.app/Contents/Resources/puffin/static/puffin_logo.png" width="120" alt="Puffin Photo Scanner Logo" />
</p>

<h1 align="center">Puffin Photo Scanner</h1>

<p align="center">
  A fast, native macOS photo-scanning triage app built for digitizing boxes of vintage prints (designed with the Plustek ePhoto Z300 in mind).
</p>

---

## Features

* **Self-Contained Mac App (`Puffin Photo Scanner.app`):** Launches in a native macOS window with no Terminal window or browser tabs.
* **Non-Destructive Dual Storage:**
  * `Scanned Photos/<Box>/<Divider>/` — cropped, deskewed, color-corrected JPEGs with full EXIF metadata.
  * `Negatives/<Box>/<Divider>/` — untouched raw archival masters.
* **Smart Auto-Processing (100% Local):**
  * **Auto-Crop & Auto-Deskew** for tilted sheet-fed scans.
  * **Auto-Color / Fade Recovery** for 1970s–1990s color casts.
  * Sticky processing checkboxes so settings carry over photo-to-photo.
* **Natural-Language Date & Consistency Checker:**
  * Understands `"March 1990"`, `"Summer 1990"`, `"Christmas 1991"`, `"July 4, 1992"`, etc.
  * Flags mismatches between your photo notes and EXIF date before saving.
* **EXIF Location & Keywords + Optional Gemini AI:**
  * Writes `DateTimeOriginal`, `ImageDescription`, `UserComment`, and `XPKeywords` directly into `.jpg` files.
  * Optional **Auto-ID (Gemini)** (`gemini-2.5-flash`) for landmark/location identification & captioning, plus **AI Restore** (`gemini-2.5-flash-image`) for damaged or creased prints.
* **Mom Mode ("Set & Forget"):** Simplified single-screen layout with a box picker, natural-language note box, and 4 large buttons (`Save`, `Rotate`, `Undo Crop`, `Skip`).
* **1-Click GitHub Updates:** Built-in **Updates** panel pulls the latest version from GitHub.

---

## Quick Start (macOS)

1. Clone this repository:
   ```zsh
   git clone https://github.com/popcicle2003/Puffin-Photo-Scanner.git ~/Applications/Puffin-Photo-Scanner
   ```
2. Double-click **`Puffin Photo Scanner.app`** (first launch automatically sets up its local Python virtual environment inside the `.app` bundle).
