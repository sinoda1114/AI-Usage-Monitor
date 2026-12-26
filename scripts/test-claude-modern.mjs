import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../usage-collector.js", import.meta.url), "utf8");
const usageText = `ご利用状況 Ultra
新しい週が始まりました。週間上限の5%を使用済みです。
今週 1:00 (日曜日)にリセット 5% 使用済み
上限のリセット 現在リセットはありません
クラウドセッションクレジット
クラウドセッションに自動的に適用されます。
含まれるクレジット 11月5日16:59 JSTに期限切れ $250のうち残り$249
使用クレジット $0
使用クレジットをオンにすると、プランの上限に達した場合もClaudeを引き続き使用できます。
使用クレジットを購入・最大30%オフ
月間支出上限 今月は $10 中 $0.00 を使用 自動チャージがオフです
今週の製品別使用状況 Claude Code 93% チャット 0% Cowork 7% その他 0%`;
const billingText = `Ultraプラン 毎週Proの10倍の使用量
APIクレジット example-org リンク済み
月間クレジット $200 次回のクレジット 2026年11月8日
お支払い 支払い方法を追加 使用クレジット $0.00 現在の残高`;

function collector(text, href = "https://claude.ai/new#settings/usage") {
  const body = { innerText: text, childNodes: [], childElementCount: 0 };
  const snapshots = [];
  const sandbox = {
    console, URL,
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    document: {
      body, title: "Claude", addEventListener() {},
      querySelectorAll: () => text.split("\n").map((innerText) => ({ innerText, childElementCount: 0 })),
    },
    window: {
      location: { href, hostname: "claude.ai", pathname: new URL(href).pathname },
      addEventListener() {}, setTimeout: () => 0, clearTimeout() {},
    },
    MutationObserver: class { observe() {} disconnect() {} },
    chrome: {
      runtime: { id: "test", onMessage: { addListener() {} },
        sendMessage: async (message) => { if (message.snapshot) snapshots.push(message.snapshot); return { ok: true }; } },
      storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
    },
    fetch: async (url) => ({ ok: true, json: async () => url.endsWith("/organizations")
      ? [{ uuid: "org" }]
      : { seven_day: { utilization: 5 }, five_hour: { utilization: 8 } } }),
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { sandbox, snapshots };
}

const { sandbox, snapshots } = collector(usageText);
const metrics = sandbox.metricsFromBars("claude");
const weekly = metrics.find((m) => m.id === "claude-weekly");
assert.equal(weekly?.usedPercentage, 5, "modern weekly limit is missing");
assert.equal(weekly?.resetAt, "1:00 (日曜日)にリセット");
assert.equal(metrics.length, 4, "announcements and product shares must not become usage limits");
const included = metrics.find((m) => m.id === "claude-included-credits");
assert.equal(included?.detail, "$249 / $250");
assert.equal(included?.expiresAt, "11月5日16:59 JST");
assert.equal(included?.resetAt, undefined, "expiry is not a reset");
assert.equal(included?.usedPercentage, null);
assert.equal(metrics.find((m) => m.id === "claude-usage-credits")?.detail, "$0");
const spending = metrics.find((m) => m.id === "claude-monthly-spending");
assert.equal(spending?.usedPercentage, 0);
assert.equal(spending?.detail, "$0.00 / $10");
const collected = await sandbox.collectClaudeMetrics();
assert.equal(collected.metrics.filter((m) => m.id === "claude-weekly").length, 1);
assert.ok(!collected.metrics.some((m) => /93|Cowork|新しい週/.test(m.label)));
await sandbox.sendSnapshot();
assert.equal(snapshots.at(-1)?.scope, "usage");

const loading = collector("ご利用状況 Ultra 今週 上限のリセット 今週の製品別使用状況 Claude Code 93% Cowork 7%");
assert.equal(loading.sandbox.metricsFromBars("claude").length, 0, "loading must not use product shares as limits");

const starting = collector("Claude 設定 使用量");
let requests = 0;
starting.sandbox.fetch = async (url) => {
  if (url.endsWith("/organizations")) return { ok: true, json: async () => [{ uuid: "org" }] };
  requests++;
  throw new TypeError("Failed to fetch");
};
const pending = await starting.sandbox.collectClaudeMetrics();
assert.equal(requests, 0, "loading page must not start the legacy API request");
assert.equal(pending.metrics.length, 0);
starting.sandbox.document.body.innerText = usageText;
const afterLoad = await starting.sandbox.collectClaudeMetrics();
assert.equal(afterLoad.metrics.find((metric) => metric.id === "claude-weekly")?.usedPercentage, 5);
assert.equal(requests, 0, "loaded modern page must collect without the legacy API");

const fallback = collector("現在のセッション 42% 使用済み");
let warnings = 0;
fallback.sandbox.console = { ...console, warn: () => warnings++ };
fallback.sandbox.fetch = async (url) => {
  if (url.endsWith("/organizations")) return { ok: true, json: async () => [{ uuid: "org" }] };
  throw new TypeError("Failed to fetch");
};
const fallbackResult = await fallback.sandbox.collectClaudeMetrics();
assert.equal(fallbackResult.metrics.find((metric) => metric.id === "claude-current-session")?.usedPercentage, 42);
assert.equal(warnings, 0, "successful DOM fallback must not report an extension error");

const failedFallback = collector("現在のセッション データを読み込めません");
let failureWarnings = 0;
failedFallback.sandbox.console = { ...console, warn: () => failureWarnings++ };
failedFallback.sandbox.fetch = async (url) => {
  if (url.endsWith("/organizations")) return { ok: true, json: async () => [{ uuid: "org" }] };
  throw new TypeError("Failed to fetch");
};
assert.equal((await failedFallback.sandbox.collectClaudeMetrics()).metrics.length, 0);
assert.equal(failureWarnings, 1, "failed API and DOM collection must still be reported");

for (const href of ["https://claude.ai/new#settings/billing", "https://claude.ai/settings/billing", "https://claude.ai/new/settings/billing"]) {
  const billing = collector(billingText, href);
  assert.equal(await billing.sandbox.resolveProvider(), "claude");
  await billing.sandbox.sendSnapshot();
  const snapshot = billing.snapshots.at(-1);
  assert.equal(snapshot?.scope, "billing");
  assert.equal(snapshot.metrics.length, 1);
  const monthly = snapshot.metrics[0];
  assert.equal(monthly.id, "claude-monthly-api-credits");
  assert.equal(monthly.detail, "$200");
  assert.equal(monthly.usedPercentage, null);
  assert.equal(monthly.nextGrantAt, "2026年11月8日");
  assert.equal(monthly.resetAt, undefined);
}
console.log("OK Claude modern: weekly, included credits, usage credits, spending, monthly API grant, scoped snapshots");
