import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../background.js", import.meta.url), "utf8");
const usageUrl = "https://claude.ai/new#settings/usage";
const billingUrl = "https://claude.ai/new#settings/billing";

function backgroundWithTabs(initialTabs = [], stored = {}) {
  const tabs = initialTabs.map((tab) => ({ ...tab }));
  const calls = { create: [], reload: [] };
  const event = () => ({ addListener() {} });
  const sandbox = {
    console, URL, Date,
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
    aiUsageStore: { providers: { claude: { billingCollectedAt: new Date().toISOString() } } } });
  await sandbox.refreshAllUsagePages();
  assert.deepEqual(calls.reload, [1]);
  await sandbox.refreshAllUsagePages({ forceBilling: true });
  assert.deepEqual(calls.reload, [1, 1, 2]);
});

test("24時間経過した請求情報は自動更新する", async () => {
  const { sandbox, calls } = backgroundWithTabs([{ id: 2, url: billingUrl }], {
    popupProviderPrefs: { cursor: { visible: false }, codex: { visible: false }, devin: { visible: false } },
    aiUsageStore: { providers: { claude: { billingCollectedAt: new Date(Date.now() - 86400001).toISOString() } } },
  });
  await sandbox.refreshAllUsagePages();
  assert.ok(calls.reload.includes(2));
});

test("未リンクなどで指標がなくても請求画面を毎分再読み込みしない", async () => {
  const { sandbox, calls } = backgroundWithTabs([{ id: 2, url: billingUrl }], {
    popupProviderPrefs: { cursor: { visible: false }, codex: { visible: false }, devin: { visible: false } },
  });
  await sandbox.refreshAllUsagePages();
  await sandbox.refreshAllUsagePages();
  assert.deepEqual(calls.reload.filter((id) => id === 2), [2]);
  await sandbox.refreshAllUsagePages({ forceBilling: true });
  assert.deepEqual(calls.reload.filter((id) => id === 2), [2, 2]);
});
