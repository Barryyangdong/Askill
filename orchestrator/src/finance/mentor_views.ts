// 游资页的三个读取视图：大厅（名片、今天的态度、焦点票会诊）、某个人的房间（打法、近期看盘）、某只票大家怎么看。
// 只读随版本发布的档案和本机按公开行情写成的看盘、看票；聊天、带提问的看票、学习记录都不在这条路径上。
import fs from "node:fs";
import path from "node:path";
import { ServiceError, type ServiceContext } from "../service.ts";
import { registerView } from "../views.ts";
import { attitudeOf } from "./mentor_board.ts";
import { commonWatch, roster } from "./mentor_daily.ts";
import type { JournalEntry } from "./mentor_journal.ts";
import type { MentorPersona } from "./mentor_persona.ts";
import { sharedJournalDates, sharedJournals, sharedTakers, sharedTakes } from "./mentor_shared.ts";
import { collectRefs, readMentorSources } from "./mentor_sources.ts";
import type { StockTakeEntry } from "./mentor_stock.ts";

// 进程随代码发布重启，档案每个版本只读一次
let cached: { root: string; people: MentorPersona[] } | undefined;
const peopleOf = (root: string) => (cached?.root === root ? cached : cached = { root, people: roster(root) }).people;

const LISTED_DAYS = 30, FEATURED = 3;
const latest = (ctx: ServiceContext, id: string) => { const date = sharedJournalDates(ctx, id)[0]; return date ? sharedJournals<JournalEntry>(ctx, id, date).at(-1) : undefined; };
const stageOf = (p: MentorPersona, id: string) => p.cycle.stages.find(s => s.id === id)?.name ?? "";

/** 偏守 0 → 偏攻 1：由程序从打法适配算，用来把人摆在同一条轴上 */
export function leanOf(modes: { fit: string }[]): number {
  const n = Math.max(1, modes.length), ready = modes.filter(m => m.fit === "条件齐").length, near = modes.filter(m => m.fit === "差一步").length;
  return Number((ready ? .62 + .38 * Math.min(1, ready / 3) : near ? .3 + .25 * near / n : .06).toFixed(2));
}

export function todayOf(p: MentorPersona, entry: JournalEntry | undefined) {
  if (!entry) return null;
  const r = entry.reading;
  return {
    date: entry.date, slot: entry.slot, generatedAt: entry.generatedAt, attitude: attitudeOf(r), lean: leanOf(r.modes), stageId: r.stageId, stageName: stageOf(p, r.stageId), line: r.line,
    watch: r.watch.map(w => ({ stock: w.stock, ...(entry.watchCodes?.[w.stock] && { code: entry.watchCodes[w.stock] }) })),
  };
}
const briefTake = (e: StockTakeEntry) => ({ id: e.id, mentorId: e.mentorId, date: e.date, slot: e.slot, generatedAt: e.generatedAt, appetite: e.appetite, line: e.take.line });
const only = (query: Record<string, string>, ...keys: string[]) => { if (Object.keys(query).some(k => !keys.includes(k))) throw new ServiceError("bad_request", "有不认识的参数"); };

registerView({
  id: "mentor_hall", label: "游资大厅",
  async run(ctx, query) {
    only(query);
    const people = peopleOf(ctx.repoRoot);
    const mentors = people.map(p => ({
      id: p.id, name: p.name, card: p.card, basis: { quotes: p.basis.quotes, from: p.basis.from, to: p.basis.to },
      steps: p.look.order.map(o => o.step), modes: p.modes.length, cases: p.modes.reduce((n, m) => n + m.cases.length, 0), today: todayOf(p, latest(ctx, p.id)),
      // 还没看盘时页面上放他本人说过的话和最近一条看法，都带日期
      said: p.voice.lines.map(l => l.text), recent: [...p.now].sort((a, b) => b.date.localeCompare(a.date))[0] ?? null,
    }));
    const date = mentors.flatMap(m => m.today ? [m.today.date] : []).sort().at(-1) ?? null;
    // 焦点票：最新那天各人看盘里点名多的几只，只摆已经有人看过的
    const seen = date ? people.flatMap(p => { const entry = latest(ctx, p.id); return entry?.date === date ? [{ persona: p, entry }] : []; }) : [];
    const table = commonWatch(seen).flatMap(({ symbol, name }) => {
      const takes = people.flatMap(p => { const t = sharedTakes<StockTakeEntry>(ctx, symbol, p.id).filter(e => e.date === date).at(-1); return t ? [t] : []; });
      const bars = takes[0]?.bars ?? [], last = bars.at(-1), prev = bars.at(-2);
      return takes.length ? [{ symbol, name, date: date!, close: last?.close ?? null, change: last && prev ? Number(((last.close / prev.close - 1) * 100).toFixed(2)) : null,
        trend: bars.slice(-30).map(b => b.close), takes: takes.map(briefTake) }] : [];
    }).slice(0, FEATURED);
    return { date, mentors, table };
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
    return { persona, refCount: refs.size, sources, deeds, today: todayOf(p, latest(ctx, p.id)), dates: dates.slice(0, LISTED_DAYS), entry: all.at(-1) ?? null, versions: all.length };
  },
});

registerView({
  id: "mentor_stock", label: "游资看这只票",
  async run(ctx, query) {
    only(query, "symbol");
    if (!/^\d{6}$/.test(query.symbol ?? "")) throw new ServiceError("bad_request", "股票代码要写成 6 位");
    const known = new Map(peopleOf(ctx.repoRoot).map(p => [p.id, p])), floor = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const takes = sharedTakers(ctx, query.symbol!).flatMap(id => { const t = known.has(id) ? sharedTakes<StockTakeEntry>(ctx, query.symbol!, id).at(-1) : undefined; return t && t.date >= floor ? [t] : []; });
    return { symbol: query.symbol, takes: takes.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt)) };
  },
});
