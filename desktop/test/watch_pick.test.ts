// 当场挑自选（components/WatchPick.tsx）：粘贴一串只加对得准的，认不出的写出来；能一键加的只有自己最近看过的。
import assert from "node:assert/strict";
import test from "node:test";

import { textOf, withRenderer } from "./helpers/render.ts";

const F = "/src/verticals/finance";
type Match = { symbol: string; name: string; market: "CN"; board: string };
const m = (symbol: string, name: string): Match => ({ symbol, name, market: "CN", board: "沪A" });
const LIST = [m("600519", "贵州茅台"), m("300750", "宁德时代"), m("000002", "万  科Ａ")];

test("从一串文字里挑出要认的：行情软件里的一行只取一只，成交量、表头、价格不当成票", async () => {
  await withRenderer(async (r) => {
    const { wordsOf } = await r.load(`${F}/components/WatchPick.tsx`);
    const cases: [string, string, string[]][] = [
      ["带表头和成交量的表", "代码\t名称\t现价\t涨幅\t总手\n600519\t贵州茅台\t1688.00\t+1.20%\t482913\n300750\t宁德时代\t402.50\t-0.35%\t391827", ["600519", "300750"]],
      ["只有名称的表", "贵州茅台\t1688.00\t+1.20%\t白酒\n宁德时代\t402.50\t-0.35%\t电池", ["贵州茅台", "宁德时代"]],
      ["一格一行", "贵州茅台\n1688.00\n+1.20%\n宁德时代\n402.50\n-0.35%", ["贵州茅台", "宁德时代"]],
      ["一串代码，写法混着", "sh600519、300750.SZ，833994 bj920799", ["600519", "300750", "833994", "920799"]],
      ["北交所老代码和现在的代码是同一只", "830799 bj920799、831832", ["920799", "920932"]],
      ["名称后面括号里是代码", "贵州茅台(600519)、宁德时代（300750）", ["600519", "300750"]],
      ["有的带代码有的不带", "贵州茅台(600519)、宁德时代", ["600519", "贵州茅台", "宁德时代"]],
      ["港股、美股也留着，好写明没认出", "00700 AAPL 600519", ["600519", "00700", "AAPL"]],
      ["只有数字", "12 3.5% 1,688.00", []],
    ];
    for (const [what, raw, want] of cases) assert.deepEqual(wordsOf(raw), want, what);
  });
});

test("粘贴一串：代码、名称要和名单里完全一致才算，认不出的写出来，不替人猜", async () => {
  await withRenderer(async (r) => {
    const { readPasted, missedText, namesText } = await r.load(`${F}/components/WatchPick.tsx`);
    // 名单按「开头一致」也会给候选，和真的一样：相近的不能当成就是它
    const key = (s: string) => s.normalize("NFKC").replace(/\s/g, "").toLowerCase();
    let most = 0, now = 0;
    const look = async (q: string) => {
      most = Math.max(most, ++now); await new Promise((ok) => setTimeout(ok, 1)); now--;
      return { ok: true, matches: LIST.filter((x) => x.symbol.startsWith(q) || key(x.name).startsWith(key(q))) };
    };
    const names = await readPasted("贵州茅台、宁德，万科A 查无此票", look);
    assert.deepEqual(names, { found: [{ symbol: "600519", name: "贵州茅台" }, { symbol: "000002", name: "万  科Ａ" }], missed: ["宁德", "查无此票"], over: 0 }, "只写了半个名字的不猜；半角、全角的 A 是同一只");
    assert.deepEqual((await readPasted("贵州茅台(600519)、宁德时代", look)).found.map((x: Match) => x.symbol), ["600519", "300750"], "同一只不加两遍");
    assert.deepEqual(await readPasted("600519 300750", async () => { throw new Error("断网"); }), { found: [], missed: ["600519", "300750"], over: 0 });

    const long = await readPasted(Array.from({ length: 230 }, (_, i) => String(600000 + i)).join("\n"), look);
    assert.equal(long.missed.length, 200); assert.equal(long.over, 30);
    assert.ok(most <= 8, `同时最多问 8 个，实际 ${most}`);

    assert.equal(missedText(0, ["abc"]), "没找到「abc」。");
    assert.equal(missedText(3, ["宁德"]), "没认出：宁德，可以单独搜一下。");
    assert.equal(missedText(0, ["甲", "乙", "丙", "丁", "戊"], 30), "没认出：甲、乙、丙、丁 等 5 个，可以单独搜一下。一次最多认 200 只，后面的请再粘贴一次。");
    assert.equal(missedText(3, []), "");
    assert.equal(namesText(LIST.slice(0, 2)), "贵州茅台、宁德时代");
    assert.equal(namesText([1, 2, 3, 4, 5].map((i) => ({ symbol: `60000${i}`, name: `股${i}` }))), "股1、股2、股3、股4 等 5 只");
  });
});

test("挑自选那一块：搜索框、最近看过的能一键加；已经在自选里的不再出现在最近看过里", async () => {
  await withRenderer(async (r) => {
    const { WatchPick } = await r.load(`${F}/components/WatchPick.tsx`);
    const { hydrateWatch } = await r.load(`${F}/lib/watchlist.ts`);
    const { pushRecent } = await r.load(`${F}/lib/recents.ts`);
    const draw = () => r.html(WatchPick, {} as never);

    const bare = draw();
    assert.match(bare, /role="combobox"/);
    assert.equal(textOf(bare).trim(), "", "什么都没看过、没挑过时只有搜索框，不摆推荐名单");

    pushRecent({ kind: "stock", id: "600519", label: "贵州茅台" });
    pushRecent({ kind: "stock", id: "300750", label: "宁德时代" });
    pushRecent({ kind: "stock", id: "AAPL", label: "苹果" });
    pushRecent({ kind: "theme", id: "机器人", label: "机器人" });
    assert.match(draw(), /最近看过.*aria-label="加自选 宁德时代".*aria-label="加自选 贵州茅台"/);
    assert.doesNotMatch(draw(), /苹果|机器人/, "只列 A 股");

    await hydrateWatch(Promise.resolve({ records: { watch: [{ symbol: "300750" }] } } as never));
    assert.match(draw(), /加自选 贵州茅台/);
    assert.doesNotMatch(draw(), /加自选 宁德时代/);
    await hydrateWatch(Promise.resolve({ records: { watch: [] } } as never));
  });
});

test("样式名不和别处重名：盯盘面板也叫 .wp-…，撞上过一次，提示那一行会被挤歪", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const root = join(import.meta.dirname, "../src");
  const names = new Set([...readFileSync(join(root, "verticals/finance/components/watchPick.css"), "utf8").matchAll(/\.(wpk[\w-]*)/g)].map((x) => x[1]!));
  assert.ok(names.size >= 4, [...names].join(" "));
  const others = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".css") && !f.endsWith("watchPick.css"));
  assert.ok(others.length > 10);
  for (const f of others) assert.doesNotMatch(readFileSync(join(root, f), "utf8"), /\.wpk\b/, f);
});
