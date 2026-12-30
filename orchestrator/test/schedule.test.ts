import assert from "node:assert/strict";
import { test } from "node:test";

import "../src/finance/register_tasks.ts";
import { currentSchedule, validateSchedule } from "../src/notify.ts";
import { FINANCE_PAGE_QUERIES } from "../src/finance/page_queries.ts";
import { FINANCE_SCHEDULE, closeDigestMessage, gateFromCalendar, quoteCodeOf, symbolOfQuoteKey, watchMessage } from "../src/finance/schedule.ts";
import type { PageResult } from "../src/service.ts";

test("金融定时任务在 API 入口注册,形状合法", () => {
  assert.equal(currentSchedule(), FINANCE_SCHEDULE);
  validateSchedule(FINANCE_SCHEDULE);
  assert.equal(FINANCE_SCHEDULE.timeZone, "Asia/Shanghai");
  assert.deepEqual(FINANCE_SCHEDULE.jobs.map((j) => [j.id, j.at]), [["shortline_premarket", "09:05"], ["close_digest", "15:40"], ["watch_changes", "16:15"], ["verdict_due", "16:30"], ["tactics_prepanel", "16:45"], ["shortline_close_fetch", "17:05"], ["tactics_panel_update", "17:30"], ["tactics_mode_books", "17:45"], ["tactics_night_fill", "21:00"], ["tactics_nightly_heavy", "02:00"]]);
});

test("收盘后的时间表:16:05 的旁路数据回补撤掉;16:45 只取题材成分快照;21:00 夜间补齐跟着交易日走;02:00 夜间重算不看交易日、每天都看一眼", async () => {
  const job = (id: string) => FINANCE_SCHEDULE.jobs.find((j) => j.id === id);
  assert.equal(job("tactics_side_backfill"), undefined);
  const night = job("tactics_night_fill")!, heavy = job("tactics_nightly_heavy")!;
  assert.deepEqual([night.at, night.everyDay === true, night.defaultEnabled], ["21:00", false, true]);
  assert.deepEqual([heavy.at, heavy.everyDay, heavy.defaultEnabled], ["02:00", true, true]);
  // 只有夜间重算不看门:其余照旧只在交易日跑
  assert.deepEqual(FINANCE_SCHEDULE.jobs.filter((j) => j.everyDay).map((j) => j.id), ["tactics_nightly_heavy"]);
  // 收盘后 15:00–18:30 的高峰里不再有回补这类重活:战法只剩只联网的快照、面板更新(增量)和模式账本
  assert.deepEqual(FINANCE_SCHEDULE.jobs.filter((j) => j.at >= "15:00" && j.at < "18:30").map((j) => j.id),
    ["close_digest", "watch_changes", "verdict_due", "tactics_prepanel", "shortline_close_fetch", "tactics_panel_update", "tactics_mode_books"]);
  const pre = job("tactics_prepanel")!, panel = job("tactics_panel_update")!;
  assert.deepEqual([pre.at, pre.everyDay === true, pre.defaultEnabled, pre.timeoutMs], ["16:45", false, true, undefined]);
  // 面板更新要先等快照重取完再补面板:时限放宽,和战法模块里的预算一致
  const { PANEL_JOB_LIMIT_MS, tacticsLimits } = await import("../src/finance/tactics.ts");
  assert.equal(panel.timeoutMs, PANEL_JOB_LIMIT_MS);
  assert.ok(tacticsLimits.preWaitMs < PANEL_JOB_LIMIT_MS - 5 * 60_000, "等完快照还给面板留够时间");
  assert.ok(tacticsLimits.postWaitMs < PANEL_JOB_LIMIT_MS - 5 * 60_000, "等当天的龙虎榜、分钟线补完,也不超过任务的时限");
  // 说明文字按新做法写
  assert.match(pre.description, /交易日历.*题材成分.*今天名下.*只联网取数,不派生面板、不起重活/);
  assert.match(panel.description, /16:45 取好的今天题材成分快照\(没取成就先再取一次、等它取完\).*只算增量.*口径升级,今晚 21:00 整条重算后补上今天/);
  assert.match(night.description, /口径升级了先把面板整条重算.*龙虎榜.*分钟线.*面板.*列式文件.*排队/);
  assert.match(heavy.description, /不看是不是交易日.*股本每 7 天一轮全量.*21:00 没做成的整条重算.*列式文件.*清掉.*排队.*09:00 到 20:30/);
  for (const j of FINANCE_SCHEDULE.jobs) assert.doesNotMatch(j.description, /16:05|旁路数据回补之后/, j.id);
  assert.match(FINANCE_SCHEDULE.gateNote, /02:00/);
});

test("门判定:交易日开、休市关、日历取不到算说不准(不当成开市)", () => {
  const facts = (trading: boolean) => ({ last_trading_day: "2026-10-08", previous_trading_day: "2026-09-30", is_today_trading_day: trading, session_phase: "unknown" as const });
  assert.deepEqual(gateFromCalendar(facts(true)), { status: "open" });
  assert.deepEqual(gateFromCalendar(facts(false)), { status: "closed", reason: "今天 A 股休市" });
  assert.deepEqual(gateFromCalendar(null), { status: "unavailable", reason: "拿不到 A 股交易日历" });
});

test("周末不联网直接不跑", async () => {
  const sat = new Date("2026-10-10T08:00:00Z");   // 北京时间周六 16:00
  const g = await FINANCE_SCHEDULE.gate({ ctx: { repoRoot: "/nonexistent", dataRoot: "/nonexistent", python: "false", node: process.execPath }, day: "2026-10-10", now: sat, signal: new AbortController().signal });
  assert.deepEqual(g, { status: "closed", reason: "周末休市" });
});

const ev = (field: string, value: unknown, extra: Record<string, unknown> = {}) => ({ field, value, period: "2026-10-08", ...extra });

function reviewPage(over: Partial<Record<string, { status: string; envelope?: unknown }>> = {}, context: Record<string, unknown> = { review_date: "2026-10-08", review_reason: "今天已收盘,显示今天" }): PageResult {
  const blocks: Record<string, { status: string; envelope?: unknown }> = {
    sentiment: { status: "ok", envelope: { evidence: [ev("limit_up_count", 43), ev("break_board_count", 12), ev("limit_down_count", 5)] } },
    zt_pool: { status: "ok", envelope: { evidence: [
      ev("pool_limit_days", 3, { record_key: "002058", note: "002058 紫竹高科 电池 3天3板 首封 09:25:00" }),
      ev("pool_limit_days", 1, { record_key: "600000", note: "600000 某银行 银行 首板" }),
    ] } },
    board_flow: { status: "ok", envelope: { evidence: [
      ev("board_main_net_today", 1.23e9, { record_key: "BK1", note: "半导体 排名 1" }),
      ev("board_main_net_today", 4.5e8, { record_key: "BK2", note: "电池 排名 2" }),
      ev("board_main_net_today", -8.1e8, { record_key: "BK3", note: "银行 排名 496" }),
    ] } },
    dragon: { status: "ok", envelope: { evidence: [
      ev("dragon_tiger_market_net_buy", 1, { record_key: "002384|日跌幅偏离值达到7%" }),
      ev("dragon_tiger_market_change_pct", -10, { record_key: "002384|日跌幅偏离值达到7%" }),
      ev("dragon_tiger_market_net_buy", 2, { record_key: "002384|连续三个交易日" }),
      ev("dragon_tiger_market_net_buy", 3, { record_key: "300308|日涨幅偏离值达到7%" }),
    ] } },
    ...over,
  };
  return { query: "review", title: "每日复盘", intent: "", context, oldest_fetched_at: null, mixed_ages: false,
    blocks: Object.entries(blocks).map(([id, b]) => ({ id, title: id, status: b!.status as never, ...(b!.envelope ? { envelope: b!.envelope as Record<string, unknown> } : {}) })) };
}

const indices = { evidence: [
  ev("change_pct", -0.79, { record_key: "sh000001", note: "上证指数(sh000001)" }),
  ev("change_pct", 1.2, { record_key: "sz399006", note: "创业板指(sz399006)" }),
  ev("change_pct", 0.5, { record_key: "usIXIC", note: "纳斯达克(usIXIC)", period: "2026-10-07" }),
] };

test("收盘摘要:只列事实,上榜按只数去重,美股指数不混进 A 股行", () => {
  const m = closeDigestMessage(reviewPage(), indices, "2026-10-08");
  assert.equal(m.title, "收盘摘要 2026-10-08");
  assert.equal(m.dedupeKey, "close_digest:2026-10-08");
  assert.equal(m.link, "/shortline?date=2026-10-08&reminder=close");
  assert.deepEqual(m.lines, [
    "复盘日 2026-10-08(今天已收盘,显示今天)",
    "指数 上证指数 -0.79% · 创业板指 +1.20%",
    "涨停 43 · 炸板 12 · 跌停 5",
    "最高连板 3 板(紫竹高科)",
    "主力净流入前三 半导体 +12.3 亿、电池 +4.5 亿",
    "主力净流出前三 银行 -8.1 亿",
    "龙虎榜 上榜 2 只",
  ]);
  assert.doesNotMatch(m.lines.join("\n"), /建议|关注|买|卖|看好|评分/);
});

test("收盘摘要:申万一级日榜出来以后再运行,用的是它的净额;东财那份只要一级行业,前三名不会是同一个行业的三层", () => {
  const sw = { status: "ok", envelope: { evidence: [["通信", 18.4e8], ["电力设备", 14.1e8], ["建筑材料", 3.1e8], ["计算机", -30.4e8], ["电子", -38e8]]
    .map(([note, v], i) => ev("board_net_sw_close", v, { record_key: `sw|${i}`, note })) } };
  const m = closeDigestMessage(reviewPage({ board_flow: sw }), indices, "2026-10-08");
  assert.ok(m.lines.includes("主力净流入前三 通信 +18.4 亿、电力设备 +14.1 亿、建筑材料 +3.1 亿"), m.lines.join("\n"));
  assert.ok(m.lines.includes("主力净流出前三 电子 -38.0 亿、计算机 -30.4 亿"), m.lines.join("\n"));
  const block = FINANCE_PAGE_QUERIES.review!.blocks.find((b) => b.id === "board_flow")!;
  assert.deepEqual([block.endpoint, block.fallback!.endpoint, block.fallback!.args], ["cn_review_industry_close", "em_board_fund_flow", { board_type: "industry1", period: "today", top_n: 50 }]);
});

test("收盘摘要:块没取到如实写「没取到」,不写成 0", () => {
  const m = closeDigestMessage(reviewPage({ sentiment: { status: "missing" }, board_flow: { status: "failed" }, dragon: { status: "missing" } }), undefined, "2026-10-08");
  assert.ok(m.lines.includes("指数:没取到"));
  assert.ok(m.lines.includes("涨停 / 跌停:没取到"));
  assert.ok(m.lines.includes("板块资金流:没取到"));
  assert.ok(m.lines.includes("龙虎榜:没取到"));
  assert.doesNotMatch(m.lines.join("\n"), /涨停 0|上榜 0/);
  // 取到了但还是空表(收盘后还没公布):不写「上榜 0 只」
  const empty = closeDigestMessage(reviewPage({ dragon: { status: "partial", envelope: { evidence: [] } } }), indices, "2026-10-08");
  assert.ok(empty.lines.includes("龙虎榜:还没有数据(可能还没公布)"), empty.lines.join("\n"));
});

test("收盘摘要:上交所还没公布时只报已公布的只数,写明哪边还没出", () => {
  const half = closeDigestMessage(reviewPage({ dragon: { status: "partial", envelope: {
    evidence: [ev("dragon_tiger_market_net_buy", 3, { record_key: "300308|日涨幅偏离值达到7%" }), ev("dragon_tiger_market_stocks", 42)],
    missing: [{ field: "dragon_tiger_market_stocks", period: "2026-10-08", reason: "上交所龙虎榜还没公布" }],
  } } }), indices, "2026-10-08");
  assert.ok(half.lines.includes("龙虎榜 已公布的上榜 42 只(上交所龙虎榜还没公布,全天上榜数要等公布全)"), half.lines.join("\n"));
  assert.ok(!half.lines.some((l) => l === "龙虎榜 上榜 42 只"));
});

test("收盘摘要:复盘日不是今天时(盘中手动运行),标出资金流是今天的", () => {
  const m = closeDigestMessage(reviewPage({}, { review_date: "2026-09-30", review_reason: "今天还没收盘,显示上一个交易日" }), indices, "2026-10-08");
  assert.equal(m.title, "收盘摘要 2026-09-30");
  assert.ok(m.lines.some((l) => l.startsWith("主力净流入前三(今天的)")));
  assert.match(m.lines[1]!, /\(行情日 2026-10-08\)$/);
});

test("收盘摘要:东财不通、板块资金流换新浪时,用新浪净额并标口径(第四轮审计 B1)", () => {
  const sinaFlow = { status: "ok", envelope: { evidence: [
    ev("board_net_sina", 9.8e8, { record_key: "new_blhy", note: "玻璃行业 排名 1;领涨 某玻璃;新浪口径(流入 − 流出),不是东财主力净额" }),
    ev("board_inflow_sina", 3e9, { record_key: "new_blhy", note: "玻璃行业 排名 1;领涨 某玻璃;新浪口径(流入 − 流出),不是东财主力净额" }),
    ev("board_net_sina", -2.1e8, { record_key: "new_yh", note: "银行 排名 49;领涨 某银行;新浪口径(流入 − 流出),不是东财主力净额" }),
  ] } };
  const m = closeDigestMessage(reviewPage({ board_flow: sinaFlow }), indices, "2026-10-08");
  assert.ok(m.lines.includes("板块净流入前三(新浪口径) 玻璃行业 +9.8 亿"), m.lines.join("\n"));
  assert.ok(m.lines.includes("板块净流出前三(新浪口径) 银行 -2.1 亿"), m.lines.join("\n"));
  assert.ok(!m.lines.includes("板块资金流:没取到"));
  assert.doesNotMatch(m.lines.join("\n"), /主力净/);
});

test("代码换算:台账规范形 ↔ 腾讯批量行情", () => {
  assert.deepEqual(["600519", "00700.HK", "AAPL", "BRK.B"].map(quoteCodeOf), ["600519", "hk00700", "usAAPL", "usBRK.B"]);
  // 000 开头的带深市前缀:不带时 000016、000688、000905 这几只会被取成同号的沪市指数
  assert.deepEqual(["000016", "000688", "000001", "002594", "510300"].map(quoteCodeOf), ["sz000016", "sz000688", "sz000001", "002594", "510300"]);
  assert.deepEqual(["sz000016", "sz000001"].map(symbolOfQuoteKey), ["000016", "000001"]);
  assert.deepEqual(["sh600519", "600519", "hk00700", "hk700", "usAAPL", "usBRK.B"].map(symbolOfQuoteKey), ["600519", "600519", "00700.HK", "00700.HK", "AAPL", "BRK.B"]);
});

test("自选变化:按幅度排序,港美股标出不同的行情日,新公告与没取到的分开写", () => {
  const quotes = { evidence: [
    ev("change_pct", 1.1, { record_key: "sh600519", note: "贵州茅台(sh600519)" }),
    ev("change_pct", -4.2, { record_key: "hk00700", note: "腾讯控股(hk00700)" }),
    ev("change_pct", 0.3, { record_key: "usAAPL", note: "苹果(usAAPL)", period: "2026-10-07" }),
  ] };
  const m = watchMessage("2026-10-08",
    [{ symbol: "600519", name: "贵州茅台" }, { symbol: "00700.HK", name: "" }, { symbol: "AAPL", name: "苹果" }, { symbol: "300308", name: "中际旭创" }],
    quotes, [{ symbol: "600519", key: "AN1", title: "贵州茅台:关于召开业绩说明会的公告", date: "2026-10-08" }], ["300308"], 0);
  assert.equal(m.dedupeKey, "watch_changes:2026-10-08");
  assert.deepEqual(m.lines, [
    "涨跌(按幅度排,括号里是不同于今天的行情日):",
    "腾讯控股 00700.HK -4.20%",
    "贵州茅台 600519 +1.10%",
    "苹果 AAPL +0.30%(2026-10-07)",
    "没取到行情:中际旭创 300308",
    "新公告 1 条:",
    "贵州茅台 600519 2026-10-08 关于召开业绩说明会的公告",
    "公告没取到:中际旭创 300308",
  ]);
});

test("自选变化:公告标题开头的公司名(半角或全角冒号)不重复写", () => {
  const m = watchMessage("2026-10-08", [{ symbol: "300308", name: "中际旭创" }], undefined,
    [{ symbol: "300308", key: "a", title: "中际旭创：关于股份回购结果的公告", date: "2026-10-08" }, { symbol: "300308", key: "b", title: "中际旭创:H股公告", date: "2026-10-08" }], [], 0);
  assert.ok(m.lines.includes("中际旭创 300308 2026-10-08 关于股份回购结果的公告"));
  assert.ok(m.lines.includes("中际旭创 300308 2026-10-08 H股公告"));
});

test("自选变化:没有新公告时只说查到了的那几只;全没取到不说「没有」;自选里没有 A 股另说", () => {
  const w = [{ symbol: "600519", name: "贵州茅台" }, { symbol: "300308", name: "中际旭创" }, { symbol: "AAPL", name: "苹果" }];
  const lines = (failed: string[], skipped = 0, watch = w) => watchMessage("2026-10-08", watch, undefined, [], failed, skipped).lines;
  assert.ok(lines([]).includes("已查的 2 只 A 股没有新公告(港股、美股不查公告)"));
  assert.ok(lines(["300308"]).includes("已查的 1 只 A 股没有新公告(港股、美股不查公告)"));
  const all = lines(["600519", "300308"]);
  assert.ok(!all.some((l) => /没有新公告/.test(l)), all.join("\n"));
  assert.ok(all.includes("公告没取到:贵州茅台 600519、中际旭创 300308"));
  assert.ok(lines([], 0, [{ symbol: "AAPL", name: "苹果" }]).includes("自选里没有 A 股,没查公告"));
  assert.ok(lines([], 0, w.slice(0, 2)).includes("已查的 2 只 A 股没有新公告"));
});
