// 游资页的三个读取视图：大厅（名片、今天的态度、焦点票会诊）、某个人的房间（打法、近期看盘）、某只票大家怎么看。
// 只读随版本发布的档案和本机按公开行情写成的看盘、看票；聊天、带提问的看票、学习记录都不在这条路径上。
// 大厅的汇总（几位对上了、几位在防守、和上一交易日比谁变了）和看票之后的走势都由程序算，不经过模型。
import fs from "node:fs";
import path from "node:path";
import { ServiceError, type ServiceContext } from "../service.ts";
import { registerView } from "../views.ts";
import type { DailyBar } from "./contract/stock.ts";
import { attitudeOf, oneStepAway, type Attitude } from "./mentor_board.ts";
import { commonWatch, roster } from "./mentor_daily.ts";
import type { JournalEntry } from "./mentor_journal.ts";
import { defendModes, type MentorPersona } from "./mentor_persona.ts";
import { sharedJournalDates, sharedJournals, sharedTakers, sharedTakes, sharedTakesBy } from "./mentor_shared.ts";
import { collectRefs, readMentorSources } from "./mentor_sources.ts";
import { afterOf, type StockTakeEntry, type TakeAfter } from "./mentor_stock.ts";
import { stockDaily } from "./shortline/stock_dossier.ts";

// 进程随代码发布重启，档案每个版本只读一次
let cached: { root: string; people: MentorPersona[]; defend: Map<string, Set<string>> } | undefined;
const loaded = (root: string) => { if (cached?.root !== root) { const people = roster(root); cached = { root, people, defend: new Map(people.map(p => [p.id, defendModes(p)])) }; } return cached; };
const peopleOf = (root: string) => loaded(root).people;
const defendOf = (root: string, p: MentorPersona) => loaded(root).defend.get(p.id) ?? defendModes(p);

const LISTED_DAYS = 30, LOOKED_DAYS = 7, LOOKED_MAX = 12, FEATURED = 3, AFTER_WAIT_MS = 2_500;
const latest = (ctx: ServiceContext, id: string) => { const date = sharedJournalDates(ctx, id)[0]; return date ? sharedJournals<JournalEntry>(ctx, id, date).at(-1) : undefined; };
const stageOf = (p: MentorPersona, id: string) => p.cycle.stages.find(s => s.id === id)?.name ?? "";

/** 一张打法今天够到几成：条件齐算满，今天不做的算零，其余按已经有的条件占多少算（差得越少、有得越多越高） */
const reach = (m: { fit: string; have?: readonly string[]; lack?: readonly string[] }): number =>
  m.fit === "条件齐" ? 1 : m.fit === "不适用" ? 0 : ((m.have?.length ?? 0) + 1) / ((m.have?.length ?? 0) + Math.max(1, m.lack?.length ?? 0) + 1);
/**
 * 偏守 0 → 偏攻 1：由程序从打法适配算，用来把人摆在同一条轴上。先按态度分段（和态度标同一条规则，轴和标不说反话）：
 * 在防守最靠左，对不上其次，还差一步居中，打法对上了靠右；段内按他出手的打法今天一共够到几成往右推，
 * 所以同是「对不上」的十几位不会叠成一摞：有两三张都够到一半的，排在只有一张沾边的右边。
 */
export function leanOf(modes: { modeId?: string; fit: string; have?: readonly string[]; lack?: readonly string[] }[], defend: ReadonlySet<string> = new Set()): number {
  const attack = modes.filter(m => !defend.has(m.modeId ?? "")), lit = attack.reduce((n, m) => n + reach(m), 0);
  // 越往上越难再往右挪：够到的再多也不会挤到下一段里去，也不会一排人都顶在段尾
  const soft = (x: number) => 1 - Math.exp(-Math.max(0, x) / 1.2);
  const ready = attack.filter(m => m.fit === "条件齐").length, t = soft(lit);
  const lean = ready ? .64 + .36 * soft(lit - 1)
    : attack.some(oneStepAway) ? .46 + .14 * t
    : modes.some(m => defend.has(m.modeId ?? "") && m.fit === "条件齐") ? .04 + .18 * t
    : .08 + .34 * t;
  return Number(lean.toFixed(2));
}

/**
 * 态度后面跟的那半句，取自看盘全文：
 * ready = 今天条件齐的出手打法；waiting = 只差一样的那张出手打法差的是哪一样；using = 今天条件齐的防守打法；
 * closest = 都还对不上时，离得最近的那张出手打法还差几样。光一个态度看不出人和人的差别，各人差的是什么才是看头。
 */
function fitsOf(p: MentorPersona, r: JournalEntry["reading"], defend: ReadonlySet<string>) {
  const title = (id: string) => p.modes.find(m => m.id === id)?.title ?? "", attack = r.modes.filter(m => !defend.has(m.modeId));
  const near = attack.find(m => oneStepAway(m) && m.lack.length);
  const far = attack.filter(m => m.fit === "差一步" && !oneStepAway(m)).sort((a, b) => reach(b) - reach(a) || a.lack.length - b.lack.length)[0];
  return {
    ready: attack.filter(m => m.fit === "条件齐").map(m => title(m.modeId)).filter(Boolean),
    waiting: near ? { mode: title(near.modeId), lack: near.lack[0]! } : null,
    using: r.modes.filter(m => defend.has(m.modeId) && m.fit === "条件齐").map(m => title(m.modeId)).filter(Boolean),
    closest: far && title(far.modeId) ? { mode: title(far.modeId), lacks: far.lack.length } : null,
  };
}
export function todayOf(p: MentorPersona, entry: JournalEntry | undefined, defend: ReadonlySet<string> = defendModes(p)) {
  if (!entry) return null;
  const r = entry.reading;
  return {
    date: entry.date, slot: entry.slot, generatedAt: entry.generatedAt, attitude: attitudeOf(r, defend), lean: leanOf(r.modes, defend), stageId: r.stageId, stageName: stageOf(p, r.stageId), line: r.line,
    watch: r.watch.map(w => ({ stock: w.stock, ...(entry.watchCodes?.[w.stock] && { code: entry.watchCodes[w.stock] }) })),
    ...fitsOf(p, r, defend),
  };
}

/** 态度从守到攻排个序，用来说「转攻」「转守」 */
// 离出手有多近。「在防守」和「对不上」都是没在出手，两者之间来回不算更敢出手或收了手
const RANK: Record<Attitude, number> = { 未看盘: -1, 不做: 0, 在防守: 0, 等信号: 1, 可出手: 2 };
/**
 * 大厅顶上那一句汇总：最新这一天看过盘的人里，几位对上了、几位还差一步、几位在防守、几位对不上；和各自上一篇比，谁转攻、谁转守。
 * 二十多个人一人一句，读的人要自己数才知道今天整体偏哪头，这里替他数好。
 */
export function moodOf(ctx: ServiceContext, people: MentorPersona[], defendFor: (p: MentorPersona) => ReadonlySet<string>, date: string | null) {
  if (!date) return null;
  const counts: Record<Exclude<Attitude, "未看盘">, number> = { 可出手: 0, 等信号: 0, 在防守: 0, 不做: 0 };
  const moved: { id: string; name: string; from: Attitude; to: Attitude; dir: "攻" | "守" }[] = [];
  let seen = 0, prevDate = "";
  for (const p of people) {
    const dates = sharedJournalDates(ctx, p.id);
    if (dates[0] !== date) continue;
    const now = sharedJournals<JournalEntry>(ctx, p.id, date).at(-1);
    if (!now) continue;
    const to = attitudeOf(now.reading, defendFor(p));
    if (to === "未看盘") continue;
    counts[to]++; seen++;
    const before = dates[1] ? sharedJournals<JournalEntry>(ctx, p.id, dates[1]).at(-1) : undefined;
    if (!before) continue;
    if (dates[1]! > prevDate) prevDate = dates[1]!;
    const from = attitudeOf(before.reading, defendFor(p));
    if (RANK[from] !== RANK[to] && from !== "未看盘") moved.push({ id: p.id, name: p.name, from, to, dir: RANK[to] > RANK[from] ? "攻" : "守" });
  }
  return seen ? { date, seen, counts, moved, prevDate: prevDate || null } : null;
}

const briefTake = (e: StockTakeEntry) => ({
  id: e.id, mentorId: e.mentorId, symbol: e.symbol, name: e.name, date: e.date, slot: e.slot, generatedAt: e.generatedAt, appetite: e.appetite, line: e.take.line,
  ...(e.take.role ? { role: e.take.role } : {}), ...(e.stance ? { stance: e.stance.attitude } : {}),
});
const only = (query: Record<string, string>, ...keys: string[]) => { if (Object.keys(query).some(k => !keys.includes(k))) throw new ServiceError("bad_request", "有不认识的参数"); };

/**
 * 看票之后的走势要用到那只票最新的日 K。这里拿个股抽屉同一份（有今天早些时候的就先用、后台补新的），
 * 等不到就不带「之后」，下一次打开就有了；不为它拖住整页。测试里换成假的。
 */
export const mentorViewDeps: { bars: (ctx: ServiceContext, symbol: string) => Promise<DailyBar[]> } = {
  bars: async (ctx, symbol) => (await stockDaily(ctx, { symbol }, AbortSignal.timeout(AFTER_WAIT_MS))).bars,
};
async function afterFor(ctx: ServiceContext, symbol: string, dates: string[]): Promise<Map<string, TakeAfter>> {
  const out = new Map<string, TakeAfter>(), today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const past = [...new Set(dates)].filter(d => d < today);
  if (!past.length) return out;
  let bars: DailyBar[] = [];
  try { bars = await mentorViewDeps.bars(ctx, symbol); } catch { return out; }
  for (const d of past) { const a = afterOf(bars, d, symbol); if (a) out.set(d, a); }
  return out;
}
/** 只摆按现在这版档案写的：改版前的看票把大盘的判断混进了结论里 */
const current = (p: MentorPersona | undefined, e: StockTakeEntry | undefined): e is StockTakeEntry => !!p && !!e && e.edition === p.edition;

registerView({
  id: "mentor_hall", label: "游资大厅",
  async run(ctx, query) {
    only(query);
    const people = peopleOf(ctx.repoRoot);
    const mentors = people.map(p => ({
      id: p.id, name: p.name, card: p.card, basis: { quotes: p.basis.quotes, from: p.basis.from, to: p.basis.to },
      steps: p.look.order.map(o => o.step), modes: p.modes.length, cases: p.modes.reduce((n, m) => n + m.cases.length, 0), today: todayOf(p, latest(ctx, p.id), defendOf(ctx.repoRoot, p)),
      // 还没看盘时页面上放他本人说过的话和最近一条看法，都带日期
      said: p.voice.lines.map(l => l.text), recent: [...p.now].sort((a, b) => b.date.localeCompare(a.date))[0] ?? null,
    }));
    const date = mentors.flatMap(m => m.today ? [m.today.date] : []).sort().at(-1) ?? null;
    // 焦点票：最新那天各人看盘里点名多的几只，只摆已经有人看过的
    const seen = date ? people.flatMap(p => { const entry = latest(ctx, p.id); return entry?.date === date ? [{ persona: p, entry }] : []; }) : [];
    const picks = commonWatch(seen).flatMap(({ symbol, name }) => {
      const takes = people.flatMap(p => { const t = sharedTakes<StockTakeEntry>(ctx, symbol, p.id).filter(e => e.date === date).at(-1); return current(p, t) ? [t] : []; });
      return takes.length ? [{ symbol, name, takes }] : [];
    }).slice(0, FEATURED);
    const table = await Promise.all(picks.map(async ({ symbol, name, takes }) => {
      const bars = takes[0]!.bars ?? [], last = bars.at(-1), prev = bars.at(-2), after = (await afterFor(ctx, symbol, [date!])).get(date!) ?? null;
      return { symbol, name, date: date!, close: last?.close ?? null, change: last && prev ? Number(((last.close / prev.close - 1) * 100).toFixed(2)) : null,
        trend: bars.slice(-30).map(b => b.close), after, takes: takes.map(briefTake) };
    }));
    return { date, mentors, mood: moodOf(ctx, people, p => defendOf(ctx.repoRoot, p), date), table };
  },
});

registerView({
  id: "mentor_room", label: "游资房间",
  async run(ctx, query) {
    only(query, "mentor", "date");
    if (query.date && !/^\d{4}-\d{2}-\d{2}$/.test(query.date)) throw new ServiceError("bad_request", "日期格式无效");
    const p = peopleOf(ctx.repoRoot).find(x => x.id === query.mentor);
    if (!p) throw new ServiceError("not_found", "找不到这位游资");
    // 仿写样例、常用词、禁用腔调是给模型看的，不往页面上放
    // 留出期的起点是给盲测用的，也不往外给
    const { voice, basis, ...rest } = p;
    const persona = { ...rest, basis: { quotes: basis.quotes, from: basis.from, to: basis.to }, voice: { traits: voice.traits, lines: voice.lines } };
    const dates = sharedJournalDates(ctx, p.id), date = query.date || dates[0], all = date ? sharedJournals<JournalEntry>(ctx, p.id, date) : [];
    const refs = collectRefs(persona), sources = readMentorSources(ctx.repoRoot, p.id);
    // 没有公开交割单的人不摆「实战记录」这一栏
    const deeds = fs.existsSync(path.join(ctx.repoRoot, "knowledge", "mentors", "deeds", p.id));
    // 他最近看过的票：看票那一栏一点就能看，不用自己想该问哪只
    const looked = sharedTakesBy<StockTakeEntry>(ctx, p.id, Date.now() - LOOKED_DAYS * 86_400_000, LOOKED_MAX).filter(e => current(p, e));
    return { persona, refCount: refs.size, sources, deeds, today: todayOf(p, latest(ctx, p.id), defendOf(ctx.repoRoot, p)), dates: dates.slice(0, LISTED_DAYS),
      entry: all.at(-1) ?? null, versions: all.length, looked: looked.map(briefTake) };
  },
});

registerView({
  id: "mentor_stock", label: "游资看这只票",
  async run(ctx, query) {
    only(query, "symbol");
    if (!/^\d{6}$/.test(query.symbol ?? "")) throw new ServiceError("bad_request", "股票代码要写成 6 位");
    const symbol = query.symbol!, known = new Map(peopleOf(ctx.repoRoot).map(p => [p.id, p])), floor = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const takes = sharedTakers(ctx, symbol).flatMap(id => { const t = sharedTakes<StockTakeEntry>(ctx, symbol, id).at(-1); return current(known.get(id), t) && t.date >= floor ? [t] : []; });
    const after = takes.length ? await afterFor(ctx, symbol, takes.map(t => t.date)) : new Map<string, TakeAfter>();
    return { symbol, takes: takes.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt)).map(t => ({ ...t, ...(after.get(t.date) ? { after: after.get(t.date) } : {}) })) };
  },
});
