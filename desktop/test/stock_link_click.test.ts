// 股票名：复盘盘面里的股票名点开个股抽屉（和盯盘同一个 StockLink）；样式不再是下划线，悬停铺底、抽屉开着的那只常亮。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { withRenderer } from "./helpers/render.ts";

test("复盘连板表、龙虎榜净买入的股票名都是能点开抽屉的链接，不带下划线类", async () => {
  await withRenderer(async (r) => {
    const { LianbanTable, DragonSummary } = await r.load("/src/verticals/finance/review/blocks/Lianban.tsx");
    const short = {
      dates: { zt: "2026-12-04" }, stocks: [{ code: "002579", name: "中京电子", boards: 3, firstSeal: "09:31", price: 12.3, amount: 5e8, mcap: 6e9, industry: "电子", themes: ["PCB"] }],
    };
    const lian = r.html(LianbanTable, { short, flat: true });
    assert.match(lian, /data-stock-link="002579"/);
    assert.match(lian, /class="stock-link[^"]*"/);
    assert.doesNotMatch(lian, /hover:underline/);
    const dragon = { buy: [{ code: "600000", name: "浦发银行", pct: 2.1, net: 1.2e8 }], sell: [] };
    const html = r.html(DragonSummary, { dragon, page: null, done: true });
    assert.match(html, /data-stock-link="600000"/);
  });
});

test("股票名样式：悬停铺淡底、按下更深、抽屉开着的那只用强调色，所在行淡淡标出；没有下划线", () => {
  const css = fs.readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  const block = css.slice(css.indexOf(".stock-link-wrap"), css.indexOf("prefers-reduced-motion: reduce) { .stock-link"));
  assert.match(block, /\.stock-link:hover[^{]*\{[^}]*background/);
  assert.match(block, /\.stock-link:active[^{]*\{[^}]*background/);
  assert.match(block, /\.stock-link\[aria-current="true"\][^{]*\{[^}]*--accent/);
  assert.match(block, /:is\(tr, li\):has\(\.stock-link\[aria-current="true"\]\)/);
  assert.doesNotMatch(block, /text-decoration:\s*underline/);
  const link = fs.readFileSync(new URL("../src/verticals/finance/components/StockLink.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(link, /underline/);
});
