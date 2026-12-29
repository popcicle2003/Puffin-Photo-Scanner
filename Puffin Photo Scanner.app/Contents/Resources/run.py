"""Launch OPUS server inside an integrated native macOS window."""

from __future__ import annotations

import socket
import sys
import threading
import time

import uvicorn
import webview

HOST = "127.0.0.1"


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((HOST, 0))
        return int(s.getsockname()[1])


def _wait_for_server(host: str, port: int, timeout: float = 10.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with socket.create_connection((host, port), timeout=0.3):
                return
        except OSError:
            time.sleep(0.1)


def _start_server(port: int) -> None:
    from puffin.server import app
    uvicorn.run(app, host=HOST, port=port, log_level="warning")


def _set_macos_app_name(name: str = "Puffin Photo Scanner") -> None:
    if sys.platform != "darwin":
        return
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
    port = _find_free_port()
    url = f"http://{HOST}:{port}"
    t = threading.Thread(target=_start_server, args=(port,), daemon=True)
    t.start()
    _wait_for_server(HOST, port)
    webview.create_window(
        "Puffin Photo Scanner",
        url,
        width=1340,
        height=880,
        min_size=(960, 640),
    )
    webview.start()


if __name__ == "__main__":
    main()
