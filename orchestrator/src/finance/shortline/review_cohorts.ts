/**
 * 复盘观察组:在某个交易日收盘后把一组票(某题材、某一板梯队或自建名单)的原名单固定下来,
 * 下一个交易日按代码逐只核对续板、掉队和盘中三个时点的涨跌幅。
 *
 * - 原名单取自那天定稿的连板天梯(`cn_shortline_board_ladder`,settled=true);写入后不可替换。
 * - 题材分组用定稿题材树(`cn_shortline_themes`)和天梯里每只票的涨停原因串;只放公开的代码、名字、连板数。
 * - 题材线(几个涨停原因标签并成的一条线)也能固定:页面给线名和它的标签,名单由服务端从定稿天梯里认。
 * - 个人写的观察理由和自建分组存在本机数据目录 `shortline/cohorts/<日期>.json`,不含任何成交、持仓、金额。
 * - 下一交易日以天梯自己写明的上一交易日为准:节假日、断档都不跳到更晚的交易日。
 */
import { fetchEndpoint, ServiceError, type ServiceContext } from "../../service.ts";
import { declareDocKind, userStore } from "../../user_store.ts";
import { kinTheme } from "../news/kin.ts";
import { cachedCalendar } from "./calendar_cache.ts";
import { validDate } from "./history.ts";
import { clockOf } from "./intraday.ts";
import { isLate } from "./verification.ts";
import { framesOf, type ReplayFrame } from "./watch_replay.ts";
import { captureClock } from "./watch_trace.ts";

interface Stock { code: string; name: string; boards: number }
interface Fallen { code: string; outcome: string; ret: number | null }
interface Ladder { available: boolean; reason_available?: boolean; reason_covered?: number; total_limit_up?: number;
  levels: { boards: number; stocks: (Stock & { tags?: string[] })[]; fell?: Fallen[] }[] }
interface Book { date: string; prev_date: string | null; settled: boolean; ladder: Ladder }
interface Group { id: string; name: string; members: Stock[]; definition?: string[]; tags?: string[] }
interface RecordItem extends Group { written: string; reason: string; criterion: "leader" | "original" | "expansion"; version: 1 }
const KIND = "review-cohorts";
declareDocKind(KIND, { dir: "shortline/cohorts", maxBytes: 1024 * 1024 });
const bad = (message: string) => new ServiceError("bad_request", message);
const publicStock = ({ code, name, boards }: Stock): Stock => ({ code, name, boards });
const stocks = (book: Book) => book.ladder.levels.flatMap((l) => l.stocks);

/** 某天某个短线端点的结果(信封 extra.result);先用缓存,没有才取。取不到返回 undefined */
async function settledResult<T>(ctx: ServiceContext, endpoint: string, date: string, signal: AbortSignal): Promise<T | undefined> {
  try {
    const r = await fetchEndpoint(ctx, { endpoint, args: { date }, consistency: { mode: "prefer_cache" }, signal });
    const extra = (r.envelope as { extra?: { result?: T } }).extra;
    return extra?.result;
  } catch (e) {
    if (signal.aborted) throw e;
    return undefined;
  }
}
async function bookOf(ctx: ServiceContext, date: string, signal: AbortSignal): Promise<Book | null> {
  const r = await settledResult<Book>(ctx, "cn_shortline_board_ladder", date, signal);
  return r && r.date === date && r.settled === true && r.ladder?.available && Array.isArray(r.ladder.levels) ? r : null;
}
async function groupsOf(ctx: ServiceContext, book: Book, signal: AbortSignal): Promise<Group[]> {
  const groups: Group[] = [];
  const source = await settledResult<{ date: string; tree?: { themes?: { tag: string; members: Stock[] }[] } }>(ctx, "cn_shortline_themes", book.date, signal);
  const grouped = new Map<string, Map<string, Stock>>();
  const add = (name: string, s: Stock) => {
    if (!grouped.has(name)) grouped.set(name, new Map());
    grouped.get(name)!.set(s.code, publicStock(s));
  };
  if (source?.date === book.date) for (const t of source.tree?.themes ?? []) for (const s of t.members ?? []) add(t.tag, s);
  for (const s of stocks(book)) for (const tag of s.tags ?? []) add(tag, s);
  for (const [name, map] of grouped) groups.push({ id: "theme:" + name, name, members: [...map.values()].sort((a, b) => b.boards - a.boards) });
  groups.sort((a, b) => b.members.length - a.members.length);
  for (const l of book.ladder.levels) if (l.stocks.length) groups.push({ id: "level:" + l.boards, name: l.boards + " 板梯队", members: l.stocks.map(publicStock) });
  return groups;
}
/** 题材线:几个涨停原因标签并成的一条线(页面按名字并的,见 theme_lines.ts)。名单由服务端按标签从定稿天梯里认,不收页面给的代码 */
function lineOf(book: Book, id: unknown, tags: unknown): Group | undefined {
  if (typeof id !== "string" || !/^line:.{1,40}$/.test(id) || !Array.isArray(tags)) return undefined;
  const own = [...new Set(tags.filter((t): t is string => typeof t === "string" && t.length > 0 && t.length <= 40))].slice(0, 300);
  return { id, name: id.slice(5), tags: own, members: stocks(book).filter((s) => s.tags?.some((t) => own.includes(t))).map(publicStock) };
}
function parse(raw: string | null): RecordItem[] {
  if (!raw) return [];
  const a: unknown = JSON.parse(raw);
  if (!Array.isArray(a)) throw bad("原记录无法读取，未修改");
  return a as RecordItem[];
}
const saved = async (ctx: ServiceContext, date: string) => parse((await userStore(ctx.dataRoot).docs.get(KIND, date))?.body ?? null);

/** 以天梯明确写出的上一交易日为准;节假日、断档都不跳到更晚的交易日 */
async function nextBook(ctx: ServiceContext, date: string, now: Date, signal: AbortSignal): Promise<Book | null> {
  const { day: today, hm } = clockOf(now);
  const cal = cachedCalendar(ctx.dataRoot, today, hm);
  const known = cal && cal.tradingDates.length ? new Set(cal.tradingDates) : null;
  const last = cal?.tradingDates.at(-1) ?? "";
  for (let i = 1; i <= 20; i++) {
    const day = new Date(Date.parse(date) + i * 86400000).toISOString().slice(0, 10);
    if (day > today) break;
    if ([0, 6].includes(new Date(day).getUTCDay())) continue;
    if (known && day <= last && !known.has(day)) continue;
    const book = await bookOf(ctx, day, signal);
    // 下一场还没定稿或没取到:先不给结论,不跳去更晚的日子
    return book && book.prev_date === date ? book : null;
  }
  return null;
}

/** 对照只认代码;掉队、未知分别列示。竞价、早盘和尾盘仅取同一交易日实际留存的昨日梯队报价 */
export function compareCohort(g: Group, next: Book, frames: ReplayFrame[]) {
  const all = stocks(next);
  const map = new Map(all.map((s) => [s.code, s]));
  const fell = new Map(next.ladder.levels.flatMap((l) => l.fell ?? []).map((s) => [s.code, s]));
  const original = new Set(g.members.map((s) => s.code));
  const leader = Math.max(...g.members.map((s) => s.boards));
  const phases = [["09:25", "09:29"], ["10:26", "10:30"], ["14:26", "14:30"]].map(([start, end]) => {
    const f = [...frames].reverse().find((frame) => {
      if (frame.cohort?.sample_date !== next.prev_date) return false;
      const c = captureClock(frame, next.date);
      return c && c.hm >= start! && c.hm <= end!;
    });
    return { time: f ? captureClock(f, next.date)!.hm : null, prices: new Map(f?.cohort?.rows.map((s) => [s.code, s.pct])) };
  });
  const rows = g.members.map((s) => {
    const up = map.get(s.code), out = fell.get(s.code);
    return { ...publicStock(s), high: s.boards === leader, phases: phases.map((p) => p.prices.get(s.code) ?? null),
      next: up?.boards ?? null, outcome: up ? "续板" : out?.outcome && out.outcome !== "没取到" ? out.outcome : "待核", ret: up ? null : out?.ret ?? null };
  });
  // 只用天梯的完整涨停原因串判断新增,不用有前十上限的题材榜反推没有新成员。题材线次日可能换一种写法:名字相近的也认(和并线同一条规则)
  const expansion = (g.id.startsWith("theme:") || !!g.tags) && next.ladder.reason_available !== false && next.ladder.reason_covered === all.length;
  const own = (t: string) => g.tags ? g.tags.includes(t) || kinTheme(g.name, t) : t === g.name;
  const more = expansion ? all.filter((s) => s.tags?.some(own) && !original.has(s.code)).map(publicStock)
    : g.definition ? all.filter((s) => g.definition!.includes(s.code) && !original.has(s.code)).map(publicStock) : null;
  return { date: next.date, rows, more, times: phases.map((p) => p.time) };
}

export async function reviewCohorts(ctx: ServiceContext, q: Record<string, string>, signal: AbortSignal, now = new Date()) {
  const { date = "" } = q;
  const today = clockOf(now).day;
  if (!validDate(date) || date > today) throw bad("请选择已收盘的交易日");
  const book = await bookOf(ctx, date, signal);
  const items = await saved(ctx, date);
  const groups = book ? await groupsOf(ctx, book, signal) : [];
  const previous = book?.prev_date && validDate(book.prev_date) ? book.prev_date : null;
  const prior = previous ? await saved(ctx, previous) : [];
  const base = { date, groups, items, previous, prior: prior.map((x) => ({ id: x.id, name: x.name })), available: !!book };
  if (!q.id) return base;
  const g = items.find((x) => x.id === q.id) ?? groups.find((x) => x.id === q.id) ?? (book ? lineOf(book, q.id, q.tags?.split("+")) : undefined);
  if (!g) throw bad("该观察组没有留存的名单");
  const next = await nextBook(ctx, date, now, signal);
  if (!next) return { ...base, result: null };
  const frames = framesOf(ctx.dataRoot, next.date);
  return { ...base, result: { ...compareCohort(g, next, frames), late: "written" in g ? isLate({ updated_at: String(g.written) }, next.date) : null } };
}

export async function saveCohort(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, at?: Date) {
  const { date, id, criterion, reason } = body;
  if (body.action !== "freeze" || typeof date !== "string" || !validDate(date) || date > clockOf(at ?? new Date()).day || typeof id !== "string" || id.length > 180 ||
     (criterion !== "original" && criterion !== "leader" && criterion !== "expansion") || typeof reason !== "string" || !reason.trim() || reason.length > 400) throw bad("请选择原名单、观察指标并填写 1 至 400 字理由");
  const book = await bookOf(ctx, date, signal);
  if (!book) throw bad("当日天梯还未定稿，暂时不能固定名单");
  let group = (await groupsOf(ctx, book, signal)).find((g) => g.id === id) ?? lineOf(book, id, body.tags);
  if (id.startsWith("custom:") && Array.isArray(body.codes) && body.codes.length <= 1500 && typeof body.name === "string" && body.name.trim() && body.name.length <= 80) {
    const codes = [...new Set(body.codes.filter((c): c is string => typeof c === "string" && /^\d{6}$/.test(c)))];
    group = { id, name: body.name.trim(), definition: codes, members: stocks(book).filter((s) => codes.includes(s.code)).map(publicStock) };
  }
  if (!group?.members.length) throw bad("没有能在当日天梯核验的原成员");
  if (criterion === "expansion" && id.startsWith("level:")) throw bad("梯队请选择原名单或高标");
  const frozen = group;
  return userStore(ctx.dataRoot).docs.update(KIND, date, (cur) => {
    const records = parse(cur);
    if (records.some((x) => x.id === id)) throw bad("名单已固定，不能覆盖原记录");
    if (records.length >= 40) throw bad("当日已固定 40 组");
    const item: RecordItem = { ...frozen, criterion, reason: reason.trim(), written: (at ?? new Date()).toISOString(), version: 1 };
    return { body: JSON.stringify([...records, item]), result: item };
  });
}
