import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf, type Renderer } from "./helpers/render.ts";

const squash = (s: string) => s.replace(/\s+/g, "");
async function mount(r: Renderer, name: string) {
  const ui = await r.load("/src/verticals/finance/components/MentorDeeds.tsx");
  const { MemoryRouter } = await r.load("react-router-dom");
  return (props: Record<string, unknown>) => r.html(() => createElement(MemoryRouter, {}, createElement(ui[name], props)), {});
}
const deal = { date: "2017-03-01", time: "09:31:02", code: "603960", name: "克来机电", side: "buy", price: 30.1, qty: 1000, amount: 30100, level: "A", source: "deal", business: "stock", image: "a".repeat(64), note: null };
const inferred = { ...deal, time: null, side: "sell", price: null, amount: null, level: "C", source: "inferred", image: null, note: "两张快照之间的净变化" };
const day = (over: Record<string, unknown> = {}) => ({ date: "2017-03-01", holdout: false, trades: [deal, inferred], holdings: [{ code: "603960", name: "克来机电", qty: 1000, image: null }], posts: [{ time: "15:10", title: "实盘", text: "今天买了克来机电", url: "https://m.tgb.cn/a/x", summaryOnly: false }], ...over });

test("一天里左边是他说的、右边是他做的：默认只列核对过的交割单，推算的切到全部才出现", async () => {
  await withRenderer(async r => {
    const html = await mount(r, "DeedDayCard");
    const text = squash(textOf(html({ day: day(), all: false, onImage: () => {} })));
    assert.match(text, /他说15:10实盘原帖今天买了克来机电/);
    assert.match(text, /他做/);
    assert.match(text, /09:31买克来机电60396030\.101,00030,100A原图/);
    assert.doesNotMatch(text, /推算/);
    assert.match(text, /收盘持仓克来机电1,000/);
    const full = squash(textOf(html({ day: day(), all: true, onImage: () => {} })));
    assert.match(full, /—卖克来机电603960—1,000—推算/);
  });
});

test("只有推算记录的日子提示切换；没有截图和空仓分开说；留出期打标", async () => {
  await withRenderer(async r => {
    const html = await mount(r, "DeedDayCard");
    const text = squash(textOf(html({ day: day({ trades: [inferred], holdings: null, posts: [], holdout: true }), all: false, onImage: () => {} })));
    assert.match(text, /留出期/);
    assert.match(text, /只有1笔存疑或推算的记录，切到「全部」能看到/);
    assert.match(text, /这天没有持仓截图/);
    assert.match(text, /这天没有采到他的发言/);
    assert.match(squash(textOf(html({ day: day({ holdings: [] }), all: false, onImage: () => {} }))), /收盘持仓空仓/);
  });
});

test("顶部总数和可信等级；月份条按有记录的月份前后翻", async () => {
  await withRenderer(async r => {
    const summary = await mount(r, "DeedsSummary");
    const deeds = { available: true, trainTo: "2017-12-10", holdoutFrom: "2017-12-15", totals: { trades: 12, deal: 9, inferred: 3, byLevel: { A: 5, B: 3, C: 4 }, dealDays: 4, snapshotDays: 6, postDays: 7 },
      span: { from: "2017-01", to: "2018-02" }, months: [], focus: "2017-03" };
    const text = squash(textOf(summary({ deeds })));
    assert.match(text, /实盘记录2017-01至2018-02/);
    assert.match(text, /原始记录12条交割单9·推算3/);
    const cross=squash(textOf(summary({deeds:{...deeds,sourceLevels:{deal:{A:5,B:2,C:2},inferred:{A:0,B:1,C:2}}}})));
    assert.match(cross,/可核对交割单7笔.*持仓推算3条·不计成交/);
    assert.doesNotMatch(cross,/成交12笔|可核对交割单8笔/);
    assert.match(text, /有交割单的交易日4天/);
    assert.match(text, /A5·B3·C4/);
    assert.doesNotMatch(text, /公开版本/, "本机有原料时不提公开版本");
    const shared = squash(textOf(summary({ deeds: { ...deeds, rawImages: false } })));
    assert.match(shared, /这里是公开版本：成交、持仓和当天发言的摘录，每条发言附原帖链接。交割单和持仓截图的原图只在资料包里。/);
    const lib = await r.load("/src/verticals/finance/lib/mentorHall.ts");
    const months = ["2017-01", "2017-03", "2018-02"].map(month => ({ month, deal: 1, inferred: 0, doubtful: 0, snapshots: 0, posts: 0 }));
    assert.equal(lib.stepMonth(months, "2017-03", -1), "2017-01");
    assert.equal(lib.stepMonth(months, "2018-02", 1), null);
    const strip = await mount(r, "MonthStrip");
    const out = strip({ months, current: "2017-03", holdoutFrom: "2017-12-15", onPick: () => {} });
    assert.equal((out.match(/aria-current="date"/g) ?? []).length, 1);
    assert.equal((out.match(/data-holdout/g) ?? []).length, 1, "留出期之后的月份另有纹理");
  });
});
