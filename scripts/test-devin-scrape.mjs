import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../usage-collector.js", import.meta.url), "utf8");

function loadCollector({ text = "", nodes, href = "https://app.devin.ai/org/my-org/settings/usage", devinOrgSlug } = {}) {
  const url = new URL(href);
  const sandbox = {
    console: { ...console, info() {} },
    URL,
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    document: {
      body: { nodeType: 1, tagName: "BODY", innerText: text, childNodes: nodes ?? [] },
      title: "Devin",
      addEventListener() {},
      querySelectorAll: () => [],
    },
    window: {
      location: { href, hostname: url.hostname, pathname: url.pathname },
      addEventListener() {},
      setTimeout: () => 0,
      clearTimeout() {},
    },
    chrome: {
      runtime: { id: "test", onMessage: { addListener() {} } },
      storage: { onChanged: { addListener() {} }, local: { get: async () => ({ devinOrgSlug }) } },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox;
}

function scrape(provider, text) {
  const metrics = loadCollector({ text }).metricsFromBars(provider);
  return Object.fromEntries(metrics.map((metric) => [metric.id, metric]));
}

test("日次と週次の使用率とリセットを別々に読み取る", () => {
  const metrics = scrape(
    "devin",
    "Your included usage Daily quota 10% used Resets in 53 minutes Weekly quota 30% used Resets in 4 days On-demand usage"
  );
  assert.equal(metrics["devin-daily-quota"].usedPercentage, 10);
  assert.equal(metrics["devin-daily-quota"].resetAt, "53 minutes");
  assert.equal(metrics["devin-weekly-quota"].usedPercentage, 30);
  assert.equal(metrics["devin-weekly-quota"].resetAt, "4 days");
});

test("残高はマイナスの位置や文末の句点に左右されない", () => {
  for (const [text, expected] of [
    ["Remaining balance $-0.10 No on-demand balance", "$-0.10"],
    ["Remaining balance -$0.10", "$-0.10"],
    ["Remaining balance: $1,250.50.", "$1250.50"],
  ]) {
    assert.equal(scrape("devin", text)["devin-on-demand-balance"].detail, expected, text);
  }
});

test("ACU は小数と桁区切りを含めて計算する", () => {
  for (const [text, percentage] of [
    ["12.5 / 250 ACUs used", 5],
    ["1,250 / 5,000 ACUs", 25],
    ["ACUs: 30 / 60", 50],
  ]) {
    assert.equal(scrape("devin", text)["devin-acu"].usedPercentage, percentage, text);
  }
});

test("Codex の使用率の「remaining」をクレジット残高と取り違えない", () => {
  const limits = "5-hour usage limit 84% remaining Weekly usage limit 60% remaining";
  assert.equal(scrape("codex", limits)["codex-credits"], undefined);
  assert.equal(scrape("codex", `${limits} Credits remaining 42`)["codex-credits"].detail, "42");
  assert.equal(scrape("codex", `${limits} 42 credits remaining`)["codex-credits"].detail, "42");
});

test("画面に見えない script と style の中身は読まない", () => {
  const text = (value) => ({ nodeType: 3, textContent: value });
  const element = (tagName, value) => ({ nodeType: 1, tagName, childNodes: [text(value)] });
  const collector = loadCollector({
    nodes: [element("SCRIPT", "Daily quota 99% used"), element("STYLE", ".a{}"), element("DIV", "Daily quota 8% used")],
  });
  assert.equal(collector.compactText(), "Daily quota 8% used");
});

test("使用量ページだけを Devin として扱い、保存済みスラッグとの違いは問わない", async () => {
  const resolve = (href, devinOrgSlug) => loadCollector({ href, devinOrgSlug }).resolveProvider();
  assert.equal(await resolve("https://app.devin.ai/org/my-org/settings/usage"), "devin");
  assert.equal(await resolve("https://app.devin.ai/org/my-org/settings/usage", "other-org"), "devin");
  assert.equal(await resolve("https://app.devin.ai/org/my-org/sessions/abc", "my-org"), null);
});
