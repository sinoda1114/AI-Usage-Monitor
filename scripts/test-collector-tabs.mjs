import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../background.js", import.meta.url), "utf8");
const CURSOR_URL = "https://cursor.com/dashboard/spending";
const DEVIN_USAGE_URL = "https://app.devin.ai/org/my-org/settings/usage";
const MINUTE = 60_000;

/** `redirects` maps a requested URL to the one the service sends the browser to. */
function setup({ tabs = [], local = {}, redirects = {} } = {}) {
  const state = { tabs: tabs.map((tab) => ({ status: "complete", ...tab })), reloaded: [], now: Date.parse("2026-12-26T00:00:00Z") };
  const event = () => ({ addListener() {} });
  const area = (data) => ({
    get: async (keys) => Object.fromEntries([keys].flat().filter((key) => key in data).map((key) => [key, data[key]])),
    set: async (values) => void Object.assign(data, values),
  });
  const land = (tab, url) => Object.assign(tab, { url: redirects[url] ?? url, status: "complete" });
  const matches = (tab, pattern) => !pattern || tab.url.startsWith(pattern.replace(/\*$/, ""));
  const sandbox = {
    URL,
    console,
    importScripts() {},
    initI18n: async () => {},
    Date: class extends Date {
      static now() {
        return state.now;
      }
    },
    chrome: {
      runtime: { onInstalled: event(), onStartup: event(), onMessage: event() },
      storage: { onChanged: event(), local: area(local), session: area({}) },
      alarms: { onAlarm: event() },
      tabs: {
        onUpdated: event(),
        query: async ({ url }) => state.tabs.filter((tab) => matches(tab, url)),
        get: async (id) => {
          const tab = state.tabs.find((entry) => entry.id === id);
          if (!tab) throw new Error(`No tab with id: ${id}`);
          return tab;
        },
        reload: async (id) => void state.reloaded.push(id),
        update: async (id, { url }) => land(state.tabs.find((tab) => tab.id === id), url),
        create: async ({ url }) => {
          const tab = land({ id: 100 + state.tabs.length, active: false, lastAccessed: state.now }, url);
          state.tabs.push(tab);
          return tab;
        },
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { state, sandbox };
}

const SIGN_IN = "https://authenticator.cursor.sh/?client_id=x";

for (const [name, landed] of [
  ["ログイン画面", SIGN_IN],
  ["ログイン画面以外", "https://cursor.com/home"],
]) {
  test(`未ログインなどで${name}に移されても、更新のたびにタブを増やさない`, async () => {
    const { state, sandbox } = setup({ redirects: { [CURSOR_URL]: landed } });
    for (let i = 0; i < 30; i++) {
      await sandbox.openOrFocusCollectorTab(CURSOR_URL);
      state.now += MINUTE;
    }
    assert.equal(state.tabs.length, 1);
  });
}

test("別の場所でログインした後は、残っていたタブで使用量ページを開き直す", async () => {
  const redirects = { [CURSOR_URL]: SIGN_IN };
  const { state, sandbox } = setup({ redirects });
  await sandbox.openOrFocusCollectorTab(CURSOR_URL);
  await sandbox.openOrFocusCollectorTab(CURSOR_URL);
  delete redirects[CURSOR_URL];
  state.now += 11 * MINUTE;
  await sandbox.openOrFocusCollectorTab(CURSOR_URL);
  assert.deepEqual(state.tabs.map((tab) => tab.url), [CURSOR_URL]);
});

test("ログイン操作中のタブは移動させない", async () => {
  const { state, sandbox } = setup({ redirects: { [CURSOR_URL]: SIGN_IN } });
  await sandbox.openOrFocusCollectorTab(CURSOR_URL);
  Object.assign(state.tabs[0], { active: true, url: "https://authenticator.cursor.sh/password" });
  state.now += 60 * MINUTE;
  await sandbox.openOrFocusCollectorTab(CURSOR_URL);
  assert.deepEqual(state.tabs.map((tab) => tab.url), ["https://authenticator.cursor.sh/password"]);
});

test("開いたタブを利用者が別の用途に使ったら、そのタブには触らず新しく開く", async () => {
  const redirects = { [CURSOR_URL]: SIGN_IN };
  const { state, sandbox } = setup({ redirects });
  await sandbox.openOrFocusCollectorTab(CURSOR_URL);
  await sandbox.openOrFocusCollectorTab(CURSOR_URL);
  state.tabs[0].url = "https://cursor.com/docs";
  delete redirects[CURSOR_URL];
  await sandbox.openOrFocusCollectorTab(CURSOR_URL);
  assert.deepEqual(state.tabs.map((tab) => tab.url), ["https://cursor.com/docs", CURSOR_URL]);
});

test("開いた直後、次の更新より前に別の用途に使われたタブも移動させない", async () => {
  const { state, sandbox } = setup({ redirects: { [CURSOR_URL]: SIGN_IN } });
  await sandbox.openOrFocusCollectorTab(CURSOR_URL);
  Object.assign(state.tabs[0], { url: "https://cursor.com/docs", lastAccessed: state.now + MINUTE });
  for (let i = 0; i < 3; i++) {
    state.now += 60 * MINUTE;
    await sandbox.openOrFocusCollectorTab(CURSOR_URL);
  }
  assert.deepEqual(state.tabs.map((tab) => tab.url), ["https://cursor.com/docs", SIGN_IN]);
});

test("Devin の作業中のタブを使用量ページへ移動させない", async () => {
  const session = "https://app.devin.ai/org/my-org/sessions/abc";
  const { state, sandbox } = setup({ tabs: [{ id: 1, url: session, active: true }] });
  await sandbox.openOrFocusCollectorTab(DEVIN_USAGE_URL);
  await sandbox.openOrFocusCollectorTab(DEVIN_USAGE_URL);
  assert.deepEqual(state.tabs.map((tab) => tab.url), [session, DEVIN_USAGE_URL]);
  assert.deepEqual(state.reloaded, [101]);
  assert.equal(sandbox.isCollectorTabUrl(session), false);
});

test("Devin は設定で表示にするまで巡回しない", async () => {
  const tabs = [{ id: 1, url: "https://app.devin.ai/org/my-org/sessions/abc" }];
  const others = [CURSOR_URL, "https://chatgpt.com", "https://claude.ai"].map((url) => new URL(url).hostname);
  const hostsFor = async (devin) => {
    const local = devin ? { popupProviderPrefs: { devin } } : {};
    const urls = await setup({ tabs, local }).sandbox.getCollectorUrls();
    return [...new Set(urls.map((url) => new URL(url).hostname))];
  };
  assert.deepEqual(await hostsFor(undefined), others);
  assert.deepEqual(await hostsFor({ visible: false }), others);
  assert.deepEqual(await hostsFor({ visible: true }), [...others, "app.devin.ai"]);
});
