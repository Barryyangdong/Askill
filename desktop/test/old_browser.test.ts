// 旧手机、旧浏览器打不打得开：iOS 16.3 和更早的系统不认正则里的「往回看」，写进页面代码，那个文件一载入整页就起不来
// （首页和复盘怎么刷新都是「这个页面暂时无法显示」）；打包也不补新接口，缺的由 core/lib/oldBrowser.ts 补上。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { fillOldBrowser } from "../src/core/lib/oldBrowser.ts";
import { matchesNotAfter, replaceNotAfter } from "../src/core/lib/notAfter.ts";
import { MASK, maskPrivateText } from "../src/verticals/finance/lib/privacy.ts";
import { headlineFromProse, withoutDates } from "../src/verticals/finance/lib/debateModel.ts";
import { errorSummary } from "../src/verticals/finance/shortline/errorSummary.ts";
import { ready, withBuiltSite } from "./helpers/built_site.ts";
import { withRenderer } from "./helpers/render.ts";

const DESKTOP = fileURLToPath(new URL("../", import.meta.url));
const SRC = path.join(DESKTOP, "src");
const LOOK_BEHIND = /\(\?<[!=]/;

/** 页面源码，和页面从后端目录里直接引用的那些文件（一层层找全） */
function pageFiles(): string[] {
  const seen = new Set((fs.readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(SRC, f)));
  const queue = [...seen];
  while (queue.length) {
    const file = queue.pop()!;
    const code = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const m of code.matchAll(/(?:^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?|\bimport\(\s*)["'](\.[^"']+)["']/gm)) {
      const base = path.resolve(path.dirname(file), m[1]!);
      const hit = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")].find((f) => /\.tsx?$/.test(f) && fs.existsSync(f));
      if (hit && !seen.has(hit)) { seen.add(hit); queue.push(hit); }
    }
  }
  return [...seen];
}

test("页面代码里不写「往回看」的正则：旧 iPhone 上一载入就报错，整页起不来", () => {
  const files = pageFiles();
  assert.ok(files.length > 600 && files.some((f) => f.includes("/orchestrator/src/finance/")), `只找到 ${files.length} 个文件`);
  const bad = files.filter((f) => LOOK_BEHIND.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(DESKTOP, f));
  assert.deepEqual(bad, [], `换成 core/lib/notAfter.ts 的写法：\n  ${bad.join("\n  ")}`);
});

test("打包后的成品里也没有（第三方库带进来的由 vite.config.ts 换掉）", (t) => {
  const dir = path.join(DESKTOP, "dist", "assets");
  if (!fs.existsSync(dir)) { t.skip("desktop/dist 不存在：先 npm run build 再跑这一条"); return; }
  const bad = fs.readdirSync(dir).filter((f) => f.endsWith(".js") && LOOK_BEHIND.test(fs.readFileSync(path.join(dir, f), "utf8")));
  assert.deepEqual(bad, []);
});

// ---------------------------------------------------------------- 换了写法，结果和原来的正则一样

/** 固定种子的随机数：每次跑的都是同一批文字 */
function randomTexts(parts: string[], count: number, length: number): string[] {
  let seed = 20261229;
  const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(next() * length) }, () => parts[Math.floor(next() * parts.length)]!).join(""));
}
const ROUNDS = Number(process.env.OLD_BROWSER_ROUNDS || 4000);
const same = (texts: string[], now: (t: string) => unknown, before: (t: string) => unknown) => {
  let changed = 0;
  for (const text of texts) {
    const want = before(text);
    assert.deepEqual(now(text), want, JSON.stringify(text));
    if (JSON.stringify(want) !== JSON.stringify(text)) changed += 1;
  }
  assert.ok(changed > texts.length / 20, `这批文字里只有 ${changed} 段有东西可换，比不出对错`);
};

test("隐私模式：自己的市值、成本照样遮，总市值、流通市值照样不遮", () => {
  assert.equal(maskPrivateText("总市值 300 亿，市值 12 万，成本 5.2 元"), `总市值 300 亿，市值 ${MASK}，成本 ${MASK} 元`);
  assert.equal(maskPrivateText("总市值 成本 100"), `总市值 成本 ${MASK}`, "前一个词不算时，后面紧跟着的照样要遮");
  assert.equal(maskPrivateText("| 名称 | 总市值 | 市值 |\n| --- | --- | --- |\n| 甲 | 300 | 12 |"), `| 名称 | 总市值 | 市值 |\n| --- | --- | --- |\n| 甲 | 300 | ${MASK} |`);
  const NUM = String.raw`[-+]?(?:HK\$|US\$|[¥$])?\d[\d,]*(?:\.\d+)?`;
  const MAG = String.raw`(?:\s*(?:万亿|亿|万|千))?`;
  const SHARES = new RegExp(String.raw`${NUM}${MAG}(?=\s*(?:股|手)(?![价票东本息权份指市民吧评性]))`, "g");
  const WORDS = "持仓金额|买入金额|卖出金额|持仓价值|总价值|资产总值|浮动盈亏|已实现盈亏|已实现|浮盈|浮亏|盈亏|成本价|成本|本金|总资产|清仓价|买入价|卖出价";
  const MONEY = new RegExp(String.raw`((?:${WORDS})|(?<![总流通])市值)([^\d\n%。；;|]{0,6}?)(${NUM}${MAG})(?![\d.,]*\s*%)`, "g");
  same(randomTexts(["市值", "总", "流通", "通", "成本", "成本价", "盈亏", " ", "，", "约", "是", "12", "3.5", "0", "-", "万", "亿", "%", "股", "手", "股价", "\n", "¥", "1,200", "元"], ROUNDS, 14),
    maskPrivateText, (t) => t.replace(SHARES, MASK).replace(MONEY, (_m, word: string, gap: string) => `${word}${gap}${MASK}`));
});

test("辩论正文里的日期照样认得出：12 月 23 日算日期，近 3 月、半截数字不算", () => {
  assert.equal(withoutDates("12 月 23 日涨停，近 3 月新高"), `${" ".repeat(9)}涨停，近 3 月新高`);
  const DATE = /\d{4}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号])?)?|(?<![\d.]|[近前续去]\s*)\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号]|(?![均线内]))|(?<![\d.-])(?:\d{4}-)?(?:0?[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?![\d.]|\s*[%％倍元亿万家只次板天])/g;
  same(randomTexts(["12", "1", "3", "30", "23", "2026", "0", "月", "日", "号", "年", "-", ".", " ", "近", "前", "续", "去", "均", "线", "内", "元", "%", "涨", "，"], ROUNDS, 14),
    withoutDates, (t) => t.replace(DATE, (m) => " ".repeat(m.length)));
});

test("综合判断取第一句、报错取第一句，和原来一样", () => {
  assert.equal(headlineFromProse("倾向：偏多，核心矛盾是成交额能不能跟上。后面这句不要。"), "成交额能不能跟上");
  assert.equal(errorSummary("ValueError: bad date. try again"), "bad date.");
  assert.equal(errorSummary("第一句。第二句"), "第一句");
  same(randomTexts(["a", "bc", ".", ";", " ", "。", "\n", "字", "1.5"], ROUNDS, 12),
    (t) => errorSummary(`x${t}`), (t) => { const p = `x${t}`.trim().split(/[。\n]|(?<=[.;])\s/)[0]!.trim(); return p.length > 40 ? `${p.slice(0, 40)}…` : p || "原因不明"; });
});

test("正文里的引用、涨停原因拆题材，和原来一样", async () => {
  await withRenderer(async (r) => {
    const { citedMarkdown } = await r.load("/src/verticals/finance/components/debate/DebateText.tsx");
    const { reasonTags } = await r.load("/src/verticals/finance/review/blocks/Lianban.tsx");
    const cite = { number: (id: string) => id.length };
    assert.equal(citedMarkdown("涨 22% ，见 ev-abc", cite, ["22%"]), "涨 [22%](#nosrc) ，见 [6](#cite:ev-abc)");
    assert.deepEqual(reasonTags("华为海思+C++人才＋机器人"), ["华为海思", "C++人才", "机器人"]);
    same(randomTexts(["+", "+", "＋", "机器人", "C", " ", "芯片"], ROUNDS, 10), reasonTags, (t) => t.split(/(?<!\+)\+(?!\+)|＋/).map((x) => x.trim()).filter(Boolean));
    // 引用编号、没找到出处的数字：先按原来的正则标一遍，再和现在的比
    const before = (t: string) => t.replace(/(?<![\w.\-[])2\.5%(?!\.?\d)/g, (m) => `[${m}](#nosrc)`).replace(/(?<![\w.\-[])22(?!\.?\d)/g, (m) => `[${m}](#nosrc)`)
      .replace(/(?<![#:\w])ev-[A-Za-z0-9_-]+\b/g, (id) => `[${id.length}](#cite:${id})`);
    same(randomTexts(["22", "2.5%", "5", ".", "-", " ", "涨", "#", ":", "ev-", "ev-ab1", "x", "，"], ROUNDS, 12), (t) => citedMarkdown(t, cite, ["22", "2.5%"]), before);
  });
});

test("前文不合要求的那一处跳过后，从下一个字接着找；空的匹配也不会停在原地", () => {
  const letters = (text: string, re: RegExp, bad: RegExp) => [...matchesNotAfter(text, re, (b) => !bad.test(b))].map((m) => `${m.index}:${m[0]}`);
  assert.deepEqual(letters("xaa aa", /a+/g, /[xa]$/), ["4:aa"]);
  assert.deepEqual(letters("ab", /x*/g, /^$/), ["1:", "2:"]);
  assert.equal(replaceNotAfter("a-1 1", /1/g, (b) => !b.endsWith("-"), () => "一"), "a-1 一");
});

// ---------------------------------------------------------------- 旧浏览器没有的接口

test("旧浏览器没有的几样补上以后，用起来和新浏览器一样；本来就有的不动", async () => {
  const ctx = vm.createContext({ URLSearchParams: class extends URLSearchParams {}, AbortSignal: class {}, crypto: { getRandomValues: (b: Uint8Array) => crypto.getRandomValues(b) } });
  vm.runInContext("for (const p of [Array.prototype, String.prototype, Object.getPrototypeOf(Uint8Array.prototype)]) delete p.at; delete Object.hasOwn;", ctx);
  const run = (code: string) => vm.runInContext(code, ctx) as unknown;
  Object.defineProperty(ctx.URLSearchParams.prototype, "size", { value: undefined, configurable: true });
  delete ctx.URLSearchParams.prototype.size;
  assert.equal(run("[1].at"), undefined);
  assert.equal(run("Object.hasOwn"), undefined);

  fillOldBrowser(new Proxy(ctx, { get: (t, k) => t[k as string] ?? vm.runInContext(`globalThis[${JSON.stringify(k)}]`, ctx) }) as unknown as typeof globalThis);
  assert.equal(run("[1, 2, 3].at(-1) + 'abc'.at(-2) + new Uint8Array([7, 8]).at(1) + [5].at()"), "3b85");
  assert.equal(run("[1].at(4)"), undefined);
  assert.equal(run("Object.hasOwn({ a: 1 }, 'a') && !Object.hasOwn({}, 'toString')"), true);
  assert.equal(run("const v = { a: [1, { b: 2 }] }, c = structuredClone(v); c.a[1].b = 9; v.a[1].b"), 2);
  assert.match(String(run("crypto.randomUUID()")), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const signal = run("AbortSignal.timeout(5)") as AbortSignal;
  assert.equal(signal.aborted, false);
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(signal.aborted, true);
  assert.equal((signal.reason as Error).name, "TimeoutError");

  const at = Array.prototype.at, hasOwn = Object.hasOwn;
  fillOldBrowser();
  assert.ok(Array.prototype.at === at && Object.hasOwn === hasOwn);
});

test("地址参数的个数：补上的和浏览器自己的一样", () => {
  const own = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, "size")!;
  Reflect.deleteProperty(URLSearchParams.prototype, "size");
  try {
    assert.equal(new URLSearchParams("a=1").size, undefined);
    fillOldBrowser();
    assert.equal(new URLSearchParams("a=1&a=2&b=").size, 3);
    assert.equal(new URLSearchParams().size, 0);
  } finally { Object.defineProperty(URLSearchParams.prototype, "size", own); }
});

test("入口最先引的就是它：别的模块载入时，缺的已经补上", () => {
  const first = /^import\s.*$/m.exec(fs.readFileSync(path.join(SRC, "main.tsx"), "utf8"))![0];
  assert.equal(first, 'import "./core/lib/oldBrowser";');
});

// ---------------------------------------------------------------- 真的打开看

/** 在页面脚本之前跑：把 iOS 16.3 没有的都拿掉。带「往回看」的正则在那上面一建就报错 */
const asOldPhone = () => {
  const drop = (from: object, ...names: string[]) => { for (const n of names) Reflect.deleteProperty(from, n); };
  drop(URLSearchParams.prototype, "size");
  drop(Array.prototype, "toSorted", "toReversed", "toSpliced", "with");
  drop(Object, "groupBy"); drop(Map, "groupBy"); drop(Promise, "withResolvers", "try"); drop(URL, "canParse", "parse"); drop(AbortSignal, "any");
  drop(Set.prototype, "union", "intersection", "difference", "symmetricDifference", "isSubsetOf", "isSupersetOf", "isDisjointFrom");
  drop(window, "requestIdleCallback", "cancelIdleCallback", "Iterator", "OffscreenCanvas", "scheduler", "navigation");
  const check = (source: unknown) => { if (/\(\?<[!=]/.test(source instanceof RegExp ? source.source : String(source))) throw new SyntaxError("Invalid regular expression: invalid group specifier name"); };
  window.RegExp = new Proxy(RegExp, {
    construct: (target, args, self) => { check(args[0]); return Reflect.construct(target, args, self) as object; },
    apply: (target, self, args) => { check(args[0]); return Reflect.apply(target as unknown as () => unknown, self, args); },
  });
};

test("装成 iOS 16.3 打开：各个栏目都起得来", { skip: !ready, timeout: 180_000 }, async () => {
  await withBuiltSite(async ({ base, browser }) => {
    for (const at of ["/", "/shortline", "/shortline/themes", "/watch", "/companion", "/workbench?symbol=600519", "/debate", "/journal", "/modes", "/intel"]) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      await page.addInitScript(asOldPhone);
      const broken: string[] = [];
      page.on("pageerror", (e: Error) => broken.push(String(e)));
      await page.route("**/api/**", (route: { fulfill(o: object): Promise<void> }) => route.fulfill({ status: 503, json: { error: "unavailable", message: "测试接口暂不可用" } }));
      await page.goto(base + at, { waitUntil: "domcontentloaded" });
      await page.locator("#root > *").first().waitFor();
      await page.waitForTimeout(1200);
      const text = await page.evaluate(() => document.body.innerText) as string;
      assert.ok(!text.includes("这个页面暂时无法显示") && text.trim().length > 30, `${at}：${text.slice(0, 120)}`);
      assert.deepEqual(broken, [], at);
      await context.close();
    }
  });
});
