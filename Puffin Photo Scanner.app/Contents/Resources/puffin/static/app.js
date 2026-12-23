const state = {
  data: null,
  scanners: [],
  activeTab: "setup", // "setup" | "edit" | "history"
  selectedId: null,
  showRaw: false,
  manualOpen: false,
  dragCropActive: false,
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

function updateDpiOptions() {
  const sel = $("networkScannerSelect");
  const dpiSel = $("ctxDpi");
  const scanner = state.scanners.find((s) => s.base_url === sel.value);
  const supported = scanner?.resolutions?.length ? scanner.resolutions : [300, 600];
  const currentDpi = Number(state.data?.config?.processing?.dpi || 300);

  dpiSel.innerHTML = supported.map((r) => `<option value="${r}">${r} DPI</option>`).join("");
  dpiSel.value = String(supported.includes(currentDpi) ? currentDpi : supported[0]);
  dpiSel.disabled = supported.length <= 1;
  dpiSel.title = supported.length <= 1
    ? `${scanner?.model || "This scanner"} only supports ${supported[0]} DPI over AirScan`
    : "Select scan resolution";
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
  const activeScanner = state.scanners.find((s) => s.base_url === $("networkScannerSelect").value);
  const pill = document.querySelector(".device-pill");
  if (pill) pill.classList.toggle("connected", !!(activeScanner || d.scanner?.connected));
  updateDpiOptions();

  $("homeDeviceTitle").textContent = activeScanner
    ? activeScanner.model
    : d.scanner?.connected
      ? d.scanner.model
      : "Hot-Folder / Local Files";
  $("homeDeviceSub").textContent = activeScanner
    ? `Connected over network (AirScan · ${$("ctxDpi").value} DPI). Place 1–4 photos on the bed and click Scan Photo.`
    : "Drop photos onto this window, or click Choose Files to begin.";
  $("btnAirScan").classList.toggle("hidden", !activeScanner);

  // Setup context inputs
  if (document.activeElement !== $("ctxBox")) $("ctxBox").value = sess.box_name || "";
  if (document.activeElement !== $("ctxDivider")) $("ctxDivider").value = sess.divider_name || "";
  if (document.activeElement !== $("ctxDate")) $("ctxDate").value = sess.default_date || "";
  if (document.activeElement !== $("ctxFuzzyDate")) $("ctxFuzzyDate").value = sess.fuzzy_date_label || "";
  if (document.activeElement !== $("ctxLocation")) $("ctxLocation").value = sess.default_location || "";
  if (document.activeElement !== $("ctxKeywords")) $("ctxKeywords").value = sess.default_keywords || "";

  $("stickyCrop").checked = !!proc.auto_crop;
  $("stickyDeskew").checked = !!proc.auto_deskew;
  $("stickyRotate").checked = !!proc.auto_rotate;
  $("stickyColor").checked = !!proc.auto_color;
  $("stickyDescribe").checked = !!proc.auto_describe;

  $("boxSuggestions").innerHTML = (d.boxes || []).map((b) => `<option value="${b}">`).join("");
  $("dividerSuggestions").innerHTML = (d.dividers || []).map((v) => `<option value="${v}">`).join("");

  // Edit tab
  const item = getSelectedItem();
  state.selectedId = item ? item.id : null;
  $("editEmptyState").classList.toggle("hidden", !!item);
  $("proEditor").classList.toggle("hidden", !item);
  $("filmstrip").classList.toggle("hidden", queue.length === 0);

  if (item) {
    $("previewImg").src = `/api/queue/${item.id}/preview?raw=${state.showRaw}&t=${state.previewBust}`;
    $("previewBadge").classList.toggle("hidden", !state.showRaw);
    $("btnToggleRaw").textContent = state.showRaw ? "Show Edited" : "Compare Original";

    $("itemCrop").checked = !!item.params.auto_crop;
    $("itemDeskew").checked = !!item.params.auto_deskew;
    $("itemRotate").checked = !!item.params.auto_rotate;
    $("itemColor").checked = !!item.params.auto_color;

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

async function loadFilteredGallery() {
  const q = $("historySearch").value || "";
  const box = $("historyBoxFilter").value || "";
  const res = await api(`/api/history?search=${encodeURIComponent(q)}&box=${encodeURIComponent(box)}&limit=200`);
  const list = res.history || [];
  $("historyTotalLabel").textContent = `${list.length} photo(s)`;
  $("galleryGrid").innerHTML = list.length
    ? list
        .map(
          (h) => `
        <div class="gallery-card">
          <img src="/api/history/${h.id}/image" alt="${h.filename}" loading="lazy" />
          <div class="gallery-card-body">
            <div class="gallery-card-title" title="${h.filename}">${h.filename}</div>
            <div class="muted">${h.box_name || "No Box"} · ${h.date_taken || "Undated"}</div>
            ${h.location ? `<div class="muted">📍 ${h.location}</div>` : ""}
            <button class="btn btn-secondary btn-sm" style="margin-top:6px;" data-reedit="${h.id}">Re-Edit from Negative</button>
          </div>
        </div>`
        )
        .join("")
    : `<p class="muted">No saved photos match your search yet.</p>`;

  document.querySelectorAll("button[data-reedit]").forEach((btn) => {
    btn.onclick = async () => {
      const r = await api(`/api/history/${btn.dataset.reedit}/reedit`, { method: "POST" });
      state.selectedId = r.item.id;
      state.showRaw = false;
      state.previewBust = Date.now();
      await refreshState();
      switchTab("edit");
      showToast("Loaded untouched negative for re-editing");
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
  const sel = $("networkScannerSelect");
  sel.innerHTML = `<option value="">Searching scanners...</option>`;
  try {
    const res = await api("/api/scanners/network");
    state.scanners = res.scanners || [];
    sel.innerHTML = state.scanners.length
      ? state.scanners.map((s) => `<option value="${s.base_url}">${s.model || s.name}</option>`).join("") +
        `<option value="">Hot-Folder / Local Files</option>`
      : `<option value="">Hot-Folder / Local Files</option>`;
    render();
  } catch (_) {
    state.scanners = [];
    sel.innerHTML = `<option value="">Hot-Folder / Local Files</option>`;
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

async function updateCurrentItem(patch) {
  const item = getSelectedItem();
  if (!item) return;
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
    showToast("No Wi-Fi AirScan scanner selected — click ↻ to search again", 3500);
    return;
  }
  const btn = $("btnAirScan");
  if (btn.disabled) return;
  btn.disabled = true;
  btn.blur();
  const prevText = btn.textContent;
  btn.textContent = "Scanning...";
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

async function acceptCurrent() {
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
  showToast(`Saved! (${res.live_path.split("/").slice(-3).join("/")})`);
  await refreshState();
}

async function discardCurrent() {
  const item = getSelectedItem();
  if (!item) return;
  await api(`/api/queue/${item.id}`, { method: "DELETE" });
  showToast("Discarded scan");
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
  $("restoreSpinner").classList.remove("hidden");
  try {
    await api(`/api/queue/${item.id}/restore`, { method: "POST" });
    state.previewBust = Date.now();
    await refreshState();
    showToast("Gemini AI restoration complete!");
  } catch (e) {
    showToast(e.message, 4500);
  } finally {
    $("restoreSpinner").classList.add("hidden");
  }
}

function setupDragCrop() {
  const frame = $("previewFrame");
  const overlay = $("cropOverlay");
  const img = $("previewImg");
  let startPt = null;

  frame.onmousedown = (e) => {
    if (!state.dragCropActive) return;
    const rect = img.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) return;
    startPt = { x: e.clientX, y: e.clientY, rect };
    overlay.style.left = `${e.clientX - frame.getBoundingClientRect().left}px`;
    overlay.style.top = `${e.clientY - frame.getBoundingClientRect().top}px`;
    overlay.style.width = "0px";
    overlay.style.height = "0px";
    overlay.classList.remove("hidden");
  };

  window.addEventListener("mousemove", (e) => {
    if (!startPt) return;
    const fRect = frame.getBoundingClientRect();
    const x1 = Math.max(startPt.rect.left, Math.min(startPt.x, e.clientX));
    const y1 = Math.max(startPt.rect.top, Math.min(startPt.y, e.clientY));
    const x2 = Math.min(startPt.rect.right, Math.max(startPt.x, e.clientX));
    const y2 = Math.min(startPt.rect.bottom, Math.max(startPt.y, e.clientY));
    overlay.style.left = `${x1 - fRect.left}px`;
    overlay.style.top = `${y1 - fRect.top}px`;
    overlay.style.width = `${x2 - x1}px`;
    overlay.style.height = `${y2 - y1}px`;
  });

  window.addEventListener("mouseup", async (e) => {
    if (!startPt) return;
    const r = startPt.rect;
    const x1 = Math.max(r.left, Math.min(startPt.x, e.clientX));
    const y1 = Math.max(r.top, Math.min(startPt.y, e.clientY));
    const x2 = Math.min(r.right, Math.max(startPt.x, e.clientX));
    const y2 = Math.min(r.bottom, Math.max(startPt.y, e.clientY));
    startPt = null;
    overlay.classList.add("hidden");
    state.dragCropActive = false;
    frame.classList.remove("cropping");
    $("btnStartDragCrop").textContent = "✂ Draw Crop on Photo";

    if (x2 - x1 > 16 && y2 - y1 > 16) {
      const norm = [
        Number(((x1 - r.left) / r.width).toFixed(4)),
        Number(((y1 - r.top) / r.height).toFixed(4)),
        Number(((x2 - r.left) / r.width).toFixed(4)),
        Number(((y2 - r.top) / r.height).toFixed(4)),
      ];
      await updateCurrentItem({ crop_rect: norm });
      showToast("Custom crop applied!");
    }
  });
}

function initApp() {
  refreshNetworkScanners();
  refreshState().then(() => {
    const box = state.data?.config?.session?.box_name;
    if (box) {
      $("sessionBannerBox").textContent = box;
      $("sessionBanner").classList.remove("hidden");
    }
  });
  setInterval(refreshState, 3000);
  setupDragCrop();

  // Tabs
  $("navTabSetup").onclick = () => switchTab("setup");
  $("navTabEdit").onclick = () => switchTab("edit");
  $("navTabHistory").onclick = () => switchTab("history");
  $("btnGoToSetup").onclick = () => switchTab("setup");

  // Guide Modal
  $("btnHelpGuide").onclick = () => $("guideModal").classList.remove("hidden");
  $("btnCloseGuide").onclick = () => $("guideModal").classList.add("hidden");
  $("btnDoneGuide").onclick = () => $("guideModal").classList.add("hidden");

  // Session banner
  $("btnBannerContinue").onclick = () => $("sessionBanner").classList.add("hidden");
  $("btnBannerSwitch").onclick = () => {
    $("sessionBanner").classList.add("hidden");
    switchTab("setup");
    $("ctxBox").focus();
    $("ctxBox").select();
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
  $("stickyDescribe").onchange = (e) => saveConfigPatch({ auto_describe: e.target.checked });

  // Scanners & uploads
  $("networkScannerSelect").onchange = () => render();
  $("btnRefreshScanners").onclick = refreshNetworkScanners;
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

  // Manual Edit Drawer
  $("btnToggleManualEdit").onclick = () => {
    state.manualOpen = !state.manualOpen;
    render();
  };
  $("btnStartDragCrop").onclick = () => {
    state.dragCropActive = !state.dragCropActive;
    $("previewFrame").classList.toggle("cropping", state.dragCropActive);
    $("btnStartDragCrop").textContent = state.dragCropActive ? "Click & Drag on Photo..." : "✂ Draw Crop on Photo";
  };
  $("btnClearCropRect").onclick = () => updateCurrentItem({ clear_crop_rect: true });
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

  $("btnAccept").onclick = acceptCurrent;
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

  // Keyboard shortcuts (only in Edit tab when not typing)
  window.addEventListener("keydown", (e) => {
    if (state.activeTab !== "edit") return;
    const tag = (document.activeElement?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    const item = getSelectedItem();
    if (!item) return;

    if (e.key === "Enter") { e.preventDefault(); acceptCurrent(); }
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
