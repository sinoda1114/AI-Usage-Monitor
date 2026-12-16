import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../background.js", import.meta.url), "utf8");
const usageUrl = "https://claude.ai/new#settings/usage";
const billingUrl = "https://claude.ai/new#settings/billing";
const orgsUrl = "https://claude.ai/api/organizations";
const extensionOrigin = "chrome-extension://test-extension/";
const claudeOnlyPrefs = { cursor: { visible: false }, codex: { visible: false }, devin: { visible: false } };
const twoOrgs = [
  { uuid: "org-a", name: "Team A", capabilities: ["chat"] },
  { uuid: "org-b", name: "Team B", capabilities: ["chat", "claude_max"] },
  { uuid: "org-api", name: "API only", capabilities: ["api"] },
];

function background(stored, { organizations = twoOrgs, usageByOrg = {} } = {}) {
  const requests = [];
  const warnings = [];
  const created = [];
  const listeners = { message: [], storage: [] };
  const sandbox = {
    console: { ...console, warn: (...args) => warnings.push(args.map(String).join(" ")) },
    URL, Date, importScripts() {}, initI18n: async () => {}, t: (key) => key,
    fetch: async (url, options) => {
      requests.push(url);
      assert.equal(options?.credentials, "include");
      if (url === orgsUrl) return { ok: true, json: async () => organizations };
      const orgId = decodeURIComponent(url.match(/organizations\/([^/]+)\/usage$/)?.[1] ?? "");
      if (!usageByOrg[orgId]) return { ok: false, status: 404 };
      return { ok: true, json: async () => usageByOrg[orgId] };
    },
    chrome: {
      runtime: {
        id: "test-extension",
        getURL: (path) => `${extensionOrigin}${path}`,
        onInstalled: { addListener() {} }, onStartup: { addListener() {} },
        onMessage: { addListener: (fn) => listeners.message.push(fn) },
      },
      storage: {
        onChanged: { addListener: (fn) => listeners.storage.push(fn) },
        local: {
          get: async () => stored,
          set: async (patch) => { Object.assign(stored, patch); },
          remove: async (keys) => { for (const key of [keys].flat()) delete stored[key]; },
        },
      },
      alarms: { onAlarm: { addListener() {} }, clear() {}, create() {} },
      tabs: {
        onUpdated: { addListener() {} },
        query: async () => [],
        reload: async () => {},
        create: async (options) => { created.push(options.url); return { id: created.length, ...options }; },
        sendMessage: async () => {},
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  async function changeStorage(changes) {
    await Promise.all(listeners.storage.map((fn) => fn(changes, "local")));
    await vm.runInContext("claudeOrgChangeInFlight", sandbox);
  }
  function sendMessage(message, sender) {
    return new Promise((resolve) => {
      const handled = listeners.message.map((fn) => fn(message, sender, resolve));
      if (!handled.includes(true)) resolve(undefined);
    });
  }
  return { sandbox, requests, warnings, created, changeStorage, sendMessage };
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const weeklyUsage = (percent) => ({ limits: [{ kind: "weekly_all", percent }] });
const claudeStore = (provider) => ({ providers: { claude: provider } });

test("複数組織で選択済みなら選択した組織の使用率を取得し、その組織IDを記録する", async () => {
  const stored = { popupProviderPrefs: claudeOnlyPrefs, claudeOrgId: "org-b" };
  const { sandbox, requests, created } = background(stored, { usageByOrg: { "org-a": weeklyUsage(11), "org-b": weeklyUsage(66) } });
  await sandbox.refreshAllUsagePages();
  assert.deepEqual(plain(requests), [orgsUrl, `${orgsUrl}/org-b/usage`]);
  const claude = stored.aiUsageStore.providers.claude;
  assert.equal(claude.orgId, "org-b");
  assert.equal(claude.limitsError, false);
  assert.equal(claude.metrics.find((m) => m.id === "claude-weekly")?.usedPercentage, 66);
  assert.deepEqual(plain(created), [], "複数組織では請求タブも開かない");
});

for (const [name, claudeOrgId, reason] of [
  ["未選択", undefined, "org-selection-required"],
  ["削除済みの組織を選択", "org-deleted", "org-selection-invalid"],
  ["chat不可の組織を選択", "org-api", "org-selection-invalid"],
  ["不正な値を選択", "../../evil", "org-selection-invalid"],
]) {
  test(`複数組織で${name}なら推測せずエラー理由を記録し、使用率もタブも取得しない`, async () => {
    const stored = { popupProviderPrefs: claudeOnlyPrefs, ...(claudeOrgId ? { claudeOrgId } : {}) };
    const { sandbox, requests, created, warnings } = background(stored, { usageByOrg: { "org-a": weeklyUsage(11) } });
    await sandbox.refreshAllUsagePages();
    assert.deepEqual(plain(requests), [orgsUrl]);
    assert.deepEqual(plain(created), []);
    const claude = stored.aiUsageStore.providers.claude;
    assert.equal(claude.limitsError, true);
    assert.equal(claude.limitsErrorReason, reason);
    assert.deepEqual(plain(claude.metrics), []);
    assert.ok(warnings.length > 0);
    assert.ok(warnings.every((line) => !/org-a|org-b|org-deleted|Team/.test(line)), "組織IDや組織名をログに出さない");
  });
}

test("単一組織で未選択ならその組織を自動選択する", async () => {
  const stored = { popupProviderPrefs: claudeOnlyPrefs, claudeOrgId: "" };
  const { sandbox, requests } = background(stored, {
    organizations: [{ uuid: "org-solo", capabilities: ["chat"] }],
    usageByOrg: { "org-solo": weeklyUsage(23) },
  });
  await sandbox.refreshClaudeLimits();
  assert.deepEqual(plain(requests), [orgsUrl, `${orgsUrl}/org-solo/usage`]);
  assert.equal(stored.aiUsageStore.providers.claude.orgId, "org-solo");
});

test("保存済みの選択が使えなければ、候補が1つでも黙ってその組織へ切り替えない", async () => {
  const stored = { popupProviderPrefs: claudeOnlyPrefs, claudeOrgId: "org-deleted" };
  const { sandbox, requests, created } = background(stored, {
    organizations: [{ uuid: "org-solo", capabilities: ["chat"] }],
    usageByOrg: { "org-solo": weeklyUsage(23) },
  });
  await sandbox.refreshAllUsagePages({ forceBilling: true });
  assert.deepEqual(plain(requests), [orgsUrl]);
  assert.deepEqual(plain(created), [], "請求タブも開かない");
  const claude = stored.aiUsageStore.providers.claude;
  assert.equal(claude.limitsErrorReason, "org-selection-invalid");
  assert.deepEqual(plain(claude.metrics), []);
  await sandbox.saveLocalSnapshot({ provider: "claude", scope: "usage", name: "Claude", orgId: "org-solo",
    collectedAt: "2099-01-01T00:00:00Z", metrics: [{ id: "claude-routines", usedPercentage: 5 }] });
  assert.deepEqual(plain(stored.aiUsageStore.providers.claude.metrics), [], "ページの値でも別の組織へ切り替えない");
});

test("保存済みと別の組織の値を取得したら、前の組織の使用率も請求情報も残さない", async () => {
  const stored = {
    popupProviderPrefs: claudeOnlyPrefs, claudeOrgId: "org-b", claudeBillingRefreshAt: Date.now(),
    aiUsageStore: claudeStore({ orgId: "org-a", billingCollectedAt: new Date().toISOString(), metrics: [
      { id: "claude-weekly", usedPercentage: 11 },
      { id: "claude-current-session", usedPercentage: 90 },
      { id: "claude-monthly-api-credits", detail: "$200" },
      { id: "claude-usage-credits", detail: "$5" },
    ] }),
  };
  const { sandbox } = background(stored, { usageByOrg: { "org-b": weeklyUsage(66) } });
  await sandbox.refreshClaudeLimits();
  const claude = stored.aiUsageStore.providers.claude;
  assert.equal(claude.orgId, "org-b");
  assert.deepEqual(plain(claude.metrics.map((m) => [m.id, m.usedPercentage])), [["claude-weekly", 66]]);
  assert.equal(claude.billingCollectedAt, undefined);
  assert.equal(stored.claudeBillingRefreshAt, undefined, "新しい組織の請求情報を次の巡回で取り直す");
});

test("同じ組織の再取得では請求情報を保持する", async () => {
  const stored = {
    claudeOrgId: "org-b",
    aiUsageStore: claudeStore({ orgId: "org-b", metrics: [{ id: "claude-monthly-api-credits", detail: "$200" }] }),
  };
  const { sandbox } = background(stored, { usageByOrg: { "org-b": weeklyUsage(66) } });
  await sandbox.refreshClaudeLimits();
  const ids = stored.aiUsageStore.providers.claude.metrics.map((m) => m.id);
  assert.deepEqual(plain(ids), ["claude-weekly", "claude-monthly-api-credits"]);
});

test("組織の選択を変えたら前の組織の値を消し、新しい組織で取り直す", async () => {
  const stored = {
    popupProviderPrefs: claudeOnlyPrefs, claudeOrgId: "org-b", claudeBillingRefreshAt: Date.now(),
    aiUsageStore: claudeStore({ orgId: "org-a", metrics: [
      { id: "claude-weekly", usedPercentage: 11 }, { id: "claude-monthly-api-credits", detail: "$200" },
    ] }),
  };
  const { requests, changeStorage } = background(stored, { usageByOrg: { "org-b": weeklyUsage(66) } });
  await changeStorage({ claudeOrgId: { oldValue: "org-a", newValue: "org-b" } });
  assert.deepEqual(plain(requests), [orgsUrl, `${orgsUrl}/org-b/usage`]);
  const claude = stored.aiUsageStore.providers.claude;
  assert.deepEqual(plain(claude.metrics.map((m) => [m.id, m.usedPercentage])), [["claude-weekly", 66]]);
  assert.equal(stored.claudeBillingRefreshAt, undefined);
});

test("選択を無効な組織へ変えたら前の組織の値を表示に残さずエラーにする", async () => {
  const stored = {
    popupProviderPrefs: claudeOnlyPrefs, claudeOrgId: "org-deleted",
    aiUsageStore: claudeStore({ orgId: "org-a", metrics: [{ id: "claude-weekly", usedPercentage: 11 }] }),
  };
  const { changeStorage } = background(stored);
  await changeStorage({ claudeOrgId: { oldValue: "org-a", newValue: "org-deleted" } });
  const claude = stored.aiUsageStore.providers.claude;
  assert.deepEqual(plain(claude.metrics), []);
  assert.equal(claude.limitsErrorReason, "org-selection-invalid");
});

test("選択値が未設定と空文字の間で変わっただけなら保存済みの値を消さない", async () => {
  const stored = { aiUsageStore: claudeStore({ orgId: "org-solo", metrics: [{ id: "claude-weekly", usedPercentage: 23 }] }) };
  const { requests, changeStorage } = background(stored);
  await changeStorage({ claudeOrgId: { newValue: "" } });
  assert.deepEqual(plain(requests), []);
  assert.equal(stored.aiUsageStore.providers.claude.metrics[0].usedPercentage, 23);
});

test("一時停止中に選択を変えても前の組織の値は消し、取得はしない", async () => {
  const stored = { aiUsagePaused: true, claudeOrgId: "org-b",
    aiUsageStore: claudeStore({ orgId: "org-a", metrics: [{ id: "claude-weekly", usedPercentage: 11 }] }) };
  const { requests, changeStorage } = background(stored);
  await changeStorage({ claudeOrgId: { oldValue: "org-a", newValue: "org-b" } });
  assert.deepEqual(plain(requests), []);
  assert.equal(stored.aiUsageStore.providers.claude, undefined);
});

test("エラー中に指標のないページ結果が届いてもエラー理由を消さない", async () => {
  const stored = { aiUsageStore: claudeStore({ limitsError: true, limitsErrorReason: "org-selection-required", metrics: [] }) };
  const { sandbox } = background(stored);
  await sandbox.saveLocalSnapshot({ provider: "claude", scope: "usage", name: "Claude", metrics: [], collectedAt: "2099-01-01T00:00:00Z" });
  assert.equal(stored.aiUsageStore.providers.claude.limitsErrorReason, "org-selection-required");
});

test("取得に成功したらエラー理由を消し、ページ結果の保存でも組織IDを保つ", async () => {
  const stored = { claudeOrgId: "org-b",
    aiUsageStore: claudeStore({ limitsError: true, limitsErrorReason: "org-selection-required", metrics: [] }) };
  const { sandbox } = background(stored, { usageByOrg: { "org-b": weeklyUsage(66) } });
  await sandbox.refreshClaudeLimits();
  assert.equal(stored.aiUsageStore.providers.claude.limitsErrorReason, null);
  await sandbox.saveLocalSnapshot({ provider: "claude", scope: "usage", name: "Claude", collectedAt: "2099-01-01T00:00:00Z",
    metrics: [{ id: "claude-routines", usedPercentage: 5 }] });
  await sandbox.saveLocalSnapshot({ provider: "claude", scope: "billing", name: "Claude", collectedAt: "2099-01-01T00:00:00Z",
    metrics: [{ id: "claude-monthly-api-credits", detail: "$200" }] });
  assert.equal(stored.aiUsageStore.providers.claude.orgId, "org-b");
});

test("設定画面へchat可能な組織のIDと名前だけを返す", async () => {
  const organizations = [
    { uuid: "org-a", name: "Team A", capabilities: ["chat"], settings: { secret: "x" }, billing_type: "stripe" },
    { uuid: "org-api", name: "API only", capabilities: ["api"] },
    { uuid: "org-noname", capabilities: ["chat"] },
    { uuid: "../evil", name: "Bad", capabilities: ["chat"] },
  ];
  const { sendMessage } = background({}, { organizations });
  const response = await sendMessage({ type: "AI_USAGE_LIST_CLAUDE_ORGS" }, { url: `${extensionOrigin}options.html` });
  assert.equal(response.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(response.organizations)), [
    { uuid: "org-a", name: "Team A" },
    { uuid: "org-noname", name: "" },
  ]);
});

test("拡張のページ以外からの組織一覧要求には応じない", async () => {
  const { sendMessage, requests } = background({});
  const response = await sendMessage({ type: "AI_USAGE_LIST_CLAUDE_ORGS" }, { url: "https://claude.ai/settings/usage", tab: { id: 1 } });
  assert.equal(response?.ok, false);
  assert.deepEqual(plain(requests), []);
});

test("組織一覧の取得に失敗したら詳細を返さずログにも組織情報を出さない", async () => {
  const { sandbox, sendMessage, warnings } = background({});
  sandbox.fetch = async () => ({ ok: false, status: 401 });
  const response = await sendMessage({ type: "AI_USAGE_LIST_CLAUDE_ORGS" }, { url: `${extensionOrigin}options.html` });
  assert.deepEqual(JSON.parse(JSON.stringify(response)), { ok: false });
  assert.ok(warnings.every((line) => !/org-/.test(line)));
});

test("取得中に組織の選択が変わったら、前の選択で取得した値も失敗も保存しない", async () => {
  for (const [usage, expectError] of [[weeklyUsage(11), false], [null, true]]) {
    const stored = { claudeOrgId: "org-a" };
    const { sandbox } = background(stored);
    let release;
    sandbox.fetch = async (url) => {
      if (url === orgsUrl) return { ok: true, json: async () => twoOrgs };
      await new Promise((resolve) => { release = resolve; });
      stored.claudeOrgId = "org-b";
      return usage ? { ok: true, json: async () => usage } : { ok: false, status: 500 };
    };
    const pending = sandbox.refreshClaudeUsage();
    while (!release) await new Promise((resolve) => setImmediate(resolve));
    release();
    await pending;
    assert.equal(stored.aiUsageStore?.providers?.claude, undefined, expectError ? "失敗" : "成功");
  }
});

test("保存済みの組織と異なる組織で読んだページの値は採用しない", async () => {
  const stored = { aiUsageStore: claudeStore({ orgId: "org-a", limitsCollectedAt: "2099-01-01T00:00:00Z",
    metrics: [{ id: "claude-weekly", usedPercentage: 11 }] }) };
  const { sandbox } = background(stored);
  for (const scope of ["usage", "billing"]) {
    await sandbox.saveLocalSnapshot({ provider: "claude", scope, name: "Claude", orgId: "org-b", collectedAt: "2099-01-02T00:00:00Z",
      metrics: [{ id: "claude-routines", usedPercentage: 5 }, { id: "claude-monthly-api-credits", detail: "$200" }] });
  }
  assert.deepEqual(plain(stored.aiUsageStore.providers.claude.metrics), [{ id: "claude-weekly", usedPercentage: 11 }]);
  await sandbox.saveLocalSnapshot({ provider: "claude", scope: "billing", name: "Claude", orgId: "org-a", collectedAt: "2099-01-02T00:00:00Z",
    metrics: [{ id: "claude-monthly-api-credits", detail: "$200" }] });
  assert.equal(stored.aiUsageStore.providers.claude.metrics.length, 2);
});

test("組織の選択待ちでは、どの組織か分からない旧データを表示に残さない", async () => {
  const stored = { popupProviderPrefs: claudeOnlyPrefs,
    aiUsageStore: claudeStore({ metrics: [{ id: "claude-weekly", usedPercentage: 43 }, { id: "claude-monthly-api-credits", detail: "$200" }] }) };
  const { sandbox } = background(stored);
  await sandbox.refreshAllUsagePages();
  const claude = stored.aiUsageStore.providers.claude;
  assert.equal(claude.limitsErrorReason, "org-selection-required");
  assert.deepEqual(plain(claude.metrics), []);
});

for (const scope of ["usage", "billing"]) {
  test(`保存済みの組織IDが無いとき、${scope}ページの値と一緒に届いた組織IDを記録する`, async () => {
    const stored = { aiUsageStore: claudeStore({ limitsError: true, metrics: [{ id: "claude-current-session", usedPercentage: 9 }] }) };
    const { sandbox } = background(stored);
    await sandbox.saveLocalSnapshot({ provider: "claude", scope, name: "Claude", orgId: "org-solo", collectedAt: "2099-01-01T00:00:00Z",
      metrics: [{ id: "claude-routines", usedPercentage: 5 }, { id: "claude-monthly-api-credits", detail: "$200" }] });
    const claude = stored.aiUsageStore.providers.claude;
    assert.equal(claude.orgId, "org-solo");
    await sandbox.saveLocalSnapshot({ provider: "claude", scope, name: "Claude", orgId: "org-other", collectedAt: "2099-01-02T00:00:00Z",
      metrics: [{ id: "claude-routines", usedPercentage: 77 }] });
    assert.equal(stored.aiUsageStore.providers.claude.orgId, "org-solo", "記録した組織と違う値は採用しない");
  });
}

test("組織一覧を取得できず組織数が分からなければ、手動更新でも請求タブを開かない", async () => {
  const stored = { popupProviderPrefs: claudeOnlyPrefs };
  const { sandbox, created } = background(stored);
  sandbox.fetch = async () => ({ ok: false, status: 401 });
  await sandbox.refreshAllUsagePages({ forceBilling: true });
  assert.deepEqual(plain(created), []);
});

test("組織が1つと分かっていれば使用量APIが失敗しても請求タブで取得する", async () => {
  const stored = { popupProviderPrefs: claudeOnlyPrefs };
  const { sandbox, created } = background(stored, { organizations: [{ uuid: "org-solo", capabilities: ["chat"] }] });
  await sandbox.refreshAllUsagePages({ forceBilling: true });
  assert.equal(stored.aiUsageStore.providers.claude.limitsError, true);
  assert.deepEqual(plain(created), [billingUrl]);
});

const tabSender = (url) => ({ id: "test-extension", url, tab: { id: 7, url } });
const sampleSnapshot = (provider, extra = {}) => ({ provider, name: provider, collectedAt: "2099-01-01T00:00:00Z",
  metrics: [{ id: `${provider}-metric`, usedPercentage: 12 }], ...extra });

test("各サービスのページで読んだ値は従来どおり受け付ける", async () => {
  const stored = {};
  const { sendMessage } = background(stored);
  for (const [snapshot, url] of [
    [sampleSnapshot("cursor"), "https://cursor.com/dashboard/spending"],
    [sampleSnapshot("codex"), "https://chatgpt.com/codex/cloud/settings/analytics"],
    [sampleSnapshot("devin"), "https://app.devin.ai/org/acme/settings/usage"],
    [sampleSnapshot("claude", { scope: "usage", orgId: "org-solo" }), "https://claude.ai/settings/usage"],
  ]) {
    const response = await sendMessage({ type: "AI_USAGE_SNAPSHOT", snapshot }, tabSender(url));
    assert.equal(response?.ok, true, snapshot.provider);
  }
  assert.deepEqual(Object.keys(stored.aiUsageStore.providers).sort(), ["claude", "codex", "cursor", "devin"]);
  assert.equal(stored.aiUsageStore.providers.claude.orgId, "org-solo");
});

for (const [name, snapshot, sender] of [
  ["内部用のorg-reset", { provider: "claude", scope: "org-reset" }, tabSender("https://claude.ai/settings/usage")],
  ["内部用のlimits", sampleSnapshot("claude", { scope: "limits", orgId: "org-a" }), tabSender("https://claude.ai/settings/usage")],
  ["内部用のlimits-error", { provider: "claude", scope: "limits-error", metrics: [], limitsErrorReason: "org-selection-required" }, tabSender("https://claude.ai/settings/usage")],
  ["scope付きのCursor", sampleSnapshot("cursor", { scope: "org-reset" }), tabSender("https://cursor.com/dashboard/spending")],
  ["別サービスのページからのClaude", sampleSnapshot("claude", { scope: "usage", orgId: "org-a" }), tabSender("https://chatgpt.com/codex/cloud")],
  ["偽ホストからのClaude", sampleSnapshot("claude", { scope: "usage", orgId: "org-a" }), tabSender("https://claude.ai.evil.example/settings/usage")],
  ["タブ以外からのClaude", sampleSnapshot("claude", { scope: "usage", orgId: "org-a" }), { id: "test-extension", url: `${extensionOrigin}popup.html` }],
  ["他の拡張からのClaude", sampleSnapshot("claude", { scope: "usage", orgId: "org-a" }), { ...tabSender("https://claude.ai/settings/usage"), id: "other-extension" }],
  ["未知のサービス", sampleSnapshot("unknown"), tabSender("https://claude.ai/settings/usage")],
]) {
  test(`ページからの値で${name}は受け付けず保存済みの値を保つ`, async () => {
    const before = claudeStore({ orgId: "org-a", metrics: [{ id: "claude-weekly", usedPercentage: 11 }] });
    const stored = { claudeOrgId: "org-a", aiUsageStore: structuredClone(before) };
    const { sendMessage } = background(stored);
    const response = await sendMessage({ type: "AI_USAGE_SNAPSHOT", snapshot }, sender);
    assert.equal(response?.ok, false);
    assert.deepEqual(plain(stored.aiUsageStore), before);
  });
}

test("ページからの値に内部用の項目が混ざっていても取り込まない", async () => {
  const stored = { claudeOrgId: "org-a" };
  const { sendMessage } = background(stored);
  const response = await sendMessage({ type: "AI_USAGE_SNAPSHOT", snapshot: sampleSnapshot("claude", {
    scope: "usage", orgId: "org-a", metrics: [], selectedOrgId: "org-a", limitsError: true, limitsErrorReason: "org-selection-required",
    apiMetricIds: ["claude-weekly"], billingCollectedAt: "2099-01-01T00:00:00Z",
  }) }, tabSender("https://claude.ai/settings/usage"));
  assert.equal(response?.ok, true);
  const claude = stored.aiUsageStore.providers.claude;
  for (const key of ["selectedOrgId", "limitsError", "limitsErrorReason", "apiMetricIds", "billingCollectedAt"]) {
    assert.equal(claude[key], undefined, key);
  }
});
