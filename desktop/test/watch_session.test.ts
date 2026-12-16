import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";

test("盯盘时段依据交易日历和服务端时钟，解释盘前、竞价、午休与收盘，正常盘中和回放让出首屏", async () => {
  await withRenderer(async r => {
    const { WatchSession } = await r.load("/src/verticals/finance/shortline/watch/WatchSession.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const base = { phase: "pre_open", clock: "00:03:00", date: "2026-10-12", quote_day: "2026-10-12", trading_day: true, ladder: { sample_date: "2026-10-09", rows: [] } };
    const draw = (props = {}, extra = {}, options = {}) => {
      const data = { mode: "live", poll: { data: { ...base, ...props } }, board: { view: { breadth: { data: {} }, ranks: { data: null } } }, themes: {}, ...extra };
      return r.html(() => createElement(MemoryRouter, {}, createElement(WatchSession, { data, refresh() {}, ...options })), {});
    };
    const pre = draw();
    assert.match(textOf(pre), /盘前，今日行情尚未开始/);
    assert.match(pre, /href="\/shortline\?date=2026-10-09"/);
    assert.match(pre, /aria-expanded="false"/);
    assert.match(pre, /北京时间/);
    assert.match(pre, /09:15.*集合竞价.*09:25.*竞价结果.*09:30.*盘中异动/);
    assert.doesNotMatch(draw({ ladder: null }), /href=/);
    assert.match(textOf(draw({ phase: "auction", clock: "09:24:59" })), /集合竞价中/);
    assert.match(textOf(draw({ phase: "auction", clock: "09:25:00" })), /开盘竞价已结束/);
    assert.equal(draw({ phase: "morning", clock: "09:30:00" }), "");
    assert.match(textOf(draw({ phase: "lunch" })), /午间休市.*13:00 恢复/);
    assert.equal(draw({ phase: "afternoon" }), "");
    assert.match(textOf(draw({ phase: "closing_auction" })), /收盘集合竞价中/);
    assert.match(textOf(draw({ phase: "closed" })), /今日已收盘.*下个交易日/);
    const holiday = draw({ trading_day: false, quote_day: "2026-10-09" });
    assert.match(textOf(holiday), /今日休市.*2026-10-09.*下个交易日/);
    assert.doesNotMatch(holiday, /今日行情尚未开始/);
    assert.match(textOf(draw({ trading_day: null })), /无法确认交易日/);
    assert.equal(draw({}, { mode: "replay" }), "");
    assert.match(textOf(draw({}, { poll: { error: "连接超时" } })), /暂时无法获取盯盘行情.*重新获取/);
    assert.match(textOf(draw({}, { poll: { error: "超时", data: base } })), /部分行情刷新失败/);
    assert.match(textOf(draw({ phase: "morning" }, { board: { view: { breadth: { data: null }, ranks: { data: null } } } })), /盘中数据尚未到达/);
    assert.match(textOf(draw({}, {}, { snapshot: true })), /快照时段.*不会自动更新/);
    assert.match(textOf(draw({}, {}, { delayed: true })), /延迟行情.*以行情快照为准/);
  });
});
