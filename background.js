importScripts("i18n.js");
void initI18n();

const STATIC_USAGE_URL_BY_PROVIDER = {
  cursor: "https://cursor.com/dashboard/spending",
  codex: "https://chatgpt.com/codex/cloud/settings/analytics#usage",
  claude: "https://claude.ai/new#settings/usage",
};

const CLAUDE_USAGE_URL = "https://claude.ai/new#settings/usage";

function isClaudeUsagePageUrl(tabUrl) {
  if (!tabUrl) return false;
  try {
    const u = new URL(tabUrl);
    if (u.hostname !== "claude.ai") return false;
    if (/\/settings\/usage/i.test(u.pathname)) return true;
    if (/settings\/usage/i.test(u.hash || "")) return true;
    return false;
  } catch {
    return false;
  }
}

const DEVIN_ORG_SLUG_KEY = "devinOrgSlug";
const POPUP_PROVIDER_PREFS_KEY = "popupProviderPrefs";
const STORE_KEY = "aiUsageStore";

function devinUsagePageUrl(slug) {
  return `https://app.devin.ai/org/${encodeURIComponent(slug)}/settings/usage`;
}

function isDevinAppHost(hostname) {
  return hostname === "app.devin.ai" || hostname.endsWith(".devin.ai");
}

function isDevinUsagePathname(pathname) {
  const p = (pathname || "").replace(/\/+$/, "") || "";
  if (/\/settings\/usage-and-limits$/i.test(p)) return true;
  if (/\/settings\/usage$/i.test(p)) return true;
  if (/\/settings\/[^/]*usage/i.test(p)) return true;
  if (/^\/org\/[^/]+\/usage(?:-and-limits)?$/i.test(p)) return true;
  return false;
}

function isDevinUsagePageUrl(tabUrl) {
  if (!tabUrl) return false;
  try {
    const u = new URL(tabUrl);
    return isDevinAppHost(u.hostname) && isDevinUsagePathname(u.pathname);
  } catch {
    return false;
  }
}

function isValidDevinSlug(slug) {
  return Boolean(slug) && /^[a-zA-Z0-9_-]+$/.test(slug);
}

async function resolveDevinOrgSlug(stored) {
  let slug = String(stored?.[DEVIN_ORG_SLUG_KEY] ?? "").trim();
  if (!slug) {
    slug = devinOrgSlugFromAppUrl(stored?.[STORE_KEY]?.providers?.devin?.url ?? "") ?? "";
  }
  if (!slug) {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      const fromTab = devinOrgSlugFromAppUrl(tab.url ?? "");
      if (fromTab) {
        slug = fromTab;
        break;
      }
    }
  }
  return isValidDevinSlug(slug) ? slug : "";
}

async function getDevinOrgSlug() {
  return resolveDevinOrgSlug(await chrome.storage.local.get([DEVIN_ORG_SLUG_KEY, STORE_KEY]));
}

/** Devin is opt-in: it stays hidden until the options page enables it. */
function isProviderHiddenFromPrefs(prefs, provider) {
  const visible = prefs?.[provider]?.visible;
  return provider === "devin" ? visible !== true : visible === false;
}

async function getCollectorUrls() {
  const stored = await chrome.storage.local.get(POPUP_PROVIDER_PREFS_KEY);
  const prefs = stored[POPUP_PROVIDER_PREFS_KEY] || {};
  const urls = [];

  for (const [provider, url] of Object.entries(STATIC_USAGE_URL_BY_PROVIDER)) {
    if (isProviderHiddenFromPrefs(prefs, provider)) continue;
    urls.push(url);
  }

  if (!isProviderHiddenFromPrefs(prefs, "devin")) {
    const slug = await getDevinOrgSlug();
    if (slug) urls.push(devinUsagePageUrl(slug));
  }

  return urls;
}

const AUTO_REFRESH_ALARM = "ai-usage-auto-refresh";
const DEFAULT_AUTO_REFRESH_MINUTES = 1;
const MIN_AUTO_REFRESH_MINUTES = 1;
const MAX_AUTO_REFRESH_MINUTES = 120;
const PAUSED_KEY = "aiUsagePaused";
const LEGACY_STORAGE_KEYS = ["dashboardBaseUrl", "dashboardBaseUrls", "ingestToken", "aiUsageLastCommandId"];
const COLLECTOR_SCRIPT_ID = "ai-usage-collector";
const LEGACY_COLLECTOR_SCRIPT_IDS = [COLLECTOR_SCRIPT_ID, "ai-usage-collector-legacy", "content.js"];
const COLLECTOR_MATCHES = [
  "https://cursor.com/*/dashboard/spending*",
  "https://cursor.com/dashboard/spending*",
  "https://chatgpt.com/codex/cloud/settings/analytics*",
  "https://claude.ai/*",
  "https://app.devin.ai/*",
];
let latestStore = { updatedAt: null, providers: {} };
const COLLECTOR_VERSION_KEY = "collectorScriptVersion";

function logBackgroundError(context, error) {
  console.warn(`[AI Usage Monitor] ${context}`, error);
}

function isCollectorTabUrl(url) {
  if (!url) return false;
  try {
    const u = new URL(url);
    if ((u.hostname === "cursor.com" || u.hostname.endsWith(".cursor.com")) && /\/dashboard\/spending/i.test(u.pathname)) return true;
    if ((u.hostname === "chatgpt.com" || u.hostname.endsWith(".chatgpt.com")) && u.pathname.includes("/codex/")) return true;
    if (u.hostname === "claude.ai" && isClaudeUsagePageUrl(url)) return true;
    if (
      (u.hostname === "app.devin.ai" || u.hostname.endsWith(".devin.ai")) &&
      isDevinUsagePathname(u.pathname)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function registerCollectorContentScript() {
  const registered = await chrome.scripting.getRegisteredContentScripts().catch(() => []);
  const registeredIds = registered.map((entry) => entry.id);
  await chrome.scripting.unregisterContentScripts({ ids: LEGACY_COLLECTOR_SCRIPT_IDS }).catch(() => {});
  if (registeredIds.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: registeredIds }).catch(() => {});
  }
  await chrome.scripting.registerContentScripts([
    {
      id: COLLECTOR_SCRIPT_ID,
      js: ["usage-collector.js"],
      matches: COLLECTOR_MATCHES,
      runAt: "document_idle",
    },
  ]);
}

async function reloadCollectorTabsIfVersionChanged() {
  const manifestVersion = chrome.runtime.getManifest().version;
  const stored = await chrome.storage.local.get(COLLECTOR_VERSION_KEY);
  const prev = stored[COLLECTOR_VERSION_KEY];
  if (prev === manifestVersion) return;

  await chrome.storage.local.set({ [COLLECTOR_VERSION_KEY]: manifestVersion });
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (!tab.id || !isCollectorTabUrl(tab.url)) continue;
    try {
      await chrome.tabs.reload(tab.id);
    } catch {
      /* ignore */
    }
  }
}

async function onExtensionReady() {
  await chrome.storage.local.remove(LEGACY_STORAGE_KEYS);
  await registerCollectorContentScript().catch(() => {});
  await reloadCollectorTabsIfVersionChanged();
  await initAutoRefreshAlarm();
  await refreshAllUsagePages().catch((error) => logBackgroundError("initial refresh failed", error));
}

chrome.runtime.onInstalled.addListener(() => {
  void onExtensionReady().catch((error) => logBackgroundError("extension ready failed", error));
});

void getLocalUsageStore()
  .then((store) => {
    latestStore = store;
  })
  .catch(() => {});

chrome.runtime.onStartup.addListener(() => {
  void (async () => {
    await registerCollectorContentScript().catch(() => {});
    void initAutoRefreshAlarm();
    void refreshAllUsagePages().catch((error) => logBackgroundError("startup refresh failed", error));
  })().catch((error) => logBackgroundError("startup handler failed", error));
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes.autoRefreshMinutes) return;
  void initAutoRefreshAlarm();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete" || !tab.url) return;
  if (isCollectorTabUrl(tab.url)) {
    void chrome.tabs.sendMessage(tabId, { type: "AI_USAGE_COLLECT_NOW" }).catch(() => {});
  }
});

async function getAutoRefreshMinutes() {
  const stored = await chrome.storage.local.get("autoRefreshMinutes");
  const n = Number(stored.autoRefreshMinutes);
  if (!Number.isFinite(n) || n < MIN_AUTO_REFRESH_MINUTES || n > MAX_AUTO_REFRESH_MINUTES) {
    return DEFAULT_AUTO_REFRESH_MINUTES;
  }
  return Math.round(n);
}

function scheduleAutoRefreshAlarm(periodMinutes) {
  chrome.alarms.clear(AUTO_REFRESH_ALARM, () => {
    chrome.alarms.create(AUTO_REFRESH_ALARM, {
      delayInMinutes: 0.05,
      periodInMinutes: periodMinutes,
    });
  });
}

async function initAutoRefreshAlarm() {
  const minutes = await getAutoRefreshMinutes();
  scheduleAutoRefreshAlarm(minutes);
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTO_REFRESH_ALARM) {
    void refreshAllUsagePages().catch((error) => logBackgroundError("alarm refresh failed", error));
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "AI_USAGE_REFRESH_NOW") {
    void initI18n()
      .then(() => isPaused())
      .then(async (paused) => {
        if (paused) {
          sendResponse({ ok: false, paused: true, error: t("bg_pausedMustResume") });
          return;
        }
        const urls = await getCollectorUrls();
        sendResponse({ ok: true, started: true, urls });
        void refreshAllUsagePages().catch(() => {});
        if (sender.tab?.id) {
          void chrome.tabs.sendMessage(sender.tab.id, {
            type: "AI_USAGE_REFRESH_STARTED",
            urls,
          });
        }
      })
      .catch(() => {
        sendResponse({ ok: false, error: t("bg_errRefreshStart") });
      });
    return true;
  }

  if (message?.type === "AI_USAGE_GET_PAUSED") {
    void isPaused()
      .then((paused) => sendResponse({ ok: true, paused }))
      .catch(() => sendResponse({ ok: false, paused: false }));
    return true;
  }

  if (message?.type === "AI_USAGE_SET_PAUSED") {
    void setPaused(Boolean(message.paused))
      .then((paused) => sendResponse({ ok: true, paused }))
      .catch(() => sendResponse({ ok: false, error: t("bg_errPauseSave") }));
    return true;
  }

  if (message?.type === "AI_USAGE_GET_STORE") {
    void getLocalUsageStore()
      .then((store) => {
        latestStore = store;
        sendResponse({ ok: true, store });
      })
      .catch(() => sendResponse({ ok: false, store: latestStore }));
    return true;
  }

  if (message?.type === "AI_USAGE_SNAPSHOT") {
    saveLocalSnapshot(message.snapshot)
      .then(() => sendResponse({ ok: true, accepted: true }))
      .catch(() => sendResponse({ ok: false, accepted: false }));
    return true;
  }
});

async function getLocalUsageStore() {
  const stored = await chrome.storage.local.get(STORE_KEY);
  return stored[STORE_KEY] ?? { updatedAt: null, providers: {} };
}

async function saveLocalSnapshot(snapshot) {
  if (!snapshot?.provider) return getLocalUsageStore();
  const current = await getLocalUsageStore();
  const currentProvider = current.providers?.[snapshot.provider];
  const hasMetrics = Array.isArray(snapshot.metrics) && snapshot.metrics.length > 0;
  const currentHasMetrics = Array.isArray(currentProvider?.metrics) && currentProvider.metrics.length > 0;
  if (!hasMetrics && currentHasMetrics) {
    latestStore = current;
    return current;
  }

  const next = {
    updatedAt: new Date().toISOString(),
    providers: {
      ...(current.providers ?? {}),
      [snapshot.provider]: snapshot,
    },
  };
  await chrome.storage.local.set({ [STORE_KEY]: next });
  latestStore = next;
  return next;
}

async function refreshAllUsagePages() {
  if (await isPaused()) return false;
  const urls = await getCollectorUrls();
  for (const url of urls) {
    try {
      await openOrFocusCollectorTab(url);
    } catch (error) {
      logBackgroundError(`refresh failed for ${url}`, error);
    }
  }
  return true;
}

async function isPaused() {
  const stored = await chrome.storage.local.get(PAUSED_KEY);
  return Boolean(stored[PAUSED_KEY]);
}

async function setPaused(paused) {
  await chrome.storage.local.set({ [PAUSED_KEY]: paused });
  return paused;
}

async function openOrFocusCollectorTab(url) {
  const baseNoHash = url.split("#")[0];
  let matching;

  if (isCursorUsageCollectorUrl(baseNoHash)) {
    const cursorTabs = await chrome.tabs.query({ url: "https://cursor.com/*" });
    matching = cursorTabs.find((tab) => isCursorSpendingPageUrl(tab.url));
  } else if (url.includes("claude.ai")) {
    await openOrFocusClaudeCollectorTab();
    return;
  } else if (devinOrgSlugFromAppUrl(baseNoHash)) {
    await openOrFocusDevinCollectorTab(baseNoHash);
    return;
  } else {
    const existing = await chrome.tabs.query({ url: `${originPattern(url)}/*` });
    matching = existing.find((tab) => tab.url?.startsWith(baseNoHash));
  }

  if (matching?.id) {
    await chrome.tabs.reload(matching.id);
    return;
  }

  await openCollectorTab(url);
}

const OPENED_TABS_KEY = "openedCollectorTabs";
const OPENED_TAB_IDLE_MS = 10 * 60 * 1000;

function looksLikeSignInUrl(tabUrl) {
  try {
    const u = new URL(tabUrl);
    return /(?:^|[./_-])(?:auth\w*|log-?in|sign-?in|sign-?up|sso)(?:[./_-]|$)/i.test(u.hostname + u.pathname);
  } catch {
    return false;
  }
}

/**
 * Opens a usage page that has no tab yet. When the service redirects it elsewhere
 * (signed out, for example) the tab never matches the usage URL, so the tab opened
 * last time is remembered and reused instead of adding one per refresh.
 */
async function openCollectorTab(url) {
  const previous = (await getOpenedTabs())[url];
  const tab = previous && (await chrome.tabs.get(previous.id).catch(() => null));

  if (tab) {
    if (!tab.url || tab.status === "loading") return;
    // Until the landing URL is known, a tab someone has looked at may show a page of theirs.
    const visited = tab.active || (tab.lastAccessed ?? 0) > previous.openedAt;
    const stillOurs =
      looksLikeSignInUrl(tab.url) || (previous.landedUrl ? previous.landedUrl === tab.url : !visited);
    if (stillOurs) {
      await rememberOpenedTab(url, { ...previous, landedUrl: tab.url });
      // Leave the tab alone while someone may be signing in there.
      const idle = !tab.active && Date.now() - (tab.lastAccessed ?? 0) > OPENED_TAB_IDLE_MS;
      if (idle) await chrome.tabs.update(tab.id, { url });
      return;
    }
  }

  const created = await createBackgroundTab(url);
  if (created?.id) await rememberOpenedTab(url, { id: created.id, openedAt: created.lastAccessed ?? Date.now() });
}

// Tab ids only mean something until the browser closes, hence session storage (Chrome 102+).
async function getOpenedTabs() {
  const stored = await chrome.storage.session?.get(OPENED_TABS_KEY);
  return stored?.[OPENED_TABS_KEY] ?? {};
}

async function rememberOpenedTab(url, entry) {
  const opened = await getOpenedTabs();
  await chrome.storage.session?.set({ [OPENED_TABS_KEY]: { ...opened, [url]: entry } });
}

async function createBackgroundTab(url) {
  try {
    return await chrome.tabs.create({ url, active: false });
  } catch (error) {
    if (!String(error).includes("No current window")) throw error;

    const normalWindows = await chrome.windows.getAll({ populate: false, windowTypes: ["normal"] }).catch(() => []);
    if (normalWindows.length === 0) {
      const createdWindow = await chrome.windows.create({ url, focused: false });
      return createdWindow.tabs?.[0];
    }
    return chrome.tabs.create({ url, active: false, windowId: normalWindows[0].id });
  }
}

/** pathname が .../dashboard/spending（任意のロケールセグメント付き可） */
function isCursorSpendingPathname(pathname) {
  const p = (pathname || "").replace(/\/+$/, "") || "";
  return /^(\/[a-z]{2}(?:-[A-Z]{2})?)?\/dashboard\/spending$/i.test(p);
}

/** manifest の Cursor 収集 URL と一致するか */
function isCursorUsageCollectorUrl(url) {
  try {
    const u = new URL(url);
    return u.hostname === "cursor.com" && isCursorSpendingPathname(u.pathname);
  } catch {
    return false;
  }
}

/** 既存タブが Cursor の使用量（spending）ページか */
function isCursorSpendingPageUrl(tabUrl) {
  if (!tabUrl) return false;
  try {
    const u = new URL(tabUrl);
    return u.hostname === "cursor.com" && isCursorSpendingPathname(u.pathname);
  } catch {
    return false;
  }
}

function originPattern(url) {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname.replace(/\/[^/]*$/, "")}`;
}

async function openOrFocusClaudeCollectorTab() {
  const claudeTabs = await chrome.tabs.query({ url: "https://claude.ai/*" });
  const usageTab = claudeTabs.find((tab) => isClaudeUsagePageUrl(tab.url));

  if (usageTab?.id) {
    await chrome.tabs.reload(usageTab.id);
    return;
  }

  try {
    await chrome.tabs.create({ url: CLAUDE_USAGE_URL, active: false });
  } catch (error) {
    const message = String(error);
    if (!message.includes("No current window")) throw error;

    const normalWindows = await chrome.windows.getAll({ populate: false, windowTypes: ["normal"] }).catch(() => []);
    if (normalWindows.length === 0) {
      await chrome.windows.create({ url: CLAUDE_USAGE_URL, focused: false });
    } else {
      await chrome.tabs.create({ url: CLAUDE_USAGE_URL, active: false, windowId: normalWindows[0].id });
    }
  }
}

async function openOrFocusDevinCollectorTab(targetUrl) {
  const slug = devinOrgSlugFromAppUrl(targetUrl);
  if (!slug) return;

  const allTabs = await chrome.tabs.query({});
  const usageTab = allTabs.find(
    (tab) => isDevinUsagePageUrl(tab.url) && devinOrgSlugFromAppUrl(tab.url) === slug
  );

  if (usageTab?.id) {
    await chrome.tabs.reload(usageTab.id);
    return;
  }

  await openCollectorTab(targetUrl);
}

function devinOrgSlugFromAppUrl(tabUrl) {
  if (!tabUrl) return null;
  try {
    const u = new URL(tabUrl);
    if (!isDevinAppHost(u.hostname)) return null;
    const m = u.pathname.match(/^\/org\/([^/]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
}
