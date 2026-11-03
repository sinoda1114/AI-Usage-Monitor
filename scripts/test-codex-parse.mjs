import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, "..", "usage-collector.js"), "utf8");

function createCollectorWithText(pageText, href = "https://chatgpt.com/settings/usage?tab=overview") {
  const body = {
    innerText: pageText,
    childNodes: [],
    shadowRoot: null,
    childElementCount: 0,
  };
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
      title: "Codex Analytics",
      addEventListener() {},
      querySelectorAll() {
        return [];
      },
    },
    window: {
      location: {
        href,
        hostname: "chatgpt.com",
      },
      addEventListener() {},
      setTimeout() {
        return 0;
      },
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
  return sandbox;
}

function runCollectorWithText(pageText) {
  return createCollectorWithText(pageText).metricsFromBars("codex");
}

const metrics = runCollectorWithText(
  "Codex の上限まであと少しです。5時間枠の上限は2026/06/19 1:50にリセットされます。 " +
    "残高 5時間の使用制限 6% 残り リセット: 2026/06/19 1:50 " +
    "週間利用上限 65% 残り リセット: 2026/06/25 9:04 " +
    "残りのクレジット 0"
);

const compactMetrics = runCollectorWithText(
  "5時間の使用制限 86% 使用済み リセット: 6:52 週間利用上限 61% 残り リセット: 2026/06/25 9:04"
);

const fiveHour = metrics.find((m) => m.id === "codex-five-hour");
const weekly = metrics.find((m) => m.id === "codex-weekly");
const credits = metrics.find((m) => m.id === "codex-credits");
const compactFiveHour = compactMetrics.find((m) => m.id === "codex-five-hour");
const compactWeekly = compactMetrics.find((m) => m.id === "codex-weekly");
const problems = [];

const overviewText =
  "プランの利用上限 週ごとの利用上限 6日21時間後にリセット 残り93% " +
  "クレジット 残り0クレジット 現在の残高 " +
  "利用上限のリセット 5時間あたりの利用枠、1週間あたりの利用枠 " +
  "1 日の使用量 2026年9月5日 デスクトップアプリ 87%";
const overview = createCollectorWithText(overviewText);
const overviewMetrics = overview.metricsFromBars("codex");
if (await overview.resolveProvider() !== "codex") problems.push("overview provider not recognized");
if (overviewMetrics.find((m) => m.id === "codex-weekly")?.usedPercentage !== 7) {
  problems.push("overview remaining 93% must produce used 7%");
}
if (overviewMetrics.find((m) => m.id === "codex-weekly")?.resetAt !== "165 hours later") {
  problems.push("overview reset must preserve both days and hours");
}
if (overviewMetrics.find((m) => m.id === "codex-credits")?.detail !== "0") {
  problems.push("overview credits not parsed");
}
if (overviewMetrics.length !== 2) problems.push("overview parsed unrelated daily usage");
const novemberCases = [
  {
    name: "November overview screenshot",
    text: "プランの利用上限 週ごとの利用上限 リセットまで20 時間 22 分 残り95% 最近のプラン利用状況 95% 残高履歴はまだありません クレジット 残り0クレジット",
    used: 5,
    reset: "20 hours 22 minutes later",
  },
  {
    name: "November whitespace and full remaining quota",
    text: "週ごとの利用上限\nリセットまで 1 日 2 時間 15 分\n残り 100 % 最近のプラン利用状況 95% 残り0クレジット",
    used: 0,
    reset: "26 hours 15 minutes later",
  },
  {
    name: "November exhausted quota",
    text: "週ごとの利用上限 リセットまで 22 分 残り0% 最近のプラン利用状況 95% 残り0クレジット",
    used: 100,
    reset: "0 hours 22 minutes later",
  },
  {
    name: "Overview without reset text",
    text: "週ごとの利用上限 残り95% 最近のプラン利用状況 95% 残り0クレジット",
    used: 5,
    reset: undefined,
  },
];
for (const entry of novemberCases) {
  const actual = runCollectorWithText(entry.text);
  const limit = actual.find((metric) => metric.id === "codex-weekly");
  if (limit?.usedPercentage !== entry.used || limit?.resetAt !== entry.reset) {
    problems.push(`${entry.name}: expected used=${entry.used}, reset=${entry.reset}; got ${JSON.stringify(limit)}`);
  }
  if (actual.length !== 2) problems.push(`${entry.name}: expected only the weekly limit and credits`);
}
const minuteMetrics = runCollectorWithText(
  "5時間ごとの利用上限 2時間30分後にリセット 残り80% " +
  "週ごとの利用上限 1日2時間15分後にリセット 残り0% 残り12.5クレジット"
);
if (minuteMetrics.find((m) => m.id === "codex-five-hour")?.usedPercentage !== 20 ||
    minuteMetrics.find((m) => m.id === "codex-five-hour")?.resetAt !== "2 hours 30 minutes later") {
  problems.push("overview five-hour limit or minute reset not parsed");
}
if (minuteMetrics.find((m) => m.id === "codex-weekly")?.usedPercentage !== 100 ||
    minuteMetrics.find((m) => m.id === "codex-weekly")?.resetAt !== "26 hours 15 minutes later") {
  problems.push("overview limits leaked across sections");
}
if (minuteMetrics.find((m) => m.id === "codex-credits")?.detail !== "12.5") {
  problems.push("overview decimal credits not parsed");
}
if (await createCollectorWithText("", "https://chatgpt.com/codex/cloud/settings/analytics#usage").resolveProvider() !== "codex") {
  problems.push("legacy provider no longer recognized");
}
if (await createCollectorWithText("", "https://chatgpt.com/c/chat").resolveProvider() !== null) {
  problems.push("ordinary chat must not collect limits");
}
if (await createCollectorWithText("利用履歴 タスク 35.8%", "https://chatgpt.com/settings/usage?tab=analytics#usage").resolveProvider() !== null) {
  problems.push("analytics must not collect chart percentages as limits");
}

if (fiveHour?.usedPercentage !== 94) problems.push(`five-hour value bad: ${fiveHour?.usedPercentage}`);
if (fiveHour?.resetAt !== "2026/06/19 1:50") problems.push(`five-hour reset bad: ${fiveHour?.resetAt}`);
if (weekly?.usedPercentage !== 35) problems.push(`weekly value bad: ${weekly?.usedPercentage}`);
if (weekly?.resetAt !== "2026/06/25 9:04") problems.push(`weekly reset bad: ${weekly?.resetAt}`);
if (credits?.detail !== "0") problems.push(`credits bad: ${credits?.detail}`);
if (compactFiveHour?.resetAt !== "6:52") {
  problems.push(`compact five-hour reset leaked: ${compactFiveHour?.resetAt}`);
}
if (compactWeekly?.usedPercentage !== 39) {
  problems.push(`compact weekly value bad: ${compactWeekly?.usedPercentage}`);
}

if (problems.length > 0) {
  console.error("NG Codex parse");
  for (const metric of metrics) console.error(metric);
  for (const problem of problems) console.error("!", problem);
  process.exit(1);
}

console.log("OK Codex parse: overview and legacy limits, remaining credits, reset durations, and provider routes");
