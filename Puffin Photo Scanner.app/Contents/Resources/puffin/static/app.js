const state = {
  data: null,
  scanners: [],
  selectedId: null,
  showRaw: false,
  filmstripTab: "queue", // "queue" | "history"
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

function updateDpiOptions() {
  const sel = $("networkScannerSelect");
  const dpiSel = $("ctxDpi");
  const activeUrl = sel.value;
  const scanner = state.scanners.find((s) => s.base_url === activeUrl);
  const supported = scanner?.resolutions?.length ? scanner.resolutions : [300, 600];
  const currentDpi = Number(state.data?.config?.processing?.dpi || 300);

  dpiSel.innerHTML = supported
    .map((r) => `<option value="${r}">${r} DPI</option>`)
    .join("");

  if (supported.includes(currentDpi)) {
    dpiSel.value = String(currentDpi);
  } else {
    dpiSel.value = String(supported[0]);
  }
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

  // Device pill status
  const activeUrl = $("networkScannerSelect").value;
  const activeScanner = state.scanners.find((s) => s.base_url === activeUrl);
  const pill = document.querySelector(".device-pill");
  if (pill) pill.classList.toggle("connected", !!(activeScanner || d.scanner?.connected));
  updateDpiOptions();

  // Home dashboard info
  const history = d.history || [];
  $("homeDeviceTitle").textContent = activeScanner
    ? activeScanner.model
    : d.scanner?.connected
      ? d.scanner.model
      : "Hot-Folder / File Drop";
  $("homeDeviceSub").textContent = activeScanner
    ? `Connected over network (AirScan · ${$("ctxDpi").value} DPI). Place 1–4 photos on the bed and click Scan.`
    : "Drop photos onto this window, or click Choose Files to begin.";
  $("homeBoxTitle").textContent = sess.box_name || "Default Box";
  $("homeStatsSub").textContent = `${history.length} photo(s) archived in library`;
  $("btnHomeScan").classList.toggle("hidden", !activeScanner);

  // Mom mode toggle
  const momMode = !!proc.mom_mode;
  $("momModeToggle").checked = momMode;
  $("proContextBar").classList.toggle("hidden", momMode);
  $("momContextBar").classList.toggle("hidden", !momMode);

  // Context inputs (avoid overwriting active focus)
  if (document.activeElement !== $("ctxBox")) $("ctxBox").value = sess.box_name || "";
  if (document.activeElement !== $("momBoxInput")) $("momBoxInput").value = sess.box_name || "";
  if (document.activeElement !== $("ctxDivider")) $("ctxDivider").value = sess.divider_name || "";
  if (document.activeElement !== $("ctxDate")) $("ctxDate").value = sess.default_date || "";
  if (document.activeElement !== $("ctxFuzzyDate")) $("ctxFuzzyDate").value = sess.fuzzy_date_label || "";
  if (document.activeElement !== $("ctxLocation")) $("ctxLocation").value = sess.default_location || "";
  if (document.activeElement !== $("ctxKeywords")) $("ctxKeywords").value = sess.default_keywords || "";
  $("ctxDpi").value = String(proc.dpi || 300);

  $("stickyCrop").checked = !!proc.auto_crop;
  $("stickyDeskew").checked = !!proc.auto_deskew;
  $("stickyRotate").checked = !!proc.auto_rotate;
  $("stickyColor").checked = !!proc.auto_color;
  $("stickyDescribe").checked = !!proc.auto_describe;

  // Datalists
  $("boxSuggestions").innerHTML = (d.boxes || []).map((b) => `<option value="${b}">`).join("");
  $("dividerSuggestions").innerHTML = (d.dividers || []).map((v) => `<option value="${v}">`).join("");

  // Queue & Editor
  const queue = d.queue || [];
  const history = d.history || [];
  const item = getSelectedItem();
  state.selectedId = item ? item.id : null;

  $("emptyState").classList.toggle("hidden", !!item);
  $("proEditor").classList.toggle("hidden", !item || momMode);
  $("momEditor").classList.toggle("hidden", !item || !momMode);
  $("filmstrip").classList.toggle("hidden", queue.length === 0 && history.length === 0);

  if (item) {
    const previewUrl = `/api/queue/${item.id}/preview?raw=${state.showRaw}&t=${state.previewBust}`;
    if (momMode) {
      $("momPreviewImg").src = `/api/queue/${item.id}/preview?raw=false&t=${state.previewBust}`;
      $("btnMomUndoCrop").textContent = item.params.auto_crop ? "✂ Undo Crop" : "✂ Re-Apply Crop";
      if (document.activeElement !== $("momNoteInput")) {
        $("momNoteInput").value = item.description || "";
      }
      $("momParsedDateHint").textContent = item.date_taken ? `EXIF Date: ${item.date_taken}` : "Date: unset";
      const dc = item.date_check || {};
      const showDc = dc.status === "mismatch" || dc.status === "suggestion";
      $("momDateCheckBox").classList.toggle("hidden", !showDc);
      if (showDc) {
        $("momDateCheckMsg").textContent = dc.reason;
        $("btnMomApplySuggested").textContent = `Use ${dc.suggested_date}`;
      }
    } else {
      $("previewImg").src = previewUrl;
      $("previewBadge").classList.toggle("hidden", !state.showRaw);
      $("btnToggleRaw").textContent = state.showRaw ? "Show Edited" : "Compare Original";

      $("itemCrop").checked = !!item.params.auto_crop;
      $("itemDeskew").checked = !!item.params.auto_deskew;
      $("itemRotate").checked = !!item.params.auto_rotate;
      $("itemColor").checked = !!item.params.auto_color;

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
  }

  // Filmstrip (Queue or Saved History)
  $("queueCountNum").textContent = String(queue.length);
  $("historyCountNum").textContent = String(history.length);
  $("tabQueue").classList.toggle("active", state.filmstripTab === "queue");
  $("tabHistory").classList.toggle("active", state.filmstripTab === "history");
  $("historySearch").classList.toggle("hidden", state.filmstripTab !== "history");

  if (state.filmstripTab === "queue") {
    $("filmstripItems").innerHTML = queue
      .map(
        (q) => `
        <div class="thumb ${q.id === state.selectedId ? "active" : ""}" data-id="${q.id}" title="${q.original_name}">
          <img src="/api/queue/${q.id}/preview?t=${state.previewBust}" alt="${q.original_name}" />
        </div>`
      )
      .join("");
    document.querySelectorAll(".thumb").forEach((el) => {
      el.onclick = () => {
        state.selectedId = el.dataset.id;
        state.showRaw = false;
        render();
      };
    });
  } else {
    $("filmstripItems").innerHTML = history
      .map(
        (h) => `
        <div class="thumb" data-hist-id="${h.id}" title="Click to re-edit: ${h.filename}">
          <img src="/api/history/${h.id}/image" alt="${h.filename}" />
        </div>`
      )
      .join("");
    document.querySelectorAll(".thumb[data-hist-id]").forEach((el) => {
      el.onclick = async () => {
        const res = await api(`/api/history/${el.dataset.histId}/reedit`, { method: "POST" });
        state.selectedId = res.item.id;
        state.filmstripTab = "queue";
        state.showRaw = false;
        state.previewBust = Date.now();
        await refreshState();
        showToast("Loaded from Saved History (editing from untouched negative)");
      };
    });
  }
}

async function refreshState() {
  try {
    state.data = await api("/api/state");
    render();
  } catch (e) {
    console.error(e);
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

async function refreshNetworkScanners() {
  const sel = $("networkScannerSelect");
  sel.innerHTML = `<option value="">Searching scanners...</option>`;
  try {
    const res = await api("/api/scanners/network");
    state.scanners = res.scanners || [];
    if (!state.scanners.length) {
      sel.innerHTML = `<option value="">Hot-Folder / Local Files</option>`;
    } else {
      sel.innerHTML =
        state.scanners
          .map((s) => `<option value="${s.base_url}">${s.model || s.name}</option>`)
          .join("") + `<option value="">Hot-Folder / Local Files</option>`;
    }
    render();
  } catch (_) {
    state.scanners = [];
    sel.innerHTML = `<option value="">Hot-Folder / Local Files</option>`;
    render();
  }
}

async function runAirScan() {
  const baseUrl = $("networkScannerSelect").value;
  if (!baseUrl) {
    showToast("No Wi-Fi AirScan scanner selected — click ↻ to search again", 3500);
    return;
  }
  const btn = $("btnAirScan");
  const momBtn = $("btnMomAirScan");
  if (btn.disabled) return;
  btn.disabled = true;
  momBtn.disabled = true;
  btn.blur();
  momBtn.blur();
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
    }
    await refreshState();
    showToast(`Scanned ${res.added.length} photo(s)!`);
  } catch (e) {
    showToast(`Scan failed: ${e.message}`, 4500);
  } finally {
    btn.disabled = false;
    momBtn.disabled = false;
    btn.textContent = prevText;
  }
}

async function simulateScan() {
  const res = await api("/api/scan/simulate", { method: "POST" });
  state.selectedId = res.item.id;
  state.showRaw = false;
  state.previewBust = Date.now();
  await refreshState();
  showToast("Simulated vintage scan added to queue");
}

async function uploadFiles(files) {
  if (!files || !files.length) return;
  const fd = new FormData();
  for (const f of files) fd.append("files", f);
  const res = await api("/api/scan/upload", { method: "POST", body: fd });
  if (res.added && res.added.length) {
    state.selectedId = res.added[0].id;
    state.previewBust = Date.now();
  }
  await refreshState();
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
    if (useSuggested) {
      await updateCurrentItem({ date_taken: dc.suggested_date });
    }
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

// Wire events
function initApp() {
  refreshNetworkScanners();
  refreshState().then(() => {
    const box = state.data?.config?.session?.box_name;
    if (box) {
      $("sessionBannerBox").textContent = box;
      $("sessionBanner").classList.remove("hidden");
    }
  });
  setInterval(refreshState, 2500);

  $("btnBannerContinue").onclick = () => $("sessionBanner").classList.add("hidden");
  $("btnBannerSwitch").onclick = () => {
    $("sessionBanner").classList.add("hidden");
    const target = state.data?.config?.processing?.mom_mode ? $("momBoxInput") : $("ctxBox");
    target.focus();
    target.select();
  };
  $("btnApplyContext").onclick = async () => {
    state.data = await api("/api/queue/apply-context", { method: "POST" });
    render();
    showToast("Applied current Box/Divider/Date to all queued photos");
  };

  // Context bar
  $("ctxBox").onchange = (e) => saveConfigPatch({ box_name: e.target.value });
  $("momBoxInput").onchange = (e) => saveConfigPatch({ box_name: e.target.value });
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
  $("momModeToggle").onchange = (e) => saveConfigPatch({ mom_mode: e.target.checked });

  $("tabQueue").onclick = () => { state.filmstripTab = "queue"; render(); };
  $("tabHistory").onclick = () => { state.filmstripTab = "history"; render(); };
  $("historySearch").oninput = async (e) => {
    const q = e.target.value;
    const res = await api(`/api/history?search=${encodeURIComponent(q)}`);
    if (state.data) {
      state.data.history = res.history || [];
      render();
    }
  };

  // Simulators, AirScan & Uploads
  $("networkScannerSelect").onchange = () => render();
  $("btnRefreshScanners").onclick = refreshNetworkScanners;
  $("btnAirScan").onclick = runAirScan;
  $("btnHomeScan").onclick = runAirScan;
  $("btnMomAirScan").onclick = runAirScan;
  $("btnEmptySim").onclick = simulateScan;
  $("btnHomeBrowseHistory").onclick = () => {
    state.filmstripTab = "history";
    $("filmstrip").classList.remove("hidden");
    render();
  };

  // Onboarding guide toggle
  if (localStorage.getItem("puffin_hide_guide") === "1") {
    $("onboardingCard").classList.add("hidden");
  }
  $("btnDismissGuide").onclick = () => {
    $("onboardingCard").classList.add("hidden");
    localStorage.setItem("puffin_hide_guide", "1");
  };
  $("btnHelpGuide").onclick = () => {
    $("onboardingCard").classList.remove("hidden");
    localStorage.removeItem("puffin_hide_guide");
  };

  ["fileInput", "momFileInput", "emptyFileInput"].forEach((id) => {
    $(id).onchange = (e) => {
      uploadFiles(e.target.files);
      e.target.value = "";
    };
  });

  // Drag & Drop
  const dz = $("dropZone");
  dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("dragover"); };
  dz.ondragleave = () => dz.classList.remove("dragover");
  dz.ondrop = (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    uploadFiles(e.dataTransfer.files);
  };

  // Pro Editor controls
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
  $("btnMomApplySuggested").onclick = () => {
    const dc = getSelectedItem()?.date_check;
    if (dc?.suggested_date) updateCurrentItem({ date_taken: dc.suggested_date });
  };

  // Mom Mode controls
  $("btnMomSave").onclick = acceptCurrent;
  $("btnMomDiscard").onclick = discardCurrent;
  $("btnMomRotate").onclick = () => {
    const it = getSelectedItem();
    if (it) updateCurrentItem({ rotation_deg: (it.params.rotation_deg + 90) % 360 });
  };
  $("btnMomUndoCrop").onclick = () => {
    const it = getSelectedItem();
    if (it) updateCurrentItem({ auto_crop: !it.params.auto_crop });
  };
  $("momNoteInput").oninput = (e) => {
    clearTimeout($("momNoteInput")._t);
    const val = e.target.value;
    $("momNoteInput")._t = setTimeout(() => updateCurrentItem({ smart_note: val }), 250);
  };

  // Keyboard shortcuts (only when not typing in an input/textarea)
  window.addEventListener("keydown", (e) => {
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

  // Settings Modal & Updates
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
