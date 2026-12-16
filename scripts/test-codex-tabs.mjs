import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../background.js", import.meta.url), "utf8");
const overviewUrl = "https://chatgpt.com/settings/usage?tab=overview";
const analyticsUrl = "https://chatgpt.com/settings/usage?tab=analytics#usage";
const legacyUrl = "https://chatgpt.com/codex/cloud/settings/analytics#usage";

function matchesPattern(url, pattern) {
  const expression = pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${expression}$`).test(url || "");
}

function backgroundWithTabs(initialTabs) {
  const tabs = initialTabs.map((tab) => ({ ...tab }));
  const calls = { create: [], update: [], reload: [] };
  let nextId = Math.max(0, ...tabs.map((tab) => tab.id)) + 1;
  const event = () => ({ addListener() {} });
  const sandbox = {
    console,
    URL,
    importScripts() {},
    initI18n: async () => {},
    chrome: {
      runtime: {
        onInstalled: event(), onStartup: event(), onMessage: event(),
        getManifest: () => ({ version: "test" }),
      },
      storage: {
        onChanged: event(),
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      },
      alarms: { onAlarm: event(), clear() {}, create() {} },
      tabs: {
        onUpdated: event(),
        query: async (query) => tabs.filter((tab) => !query.url ||
          [tab.url, tab.pendingUrl].some((url) => matchesPattern(url, query.url))),
        reload: async (id) => { calls.reload.push(id); },
        update: async (id, options) => {
          calls.update.push({ id, ...options });
          const tab = tabs.find((entry) => entry.id === id);
          Object.assign(tab, options);
          delete tab.pendingUrl;
          return tab;
        },
        create: async (options) => {
          calls.create.push({ ...options });
          const tab = { id: nextId++, ...options };
          tabs.push(tab);
          return tab;
        },
        sendMessage: async () => {},
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "background.js" });
  return { sandbox, tabs, calls, collect: () => sandbox.openOrFocusCollectorTab(overviewUrl) };
}

test("既存の概要タブを再読み込みする", async () => {
  const { collect, calls } = backgroundWithTabs([{ id: 10, url: overviewUrl }]);
  await collect();
  assert.deepEqual(calls, { create: [], update: [], reload: [10] });
});

for (const url of [analyticsUrl, legacyUrl]) {
  test(`分析タブは変更せず概要タブを別に作成する: ${url}`, async () => {
    const { collect, calls, tabs } = backgroundWithTabs([{ id: 20, url }]);
    await collect();
    assert.deepEqual(calls.update, []);
    assert.deepEqual(calls.reload, []);
    assert.deepEqual(calls.create, [{ url: overviewUrl, active: false }]);
    assert.equal(tabs.find((tab) => tab.id === 20).url, url);
  });
}

test("タブ指定なしの使用状況タブは概要として再読み込みする", async () => {
  const { collect, calls } = backgroundWithTabs([{ id: 21, url: "https://chatgpt.com/settings/usage" }]);
  await collect();
  assert.deepEqual(calls, { create: [], update: [], reload: [21] });
});

test("使用状況タブがなければ非アクティブで概要タブを作成する", async () => {
  const { collect, calls } = backgroundWithTabs([{ id: 30, url: "https://chatgpt.com/c/chat" }]);
  await collect();
  assert.deepEqual(calls.create, [{ url: overviewUrl, active: false }]);
  assert.deepEqual(calls.update, []);
  assert.deepEqual(calls.reload, []);
});

test("分析タブがあっても定期取得で概要タブを1枚だけ作り再利用する", async () => {
  const { collect, tabs, calls } = backgroundWithTabs([{ id: 40, url: analyticsUrl }]);
  for (let i = 0; i < 5; i++) await collect();
  assert.equal(tabs.length, 2);
  assert.equal(calls.create.length, 1);
  assert.deepEqual(calls.update, []);
  assert.deepEqual(calls.reload, [41, 41, 41, 41]);
  assert.equal(tabs.find((tab) => tab.id === 40).url, analyticsUrl);
});

test("作成後の定期取得でも概要タブを再利用する", async () => {
  const { collect, tabs, calls } = backgroundWithTabs([]);
  for (let i = 0; i < 5; i++) await collect();
  assert.equal(tabs.length, 1);
  assert.equal(calls.create.length, 1);
  assert.deepEqual(calls.reload, [1, 1, 1, 1]);
});

test("概要へ移動中のタブをpendingUrlから再利用し再読み込みしない", async () => {
  const { collect, calls } = backgroundWithTabs([{ id: 50, url: analyticsUrl, pendingUrl: overviewUrl }]);
  await collect();
  await collect();
  assert.deepEqual(calls, { create: [], update: [], reload: [] });
});

test("URLが未確定でも概要へのpendingUrlがあるタブを再利用する", async () => {
  const { collect, calls } = backgroundWithTabs([{ id: 51, pendingUrl: overviewUrl }]);
  await collect();
  assert.deepEqual(calls, { create: [], update: [], reload: [] });
});

test("候補の中に概要タブがあれば分析タブより優先する", async () => {
  const { collect, calls } = backgroundWithTabs([
    { id: 60, url: legacyUrl }, { id: 61, url: analyticsUrl }, { id: 62, url: overviewUrl },
  ]);
  await collect();
  assert.deepEqual(calls, { create: [], update: [], reload: [62] });
});

test("分析へ移動中のタブは概要として扱わない", async () => {
  const { collect, calls } = backgroundWithTabs([{ id: 70, url: overviewUrl, pendingUrl: analyticsUrl }]);
  await collect();
  assert.deepEqual(calls.update, []);
  assert.deepEqual(calls.reload, []);
  assert.deepEqual(calls.create, [{ url: overviewUrl, active: false }]);
});

test("収集対象URLとスクリプト登録が新しい設定画面を含む", async () => {
  const { sandbox } = backgroundWithTabs([]);
  const urls = await sandbox.getCollectorUrls();
  assert.ok(urls.includes(overviewUrl));
  assert.ok(!urls.includes(legacyUrl));
  const matches = vm.runInContext("COLLECTOR_MATCHES", sandbox);
  for (const url of [overviewUrl, analyticsUrl, legacyUrl]) {
    assert.ok(sandbox.isCollectorTabUrl(url), `収集対象として認識されない: ${url}`);
    assert.ok(matches.some((pattern) => matchesPattern(url, pattern)), `スクリプト登録対象に含まれない: ${url}`);
  }
  assert.equal(sandbox.isCollectorTabUrl("https://chatgpt.com/c/chat"), false);
  assert.equal(sandbox.isCollectorTabUrl("https://chatgpt.com.evil.example/settings/usage?tab=overview"), false);
});
