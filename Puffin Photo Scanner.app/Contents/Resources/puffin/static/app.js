const state = {
  data: null,
  scanners: [],
  activeTab: "setup", // "setup" | "edit" | "history"
  selectedId: null,
  showRaw: false,
  manualOpen: false,
  dragCropActive: false,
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
  $("homeDeviceSub").textContent = activeScanner
    ? `Connected over network (AirScan · ${$("ctxDpi").value} DPI). Place 1–4 photos on the bed and click Scan Photo.`
    : isUsb
      ? "USB scanner connected. Feed photos into the scanner or Hot-Folder."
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
  state.previewBust = Date.now();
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
  if (usbConnected) {
    devices.push({
      name: state.data.scanner.model || "Plustek ePhoto Z300",
      sub: "USB Photo Scanner",
      icon_url: "",
      fallback: "📷",
    });
  }
  devices.push({
    name: "Hot-Folder & Local File Drop",
    sub: "Always ready — drop JPG/PNG/TIFF files anytime",
    icon_url: "",
    fallback: "📁",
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
            : `<div class="welcome-device-fallback">${d.fallback}</div>`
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
  $("btnWelcomePrev").disabled = _welcomeStep === 1;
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
  refreshNetworkScanners().then(() => {
    if (!$("welcomeModal").classList.contains("hidden") && _welcomeStep === 2) {
      renderWelcomeDevices();
    }
  });
  refreshState().then(() => {
    renderDeviceOptions();
    const box = state.data?.config?.session?.box_name;
    if (box) {
      $("sessionBannerBox").textContent = box;
      $("sessionBanner").classList.remove("hidden");
    }
    if (!localStorage.getItem("puffin_onboarded")) {
      openWelcomeWizard();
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
  $("btnWelcomeNext").onclick = () => { if (_welcomeStep < 3) { _welcomeStep += 1; renderWelcomeStep(); } };
  $("btnWelcomeSkip").onclick = () => {
    localStorage.setItem("puffin_onboarded", "1");
    $("welcomeModal").classList.add("hidden");
  };
  $("btnWelcomeLaunchTour").onclick = async () => {
    const key = $("welcomeGeminiKey").value.trim();
    if (key) await saveConfigPatch({ gemini_api_key: key });
    localStorage.setItem("puffin_onboarded", "1");
    $("welcomeModal").classList.add("hidden");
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
  $("networkScannerSelect").onchange = (e) => {
    $("setupDeviceSelect").value = e.target.value;
    render();
  };
  $("setupDeviceSelect").onchange = (e) => {
    $("networkScannerSelect").value = e.target.value;
    render();
  };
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

  // Keyboard shortcuts (Lightbox + Edit tab)
  window.addEventListener("keydown", (e) => {
    if (state.lightboxIdx >= 0) {
      if (e.key === "Escape") { state.lightboxIdx = -1; $("historyLightbox").classList.add("hidden"); }
      else if (e.key === "ArrowLeft" && state.lightboxIdx > 0) { state.lightboxIdx -= 1; renderLightbox(); }
      else if (e.key === "ArrowRight" && state.lightboxIdx < state.galleryList.length - 1) { state.lightboxIdx += 1; renderLightbox(); }
      return;
    }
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
