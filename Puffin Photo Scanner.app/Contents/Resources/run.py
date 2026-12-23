"""Launch OPUS server inside an integrated native macOS window."""

from __future__ import annotations

import socket
import threading
import time

import uvicorn
import webview

HOST = "127.0.0.1"
PORT = 8765
URL = f"http://{HOST}:{PORT}"


def _wait_for_server(host: str, port: int, timeout: float = 10.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with socket.create_connection((host, port), timeout=0.3):
                return
        except OSError:
            time.sleep(0.1)


def _start_server() -> None:
    uvicorn.run("puffin.server:app", host=HOST, port=PORT, log_level="warning")


def _set_macos_app_name(name: str = "Puffin Photo Scanner") -> None:
    try:
        import Foundation
        info = Foundation.NSBundle.mainBundle().infoDictionary()
        if info is not None:
            info["CFBundleName"] = name
            info["CFBundleDisplayName"] = name
        Foundation.NSProcessInfo.processInfo().setProcessName_(name)
    except Exception:
        pass


def main() -> None:
    _set_macos_app_name("Puffin Photo Scanner")
    t = threading.Thread(target=_start_server, daemon=True)
    t.start()
    _wait_for_server(HOST, PORT)
    webview.create_window(
        "Puffin Photo Scanner",
        URL,
        width=1340,
        height=880,
        min_size=(960, 640),
    )
    webview.start()


if __name__ == "__main__":
    main()
