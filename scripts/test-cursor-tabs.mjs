import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../background.js", import.meta.url), "utf8");
const url = "https://cursor.com/dashboard/spending";
function setup(initial) {
  const tabs = initial.map((tab) => ({ ...tab }));
  const calls = { create: [], reload: [] };
  const event = () => ({ addListener() {} });
  const sandbox = { URL, console, importScripts() {}, initI18n: async () => {},
    chrome: { runtime: { onInstalled: event(), onStartup: event(), onMessage: event() },
      storage: { onChanged: event(), local: { get: async () => ({}), set: async () => {} } },
      alarms: { onAlarm: event() }, tabs: { onUpdated: event(),
        query: async (q) => tabs.filter((tab) => !q.url || (tab.url || "").startsWith("https://cursor.com/")),
        reload: async (id) => calls.reload.push(id),
        create: async (options) => { calls.create.push(options); const tab = { id: tabs.length + 1, pendingUrl: options.url }; tabs.push(tab); return tab; },
      } } };
  vm.createContext(sandbox); vm.runInContext(source, sandbox);
  return { sandbox, tabs, calls };
}

test("読み込み中の Cursor タブを再利用する", async () => {
  const { sandbox, calls } = setup([{ id: 20, pendingUrl: url }]);
  await sandbox.openOrFocusCollectorTab(url);
  assert.equal(calls.create.length, 0);
  assert.equal(calls.reload.length, 0);
});

test("表示済みの Cursor タブを再利用して更新する", async () => {
  const { sandbox, calls } = setup([{ id: 21, url }]);
  await sandbox.openOrFocusCollectorTab(url);
  assert.equal(calls.create.length, 0);
  assert.deepEqual(calls.reload, [21]);
});

test("Cursor の移転先 v2/billing を既存タブとして再利用する", async () => {
  const { sandbox, calls } = setup([{ id: 22, url: "https://cursor.com/v2/billing" }]);
  await sandbox.openOrFocusCollectorTab(url);
  assert.equal(calls.create.length, 0);
  assert.deepEqual(calls.reload, [22]);
  assert.equal(sandbox.isCollectorTabUrl("https://cursor.com/v2/billing"), true);
  assert.equal(sandbox.isCursorSpendingPageUrl("https://cursor.com.evil.example/v2/billing"), false);
});

test("同時更新でも Cursor タブは1枚だけ作る", async () => {
  const { sandbox, calls } = setup([]);
  await Promise.all([sandbox.openOrFocusCollectorTab(url), sandbox.openOrFocusCollectorTab(url)]);
  await sandbox.openOrFocusCollectorTab(url);
  assert.equal(calls.create.length, 1);
  assert.equal(calls.reload.length, 0);
});
