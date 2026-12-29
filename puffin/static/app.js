const state = {
  data: null,
  scanners: [],
  activeTab: "setup", // "setup" | "edit" | "history"
  selectedId: null,
  showRaw: false,
  manualOpen: false,
  cropMode: false,
  psCrop: [0.1, 0.1, 0.9, 0.9], // [x1, y1, x2, y2] in 0..1
  psAngle: 0,
  undoStack: [],
  galleryList: [],
  lightboxIdx: -1,
  previewBust: Date.now(),
};

const $ = (id) => document.getElementById(id);

function showToast(msg, ms = 2800) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add("hidden"), ms);
}

async function api(url, opts = {}) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    let msg = `Error ${res.status}`;
    try {
      const j = await res.json();
      msg = j.detail || msg;
    } catch (_) {}
    throw new Error(msg);
  }
  return res.json();
}

function getSelectedItem() {
  if (!state.data || !state.data.queue.length) return null;
  return state.data.queue.find((i) => i.id === state.selectedId) || state.data.queue[0];
}

function switchTab(tab) {
  state.activeTab = tab;
  $("navTabSetup").classList.toggle("active", tab === "setup");
  $("navTabEdit").classList.toggle("active", tab === "edit");
  $("navTabHistory").classList.toggle("active", tab === "history");
  $("viewSetup").classList.toggle("hidden", tab !== "setup");
  $("viewEdit").classList.toggle("hidden", tab !== "edit");
  $("viewHistory").classList.toggle("hidden", tab !== "history");
  if (tab === "history") loadFilteredGallery();
}

function syncDeviceDropdowns(optionsHtml, selectedVal) {
  const topSel = $("networkScannerSelect");
  const setupSel = $("setupDeviceSelect");
  topSel.innerHTML = optionsHtml;
  setupSel.innerHTML = optionsHtml;
  if (selectedVal !== undefined) {
    topSel.value = selectedVal;
    setupSel.value = selectedVal;
  }
}

function renderDeviceOptions() {
  const d = state.data;
  const usbConnected = !!d?.scanner?.connected;
  const usbModel = d?.scanner?.model || "Plustek ePhoto Z300";
  const prevVal = $("networkScannerSelect").value;

  let opts = state.scanners
    .map((s) => `<option value="${s.base_url}">[Wi-Fi] ${s.model || s.name}</option>`)
    .join("");
  if (usbConnected) {
    opts += `<option value="__usb__">[USB] ${usbModel}</option>`;
  }
  opts += `<option value="">[Folder] Hot-Folder / Local Files</option>`;

  syncDeviceDropdowns(opts, prevVal || (state.scanners[0]?.base_url ?? ""));
}
function updateDpiOptions() {
  const sel = $("networkScannerSelect");
  const dpiSel = $("ctxDpi");
  const badge = $("dpiStaticBadge");
  const wrap = $("dpiWrap");
  const activeVal = sel.value;

  // Hide DPI completely when Hot-Folder / Local Files is selected
  if (!activeVal) {
    wrap.classList.add("hidden");
    return;
  }
  wrap.classList.remove("hidden");

  const scanner = state.scanners.find((s) => s.base_url === activeVal);
  const supported = scanner?.resolutions?.length ? scanner.resolutions : [300, 600];
  const currentDpi = Number(state.data?.config?.processing?.dpi || 300);

  dpiSel.innerHTML = supported.map((r) => `<option value="${r}">${r} DPI</option>`).join("");
  const chosen = supported.includes(currentDpi) ? currentDpi : supported[0];
  dpiSel.value = String(chosen);

  if (supported.length <= 1) {
    dpiSel.classList.add("hidden");
    badge.classList.remove("hidden");
    badge.textContent = `${supported[0]} DPI (fixed)`;
    wrap.title = `${scanner?.model || "This scanner"} only supports ${supported[0]} DPI over AirScan`;
  } else {
    dpiSel.classList.remove("hidden");
    badge.classList.add("hidden");
    wrap.title = "Select scan resolution";
  }
}

function render() {
  const d = state.data;
  if (!d) return;

  const cfg = d.config;
  const proc = cfg.processing;
  const sess = cfg.session;
  const queue = d.queue || [];
  const history = d.history || [];

  // Badges
  $("navQueueBadge").textContent = String(queue.length);
  $("navQueueBadge").classList.toggle("hidden", queue.length === 0);
  $("navHistoryBadge").textContent = String(history.length);

  // Device pill & Setup card
  const activeVal = $("networkScannerSelect").value;
  const activeScanner = state.scanners.find((s) => s.base_url === activeVal);
  const isUsb = activeVal === "__usb__" && d.scanner?.connected;
  const pill = document.querySelector(".device-pill");
  if (pill) pill.classList.toggle("connected", !!(activeScanner || isUsb));
  updateDpiOptions();

  $("homeDeviceTitle").textContent = activeScanner
    ? `[Wi-Fi] ${activeScanner.model}`
    : isUsb
      ? `[USB] ${d.scanner.model}`
      : "Hot-Folder / Local Files";
  const splitOn = $("chkSplitBed").checked;
  $("homeDeviceSub").textContent = activeScanner
    ? splitOn
      ? `Connected over network (AirScan · ${$("ctxDpi").value} DPI). Place 1–4 photos on the bed with a small gap between them and click Scan Photo.`
      : `Connected over network (AirScan · ${$("ctxDpi").value} DPI). Place 1 photo on the bed and click Scan Photo.`
    : isUsb
      ? `USB Z300 connected (${$("ctxDpi").value} DPI). Insert a photo into the feed slot and click Scan Photo.`
      : "Drop photos onto this window, or click Choose Files to begin.";
  $("btnAirScan").classList.toggle("hidden", !(activeScanner || isUsb));
  $("btnEditEmptyScan").classList.toggle("hidden", !(activeScanner || isUsb));
  $("stickyAutoFeedWrap").classList.toggle("hidden", !isUsb);
  $("stickyAutoSaveWrap").classList.toggle("hidden", !isUsb);
  $("editAutoFeedWrap").classList.toggle("hidden", !isUsb);
  $("splitBedWrap").classList.toggle("hidden", !activeScanner);

  // Setup context inputs
  if (document.activeElement !== $("ctxBox")) $("ctxBox").value = sess.box_name || "";
  if (document.activeElement !== $("ctxDivider")) $("ctxDivider").value = sess.divider_name || "";
  if (document.activeElement !== $("ctxDate")) $("ctxDate").value = sess.default_date || "";
  if (document.activeElement !== $("ctxFuzzyDate")) $("ctxFuzzyDate").value = sess.fuzzy_date_label || "";
  if (document.activeElement !== $("ctxLocation")) $("ctxLocation").value = sess.default_location || "";
  if (document.activeElement !== $("ctxKeywords")) $("ctxKeywords").value = sess.default_keywords || "";
  const boxSeg = sess.box_name || "Default Box";
  const divSeg = sess.divider_name ? `/${sess.divider_name}` : "";
  $("setupSavePath").textContent = `${cfg.photo_root_dir}/Scanned Photos/${boxSeg}${divSeg}`;

  $("stickyCrop").checked = !!proc.auto_crop;
  $("stickyDeskew").checked = !!proc.auto_deskew;
  $("stickyRotate").checked = !!proc.auto_rotate;
  $("stickyColor").checked = !!proc.auto_color;
  $("stickyRedeye").checked = !!proc.auto_redeye;
  $("stickyDescribe").checked = !!proc.auto_describe;
  $("stickyAutoFeed").checked = !!proc.auto_feed_usb;
  $("stickyAutoSave").checked = !!proc.auto_save_usb;
  $("editAutoFeed").checked = !!proc.auto_feed_usb;

  $("boxSuggestions").innerHTML = (d.boxes || []).map((b) => `<option value="${b}">`).join("");
  $("dividerSuggestions").innerHTML = (d.dividers || []).map((v) => `<option value="${v}">`).join("");

  // Edit tab
  const item = getSelectedItem();
  state.selectedId = item ? item.id : null;
  $("editEmptyState").classList.toggle("hidden", !!item);
  $("proEditor").classList.toggle("hidden", !item);
  $("filmstrip").classList.toggle("hidden", queue.length === 0);

  if (item) {
    const ignoreCrop = state.cropMode ? "&ignore_crop_rect=true" : "";
    $("previewImg").src = `/api/queue/${item.id}/preview?raw=${state.showRaw}${ignoreCrop}&t=${state.previewBust}`;
    $("previewBadge").classList.toggle("hidden", !state.showRaw);
    $("btnToggleRaw").textContent = state.showRaw ? "Show Edited" : "Compare Original";
    $("btnUndo").disabled = state.undoStack.length === 0;
    $("btnModifyCrop").textContent = state.cropMode ? "✓ Done Crop" : "✂ Modify Crop";

    $("itemCrop").checked = !!item.params.auto_crop;
    $("itemDeskew").checked = !!item.params.auto_deskew;
    $("itemRotate").checked = !!item.params.auto_rotate;
    $("itemColor").checked = !!item.params.auto_color;
    $("itemRedeye").checked = !!item.params.auto_redeye;

    // Manual drawer sliders
    $("manualDrawer").classList.toggle("hidden", !state.manualOpen);
    $("slAngle").value = String(item.params.fine_angle || 0);
    $("valAngle").textContent = `${item.params.fine_angle || 0}°`;
    $("slExposure").value = String(item.params.exposure || 0);
    $("valExposure").textContent = String(item.params.exposure || 0);
    $("slContrast").value = String(item.params.contrast || 0);
    $("valContrast").textContent = String(item.params.contrast || 0);
    $("slWarmth").value = String(item.params.warmth || 0);
    $("valWarmth").textContent = String(item.params.warmth || 0);
    $("slSaturation").value = String(item.params.saturation || 0);
    $("valSaturation").textContent = String(item.params.saturation || 0);

    if (document.activeElement !== $("itemBox")) $("itemBox").value = item.box_name || "";
    if (document.activeElement !== $("itemDivider")) $("itemDivider").value = item.divider_name || "";
    if (document.activeElement !== $("itemDate")) $("itemDate").value = item.date_taken || "";
    if (document.activeElement !== $("itemFuzzyDate")) $("itemFuzzyDate").value = item.fuzzy_date || "";
    if (document.activeElement !== $("itemLocation")) $("itemLocation").value = item.location || "";
    if (document.activeElement !== $("itemKeywords")) $("itemKeywords").value = item.keywords || "";
    if (document.activeElement !== $("itemDesc")) $("itemDesc").value = item.description || "";

    const box = item.box_name || "Default Box";
    const div = item.divider_name ? `${item.divider_name}/` : "";
    const datePart = item.date_taken || "undated";
    $("livePathPreview").textContent = `Scanned Photos/${box}/${div}${datePart}_...jpg`;
    $("negPathPreview").textContent = `Negatives/${box}/${div}${datePart}_..._raw.png`;

    const dup = item.duplicate_of;
    $("duplicateBox").classList.toggle("hidden", !dup);
    if (dup) {
      $("duplicateMsg").textContent = `Possible duplicate of "${dup.filename}" (${dup.box_name || "Saved History"})`;
    }

    const dc = item.date_check || {};
    const showDc = dc.status === "mismatch" || dc.status === "suggestion";
    $("dateCheckBox").classList.toggle("hidden", !showDc);
    if (showDc) {
      $("dateCheckMsg").textContent = dc.reason;
      $("btnApplySuggestedDate").textContent = `Use ${dc.suggested_date}`;
    }
  }

  // Queue filmstrip
  $("queueCountNum").textContent = String(queue.length);
  $("filmstripItems").innerHTML = queue
    .map(
      (q) => `
      <div class="thumb ${q.id === state.selectedId ? "active" : ""}" data-id="${q.id}" title="${q.original_name}">
        <img src="/api/queue/${q.id}/preview?t=${state.previewBust}" alt="${q.original_name}" />
      </div>`
    )
    .join("");
  document.querySelectorAll(".thumb[data-id]").forEach((el) => {
    el.onclick = () => {
      state.selectedId = el.dataset.id;
      state.showRaw = false;
      render();
    };
  });

  // History box filter options
  const prevBoxFilter = $("historyBoxFilter").value;
  $("historyBoxFilter").innerHTML =
    `<option value="">All Boxes</option>` +
    (d.boxes || []).map((b) => `<option value="${b}">${b}</option>`).join("");
  $("historyBoxFilter").value = prevBoxFilter;
}

function renderLightbox() {
  const list = state.galleryList;
  const idx = state.lightboxIdx;
  if (idx < 0 || idx >= list.length) {
    $("historyLightbox").classList.add("hidden");
    return;
  }
  const h = list[idx];
  $("historyLightbox").classList.remove("hidden");
  $("lbTitle").textContent = `${h.filename} (${idx + 1} of ${list.length})`;
  $("lbImg").src = `/api/history/${h.id}/image?t=${state.previewBust}`;
  const parts = [
    h.box_name ? `Box: ${h.box_name}` : null,
    h.divider_name ? `Divider: ${h.divider_name}` : null,
    h.date_taken ? `Date: ${h.date_taken}` : null,
    h.location ? `Location: ${h.location}` : null,
    h.description ? `Notes: ${h.description}` : null,
  ].filter(Boolean);
  $("lbMeta").textContent = parts.join("  ·  ") || "No metadata";

  $("lbCarousel").innerHTML = list
    .map(
      (item, i) => `
      <div class="lb-thumb ${i === idx ? "active" : ""}" data-lb-idx="${i}">
        <img src="/api/history/${item.id}/image?t=${state.previewBust}" alt="${item.filename}" />
      </div>`
    )
    .join("");
  document.querySelectorAll(".lb-thumb").forEach((el) => {
    el.onclick = () => {
      state.lightboxIdx = Number(el.dataset.lbIdx);
      renderLightbox();
    };
  });
  const activeEl = document.querySelector(".lb-thumb.active");
  if (activeEl) activeEl.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
}

async function reeditHistoryItem(histId) {
  const r = await api(`/api/history/${histId}/reedit`, { method: "POST" });
  state.selectedId = r.item.id;
  state.showRaw = false;
  state.previewBust = Date.now();
  state.lightboxIdx = -1;
  $("historyLightbox").classList.add("hidden");
  await refreshState();
  switchTab("edit");
  showToast("Loaded untouched negative (saving will update this photo in place)");
}

async function loadFilteredGallery() {
  const q = $("historySearch").value || "";
  const box = $("historyBoxFilter").value || "";
  const res = await api(`/api/history?search=${encodeURIComponent(q)}&box=${encodeURIComponent(box)}&limit=200`);
  const list = res.history || [];
  state.galleryList = list;
  $("historyTotalLabel").textContent = `${list.length} photo(s)`;
  $("galleryGrid").innerHTML = list.length
    ? list
        .map(
          (h, idx) => `
        <div class="gallery-card" data-open-lb="${idx}">
          <img src="/api/history/${h.id}/image?t=${state.previewBust}" alt="${h.filename}" loading="lazy" />
          <div class="gallery-card-body">
            <div class="gallery-card-title" title="${h.filename}">${h.filename}</div>
            <div class="muted">${h.box_name || "No Box"} · ${h.date_taken || "Undated"}</div>
            ${h.location ? `<div class="muted">📍 ${h.location}</div>` : ""}
          </div>
        </div>`
        )
        .join("")
    : `<p class="muted">No saved photos match your search yet.</p>`;

  document.querySelectorAll(".gallery-card[data-open-lb]").forEach((card) => {
    card.onclick = () => {
      state.lightboxIdx = Number(card.dataset.openLb);
      renderLightbox();
    };
  });
}

async function refreshState() {
  try {
    state.data = await api("/api/state");
    render();
  } catch (e) {
    console.error(e);
  }
}

async function refreshNetworkScanners() {
  syncDeviceDropdowns(`<option value="">Searching scanners...</option>`, "");
  try {
    await refreshState();
    const res = await api("/api/scanners/network");
    state.scanners = res.scanners || [];
    renderDeviceOptions();
    render();
  } catch (_) {
    state.scanners = [];
    renderDeviceOptions();
    render();
  }
}

async function saveConfigPatch(patch) {
  state.data = await api("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  render();
}

function pushUndoSnapshot(kind, item) {
  if (!item) return;
  state.undoStack.push({
    kind, // "params" | "restore" | "discard"
    itemId: item.id,
    snapshot: JSON.parse(JSON.stringify(item)),
  });
  if (state.undoStack.length > 30) state.undoStack.shift();
}

async function performUndo() {
  const entry = state.undoStack.pop();
  if (!entry) return;
  if (entry.kind === "discard") {
    const res = await api(`/api/queue/${entry.itemId}/restore-discarded`, { method: "POST" });
    state.selectedId = res.item.id;
    state.previewBust = Date.now();
    await refreshState();
    switchTab("edit");
    showToast("Restored discarded photo");
    return;
  }
  const s = entry.snapshot;
  const p = s.params;
  const patch = {
    auto_crop: p.auto_crop,
    auto_deskew: p.auto_deskew,
    auto_rotate: p.auto_rotate,
    auto_color: p.auto_color,
    rotation_deg: p.rotation_deg,
    fine_angle: p.fine_angle || 0,
    exposure: p.exposure || 0,
    contrast: p.contrast || 0,
    warmth: p.warmth || 0,
    saturation: p.saturation || 0,
    box_name: s.box_name,
    divider_name: s.divider_name,
    date_taken: s.date_taken,
    fuzzy_date: s.fuzzy_date,
    location: s.location,
    keywords: s.keywords,
    description: s.description,
  };
  if (p.crop_rect) patch.crop_rect = p.crop_rect;
  else patch.clear_crop_rect = true;
  if (entry.kind === "restore" && !s.has_restored) {
    patch.clear_restored = true;
  }
  await api(`/api/queue/${entry.itemId}/params`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  state.selectedId = entry.itemId;
  state.previewBust = Date.now();
  await refreshState();
  showToast("Undid last change");
}

async function updateCurrentItem(patch, recordUndo = true) {
  const item = getSelectedItem();
  if (!item) return;
  if (recordUndo) pushUndoSnapshot("params", item);
  const res = await api(`/api/queue/${item.id}/params`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  const idx = state.data.queue.findIndex((i) => i.id === item.id);
  if (idx >= 0) state.data.queue[idx] = res.item;
  state.previewBust = Date.now();
  render();
}

async function runAirScan() {
  const baseUrl = $("networkScannerSelect").value;
  if (!baseUrl) {
    showToast("No scanner selected — click ↻ to search again", 3500);
    return;
  }
  const btn = $("btnAirScan");
  if (btn.disabled) return;
  btn.disabled = true;
  btn.blur();
  const prevText = btn.textContent;
  btn.textContent = "Scanning...";

  if (baseUrl === "__usb__") {
    showToast("Waiting for photo in Z300 feed slot (up to 15s)...", 12000);
    try {
      const res = await api("/api/scan/usb", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dpi: Number($("ctxDpi").value || 300),
          wait_sec: 15.0,
        }),
      });
      if (res.item) {
        state.selectedId = res.item.id;
        state.previewBust = Date.now();
        await refreshState();
        switchTab("edit");
      }
      showToast("Scanned photo from Plustek Z300!");
    } catch (e) {
      showToast(`Z300 scan failed: ${e.message}`, 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = prevText;
    }
    return;
  }

  showToast("Scanning from Wi-Fi scanner...", 8000);
  try {
    const res = await api("/api/scan/network", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        base_url: baseUrl,
        dpi: Number($("ctxDpi").value || 300),
        split_bed: $("chkSplitBed").checked,
      }),
    });
    if (res.added && res.added.length) {
      state.selectedId = res.added[0].id;
      state.previewBust = Date.now();
      await refreshState();
      switchTab("edit");
    }
    showToast(`Scanned ${res.added.length} photo(s)!`);
  } catch (e) {
    showToast(`Scan failed: ${e.message}`, 4500);
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
}

async function simulateScan() {
  const res = await api("/api/scan/simulate", { method: "POST" });
  state.selectedId = res.item.id;
  state.showRaw = false;
  state.previewBust = Date.now();
  await refreshState();
  switchTab("edit");
  showToast("Demo vintage scan added to queue");
}

async function uploadFiles(files) {
  if (!files || !files.length) return;
  const fd = new FormData();
  for (const f of files) fd.append("files", f);
  const res = await api("/api/scan/upload", { method: "POST", body: fd });
  if (res.added && res.added.length) {
    state.selectedId = res.added[0].id;
    state.previewBust = Date.now();
    await refreshState();
    switchTab("edit");
  }
  showToast(`Added ${res.added.length} photo(s)`);
}

async function acceptCurrent(triggerScanAfter = false) {
  const item = getSelectedItem();
  if (!item) return;
  const dc = item.date_check || {};
  if ((dc.status === "mismatch" || dc.status === "suggestion") && dc.suggested_date) {
    const useSuggested = window.confirm(
      `${dc.reason}\n\nClick OK to update EXIF date to "${dc.suggested_date}" before saving, or Cancel to keep "${item.date_taken || "unset"}".`
    );
    if (useSuggested) await updateCurrentItem({ date_taken: dc.suggested_date });
  }
  const res = await api(`/api/queue/${item.id}/accept`, { method: "POST" });
  state.previewBust = Date.now();
  showToast(`Saved! (${res.live_path.split("/").slice(-3).join("/")})`);
  await refreshState();

  const shouldAutoScan = triggerScanAfter || ($("chkAutoScanNext").checked && (state.data?.queue?.length || 0) === 0);
  if (shouldAutoScan && $("networkScannerSelect").value) {
    runAirScan();
  }
}

async function discardCurrent() {
  const item = getSelectedItem();
  if (!item) return;
  pushUndoSnapshot("discard", item);
  await api(`/api/queue/${item.id}`, { method: "DELETE" });
  showToast("Discarded scan (⌘Z to undo)");
  await refreshState();
}

async function aiDescribeCurrent() {
  const item = getSelectedItem();
  if (!item) return;
  showToast("Analyzing photo with Gemini Flash...", 3000);
  try {
    await api(`/api/queue/${item.id}/describe`, { method: "POST" });
    await refreshState();
    showToast("Landmark & keywords updated!");
  } catch (e) {
    showToast(e.message, 4500);
  }
}

async function aiRestoreCurrent() {
  const item = getSelectedItem();
  if (!item) return;
  pushUndoSnapshot("restore", item);
  $("restoreSpinner").classList.remove("hidden");
  try {
    await api(`/api/queue/${item.id}/restore`, { method: "POST" });
    state.previewBust = Date.now();
    await refreshState();
    showToast("Gemini AI restoration complete! (⌘Z to revert)");
  } catch (e) {
    state.undoStack.pop();
    showToast(e.message, 4500);
  } finally {
    $("restoreSpinner").classList.add("hidden");
  }
}

function positionPsCropBox() {
  const box = $("psCropBox");
  const img = $("previewImg");
  const frame = $("previewFrame");
  if (!state.cropMode) {
    box.classList.add("hidden");
    return;
  }
  const r = img.getBoundingClientRect();
  const f = frame.getBoundingClientRect();
  if (r.width < 20 || r.height < 20) return;

  const [x1, y1, x2, y2] = state.psCrop;
  box.style.left = `${r.left - f.left + x1 * r.width}px`;
  box.style.top = `${r.top - f.top + y1 * r.height}px`;
  box.style.width = `${(x2 - x1) * r.width}px`;
  box.style.height = `${(y2 - y1) * r.height}px`;
  box.classList.remove("hidden");
  img.style.transform = `rotate(${-state.psAngle}deg)`;
  $("psCropAngle").value = String(state.psAngle);
  $("psCropAngleVal").textContent = `${state.psAngle}°`;
}

function setupDragCrop() {
  const box = $("psCropBox");
  const img = $("previewImg");
  let drag = null;

  box.onmousedown = (e) => {
    if (!state.cropMode || e.target.closest(".ps-crop-bar")) return;
    e.preventDefault();
    const dir = e.target.dataset?.dir || "move";
    const rect = img.getBoundingClientRect();
    drag = {
      dir,
      startX: e.clientX,
      startY: e.clientY,
      startCrop: [...state.psCrop],
      startAngle: state.psAngle,
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
      imgRect: rect,
    };
  };

  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    if (drag.dir === "rot") {
      const a0 = Math.atan2(drag.startY - drag.cy, drag.startX - drag.cx);
      const a1 = Math.atan2(e.clientY - drag.cy, e.clientX - drag.cx);
      const degDelta = ((a1 - a0) * 180) / Math.PI;
      const next = Math.max(-15, Math.min(15, Math.round((drag.startAngle - degDelta) * 2) / 2));
      state.psAngle = next;
      positionPsCropBox();
      return;
    }
    const dx = (e.clientX - drag.startX) / drag.imgRect.width;
    const dy = (e.clientY - drag.startY) / drag.imgRect.height;
    let [x1, y1, x2, y2] = drag.startCrop;
    const minSize = 0.08;

    if (drag.dir === "move") {
      const w = x2 - x1;
      const h = y2 - y1;
      x1 = Math.max(0, Math.min(1 - w, x1 + dx));
      y1 = Math.max(0, Math.min(1 - h, y1 + dy));
      x2 = x1 + w;
      y2 = y1 + h;
    } else {
      if (drag.dir.includes("w")) x1 = Math.max(0, Math.min(x2 - minSize, x1 + dx));
      if (drag.dir.includes("e")) x2 = Math.min(1, Math.max(x1 + minSize, x2 + dx));
      if (drag.dir.includes("n")) y1 = Math.max(0, Math.min(y2 - minSize, y1 + dy));
      if (drag.dir.includes("s")) y2 = Math.min(1, Math.max(y1 + minSize, y2 + dy));
    }
    state.psCrop = [x1, y1, x2, y2];
    positionPsCropBox();
  });

  window.addEventListener("mouseup", () => {
    drag = null;
  });
  $("previewImg").addEventListener("load", positionPsCropBox);
  window.addEventListener("resize", positionPsCropBox);
}

const TOUR_STEPS = [
  {
    tab: "setup",
    target: ".main-tabs",
    title: "1. Three-Step Workflow",
    body: "Move cleanly through Puffin: 1) Setup & Scan your photos, 2) Edit & tag them in the queue, and 3) Browse or re-edit your permanent archive in History.",
  },
  {
    tab: "setup",
    target: "#setupDeviceCard",
    title: "2. Choose Your Scanner & Input",
    body: "Pick your Wi-Fi AirScan printer, USB scanner, or Hot-Folder. With 'Split Multi-Photo Bed' checked, you can lay 2–4 photos on a flatbed at once.",
  },
  {
    tab: "setup",
    target: "#setupBoxCard",
    title: "3. Box, Date & Sticky Auto-Fixes",
    body: "Enter your Box name, Date, and Location once—every photo inherits them automatically. Auto-Crop, Auto-Deskew, Auto-Rotate, and Auto-Color stay checked across your whole stack.",
  },
  {
    tab: "edit",
    target: ".canvas-toolbar",
    title: "4. Triage Toolbar & Manual Edit",
    body: "Use R to rotate, C for crop, E for color, or click '🎛 Manual Edit' to draw a custom crop directly on the photo and adjust straighten, exposure, contrast, and white balance.",
  },
  {
    tab: "edit",
    target: "#inspectorPane",
    title: "5. Photo Details & Dual Save",
    body: "Add dates, locations, or back-of-photo notes. Puffin checks for date mismatches automatically, and pressing Enter saves both an edited JPEG and an untouched Negative.",
  },
  {
    tab: "history",
    target: "#navTabHistory",
    title: "6. Permanent History & Re-Edit",
    body: "Every scan is saved in your SQLite database forever. Click any photo in History to view it full-screen or re-edit it from its Negative without creating duplicate copies.",
  },
];

let _tourIdx = 0;
let _tourDemoId = null;

async function endVirtualTour() {
  $("tourBackdrop").classList.add("hidden");
  if (_tourDemoId) {
    try {
      await api(`/api/queue/${_tourDemoId}`, { method: "DELETE" });
    } catch (_) {}
    _tourDemoId = null;
    await refreshState();
  }
  switchTab("setup");
}

function _placeTourCard(r) {
  const card = $("tourCard");
  const cw = 330;
  const ch = card.offsetHeight || 195;
  const margin = 14;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let top = r.bottom + margin;
  let left = Math.min(vw - cw - margin, Math.max(margin, r.left));

  // If not enough room below, try above; otherwise place beside or centered below topbar
  if (top + ch > vh - margin) {
    if (r.top - ch - margin >= margin) {
      top = r.top - ch - margin;
    } else if (r.left - cw - margin >= margin) {
      left = r.left - cw - margin;
      top = Math.min(vh - ch - margin, Math.max(margin, r.top));
    } else if (r.right + cw + margin <= vw) {
      left = r.right + margin;
      top = Math.min(vh - ch - margin, Math.max(margin, r.top));
    } else {
      top = Math.max(margin, vh - ch - margin);
    }
  }
  card.style.top = `${Math.round(top)}px`;
  card.style.left = `${Math.round(left)}px`;
}

async function renderTourStep() {
  const step = TOUR_STEPS[_tourIdx];
  if (!step) {
    await endVirtualTour();
    return;
  }

  // Ensure Edit screen has a demo image if queue is empty
  if (step.tab === "edit" && (!state.data?.queue || state.data.queue.length === 0)) {
    const res = await api("/api/scan/simulate", { method: "POST" });
    _tourDemoId = res.item.id;
    state.selectedId = _tourDemoId;
    state.previewBust = Date.now();
    await refreshState();
  }

  switchTab(step.tab);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const el = document.querySelector(step.target);
      if (!el) return;
      const r = el.getBoundingClientRect();
      const pad = 6;
      const sp = $("tourSpotlight");
      sp.style.left = `${Math.max(4, r.left - pad)}px`;
      sp.style.top = `${Math.max(4, r.top - pad)}px`;
      sp.style.width = `${Math.min(window.innerWidth - 8, r.width + pad * 2)}px`;
      sp.style.height = `${Math.min(window.innerHeight - 8, r.height + pad * 2)}px`;

      $("tourStepLabel").textContent = `Step ${_tourIdx + 1} of ${TOUR_STEPS.length}`;
      $("tourTitle").textContent = step.title;
      $("tourBody").textContent = step.body;
      $("btnTourPrev").disabled = _tourIdx === 0;
      $("btnTourNext").textContent = _tourIdx === TOUR_STEPS.length - 1 ? "Finish" : "Next";
      _placeTourCard(r);
    });
  });
}

function startVirtualTour() {
  $("guideModal").classList.add("hidden");
  _tourIdx = 0;
  $("tourBackdrop").classList.remove("hidden");
  renderTourStep();
}

let _welcomeStep = 1;

function renderWelcomeDevices() {
  const scanners = state.scanners || [];
  const usbConnected = !!state.data?.scanner?.connected;
  const devices = [];

  for (const s of scanners) {
    devices.push({
      name: s.model || s.name,
      sub: `Wi-Fi / Ethernet AirScan · ${(s.resolutions || [300]).join(" / ")} DPI`,
      icon_url: s.icon_url || "",
      fallback: "🖨️",
    });
  }
  const BLUE_FOLDER_SVG = `<svg width="20" height="20" viewBox="0 0 24 24" fill="#2563eb"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;
  const USB_SCANNER_SVG = `<svg width="20" height="20" viewBox="0 0 24 24" fill="#2563eb"><path d="M19.8 10.7L4.2 5l-.7 1.9L17.6 12H5c-1.1 0-2 .9-2 2v4c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2v-5.5c0-.8-.5-1.6-1.2-1.8zM7 17H5v-2h2v2z"/></svg>`;

  if (usbConnected) {
    devices.push({
      name: state.data.scanner.model || "Plustek ePhoto Z300",
      sub: "USB Photo Scanner",
      icon_url: "",
      svg: USB_SCANNER_SVG,
    });
  }
  devices.push({
    name: "Hot-Folder & Local File Drop",
    sub: "Always ready — drop JPG/PNG/TIFF files anytime",
    icon_url: "",
    svg: BLUE_FOLDER_SVG,
  });

  const hwCount = scanners.length + (usbConnected ? 1 : 0);
  $("welcomeDeviceCount").textContent = hwCount > 0
    ? `We found ${hwCount} scanner(s) on your network/Mac!`
    : "No network/USB scanner detected yet (Hot-Folder is ready)";

  $("welcomeDeviceList").innerHTML = devices
    .map(
      (d) => `
      <div class="welcome-device-row">
        ${
          d.icon_url
            ? `<img class="welcome-device-icon" src="${d.icon_url}" alt="" onerror="this.style.display='none'" />`
            : `<div class="welcome-device-fallback">${d.svg || "🖨️"}</div>`
        }
        <div>
          <div style="font-weight:600;font-size:13px;">${d.name}</div>
          <div class="muted">${d.sub}</div>
        </div>
      </div>`
    )
    .join("");
}

function renderWelcomeStep() {
  $("wStep1").classList.toggle("hidden", _welcomeStep !== 1);
  $("wStep2").classList.toggle("hidden", _welcomeStep !== 2);
  $("wStep3").classList.toggle("hidden", _welcomeStep !== 3);
  $("btnWelcomePrev").classList.toggle("hidden", _welcomeStep === 1);
  $("btnWelcomeNext").classList.toggle("hidden", _welcomeStep === 3);
  $("btnWelcomeLaunchTour").classList.toggle("hidden", _welcomeStep !== 3);
  if (_welcomeStep === 2) renderWelcomeDevices();
}

function openWelcomeWizard() {
  _welcomeStep = 1;
  $("welcomeGeminiKey").value = "";
  renderWelcomeStep();
  $("welcomeModal").classList.remove("hidden");
}

function openContextGuide() {
  const tab = state.activeTab;
  const guides = {
    setup: {
      title: "Guide: 1. Setup / Scan",
      steps: [
        "<strong>Device Selector:</strong> Pick a <code>[Wi-Fi]</code> AirScan printer, <code>[USB]</code> scanner, or <code>[Folder]</code> Hot-Folder. DPI locks automatically to what your scanner supports.",
        "<strong>Split Multi-Photo Bed:</strong> When scanning on a flatbed, leave a small gap between 2–4 photos and Puffin will split each one into its own queue item.",
        "<strong>Box &amp; Metadata Defaults:</strong> Set your Box name, Divider, Date, Location, and Keywords once—every scanned photo inherits them until you change them.",
        "<strong>Sticky Toggles:</strong> Auto-Crop, Auto-Deskew, Auto-Rotate, and Auto-Color run locally on your Mac for free. Auto-ID (Gemini) is optional (~$0.0002/photo).",
      ],
    },
    edit: {
      title: "Guide: 2. Edit / Process",
      steps: [
        "<strong>Fast Keyboard Triage:</strong> Press <code>R</code> to rotate 90°, <code>C</code> to toggle Auto-Crop, <code>E</code> for Auto-Color, <code>Backspace</code> to discard, and <code>Enter</code> to Save &amp; Next.",
        "<strong>🎛 Manual Edit:</strong> Click <em>Manual Edit</em> in the toolbar to draw a custom crop directly on the photo or adjust Straighten, Exposure, Contrast, White Balance, and Saturation.",
        "<strong>✨ Gemini AI Tools:</strong> Use <em>ID Landmark</em> to auto-tag castles/locations, or <em>AI Restore</em> for scratched, creased, or light-leaked prints.",
        "<strong>Dual Save:</strong> Saving writes your edited JPEG to <code>Scanned Photos/</code> and your untouched original to <code>Negatives/</code>.",
      ],
    },
    history: {
      title: "Guide: 3. History / Gallery",
      steps: [
        "<strong>Permanent Archive:</strong> Every saved photo is indexed in your local SQLite database so you can search by box, date, location, keyword, or notes.",
        "<strong>Full-Screen Lightbox:</strong> Click any photo to view it full-screen and browse neighbors with the bottom thumbnail carousel or <code>←</code> / <code>→</code> keys.",
        "<strong>Non-Destructive Re-Edit:</strong> Click <em>Re-Edit Photo</em> to load the untouched Negative back into Edit / Process. Saving updates the existing photo in place with zero duplicates.",
      ],
    },
  };
  const g = guides[tab] || guides.setup;
  $("guideModalTitle").textContent = g.title;
  $("guideModalBody").innerHTML = g.steps.map((s) => `<div class="guide-step">${s}</div>`).join("");
  $("guideModal").classList.remove("hidden");
}

function initApp() {
  refreshState().then(() => {
    renderDeviceOptions();
    const box = state.data?.config?.session?.box_name;
    if (state.data?.config?.onboarded && box) {
      $("sessionBannerBox").textContent = box;
      $("sessionBanner").classList.remove("hidden");
    }
    if (!state.data?.config?.onboarded) {
      // Wait until user reads the Local Network notice on Slide 1 before browsing Bonjour
      openWelcomeWizard();
    } else {
      refreshNetworkScanners();
    }
  });
  // Auto-check for GitHub updates on every launch
  api("/api/updates/check")
    .then((res) => {
      if (res.update_available) {
        $("launchUpdateText").textContent = `Update available: ${res.message}`;
        $("launchUpdateBanner").classList.remove("hidden");
      }
    })
    .catch(() => {});

  setInterval(refreshState, 3000);
  setupDragCrop();

  // Launch update banner
  $("btnBannerDismissUpdate").onclick = () => $("launchUpdateBanner").classList.add("hidden");
  $("btnBannerApplyUpdate").onclick = async () => {
    $("launchUpdateText").textContent = "Updating from GitHub & restarting...";
    const res = await api("/api/updates/apply", { method: "POST" });
    showToast(res.message, 4000);
  };

  // Tabs
  $("navTabSetup").onclick = () => switchTab("setup");
  $("navTabEdit").onclick = () => switchTab("edit");
  $("navTabHistory").onclick = () => switchTab("history");
  $("btnGoToSetup").onclick = () => switchTab("setup");
  $("btnEditEmptyScan").onclick = runAirScan;

  // Guide Modal & Virtual Tour
  $("btnHelpGuide").onclick = openContextGuide;
  $("btnCloseGuide").onclick = () => $("guideModal").classList.add("hidden");
  $("btnDoneGuide").onclick = () => $("guideModal").classList.add("hidden");
  $("btnStartTour").onclick = startVirtualTour;
  $("btnTourSkip").onclick = endVirtualTour;
  $("btnTourPrev").onclick = () => {
    if (_tourIdx > 0) { _tourIdx -= 1; renderTourStep(); }
  };
  $("btnTourNext").onclick = () => {
    if (_tourIdx < TOUR_STEPS.length - 1) {
      _tourIdx += 1;
      renderTourStep();
    } else {
      endVirtualTour();
    }
  };

  // Welcome Wizard controls
  $("btnWelcomePrev").onclick = () => { if (_welcomeStep > 1) { _welcomeStep -= 1; renderWelcomeStep(); } };
  $("btnWelcomeNext").onclick = () => {
    if (_welcomeStep < 3) {
      _welcomeStep += 1;
      renderWelcomeStep();
      if (_welcomeStep === 2) {
        $("welcomeDeviceCount").textContent = "Scanning for devices...";
        refreshNetworkScanners().then(() => {
          if (_welcomeStep === 2) renderWelcomeDevices();
        });
      }
    }
  };
  $("btnWelcomeSkip").onclick = async () => {
    $("welcomeModal").classList.add("hidden");
    await saveConfigPatch({ onboarded: true });
  };
  $("btnWelcomeLaunchTour").onclick = async () => {
    const key = $("welcomeGeminiKey").value.trim();
    const patch = { onboarded: true };
    if (key) patch.gemini_api_key = key;
    $("welcomeModal").classList.add("hidden");
    await saveConfigPatch(patch);
    startVirtualTour();
  };
  $("btnReopenWelcome").onclick = () => {
    $("settingsModal").classList.add("hidden");
    openWelcomeWizard();
  };

  // Lightbox controls
  $("btnLbClose").onclick = () => {
    state.lightboxIdx = -1;
    $("historyLightbox").classList.add("hidden");
  };
  $("btnLbPrev").onclick = () => {
    if (state.lightboxIdx > 0) { state.lightboxIdx -= 1; renderLightbox(); }
  };
  $("btnLbNext").onclick = () => {
    if (state.lightboxIdx < state.galleryList.length - 1) { state.lightboxIdx += 1; renderLightbox(); }
  };
  $("btnLbReedit").onclick = () => {
    const h = state.galleryList[state.lightboxIdx];
    if (h) reeditHistoryItem(h.id);
  };

  // Session banner
  $("btnBannerContinue").onclick = () => $("sessionBanner").classList.add("hidden");
  $("btnBannerSwitch").onclick = () => {
    $("sessionBanner").classList.add("hidden");
    switchTab("setup");
    $("ctxBox").focus();
    $("ctxBox").select();
  };
  $("btnSetupOpenPhotos").onclick = () =>
    api("/api/open-folder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: "scanned" }) });
  $("btnSetupOpenNegatives").onclick = () =>
    api("/api/open-folder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: "negatives" }) });
  $("btnEditOpenFolder").onclick = () => {
    const it = getSelectedItem();
    api("/api/open-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "box", box_name: it?.box_name, divider_name: it?.divider_name }),
    });
  };
  $("btnHistoryOpenFolder").onclick = () =>
    api("/api/open-folder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: "scanned" }) });
  $("btnExportBox").onclick = () => {
    const box = $("historyBoxFilter").value || "";
    window.location.href = `/api/export-box?box=${encodeURIComponent(box)}`;
    showToast(box ? `Exporting "${box}.zip"...` : "Exporting all Scanned Photos (.zip)...");
  };

  $("btnApplyContext").onclick = async () => {
    state.data = await api("/api/queue/apply-context", { method: "POST" });
    render();
    showToast("Applied defaults to all queued photos");
  };

  // Setup context
  $("ctxBox").onchange = (e) => saveConfigPatch({ box_name: e.target.value });
  $("ctxDivider").onchange = (e) => saveConfigPatch({ divider_name: e.target.value });
  $("ctxDate").onchange = (e) => saveConfigPatch({ default_date: e.target.value });
  $("ctxFuzzyDate").onchange = (e) => saveConfigPatch({ fuzzy_date_label: e.target.value });
  $("ctxLocation").onchange = (e) => saveConfigPatch({ default_location: e.target.value });
  $("ctxKeywords").onchange = (e) => saveConfigPatch({ default_keywords: e.target.value });
  $("ctxDpi").onchange = (e) => saveConfigPatch({ dpi: Number(e.target.value) });

  $("stickyCrop").onchange = (e) => saveConfigPatch({ auto_crop: e.target.checked });
  $("stickyDeskew").onchange = (e) => saveConfigPatch({ auto_deskew: e.target.checked });
  $("stickyRotate").onchange = (e) => saveConfigPatch({ auto_rotate: e.target.checked });
  $("stickyColor").onchange = (e) => saveConfigPatch({ auto_color: e.target.checked });
  $("stickyRedeye").onchange = (e) => saveConfigPatch({ auto_redeye: e.target.checked });
  $("stickyDescribe").onchange = (e) => saveConfigPatch({ auto_describe: e.target.checked });
  $("stickyAutoFeed").onchange = (e) => saveConfigPatch({ auto_feed_usb: e.target.checked });
  $("stickyAutoSave").onchange = (e) => {
    if (e.target.checked) {
      const ok = window.confirm(
        "Auto-Save is in Beta.\n\nPhotos will be automatically cropped, rotated, color-corrected, and saved straight to disk without manual review. Some photos may be missed or have crop/rotation errors and may need to be checked or rescanned.\n\nEnable Auto-Save?"
      );
      if (!ok) {
        e.target.checked = false;
        return;
      }
    }
    saveConfigPatch({ auto_save_usb: e.target.checked });
  };
  $("editAutoFeed").onchange = (e) => saveConfigPatch({ auto_feed_usb: e.target.checked });

  // Scanners & uploads
  $("networkScannerSelect").onchange = (e) => {
    $("setupDeviceSelect").value = e.target.value;
    render();
  };
  $("setupDeviceSelect").onchange = (e) => {
    $("networkScannerSelect").value = e.target.value;
    render();
  };
  $("chkSplitBed").onchange = () => render();
  $("btnRefreshScanners").onclick = refreshNetworkScanners;
  $("btnSetupRefreshScanners").onclick = refreshNetworkScanners;
  $("btnAirScan").onclick = runAirScan;
  $("btnEmptySim").onclick = simulateScan;
  $("fileInput").onchange = (e) => {
    uploadFiles(e.target.files);
    e.target.value = "";
  };

  // Drag & drop on Setup
  const dz = $("dropZone");
  dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("dragover"); };
  dz.ondragleave = () => dz.classList.remove("dragover");
  dz.ondrop = (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    uploadFiles(e.dataTransfer.files);
  };

  // Edit controls
  $("btnToggleRaw").onclick = () => { state.showRaw = !state.showRaw; render(); };
  $("btnRotateLeft").onclick = () => {
    const it = getSelectedItem();
    if (it) updateCurrentItem({ rotation_deg: (it.params.rotation_deg + 270) % 360 });
  };
  $("btnRotateRight").onclick = () => {
    const it = getSelectedItem();
    if (it) updateCurrentItem({ rotation_deg: (it.params.rotation_deg + 90) % 360 });
  };
  $("itemCrop").onchange = (e) => updateCurrentItem({ auto_crop: e.target.checked });
  $("itemDeskew").onchange = (e) => updateCurrentItem({ auto_deskew: e.target.checked });
  $("itemRotate").onchange = (e) => updateCurrentItem({ auto_rotate: e.target.checked });
  $("itemColor").onchange = (e) => updateCurrentItem({ auto_color: e.target.checked });
  $("itemRedeye").onchange = (e) => updateCurrentItem({ auto_redeye: e.target.checked });

  // Manual Edit Drawer & Photoshop Crop Box
  $("btnUndo").onclick = performUndo;
  $("btnToggleManualEdit").onclick = () => {
    state.manualOpen = !state.manualOpen;
    render();
  };
  $("btnModifyCrop").onclick = () => {
    const it = getSelectedItem();
    if (!it) return;
    state.cropMode = !state.cropMode;
    if (state.cropMode) {
      state.psCrop = it.params.crop_rect ? [...it.params.crop_rect] : [0.08, 0.08, 0.92, 0.92];
      state.psAngle = it.params.fine_angle || 0;
    } else {
      $("previewImg").style.transform = "";
    }
    state.previewBust = Date.now();
    render();
  };
  $("psCropAngle").oninput = (e) => {
    state.psAngle = Number(e.target.value);
    positionPsCropBox();
  };
  $("btnApplyPsCrop").onclick = async () => {
    state.cropMode = false;
    $("psCropBox").classList.add("hidden");
    $("previewImg").style.transform = "";
    const norm = state.psCrop.map((v) => Number(v.toFixed(4)));
    await updateCurrentItem({ crop_rect: norm, fine_angle: state.psAngle });
    showToast("Crop & straighten applied!");
  };
  $("btnCancelPsCrop").onclick = () => {
    state.cropMode = false;
    $("psCropBox").classList.add("hidden");
    $("previewImg").style.transform = "";
    state.previewBust = Date.now();
    render();
  };
  $("btnResetManual").onclick = () =>
    updateCurrentItem({
      clear_crop_rect: true,
      fine_angle: 0,
      exposure: 0,
      contrast: 0,
      warmth: 0,
      saturation: 0,
    });

  const bindSlider = (id, key, valId, suffix = "") => {
    const el = $(id);
    el.oninput = () => { $(valId).textContent = `${el.value}${suffix}`; };
    el.onchange = () => updateCurrentItem({ [key]: Number(el.value) });
  };
  bindSlider("slAngle", "fine_angle", "valAngle", "°");
  bindSlider("slExposure", "exposure", "valExposure");
  bindSlider("slContrast", "contrast", "valContrast");
  bindSlider("slWarmth", "warmth", "valWarmth");
  bindSlider("slSaturation", "saturation", "valSaturation");

  // Inspector
  $("itemBox").onchange = (e) => updateCurrentItem({ box_name: e.target.value });
  $("itemDivider").onchange = (e) => updateCurrentItem({ divider_name: e.target.value });
  $("itemDate").onchange = (e) => updateCurrentItem({ date_taken: e.target.value });
  $("itemFuzzyDate").onchange = (e) => updateCurrentItem({ fuzzy_date: e.target.value });
  $("itemLocation").onchange = (e) => updateCurrentItem({ location: e.target.value });
  $("itemKeywords").onchange = (e) => updateCurrentItem({ keywords: e.target.value });
  $("itemDesc").onchange = (e) => updateCurrentItem({ description: e.target.value });

  $("btnAccept").onclick = () => acceptCurrent(false);
  $("btnSaveAndScan").onclick = () => acceptCurrent(true);
  $("btnDiscard").onclick = discardCurrent;
  $("btnAiDescribe").onclick = aiDescribeCurrent;
  $("btnAiRestore").onclick = aiRestoreCurrent;
  $("btnApplySuggestedDate").onclick = () => {
    const dc = getSelectedItem()?.date_check;
    if (dc?.suggested_date) updateCurrentItem({ date_taken: dc.suggested_date });
  };

  // History / Gallery filters
  $("historySearch").oninput = () => loadFilteredGallery();
  $("historyBoxFilter").onchange = () => loadFilteredGallery();

  // Keyboard shortcuts (Lightbox + Edit tab)
  window.addEventListener("keydown", (e) => {
    if (state.lightboxIdx >= 0) {
      if (e.key === "Escape") { state.lightboxIdx = -1; $("historyLightbox").classList.add("hidden"); }
      else if (e.key === "ArrowLeft" && state.lightboxIdx > 0) { state.lightboxIdx -= 1; renderLightbox(); }
      else if (e.key === "ArrowRight" && state.lightboxIdx < state.galleryList.length - 1) { state.lightboxIdx += 1; renderLightbox(); }
      return;
    }
    if (state.activeTab !== "edit") return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      performUndo();
      return;
    }
    const tag = (document.activeElement?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    const item = getSelectedItem();
    if (!item) return;

    if (e.key === "Enter") {
      e.preventDefault();
      if (state.cropMode) $("btnApplyPsCrop").click();
      else acceptCurrent();
    }
    else if (e.key.toLowerCase() === "r") { updateCurrentItem({ rotation_deg: (item.params.rotation_deg + 90) % 360 }); }
    else if (e.key.toLowerCase() === "c") { updateCurrentItem({ auto_crop: !item.params.auto_crop }); }
    else if (e.key.toLowerCase() === "e") { updateCurrentItem({ auto_color: !item.params.auto_color }); }
    else if (e.key === "Backspace") { e.preventDefault(); discardCurrent(); }
  });

  // Settings & Updates
  const openSettings = () => {
    const cfg = state.data?.config;
    if (cfg) {
      $("setPhotoRoot").value = cfg.photo_root_dir || "";
      $("setHotFolder").value = cfg.hot_folder_dir || "";
      $("setHotEnabled").checked = !!cfg.hot_folder_enabled;
      $("setGeminiKey").value = cfg.gemini_api_key || "";
      $("appVersion").textContent = state.data.version || "0.1.0";
    }
    $("settingsModal").classList.remove("hidden");
  };
  $("btnSettings").onclick = openSettings;
  $("btnCloseSettings").onclick = () => $("settingsModal").classList.add("hidden");
  $("btnCancelSettings").onclick = () => $("settingsModal").classList.add("hidden");
  $("btnSaveSettings").onclick = async () => {
    await saveConfigPatch({
      photo_root_dir: $("setPhotoRoot").value,
      hot_folder_dir: $("setHotFolder").value,
      hot_folder_enabled: $("setHotEnabled").checked,
      gemini_api_key: $("setGeminiKey").value,
    });
    $("settingsModal").classList.add("hidden");
    showToast("Settings saved");
  };

  const checkUpdates = async () => {
    openSettings();
    $("updateStatusMsg").textContent = "Checking GitHub for updates...";
    try {
      const res = await api("/api/updates/check");
      $("updateStatusMsg").textContent = res.message;
      $("btnModalApplyUpdate").classList.toggle("hidden", !res.update_available);
    } catch (e) {
      $("updateStatusMsg").textContent = `Update check failed: ${e.message}`;
    }
  };
  $("btnCheckUpdates").onclick = checkUpdates;
  $("btnModalCheckUpdate").onclick = checkUpdates;
  $("btnModalApplyUpdate").onclick = async () => {
    try {
      const res = await api("/api/updates/apply", { method: "POST" });
      $("updateStatusMsg").textContent = res.message;
      showToast(res.message, 4000);
    } catch (e) {
      $("updateStatusMsg").textContent = `Update failed: ${e.message}`;
    }
  };
}

if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", initApp);
} else {
  initApp();
}
