// 任务中心「数据源」一节：把后端概览当 props 交给展示组件，断言用户看得到的内容。
import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import type { SourceOverview } from "../../orchestrator/src/finance/contract/sources.ts";

const AT = "2026-12-15T01:36:00.000Z";   // 北京 09:36
const overview = (patch: Partial<SourceOverview> = {}): SourceOverview => ({
  generated_at: AT, day: "2026-12-15",
  today: [
    { source: "tencent", iface: "quotes", label: "腾讯 · 全市场报价", ok: 120, broken: 3, incomplete: 0, not_available: 0, bad_params: 0 },
    { source: "eastmoney", iface: "", label: "东财", ok: 40, broken: 0, incomplete: 2, not_available: 5, bad_params: 1 },
  ],
  alarms: [],
  fallbacks: [{
    source: "tencent", source_label: "腾讯", iface: "quotes", iface_label: "全市场报价", fault: "broken", reason: "拒绝访问（HTTP 502）",
    at: "2026-12-15T01:30:00.000Z", cool_until: "2026-12-15T01:35:00.000Z", fallback_to: "em_push2", fallback_label: "东财 push2",
    text: "腾讯 · 全市场报价：不可用，拒绝访问（HTTP 502）；09:30 起冷却到 09:35；已改用东财 push2",
  }],
  drills: [],
  self_check: {
    checks: [
      { id: "search_known_name", label: "搜「寒武纪」能找到 688256", ok: true, at: AT, detail: "找到 688256 寒武纪（东财搜索联想）", expected: "688256", got: "688256", trigger: "schedule", slot: "09:35" },
      { id: "daily_kline_latest", label: "600519 日 K 最新一根是该有的那天", ok: false, at: AT, detail: "最新一根是 2026-12-12，应该是 2026-12-15", expected: "2026-12-15", got: "2026-12-12", trigger: "schedule", slot: "09:35" },
      { id: "limit_tiers_prev_day", label: "上一交易日的涨停分档没有缺口", ok: null, at: null, detail: "还没跑过", expected: null, got: null, trigger: null, slot: null },
    ],
    failing: [],
    alarm: false, last_run_at: AT, slots: ["09:20", "09:35", "13:05", "15:10", "17:30"],
  },
  endpoints: [{
    endpoint: "cn_market_quotes", requests: 50, success: 40, failed: 6, cached: 4, broken: 5, incomplete: 1, not_available: 0, bad_params: 0, drill: 2,
    consecutive_failures: 2, success_rate: 40 / 46, p50_ms: 300, p95_ms: 900, latency_samples: 46, last_ms: 280, last_at: AT,
  }],
  ...patch,
});
const withFailing = (o: SourceOverview): SourceOverview => ({ ...o, self_check: { ...o.self_check, failing: o.self_check.checks.filter((c) => c.ok === false), alarm: true } });
const props = { failed: false, busy: false, runError: "", onRun: () => {} };

test("数据源：自检没通过的醒目标出（写明哪项、取到了什么）；今天各来源按原因分开；正在用的候补写明改用了谁、冷却到几点", async () => {
  await withRenderer(async (r) => {
    const { SourcePanelView } = await r.load("/src/verticals/finance/components/SourcePanel.tsx");
    const html = r.html(SourcePanelView, { ...props, data: withFailing(overview()) });
    const text = textOf(html);
    assert.match(text, /数据源 1 项自检没通过/);
    assert.match(html, /role="alert"[^>]*>[\s\S]*自检没通过[\s\S]*600519 日 K 最新一根是该有的那天：最新一根是 2026-12-12，应该是 2026-12-15/);
    assert.match(text, /✓ 通过 搜「寒武纪」能找到 688256 ?：找到 688256 寒武纪（东财搜索联想） 12-15 09:36 · 定时 09:35/);
    assert.match(text, /— 上一交易日的涨停分档没有缺口 ?：还没跑过/);
    assert.match(text, /交易日 09:20 \/ 09:35 \/ 13:05 \/ 15:10 \/ 17:30 自动跑/);
    assert.match(text, /腾讯 · 全市场报价：不可用，拒绝访问（HTTP 502）；09:30 起冷却到 09:35；已改用东财 push2/);
    assert.match(text, /来源 取到 坏了 内容不全 还没有 参数不对 腾讯 · 全市场报价 120 3 0 0 0 东财 40 0 2 5 1/);
    assert.match(text, /按端点累计 · 1 项最近失败/);
    assert.match(text, /cn_market_quotes 40 \/ 6 5 1 0 0 2 4 87\.0% 300 \/ 900 ms n=46/);
    assert.match(text, /立即自检/);
  });
});

test("数据源：一切正常时写明没有故障；演练中写明哪家关到几点；还没读到时不冒充「没有故障」；没读到时说明原因", async () => {
  await withRenderer(async (r) => {
    const { SourcePanelView } = await r.load("/src/verticals/finance/components/SourcePanel.tsx");
    const calm = overview({ today: [{ source: "tencent", iface: "quotes", label: "腾讯 · 全市场报价", ok: 10, broken: 0, incomplete: 0, not_available: 0, bad_params: 0 }], fallbacks: [] });
    calm.self_check.checks = calm.self_check.checks.map((c) => ({ ...c, ok: true }));
    let text = textOf(r.html(SourcePanelView, { ...props, data: calm }));
    assert.match(text, /数据源 今天没有故障/);
    assert.match(text, /今天没有来源接口出过故障/);
    assert.doesNotMatch(text, /自检没通过/);

    const drill = overview({ drills: [{ source: "tencent", label: "腾讯", until: "2026-12-15T02:30:00.000Z", left_ms: 54 * 60_000, text: "演练中：腾讯已临时关掉（到 10:30）" }] });
    text = textOf(r.html(SourcePanelView, { ...props, data: drill }));
    assert.match(text, /演练中：腾讯已临时关掉（到 10:30），还剩 54 分钟：这段时间腾讯的请求一律当连不上，看候补能不能顶上，到点自动恢复/);

    text = textOf(r.html(SourcePanelView, { ...props, data: null }));
    assert.match(text, /数据源 正在读取/);
    assert.doesNotMatch(text, /没有故障|还没有向来源取过数/);

    text = textOf(r.html(SourcePanelView, { ...props, data: null, failed: true }));
    assert.match(text, /数据源 读不到/);
    assert.match(text, /数据源读数暂未更新，30 秒后再取。/);

    text = textOf(r.html(SourcePanelView, { ...props, data: overview({ today: [] }), busy: true, runError: "自检没跑完，请稍后重试。" }));
    assert.match(text, /正在自检/);
    assert.match(text, /自检没跑完，请稍后重试。/);
    assert.match(text, /今天还没有向来源取过数/);
  });
});

test("数据源：盘中过了报警线的醒目标出，已经恢复的另起一行、不再报；和自检没通过同时出现时标题两样都写", async () => {
  await withRenderer(async (r) => {
    const { SourcePanelView } = await r.load("/src/verticals/finance/components/SourcePanel.tsx");
    const alarms: SourceOverview["alarms"] = [
      { kind: "broken", source: "eastmoney", iface: "", label: "东财", since: "09", hour: "09", active: true, text: "东财：09 点坏了 26 次，占 36%（报警线 30%）" },
      { kind: "cooldown", source: "em_push2ex", iface: "limit_pools", label: "东财涨停池接口 · 涨停 / 炸板 / 跌停池", since: "09", hour: "09", active: false, text: "东财涨停池接口 · 涨停 / 炸板 / 跌停池：09 点主用坏了 3 次、每次冷却 5 分钟（报警线一小时 3 次）" },
    ];
    let html = r.html(SourcePanelView, { ...props, data: overview({ alarms }) });
    assert.match(textOf(html), /数据源 1 个来源过了报警线/);
    assert.match(html, /role="alert"[^>]*>[\s\S]*数据源过了报警线[\s\S]*东财：09 点坏了 26 次，占 36%（报警线 30%）/);
    assert.match(textOf(html), /今天盘中过过报警线，现在不在线上：东财涨停池接口/);
    html = r.html(SourcePanelView, { ...props, data: withFailing(overview({ alarms })) });
    assert.match(textOf(html), /1 个来源过了报警线，1 项自检没通过/);
    html = r.html(SourcePanelView, { ...props, data: overview({ alarms: [alarms[1]!] }) });
    assert.doesNotMatch(textOf(html), /数据源过了报警线/);
  });
});
