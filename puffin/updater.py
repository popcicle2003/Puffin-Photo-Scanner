"""Dual-mode self-updater for Puffin Photo Scanner (GitHub Releases DMG + Git pull)."""

from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Optional, Tuple

import httpx

from puffin import __version__

GITHUB_REPO = "popcicle2003/Puffin-Photo-Scanner"
RELEASES_API = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"


def _find_repo_root() -> Path:
    cur = Path(__file__).resolve().parent
    for _ in range(6):
        if (cur / ".git").exists():
            return cur
        cur = cur.parent
    return Path(__file__).resolve().parent.parent


REPO_ROOT = _find_repo_root()


def _running_app_bundle() -> Optional[Path]:
    """Return the enclosing .app bundle path when running inside a macOS .app."""
    if getattr(sys, "frozen", False):
        # PyInstaller .app/Contents/MacOS/<binary>
        p = Path(sys.executable).resolve()
        for parent in p.parents:
            if parent.suffix == ".app":
                return parent
    return None


def _parse_ver(v: str) -> Tuple[int, ...]:
    nums = []
    for part in v.lstrip("vV").split("."):
        digits = "".join(c for c in part if c.isdigit())
        nums.append(int(digits) if digits else 0)
    return tuple(nums)


def _run_git(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=15,
    )


def _asset_suffix_for_platform() -> str:
    if sys.platform == "darwin":
        return ".dmg"
    if sys.platform == "win32":
        return "Windows.zip"
    return "Linux.tar.gz"


def _check_github_release() -> dict:
    try:
        resp = httpx.get(
            RELEASES_API,
            headers={"Accept": "application/vnd.github+json"},
            timeout=10.0,
            follow_redirects=True,
        )
        if resp.status_code == 404:
            return {
                "configured": True,
                "mode": "release",
                "update_available": False,
                "message": f"You are on v{__version__} (no releases published yet).",
            }
        resp.raise_for_status()
        data = resp.json()
        latest_tag = str(data.get("tag_name", "")).strip()
        assets = data.get("assets", [])
        want_suffix = _asset_suffix_for_platform()
        asset_url = next(
            (a.get("browser_download_url") for a in assets if str(a.get("name", "")).endswith(want_suffix)),
            None,
        )
        is_newer = bool(latest_tag) and (_parse_ver(latest_tag) > _parse_ver(__version__))
        return {
            "configured": True,
            "mode": "release",
            "update_available": is_newer and bool(asset_url),
            "latest_version": latest_tag,
            "dmg_url": asset_url,
            "asset_url": asset_url,
            "message": f"{latest_tag} is available! (Current: v{__version__})"
            if (is_newer and asset_url)
            else f"You are on the latest version (v{__version__}).",
        }
    except Exception as exc:
        return {
            "configured": True,
            "mode": "release",
            "update_available": False,
            "message": f"Could not check GitHub Releases: {exc}",
        }


def check_for_updates() -> dict:
    """Check GitHub Releases (when running as .app) or git upstream (when running from repo)."""
    app_bundle = _running_app_bundle()
    if app_bundle is not None or not (REPO_ROOT / ".git").exists():
        return _check_github_release()

    remote_check = _run_git(["remote"])
    if not remote_check.stdout.strip():
        return _check_github_release()

    fetch = _run_git(["fetch", "--quiet"])
    if fetch.returncode != 0:
        return {
            "configured": True,
            "mode": "git",
            "update_available": False,
            "behind_count": 0,
            "message": f"Could not reach GitHub: {fetch.stderr.strip() or 'network error'}",
        }

    count_res = _run_git(["rev-list", "HEAD..@{u}", "--count"])
    if count_res.returncode != 0:
        return _check_github_release()

    behind = int(count_res.stdout.strip() or "0")
    return {
        "configured": True,
        "mode": "git",
        "update_available": behind > 0,
        "behind_count": behind,
        "message": f"{behind} update(s) available!" if behind > 0 else f"You are on the latest version (v{__version__}).",
    }


def apply_update() -> dict:
    """Download & install the latest DMG release (or git pull in source mode) and relaunch."""
    app_bundle = _running_app_bundle()
    if app_bundle is None and (REPO_ROOT / ".git").exists():
        pull = _run_git(["pull", "--ff-only"])
        if pull.returncode != 0:
            return {"ok": False, "message": f"Update failed: {pull.stderr.strip()}"}
        return {"ok": True, "message": "Updated to latest version! Restarting Puffin..."}

    info = _check_github_release()
    asset_url = info.get("asset_url") or info.get("dmg_url")
    if not info.get("update_available") or not asset_url:
        return {"ok": False, "message": info.get("message", "No update available.")}

    if sys.platform == "win32" and getattr(sys, "frozen", False):
        # Windows PyInstaller onedir zip auto-update
        install_dir = Path(sys.executable).resolve().parent
        tmp_dir = Path(tempfile.mkdtemp(prefix="puffin_update_"))
        zip_path = tmp_dir / "Puffin-Update.zip"
        try:
            with httpx.stream("GET", asset_url, follow_redirects=True, timeout=120.0) as r:
                r.raise_for_status()
                with open(zip_path, "wb") as f:
                    for chunk in r.iter_bytes():
                        f.write(chunk)
            ps = (
                f'Start-Sleep -Seconds 2; '
                f'Expand-Archive -Path "{zip_path}" -DestinationPath "{install_dir.parent}" -Force; '
                f'Remove-Item -Recurse -Force "{tmp_dir}"; '
                f'Start-Process "{install_dir / "Puffin Photo Scanner.exe"}"'
            )
            subprocess.Popen(["powershell", "-NoProfile", "-Command", ps])
            return {"ok": True, "message": f"Installing {info.get('latest_version', 'update')} and restarting..."}
        except Exception as exc:
            return {"ok": False, "message": f"Update failed: {exc}"}

    if app_bundle is None:
        return {
            "ok": False,
            "message": f"Download the latest release from GitHub: https://github.com/{GITHUB_REPO}/releases",
        }

    tmp_dir = Path(tempfile.mkdtemp(prefix="puffin_update_"))
    dmg_path = tmp_dir / "Puffin-Update.dmg"
    mount_dir = tmp_dir / "mnt"
    mount_dir.mkdir(parents=True, exist_ok=True)

    try:
        with httpx.stream("GET", asset_url, follow_redirects=True, timeout=120.0) as r:
            r.raise_for_status()
            with open(dmg_path, "wb") as f:
                for chunk in r.iter_bytes():
                    f.write(chunk)

        att = subprocess.run(
            ["hdiutil", "attach", str(dmg_path), "-mountpoint", str(mount_dir), "-nobrowse", "-quiet"],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if att.returncode != 0:
            return {"ok": False, "message": f"Could not mount update DMG: {att.stderr.strip()}"}

        new_app = next(mount_dir.glob("*.app"), None)
        if not new_app:
            subprocess.run(["hdiutil", "detach", str(mount_dir), "-quiet"], check=False)
            return {"ok": False, "message": "No .app found inside update DMG."}

        # Stage replacement in background shell so current process can exit cleanly and relaunch
        script = (
            f'sleep 1.2; '
            f'rm -rf "{app_bundle}"; '
            f'cp -R "{new_app}" "{app_bundle}"; '
            f'xattr -cr "{app_bundle}" 2>/dev/null || true; '
            f'hdiutil detach "{mount_dir}" -quiet 2>/dev/null || true; '
            f'rm -rf "{tmp_dir}"; '
            f'open -n "{app_bundle}"'
        )
        subprocess.Popen(["/bin/zsh", "-c", script], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return {
            "ok": True,
            "message": f"Installing {info.get('latest_version', 'update')} and restarting Puffin...",
        }
    except Exception as exc:
        return {"ok": False, "message": f"Update failed: {exc}"}
