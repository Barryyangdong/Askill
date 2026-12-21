// 样式里 `:has()` 的一条规矩：:has() 不在选择器最右边时，最右边那一段必须带类名、id 或属性，不能只是 div / span / p 或「任意元素」。
// 为什么：浏览器把所有这类规则「:has 后面可能受影响的后代」并成一张表。表里一旦有 div、span 或「任意元素」，页面上任何一处
// 和 :has 有关的变化（点亮一只股票、开关抽屉、换一个 aria-current）都要把整页几千个元素的样式重算一遍。
// 2026-12-18 实测复盘页点亮一只股票：处理器放慢四倍时一次重算 55ms，改掉 8 条这样的规则以后 8ms。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
/** 页面上到处都是的标签：进了那张表就等于整页 */
const EVERYWHERE = new Set(["div", "span", "p"]);

/** 按最外层的分隔符拆开（括号、方括号里的不算） */
function splitTop(text: string, isSep: (ch: string) => boolean): string[] {
  const out: string[] = []; let depth = 0, cur = "";
  for (const ch of text) {
    if (ch === "(" || ch === "[") depth += 1;
    if (ch === ")" || ch === "]") depth -= 1;
    if (depth === 0 && isSep(ch)) { if (cur) out.push(cur); cur = ""; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
/** 去掉 :name( … ) 整段（配对括号） */
function strip(text: string, name: string): string {
  for (;;) {
    const at = text.indexOf(`:${name}(`);
    if (at < 0) return text;
    let depth = 0, end = at;
    for (let i = at; i < text.length; i += 1) { if (text[i] === "(") depth += 1; if (text[i] === ")") { depth -= 1; if (depth === 0) { end = i; break; } } }
    text = text.slice(0, at) + text.slice(end + 1);
  }
}
/** 这一段能不能让浏览器只找到少数元素：带类名 / id / 属性就行；否则给出它的标签（* 是任意元素） */
function reach(compound: string): { narrow: boolean; tags: string[] } {
  const bare = strip(strip(compound, "not"), "has");
  const pick = /:(?:is|where)\(/.exec(bare);
  if (pick) {
    const start = pick.index + pick[0].length; let depth = 1, end = start;
    for (let i = start; i < bare.length; i += 1) { if (bare[i] === "(") depth += 1; if (bare[i] === ")") { depth -= 1; if (depth === 0) { end = i; break; } } }
    const outside = bare.slice(0, pick.index) + bare.slice(end + 1);
    if (/[.#[]/.test(outside)) return { narrow: true, tags: [] };
    const each = splitTop(bare.slice(start, end), (ch) => ch === ",").map((arg) => reach(splitTop(arg.trim(), (ch) => /[\s>+~]/.test(ch)).at(-1) ?? ""));
    return { narrow: each.every((r) => r.narrow), tags: each.flatMap((r) => r.tags) };
  }
  if (/[.#[]/.test(bare)) return { narrow: true, tags: [] };
  return { narrow: false, tags: [/^[a-zA-Z][\w-]*/.exec(bare)?.[0].toLowerCase() ?? "*"] };
}
/** 一条选择器有没有问题：:has 不在最右边、最右边又只是到处都有的标签 */
export function tooWide(selector: string): string | null {
  const parts = splitTop(selector.trim(), (ch) => /[\s>+~]/.test(ch));
  const last = parts.at(-1) ?? "";
  if (!parts.slice(0, -1).some((part) => part.includes(":has("))) return null;
  const r = reach(last.replace(/::[\w-]+$/, ""));
  if (r.narrow) return null;
  const wide = r.tags.filter((tag) => tag === "*" || EVERYWHERE.has(tag));
  return wide.length ? wide.join("、") : null;
}

function cssFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? cssFiles(path.join(dir, e.name)) : e.name.endsWith(".css") ? [path.join(dir, e.name)] : []);
}

test("认得出写得太宽的 :has 规则，也不误伤写得对的", () => {
  // 改掉之前的原样
  assert.equal(tooWide(".workspace-content > div:has(> .theme-review-workspace) > :last-child"), "*");
  assert.equal(tooWide(".am-row:has(.am-meter) span:first-child"), "span");
  assert.equal(tooWide(".imm-content .panel-board:has(> div > .live-ladder-wrap) > div:last-child"), "div");
  assert.equal(tooWide('.feed-panel[data-chrome="own"] .feed-panel-body :is(div, header):has(> h3):not(.glass):not(.panel) > :is(span, p, div):not(.relative):not(.info-tip)'), "span、p、div");
  assert.equal(tooWide(".review-feed:has(> .feed-depth) .feed-bar-core>div"), "div");
  // 改好以后的写法
  assert.equal(tooWide(".workspace-content > div > .theme-review-workspace ~ :last-child"), null, "没有 :has");
  assert.equal(tooWide(".am-row > span:first-child:has(+ .am-meter)"), null, ":has 在最右边，只影响自己");
  assert.equal(tooWide(".review-feed:has(> .feed-depth) .feed-bar-core>.feed-bar-cell"), null);
  assert.equal(tooWide(".review-feed:has(> .feed-depth) .feed-nav a[data-nav]"), null, "带属性");
  assert.equal(tooWide(".imm-root:has(.am) .imm-top :is(.imm-brand,.imm-top-label)"), null, ":is 里每一项都带类名");
  assert.equal(tooWide(".review-feed:has(> .feed-depth) .feed-nav a[aria-current]::before"), null);
  assert.equal(tooWide(".bn-path:not(:has([aria-current])) li:last-child"), null, "li 不算到处都有");
});

test("样式里没有「:has() 后面跟 div / span / p / 任意元素」的规则", () => {
  const found: string[] = [];
  for (const file of cssFiles(SRC)) {
    const css = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
    for (const m of css.matchAll(/([^{}]+)\{/g)) {
      const prelude = m[1]!.trim();
      if (prelude.startsWith("@") || !prelude.includes(":has(")) continue;
      const line = css.slice(0, m.index! + m[1]!.length).split("\n").length;
      for (const selector of splitTop(prelude, (ch) => ch === ",")) {
        const why = tooWide(selector.replace(/\s+/g, " "));
        if (why) found.push(`${path.relative(SRC, file)}:${line}  ${selector.replace(/\s+/g, " ").trim()}  ← 最右边只是 ${why}`);
      }
    }
  }
  assert.deepEqual(found, [], "给最右边那一段加类名 / 属性，或把 :has 挪到最右边那个元素自己身上（如 `span:has(+ .x)`），或改用兄弟选择器");
});
