// 盯盘第四批新加的面板：渲染出来看用户看得到的内容（口径、精简标记、合规那句话、隐私遮挡、联动跟随），
// 再守住两件事：页面默认模版和服务端内置默认模版是同一份排法；默认模版把注册表里每个面板都排进去、互不重叠、不出 24 列。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createElement, type ReactNode } from "react";
import { withRenderer, textOf, type Renderer } from "./helpers/render.ts";
import { DEFAULT_PLACES } from "../src/verticals/finance/shortline/watch/templates.ts";
import { TODAY_PANELS } from "../src/verticals/finance/shortline/todayBoard.ts";

const DIR = "/src/verticals/finance/shortline/watch";
const DAY = "2026-12-03";
const blk = <T,>(data: T | null, reason: string | null = null) => ({ data, reason, as_of: `${DAY}T07:00:00.000Z`, stale: false });

const stat = (code: string, name: string, level: 1 | 2, limit_up: number, pct: number, grade = 3, grade_label = "活跃") => ({
  code, name, kind: level === 1 ? "industry1" : "concept", level, parent: null, parent_name: null, cross: false,
  members: 40, priced: 40, limit_up, limit_down: 0, up: 30, down: 10, flat: 0, up_ratio: 75, pct, weighting: "float_cap", amount_yuan: 3e10,
  highest: 2, pullback_pct: -0.8, float_cap_yi: 5000, persist: 2, grade, grade_label, prev_grade: 2, grade_change: 1,
});
const flowRow = (code: string, name: string, net: number, amount: number) => ({ code, name, level: 2, pct: net > 0 ? 2.1 : -1.3, net_yuan: net, in_yuan: null, out_yuan: null, amount_yuan: amount });

function themesView(over: Record<string, unknown> = {}) {
  return {
    date: DAY, clock: "15:00:00", phase: "closed", trading_day: true, quote_day: DAY, session: false, poll_ms: 30000, updating: false,
    universe: { date: "2026-12-02", built_at: null, counts: null, building: false, stale: false, reason: null, rule: null, source: null },
    themes: blk({ date: DAY, scanned_at: "15:00:05", sample: 5000, total: { level1: 2, level2: 3 }, truncated: false, notes: [],
      level1: [stat("hy1", "电子", 1, 9, 1.8), stat("hy2", "机械设备", 1, 6, 0.9)],
      level2: [stat("gn1", "人形机器人", 2, 12, 3.4, 5, "主线"), stat("gn2", "光模块", 2, 5, 2.2, 4, "强势"), stat("gn3", "白酒", 2, 0, -0.6, 1, "沉寂")] }),
    flow: blk({ source: "tencent", source_label: "腾讯", basis: "主力净流入 = 超大单 + 大单的买入减卖出", date: DAY,
      net_in: [flowRow("gn1", "人形机器人", 3.2e9, 4.1e10), flowRow("gn2", "光模块", 1.1e9, 2.6e10)],
      net_out: [flowRow("gn3", "白酒", -8e8, 1.2e10)], amount: [], total: 3, series: null, series_reason: "这一轮没有逐分钟序列",
      sources: [{ id: "tencent", label: "腾讯", basis: "主力净流入 = 超大单 + 大单的买入减卖出" }, { id: "eastmoney", label: "东财", basis: "东财主力净额" }] }),
    ladder: blk({ dates: ["2026-11-27", "2026-11-28", "2026-12-01", "2026-12-02", DAY], today: DAY, settled: true, rule: "等级 1–5 档", notes: [],
      rows: [{ code: "gn1", name: "人形机器人", kind: "concept", parent_name: null, history: [[2, 3, 1], [3, 5, 2], [4, 8, 3], [4, 9, 3], [5, 12, 4]],
        today: { grade: 5, label: "主线", limit_up: 12, limit_down: 0, highest: 4, persist: 5, pct: 3.4 }, change: 1 }] }),
    dragon: null, vane: null,
    gate: blk({
      read: { score: 63.4, band: 4, band_label: "活跃", verdict: "long", verdict_label: "多头日", coverage: 1, reason: null, rules: [], statement: "历史统计不代表未来收益，不构成投资建议",
        items: [{ id: "limit_up", label: "涨停家数", raw: 86, unit: "家", lo: 20, hi: 120, weight: 2, score: 66, note: null }],
        day: { verdict: "long", label: "多头日", met: 4, unknown: 0, total: 5, long_min: 4, short_max: 1, criteria: [{ id: "c1", label: "涨停家数 ≥ 60", raw: 86, met: true }] },
        open: { score: 58, items: [], coverage: 1, risk: "mid", risk_label: "中" } },
      morning: null, morning_reason: "10:30 那一刻没在跑", closing: null, closing_reason: "14:30 那一刻没在跑",
      breadth: { up: 3600, down: 1500, flat: 100, up_ratio: 70 }, strongest: null, divergent: null, prev_limit_up: null, mainline: [], notes: [] }),
    auction: blk({ date: DAY, stage: "fixed", as_of: "09:25:30", rebuilt: false, basis: "按竞价成交额排", sample: 5000, notes: [],
      rows: [{ rank: 1, code: "600519", name: "贵州茅台", price: 1500, pct: 0.4, amount_yuan: 2.1e8, match_volume_lot: 1400, unmatched_buy_lot: null, unmatched_sell_lot: null }] }),
    source: "test",
    ...over,
  };
}

/** 渲染一个面板：外面包好看板数据和联动（group 0 = 不联动） */
async function panel(r: Renderer, file: string, name: string, props: Record<string, unknown>, opts: { link?: { group: number; selection: unknown }; client?: ReturnType<Renderer["queryClient"]>; mode?: "live" | "replay"; themes?: unknown; frame?: unknown } = {}) {
  const wd = await r.load(`${DIR}/WatchData.tsx`);
  const mod = await r.load(`${DIR}/${file}`);
  const { MemoryRouter } = await r.load("react-router-dom");
  const noop = () => {};
  const data = { ...wd.EMPTY_WATCH, mode: opts.mode ?? "live", themes: { view: opts.themes ?? themesView(), error: null }, ...(opts.frame !== undefined ? { frame: opts.frame } : {}) };
  const link = opts.link ? { ...opts.link, pickStock: noop, pickTheme: noop } : null;
  const Wrap = (p: { children?: ReactNode }) => createElement(wd.WatchDataProvider, { value: data },
    link ? createElement(wd.WatchPanelLinkContext.Provider, { value: link }, p.children) : p.children);
  const Comp = () => createElement(MemoryRouter, null, createElement(Wrap, null, createElement(mod[name], props)));
  return r.html(Comp, {}, opts.client ? { client: opts.client } : undefined);
}
const themesProp = (view = themesView()) => ({ themes: { view, error: null } });

test("默认模版：页面这份和服务端内置默认模版是同一份排法", () => {
  const src = fs.readFileSync(new URL("../../orchestrator/src/finance/shortline/watch_store.ts", import.meta.url), "utf8");
  const body = src.match(/export const BUILTIN_PLACES[^=]*=\s*\[([\s\S]*?)\n\];/);
  assert.ok(body, "watch_store.ts 里找得到 BUILTIN_PLACES");
  const server = [...body![1]!.matchAll(/\["(\w+)",\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+)\]/g)].map(m => [m[1], ...m.slice(2).map(Number)]);
  assert.deepEqual(server, DEFAULT_PLACES);
});

test("默认模版：注册表里每个面板都排进去，互不重叠，不出 24 列", () => {
  const ids = DEFAULT_PLACES.map(p => p[0]);
  assert.deepEqual([...ids].sort(), TODAY_PANELS.filter(p => !p.offDefault).map(p => p.id).sort());
  for (const [id, x, , w] of DEFAULT_PLACES) assert.ok(x + w <= 24, id);
  for (let i = 0; i < DEFAULT_PLACES.length; i++) for (let j = i + 1; j < DEFAULT_PLACES.length; j++) {
    const [a, ax, ay, aw, ah] = DEFAULT_PLACES[i]!; const [b, bx, by, bw, bh] = DEFAULT_PLACES[j]!;
    assert.ok(ax + aw <= bx || bx + bw <= ax || ay + ah <= by || by + bh <= ay, `${a} 和 ${b} 重叠`);
  }
  for (const [id, , , w, h] of DEFAULT_PLACES) {
    const meta = TODAY_PANELS.find(p => p.id === id)!;
    assert.ok(w >= meta.min.w && h >= meta.min.h, `${id} 比最小尺寸还小`);
  }
});

test("全部题材：二级默认按涨停家数排，写明题材名单的口径；回放的精简帧标「回填，精简」", async () => {
  await withRenderer(async (r) => {
    const t = textOf(await panel(r, "ThemesPanels.tsx", "AllThemesPanel", themesProp()));
    assert.match(t, /全部题材/);
    assert.ok(t.indexOf("人形机器人") < t.indexOf("光模块") && t.indexOf("光模块") < t.indexOf("白酒"), "二级按涨停家数从多到少");
    assert.doesNotMatch(t, /机械设备/, "默认看二级");
    const lite = themesView();
    (lite.themes as { data: Record<string, unknown> }).data.lite = true;
    assert.match(textOf(await panel(r, "ThemesPanels.tsx", "AllThemesPanel", themesProp(lite), { themes: lite })), /回填，精简/);
  });
});

test("题材资金流向：左净流入、右净流出，写明数据源和它的净额口径；取不到时写原因、不写 0", async () => {
  await withRenderer(async (r) => {
    const t = textOf(await panel(r, "FlowPanel.tsx", "FlowPanel", themesProp()));
    assert.match(t, /口径：主力净流入 = 超大单 \+ 大单的买入减卖出/);
    assert.match(t, /腾讯 · 2026-12-03 · 3 个题材/);
    assert.ok(t.indexOf("人形机器人") < t.indexOf("白酒"), "净流入在左、净流出在右");
    assert.match(t, /净额榜/); assert.match(t, /成交榜/); assert.match(t, /对比/); assert.match(t, /折线/);
    const empty = themesView({ flow: blk(null, "腾讯资金流这一轮没取到") });
    const e = textOf(await panel(r, "FlowPanel.tsx", "FlowPanel", themesProp(empty), { themes: empty }));
    assert.match(e, /腾讯资金流这一轮没取到/);
  });
});

test("实时题材天梯：左逐日历史、右当日，写明「历史按今日名单回算」", async () => {
  await withRenderer(async (r) => {
    const t = textOf(await panel(r, "LeaderPanels.tsx", "ThemeLadderPanel", themesProp()));
    assert.match(t, /历史按今日名单回算/);
    assert.match(t, /人形机器人/);
    assert.match(t, /主线/);
  });
});

test("龙头模式：涨停的是同一批票的几个题材只占一行，其余的名字写在「同一批票」里", async () => {
  await withRenderer(async (r) => {
    const leader = { code: "002101", name: "广东鸿图", roles: ["龙一"], facts: [], boards: 3, first_seal: "093500", pct: 10.01, limit: "up", prev_pct: 9.98 };
    const theme = (name: string, same?: string[]) => ({ code: name, name, grade: 4, grade_label: "强势", limit_up: 14, limit_down: 0, highest: 3, pct: 1.2, new_entry: false, entered_at: null, leaders: [leader], tiers: [], ...(same ? { same } : {}) });
    const view = themesView({ dragon: blk({ prev: { date: "2026-12-24", themes: [theme("汽车零部件概念", ["汽车零部件", "低空经济"])] }, prev_reason: null,
      today: { date: "2026-12-25", themes: [theme("数据要素", ["大数据", "数据安全", "信创", "华为鲲鹏"]), theme("无人机")] }, notes: [] }) });
    const t = textOf(await panel(r, "LeaderPanels.tsx", "DragonPanel", themesProp(view), { themes: view }));
    assert.match(t, /主线 2 个/);
    assert.match(t, /同一批票：\s*汽车零部件\s*、\s*低空经济/);
    assert.match(t, /同一批票：\s*大数据\s*、\s*数据安全\s*、\s*信创\s*等 4 个题材/);
    assert.equal(t.match(/同一批票：/g)?.length, 2, "没有同一批的不写这一行");
  });
});

test("今日风向标：最强题材写清凭什么靠前（家数第几、涨幅第几），不写「名次 5+1」", async () => {
  await withRenderer(async (r) => {
    const row = { code: "ptV", name: "VPN", pct: 1.83, limit_up: 3, limit_down: 0, up: 9, down: 11, priced: 20, grade: 3, pullback_pct: -2, leaders: [], rank_limit_up: 5, rank_pct: 1, same: ["财税改革"] };
    const view = themesView({ vane: blk({ strongest: [row], divergent: [], divergent_base_date: "2026-12-24", divergent_reason: null, market: null }) });
    const t = textOf(await panel(r, "LeaderPanels.tsx", "VaneTodayPanel", themesProp(view), { themes: view })).replace(/\s+/g, "");
    assert.match(t, /VPN\+1\.83%·涨停3·家数第5、涨幅第1/);
    assert.match(t, /同一批票：财税改革/);
    assert.doesNotMatch(t, /名次5/);
  });
});

test("竞价榜：写明「无委买额，按竞价成交额」", async () => {
  await withRenderer(async (r) => {
    const t = textOf(await panel(r, "LeaderPanels.tsx", "AuctionRankPanel", themesProp()));
    assert.match(t, /无委买额，按竞价成交额/);
    assert.match(t, /贵州茅台/);
  });
});

test("开仓管理：只写数字和文字（情绪指数、五档、判定、判据），带「历史统计不代表未来收益，不构成投资建议」；没读数时也带", async () => {
  await withRenderer(async (r) => {
    const html = await panel(r, "DeskPanels.tsx", "GatePanel", themesProp());
    const t = textOf(html);
    for (const s of ["情绪指数", "63", "冰点", "低迷", "中性", "活跃", "高潮", "多头日", "判据满足 4/5 条", "开仓打分", "风险档 中", "10:30 那一刻没在跑", "涨停家数 ≥ 60", "满足"]) assert.ok(t.includes(s), s);
    assert.match(t, /历史统计不代表未来收益，不构成投资建议。/);
    assert.doesNotMatch(t, /历史统计不代表未来收益，不构成投资建议 历史统计/, "后端带的同一句不重复写");
    assert.doesNotMatch(html, /<canvas/, "不画表盘");
    assert.match(html, /<span data-on="true">活跃<\/span>/, "后端的档位从 1 数：4 档是活跃");
    const none = themesView({ gate: blk(null, "情绪读数还没算出来") });
    const n = textOf(await panel(r, "DeskPanels.tsx", "GatePanel", themesProp(none), { themes: none }));
    assert.match(n, /情绪读数还没算出来/);
    assert.match(n, /历史统计不代表未来收益，不构成投资建议/);
  });
});

test("开仓管理：读数、判据、绝对规则都带单位，规则文字照后端原样，「绝对规则触发」不写两遍", async () => {
  await withRenderer(async (r) => {
    const view = themesView();
    const g = (view.gate as { data: { read: Record<string, unknown> } }).data.read;
    Object.assign(g, {
      blocked: true, blocked_text: "绝对规则触发：主线题材跌停家数 ≥ 2 家",
      items: [{ id: "zt_count", label: "涨停家数", raw: 28, unit: "家", lo: 20, hi: 100, weight: 20, score: 10, note: null },
        { id: "zb_rate", label: "炸板率", raw: 51.72, unit: "%", lo: 50, hi: 15, weight: 15, score: 0, note: null }],
      day: { verdict: "short", label: "空头日", met: 0, unknown: 0, total: 1, long_min: 4, short_max: 1,
        criteria: [{ id: "zb_rate", label: "炸板率 ≤ 35%", op: "<=", unit: "%", raw: 51.72, met: false }] },
      rules: [{ id: "main_dt_count", label: "主线题材跌停家数 ≥ 2 家", op: ">=", unit: "家", value: 3, threshold: 2, hit: true },
        { id: "prev_top_dt", label: "昨日最高板今日跌停：是", op: "is", unit: "", value: 0, threshold: 1, hit: false }],
    });
    const t = textOf(await panel(r, "DeskPanels.tsx", "GatePanel", themesProp(view), { themes: view }));
    for (const s of ["28 家", "51.72%", "炸板率 ≤ 35%", "主线题材跌停家数 ≥ 2 家", "3 家", "昨日最高板今日跌停：是", "否"]) assert.ok(t.includes(s), s);
    assert.doesNotMatch(t, /绝对规则触发：绝对规则触发/);
    assert.doesNotMatch(t, /\/ 阈值/, "阈值已经写在规则文字里，不再另列");
  });
});

const positions = {
  view: {
    local_only: true, privacy: "local", quote_day: DAY, as_of: null, reason: null, notes: [],
    rows: [{ code: "300024", name: "机器人", price: 20.5, pct: 4.2, pnl_pct: 8, market_value_yuan: 123456, day_pnl_yuan: 4980, weight_pct: 62,
      theme: { code: "gn1", name: "人形机器人", level: 2, grade: 5, grade_label: "主线", pct: 3.4, limit_up: 12, limit_down: 0 }, other_themes: [],
      health: { score: 72, parts: [{ id: "pct", label: "当日涨跌", delta: 10 }], tags: ["站上均价"] } }],
    summary: { count: 1, priced: 1, market_value_yuan: 123456, day_pnl_yuan: 4980, day_pnl_pct: 4.2, avg_health: 72, by_theme: [{ code: "gn1", name: "人形机器人", weight_pct: 62, count: 1 }] },
  },
  error: null,
};

test("持仓管理：只在本机；隐私模式（父组件传 hide）金额遮成 ••••，涨幅、健康分照写；回放时说明没有", async () => {
  await withRenderer(async (r) => {
    const shown = await panel(r, "DeskPanels.tsx", "PositionsPanel", { positions, hide: false });
    const st = textOf(shown);
    assert.match(st, /只在本机计算和显示，不进 AI/);
    assert.match(st, /持仓市值 12\.35万/);
    assert.match(shown, /data-private/);
    const hidden = textOf(await panel(r, "DeskPanels.tsx", "PositionsPanel", { positions, hide: true }));
    assert.doesNotMatch(hidden, /12\.35|4,980/, "金额全遮");
    assert.ok((hidden.match(/••••/g) ?? []).length >= 3, "市值、当日盈亏、每行市值都遮");
    assert.match(hidden, /\+4\.20%/); assert.match(hidden, /72/); assert.match(hidden, /站上均价/);
    assert.match(textOf(await panel(r, "DeskPanels.tsx", "PositionsPanel", { positions, hide: false, replay: true })), /不落帧，回放时没有/);
  });
  // 🔴 持仓面板和它的数据不登记任何给 AI 的页面上下文
  for (const f of ["DeskPanels.tsx", "themesData.ts", "panelViews.tsx"]) {
    const src = fs.readFileSync(new URL(`../src/verticals/finance/shortline/watch/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /useAiPage/, f);
  }
});

test("盘中计划对照：条件 × 时点矩阵，写同向 / 反向 / 判不了，表头给每个时点几条同向", async () => {
  const snap = { schema: 1, date: DAY, slot: "09:35", captured_at: "", clock: "09:35", drift_minutes: 0, basis: "latest", prev_date: "2026-12-02", cohort: {}, live: null, gaps: [] };
  const r0 = {
    date: DAY, today: true, trading_day: true, auction: null, auction_reason: null, warnings: [],
    slots: [{ slot: "09:25", window_end: "", state: "saved", reason: null, snapshot: { ...snap, slot: "09:25" } }, { slot: "09:35", window_end: "", state: "saved", reason: null, snapshot: snap }],
    checks: { set_date: "2026-12-02", items: [
      { id: "a", metric: "limit_up", label: "涨停家数", unit: "家", kind: "count", eps: 0, direction: "up", direction_label: "走高", reason: "", base_value: 60, close_only: false,
        points: [{ slot: "09:25", value: 70, actual: "up", actual_label: "走高", verified: true }, { slot: "09:35", value: 50, actual: "down", actual_label: "走低", verified: false }] },
      { id: "b", metric: "promotion", label: "晋级率", unit: "%", kind: "rate", eps: 0, direction: "up", direction_label: "走高", reason: "", base_value: 0.3, close_only: false,
        points: [{ slot: "09:25", value: null, actual: null, actual_label: null, verified: null }] },
      { id: "c", metric: "seal", label: "封板率", unit: "%", kind: "rate", eps: 0, direction: "up", direction_label: "走高", reason: "", base_value: 0.7, close_only: true, points: [] },
    ] },
  };
  await withRenderer(async (r) => {
    const t = textOf(await panel(r, "DeskPanels.tsx", "PlanLivePanel", { r: r0 }));
    assert.match(t, /2026-12-02 晚上写的 3 条/);
    for (const s of ["09:25", "09:35", "10:00", "11:30", "14:00", "15:00"]) assert.ok(t.includes(s), s);
    assert.match(t, /同向/); assert.match(t, /反向/); assert.match(t, /收盘后/);
    assert.match(t, /09:25 1\/1 同向/); assert.match(t, /09:35 0\/1 同向/);
    assert.match(t, /最新读数是 09:35 的时点快照/);
  });
});

test("联动：选中题材时成分股面板换成它，「有地位」一组在前；行情池里选中的个股置顶、写明跟随联动几", async () => {
  await withRenderer(async (r) => {
    const client = r.queryClient();
    const member = (code: string, name: string, pct: number, roles: string[]) => ({ code, name, price: 10, pct, total_cap_yuan: null, float_cap_yuan: 1e10, amount_yuan: 1e9,
      limit: roles.length ? "up" : null, boards: roles.length ? 2 : 0, board_label: roles.length ? "2板" : null, first_seal: roles.length ? "09:31" : null, recent_limit_ups: 1, roles, facts: [] });
    client.setQueryData(["mkt", "watch", "detail", "theme", "gn2"], {
      kind: "theme", code: "gn2", name: "光模块", stat: null, def: { kind: "concept", level: 2, parent: null, parent_name: null, parent_overlap: null, cross: false, members: 3 },
      members: { ranked: [member("300308", "中际旭创", 10, ["龙一"])], others: [member("300502", "新易盛", 1.2, []), member("002281", "光迅科技", -0.4, [])], priced: 3, total: 3 }, members_reason: null,
      minute: null, minute_reason: "x", kline: null, kline_reason: "x", fund: null, fund_reason: "x", history: [] });
    const sel = { stock: null, theme: "光模块", last: "theme" };
    const t = textOf(await panel(r, "ThemesPanels.tsx", "MembersPanel", themesProp(), { link: { group: 2, selection: sel }, client }));
    assert.match(t, /光模块/);
    assert.match(t, /有地位/);
    assert.ok(t.indexOf("中际旭创") < t.indexOf("新易盛"), "有地位的在前");
    assert.match(t, /龙一/);
    // 题材不在名单里：写原因，不空着
    const miss = textOf(await panel(r, "ThemesPanels.tsx", "MembersPanel", themesProp(), { link: { group: 2, selection: { stock: null, theme: "CPO概念", last: "theme" } } }));
    assert.match(miss, /「CPO概念」不在题材名单里/);

    // 行情池：选中个股置顶
    const poll = { data: { date: DAY, holdings: [], watchlist: [
      { code: "600000", name: "浦发银行", price: 8, pct: 0.1 }, { code: "300308", name: "中际旭创", price: 120, pct: 10 }] , ladder: null, turnover: null, bigcap: null, alerts: [] },
      error: null, live: false, updatedAt: null };
    const watchPoll = { ...poll, data: poll.data };
    const lp = await r.load(`${DIR}/LinkedPanels.tsx`);
    const shown = lp.focusPoll(watchPoll.data, { active: true, kind: "stock", codes: new Set(["300308"]) });
    assert.deepEqual(shown.watchlist.map((x: { code: string }) => x.code), ["300308", "600000"]);
    const byTheme = lp.focusPoll(watchPoll.data, { active: true, kind: "theme", codes: new Set(["300308", "300502"]) });
    assert.deepEqual(byTheme.watchlist.map((x: { code: string }) => x.code), ["300308"], "选中题材只留成分股");
    const bar = textOf(await panel(r, "panelBits.tsx", "LinkFocusBar", { focus: { active: true, kind: "stock", label: "中际旭创", pending: false, reason: null, clear: () => {} }, what: "行情池" },
      { link: { group: 3, selection: { stock: { code: "300308", name: "中际旭创" }, theme: null, last: "stock" } } }));
    assert.match(bar, /联动 3/);
    assert.match(bar, /行情池里「中际旭创」置顶/);
  });
});

test("综合排名跟着题材：成分股按涨幅、跌幅、成交额各排一榜", async () => {
  await withRenderer(async (r) => {
    const lp = await r.load(`${DIR}/LinkedPanels.tsx`);
    const m = (code: string, pct: number | null, amount: number | null) => ({ code, name: code, pct, amount_yuan: amount });
    const out = lp.memberRanks([m("a", 3, 1), m("b", -2, 5), m("c", null, 9), m("d", 1, null)]);
    assert.deepEqual([out.gainers.map((x: { code: string }) => x.code), out.losers.map((x: { code: string }) => x.code), out.amount.map((x: { code: string }) => x.code)],
      [["a", "d", "b"], ["b", "d", "a"], ["c", "b", "a"]]);
    assert.deepEqual(lp.memberRanks([m("a", 3, 0), m("b", -2, 0)]).amount, [], "撮合前谁都没成交，不按代码排一榜 0");
  });
});

test("题材资金流向的榜单：成交榜按成交额排，净流入、净流出分两边", async () => {
  await withRenderer(async (r) => {
    const { flowColumns } = await r.load(`${DIR}/FlowPanel.tsx`);
    const row = (code: string, net: number, amount: number) => ({ code, name: code, level: 2, pct: null, net_yuan: net, in_yuan: null, out_yuan: null, amount_yuan: amount });
    const data = { net_in: [], net_out: [], amount: [row("a", 1, 5), row("b", -1, 9), row("c", 2, 7)] };
    assert.deepEqual(flowColumns(data, "amount"), { left: [row("c", 2, 7), row("a", 1, 5)], right: [row("b", -1, 9)] });
  });
});

test("精简标记：实时看是「回填，精简」的口径；回放盘中落的帧写「帧里精简」，收盘后回填的帧写「回填，精简」", async () => {
  await withRenderer(async (r) => {
    const lite = themesView();
    (lite.themes as { data: Record<string, unknown> }).data.lite = true;
    const live = textOf(await panel(r, "ThemesPanels.tsx", "AllThemesPanel", themesProp(lite), { themes: lite }));
    assert.match(live, /回填，精简/);
    const recorded = textOf(await panel(r, "ThemesPanels.tsx", "AllThemesPanel", themesProp(lite), { themes: lite, mode: "replay", frame: { t: "10:30", rebuilt: false } }));
    assert.match(recorded, /帧里精简/); assert.doesNotMatch(recorded, /回填，精简/);
    const rebuilt = textOf(await panel(r, "ThemesPanels.tsx", "AllThemesPanel", themesProp(lite), { themes: lite, mode: "replay", frame: { t: "10:30", rebuilt: true } }));
    assert.match(rebuilt, /回填，精简/);
  });
});

test("分时轴是整个交易时段（09:30–11:30、13:01–15:00，共 241 分钟）；日 K 的当日涨跌按回放那天和前一根收盘算", async () => {
  await withRenderer(async (r) => {
    const { SESSION_MINUTES, barPct } = await r.load(`${DIR}/ChartPanels.tsx`);
    assert.equal(SESSION_MINUTES.length, 241);
    assert.deepEqual([SESSION_MINUTES[0], SESSION_MINUTES[120], SESSION_MINUTES[121], SESSION_MINUTES.at(-1)], ["09:30", "11:30", "13:01", "15:00"]);
    const bars = [{ date: "2026-12-01", close: 10 }, { date: "2026-12-02", close: 11 }, { date: DAY, close: 9.9 }];
    assert.equal(barPct(bars, "2026-12-02"), 10);
    assert.equal(barPct(bars, DAY), -10);
    assert.equal(barPct(bars, "2026-12-01"), null, "没有前一根就不算，不写 0");
    assert.equal(barPct(bars, "2026-12-04"), null, "那天没有 K 线就不算");
  });
});

test("回放时综合排名跟着题材：只留帧里榜单中的成分股", async () => {
  await withRenderer(async (r) => {
    const lp = await r.load(`${DIR}/LinkedPanels.tsx`);
    const row = (code: string) => ({ code, name: code, pct: 1, price: 1, amount_yuan: 1 });
    const list = { gainers: [row("a"), row("b")], losers: [row("c")], amount: [row("a"), row("c")], speed: null };
    const board = { view: { ranks: { data: { boards: { all: list } } } } };
    const out = lp.focusRanks(board, new Set(["a", "c"]));
    const b = out.view.ranks.data.boards.all;
    assert.deepEqual([b.gainers.map((x: { code: string }) => x.code), b.losers.map((x: { code: string }) => x.code), b.amount.map((x: { code: string }) => x.code), b.speed], [["a"], ["c"], ["a", "c"], null]);
  });
});

test("没选题材时先看哪个：按地区、政策圈的大名单涨停再多也排后面；成分股、分时是同一个", async () => {
  await withRenderer(async (r) => {
    const base = themesView();
    const view = { ...base, themes: { ...base.themes, data: { ...base.themes.data!, level2: [{ ...stat("gn9", "数字经济", 2, 15, -0.97, 5, "主线"), members: 382, wide: true }, ...base.themes.data!.level2] } } };
    const { hottestThemes } = await r.load(`${DIR}/panelBits.tsx`);
    assert.deepEqual(hottestThemes(view).map((x: { name: string }) => x.name), ["人形机器人", "光模块", "白酒", "数字经济"]);
    assert.deepEqual(hottestThemes(null), []);
    const go = async (file: string, name: string) => textOf(await panel(r, file, name, { themes: { view, error: null } }, { themes: view }));
    assert.match(await go("ThemesPanels.tsx", "MembersPanel"), /在取「人形机器人」的成分股/);
    assert.match(await go("ChartPanels.tsx", "MinutePanel"), /人形机器人\s*题材.*没选题材，默认看最热的/);
  });
});

test("题材全览：还没有自选题材时先排涨停最多的二级题材，标「涨停最多」", async () => {
  await withRenderer(async (r) => {
    const t = textOf(await panel(r, "ThemesPanels.tsx", "ThemeOverviewPanel", themesProp()));
    assert.match(t, /并排 2 个 · 还没有自选题材，先排涨停最多的/, "夹具里两个二级题材都排上");
  });
});

test("联动提示：题材涨停、风向标按题材跟随时写明哪几栏排到最前", async () => {
  await withRenderer(async (r) => {
    const focus = { active: true, kind: "theme", label: "光模块", pending: false, reason: null, clear: () => {} };
    const t = textOf(await panel(r, "panelBits.tsx", "LinkFocusBar", { focus, what: "题材涨停", pin: true },
      { link: { group: 1, selection: { stock: null, theme: "光模块", last: "theme" } } }));
    assert.match(t, /联动 1/);
    assert.match(t, /题材涨停里含「光模块」成分股的栏排到最前/);
    // 选中的是并进一条线的写法：盯盘那一栏叫「机器人」，照样对得上
    const { pinColumns } = await r.load("/src/verticals/finance/shortline/watch/LinkedPanels.tsx");
    const cols = [{ tag: "光纤", stocks: [] }, { tag: "机器人", parts: [{ tag: "机器人", count: 4 }, { tag: "人形机器人", count: 1 }], stocks: [] }];
    const first = (theme: string) => pinColumns(cols, { active: true, kind: "theme", theme, codes: null })[0].tag;
    assert.deepEqual([first("人形机器人"), first("机器人"), first("稀土")], ["机器人", "机器人", "光纤"]);
  });
});

test("实时连板天梯：纵轴矮时少写刻度字，0% 和 ±10% 一直在", async () => {
  await withRenderer(async (r) => {
    const { ladderTickLabels, LADDER_TICKS } = await r.load("/src/verticals/finance/shortline/liveLadder.ts");
    assert.deepEqual(ladderTickLabels(400), LADDER_TICKS);
    assert.deepEqual(ladderTickLabels(110), [10, 4, 0, -4, -10]);
    assert.deepEqual(ladderTickLabels(60), [10, 0, -10]);
  });
});

test("题材分时 / 题材日 K：只跟联动选中的题材，联动里选的个股不画（个股走势在个股抽屉里）", async () => {
  await withRenderer(async (r) => {
    const stockOnly = { link: { group: 1, selection: { stock: { code: "300308", name: "中际旭创" }, theme: null, last: "stock" } } };
    for (const name of ["MinutePanel", "KlinePanel"]) {
      const t = textOf(await panel(r, "ChartPanels.tsx", name, themesProp(), stockOnly));
      assert.match(t, name === "MinutePanel" ? /题材分时/ : /题材日 K/);
      assert.match(t, /人形机器人/, "没选题材时画涨停最多的题材");
      assert.doesNotMatch(t, /中际旭创|300308/);
      assert.doesNotMatch(t, /六位代码/);
    }
    const picked = textOf(await panel(r, "ChartPanels.tsx", "MinutePanel", themesProp(), { link: { group: 1, selection: { stock: { code: "300308", name: "中际旭创" }, theme: "光模块", last: "stock" } } }));
    assert.match(picked, /光模块/);
    assert.match(picked, /联动 1/);
  });
});
