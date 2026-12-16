import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, "..", "usage-collector.js"), "utf8");

const text =
  "CURRENT PLAN Pro $20/mo Resets on 8月18日 (30 days remaining) " +
  "Included in Pro Total 14% 6% First-Party Models and 69% API used " +
  "First-Party Models 6% Additional usage beyond limits consumes API quota " +
  "API 69% Additional usage beyond limits consumes on-demand spend.";

const body = { innerText: text, childNodes: [], shadowRoot: null, childElementCount: 0 };
const sandbox = {
  console,
  Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
  URL,
  Number,
  Math,
  Boolean,
  String,
  WeakSet,
  Date,
  MutationObserver: class {
    observe() {}
    disconnect() {}
  },
  document: {
    body,
    title: "Cursor usage",
    addEventListener() {},
    querySelectorAll() { return []; },
  },
  window: {
    location: { href: "https://cursor.com/settings", hostname: "cursor.com" },
    addEventListener() {},
    setTimeout() { return 0; },
    clearTimeout() {},
  },
  chrome: {
    runtime: { id: "test", onMessage: { addListener() {} } },
    storage: { onChanged: { addListener() {} }, local: { get: async () => ({}) } },
  },
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src, sandbox);

const metrics = sandbox.metricsFromBars("cursor");
const expected = new Map([
  ["cursor-total", 14],
  ["cursor-first-party-models", 6],
  ["cursor-api", 69],
]);
const problems = [];
for (const [id, percentage] of expected) {
  const metric = metrics.find((candidate) => candidate.id === id);
  if (metric?.usedPercentage !== percentage) problems.push(`${id} != ${percentage}`);
}

console.log(`metrics: ${metrics.map((metric) => `${metric.id}=${metric.usedPercentage}%`).join(", ")}`);
if (problems.length > 0) {
  console.error(`NG: ${problems.join(", ")}`);
  process.exit(1);
}
console.log("OK Cursor parse: Total, First-Party Models, and API");

const novemberText =
  "Back Overview Settings Usage Spending CURRENT PLAN Pro+ $60/mo " +
  "Usage limits reset on 11月6日 (4 days left) Adjust Plan " +
  "UPGRADE AVAILABLE Ultra $200/mo Get maximum value with 20x usage limits and early access to advanced features. Upgrade " +
  "Included in Pro+ Cursor Models · Includes Cursor Grok and Composer 100% used " +
  "Additional usage beyond limits consumes Other Models quota or on-demand spend. " +
  "Other Models 100% used Additional usage beyond limits consumes on-demand spend. " +
  "Grok Bot Included in Pro+. Learn more Weekly usage 8% used Resets 11月7日 (5 days left) " +
  "Additional usage beyond limits consumes on-demand spend. " +
  "On-Demand Usage On-Demand $22.63 / $30 Requests stop at this limit. " +
  "Monthly Limit Set a fixed amount or make it unlimited. Fixed 30 Save";

function collectText(value, candidates = []) {
  body.innerText = value;
  sandbox.document.querySelectorAll = () => candidates.map((innerText) => ({ innerText, childElementCount: 0 }));
  return JSON.parse(JSON.stringify(sandbox.metricsFromBars("cursor")));
}

const novemberMetrics = collectText(novemberText, [
  "Cursor Models · Includes Cursor Grok and Composer 100% used",
  "100% used",
  "Other Models 100% used",
  "Weekly usage 8% used",
]);
assert.deepEqual(novemberMetrics.map(({ id }) => id), [
  "cursor-models", "cursor-other-models", "cursor-grok-bot", "cursor-on-demand",
]);
assert.deepEqual(novemberMetrics.map(({ usedPercentage }) => usedPercentage), [100, 100, 8, 75]);
assert.equal(novemberMetrics[0].label, "Cursor Models");
assert.equal(novemberMetrics[0].resetAt, "11月6日 (4 days left)");
assert.equal(novemberMetrics[1].resetAt, "11月6日 (4 days left)");
assert.equal(novemberMetrics[2].label, "Grok Bot");
assert.equal(novemberMetrics[2].resetAt, "11月7日 (5 days left)");
assert.equal(novemberMetrics[3].detail, "$22.63 / $30");
assert.equal(novemberMetrics[3].resetAt, "11月6日 (4 days left)");

const zeroMetrics = collectText(
  novemberText.replace("Composer 100%", "Composer 0%").replace("$22.63 / $30", "$0 / $30")
);
assert.equal(zeroMetrics[0].usedPercentage, 0);
assert.equal(zeroMetrics[3].usedPercentage, 0);
assert.equal(zeroMetrics[3].detail, "$0 / $30");

const noWeeklyReset = collectText(novemberText.replace("Resets 11月7日 (5 days left)", ""));
assert.equal(noWeeklyReset.find(({ id }) => id === "cursor-grok-bot").resetAt, undefined);

const otherModelsOnly = collectText(
  "Included in Pro+ Other Models 42% used Additional usage beyond limits consumes on-demand spend.",
  ["Usage 100%", "Other Models 42% used"]
);
assert.deepEqual(otherModelsOnly.map(({ id }) => id), ["cursor-other-models"]);
assert.equal(otherModelsOnly[0].usedPercentage, 42);

const noQuota = collectText("Included in Pro+ Cursor Models Other Models Grok Bot Weekly usage", ["Usage 100%"]);
assert.deepEqual(noQuota, []);
console.log("OK Cursor November layout: stable metrics, separate resets, on-demand spending, no duplicate fallback rows");

const v2 = collectText(
  "Usage & Billing Overview Pro+ $60/mo. Renews Jan 6, 2027 " +
  "13 % of Grok Models Resets Jan 6, 2027 (UTC) 21% of Other Models Monthly included usage " +
  "On-demand usage Dec 6, 2026 - Dec 10, 2026 $2.50 / $10.00 Subtotal $2.50"
);
assert.deepEqual(v2.map(({ id }) => id), ["cursor-grok-models", "cursor-other-models", "cursor-on-demand"]);
assert.deepEqual(v2.map(({ usedPercentage }) => usedPercentage), [13, 21, 25]);
assert.equal(v2[0].resetAt, "2027-01-06T00:00:00.000Z");
assert.equal(v2[2].detail, "$2.50 / $10.00");
