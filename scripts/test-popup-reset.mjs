import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../popup.js", import.meta.url), "utf8");

function loadPopup() {
  const element = () => ({
    addEventListener() {},
    querySelector: () => null,
    getAttribute: () => null,
    setAttribute() {},
    toggleAttribute() {},
    classList: { add() {}, remove() {}, toggle() {} },
  });
  const sandbox = {
    console,
    Intl,
    t: (key) => key,
    uiLocale: () => "ja",
    applyI18n() {},
    initI18n: () => new Promise(() => {}),
    document: { getElementById: element },
    window: { setTimeout() {} },
    chrome: { storage: { onChanged: { addListener() {} } }, runtime: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox;
}

const popup = loadPopup();
const session = { id: "claude-current-session" };
const cursor = { id: "cursor-total" };
const local = (...parts) => new Date(...parts).toISOString();
// 2026-12-26 is a Saturday.
const saturday = local(2026, 11, 26, 9, 30);

test("「あと何時間」は表示した時刻ではなく取得した時刻から数える", () => {
  assert.equal(popup.normalizeResetValue("2 hours 15 minutes later", session, saturday), "11:45");
  assert.equal(popup.normalizeResetValue("2 時間 15 分後にリセット", session, saturday), "11:45");
  assert.equal(popup.normalizeResetValue("45 minutes", session, saturday), "10:15");
  const html = popup.providerCard("claude", {
    name: "Claude",
    collectedAt: saturday,
    metrics: [{ ...session, usedPercentage: 10, resetAt: "2 hours later" }],
  });
  assert.match(html, /11:30/);
});

test("リセット日が今日でも曜日を来年の日付で計算しない", () => {
  for (const value of ["Dec 26", "12月26日", "12/26", "26日"]) {
    assert.equal(popup.normalizeResetValue(value, cursor, saturday), "12/26(土)", value);
  }
});

test("過ぎた月日は次の年、過ぎた日は次の月とみなす", () => {
  assert.equal(popup.normalizeResetValue("Jan 5", cursor, saturday), "01/05(火)");
  assert.equal(popup.normalizeResetValue("5日", cursor, saturday), "01/05(火)");
});

test("月名の省略なし、残り日数、時刻が付いた英語の日付も同じ形にそろえる", () => {
  assert.equal(popup.normalizeResetValue("January 5 (10 days)", cursor, saturday), "01/05(火)");
  assert.equal(popup.normalizeResetValue("Dec 28, 5:00\u202fPM", { id: "other" }, saturday), "12/28 17:00");
  assert.equal(popup.normalizeResetValue("Dec 28, 12:05 AM", { id: "other" }, saturday), "12/28 00:05");
});

test("日付として読めない文字列はそのまま返す", () => {
  assert.equal(popup.normalizeResetValue("soon", cursor, saturday), "soon");
});
