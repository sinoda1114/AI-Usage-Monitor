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
const CLAUDE_ORG_ID_KEY = "claudeOrgId";
const CLAUDE_BILLING_REFRESH_KEY = "claudeBillingRefreshAt";
const CLAUDE_ORGS_URL = "https://claude.ai/api/organizations";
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

let claudeOrgChangeInFlight = Promise.resolve();

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes.autoRefreshMinutes) void initAutoRefreshAlarm();
  const orgChange = changes[CLAUDE_ORG_ID_KEY];
  if (orgChange && sanitizeClaudeOrgId(orgChange.oldValue) !== sanitizeClaudeOrgId(orgChange.newValue)) {
    claudeOrgChangeInFlight = claudeOrgChangeInFlight
      .then(onClaudeOrgSelectionChanged)
      .catch((error) => logBackgroundError("Claude organization change failed", error));
  }
});

async function onClaudeOrgSelectionChanged() {
  await saveLocalSnapshot({ provider: "claude", scope: "org-reset" });
  if (await isPaused()) return;
  const stored = await chrome.storage.local.get(POPUP_PROVIDER_PREFS_KEY);
  if (isProviderHiddenFromPrefs(stored[POPUP_PROVIDER_PREFS_KEY], "claude")) return;
  await refreshClaudeUsage();
}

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

  if (message?.type === "AI_USAGE_LIST_CLAUDE_ORGS") {
    if (!sender?.url?.startsWith(chrome.runtime.getURL(""))) {
      sendResponse({ ok: false });
      return false;
    }
    void listClaudeChatOrgs()
      .then((organizations) => sendResponse({ ok: true, organizations }))
      .catch((error) => {
        logBackgroundError("Claude organization list failed", error);
        sendResponse({ ok: false });
      });
    return true;
  }

  if (message?.type === "AI_USAGE_SNAPSHOT") {
    const snapshot = pageSnapshotFromSender(message.snapshot, sender);
    if (!snapshot) {
      sendResponse({ ok: false, accepted: false });
      return false;
    }
    saveLocalSnapshot(snapshot)
      .then(() => sendResponse({ ok: true, accepted: true }))
      .catch(() => sendResponse({ ok: false, accepted: false }));
    return true;
  }
});

const PAGE_SNAPSHOT_HOSTS = {
  cursor: (host) => host === "cursor.com" || host.endsWith(".cursor.com"),
  codex: (host) => host === "chatgpt.com",
  claude: (host) => host === "claude.ai",
  devin: (host) => host === "app.devin.ai" || host.endsWith(".devin.ai"),
};
const PAGE_SNAPSHOT_FIELDS = ["provider", "name", "source", "url", "title", "collectedAt", "metrics", "status", "diagnostic"];

function senderHost(sender) {
  try {
    return new URL(sender?.url).hostname;
  } catch {
    return "";
  }
}

// Page collectors only report what a usage page showed; the internal scopes
// (org-reset, limits, limits-error) and bookkeeping fields stay background-only.
function pageSnapshotFromSender(snapshot, sender) {
  if (sender?.id !== chrome.runtime.id || !sender.tab) return null;
  const provider = snapshot?.provider;
  if (!Object.hasOwn(PAGE_SNAPSHOT_HOSTS, provider) || !PAGE_SNAPSHOT_HOSTS[provider](senderHost(sender))) return null;
  const picked = Object.fromEntries(PAGE_SNAPSHOT_FIELDS.filter((key) => key in snapshot).map((key) => [key, snapshot[key]]));
  if (provider !== "claude") return snapshot.scope == null ? picked : null;
  if (snapshot.scope !== "usage" && snapshot.scope !== "billing") return null;
  const orgId = sanitizeClaudeOrgId(snapshot.orgId);
  return { ...picked, scope: snapshot.scope, ...(orgId ? { orgId } : {}) };
}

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
  if (snapshot.scope === "org-reset") {
    const { [snapshot.provider]: _removed, ...providers } = current.providers ?? {};
    return writeLocalUsageStore({ updatedAt: new Date().toISOString(), providers }, true);
  }
  if (snapshot.provider === "claude" && "selectedOrgId" in snapshot) {
    // A refresh that started before the selection changed must not overwrite the reset.
    const stored = await chrome.storage.local.get(CLAUDE_ORG_ID_KEY);
    if (sanitizeClaudeOrgId(stored[CLAUDE_ORG_ID_KEY]) !== snapshot.selectedOrgId) return current;
    const { selectedOrgId: _selectedOrgId, ...rest } = snapshot;
    snapshot = rest;
  }
  const currentProvider = current.providers?.[snapshot.provider];
  if (snapshot.provider === "claude" && (snapshot.scope === "usage" || snapshot.scope === "billing")) {
    if (currentProvider?.orgId && snapshot.orgId !== currentProvider.orgId) return current;
    const selectedOrgId = await readClaudeOrgSelection();
    if (selectedOrgId && snapshot.orgId !== sanitizeClaudeOrgId(selectedOrgId)) return current;
  }
  const hasMetrics = Array.isArray(snapshot.metrics) && snapshot.metrics.length > 0;
  const currentHasMetrics = Array.isArray(currentProvider?.metrics) && currentProvider.metrics.length > 0;
  // An empty Claude page result must not wipe the stored organization or error reason.
  const keepCurrent = currentHasMetrics || (snapshot.provider === "claude" && currentProvider);
  if (!hasMetrics && keepCurrent && snapshot.scope !== "limits-error") {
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
      const orgChanged = Boolean(currentProvider?.orgId && currentProvider.orgId !== snapshot.orgId);
      const sameOrgProvider = orgChanged ? undefined : currentProvider;
      providerSnapshot = {
        ...sameOrgProvider,
        ...snapshot,
        scope: "usage",
        metrics: [...snapshot.metrics, ...(orgChanged ? [] : previousMetrics.filter((metric) => retainedBillingIds.has(metric.id)))],
        billingCollectedAt: sameOrgProvider?.billingCollectedAt,
        limitsCollectedAt: snapshot.collectedAt,
        apiMetricIds: snapshot.metrics.filter(isLimitMetric).map((metric) => metric.id),
        limitsError: false,
        limitsErrorReason: null,
      };
      if (orgChanged) await chrome.storage.local.remove(CLAUDE_BILLING_REFRESH_KEY);
    } else if (snapshot.scope === "billing") {
      const usageMetrics = previousMetrics.filter((metric) => !isBillingMetric(metric));
      providerSnapshot = {
        ...(usageMetrics.length > 0 ? currentProvider : snapshot),
        metrics: [...usageMetrics, ...snapshot.metrics.filter(isBillingMetric)],
        billingCollectedAt: snapshot.collectedAt,
        orgId: currentProvider?.orgId ?? snapshot.orgId,
        limitsError: currentProvider?.limitsError,
        limitsErrorReason: currentProvider?.limitsErrorReason,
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
        orgId: currentProvider?.orgId ?? snapshot.orgId,
        limitsError: currentProvider?.limitsError,
        limitsErrorReason: currentProvider?.limitsErrorReason,
        collectedAt: keepApiLimits ? currentProvider.limitsCollectedAt : snapshot.collectedAt,
      };
    }
  }
  if (snapshot.provider === "claude" && snapshot.scope === "limits-error") {
    // Without a usable selection, stored values cannot be tied to any organization.
    const selectionMissing = Boolean(snapshot.limitsErrorReason);
    providerSnapshot = { ...snapshot, ...currentProvider, scope: "usage", limitsError: true,
      limitsErrorReason: snapshot.limitsErrorReason ?? null,
      metrics: selectionMissing ? [] : currentProvider?.metrics || [] };
  }

  return writeLocalUsageStore({
    updatedAt: new Date().toISOString(),
    providers: {
      ...(current.providers ?? {}),
      [snapshot.provider]: providerSnapshot,
    },
  });
}

async function writeLocalUsageStore(next, resetsClaudeBilling = false) {
  await chrome.storage.local.set({ [STORE_KEY]: next });
  if (resetsClaudeBilling) await chrome.storage.local.remove(CLAUDE_BILLING_REFRESH_KEY);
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

function sanitizeClaudeOrgId(value) {
  const id = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : "";
}

async function getClaudeJson(url) {
  const response = await fetch(url, { credentials: "include", headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Claude API returned ${response.status}`);
  return response.json();
}

async function fetchClaudeChatOrgs() {
  const organizations = await getClaudeJson(CLAUDE_ORGS_URL);
  if (!Array.isArray(organizations)) throw new Error("Claude organization response is invalid");
  return organizations.filter((item) => sanitizeClaudeOrgId(item?.uuid) === item?.uuid && item.capabilities?.includes("chat"));
}

async function listClaudeChatOrgs() {
  const chatOrgs = await fetchClaudeChatOrgs();
  return chatOrgs.map((org) => ({ uuid: org.uuid, name: typeof org.name === "string" ? org.name.slice(0, 200) : "" }));
}

class ClaudeOrgSelectionError extends Error {
  constructor(reason) {
    super(`Claude organization selection is ${reason === "org-selection-required" ? "required" : "unavailable"}`);
    this.reason = reason;
  }
}

// The extension cannot read which organization the browser has active, so with
// several chat organizations only an explicit, still-valid selection is used.
// A saved selection that no longer matches is never swapped for another organization.
function resolveClaudeChatOrg(chatOrgs, selectedId) {
  if (chatOrgs.length === 0) throw new Error("Claude chat organization not found");
  if (selectedId) {
    const id = sanitizeClaudeOrgId(selectedId);
    const selected = id && chatOrgs.find((org) => org.uuid === id);
    if (selected) return selected;
    throw new ClaudeOrgSelectionError("org-selection-invalid");
  }
  if (chatOrgs.length === 1) return chatOrgs[0];
  throw new ClaudeOrgSelectionError("org-selection-required");
}

async function readClaudeOrgSelection() {
  const stored = await chrome.storage.local.get(CLAUDE_ORG_ID_KEY);
  return stored[CLAUDE_ORG_ID_KEY];
}

async function refreshClaudeLimits(selectedOrgId, org) {
  selectedOrgId ??= await readClaudeOrgSelection();
  org ??= resolveClaudeChatOrg(await fetchClaudeChatOrgs(), selectedOrgId);
  const usage = await getClaudeJson(`${CLAUDE_ORGS_URL}/${encodeURIComponent(org.uuid)}/usage`);
  const modern = claudeMetricsFromLimits(Array.isArray(usage?.limits) ? usage.limits : []);
  const metrics = [...modern, ...claudeMetricsFromLegacyUsage(usage).filter((metric) => !modern.some((m) => m.id === metric.id))];
  if (!metrics.some((metric) => metric.id === "claude-weekly")) throw new Error("Claude weekly usage is unavailable");
  await saveLocalSnapshot({ provider: "claude", scope: "limits", name: "Claude", url: CLAUDE_USAGE_URL, orgId: org.uuid,
    selectedOrgId: sanitizeClaudeOrgId(selectedOrgId), title: "Claude", source: "claude-api", collectedAt: new Date().toISOString(), status: "ok", metrics });
}

/**
 * Returns whether the billing page can be attributed to the organization in use.
 * That page shows whichever organization the browser has active, which only
 * matches when exactly one chat organization is known and it was resolved.
 */
async function refreshClaudeUsage() {
  const selectedOrgId = await readClaudeOrgSelection();
  let chatOrgs = null;
  let org = null;
  try {
    chatOrgs = await fetchClaudeChatOrgs();
    org = resolveClaudeChatOrg(chatOrgs, selectedOrgId);
    await refreshClaudeLimits(selectedOrgId, org);
  } catch (error) {
    logBackgroundError("Claude usage refresh failed", error);
    await saveLocalSnapshot({ provider: "claude", scope: "limits-error", name: "Claude", url: CLAUDE_USAGE_URL,
      source: "claude-api", collectedAt: null, metrics: [], limitsErrorReason: error?.reason ?? null,
      selectedOrgId: sanitizeClaudeOrgId(selectedOrgId) });
  }
  return chatOrgs?.length === 1 && org !== null;
}

async function refreshAllUsagePages({ forceBilling = false } = {}) {
  if (await isPaused()) return false;
  const urls = await getCollectorUrls();
  const store = await getLocalUsageStore();
  const billingRefresh = await chrome.storage.local.get(CLAUDE_BILLING_REFRESH_KEY);
  const billingAge = Date.now() - Math.max(
    Date.parse(store.providers?.claude?.billingCollectedAt ?? "") || 0,
    Number(billingRefresh[CLAUDE_BILLING_REFRESH_KEY]) || 0
  );
  let claudeBillingAttributable = false;
  for (const url of urls) {
    if (url === CLAUDE_USAGE_URL) {
      claudeBillingAttributable = await refreshClaudeUsage();
      continue;
    }
    if (url === CLAUDE_BILLING_URL && !claudeBillingAttributable) continue;
    if (url === CLAUDE_BILLING_URL && !forceBilling && billingAge >= 0 && billingAge < 86400000) continue;
    try {
      await openOrFocusCollectorTab(url);
      if (url === CLAUDE_BILLING_URL) {
        await chrome.storage.local.set({ [CLAUDE_BILLING_REFRESH_KEY]: Date.now() });
      }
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
