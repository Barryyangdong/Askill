/**
 * 「数据源」概览:任务中心的「数据源」一节读它(视图 source_overview),网站版管理后台直接调 `sourceOverview`。
 * - 今天各来源的结果,按四类原因分开(Core 的按小时统计,source_health.ts);
 * - 盘中过了报警线的来源(source_alarm.ts);
 * - 此刻没取到的来源接口:哪个来源的哪个接口不行、为什么、冷却到几点、改用了谁(shortline/source_fallback.ts);
 * - 演练中临时关掉的来源(source_drill.ts);
 * - 已知答案自检每一项最近一次的结果,没通过的是告警(self_check.ts);
 * - 按端点的累计表(本机观测)。
 * 写动作:{ action: "self_check" } 立刻跑一轮自检,跑完回新的概览。
 */
import type { ServiceContext } from "../service.ts";
import { sourceHealth, sourceHourly } from "../source_health.ts";
import { registerView } from "../views.ts";
import type { SourceAlarmRow, SourceFallbackRow, SourceOverview, SourceTodayRow } from "./contract/sources.ts";
import { cachedCalendar } from "./shortline/calendar_cache.ts";
import { clockOf, isWeekend } from "./shortline/intraday.ts";
import { IFACE_LABEL, SOURCE_LABEL, describeRecord, humanReason, isIface, isSourceId, sourceRecords } from "./shortline/source_fallback.ts";
import { sourceAlarms } from "./source_alarm.ts";
import { activeDrills, drillText } from "./source_drill.ts";
import { runSelfChecks, selfCheckSummary } from "./self_check.ts";

/** 端点登记的来源编号 → 中文名(登记里是「eastmoney+calc」「calc(baostock)」这种写法,逐段换) */
const REGISTRY_LABEL: Record<string, string> = {
  eastmoney: "东财", tencent: "腾讯", sina: "新浪", sina_abstract: "新浪", sina_futures: "新浪期货", ths: "同花顺", iwencai: "同花顺问财",
  baostock: "证券宝", tdx: "通达信", mootdx: "通达信", calc: "本机计算", cninfo: "巨潮资讯", exchange: "交易所", sse: "上交所", szse: "深交所", bse: "北交所",
  csindex: "中证指数", baidu: "百度", cls: "财联社", wallstreetcn: "华尔街见闻", cctv: "央视", yahoo: "雅虎财经", sec: "美国证监会", finra: "FINRA",
  cboe: "芝加哥期权交易所", nasdaq: "纳斯达克", hkex: "港交所", fred: "美联储经济数据", "treasury.gov": "美国财政部", cftc: "美国商品期货交易委员会",
  chinabond: "中债", chinamoney: "外汇交易中心", "pbc.gov.cn": "人民银行", "stats.gov.cn": "国家统计局", sge: "上海黄金交易所", swsresearch: "申万宏源研究",
  "exa-mcp": "网页检索", techmeme: "Techmeme",
};
export function registryLabel(source: string): string {
  const parts = source.split(/[+()]/).map((p) => p.trim()).filter(Boolean);
  const names = [...new Set(parts.map((p) => REGISTRY_LABEL[p] ?? p))];
  return names.join(" + ") || source;
}

const faults = (r: { broken: number; incomplete: number }) => r.broken + r.incomplete;
const total = (r: SourceTodayRow) => r.ok + r.broken + r.incomplete + r.not_available + r.bad_params;

const rowLabel = (source: string, iface: string): string => iface === "" ? registryLabel(source)
  : `${isSourceId(source) ? SOURCE_LABEL[source] : source} · ${isIface(iface) ? IFACE_LABEL[iface] : iface}`;

/** 今天盘中过了报警线的来源;周末、日历写明不开市的日子为空(日历还没取到的工作日照看) */
export function sourceAlarmsToday(dataRoot: string, now = new Date()): SourceAlarmRow[] {
  const { day, hm } = clockOf(now);
  if (isWeekend(day) || cachedCalendar(dataRoot, day, hm)?.facts.is_today_trading_day === false) return [];
  return sourceAlarms(sourceHourly(dataRoot, { days: 1, now }), day, hm, rowLabel);
}

/** 今天各来源各类各几次(按北京时间的今天) */
export function sourcesToday(dataRoot: string, now = new Date()): SourceTodayRow[] {
  const day = clockOf(now).day;
  const by = new Map<string, SourceTodayRow>();
  for (const h of sourceHourly(dataRoot, { days: 1, now })) {
    if (!h.hour.startsWith(day)) continue;
    const key = `${h.source}|${h.iface}`;
    const label = rowLabel(h.source, h.iface);
    const row = by.get(key) ?? { source: h.source, iface: h.iface, label, ok: 0, broken: 0, incomplete: 0, not_available: 0, bad_params: 0 };
    row.ok += h.ok; row.broken += h.broken; row.incomplete += h.incomplete; row.not_available += h.not_available; row.bad_params += h.bad_params;
    by.set(key, row);
  }
  return [...by.values()].sort((a, b) => faults(b) - faults(a) || total(b) - total(a) || a.label.localeCompare(b.label, "zh"));
}

/** 此刻没取到的来源接口(今天的失败记录;冷却中的排前面) */
export function sourceFallbacks(dataRoot: string, now = new Date()): SourceFallbackRow[] {
  const nowMs = now.getTime();
  const day = clockOf(now).day;
  return sourceRecords(dataRoot, nowMs)
    .filter((r) => !r.ok && clockOf(new Date(r.at)).day === day)
    .map((r) => {
      const cool = r.cool_until && Date.parse(r.cool_until) > nowMs ? r.cool_until : null;
      return {
        source: r.source, source_label: SOURCE_LABEL[r.source], iface: r.iface, iface_label: IFACE_LABEL[r.iface],
        fault: r.fault ?? "broken", reason: humanReason(r.reason), at: r.at, cool_until: cool,
        fallback_to: r.fallback_to, fallback_label: r.fallback_to ? SOURCE_LABEL[r.fallback_to] : null, text: describeRecord(r, nowMs),
      };
    })
    .sort((a, b) => Number(!!b.cool_until) - Number(!!a.cool_until) || b.at.localeCompare(a.at));
}

export function sourceOverview(ctx: Pick<ServiceContext, "dataRoot">, now = new Date()): SourceOverview {
  const nowMs = now.getTime();
  return {
    generated_at: now.toISOString(),
    day: clockOf(now).day,
    today: sourcesToday(ctx.dataRoot, now),
    alarms: sourceAlarmsToday(ctx.dataRoot, now),
    fallbacks: sourceFallbacks(ctx.dataRoot, now),
    drills: activeDrills(ctx.dataRoot, nowMs).map((d) => ({ ...d, text: drillText(d) })),
    self_check: selfCheckSummary(ctx.dataRoot, now),
    endpoints: sourceHealth(ctx.dataRoot).map((r) => ({
      endpoint: r.endpoint, requests: r.requests, success: r.success, failed: r.failed, cached: r.cached,
      broken: r.broken, incomplete: r.incomplete, not_available: r.not_available, bad_params: r.bad_params, drill: r.drill,
      consecutive_failures: r.consecutive_failures, success_rate: r.success_rate, p50_ms: r.p50_ms, p95_ms: r.p95_ms,
      latency_samples: r.latency_samples, last_ms: r.last_ms, last_at: r.last_at,
    })),
  };
}

registerView({
  id: "source_overview", label: "数据源概览",
  run: async (ctx) => sourceOverview(ctx),
  act: async (ctx, body, signal) => {
    if (body.action !== "self_check") throw new Error("不支持的操作");
    await runSelfChecks(ctx, { trigger: "manual", signal });
    return sourceOverview(ctx);
  },
});
