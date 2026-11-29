import assert from "node:assert/strict";
import test from "node:test";

import { formatCombo, isElfKey, isTypingTarget, matchCombo, parseCombo, resolveKey } from "../src/core/lib/hotkeys.ts";
import { nextRow } from "../src/core/lib/useRowNav.ts";

const input = { tagName: "INPUT", type: "text" };
const body = { tagName: "BODY" };

test("写法解析：mod / shift / 序列", () => {
  assert.deepEqual(parseCombo("mod+k"), [{ key: "k", mod: true, shift: false, alt: false }]);
  assert.deepEqual(parseCombo("shift+enter"), [{ key: "enter", mod: false, shift: true, alt: false }]);
  assert.deepEqual(parseCombo("g t").map((c) => c.key), ["g", "t"]);
  assert.deepEqual(parseCombo("esc")[0]!.key, "escape");
});

test("⌘ 在 Mac、Ctrl 在其余平台；另一个修饰键按着就不算", () => {
  const [k] = parseCombo("mod+k");
  assert.ok(matchCombo({ key: "k", metaKey: true }, k!, true));
  assert.ok(!matchCombo({ key: "k", ctrlKey: true }, k!, true));
  assert.ok(matchCombo({ key: "k", ctrlKey: true }, k!, false));
  assert.ok(!matchCombo({ key: "k", ctrlKey: true, metaKey: true }, k!, false));
  assert.ok(!matchCombo({ key: "k" }, k!, false), "不按修饰键不算 ⌘K");
});

test("符号键不管 shift（? 本身就是 shift+/）；写明 shift 的必须按着", () => {
  assert.ok(matchCombo({ key: "?", shiftKey: true }, parseCombo("?")[0]!, false));
  assert.ok(matchCombo({ key: "[" }, parseCombo("[")[0]!, false));
  assert.ok(!matchCombo({ key: "/" }, parseCombo("shift+/")[0]!, false), "单按 / 不是 ?");
  assert.ok(matchCombo({ key: "/", shiftKey: true }, parseCombo("shift+/")[0]!, false));
  assert.ok(!matchCombo({ key: "I", shiftKey: true }, parseCombo("i")[0]!, false), "字母按着 shift 不算");
});

test("输入框里不触发，除非登记时允许", () => {
  const list = [
    { combos: parseCombo("i"), options: {} },
    { combos: parseCombo("mod+k"), options: { allowInInput: true } },
  ];
  assert.deepEqual(resolveKey({ key: "i", target: input }, list, { pending: null }, false), { kind: "none" });
  assert.deepEqual(resolveKey({ key: "i", target: body }, list, { pending: null }, false), { kind: "fire", index: 0 });
  assert.deepEqual(resolveKey({ key: "k", ctrlKey: true, target: input }, list, { pending: null }, false), { kind: "fire", index: 1 });
  assert.ok(isTypingTarget({ tagName: "TEXTAREA" }));
  assert.ok(isTypingTarget({ tagName: "DIV", isContentEditable: true }));
  assert.ok(!isTypingTarget({ tagName: "INPUT", type: "checkbox" }));
});

test("后登记的优先（浮层先拿到键）；停用的跳过", () => {
  const list = [
    { combos: parseCombo("escape"), options: {} },
    { combos: parseCombo("escape"), options: { enabled: false } },
  ];
  assert.deepEqual(resolveKey({ key: "Escape", target: body }, list, { pending: null }, false), { kind: "fire", index: 0 });
});

test("G 加字母：第一键开序列，第二键对上就跳，对不上交给键盘精灵", () => {
  const list = [{ combos: parseCombo("g t"), options: {} }, { combos: parseCombo("g r"), options: {} }];
  const first = resolveKey({ key: "g", target: body }, list, { pending: null }, false);
  assert.equal(first.kind, "start-sequence");
  const g = (first as { combo: ReturnType<typeof parseCombo>[number] }).combo;
  assert.deepEqual(resolveKey({ key: "r", target: body }, list, { pending: g }, false), { kind: "fire", index: 1 });
  assert.equal(resolveKey({ key: "z", target: body }, list, { pending: g }, false).kind, "sequence-miss", "gz → 键盘精灵带入 gz");
});

test("键盘精灵只认不在输入框里、没按修饰键的单个数字或字母", () => {
  assert.ok(isElfKey({ key: "6", target: body }));
  assert.ok(isElfKey({ key: "g", target: body }));
  assert.ok(!isElfKey({ key: "6", target: input }));
  assert.ok(!isElfKey({ key: "k", metaKey: true, target: body }));
  assert.ok(!isElfKey({ key: "Enter", target: body }));
  assert.ok(!isElfKey({ key: "[", target: body }));
});

test("速查浮层上的写法", () => {
  assert.equal(formatCombo("mod+k", true), "⌘K");
  assert.equal(formatCombo("mod+k", false), "Ctrl K");
  assert.equal(formatCombo("shift+enter", true), "⇧Enter");
  assert.equal(formatCombo("g t", false), "G T");
  assert.equal(formatCombo("escape", false), "Esc");
});

test("表格行导航：J/K、方向键、Home/End，到头不越界", () => {
  assert.equal(nextRow(-1, 5, "j"), 0, "没选中时第一下落到第一行");
  assert.equal(nextRow(0, 5, "j"), 1);
  assert.equal(nextRow(4, 5, "ArrowDown"), 4);
  assert.equal(nextRow(2, 5, "k"), 1);
  assert.equal(nextRow(0, 5, "ArrowUp"), 0);
  assert.equal(nextRow(2, 5, "End"), 4);
  assert.equal(nextRow(2, 5, "Home"), 0);
  assert.equal(nextRow(2, 5, "J"), 3, "大写 J 也认");
  assert.equal(nextRow(2, 5, "x"), null);
  assert.equal(nextRow(-1, 0, "j"), null);
});
