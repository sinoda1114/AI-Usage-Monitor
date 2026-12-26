import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../options.js", import.meta.url), "utf8");

function options(stored = {}, listResponse = { ok: true, organizations: [] }) {
  const elements = {};
  const element = (id) => (elements[id] ??= {
    id, value: "", textContent: "", hidden: false, disabled: false, children: [],
    addEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
    replaceChildren(...nodes) { this.children = nodes; },
    appendChild(node) { this.children.push(node); },
  });
  const messages = [];
  const sandbox = {
    document: { getElementById: element, createElement: () => ({}) },
    window: { setTimeout() {} },
    t: (key) => `<${key}>`,
    getLanguageChoice: () => "",
    chrome: {
      runtime: { sendMessage: async (message) => { messages.push(message); return listResponse; } },
      storage: { local: {
        get: async () => stored,
        set: async (patch) => { Object.assign(stored, patch); },
        remove: async (keys) => { for (const key of [keys].flat()) delete stored[key]; },
      } },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source.replace("void load();", ""), sandbox);
  return { sandbox, elements, messages, stored };
}

const plain = (value) => JSON.parse(JSON.stringify(value));

test("組織が1つなら自動選択の案内を出し、その組織も選択肢に並べる", () => {
  const { sandbox } = options();
  assert.deepEqual(plain(sandbox.claudeOrgChoices([{ uuid: "org-a", name: "Team A" }], "")), {
    options: [{ value: "", label: "<options_claudeOrgAuto>" }, { value: "org-a", label: "Team A" }],
    value: "",
    noticeKey: "",
  });
});

test("組織が複数で未選択なら選択を求める", () => {
  const { sandbox } = options();
  const choices = sandbox.claudeOrgChoices([{ uuid: "org-a", name: "Team A" }, { uuid: "org-b", name: "" }], "");
  assert.deepEqual(plain(choices.options.slice(1)), [{ value: "org-a", label: "Team A" }, { value: "org-b", label: "org-b" }]);
  assert.equal(choices.noticeKey, "options_claudeOrgChooseRequired");
});

test("保存済みの組織が一覧に無ければ消えた選択として残し、選び直しを求める", () => {
  const { sandbox } = options();
  const choices = sandbox.claudeOrgChoices([{ uuid: "org-a", name: "A" }, { uuid: "org-b", name: "B" }], "org-gone");
  assert.equal(choices.value, "org-gone");
  assert.deepEqual(plain(choices.options.at(-1)), { value: "org-gone", label: "<options_claudeOrgMissing>" });
  assert.equal(choices.noticeKey, "options_claudeOrgMissingNotice");
});

test("一覧を取得できなくても保存済みの選択を消さない", () => {
  const { sandbox } = options();
  const choices = sandbox.claudeOrgChoices(null, "org-a");
  assert.equal(choices.value, "org-a");
  assert.equal(choices.options.some((option) => option.value === "org-a"), true);
  assert.equal(choices.noticeKey, "options_claudeOrgLoadFailed");
});

test("ログイン中の組織がなければその旨を出す", () => {
  const { sandbox } = options();
  assert.equal(sandbox.claudeOrgChoices([], "").noticeKey, "options_claudeOrgNone");
});

test("設定画面は拡張のバックグラウンド経由で組織一覧を読み込み、選択肢へ反映する", async () => {
  const { sandbox, elements, messages } = options({ claudeOrgId: "org-b" }, { ok: true, organizations: [{ uuid: "org-a", name: "A" }, { uuid: "org-b", name: "B" }] });
  await sandbox.loadClaudeOrgs();
  assert.deepEqual(plain(messages), [{ type: "AI_USAGE_LIST_CLAUDE_ORGS" }]);
  assert.equal(elements.claudeOrgId.children.length, 3);
  assert.equal(elements.claudeOrgId.value, "org-b");
  assert.equal(elements.claudeOrgNotice.textContent, "");
});

test("保存すると選択した組織IDを保存し、自動なら空にする", async () => {
  const { sandbox, elements, stored } = options({}, { ok: true, organizations: [{ uuid: "org-a", name: "A" }, { uuid: "org-b", name: "B" }] });
  await sandbox.loadClaudeOrgs();
  elements.claudeOrgId.value = "org-b";
  await sandbox.save();
  assert.equal(stored.claudeOrgId, "org-b");
  elements.claudeOrgId.value = "";
  await sandbox.save();
  assert.equal(stored.claudeOrgId, "");
});

test("不正な組織IDは保存しない", () => {
  const { sandbox } = options();
  assert.equal(sandbox.sanitizeClaudeOrgId("../evil"), "");
  assert.equal(sandbox.sanitizeClaudeOrgId(" 3f2a9c1e-1111-2222-3333-444455556666 "), "3f2a9c1e-1111-2222-3333-444455556666");
});

test("組織一覧の読み込み前に保存しても保存済みの組織を消さない", async () => {
  const { sandbox, stored } = options({ claudeOrgId: "org-a" });
  await sandbox.save();
  assert.equal(stored.claudeOrgId, "org-a");
});

const twoOrgList = { ok: true, organizations: [{ uuid: "org-a", name: "A" }, { uuid: "org-b", name: "B" }] };
const optionValues = (select) => select.children.map((option) => option.value);

test("組織が1つでも保存済みの組織が使えなければ選び直しを求める", () => {
  const { sandbox } = options();
  const choices = sandbox.claudeOrgChoices([{ uuid: "org-solo", name: "Solo" }], "org-gone");
  assert.equal(choices.value, "org-gone");
  assert.equal(choices.noticeKey, "options_claudeOrgMissingNotice");
});

test("選択を変えたら保存するまで未保存と案内し、保存したら案内を消す", async () => {
  const { sandbox, elements, stored } = options({ claudeOrgId: "org-a" }, twoOrgList);
  await sandbox.loadClaudeOrgs();
  elements.claudeOrgId.value = "org-b";
  sandbox.renderClaudeOrgs("org-b");
  assert.equal(elements.claudeOrgNotice.textContent, "<options_claudeOrgUnsaved>");
  await sandbox.save();
  assert.equal(stored.claudeOrgId, "org-b");
  assert.equal(elements.claudeOrgNotice.textContent, "");
});

test("一覧の再読み込み中に選び直した組織は、読み込み後も未保存のまま残る", async () => {
  let release;
  const { sandbox, elements, stored } = options({ claudeOrgId: "org-a" }, twoOrgList);
  await sandbox.loadClaudeOrgs();
  sandbox.chrome.runtime.sendMessage = () => new Promise((resolve) => { release = () => resolve(twoOrgList); });
  const reloading = sandbox.loadClaudeOrgs();
  await new Promise((resolve) => setImmediate(resolve));
  elements.claudeOrgId.value = "org-b";
  release();
  await reloading;
  assert.equal(elements.claudeOrgId.value, "org-b");
  assert.equal(elements.claudeOrgNotice.textContent, "<options_claudeOrgUnsaved>");
  assert.equal(stored.claudeOrgId, "org-a");
});

test("再読み込みに失敗しても未保存の選択を選択肢から消さない", async () => {
  const { sandbox, elements } = options({ claudeOrgId: "org-a" }, twoOrgList);
  await sandbox.loadClaudeOrgs();
  elements.claudeOrgId.value = "org-b";
  sandbox.chrome.runtime.sendMessage = async () => ({ ok: false });
  await sandbox.loadClaudeOrgs();
  assert.equal(elements.claudeOrgId.value, "org-b");
  assert.ok(optionValues(elements.claudeOrgId).includes("org-b"));
  assert.ok(optionValues(elements.claudeOrgId).includes("org-a"), "保存済みの組織も残す");
});

test("保存済みの組織が一覧から消えても、別の組織を選んだ後に選択肢から消さない", async () => {
  const { sandbox, elements } = options({ claudeOrgId: "org-gone" }, twoOrgList);
  await sandbox.loadClaudeOrgs();
  elements.claudeOrgId.value = "org-a";
  sandbox.renderClaudeOrgs("org-a");
  assert.ok(optionValues(elements.claudeOrgId).includes("org-gone"));
  assert.equal(elements.claudeOrgNotice.textContent, "<options_claudeOrgUnsaved>");
});
