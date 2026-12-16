import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const messages = JSON.parse(fs.readFileSync(new URL("../_locales/ja/messages.json", import.meta.url), "utf8"));
const element = () => ({
  querySelector: () => ({}), addEventListener() {},
  classList: { add() {}, remove() {}, toggle() {} },
});
const sandbox = {
  document: { getElementById: element },
  chrome: { storage: { onChanged: { addListener() {} } } },
  t: (key) => messages[key]?.message ?? key,
  uiLocale: () => "ja-JP",
};
vm.createContext(sandbox);
const source = fs.readFileSync(new URL("../popup.js", import.meta.url), "utf8");
vm.runInContext(source.replace("void boot();", ""), sandbox);

const included = sandbox.metricRow({ id: "claude-included-credits", label: "Included session credits", usedPercentage: null, detail: "$249 / $250", expiresAt: "11月5日16:59 JST" });
assert.match(included, /セッションクレジット/);
assert.match(included, /\$249 \/ \$250/);
assert.match(included, /有効期限: 11月5日16:59 JST/);
assert.doesNotMatch(included, /リセット|class="bar"/);
const monthly = sandbox.metricRow({ id: "claude-monthly-api-credits", usedPercentage: null, detail: "$200", nextGrantAt: "2026年11月8日" });
assert.match(monthly, /APIクレジット（月額）/);
assert.match(monthly, /次回付与: 2026年11月8日/);
assert.doesNotMatch(monthly, /残高|リセット|class="bar"/);
const card = sandbox.providerCard("claude", { metrics: [
  { id: "claude-monthly-api-credits", usedPercentage: null, detail: "$200" },
  { id: "claude-weekly", usedPercentage: 5 },
  { id: "claude-included-credits", usedPercentage: null, detail: "$249 / $250" },
  { id: "claude-monthly-spending", usedPercentage: 0 },
] });
assert.ok(card.indexOf("週間制限") < card.indexOf("セッションクレジット"));
assert.ok(card.indexOf("セッションクレジット") < card.indexOf("月間支出"));
assert.ok(card.indexOf("月間支出") < card.indexOf("APIクレジット（月額）"));
assert.match(sandbox.providerCard("claude", { limitsError: true, metrics: [] }), /Claude の使用率を更新できません/);
const selectionRequired = sandbox.providerCard("claude", { limitsError: true, limitsErrorReason: "org-selection-required", metrics: [] });
assert.equal(selectionRequired.includes(messages.popup_claudeOrgSelectionRequired.message), true);
assert.doesNotMatch(selectionRequired, /前回の取得値/);
assert.equal(sandbox.providerCard("claude", { limitsError: true, limitsErrorReason: "org-selection-invalid", metrics: [] })
  .includes(messages.popup_claudeOrgSelectionInvalid.message), true);
assert.doesNotMatch(sandbox.metricRow({ id: "claude-fable", label: "Fable", usedPercentage: 63, resetAt: "2026-11-14T16:00:00.000Z" }), /2026-11-14T/);
assert.match(sandbox.metricRow({ id: "cursor-grok-bot", usedPercentage: 8 }), /Grok Bot（週間）/);
const onDemand = sandbox.metricRow({ id: "cursor-on-demand", usedPercentage: 75, resetAt: "11月6日", detail: "$22.63 / $30" });
assert.match(onDemand, /\$22.63 \/ \$30/, "spending amount must remain visible alongside a reset date");
assert.equal(sandbox.weekdayIndexFromLabel("日曜日"), 0);
assert.equal(sandbox.weekdayIndexFromLabel("土曜日"), 6);
const escaped = sandbox.metricRow({ id: "claude-monthly-api-credits", usedPercentage: null, detail: "$200", nextGrantAt: '<img src=x onerror="alert(1)">' });
assert.doesNotMatch(escaped, /<img/);
assert.match(escaped, /&lt;img/);
const baseKeys = Object.keys(messages).sort();
for (const locale of ["en", "ja", "zh_CN", "ko", "es"]) {
  const translated = JSON.parse(fs.readFileSync(new URL(`../_locales/${locale}/messages.json`, import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(translated).sort(), baseKeys);
}
console.log("OK popup metrics: credit amounts, expiry vs next grant, translated labels, escaped metadata, five locales");
