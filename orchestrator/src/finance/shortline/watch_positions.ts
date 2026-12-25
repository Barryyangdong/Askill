/**
 * 盯盘 · 持仓管理读数：每只持仓的题材环境、健康分、状态标签，和总仓位汇总。
 *
 * 🔴 **只在本机算、只给页面本人看。** 这个视图读的是持仓、成本和股数（台账里对助手隐藏的那几种记录），所以：
 * - 不登记成任何 AI 工具、不进 MCP、不进聊天上下文，不进回放帧、共用快照；视图本身不存；返回里带 `local_only: true`，页面不得把它放进给 AI 的上下文。
 * - 持仓状态变化的事件和上一轮的状态标签存在使用者自己的不外传文档里（watch_events.ts 的 `watch-personal`，按天一份），事件带 `personal: true`。
 * - 测试 `shortline_watch_positions.test.ts` 守着：助手工具、MCP、对话相关的源码里不出现这个模块和这个视图名。
 *
 * 口径：
 * - 所属题材：这只票所在的二级题材里，等级最高的那个（并列取涨停家数多的、再取加权涨幅高的）；没有二级题材时用一级。
 * - 健康分与状态标签：open_gate.ts 的 healthRead（公式写在那个文件头），标签只陈述事实。
 * - 汇总：持仓市值合计 = Σ 股数 × 现价；当日盈亏 = Σ 股数 ×（现价 − 昨收）；每只的占比是占持仓市值合计的比例（没有账户总资产，所以不是占总资产的仓位）。
 */
import { ledgerSnapshot, ServiceError, type ServiceContext } from "../../service.ts";
import { MY_STOCK_KINDS } from "../holdings.ts";
import { roundTo } from "./history.ts";
import { healthRead, type HealthRead } from "./open_gate.ts";
import { limitStateOf, mainThemeOf, symbolOf, vwapOf } from "./theme_calc.ts";
import { watchConfig, type WatchConfig } from "./watch_config.ts";
import { updatePersonal, type WatchEvent } from "./watch_events.ts";
import { shortlineWatchThemes, themesSnapshot, type ThemesDeps, type ThemesLookup } from "./watch_themes.ts";
import { marketDrivenElsewhere } from "./monitor_state.ts";
import { myStocks, pnlPct } from "./watch.ts";
import { dateFormat } from "../../intl_cache.ts";

export interface PositionTheme { code: string; name: string; level: number; grade: number; grade_label: string; pct: number | null; limit_up: number; limit_down: number }
export interface PositionRow {
  code: string; name: string; price: number | null; pct: number | null; pnl_pct: number | null;
  market_value_yuan: number | null; day_pnl_yuan: number | null;
  /** 占持仓市值合计的比例 % */
  weight_pct: number | null;
  theme: PositionTheme | null; other_themes: string[];
  health: HealthRead;
}
export interface PositionsView {
  local_only: true; privacy: string;
  quote_day: string | null; as_of: string | null;
  rows: PositionRow[];
  summary: { count: number; priced: number; market_value_yuan: number | null; day_pnl_yuan: number | null; day_pnl_pct: number | null; avg_health: number | null;
    by_theme: { code: string; name: string; weight_pct: number; count: number }[] } | null;
  reason: string | null; notes: string[];
}
export const POSITIONS_PRIVACY = "持仓、成本、市值只为你本人计算和显示，只存在你自己的数据里，不发给任何 AI、不进回放";

/** 测试用（上一轮的状态标签存在各自的数据目录里，测试清目录即可） */
export function resetWatchPositions(): void { /* 没有进程内状态 */ }

/**
 * `cfg`:这一次用的盯盘规则(调用方已经取过就传进来);不给就读一次。
 * `lookup`:报价和题材读数从哪儿查,不给 = 本进程最近一次算好的;只读快照的进程传按共用快照拼好的(null = 还没有)。
 * 持仓、成本、股数只在这里和本人的台账一起算,不进任何快照。
 */
export async function positionsRead(ctx: ServiceContext, now: Date = new Date(), cfgIn?: WatchConfig, lookup?: ThemesLookup | null): Promise<PositionsView> {
  const base = { local_only: true as const, privacy: POSITIONS_PRIVACY };
  const none = (reason: string, quoteDay: string | null = null): PositionsView => ({ ...base, quote_day: quoteDay, as_of: null, rows: [], summary: null, reason, notes: [] });
  let mine: ReturnType<typeof myStocks>;
  try { const snap = await ledgerSnapshot(ctx, MY_STOCK_KINDS); mine = myStocks(snap.records, snap.issues); } catch { return none("持仓没读出来（台账有问题，去「我的股票」看看）"); }
  if (!mine.holdings.length) return none("没有持仓");
  const snap = lookup === undefined ? themesSnapshot(ctx) : lookup;
  if (!snap) return none("还没有今天的题材读数（全市场扫描和题材名单都要先有）");
  const cfg = cfgIn ?? await watchConfig(ctx);
  const rows: PositionRow[] = mine.holdings.map((h) => {
    const sym = symbolOf(h.code) ?? "";
    const q = snap.qmap.get(sym) ?? null, cost = mine.costs.get(h.code);
    const { main, others } = mainThemeOf(snap.ofStock.get(sym) ?? [], snap.byCode);
    const theme: PositionTheme | null = main ? { code: main.code, name: main.name, level: main.level, grade: main.grade, grade_label: main.grade_label, pct: main.pct, limit_up: main.limit_up, limit_down: main.limit_down } : null;
    const shares = cost && cost.shares > 0 ? cost.shares : null;
    return {
      code: h.code, name: q?.name || h.name, price: q?.price ?? null, pct: q && q.pct !== null ? roundTo(q.pct, 2) : null, pnl_pct: pnlPct(q?.price ?? null, cost),
      market_value_yuan: q?.price && shares ? Math.round(q.price * shares * 100) / 100 : null,
      day_pnl_yuan: q?.price && shares && q.last_close ? Math.round((q.price - q.last_close) * shares * 100) / 100 : null,
      weight_pct: null, theme, other_themes: others.slice(0, 6).map((s) => s.name),
      health: healthRead({ pct: q?.pct ?? null, price: q?.price ?? null, open: q?.open ?? null, vwap: q ? vwapOf(q) : null, limit: q ? limitStateOf(q) : null, theme }, cfg.health),
    };
  });
  const valued = rows.filter((r) => r.market_value_yuan !== null);
  const total = valued.reduce((n, r) => n + r.market_value_yuan!, 0);
  for (const r of valued) r.weight_pct = total > 0 ? roundTo((r.market_value_yuan! / total) * 100, 2) : null;
  const dayPnl = rows.filter((r) => r.day_pnl_yuan !== null);
  const pnl = dayPnl.reduce((n, r) => n + r.day_pnl_yuan!, 0);
  const scored = rows.filter((r) => r.health.score !== null);
  const themes = new Map<string, { code: string; name: string; value: number; count: number }>();
  for (const r of valued) if (r.theme) { const t = themes.get(r.theme.code) ?? { code: r.theme.code, name: r.theme.name, value: 0, count: 0 }; t.value += r.market_value_yuan!; t.count++; themes.set(r.theme.code, t); }

  // 状态标签有了新的一条 → 记一条持仓事件（当天第一轮只记下状态）。和上一轮比、记事件、存这一轮在同一次原子读-改-写里
  // 只有家数变了的标签（「所属题材今日涨停 3 只」→「4 只」）不算新的一条：按去掉数字后的文字比
  const keyOf = (t: string) => t.replace(/\d+/g, "#");
  const cur: Record<string, string[]> = Object.fromEntries(rows.map((r) => [r.code, [...new Set(r.health.tags.map(keyOf))]]));
  const hms = dateFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(now);
  try {
    await updatePersonal(ctx.dataRoot, snap.day, (doc) => {
      const before = doc.tags;
      const events: WatchEvent[] = !before ? [] : rows.flatMap((r) => r.health.tags.filter((t) => Array.isArray(before[r.code]) && !before[r.code].includes(keyOf(t)) && t !== "没有今日报价")
        .map((t) => ({ id: `position|${r.code}|${t}|${hms.slice(0, 5)}`, ts: hms, at: now.toISOString(), kind: "position" as const, title: "持仓状态变化", msg: `持仓 ${r.name}：${t}`, code: r.code, personal: true })));
      return { events, tags: cur };
    });
  } catch { /* 没记下：下一轮照常比 */ }

  return {
    ...base, quote_day: snap.day, as_of: snap.scanned_at, rows: rows.sort((a, b) => (b.weight_pct ?? -1) - (a.weight_pct ?? -1) || a.code.localeCompare(b.code)),
    summary: {
      count: rows.length, priced: rows.filter((r) => r.price !== null).length, market_value_yuan: valued.length ? Math.round(total * 100) / 100 : null,
      day_pnl_yuan: dayPnl.length ? Math.round(pnl * 100) / 100 : null, day_pnl_pct: dayPnl.length && total - pnl > 0 ? roundTo((pnl / (total - pnl)) * 100, 2) : null,
      avg_health: scored.length ? roundTo(scored.reduce((n, r) => n + r.health.score!, 0) / scored.length, 1) : null,
      by_theme: [...themes.values()].map((t) => ({ code: t.code, name: t.name, weight_pct: total > 0 ? roundTo((t.value / total) * 100, 2) : 0, count: t.count })).sort((a, b) => b.weight_pct - a.weight_pct),
    },
    reason: null,
    notes: ["占比是占持仓市值合计的比例；这里没有账户总资产，所以不是占总资产的仓位", "健康分和状态标签按固定公式由读数算出，只陈述事实，不是操作建议",
      ...(valued.length < rows.length ? [`${rows.length - valued.length} 只没有今日报价或股数，没算进市值`] : []), ...snap.notes],
  };
}

/**
 * GET：只读手上的；POST {action:"poll"}：先带动一轮题材读数（不等取数），再算。
 * 给了 `deps.lookup`(只读快照的进程,见 ThemesDeps.lookup):直接按它算,不在本进程算题材读数。
 */
export async function shortlineWatchPositions(ctx: ServiceContext, deps: Pick<ThemesDeps, "cfg" | "lookup"> = {}): Promise<PositionsView> { return positionsRead(ctx, new Date(), deps.cfg, deps.lookup); }
export async function shortlineWatchPositionsAct(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, deps: ThemesDeps = {}): Promise<PositionsView> {
  if (body.action !== "poll") throw new ServiceError("bad_request", "action 只能是 poll");
  const cfg = deps.cfg ?? await watchConfig(ctx);
  // 单进程形态:先带动一轮题材读数(全市场读数由别的进程推着时只用手上的算一遍,不在本进程取数);
  // 只读快照的进程(双进程形态的本机 API)给了 lookup,直接按后台发布的共用读数算,不在本进程算全市场
  if (deps.lookup === undefined) await shortlineWatchThemes(ctx, !marketDrivenElsewhere(ctx.dataRoot), { parts: ["themes"] }, signal, { ...deps, cfg });
  return positionsRead(ctx, (deps.clock ?? (() => new Date()))(), cfg, deps.lookup);
}
