import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../background.js", import.meta.url), "utf8");
const usageUrl = "https://claude.ai/new#settings/usage";
const billingUrl = "https://claude.ai/new#settings/billing";

function backgroundWithTabs(initialTabs = [], stored = {}, fetchImpl = async () => { throw new Error("未ログイン"); }) {
  const tabs = initialTabs.map((tab) => ({ ...tab }));
  const calls = { create: [], reload: [] };
  const event = () => ({ addListener() {} });
  const sandbox = {
    console: { ...console, warn() {} }, URL, Date, fetch: fetchImpl,
    importScripts() {}, initI18n: async () => {},
    chrome: {
      runtime: { onInstalled: event(), onStartup: event(), onMessage: event() },
      storage: {
        onChanged: event(),
        local: { get: async () => stored, set: async (patch) => { Object.assign(stored, patch); }, remove: async () => {} },
      },
      alarms: { onAlarm: event(), clear() {}, create() {} },
      tabs: {
        onUpdated: event(),
        query: async ({ url } = {}) => tabs.filter((tab) => !url ||
          [tab.url, tab.pendingUrl].some((value) => value?.startsWith(url.replace(/\*$/, "")))),
        reload: async (id) => { calls.reload.push(id); },
        create: async (options) => {
          calls.create.push({ ...options });
          const tab = { id: tabs.length + 100, ...options };
          tabs.push(tab);
          return tab;
        },
        sendMessage: async () => {},
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { sandbox, tabs, calls };
}

// The billing page cannot be attributed unless exactly one chat organization is known.
const singleOrgFetch = async (url) => url.endsWith("/organizations")
  ? { ok: true, json: async () => [{ uuid: "solo-org", capabilities: ["chat"] }] }
  : { ok: false, status: 500 };

test("Claudeを表示するとusageとbillingの両方を取得する", async () => {
  const { sandbox } = backgroundWithTabs();
  const urls = await sandbox.getCollectorUrls();
  assert.equal(urls.filter((url) => url === usageUrl).length, 1);
  assert.equal(urls.filter((url) => url === billingUrl).length, 1);
});

test("Claude非表示では請求タブも作成しない", async () => {
  const { sandbox } = backgroundWithTabs([], { popupProviderPrefs: { claude: { visible: false } } });
  const urls = await sandbox.getCollectorUrls();
  assert.equal(urls.some((url) => url.startsWith("https://claude.ai/")), false);
});

for (const suffix of ["new#settings/billing", "settings/billing", "new/settings/billing"]) {
  test(`既存請求画面を再利用する: ${suffix}`, async () => {
    const { sandbox, calls } = backgroundWithTabs([
      { id: 1, url: usageUrl }, { id: 2, url: `https://claude.ai/${suffix}` },
    ]);
    await sandbox.openOrFocusCollectorTab(billingUrl);
    assert.deepEqual(calls, { create: [], reload: [2] });
    assert.equal(sandbox.isCollectorTabUrl(`https://claude.ai/${suffix}`), true);
  });
}

test("usageとbillingを反復取得しても会話タブを触らず各1枚を再利用する", async () => {
  const { sandbox, tabs, calls } = backgroundWithTabs([{ id: 1, url: "https://claude.ai/chat/existing" }]);
  for (let i = 0; i < 4; i++) {
    await sandbox.openOrFocusCollectorTab(usageUrl);
    await sandbox.openOrFocusCollectorTab(billingUrl);
  }
  assert.equal(tabs.length, 3);
  assert.deepEqual(calls.create, [{ url: usageUrl, active: false }, { url: billingUrl, active: false }]);
  assert.equal(calls.reload.includes(1), false);
});

test("請求へ移動中のタブはpendingUrlを再利用する", async () => {
  const { sandbox, calls } = backgroundWithTabs([{ id: 5, pendingUrl: billingUrl }]);
  await sandbox.openOrFocusCollectorTab(billingUrl);
  assert.deepEqual(calls, { create: [], reload: [] });
});

test("billingをusageと誤認せず偽ホストも対象外にする", () => {
  const { sandbox } = backgroundWithTabs();
  assert.equal(sandbox.isClaudeUsagePageUrl(billingUrl), false);
  assert.equal(sandbox.isCollectorTabUrl("https://claude.ai.evil.example/settings/billing"), false);
  assert.equal(sandbox.isCollectorTabUrl("https://claude.ai/chat/existing"), false);
});

test("自動巡回は取得済み請求情報を24時間保持し手動更新では再取得する", async () => {
  const { sandbox, calls } = backgroundWithTabs([
    { id: 1, url: usageUrl }, { id: 2, url: billingUrl },
  ], { popupProviderPrefs: { cursor: { visible: false }, codex: { visible: false }, devin: { visible: false } },
    aiUsageStore: { providers: { claude: { billingCollectedAt: new Date().toISOString() } } } }, singleOrgFetch);
  await sandbox.refreshAllUsagePages();
  assert.deepEqual(calls.reload, []);
  await sandbox.refreshAllUsagePages({ forceBilling: true });
  assert.deepEqual(calls.reload, [2]);
});

test("24時間経過した請求情報は自動更新する", async () => {
  const { sandbox, calls } = backgroundWithTabs([{ id: 2, url: billingUrl }], {
    popupProviderPrefs: { cursor: { visible: false }, codex: { visible: false }, devin: { visible: false } },
    aiUsageStore: { providers: { claude: { billingCollectedAt: new Date(Date.now() - 86400001).toISOString() } } },
  }, singleOrgFetch);
  await sandbox.refreshAllUsagePages();
  assert.ok(calls.reload.includes(2));
});

test("未リンクなどで指標がなくても請求画面を毎分再読み込みしない", async () => {
  const { sandbox, calls } = backgroundWithTabs([{ id: 2, url: billingUrl }], {
    popupProviderPrefs: { cursor: { visible: false }, codex: { visible: false }, devin: { visible: false } },
  }, singleOrgFetch);
  await sandbox.refreshAllUsagePages();
  await sandbox.refreshAllUsagePages();
  assert.deepEqual(calls.reload.filter((id) => id === 2), [2]);
  await sandbox.refreshAllUsagePages({ forceBilling: true });
  assert.deepEqual(calls.reload.filter((id) => id === 2), [2, 2]);
});

test("Claude週間とFableをAPIで取得し使用量タブを開かず既存情報を保持する", async () => {
  const responses = [
    [{ uuid: "test-org", capabilities: ["chat"] }],
    { limits: [
      { kind: "weekly_all", percent: 43, resets_at: "2026-11-14T16:00:00Z" },
      { kind: "weekly_scoped", percent: 63, resets_at: "2026-11-14T16:00:00Z", scope: { model: { display_name: "Fable" } } },
    ] },
  ];
  const requests = [];
  const stored = {
    popupProviderPrefs: { cursor: { visible: false }, codex: { visible: false }, devin: { visible: false } },
    aiUsageStore: { providers: { claude: { metrics: [{ id: "claude-usage-credits", detail: "$5" }, { id: "claude-monthly-api-credits", detail: "$200" }], billingCollectedAt: new Date().toISOString() } } },
  };
  const { sandbox, calls } = backgroundWithTabs([], stored, async (url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => responses.shift() };
  });
  await sandbox.refreshAllUsagePages();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.credentials, "include");
  assert.equal(calls.create.some((tab) => tab.url === usageUrl), false);
  const metrics = stored.aiUsageStore.providers.claude.metrics;
  assert.equal(metrics.find((m) => m.id === "claude-weekly")?.usedPercentage, 43);
  assert.equal(metrics.find((m) => m.id === "claude-fable")?.usedPercentage, 63);
  assert.equal(metrics.find((m) => m.id === "claude-usage-credits")?.detail, "$5");
  assert.equal(metrics.find((m) => m.id === "claude-monthly-api-credits")?.detail, "$200");
});

test("認証エラーでは使用量タブを開かず既存の取得値を保持する", async () => {
  const stored = { popupProviderPrefs: { cursor: { visible: false }, codex: { visible: false }, devin: { visible: false } },
    aiUsageStore: { providers: { claude: { metrics: [{ id: "claude-weekly", usedPercentage: 43 }], billingCollectedAt: new Date().toISOString() } } } };
  const { sandbox, calls } = backgroundWithTabs([], stored, async () => ({ ok: false, status: 401 }));
  await sandbox.refreshAllUsagePages();
  assert.equal(calls.create.some((tab) => tab.url === usageUrl), false);
  assert.equal(stored.aiUsageStore.providers.claude.metrics[0].usedPercentage, 43);
  assert.equal(stored.aiUsageStore.providers.claude.limitsError, true);
});

test("従来形式のAPIから週間とFableを取得する", async () => {
  const responses = [[{ uuid: "test-org", capabilities: ["chat"] }], {
    seven_day: { utilization: 11, resets_at: "2099-02-14T16:59:59Z" },
    seven_day_fable: { utilization: 2, resets_at: "2099-02-14T16:59:59Z" },
  }];
  const stored = {};
  const { sandbox } = backgroundWithTabs([], stored, async () => ({ ok: true, json: async () => responses.shift() }));
  await sandbox.refreshClaudeLimits();
  const metrics = stored.aiUsageStore.providers.claude.metrics;
  assert.equal(metrics.find((m) => m.id === "claude-weekly")?.usedPercentage, 11);
  assert.equal(metrics.find((m) => m.id === "claude-fable")?.usedPercentage, 2);
});

test("Fableが不正でも正常な週間使用率を更新する", async () => {
  const responses = [[{ uuid: "test-org", capabilities: ["chat"] }], { limits: [
    { kind: "weekly_all", percent: 35 },
    { kind: "weekly_scoped", percent: null, scope: { model: { display_name: "Fable 5" } } },
  ] }];
  const stored = {};
  const { sandbox } = backgroundWithTabs([], stored, async () => ({ ok: true, json: async () => responses.shift() }));
  await sandbox.refreshClaudeLimits();
  assert.equal(stored.aiUsageStore.providers.claude.metrics[0].usedPercentage, 35);
  assert.equal(stored.aiUsageStore.providers.claude.metrics.length, 1);
});

test("バージョン付きのFableも取得する", async () => {
  const responses = [[{ uuid: "test-org", capabilities: ["chat"] }], { limits: [
    { kind: "weekly_all", percent: 35 },
    { kind: "weekly_scoped", percent: 18, scope: { model: { display_name: "Fable 5" } } },
  ] }];
  const stored = {};
  const { sandbox } = backgroundWithTabs([], stored, async () => ({ ok: true, json: async () => responses.shift() }));
  await sandbox.refreshClaudeLimits();
  assert.equal(stored.aiUsageStore.providers.claude.metrics.find(m => m.id === "claude-fable").usedPercentage, 18);
});

test("API取得失敗中は使用量ページの新しい週間とFableを採用する", async () => {
  const responses = [[{ uuid: "test-org", capabilities: ["chat"] }], { limits: [
    { kind: "weekly_all", percent: 30 },
    { kind: "weekly_scoped", percent: 10, scope: { model: { display_name: "Fable" } } },
  ] }];
  const stored = {};
  let fail = false;
  const { sandbox } = backgroundWithTabs([], stored, async () => fail
    ? { ok: false, status: 401 }
    : { ok: true, json: async () => responses.shift() });
  await sandbox.refreshClaudeLimits();
  fail = true;
  await sandbox.refreshAllUsagePages();
  assert.equal(stored.aiUsageStore.providers.claude.limitsError, true);
  const collectedAt = "2099-01-01T00:00:00.000Z";
  await sandbox.saveLocalSnapshot({ provider: "claude", scope: "usage", name: "Claude", orgId: "test-org", collectedAt, metrics: [
    { id: "claude-weekly", usedPercentage: 55 },
    { id: "claude-fable", usedPercentage: 25 },
  ] });
  const claude = stored.aiUsageStore.providers.claude;
  assert.equal(claude.metrics.find((m) => m.id === "claude-weekly")?.usedPercentage, 55);
  assert.equal(claude.metrics.find((m) => m.id === "claude-fable")?.usedPercentage, 25);
  assert.equal(claude.collectedAt, collectedAt);
});

test("API取得が正常なら使用量ページの週間とFableでAPI値を上書きしない", async () => {
  const responses = [[{ uuid: "test-org", capabilities: ["chat"] }], { limits: [{ kind: "weekly_all", percent: 30 }] }];
  const stored = {};
  const { sandbox } = backgroundWithTabs([], stored, async () => ({ ok: true, json: async () => responses.shift() }));
  await sandbox.refreshClaudeLimits();
  await sandbox.saveLocalSnapshot({ provider: "claude", scope: "usage", name: "Claude", orgId: "test-org", collectedAt: "2000-01-01T00:00:00.000Z",
    metrics: [{ id: "claude-weekly", usedPercentage: 99 }] });
  assert.equal(stored.aiUsageStore.providers.claude.metrics.find((m) => m.id === "claude-weekly")?.usedPercentage, 30);
});

test("従来形式のAPIが返すセッションやモデル別の値を新しい値として保持する", async () => {
  const reset = "2099-02-14T16:59:59Z";
  const responses = [[{ uuid: "test-org", capabilities: ["chat"] }], {
    five_hour: { utilization: 17, resets_at: reset },
    seven_day: { utilization: 0.4, resets_at: reset },
    seven_day_sonnet: { utilization: 5, resets_at: reset },
    seven_day_opus: { utilization: 6, resets_at: reset },
    seven_day_omelette: { utilization: 2, resets_at: reset },
    seven_day_cowork: { utilization: 3, resets_at: reset },
    seven_day_oauth_apps: { utilization: 4, resets_at: reset },
  }];
  const stored = { aiUsageStore: { providers: { claude: { metrics: [
    { id: "claude-current-session", usedPercentage: 90 },
    { id: "claude-sonnet", usedPercentage: 90 },
  ] } } } };
  const { sandbox } = backgroundWithTabs([], stored, async () => ({ ok: true, json: async () => responses.shift() }));
  await sandbox.refreshClaudeLimits();
  const byId = Object.fromEntries(stored.aiUsageStore.providers.claude.metrics.map((m) => [m.id, m]));
  assert.equal(byId["claude-current-session"]?.usedPercentage, 17);
  assert.equal(byId["claude-current-session"]?.resetAt, reset);
  assert.equal(byId["claude-weekly"]?.usedPercentage, 40);
  assert.equal(byId["claude-sonnet"]?.usedPercentage, 5);
  assert.equal(byId["claude-opus"]?.usedPercentage, 6);
  assert.equal(byId["claude-fable"]?.usedPercentage, 2);
  assert.equal(byId["claude-cowork"]?.usedPercentage, 3);
  assert.equal(byId["claude-oauth-apps"]?.usedPercentage, 4);
  assert.equal(stored.aiUsageStore.providers.claude.metrics.length, 7);
});

test("新形式と従来形式が混在する応答では新形式の週間を優先し従来形式で補う", async () => {
  const responses = [[{ uuid: "test-org", capabilities: ["chat"] }], {
    limits: [{ kind: "weekly_all", percent: 30 }],
    five_hour: { utilization: 17 },
    seven_day: { utilization: 99 },
  }];
  const stored = {};
  const { sandbox } = backgroundWithTabs([], stored, async () => ({ ok: true, json: async () => responses.shift() }));
  await sandbox.refreshClaudeLimits();
  const byId = Object.fromEntries(stored.aiUsageStore.providers.claude.metrics.map((m) => [m.id, m]));
  assert.equal(byId["claude-weekly"]?.usedPercentage, 30);
  assert.equal(byId["claude-current-session"]?.usedPercentage, 17);
});

function claudeOnlyStore(metrics = []) {
  return {
    popupProviderPrefs: { cursor: { visible: false }, codex: { visible: false }, devin: { visible: false } },
    aiUsageStore: { providers: { claude: { metrics, billingCollectedAt: new Date().toISOString() } } },
  };
}

test("chat可能な組織が1つなら他の組織が混ざっていてもその組織の使用量を取得する", async () => {
  const requests = [];
  const stored = {};
  const responses = [
    [{ uuid: "api-only-org", capabilities: ["api"] }, { uuid: "chat-org", capabilities: ["chat", "claude_pro"] }],
    { limits: [{ kind: "weekly_all", percent: 21 }] },
  ];
  const { sandbox } = backgroundWithTabs([], stored, async (url) => {
    requests.push(url);
    return { ok: true, json: async () => responses.shift() };
  });
  await sandbox.refreshClaudeLimits();
  assert.deepEqual(requests, [
    "https://claude.ai/api/organizations",
    "https://claude.ai/api/organizations/chat-org/usage",
  ]);
  assert.equal(stored.aiUsageStore.providers.claude.metrics.find((m) => m.id === "claude-weekly")?.usedPercentage, 21);
});

for (const [name, usage] of [
  ["新形式", { limits: [{ kind: "weekly_all", percent: 77 }] }],
  ["従来形式", { seven_day: { utilization: 77 } }],
]) {
  test(`chat可能な組織が複数なら${name}でも使用量を取得せず、どの組織か分からない既存値も表示しない`, async () => {
    const requests = [];
    const warnings = [];
    const stored = claudeOnlyStore([{ id: "claude-weekly", usedPercentage: 43 }]);
    const { sandbox, calls } = backgroundWithTabs([], stored, async (url) => {
      requests.push(url);
      return { ok: true, json: async () => url.endsWith("/organizations")
        ? [{ uuid: "secret-org-a", capabilities: ["chat"] }, { uuid: "secret-org-b", capabilities: ["chat"] }]
        : usage };
    });
    sandbox.console = { ...console, warn: (...args) => warnings.push(args.map(String).join(" ")) };
    await sandbox.refreshAllUsagePages();
    assert.deepEqual(requests, ["https://claude.ai/api/organizations"]);
    assert.equal(calls.create.some((tab) => tab.url === usageUrl), false);
    const claude = stored.aiUsageStore.providers.claude;
    assert.equal(claude.limitsError, true);
    assert.equal(claude.metrics.length, 0);
    assert.ok(warnings.length > 0, "更新失敗を記録する");
    assert.ok(warnings.every((line) => !/secret-org/.test(line)), "組織IDをログに出さない");
  });
}
