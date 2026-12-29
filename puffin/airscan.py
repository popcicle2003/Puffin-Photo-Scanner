"""AirScan (eSCL) network scanner discovery and platen scanning for Puffin."""

from __future__ import annotations

import asyncio
import re
import socket
import subprocess
import sys
import time
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Dict, List, Optional
from urllib.parse import urljoin

import httpx


def _discover_via_zeroconf(timeout: float = 2.0) -> List[Dict]:
    """Cross-platform mDNS discovery for AirScan (_uscan._tcp / _uscans._tcp) via zeroconf."""
    try:
        from zeroconf import ServiceBrowser, ServiceStateChange, Zeroconf
    except ImportError:
        return []

    discovered: List[Dict] = []
    seen: set[str] = set()
    zc = Zeroconf()

    def _on_change(zeroconf, service_type: str, name: str, state_change) -> None:
        if state_change is not ServiceStateChange.Added:
            return
        info = zeroconf.get_service_info(service_type, name, timeout=1200)
        if not info or not info.port:
            return
        host = info.server.rstrip(".") if info.server else None
        if not host and info.addresses:
            host = socket.inet_ntoa(info.addresses[0])
        if not host:
            return
        props = {
            (k.decode("utf-8", errors="ignore") if isinstance(k, bytes) else str(k)): (
                v.decode("utf-8", errors="ignore") if isinstance(v, bytes) else str(v)
            )
            for k, v in (info.properties or {}).items()
            if v is not None
        }
        rs = props.get("rs", "eSCL").strip("/") or "eSCL"
        scheme = "https" if "_uscans._tcp" in service_type else "http"
        base_url = f"{scheme}://{host}:{info.port}/{rs}"
        if base_url in seen:
            return
        seen.add(base_url)
        friendly = name.split("._uscan")[0].strip()
        discovered.append(
            {
                "name": friendly,
                "host": host,
                "port": info.port,
                "scheme": scheme,
                "base_url": base_url,
            }
        )

    try:
        b1 = ServiceBrowser(zc, "_uscan._tcp.local.", handlers=[_on_change])
        b2 = ServiceBrowser(zc, "_uscans._tcp.local.", handlers=[_on_change])
        time.sleep(timeout)
        del b1, b2
    finally:
        zc.close()
    return discovered


def _run_dnssd_browse(regtype: str, timeout: float = 1.6) -> List[str]:
    """Browse Bonjour services using macOS built-in dns-sd."""
    proc = subprocess.Popen(
        ["dns-sd", "-B", regtype, "local"],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    time.sleep(timeout)
    proc.terminate()
    try:
        out, _ = proc.communicate(timeout=1.0)
    except subprocess.TimeoutExpired:
        proc.kill()
        out, _ = proc.communicate()

    names: List[str] = []
    for line in (out or "").splitlines():
        if " Add " in line and regtype in line:
            parts = line.split(regtype, 1)
            if len(parts) == 2:
                svc = parts[1].lstrip(". \t").strip()
                if svc and svc not in names:
                    names.append(svc)
    return names


def _resolve_dnssd(service_name: str, regtype: str, timeout: float = 1.2) -> Optional[dict]:
    """Resolve host, port, and eSCL root path (rs=) for a Bonjour scanner."""
    proc = subprocess.Popen(
        ["dns-sd", "-L", service_name, regtype, "local"],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    time.sleep(timeout)
    proc.terminate()
    try:
        out, _ = proc.communicate(timeout=1.0)
    except subprocess.TimeoutExpired:
        proc.kill()
        out, _ = proc.communicate()

    host = None
    port = None
    rs = "eSCL"
    for line in (out or "").splitlines():
        m_reach = re.search(r"can be reached at\s+([^\s:]+):(\d+)", line)
        if m_reach:
            host = m_reach.group(1).rstrip(".")
            port = int(m_reach.group(2))
        m_rs = re.search(r"\brs=([^\s]+)", line)
        if m_rs:
            rs = m_rs.group(1).strip("/")

    if not host or not port:
        return None

    scheme = "https" if regtype == "_uscans._tcp" else "http"
    return {
        "name": service_name,
        "host": host,
        "port": port,
        "scheme": scheme,
        "base_url": f"{scheme}://{host}:{port}/{rs}",
    }


async def fetch_capabilities(base_url: str) -> dict:
    """Fetch eSCL ScannerCapabilities XML and extract model + max platen dimensions."""
    url = f"{base_url.rstrip('/')}/ScannerCapabilities"
    async with httpx.AsyncClient(verify=False, timeout=5.0) as client:
        resp = await client.get(url)
        resp.raise_for_status()

    root = ET.fromstring(resp.text)

    def _find_text(tag_suffix: str, default: str = "") -> str:
        for el in root.iter():
            if el.tag.endswith(tag_suffix) and el.text:
                return el.text.strip()
        return default

    model = _find_text("MakeAndModel", "Network AirScan Scanner")
    max_w = int(_find_text("MaxWidth", "2550"))
    max_h = int(_find_text("MaxHeight", "3508"))
    icon_url = _find_text("IconURI", "")

    resolutions: List[int] = []
    for el in root.iter():
        if el.tag.endswith("XResolution") and el.text and el.text.strip().isdigit():
            val = int(el.text.strip())
            if val not in resolutions:
                resolutions.append(val)

    return {
        "model": model,
        "max_width": max_w,
        "max_height": max_h,
        "icon_url": icon_url,
        "resolutions": sorted(resolutions) if resolutions else [300],
        "base_url": base_url.rstrip("/"),
    }


async def discover_escl_scanners() -> List[Dict]:
    """Discover all AirScan (eSCL) scanners on the local network (Windows, macOS, Linux)."""
    found: List[Dict] = []
    seen_urls: set[str] = set()

    candidates = await asyncio.to_thread(_discover_via_zeroconf, 2.0)

    # Fallback to macOS native dns-sd if zeroconf found nothing
    if not candidates and sys.platform == "darwin":
        for regtype in ("_uscan._tcp", "_uscans._tcp"):
            names = await asyncio.to_thread(_run_dnssd_browse, regtype)
            for name in names:
                info = await asyncio.to_thread(_resolve_dnssd, name, regtype)
                if info:
                    candidates.append(info)

    for info in candidates:
        if info["base_url"] in seen_urls:
            continue
        seen_urls.add(info["base_url"])
        try:
            caps = await fetch_capabilities(info["base_url"])
            info["model"] = caps["model"]
            info["max_width"] = caps["max_width"]
            info["max_height"] = caps["max_height"]
            info["icon_url"] = caps.get("icon_url", "")
            info["resolutions"] = caps.get("resolutions", [300])
        except Exception:
            info["model"] = info["name"]
            info["max_width"] = 2550
            info["max_height"] = 3508
            info["icon_url"] = ""
            info["resolutions"] = [300]
        found.append(info)

    return found


async def _cleanup_lingering_jobs(client: httpx.AsyncClient, base: str) -> None:
    """If the scanner has a stuck/canceled job in ScannerStatus, delete it."""
    try:
        st_resp = await client.get(f"{base}/ScannerStatus")
        if st_resp.status_code != 200:
            return
        root = ET.fromstring(st_resp.text)
        for el in root.iter():
            if el.tag.endswith("JobUri") and el.text:
                job_uri = urljoin(f"{base}/", el.text.strip())
                await client.delete(job_uri)
    except Exception:
        pass


async def scan_escl_platen(
    base_url: str,
    staging_dir: Path,
    dpi: int = 300,
) -> Path:
    """Trigger a platen scan on an eSCL scanner and save the resulting JPEG."""
    staging_dir.mkdir(parents=True, exist_ok=True)
    base = base_url.rstrip("/")

    try:
        caps = await fetch_capabilities(base)
        max_w = caps["max_width"]
        max_h = caps["max_height"]
        supported = caps.get("resolutions") or [300]
        if dpi not in supported:
            dpi = min(supported, key=lambda r: abs(r - dpi))
    except Exception:
        max_w, max_h = 2550, 3508

    xml_payload = f"""<?xml version="1.0" encoding="UTF-8"?>
<scan:ScanSettings xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm"
                   xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03">
  <pwg:Version>2.63</pwg:Version>
  <pwg:ScanRegions>
    <pwg:ScanRegion>
      <pwg:XOffset>0</pwg:XOffset>
      <pwg:YOffset>0</pwg:YOffset>
      <pwg:Width>{max_w}</pwg:Width>
      <pwg:Height>{max_h}</pwg:Height>
      <pwg:ContentRegionUnits>escl:ThreeHundredthsOfInches</pwg:ContentRegionUnits>
    </pwg:ScanRegion>
  </pwg:ScanRegions>
  <pwg:InputSource>Platen</pwg:InputSource>
  <scan:DocumentFormatExt>image/jpeg</scan:DocumentFormatExt>
  <scan:ColorMode>RGB24</scan:ColorMode>
  <scan:XResolution>{dpi}</scan:XResolution>
  <scan:YResolution>{dpi}</scan:YResolution>
</scan:ScanSettings>"""

    async with httpx.AsyncClient(verify=False, timeout=45.0) as client:
        headers = {"Content-Type": "text/xml; charset=utf-8"}
        job_resp = await client.post(
            f"{base}/ScanJobs",
            content=xml_payload.encode("utf-8"),
            headers=headers,
        )
        # Fallback to pwg:DocumentFormat + 2.5 if a non-Canon scanner prefers it
        if job_resp.status_code in (400, 415, 500):
            fallback_xml = xml_payload.replace("<pwg:Version>2.63</pwg:Version>", "<pwg:Version>2.5</pwg:Version>").replace(
                "<scan:DocumentFormatExt>image/jpeg</scan:DocumentFormatExt>",
                "<pwg:DocumentFormat>image/jpeg</pwg:DocumentFormat>",
            )
            await _cleanup_lingering_jobs(client, base)
            await asyncio.sleep(1.0)
            job_resp = await client.post(f"{base}/ScanJobs", content=fallback_xml.encode("utf-8"), headers=headers)
        elif job_resp.status_code in (409, 503):
            await _cleanup_lingering_jobs(client, base)
            await asyncio.sleep(1.5)
            job_resp = await client.post(f"{base}/ScanJobs", content=xml_payload.encode("utf-8"), headers=headers)

        if job_resp.status_code not in (200, 201):
            raise RuntimeError(f"Scanner rejected scan job ({job_resp.status_code}): {job_resp.text[:200]}")

        location = job_resp.headers.get("Location") or job_resp.headers.get("location")
        if not location:
            raise RuntimeError("Scanner did not return a ScanJob Location header.")
        job_url = urljoin(f"{base}/", location)
        doc_url = f"{job_url.rstrip('/')}/NextDocument"

        try:
            for _ in range(30):
                doc_resp = await client.get(doc_url)
                if doc_resp.status_code == 200 and doc_resp.content:
                    out_path = staging_dir / f"airscan_{uuid.uuid4().hex[:8]}.jpg"
                    out_path.write_bytes(doc_resp.content)
                    # Close completed eSCL job so the next scan doesn't hit 409 Conflict
                    try:
                        await client.delete(job_url)
                    except Exception:
                        pass
                    return out_path
                if doc_resp.status_code in (503, 404):
                    await asyncio.sleep(1.0)
                    continue
                if doc_resp.status_code in (410, 409):
                    raise RuntimeError("Scan was canceled on the printer.")
                raise RuntimeError(f"Scanner document error ({doc_resp.status_code})")
            raise RuntimeError("Timed out waiting for scanned image from network scanner.")
        except Exception:
            try:
                await client.delete(job_url)
            except Exception:
                pass
            raise
