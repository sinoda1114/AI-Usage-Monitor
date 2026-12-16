import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../usage-collector.js", import.meta.url), "utf8");

function collector(text, organizations) {
  const requests = [];
  const warnings = [];
  const sandbox = {
    URL,
    console: { ...console, warn: (...args) => warnings.push(args.map(String).join(" ")) },
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    document: {
      body: { innerText: text, childNodes: [], childElementCount: 0 }, title: "Claude", addEventListener() {},
      querySelectorAll: () => text.split("\n").map((innerText) => ({ innerText, childElementCount: 0 })),
    },
    window: {
      location: { href: "https://claude.ai/settings/usage", hostname: "claude.ai", pathname: "/settings/usage" },
      addEventListener() {}, setTimeout: () => 0, clearTimeout() {},
    },
    MutationObserver: class { observe() {} disconnect() {} },
    chrome: {
      runtime: { id: "test", onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
      storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
    },
    fetch: async (url) => {
      requests.push(url);
      if (url.endsWith("/organizations")) return { ok: true, json: async () => organizations };
      return { ok: true, json: async () => ({ five_hour: { utilization: 99 }, seven_day: { utilization: 99 } }) };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { sandbox, requests, warnings };
}

const legacyPage = "現在のセッション 42% 使用済み";

test("組織が1つならその組織のAPI値を使う", async () => {
  const { sandbox, requests } = collector(legacyPage, [{ uuid: "only-org" }]);
  const result = await sandbox.collectClaudeMetrics();
  assert.equal(result.source, "claude-api");
  assert.equal(requests.at(-1), "https://claude.ai/api/organizations/only-org/usage");
  assert.equal(result.metrics.find((m) => m.id === "claude-current-session")?.usedPercentage, 99);
});

test("chat可能な組織が1つならchat不可の組織を除いて選ぶ", () => {
  const { sandbox } = collector(legacyPage, []);
  assert.equal(sandbox.pickClaudeOrgId([
    { uuid: "api-org", capabilities: ["api"] },
    { uuid: "chat-org", capabilities: ["chat"] },
  ]), "chat-org");
});

test("従来形式の単一オブジェクトや包んだ配列でも組織が1つなら選ぶ", () => {
  const { sandbox } = collector(legacyPage, []);
  assert.equal(sandbox.pickClaudeOrgId({ uuid: "single-org" }), "single-org");
  assert.equal(sandbox.pickClaudeOrgId({ organizations: [{ id: "wrapped-org" }] }), "wrapped-org");
});

for (const [name, organizations] of [
  ["chat可能な組織が複数", [{ uuid: "secret-org-a", capabilities: ["chat"] }, { uuid: "secret-org-b", capabilities: ["chat"] }]],
  ["capabilitiesの無い従来形式の組織が複数", [{ uuid: "secret-org-a" }, { uuid: "secret-org-b" }]],
]) {
  test(`${name}なら画面の値はどの組織のものか分からないので採用しない`, async () => {
    const { sandbox, requests, warnings } = collector(legacyPage, organizations);
    assert.equal(sandbox.pickClaudeOrgId(organizations), null);
    const result = await sandbox.collectClaudeMetrics();
    assert.deepEqual(requests, ["https://claude.ai/api/organizations"]);
    assert.equal(result.metrics.length, 0);
    assert.ok(warnings.every((line) => !/secret-org/.test(line)));
  });
}

const modernPage = "今週 1:00 (日曜日)にリセット 37% 使用済み 上限のリセット";
const billingPage = "API クレジット 月間クレジット $200 次回のクレジット 2026年11月8日";

test("組織が複数なら新形式の使用量画面も採用しない", async () => {
  const { sandbox } = collector(modernPage, [{ uuid: "secret-org-a", capabilities: ["chat"] }, { uuid: "secret-org-b", capabilities: ["chat"] }]);
  assert.equal((await sandbox.collectClaudeMetrics()).metrics.length, 0);
});

test("組織が複数なら請求画面の値も採用しない", async () => {
  const { sandbox } = collector(billingPage, [{ uuid: "secret-org-a", capabilities: ["chat"] }, { uuid: "secret-org-b", capabilities: ["chat"] }]);
  sandbox.window.location.href = "https://claude.ai/settings/billing";
  assert.equal((await sandbox.collectClaudeMetrics()).metrics.length, 0);
});

test("組織が1つなら請求画面の値を従来どおり採用する", async () => {
  const { sandbox } = collector(billingPage, [{ uuid: "only-org", capabilities: ["chat"] }]);
  sandbox.window.location.href = "https://claude.ai/settings/billing";
  assert.equal((await sandbox.collectClaudeMetrics()).metrics[0]?.detail, "$200");
});

test("組織一覧を取得できなければ画面の値を採用せず、組織情報をログに出さない", async () => {
  const { sandbox, warnings } = collector(modernPage, []);
  sandbox.fetch = async () => ({ ok: false, status: 401 });
  assert.equal((await sandbox.collectClaudeMetrics()).metrics.length, 0);
  assert.ok(warnings.every((line) => !/secret-org/.test(line)));
});

test("組織が1つなら新形式の使用量画面を従来どおり採用する", async () => {
  const { sandbox } = collector(modernPage, [{ uuid: "only-org", capabilities: ["chat"] }]);
  const result = await sandbox.collectClaudeMetrics();
  assert.equal(result.source, "web-collector");
  assert.equal(result.metrics.find((m) => m.id === "claude-weekly")?.usedPercentage, 37);
});

test("API失敗時の警告に組織IDを含めない", async () => {
  const { sandbox, warnings } = collector("現在のセッション データを読み込めません", [{ uuid: "secret-org-a" }]);
  sandbox.fetch = async (url) => url.endsWith("/organizations")
    ? { ok: true, json: async () => [{ uuid: "secret-org-a" }] }
    : { ok: false, status: 403 };
  assert.equal((await sandbox.collectClaudeMetrics()).metrics.length, 0);
  assert.equal(warnings.length, 1);
  assert.ok(!/secret-org/.test(warnings[0]));
});

test("組織が1つなら画面の値にその組織IDを添えて送る", async () => {
  const { sandbox } = collector(modernPage, [{ uuid: "only-org", capabilities: ["chat"] }]);
  assert.equal((await sandbox.collectClaudeMetrics()).orgId, "only-org");
});
