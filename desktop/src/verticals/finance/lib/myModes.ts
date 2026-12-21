/**
 * 「我的」接上模式：我的票顶部那一行（我的模式今天的结论）、持仓按我的模式的卖法。
 *
 * 结论、卖法都由程序按规矩算出（后端 mode_views.ts、journal/mode_sell.ts），不经过模型。
 * 🔴 卖法里有成本算出的止损价，是个人数据：查询键在 `own` 下（只在内存），隐私模式遮价位，不登记 AI 页面上下文。
 */
import { queryOptions } from "@tanstack/react-query";
import { backend } from "./backend.ts";
import { queryKeys } from "./query/keys.ts";
import type { HomeView } from "../modes/types.ts";
export type { ModeSellItem, ModeSellView } from "../../../../../orchestrator/src/finance/journal/mode_check_contract.ts";

/** 这一行只用模式首屏的这几项；和模式首屏共用一次读取（modes/api.ts 的 modesHomeQuery，同一个查询键）。
 * today.for_day：这份计划对哪个交易日生效（后端新加的字段，没给时按「哪天收盘后记下」说） */
type Entry = HomeView["mine"][number];
type TodayLite = NonNullable<Entry["today"]> & { for_day?: string | null };
export type ModesHomeLite = { mine: (Omit<Entry, "today"> & { today: TodayLite | null })[] };
export const modeHoldingsQuery = queryOptions({
  queryKey: queryKeys.own.any("mode-holdings"),
  queryFn: ({ signal }) => backend.modeHoldings(signal),
  staleTime: 5 * 60_000,
  retry: false,
});

const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
/** 12-21（周一） */
const dayWeek = (d: string) => `${d.slice(5)}（${WEEK[new Date(`${d}T00:00:00Z`).getUTCDay()]}）`;

export interface ModeLine {
  /** 模式页地址；没有我的模式时去模式首屏 */
  to: string;
  /** 「我的模式」后面那一段：模式名 */
  name: string | null;
  text: string;
  /** 再有几个我的模式 */
  more: number;
}

/**
 * 我的票顶部那一行：结论照后端给的短结论原样写，前面带日期，不写「今天 / 明天」。
 * 有 for_day →「12-21（周一）的计划：休息」；没有 →「12-18 收盘后记下：休息」。
 */
export function modeLine(home: ModesHomeLite): ModeLine {
  const first = home.mine[0];
  if (!first) return { to: "/modes", name: null, text: "把你的做法定成模式", more: 0 };
  const to = `/modes?m=${encodeURIComponent(first.id)}`;
  const base = { to, name: first.name, more: home.mine.length - 1 };
  const t = first.today;
  if (!t) return { ...base, text: first.today_note ?? "还没有计划" };
  return { ...base, text: t.for_day ? `${dayWeek(t.for_day)}的计划：${t.text}` : `${t.day.slice(5)} 收盘后记下：${t.text}` };
}
