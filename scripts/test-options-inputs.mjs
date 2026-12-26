import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = fs.readFileSync(new URL("../options.js", import.meta.url), "utf8");

function loadOptions() {
  const elements = {};
  const element = () => {
    const listeners = {};
    return {
      value: "",
      addEventListener: (type, listener) => void (listeners[type] = listener),
      emit: (type) => listeners[type]?.({}),
      querySelectorAll: () => [],
    };
  };
  const sandbox = {
    console,
    t: (key) => key,
    applyI18n() {},
    initI18n: () => new Promise(() => {}),
    document: { getElementById: (id) => (elements[id] ??= element()) },
    window: { setTimeout() {} },
    chrome: { storage: { local: {} }, runtime: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { sandbox, elements };
}

test("更新間隔の欄を消して打ち直せる", () => {
  const { elements } = loadOptions();
  const input = elements.autoRefreshMinutesInput;
  input.value = "";
  input.emit("input");
  assert.equal(input.value, "");
  input.value += "5";
  input.emit("input");
  assert.equal(input.value, "5");
  assert.equal(elements.autoRefreshPreset.value, "5");
});

test("入力を終えたときに 1〜120 分へ収める", () => {
  const { elements } = loadOptions();
  const input = elements.autoRefreshMinutesInput;
  for (const [typed, expected] of [["", "1"], ["0", "1"], ["999", "120"], ["7", "7"]]) {
    input.value = typed;
    input.emit("change");
    assert.equal(input.value, expected);
  }
});

test("Devin の使用量ページの URL を貼っても組織スラッグとして保存する", () => {
  const { sandbox } = loadOptions();
  assert.equal(sandbox.sanitizeDevinOrgSlug("https://app.devin.ai/org/my-org/settings/usage"), "my-org");
  assert.equal(sandbox.sanitizeDevinOrgSlug(" my-org "), "my-org");
  assert.equal(sandbox.sanitizeDevinOrgSlug("https://evil.example/org/my-org"), "");
  assert.equal(sandbox.sanitizeDevinOrgSlug("my org"), "");
});
