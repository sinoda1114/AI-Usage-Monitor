importScripts("i18n.js");
void initI18n();

const STATIC_USAGE_URL_BY_PROVIDER = {
  cursor: "https://cursor.com/dashboard/spending",
  codex: "https://chatgpt.com/settings/usage?tab=overview",
  claude: "https://claude.ai/new#settings/usage",
};

const CLAUDE_USAGE_URL = "https://claude.ai/new#settings/usage";
const CLAUDE_BILLING_URL = "https://claude.ai/new#settings/billing";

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

function isClaudeBillingPageUrl(tabUrl) {
  if (!tabUrl) return false;
  try {
    const u = new URL(tabUrl);
    return u.hostname === "claude.ai" &&
      (/^\/(?:new\/)?settings\/billing\/?$/i.test(u.pathname) || /^#\/?settings\/billing\/?$/i.test(u.hash));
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
  const stored = await chrome.storage.local.get([DEVIN_ORG_SLUG_KEY, POPUP_PROVIDER_PREFS_KEY, STORE_KEY]);
  const slug = await resolveDevinOrgSlug(stored);
  if (!slug) return "";

  const slugSaved = isValidDevinSlug(String(stored[DEVIN_ORG_SLUG_KEY] ?? "").trim());
  if (slugSaved) return slug;

  if (stored[POPUP_PROVIDER_PREFS_KEY]?.devin?.visible === false) return "";
  return slug;
}

function isProviderHiddenFromPrefs(prefs, provider) {
  return prefs?.[provider]?.visible === false;
}

async function getCollectorUrls() {
  const stored = await chrome.storage.local.get(POPUP_PROVIDER_PREFS_KEY);
  const prefs = stored[POPUP_PROVIDER_PREFS_KEY] || {};
  const urls = [];

  for (const [provider, url] of Object.entries(STATIC_USAGE_URL_BY_PROVIDER)) {
    if (isProviderHiddenFromPrefs(prefs, provider)) continue;
    urls.push(url);
    if (provider === "claude") urls.push(CLAUDE_BILLING_URL);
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
  "https://cursor.com/dashboard/billing*",
  "https://cursor.com/v2/billing*",
  "https://chatgpt.com/codex/cloud/settings/analytics*",
  "https://chatgpt.com/settings/usage*",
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
    if (u.hostname === "cursor.com" && isCursorSpendingPathname(u.pathname)) return true;
    if (u.hostname === "chatgpt.com" && (/^\/settings\/usage\/?$/.test(u.pathname) || u.href.includes("/codex/"))) return true;
    if (u.hostname === "claude.ai" && (isClaudeUsagePageUrl(url) || isClaudeBillingPageUrl(url))) return true;
    if (
      (u.hostname === "app.devin.ai" || u.hostname.endsWith(".devin.ai")) &&
      /\/org\/[^/]+\//.test(u.pathname)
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

  let pathname = "";
  try {
    const u = new URL(tab.url);
    if (u.hostname !== "app.devin.ai" && !u.hostname.endsWith(".devin.ai")) return;
    pathname = u.pathname || "";
    if (!/\/org\/[^/]+\//.test(pathname)) return;
    if (!isDevinUsagePathname(pathname)) return;
  } catch {
    return;
  }
  void chrome.tabs.sendMessage(tabId, { type: "AI_USAGE_COLLECT_NOW" }).catch(() => {});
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
        void refreshAllUsagePages({ forceBilling: true }).catch(() => {});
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

let snapshotSaveQueue = Promise.resolve();

function saveLocalSnapshot(snapshot) {
  const save = snapshotSaveQueue.then(() => persistLocalSnapshot(snapshot));
  snapshotSaveQueue = save.catch(() => {});
  return save;
}

async function persistLocalSnapshot(snapshot) {
  if (!snapshot?.provider) return getLocalUsageStore();
  const current = await getLocalUsageStore();
  const currentProvider = current.providers?.[snapshot.provider];
  const hasMetrics = Array.isArray(snapshot.metrics) && snapshot.metrics.length > 0;
  const currentHasMetrics = Array.isArray(currentProvider?.metrics) && currentProvider.metrics.length > 0;
  if (!hasMetrics && currentHasMetrics && snapshot.scope !== "limits-error") {
    latestStore = current;
    return current;
  }

  let providerSnapshot = snapshot;
  if (snapshot.provider === "claude" && hasMetrics) {
    const isBillingMetric = (metric) => metric.id === "claude-monthly-api-credits";
    const isLimitMetric = (metric) => ["claude-weekly", "claude-fable", "claude-current-session", "claude-sonnet", "claude-opus", "claude-cowork", "claude-oauth-apps"].includes(metric.id);
    const retainedBillingIds = new Set(["claude-included-credits", "claude-usage-credits", "claude-monthly-spending", "claude-monthly-api-credits"]);
    const previousMetrics = Array.isArray(currentProvider?.metrics) ? currentProvider.metrics : [];
    if (snapshot.scope === "limits") {
      providerSnapshot = {
        ...currentProvider,
        ...snapshot,
        scope: "usage",
        metrics: [...snapshot.metrics, ...previousMetrics.filter((metric) => retainedBillingIds.has(metric.id))],
        billingCollectedAt: currentProvider?.billingCollectedAt,
        limitsCollectedAt: snapshot.collectedAt,
        apiMetricIds: snapshot.metrics.filter(isLimitMetric).map((metric) => metric.id),
        limitsError: false,
      };
    } else if (snapshot.scope === "billing") {
      const usageMetrics = previousMetrics.filter((metric) => !isBillingMetric(metric));
      providerSnapshot = {
        ...(usageMetrics.length > 0 ? currentProvider : snapshot),
        metrics: [...usageMetrics, ...snapshot.metrics.filter(isBillingMetric)],
        billingCollectedAt: snapshot.collectedAt,
        limitsError: currentProvider?.limitsError,
      };
    } else {
      const keepApiLimits = Boolean(currentProvider?.limitsCollectedAt && !currentProvider?.limitsError);
      const apiIds = new Set(currentProvider?.apiMetricIds ?? previousMetrics.filter((metric) => metric.id === "claude-weekly" || metric.id === "claude-fable").map((metric) => metric.id));
      const pageIds = new Set(snapshot.metrics.map((metric) => metric.id));
      providerSnapshot = {
        ...snapshot,
        metrics: [
          ...snapshot.metrics.filter((metric) => !isBillingMetric(metric) && !(keepApiLimits && apiIds.has(metric.id))),
          ...previousMetrics.filter((metric) => isBillingMetric(metric) || (apiIds.has(metric.id) && (keepApiLimits || (currentProvider?.limitsError && currentProvider?.limitsCollectedAt && !pageIds.has(metric.id))))),
        ],
        billingCollectedAt: currentProvider?.billingCollectedAt,
        limitsCollectedAt: currentProvider?.limitsCollectedAt,
        apiMetricIds: currentProvider?.apiMetricIds,
        limitsError: currentProvider?.limitsError,
        collectedAt: keepApiLimits ? currentProvider.limitsCollectedAt : snapshot.collectedAt,
      };
    }
  }
  if (snapshot.provider === "claude" && snapshot.scope === "limits-error") {
    providerSnapshot = { ...snapshot, ...currentProvider, scope: "usage", limitsError: true,
      metrics: currentProvider?.metrics || [] };
  }

  const next = {
    updatedAt: new Date().toISOString(),
    providers: {
      ...(current.providers ?? {}),
      [snapshot.provider]: providerSnapshot,
    },
  };
  await chrome.storage.local.set({ [STORE_KEY]: next });
  latestStore = next;
  return next;
}

function claudeMetricsFromLimits(limits) {
  const weekly = limits.find((limit) => limit.kind === "weekly_all");
  const fable = limits.find((limit) => limit.kind === "weekly_scoped" && /^fable(?:\s+\d+(?:\.\d+)?)?$/i.test(limit.scope?.model?.display_name || ""));
  function metric(limit, id, label) {
    if (!limit || typeof limit.percent !== "number" || !Number.isFinite(limit.percent) || limit.percent < 0 || limit.percent > 100) return null;
    return { id, label, usedPercentage: limit.percent, resetAt: limit.resets_at || null };
  }
  return [metric(weekly, "claude-weekly", "週間制限"), metric(fable, "claude-fable", "Fable")].filter(Boolean);
}

const CLAUDE_LEGACY_WINDOWS = [
  ["claude-current-session", "現在のセッション", ["five_hour"]],
  ["claude-weekly", "週間制限", ["seven_day"]],
  ["claude-sonnet", "Sonnetのみ", ["seven_day_sonnet"]],
  ["claude-opus", "Opus", ["seven_day_opus"]],
  ["claude-fable", "Fable", ["seven_day_fable", "seven_day_omelette"]],
  ["claude-cowork", "Cowork", ["seven_day_cowork"]],
  ["claude-oauth-apps", "OAuth apps", ["seven_day_oauth_apps"]],
];

function normalizeClaudeUtilization(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n > 0 && n < 1) return Math.round(n * 100);
  return Math.min(100, Math.round(n));
}

function claudeMetricsFromLegacyUsage(usage) {
  return CLAUDE_LEGACY_WINDOWS.flatMap(([id, label, keys]) => {
    const window = keys.map((key) => usage?.[key]).find((value) => value && typeof value === "object");
    const usedPercentage = normalizeClaudeUtilization(window?.utilization);
    return usedPercentage == null ? [] : [{ id, label, usedPercentage, resetAt: window.resets_at || null }];
  });
}

async function refreshClaudeLimits() {
  async function getJson(url) {
    const response = await fetch(url, { credentials: "include", headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Claude API returned ${response.status}`);
    return response.json();
  }
  const organizations = await getJson("https://claude.ai/api/organizations");
  if (!Array.isArray(organizations)) throw new Error("Claude organization response is invalid");
  const org = organizations.find((item) => item?.uuid && item.capabilities?.includes("chat"));
  if (!org) throw new Error("Claude chat organization not found");
  const usage = await getJson(`https://claude.ai/api/organizations/${encodeURIComponent(org.uuid)}/usage`);
  const modern = claudeMetricsFromLimits(Array.isArray(usage?.limits) ? usage.limits : []);
  const metrics = [...modern, ...claudeMetricsFromLegacyUsage(usage).filter((metric) => !modern.some((m) => m.id === metric.id))];
  if (!metrics.some((metric) => metric.id === "claude-weekly")) throw new Error("Claude weekly usage is unavailable");
  await saveLocalSnapshot({ provider: "claude", scope: "limits", name: "Claude", url: CLAUDE_USAGE_URL,
    title: "Claude", source: "claude-api", collectedAt: new Date().toISOString(), status: "ok", metrics });
}

async function refreshAllUsagePages({ forceBilling = false } = {}) {
  if (await isPaused()) return false;
  const urls = await getCollectorUrls();
  const store = await getLocalUsageStore();
  const billingRefresh = await chrome.storage.local.get("claudeBillingRefreshAt");
  const billingAge = Date.now() - Math.max(
    Date.parse(store.providers?.claude?.billingCollectedAt ?? "") || 0,
    Number(billingRefresh.claudeBillingRefreshAt) || 0
  );
  for (const url of urls) {
    if (url === CLAUDE_BILLING_URL && !forceBilling && billingAge >= 0 && billingAge < 86400000) continue;
    try {
      if (url === CLAUDE_USAGE_URL) await refreshClaudeLimits();
      else await openOrFocusCollectorTab(url);
      if (url === CLAUDE_BILLING_URL) {
        await chrome.storage.local.set({ claudeBillingRefreshAt: Date.now() });
      }
    } catch (error) {
      logBackgroundError(`refresh failed for ${url}`, error);
      if (url === CLAUDE_USAGE_URL) {
        await saveLocalSnapshot({ provider: "claude", scope: "limits-error", name: "Claude", url: CLAUDE_USAGE_URL,
          source: "claude-api", collectedAt: null, metrics: [] });
      }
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

let cursorRefreshInFlight = null;

async function openOrFocusCollectorTab(url) {
  if (!isCursorUsageCollectorUrl(url)) return openOrFocusCollectorTabImpl(url);
  if (!cursorRefreshInFlight) {
    cursorRefreshInFlight = openOrFocusCollectorTabImpl(url).finally(() => { cursorRefreshInFlight = null; });
  }
  return cursorRefreshInFlight;
}

async function openOrFocusCollectorTabImpl(url) {
  const baseNoHash = url.split("#")[0];
  let matching;

  if (url === STATIC_USAGE_URL_BY_PROVIDER.codex) {
    const codexTabs = await chrome.tabs.query({ url: "https://chatgpt.com/*" });
    matching = codexTabs.find((tab) => isCodexUsageOverviewUrl(tab.pendingUrl || tab.url));
    if (matching?.pendingUrl && isCodexUsageOverviewUrl(matching.pendingUrl)) return;
  } else if (isCursorUsageCollectorUrl(baseNoHash)) {
    const cursorTabs = await chrome.tabs.query({});
    matching = cursorTabs.find((tab) => isCursorSpendingPageUrl(tab.pendingUrl)) ??
      cursorTabs.find((tab) => isCursorSpendingPageUrl(tab.url));
    if (matching?.pendingUrl && isCursorSpendingPageUrl(matching.pendingUrl)) return;
  } else if (url.includes("claude.ai")) {
    await openOrFocusClaudeCollectorTab(url);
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

  let tab;
  try {
    tab = await chrome.tabs.create({ url, active: false });
  } catch (error) {
    const message = String(error);
    if (!message.includes("No current window")) throw error;

    const normalWindows = await chrome.windows.getAll({ populate: false, windowTypes: ["normal"] }).catch(() => []);

    if (normalWindows.length === 0) {
      const createdWindow = await chrome.windows.create({ url, focused: false });
      tab = createdWindow.tabs?.[0];
    } else {
      tab = await chrome.tabs.create({ url, active: false, windowId: normalWindows[0].id });
    }
  }
}

function isCodexUsageOverviewUrl(tabUrl) {
  if (!tabUrl) return false;
  try {
    const u = new URL(tabUrl);
    const tab = u.searchParams.get("tab");
    return u.hostname === "chatgpt.com" && /^\/settings\/usage\/?$/.test(u.pathname) &&
      (tab === null || tab === "overview");
  } catch {
    return false;
  }
}

/** Cursor の使用量・請求ページの pathname */
function isCursorSpendingPathname(pathname) {
  const p = (pathname || "").replace(/\/+$/, "") || "";
  return /^(?:(\/[a-z]{2}(?:-[A-Z]{2})?)?\/dashboard\/spending|\/dashboard\/billing|\/v2\/billing)$/i.test(p);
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

async function openOrFocusClaudeCollectorTab(targetUrl = CLAUDE_USAGE_URL) {
  const claudeTabs = await chrome.tabs.query({});
  const isTargetPage = isClaudeBillingPageUrl(targetUrl) ? isClaudeBillingPageUrl : isClaudeUsagePageUrl;
  const usageTab = claudeTabs.find((tab) => isTargetPage(tab.pendingUrl || tab.url));

  if (usageTab?.id) {
    if (isTargetPage(usageTab.pendingUrl)) return;
    await chrome.tabs.reload(usageTab.id);
    return;
  }

  try {
    await chrome.tabs.create({ url: targetUrl, active: false });
  } catch (error) {
    const message = String(error);
    if (!message.includes("No current window")) throw error;

    const normalWindows = await chrome.windows.getAll({ populate: false, windowTypes: ["normal"] }).catch(() => []);
    if (normalWindows.length === 0) {
      await chrome.windows.create({ url: targetUrl, focused: false });
    } else {
      await chrome.tabs.create({ url: targetUrl, active: false, windowId: normalWindows[0].id });
    }
  }
}

async function openOrFocusDevinCollectorTab(targetUrl) {
  const slug = devinOrgSlugFromAppUrl(targetUrl);
  if (!slug) return;

  const allTabs = await chrome.tabs.query({});
  const orgTabs = allTabs.filter((tab) => devinOrgSlugFromAppUrl(tab.url ?? "") === slug);
  const usageTab = orgTabs.find((tab) => isDevinUsagePageUrl(tab.url));

  if (usageTab?.id) {
    await chrome.tabs.reload(usageTab.id);
    return;
  }

  if (orgTabs[0]?.id) {
    await chrome.tabs.update(orgTabs[0].id, { url: targetUrl, active: false });
    return;
  }

  try {
    await chrome.tabs.create({ url: targetUrl, active: false });
  } catch (error) {
    const message = String(error);
    if (!message.includes("No current window")) throw error;

    const normalWindows = await chrome.windows.getAll({ populate: false, windowTypes: ["normal"] }).catch(() => []);
    if (normalWindows.length === 0) {
      await chrome.windows.create({ url: targetUrl, focused: false });
    } else {
      await chrome.tabs.create({ url: targetUrl, active: false, windowId: normalWindows[0].id });
    }
  }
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
