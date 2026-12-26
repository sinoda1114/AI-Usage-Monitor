import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../background.js", import.meta.url), "utf8");
const usage = (percentage = 5) => ({
  provider: "claude", scope: "usage", name: "Claude", url: "https://claude.ai/new#settings/usage",
  title: "Usage", source: "web-collector", collectedAt: "2026-11-03T10:00:00Z", status: "ok",
  metrics: [{ id: "claude-weekly", usedPercentage: percentage }],
});
const billing = (amount = "$200") => ({
  provider: "claude", scope: "billing", name: "Claude", url: "https://claude.ai/new#settings/billing",
  title: "Billing", source: "web-collector", collectedAt: "2026-11-03T11:00:00Z", status: "ok",
  metrics: [{ id: "claude-monthly-api-credits", usedPercentage: null, detail: amount, nextGrantAt: "2026-11-08" }],
});

test("API更新では古いセッション指標を消し請求クレジットは残す", async () => {
  const { save, current } = background({ providers: { claude: { metrics: [
    { id: "claude-current-session", usedPercentage: 92 },
    { id: "claude-sonnet", usedPercentage: 70 },
    { id: "claude-monthly-api-credits", detail: "$200" },
  ] } } });
  await save({ ...usage(11), scope: "limits", source: "claude-api" });
  assert.deepEqual(current().providers.claude.metrics.map((m) => m.id), ["claude-weekly", "claude-monthly-api-credits"]);
});

function background(initialStore = { providers: {} }) {
  let store = structuredClone(initialStore);
  let failNext = false;
  const event = () => ({ addListener() {} });
  const sandbox = {
    console, URL, Date,
    importScripts() {}, initI18n: async () => {},
    chrome: {
      runtime: { onInstalled: event(), onStartup: event(), onMessage: event() },
      storage: {
        onChanged: event(),
        local: {
          get: async () => ({ aiUsageStore: structuredClone(store) }),
          set: async ({ aiUsageStore }) => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            if (failNext) { failNext = false; throw new Error("保存失敗"); }
            store = structuredClone(aiUsageStore);
          },
        },
      },
      alarms: { onAlarm: event() }, tabs: { onUpdated: event() },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { save: (snapshot) => sandbox.saveLocalSnapshot(snapshot),
    current: () => store, fail: () => { failNext = true; } };
}

test("請求情報の後にusageを保存しても月間APIクレジットが残る", async () => {
  const { save, current } = background();
  await save(billing());
  await save(usage());
  const claude = current().providers.claude;
  assert.deepEqual(claude.metrics.map((metric) => metric.id), ["claude-weekly", "claude-monthly-api-credits"]);
  assert.equal(claude.url, usage().url);
  assert.equal(claude.billingCollectedAt, billing().collectedAt);
});

test("usageの後に請求情報を保存してもusageの情報と収集日時を維持する", async () => {
  const { save, current } = background();
  await save(usage());
  await save(billing());
  const claude = current().providers.claude;
  assert.equal(claude.metrics.length, 2);
  for (const key of ["url", "title", "source", "collectedAt"]) assert.equal(claude[key], usage()[key]);
});

test("scopeを持たない既存usageデータも請求情報と統合する", async () => {
  const { scope, ...legacy } = usage();
  const { save, current } = background({ providers: { claude: legacy } });
  await save(billing());
  await save({ ...legacy, metrics: [{ id: "claude-weekly", usedPercentage: 8 }] });
  assert.equal(current().providers.claude.metrics.length, 2);
});

test("請求データの再取得は同じクレジット項目を置き換える", async () => {
  const { save, current } = background();
  await save(usage());
  await save(billing());
  await save(billing("$250"));
  const credits = current().providers.claude.metrics.filter((metric) => metric.id === "claude-monthly-api-credits");
  assert.equal(credits.length, 1);
  assert.equal(credits[0].detail, "$250");
  assert.equal(current().providers.claude.metrics[0].usedPercentage, 5);
});

test("usageの再取得は古いusage項目を残さずbillingだけ保持する", async () => {
  const { save, current } = background();
  await save({ ...usage(), metrics: [...usage().metrics, { id: "claude-current-session", usedPercentage: 10 }] });
  await save(billing());
  await save(usage(9));
  assert.deepEqual(current().providers.claude.metrics.map((metric) => metric.id), ["claude-weekly", "claude-monthly-api-credits"]);
});

test("空のローディングsnapshotは現在のusageとbillingを消さない", async () => {
  const { save, current } = background();
  await save(usage());
  await save(billing());
  await save({ ...usage(), metrics: [] });
  await save({ ...billing(), metrics: [] });
  assert.equal(current().providers.claude.metrics.length, 2);
});

test("usageとbillingの同時保存で両方が残る", async () => {
  const { save, current } = background();
  await Promise.all([save(usage()), save(billing())]);
  assert.equal(current().providers.claude.metrics.length, 2);
});

test("別providerの同時保存でも一方が消えない", async () => {
  const { save, current } = background();
  await Promise.all([save(usage()), save({ provider: "codex", metrics: [{ id: "codex-weekly", usedPercentage: 5 }] })]);
  assert.ok(current().providers.claude);
  assert.ok(current().providers.codex);
});

test("保存が失敗しても後続snapshotは保存できる", async () => {
  const { save, current, fail } = background();
  fail();
  await assert.rejects(save(usage()), /保存失敗/);
  await save(billing());
  assert.equal(current().providers.claude.metrics[0].detail, "$200");
});

test("使用量画面の後続更新がAPIの週間とFableを消さない", async () => {
  const { save, current } = background();
  await save({ ...usage(), scope: "limits", source: "claude-api", metrics: [
    { id: "claude-weekly", usedPercentage: 43 }, { id: "claude-fable", usedPercentage: 63 },
  ] });
  await save({ ...usage(42), collectedAt: "2026-11-03T12:00:00Z", metrics: [
    { id: "claude-weekly", usedPercentage: 42 }, { id: "claude-usage-credits", detail: "$5" },
  ] });
  const claude = current().providers.claude;
  assert.equal(claude.metrics.find((m) => m.id === "claude-weekly").usedPercentage, 43);
  assert.equal(claude.metrics.find((m) => m.id === "claude-fable").usedPercentage, 63);
  assert.equal(claude.metrics.find((m) => m.id === "claude-usage-credits").detail, "$5");
  assert.equal(claude.collectedAt, "2026-11-03T10:00:00Z");
});

test("API失敗中の部分取得では取得した週間値を使い欠けたFableは保持する", async () => {
  const { save, current } = background();
  await save({ ...usage(), scope: "limits", metrics: [
    { id: "claude-weekly", usedPercentage: 43 }, { id: "claude-fable", usedPercentage: 63 },
  ] });
  await save({ provider: "claude", scope: "limits-error", metrics: [] });
  await save({ ...usage(42), collectedAt: "2026-11-03T12:00:00Z" });
  const claude = current().providers.claude;
  assert.equal(claude.metrics.find((m) => m.id === "claude-weekly").usedPercentage, 42);
  assert.equal(claude.metrics.find((m) => m.id === "claude-fable").usedPercentage, 63);
  assert.equal(claude.limitsError, true);
});

test("API正常時は取得済みのセッション枠をページの古い値で上書きしない", async () => {
  const { save, current } = background();
  await save({ ...usage(), scope: "limits", metrics: [
    { id: "claude-weekly", usedPercentage: 43 }, { id: "claude-current-session", usedPercentage: 30 },
  ] });
  await save({ ...usage(), metrics: [{ id: "claude-current-session", usedPercentage: 90 }] });
  assert.equal(current().providers.claude.metrics.find((m) => m.id === "claude-current-session").usedPercentage, 30);
});

test("APIが返さない指標はページの後続更新で新しい値を使う", async () => {
  const { save, current } = background();
  await save({ ...usage(43), scope: "limits" });
  await save({ ...usage(), metrics: [{ id: "claude-sonnet", usedPercentage: 20 }] });
  await save({ ...usage(), metrics: [{ id: "claude-sonnet", usedPercentage: 30 }] });
  assert.equal(current().providers.claude.metrics.find((m) => m.id === "claude-sonnet").usedPercentage, 30);
});
