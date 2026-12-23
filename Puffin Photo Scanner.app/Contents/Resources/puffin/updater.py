"""Zero-cost GitHub self-updater for Puffin Photo Scanner."""

from __future__ import annotations

import subprocess
from pathlib import Path


def _find_repo_root() -> Path:
    cur = Path(__file__).resolve().parent
    for _ in range(6):
        if (cur / ".git").exists():
            return cur
        cur = cur.parent
    return Path(__file__).resolve().parent.parent


REPO_ROOT = _find_repo_root()


def _run_git(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=15,
    )


def check_for_updates() -> dict:
    """Check if upstream GitHub branch has new commits."""
    if not (REPO_ROOT / ".git").exists():
        return {
            "configured": False,
            "update_available": False,
            "behind_count": 0,
            "message": "Not linked to a GitHub repo yet. Push this folder to GitHub to enable 1-click updates.",
        }

    remote_check = _run_git(["remote"])
    if not remote_check.stdout.strip():
        return {
            "configured": False,
            "update_available": False,
            "behind_count": 0,
            "message": "No GitHub remote configured yet.",
        }

    fetch = _run_git(["fetch", "--quiet"])
    if fetch.returncode != 0:
        return {
            "configured": True,
            "update_available": False,
            "behind_count": 0,
            "message": f"Could not reach GitHub: {fetch.stderr.strip() or 'network error'}",
        }

    count_res = _run_git(["rev-list", "HEAD..@{u}", "--count"])
    if count_res.returncode != 0:
        return {
            "configured": True,
            "update_available": False,
            "behind_count": 0,
            "message": "Upstream tracking branch not set yet (run git push -u origin main).",
        }

    behind = int(count_res.stdout.strip() or "0")
    return {
        "configured": True,
        "update_available": behind > 0,
        "behind_count": behind,
        "message": f"{behind} update(s) available!" if behind > 0 else "You are on the latest version.",
    }


def apply_update() -> dict:
    """Pull latest changes from GitHub."""
    pull = _run_git(["pull", "--ff-only"])
    if pull.returncode != 0:
        return {
            "ok": False,
            "message": f"Update failed: {pull.stderr.strip()}",
        }
    return {
        "ok": True,
        "message": "Updated to latest version! Restarting Puffin...",
        "output": pull.stdout.strip(),
    }
