<p align="center">
  <img src="assets/puffin_logo.png" width="120" alt="Puffin Photo Scanner Logo" />
</p>

<h1 align="center">Puffin Photo Scanner</h1>

<p align="center">
  A fast, native macOS photo-scanning &amp; archival triage app built for digitizing boxes of vintage prints (supports Wi-Fi/Ethernet AirScan printers, Hot-Folders, and the Plustek ePhoto Z300).
</p>

<p align="center">
  <img src="docs/screenshots/setup_scan.png" width="860" alt="Puffin Setup and Scan" />
</p>

### Edit & Triage + First-Run Welcome Wizard
<p align="center">
  <img src="docs/screenshots/edit_process.png" width="420" alt="Puffin Edit and Process" />
  <img src="docs/screenshots/welcome_wizard.png" width="420" alt="Puffin Welcome Wizard" />
</p>

---

## Features

* **3-Tab Workflow:**
  * **1. Setup / Scan:** Select your AirScan Wi-Fi/Ethernet scanner or Hot-Folder, lock DPI dynamically to supported resolutions, enable **Split Multi-Photo Bed** (scan 2–4 photos on a flatbed at once), and set sticky Box, Divider, Date, Location, and Keyword defaults.
  * **2. Edit / Process:** Fast keyboard-driven triage (`R` Rotate, `C` Crop, `E` Color, `Enter` Save & Next) with an on-demand **🎛 Manual Edit** drawer (click-and-drag custom crop, fine straighten `-15°..+15°`, exposure, contrast, white balance, and saturation).
  * **3. History / Gallery:** Full-screen searchable gallery backed by a permanent SQLite database (`~/Library/Application Support/Puffin Photo Scanner/puffin.db`) with 1-click **Re-Edit from Negative**.
* **Non-Destructive Dual Storage:**
  * `Scanned Photos/<Box>/<Divider>/` — processed JPEGs with full EXIF metadata (`DateTimeOriginal`, `ImageDescription`, `UserComment`, `XPKeywords`).
  * `Negatives/<Box>/<Divider>/` — untouched raw archival masters.
* **Local Auto-Processing (M3 / M4):**
  * **Auto-Crop & Auto-Deskew** (handles small prints in the corner of large legal flatbeds).
  * **Eye/Mouth-Verified Auto-Rotate** using macOS CoreImage face landmarks + sky/brightness fallback.
  * **Auto-Color / Fade Recovery** for 1970s–1990s color casts.
* **Natural-Language Date & Consistency Checker:**
  * Understands `"March 1990"`, `"Summer 1990"`, `"Christmas 1991"`, `"July 4, 1992"`, and flags mismatches between your photo notes and EXIF date before saving.
* **Optional Gemini AI:**
  * **🏰 ID Landmark (`gemini-2.5-flash`):** Identifies landmarks/castles and suggests captions & keywords (~$0.0002/photo).
  * **✨ AI Restore (`gemini-2.5-flash-image`):** Removes light leaks, scratches, and creases, then upscales, denoises, and restores vibrance.
* **Persistent Settings & 1-Click Updates:**
  * Settings, API key, and database live in `~/Library/Application Support/Puffin Photo Scanner/` so updates never wipe your configuration.

---

## Download & Install (macOS, Windows, Linux)

Download the latest standalone build from **[GitHub Releases](https://github.com/popcicle2003/Puffin-Photo-Scanner/releases)**:
* **macOS:** `Puffin-Photo-Scanner-macOS.dmg` (drag to Applications)
* **Windows 11:** `Puffin-Photo-Scanner-Windows.zip` (unzip and run `Puffin Photo Scanner.exe`)
* **Linux:** `Puffin-Photo-Scanner-Linux.tar.gz`

### Run from Source
```zsh
git clone https://github.com/popcicle2003/Puffin-Photo-Scanner.git
cd Puffin-Photo-Scanner
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python run.py
```
