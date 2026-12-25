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

import { sceneDigits } from "../src/verticals/finance/immersive/sceneState.ts";
import { COMMANDS, GLOBAL_KEYS } from "../src/verticals/finance/lib/commandItems.ts";
import { SCENE_COUNT } from "../src/verticals/finance/review/panelRegistry.ts";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dispatchKeyDown, isImeComposing } from "../src/core/lib/hotkeys.ts";
import { feedHasFocus } from "../src/verticals/finance/review/feed/nav.ts";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const ev = (key: string, extra: Record<string, unknown> = {}) => {
  const e = { key, target: body, defaultPrevented: false, preventDefault() { e.defaultPrevented = true; }, ...extra };
  return e;
};
const entry = (spec: string, fn: (e: never) => void | boolean, options = {}) => ({ combos: parseCombo(spec), handler: { current: fn }, options });

test("handler 返回 false：不吞键，交给同键的其他登记、再交给键盘精灵", () => {
  const got: string[] = [];
  const env = (entries: ReturnType<typeof entry>[]) => ({ entries, pending: null, now: 0, isMac: false, unhandled: (e: { key: string }) => { got.push(`elf:${e.key}`); return true; } });
  const e1 = ev("k");
  dispatchKeyDown(e1, env([entry("k", () => { got.push("older"); }), entry("k", () => false)]));
  assert.deepEqual(got, ["older"], "新登记的不管，就交给先登记的");
  assert.equal(e1.defaultPrevented, true);
  got.length = 0;
  const e2 = ev("k");
  dispatchKeyDown(e2, env([entry("k", () => false)]));
  assert.deepEqual(got, ["elf:k"], "都不管就进键盘精灵，k 不会丢");
});

test("输入法组字时任何快捷键都不触发", () => {
  const fired: string[] = [];
  const env = { entries: [entry("i", () => { fired.push("i"); }), entry("enter", () => { fired.push("enter"); })], pending: null, now: 0, isMac: false, unhandled: () => { fired.push("elf"); return true; } };
  dispatchKeyDown(ev("i", { isComposing: true }), env);
  dispatchKeyDown(ev("Process"), env);
  dispatchKeyDown(ev("Enter", { keyCode: 229 }), env);
  assert.deepEqual(fired, []);
  assert.ok(isImeComposing({ key: "Enter", nativeEvent: { isComposing: true } }), "React 合成事件看 nativeEvent");
  assert.ok(!isImeComposing({ key: "Enter", nativeEvent: { isComposing: false } }));
});

test("全局快捷键不占拼音首字母：没有 G 序列，单字母只用拼音不会打头的 i / u / v；gjzq、gtja 整串进键盘精灵", () => {
  const src = fs.readFileSync(path.join(SRC, "verticals/finance/components/GlobalHotkeys.tsx"), "utf8");
  assert.ok(!/registerHotkey\(`g /.test(src) && !/useHotkey\(\s*"g /.test(src), "不再登记 G 加字母的跳转");
  // 键位只写在 commandItems 的 GLOBAL_KEYS 一处（GlobalHotkeys 登记、命令面板提示都从它取）
  const specs = [...Object.values(GLOBAL_KEYS), "shift+/"].filter((s) => !s.startsWith("mod+"));
  assert.ok(specs.length >= 4);
  for (const s of specs) {
    assert.ok(!/\s/.test(s.trim()), `不用序列：${s}`);
    if (/^[a-z]$/.test(s)) assert.ok("iuv".includes(s), `单字母 ${s} 会吞掉以它开头的拼音`);
  }
  const typed: string[] = [];
  const entries = specs.map((s) => entry(s, () => { typed.push(`hotkey:${s}`); }));
  let pending: { combo: ReturnType<typeof parseCombo>[number]; at: number } | null = null;
  for (const k of ["g", "j"]) {
    pending = dispatchKeyDown(ev(k), { entries, pending, now: 0, isMac: false, unhandled: (e: { key: string }) => { typed.push(e.key); return true; } }).pending;
  }
  assert.deepEqual(typed, ["g", "j"], "第一个字母就打开精灵，后面的字母进精灵的输入框");
});

test("盘面两种模式的键位：信息流不占数字键和裸字母（拼音进键盘精灵），沉浸式 0–6 切场景；Shift+F 在输入框里不触发", () => {
  const specsOf = (file: string) => {
    const src = fs.readFileSync(path.join(SRC, file), "utf8");
    return [...src.matchAll(/useHotkey\(\s*(\[[^\]]*\]|"[^"]*")/g)].flatMap((m) => [...m[1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!));
  };
  // 信息流页面登记的键：吸顶条（章节跳转）+ 沉浸式入口。没有数字键；J / K 只在焦点落在信息流里时生效
  const feed = [...specsOf("verticals/finance/review/feed/FeedBar.tsx"), ...specsOf("verticals/finance/immersive/entry.tsx")];
  assert.deepEqual(feed.filter((s) => /^[0-9]$/.test(s)), [], "信息流不登记数字键");
  assert.deepEqual([...feed].sort(), ["j", "k", "shift+down", "shift+f", "shift+up"]);
  const feedRoot = { tagName: "DIV" };
  const inside = { tagName: "SECTION" };
  const bar = { closest: () => ({ contains: (n: unknown) => n === feedRoot || n === inside }) };
  const fired: string[] = [];
  // 和 FeedBar 一样：J / K 焦点不在信息流里时返回 false，往下交给键盘精灵
  const entries = feed.map((s) => entry(s, (e: { target?: unknown }) => {
    if ((s === "j" || s === "k") && !feedHasFocus(e.target, bar)) return false;
    fired.push(s);
  }));
  const elf: string[] = [];
  const run = (e: ReturnType<typeof ev>) => dispatchKeyDown(e, { entries, pending: null, now: 0, isMac: false, unhandled: (x: { key: string }) => { elf.push(x.key); return true; } });
  for (const k of ["6", "0", "0", "5", "1", "9"]) run(ev(k));
  assert.deepEqual([fired, elf.join("")], [[], "600519"], "直接敲 600519：每一位都交给键盘精灵");
  assert.ok(["0", "3", "6"].every((k) => isElfKey({ key: k, target: body })));
  // 焦点不在信息流里：拼音 jdf、kdxf、fl 每个字母都交给键盘精灵
  elf.length = 0;
  for (const k of [..."jdf", ..."kdxf", ..."fl"]) run(ev(k));
  assert.deepEqual([fired, elf.join("")], [[], "jdfkdxffl"], "F / J / K 开头的拼音照常唤起键盘精灵");
  // Shift+↓ / Shift+↑ 随时换章；J / K 只在信息流里换章；裸的 ↓ ↑ 留给页面滚动
  run(ev("ArrowDown", { shiftKey: true })); run(ev("ArrowUp", { shiftKey: true })); run(ev("ArrowDown"));
  run(ev("j", { target: inside })); run(ev("k", { target: feedRoot }));
  assert.deepEqual(fired, ["shift+down", "shift+up", "j", "k"]);
  // Shift+F 进沉浸式：输入框 / 文本域 / 可编辑区里不触发，按着修饰键、输入法组字时也不触发；裸 F 不进
  fired.length = 0;
  for (const target of [input, { tagName: "TEXTAREA" }, { tagName: "DIV", isContentEditable: true }, { tagName: "DIV", getAttribute: () => "textbox" }]) run(ev("F", { target, shiftKey: true }));
  run(ev("F", { shiftKey: true, ctrlKey: true })); run(ev("F", { shiftKey: true, metaKey: true })); run(ev("F", { shiftKey: true, isComposing: true })); run(ev("f"));
  assert.deepEqual(fired, [], "在打字的地方、带修饰键、输入法组字时 Shift+F 都不进沉浸式；裸 F 归键盘精灵");
  run(ev("F", { shiftKey: true }));
  assert.deepEqual(fired, ["shift+f"]);
  assert.doesNotMatch(fs.readFileSync(path.join(SRC, "verticals/finance/immersive/entry.tsx"), "utf8"), /allowInInput/);
  // 沉浸式里数字 0–6 切场景（7–9 不占），题材看板 0–3；速查浮层的脚注跟着改口
  // 看板外壳（immersive/shell.tsx）按场景数登记数字键：useHotkey(sceneDigits(count), …)
  assert.match(fs.readFileSync(path.join(SRC, "verticals/finance/immersive/shell.tsx"), "utf8"), /useHotkey\(sceneDigits\(count\)/);
  const immersive = [...specsOf("verticals/finance/immersive/shell.tsx"), ...sceneDigits(SCENE_COUNT)];
  assert.deepEqual(immersive.filter((s) => /^[0-9]$/.test(s)), ["0", "1", "2", "3", "4", "5", "6"]);
  assert.deepEqual(sceneDigits(4), ["0", "1", "2", "3"]);
  const help = fs.readFileSync(path.join(SRC, "verticals/finance/components/GlobalHotkeys.tsx"), "utf8");
  assert.match(help, /digitsRegistered\(listed\)/);
  assert.match(help, /这一屏的数字键用来切场景/);
  const digits = (list: { spec: string }[]) => list.some((r) => /^[0-9]$/.test(r.spec));
  assert.deepEqual([digits(feed.map((spec) => ({ spec }))), digits(immersive.map((spec) => ({ spec })))], [false, true]);
});

test("题材页的 J / K 只在题材页焦点区域里生效，别处留给键盘精灵", () => {
  const src = fs.readFileSync(path.join(SRC, "verticals/finance/shortline/ThemeReview.tsx"), "utf8");
  assert.match(src, /useHotkey\("j",[^\n]*inDesk\(e\)/);
  assert.match(src, /useHotkey\("k",[^\n]*inDesk\(e\)/);
});

test("所有自己处理按键的地方都先看输入法是否在组字", () => {
  const files: string[] = [];
  const walk = (d: string) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.(tsx?|jsx?)$/.test(f.name)) files.push(p); } };
  walk(SRC);
  const missing = files.filter((f) => {
    const s = fs.readFileSync(f, "utf8");
    return /onKeyDown=|["']keydown["']/.test(s) && !s.includes("isImeComposing");
  }).map((f) => path.relative(SRC, f));
  assert.deepEqual(missing, []);
});

test("命令面板旁边写的键位就是真登记的键位（同一份 GLOBAL_KEYS）", () => {
  const hint = (c: string) => COMMANDS.find((x) => x.command === c)?.hint;
  assert.deepEqual([hint("day-prev"), hint("day-next"), hint("mode-toggle"), hint("privacy"), hint("help"), hint("ai-toggle")],
    [GLOBAL_KEYS.dayPrev, GLOBAL_KEYS.dayNext, GLOBAL_KEYS.mode, GLOBAL_KEYS.privacy, GLOBAL_KEYS.help, GLOBAL_KEYS.ai]);
  const dock = fs.readFileSync(path.join(SRC, "core/ai/AiDockEntry.tsx"), "utf8");
  assert.ok(dock.includes(`useHotkey("${GLOBAL_KEYS.ai}"`), "AI 侧栏登记的键和命令面板写的一致");
});
