/**
 * 收盘消息复盘:当天每个涨停题材配上它对应的快讯 —— 最早一条几点出、出来后多久题材首板。
 *
 * 🔴 配对全是程序做的:快讯打上了这个题材的标签,或者点名了这个题材里今天涨停的票,就算对应。
 *    配不上的题材写「未找到对应消息」,不编、不让模型补。只陈述先后,不说消息「导致」了涨停。
 * 窗口:上一个工作日 15:00 到当天 15:00(节假日前后窗口会短一些,只看存档里有的)。
 * 后台常备定稿前核对输入(shortline/day_inputs.ts):窗口里的快讯、当天涨停池与涨停原因、词表用的题材名单、全市场报价的名字都没变就不重算。
 */
import { ServiceError, type ServiceContext } from "../../service.ts";
import { dayValue, registerDayValue } from "../shortline/day_inputs.ts";
import { clockOf } from "../shortline/intraday.ts";
import { decorate, dictOf, marketOf, readArchive, type DeskItem } from "./desk.ts";
import type { FlashItem } from "./tag.ts";
import { minutesToSeal } from "./tag.ts";
import type { NewsReview, ThemePairing } from "../contract/news.ts";

export type { NewsReview, ThemePairing } from "../contract/news.ts";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
export function prevWeekday(day: string): string {
  let d = shift(day, -1);
  while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())) d = shift(d, -1);
  return d;
}

/**
 * 收评、早报、龙虎榜汇总这类盘面回顾:写的是已经发生的走势、一条里点名一串票,
 * 拿来配题材只会把「事后总结」当成「事前消息」。配对时不算它们,点名超过 3 只票的也不按个股配。
 */
export const RECAP = /收评|午评|早评|午间|收盘|复盘|早报|午报|晚报|盘前|盘后|龙虎榜|一览|汇总|半日|全天|集合竞价|涨停分析|涨停原因/;
const recap = (it: DeskItem) => RECAP.test(it.title);

export function pairThemes(items: DeskItem[], market: Awaited<ReturnType<typeof marketOf>>, day: string, minLimitUp = 1): ThemePairing[] {
  return market.hot.filter((h) => h.limit_up >= minLimitUp).map((h) => {
    const members = [...market.pool.values()].filter((s) => market.reasons.get(s.symbol)?.includes(h.name))
      .sort((a, b) => (a.first_seal ?? "99").localeCompare(b.first_seal ?? "99"));
    const codes = new Set(members.map((m) => m.symbol));
    const news = items
      .filter((it) => !recap(it))
      .map((it) => ({ it, via: it.themes.some((t) => t.name === h.name) ? "题材" as const : it.stocks.length <= 3 && it.stocks.some((s) => codes.has(s.code)) ? "个股" as const : null }))
      .filter((x): x is { it: DeskItem; via: "题材" | "个股" } => x.via !== null)
      .sort((a, b) => a.it.time.localeCompare(b.it.time));
    const firstSeal = members.find((m) => m.first_seal)?.first_seal ?? null;
    const earliest = news[0]?.it.time ?? null;
    return {
      name: h.name, limit_up: h.limit_up, first_seal: firstSeal,
      members: members.slice(0, 5).map((m) => ({ code: m.symbol, name: m.name, first_seal: m.first_seal ?? null })),
      news: news.slice(0, 5).map(({ it, via }) => ({ id: it.id, time: it.time, title: it.title, source: it.source, url: it.url, via })),
      earliest,
      lead_min: earliest && earliest.startsWith(day) ? minutesToSeal(earliest, firstSeal) : null,
    };
  });
}

const windowOf = (day: string) => ({ from: `${prevWeekday(day)} 15:00:00`, to: `${day} 15:00:00` });
/** 窗口里的快讯(存档里上一个工作日 15:00 到当天 15:00 的条目) */
function windowItems(ctx: Pick<ServiceContext, "dataRoot">, day: string): FlashItem[] {
  const { from, to } = windowOf(day);
  const raw = [];
  for (let d = prevWeekday(day); d <= day; d = shift(d, 1)) raw.push(...readArchive(ctx, d));
  return raw.filter((x) => x.time > from && x.time <= to);
}
registerDayValue("news_window", (ctx, a) => windowItems(ctx, String(a.day)));

export async function newsReview(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal): Promise<NewsReview> {
  const today = clockOf(new Date()).day;
  const day = query.date ?? today;
  if (!DAY.test(day) || day > today) throw new ServiceError("bad_query", "date 要写成 YYYY-MM-DD,且不能是未来的日子");
  const { from, to } = windowOf(day);
  const inWindow = dayValue<FlashItem[]>(ctx, "news_window", { day });
  const market = await marketOf(ctx, day, signal);
  const notes = [...market.notes];
  if (!inWindow.length) notes.push("这个窗口里没有快讯存档：只存工作台开着时取到的快讯，所以下面每个题材都配不上");
  const items = decorate(inWindow, dictOf(ctx, day, market), market);
  const themes = pairThemes(items, market, day);
  const coverage = inWindow.reduce<string | null>((m, x) => (!m || x.time < m ? x.time : m), null);
  if (coverage && coverage > `${prevWeekday(day)} 20:00:00`) notes.push(`存档从 ${coverage.slice(5, 16)} 起，更早的消息没存到`);
  return { day, window: { from, to }, coverage_from: coverage, themes, matched: themes.filter((t) => t.news.length).length, notes };
}

/**
 * 收盘消息复盘「齐了」(可以进数据仓):是给那一天的,而且没有任何缺口说明 ——
 * 涨停池、涨停原因都取到了,窗口里有快讯存档,存档从上一个工作日晚上 20:00 以前就开始了(整段窗口都存到了)。
 * 有缺口的(比如那晚电脑没开、快讯没存到)是尽力版:只有后台补数算出的才先存一阵,到期再看能不能补上。
 */
export function newsReviewComplete(result: unknown, query: Record<string, string>): boolean {
  const r = result as Partial<NewsReview> | null;
  return !!r && typeof r === "object" && r.day === query.date && Array.isArray(r.notes) && r.notes.length === 0 && Array.isArray(r.themes);
}
