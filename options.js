const statusEl = document.getElementById("status");
const saveButton = document.getElementById("save");
const providerOrderList = document.getElementById("providerOrderList");
const autoRefreshInput = document.getElementById("autoRefreshMinutesInput");
const autoRefreshPreset = document.getElementById("autoRefreshPreset");
const uiLanguageSelect = document.getElementById("uiLanguage");
const devinOrgSlugInput = document.getElementById("devinOrgSlug");

const PROVIDER_IDS = ["cursor", "codex", "claude", "devin"];

const DEFAULT_PREFS = {
  cursor: { visible: true, order: 1 },
  codex: { visible: true, order: 2 },
  claude: { visible: true, order: 3 },
  devin: { visible: false, order: 4 },
};

const AUTO_REFRESH_PRESETS = [1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90, 120];
const DEFAULT_AUTO_REFRESH_MINUTES = 1;
const MIN_AUTO_REFRESH = 1;
const MAX_AUTO_REFRESH = 120;

const LEGACY_STORAGE_KEYS = ["dashboardBaseUrl", "dashboardBaseUrls", "ingestToken", "aiUsageLastCommandId"];

function rowByProvider(provider) {
  return providerOrderList.querySelector(`[data-provider="${provider}"]`);
}

function readProviderPrefs() {
  const rows = [...providerOrderList.querySelectorAll(".provider-order-row")];
  const result = {};
  rows.forEach((row, index) => {
    const key = row.dataset.provider;
    const checkbox = row.querySelector('input[type="checkbox"]');
    result[key] = {
      visible: Boolean(checkbox?.checked),
      order: index + 1,
    };
  });
  return result;
}

function applyProviderPrefs(prefs) {
  const keys = [...PROVIDER_IDS].sort((a, b) => {
    const orderA = prefs?.[a]?.order ?? DEFAULT_PREFS[a].order;
    const orderB = prefs?.[b]?.order ?? DEFAULT_PREFS[b].order;
    return orderA - orderB;
  });
  const byKey = {};
  for (const k of keys) {
    byKey[k] = rowByProvider(k);
  }
  for (const k of keys) {
    const row = byKey[k];
    if (!row) continue;
    providerOrderList.appendChild(row);
    const v = prefs?.[k] ?? DEFAULT_PREFS[k];
    const checkbox = row.querySelector('input[type="checkbox"]');
    if (checkbox) checkbox.checked = v.visible !== false;
  }
}

function fillAutoRefreshPresetSelect() {
  const selected = autoRefreshPreset.value;
  autoRefreshPreset.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = t("options_presetPlaceholder");
  autoRefreshPreset.appendChild(placeholder);
  for (const m of AUTO_REFRESH_PRESETS) {
    const opt = document.createElement("option");
    opt.value = String(m);
    opt.textContent = t("options_presetMinutes", String(m));
    autoRefreshPreset.appendChild(opt);
  }
  autoRefreshPreset.value = selected;
}

function sanitizeDevinOrgSlug(raw) {
  const input = String(raw ?? "").trim();
  const s = input.match(/^https?:\/\/(?:[a-z0-9-]+\.)*devin\.ai\/org\/([^/?#]+)/i)?.[1] ?? input;
  if (!s) return "";
  return /^[a-zA-Z0-9_-]+$/.test(s) ? s : "";
}

function clampAutoRefreshMinutes(raw) {
  const n = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(n)) return DEFAULT_AUTO_REFRESH_MINUTES;
  return Math.min(MAX_AUTO_REFRESH, Math.max(MIN_AUTO_REFRESH, n));
}

function syncPresetSelectToInput() {
  const v = clampAutoRefreshMinutes(autoRefreshInput.value);
  autoRefreshInput.value = String(v);
  const match = AUTO_REFRESH_PRESETS.includes(v) ? String(v) : "";
  autoRefreshPreset.value = match;
}

function getDragAfterElement(container, y) {
  const rows = [...container.querySelectorAll(".provider-order-row:not(.dragging)")];
  return rows.reduce(
    (closest, child) => {
      const box = child.getBoundingClientRect();
      const offset = y - box.top - box.height / 2;
      if (offset < 0 && offset > closest.offset) {
        return { offset, element: child };
      }
      return closest;
    },
    { offset: Number.NEGATIVE_INFINITY, element: undefined }
  ).element;
}

let draggedRow = null;

function setupDragAndDrop() {
  providerOrderList.addEventListener("dragstart", (e) => {
    if (e.target.closest('input[type="checkbox"]')) {
      e.preventDefault();
      return;
    }
    const row = e.target.closest(".provider-order-row");
    if (!row || !providerOrderList.contains(row)) return;
    draggedRow = row;
    row.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", row.dataset.provider || "");
  });

  providerOrderList.addEventListener("dragend", () => {
    if (draggedRow) draggedRow.classList.remove("dragging");
    draggedRow = null;
    for (const r of providerOrderList.querySelectorAll(".provider-order-row.dragging")) {
      r.classList.remove("dragging");
    }
  });

  providerOrderList.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (!draggedRow) return;
    e.dataTransfer.dropEffect = "move";
    const after = getDragAfterElement(providerOrderList, e.clientY);
    if (after == null) {
      providerOrderList.appendChild(draggedRow);
    } else {
      providerOrderList.insertBefore(draggedRow, after);
    }
  });

  providerOrderList.addEventListener("drop", (e) => {
    e.preventDefault();
  });
}

function setupAutoRefreshControls() {
  autoRefreshPreset.addEventListener("change", () => {
    const v = autoRefreshPreset.value;
    if (v === "") return;
    autoRefreshInput.value = v;
    syncPresetSelectToInput();
  });

  // Clamping waits for "change": rewriting the field per keystroke makes it impossible to clear.
  autoRefreshInput.addEventListener("input", () => {
    const typed = String(Number(autoRefreshInput.value));
    autoRefreshPreset.value = AUTO_REFRESH_PRESETS.map(String).includes(typed) ? typed : "";
  });

  autoRefreshInput.addEventListener("change", syncPresetSelectToInput);
}

function applyAppVersion() {
  const el = document.getElementById("appVersion");
  if (!el) return;
  el.textContent = t("options_version", chrome.runtime.getManifest().version);
}

async function load() {
  await initI18n();
  applyI18n();
  applyAppVersion();
  fillAutoRefreshPresetSelect();
  const stored = await chrome.storage.local.get(["popupProviderPrefs", "autoRefreshMinutes", "uiLanguage", "devinOrgSlug"]);
  uiLanguageSelect.value = stored.uiLanguage || "auto";
  applyProviderPrefs(stored.popupProviderPrefs);
  devinOrgSlugInput.value = stored.devinOrgSlug ?? "";

  const minutes = clampAutoRefreshMinutes(stored.autoRefreshMinutes ?? DEFAULT_AUTO_REFRESH_MINUTES);
  autoRefreshInput.value = String(minutes);
  syncPresetSelectToInput();
}

async function save() {
  const safeMinutes = clampAutoRefreshMinutes(autoRefreshInput.value);
  const nextLanguage = uiLanguageSelect.value;
  const languageChanged = nextLanguage !== getLanguageChoice();

  await chrome.storage.local.set({
    popupProviderPrefs: readProviderPrefs(),
    autoRefreshMinutes: safeMinutes,
    uiLanguage: nextLanguage,
    devinOrgSlug: sanitizeDevinOrgSlug(devinOrgSlugInput.value),
  });
  await chrome.storage.local.remove(LEGACY_STORAGE_KEYS);

  if (languageChanged) {
    await setLanguageChoice(nextLanguage);
    applyI18n();
    applyAppVersion();
    fillAutoRefreshPresetSelect();
  }

  autoRefreshInput.value = String(safeMinutes);
  devinOrgSlugInput.value = sanitizeDevinOrgSlug(devinOrgSlugInput.value);
  syncPresetSelectToInput();

  statusEl.textContent = t("options_saved");
  window.setTimeout(() => {
    statusEl.textContent = "";
  }, 1800);
}

saveButton.addEventListener("click", save);
setupDragAndDrop();
setupAutoRefreshControls();
void load();
