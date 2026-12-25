import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";

test("盯盘时段依据交易日历和服务端时钟，解释盘前、竞价、午休与收盘，正常盘中和回放让出首屏", async () => {
  await withRenderer(async r => {
    const { WatchSession } = await r.load("/src/verticals/finance/shortline/watch/WatchSession.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const base = { phase: "pre_open", clock: "00:03:00", date: "2026-10-12", quote_day: "2026-10-12", trading_day: true, ladder: { sample_date: "2026-10-09", rows: [] } };
    const draw = (props = {}, extra = {}) => {
      const data = { mode: "live", poll: { data: { ...base, ...props } }, board: { view: { breadth: { data: {} }, ranks: { data: null } } }, themes: {}, ...extra };
      return r.html(() => createElement(MemoryRouter, {}, createElement(WatchSession, { data, refresh() {} })), {});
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
    // 午休、收盘竞价、收盘后、休市只是交代时段（标题旁的小标已经写着）：收成一条细行；盘前的时序和出错照旧是一整块
    for (const s of [{ phase: "lunch" }, { phase: "closing_auction" }, { phase: "closed" }, { trading_day: false }]) assert.match(draw(s), /data-slim="true"/);
    for (const h of [pre, draw({ phase: "auction", clock: "09:20:00" }), draw({ trading_day: null }), draw({}, { poll: { error: "连接超时" } })]) assert.doesNotMatch(h, /data-slim/);
    const holiday = draw({ trading_day: false, quote_day: "2026-10-09" });
    assert.match(textOf(holiday), /今日休市.*2026-10-09.*下个交易日/);
    assert.doesNotMatch(holiday, /今日行情尚未开始/);
    assert.match(textOf(draw({ trading_day: null })), /无法确认交易日/);
    // 刚启动、后台还在取第一份：写正在读取，不报「无法确认」
    const opening = draw({ trading_day: null, preparing: true, ladder: null });
    assert.match(textOf(opening), /正在读取盯盘行情/);
    assert.doesNotMatch(textOf(opening), /无法|没取到/);
    assert.equal(draw({}, { mode: "replay" }), "");
    assert.match(textOf(draw({}, { poll: { error: "连接超时" } })), /暂时无法获取盯盘行情.*重新获取/);
    assert.match(textOf(draw({}, { poll: { error: "超时", data: base } })), /部分行情刷新失败/);
    assert.match(textOf(draw({ phase: "morning" }, { board: { view: { breadth: { data: null }, ranks: { data: null } } } })), /盘中数据尚未到达/);
  });
});

test("昨日复盘那一格：第一次轮询没回来、此刻情绪还在取时先不去要往日的名单，到了才画", async () => {
  await withRenderer(async r => {
    const { PANEL_VIEWS } = await r.load("/src/verticals/finance/shortline/watch/panelViews.tsx");
    const { liveWatchData } = await r.load("/src/verticals/finance/shortline/watch/WatchData.tsx");
    const { shortlineViewQuery } = await r.load("/src/verticals/finance/shortline/useView.ts");
    const { RECENT_DAYS } = await r.load("/src/verticals/finance/review/useReviewExtras.ts");
    const { MemoryRouter } = await r.load("react-router-dom");
    const client = r.queryClient() as unknown as { setQueryData(k: unknown, v: unknown): void };
    // 近 5 日的历史手上已经有了：画出 63 就是去要了，画骨架就是还压着
    client.setQueryData(shortlineViewQuery.options({ id: "shortline_history", day: "2026-12-24", days: RECENT_DAYS }).queryKey,
      { series: [{ date: "2026-12-24", values: { limit_up: 63 } }], context: { available: false } });
    const base = { phase: "closed", clock: "21:42:40", date: "2026-12-25", quote_day: "2026-12-25", trading_day: true, ladder: { sample_date: "2026-12-24", rows: [] } };
    const intraday = { state: "done", r: { slots: [], auction: null, checks: { set_date: "2026-12-24", items: [] }, basis_labels: {} } };
    const draw = (poll: object) => textOf(r.html(() => createElement(MemoryRouter, {}, PANEL_VIEWS.yesterday(liveWatchData({ data: null, error: null, live: true, refresh() {}, ...poll }, intraday, { view: null, error: null }, "closed"))), {}, { client: client as never }));
    const held = [draw({}), draw({ error: "502" }), draw({ data: { ...base, live_now: null } }), draw({ data: { ...base, preparing: true, trading_day: null, live_now: null } }),
      draw({ data: { ...base, date: "2026-12-26", phase: "weekend", trading_day: false, live_now: null } })];
    for (const text of held) { assert.match(text, /昨日复盘/); assert.doesNotMatch(text, /63/); }
    // 此刻情绪到了（休市日是上一个交易日收盘的）、这次没取到、盘前，和休市日连上一个交易日是哪天都不知道：都不再压着
    const shown = [{ live_now: { counts: { limit_up: 24, broken: 15, limit_down: 4, highest_board: 4 }, at: "2026-12-25T21:42:40+08:00", reason: null } }, { live_now: { counts: null, at: null, reason: "超时" } }, { phase: "pre_open", live_now: null }, { trading_day: false, quote_day: null, live_now: null },
      { phase: "weekend", trading_day: false, live_now: { counts: { limit_up: 24, broken: 15, limit_down: 66, highest_board: 4 }, at: "2026-12-25T15:00:00+08:00" } }];
    for (const extra of shown) assert.match(draw({ data: { ...base, ...extra } }), /涨停.*63/);
  });
});

test("休市日的盯盘：时点快照跟着上一个交易日，还在取时说还在取；交易日和看往日都只问那一天", async () => {
  await withRenderer(async r => {
    const { useWatchSource } = await r.load("/src/verticals/finance/shortline/watch/WatchData.tsx");
    const { sessionSlots } = await r.load("/src/verticals/finance/shortline/todayReadings.ts");
    const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
    const { MemoryRouter } = await r.load("react-router-dom");
    const key = (day: string) => queryKeys.market.watch("intraday", day);
    const slots = (date: string, today: boolean) => ({ date, today, trading_day: today, slots: [] });
    const see = (poll: object | null, saved: Record<string, object>, date: string | null = null) => {
      const client = r.queryClient() as any;
      if (poll) client.setQueryData(queryKeys.market.watch("poll"), poll);
      for (const [day, data] of Object.entries(saved)) client.setQueryData(key(day), data);
      const Probe = () => { const { data } = useWatchSource({ date }); return createElement("i", {}, `${data.r?.date ?? "—"}|${sessionSlots(data)?.date ?? "—"}`); };
      const text = textOf(r.html(() => createElement(MemoryRouter, {}, createElement(Probe)), {}, { client }));
      const asked = client.getQueryCache().getAll().map((q: any) => q.queryKey).filter((k: string[]) => k.includes("intraday")).map((k: string[]) => k.at(-1)).sort();
      client.clear();
      return { text, asked };
    };
    const shut = { phase: "weekend", trading_day: false, date: "2026-10-10", quote_day: "2026-10-09" };
    const today = slots("2026-10-10", false), last = slots("2026-10-09", false);
    assert.deepEqual(see(shut, { today, "2026-10-09": last }), { text: "2026-10-10|2026-10-09", asked: ["2026-10-09", "today"] });
    assert.equal(see(shut, { today }).text, "2026-10-10|—", "还在取：不拿今天空的那份顶");
    // 交易日、行情还没回来、连上一场是哪天都不知道：就是今天那一份，不多问
    for (const poll of [{ ...shut, phase: "morning", trading_day: true }, null, { ...shut, quote_day: null }]) assert.deepEqual(see(poll, { today }), { text: "2026-10-10|2026-10-10", asked: ["today"] });
    assert.deepEqual(see(shut, { "2026-10-08": slots("2026-10-08", false) }, "2026-10-08").asked, ["2026-10-08"], "看往日只问那一天");
    // 点「回放」：休市日放上一个交易日的（原来去找今天的，什么都没有），退出还是回到盯盘；交易日照旧放今天的
    const { useReplayStore } = await r.load("/src/verticals/finance/shortline/watch/stores.ts");
    // 服务端渲染读的是存储的初始状态，直接改它
    const start = useReplayStore.getInitialState(), was = start.on;
    start.on = true;
    try {
      const play = (poll: object, frames: string) => {
        const client = r.queryClient() as any;
        client.setQueryData(queryKeys.market.watch("poll"), poll);
        client.setQueryData(key("today"), today); client.setQueryData(key("2026-10-09"), last);
        client.setQueryData(queryKeys.market.watch("replay", frames), { date: frames, times: ["09:25", "09:26"], rebuilt: 0, reason: null });
        const Probe = () => { const x = useWatchSource({ date: null }).data.replay; return createElement("i", {}, `${x?.date}|${x?.source?.kind}|${x?.source?.marks.length}|${x?.pinned}`); };
        const text = textOf(r.html(() => createElement(MemoryRouter, {}, createElement(Probe)), {}, { client }));
        client.clear();
        return text;
      };
      assert.equal(play(shut, "2026-10-09"), "2026-10-09|minutes|2|false");
      assert.equal(play({ ...shut, phase: "morning", trading_day: true }, "2026-10-10"), "2026-10-10|minutes|2|false");
    } finally { start.on = was; }
  });
});
