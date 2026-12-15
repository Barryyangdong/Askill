// 游资板块的三份只读视图：圆桌（各人当天怎么定性）、完整人格档案（带原帖出处）、对账（剧本和下一交易日实际读数并排）。
// 都只读人格档案、已保存的手记和程序算好的盘面读数；自己的成交、持仓、练习作答不进这里。
import { localClock } from "../notify.ts";
import { ServiceError, type ServiceContext } from "../service.ts";
import { readJsonDoc } from "./mentor_store.ts";
import { savedDates, versionsOf, type JournalEntry } from "./mentor_journal.ts";
import { readMentorPersona, type MentorPersona } from "./mentor_persona.ts";
import { dailySeries, validDate, type DayRow } from "./shortline/history.ts";

export type Attitude = "可出手" | "等信号" | "不做" | "未看盘";
export type ScriptVerdict = "应验" | "落空" | "还在走" | "待对账";
export interface BoardDeps { series?: typeof dailySeries; now?: Date }

const LEDGER_DAYS = 20;
const WINDOW_DAYS = 15;

function personaOf(ctx: ServiceContext, mentorId: string): MentorPersona | undefined {
  try { return readMentorPersona(ctx.repoRoot, mentorId); } catch { return undefined; }
}
const stageName = (persona: MentorPersona, id: string) => persona.cycle.stages.find(s => s.id === id)?.name ?? "";
const firstSentence = (text: string) => { const end = text.search(/[。！？!?]/); return end < 0 ? text : text.slice(0, end + 1); };

/** 态度由程序从模式适配推出：有条件齐的 → 可出手；只有差一步 → 等信号；全不适用 → 不做。 */
export function attitudeOf(reading: { modes: { fit: string }[] } | undefined): Attitude {
  if (!reading) return "未看盘";
  if (reading.modes.some(m => m.fit === "条件齐")) return "可出手";
  if (reading.modes.some(m => m.fit === "差一步")) return "等信号";
  return "不做";
}

/** 圆桌：所有有档案的人物在同一个交易日的定性。不给日期就取任何一位最新手记的那天。 */
export async function mentorBoard(ctx: ServiceContext, mentors: { id: string; name: string }[], date?: string) {
  if (date !== undefined && !validDate(date)) throw new ServiceError("bad_request", "交易日格式不正确。");
  const seats: { id: string; name: string; persona: MentorPersona; dates: string[]; entry?: JournalEntry }[] = [];
  for (const m of mentors) {
    const persona = personaOf(ctx, m.id);
    if (persona) seats.push({ id: m.id, name: m.name, persona, dates: await savedDates(ctx, m.id) });
  }
  const day = date ?? seats.flatMap(s => s.dates.slice(0, 1)).sort().at(-1) ?? "";
  if (day) for (const seat of seats) seat.entry = (await versionsOf(ctx, seat.id, day)).at(-1);
  return {
    date: day,
    mentors: seats.map(seat => {
      const entry = seat.entry;
      const base = { id: seat.id, name: seat.name, attitude: attitudeOf(entry?.reading), lastDate: seat.dates[0] ?? null };
      if (!entry) return base;
      const r = entry.reading;
      return {
        ...base, date: day, slot: entry.slot, generatedAt: entry.generatedAt,
        stageId: r.stageId, stageName: stageName(seat.persona, r.stageId), core: firstSentence(r.core),
        watch: r.watch.map(w => w.stock),
        ready: r.modes.filter(m => m.fit === "条件齐").length, near: r.modes.filter(m => m.fit === "差一步").length,
      };
    }),
  };
}

function collectRefs(node: unknown, into: Set<number>) {
  if (Array.isArray(node)) { for (const item of node) collectRefs(item, into); return; }
  if (!node || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node)) {
    if (key === "refs" && Array.isArray(value)) { for (const n of value) if (Number.isInteger(n)) into.add(n as number); }
    else collectRefs(value, into);
  }
}

/** 完整人格档案。本机有原帖索引时，把档案里用到的编号对成日期和网址；没有就只给 null，页面显示出处条数。 */
export async function mentorPersonaView(ctx: ServiceContext, mentorId: string) {
  const persona = personaOf(ctx, mentorId);
  if (!persona) return { available: false as const };
  const used = new Set<number>();
  collectRefs(persona, used);
  let sources: { total: number; links: Record<string, { date: string; url: string }> } | null = null;
  try {
    const rows = await readJsonDoc<unknown>(ctx, "mentor-raw-index", `${mentorId}/index`);
    if (Array.isArray(rows)) {
      const links: Record<string, { date: string; url: string }> = {};
      for (const row of rows as { i?: unknown; date?: unknown; url?: unknown }[]) {
        if (!row || !Number.isInteger(row.i) || !used.has(row.i as number)) continue;
        if (typeof row.url !== "string" || !/^https?:\/\//i.test(row.url)) continue;
        links[String(row.i)] = { date: typeof row.date === "string" ? row.date.slice(0, 16) : "", url: row.url };
      }
      sources = { total: rows.length, links };
    }
  } catch { sources = null; }
  return { available: true as const, persona, refCount: used.size, sources };
}

// ---------------------------------------------------------------- 对账

const SCRIPT_WORDS: Record<"better" | "asExpected" | "worse", RegExp> = {
  better: /比预期强|超预期|强于预期|强的(?:那|这)?(?:套|条|个)?(?:剧本|预案)/,
  asExpected: /和预期一样|跟预期一样|符合预期|与预期一致|一样的(?:那|这)?(?:套|条|个)?(?:剧本|预案)/,
  worse: /比预期弱|不及预期|弱于预期|低于预期|弱的(?:那|这)?(?:套|条|个)?(?:剧本|预案)/,
};
const MISSED = /落空|没兑现|没有兑现|未兑现|没应验|没出现|没走出来|没走成|看错|错了|打脸/;
const HIT = /兑现|应验|走出来了|走成了|说中|看对|对上了|就是这(?:一)?(?:套|条)/;
const OPEN = /是否|会不会|尚未确认|未必|不一定|有待|还在走|还没走完|没走完|继续看|还要看|待确认|还不能下结论/;

/**
 * 下一日手记的对账里，哪条剧本应验了。只认点了名的那条（「比预期强的那套兑现了」）：
 * 同一分句里既有剧本的名字又有结论词才算；没点名、或说得含糊，一律「待对账」，不替他猜。
 */
export function scriptVerdicts(review: string | undefined): Record<"better" | "asExpected" | "worse", ScriptVerdict> {
  const out = { better: "待对账", asExpected: "待对账", worse: "待对账" } as Record<"better" | "asExpected" | "worse", ScriptVerdict>;
  if (!review) return out;
  for (const clause of review.split(/[。；;！？!?\n]/)) {
    for (const key of Object.keys(SCRIPT_WORDS) as (keyof typeof SCRIPT_WORDS)[]) {
      if (out[key] !== "待对账" || !SCRIPT_WORDS[key].test(clause)) continue;
      // 一个分句里点了两条剧本（「不是比预期强，是和预期一样」）分不清各自的结论，不判
      if ((Object.keys(SCRIPT_WORDS) as (keyof typeof SCRIPT_WORDS)[]).filter(k => SCRIPT_WORDS[k].test(clause)).length > 1) continue;
      if (OPEN.test(clause)) out[key] = "还在走";
      else if (/如果|假如|若|可能|一旦|能否|有没有|能不能|尚不|并非|不算/.test(clause)) continue;
      else if (MISSED.test(clause)) out[key] = "落空";
      else if (HIT.test(clause)) out[key] = "应验";
    }
  }
  return out;
}

const LEDGER_READINGS = [
  { key: "limit_up", label: "涨停家数", unit: "家", kind: "count" },
  { key: "highest_board", label: "最高板", unit: "板", kind: "count" },
  { key: "broken_rate", label: "炸板率", unit: "%", kind: "rate" },
  { key: "money_effect", label: "昨日涨停溢价", unit: "%", kind: "pct" },
] as const;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const shown = (v: number, kind: "count" | "rate" | "pct") => kind === "rate" ? Number((v * 100).toFixed(1)) : kind === "pct" ? Number(v.toFixed(2)) : v;

export interface LedgerNext {
  eligible:boolean; exclusion?:string; entryId?:string;
  date: string; settled: boolean | null; readings: ReturnType<typeof readingCells>;
  journal: { stageName: string; core: string; review?: string } | null;
  verdicts: ReturnType<typeof scriptVerdicts>;
}
export interface LedgerDay {
  entryId:string;generatedAt:string;edition:string;version:number;
  date: string; slot: string; versions: number; attitude: Attitude; stageId: string; stageName: string; core: string;
  plan: JournalEntry["reading"]["plan"]; watch: { stock: string; code?:string; need: string; drop: string }[];
  next: LedgerNext | null; nextWhy?: string;
}

export function readingCells(row: DayRow, before: DayRow | undefined) {
  return LEDGER_READINGS.map(def => {
    const v = row.values[def.key], p = before?.values[def.key];
    return {
      key: def.key, label: def.label, unit: def.unit,
      value: finite(v) ? shown(v, def.kind) : null,
      prev: finite(p) ? shown(p, def.kind) : null,
      ...(!finite(v) && { why: row.note || "没取到" }),
    };
  });
}

/**
 * 对账：每个有手记的交易日一行，新的在前。当天的三种剧本旁边放下一交易日的实际读数和下一日手记里的对账；
 * 下一交易日由指数日 K 的交易日序列定，不拿「下一篇手记」冒充。取不到的写明原因。
 */
export async function mentorLedger(ctx: ServiceContext, mentorId: string, deps: BoardDeps = {}) {
  const persona = personaOf(ctx, mentorId);
  if (!persona) return { available: false as const };
  const now = deps.now ?? new Date(), today = localClock(now, "Asia/Shanghai").day;
  const dates = (await savedDates(ctx, mentorId)).slice(0, LEDGER_DAYS);
  let rows: DayRow[] = [], marketGap = "";
  if (dates.length) {
    try {
      const got = await (deps.series ?? dailySeries)(ctx, today, WINDOW_DAYS, false, AbortSignal.timeout(45_000), now);
      rows = got.series;
      // 锚在今天：今天不是交易日或还没开盘时，最后一行没有读数，不算一个交易日
      if (rows.at(-1)?.date === today && rows.at(-1)!.status === "missing") rows = rows.slice(0, -1);
      if (!rows.length) marketGap = got.gaps[0] ?? "交易日序列没取到";
    } catch (e) {
      marketGap = "盘面读数没取到（" + (e instanceof Error && e.message ? e.message.slice(0, 60) : "超时") + "）";
    }
  }
  const journals = new Map<string, JournalEntry[]>();
  const journalOf = async (date: string) => { if (!journals.has(date)) journals.set(date, await versionsOf(ctx, mentorId, date)); return journals.get(date)!; };
  for (const date of dates) await journalOf(date);
  for (const date of dates) { const at = rows.findIndex(r => r.date === date); if (at >= 0 && rows[at + 1]) await journalOf(rows[at + 1]!.date); }
  const days = dates.flatMap((date): LedgerDay[] => {
    const all = journals.get(date)!;
    const at = rows.findIndex(r => r.date === date);
    const nextRow = at >= 0 ? rows[at + 1] : undefined;
    const following=nextRow?journals.get(nextRow.date)??[]:[];
    const nextEntry=following.find(e=>e.slot==="收盘"&&e.reviewOf?.date===date&&e.reading.review)??following.at(-1);
    const pinned=nextEntry?.reviewOf?.date===date?all.find(v=>v.id===nextEntry.reviewOf!.id):undefined;
    const entry = pinned??all.find(v=>v.slot==="收盘")??all[0];
    if (!entry) return [];
    const r = entry.reading;
    const base = {
      entryId:entry.id,generatedAt:entry.generatedAt,edition:entry.edition,version:all.indexOf(entry)+1,
      date, slot: entry.slot, versions: all.length, attitude: attitudeOf(r),
      stageId: r.stageId, stageName: stageName(persona, r.stageId), core: firstSentence(r.core),
      plan: r.plan, watch: r.watch.map(w => ({ stock: w.stock,...(entry.watchCodes?.[w.stock]&&{code:entry.watchCodes[w.stock]}), need: w.need, drop: w.drop })),
    };
    if (!nextRow) {
      const why = marketGap || (at < 0 ? (rows.length && date < rows[0]!.date ? `超出最近 ${WINDOW_DAYS} 个交易日，没取下一日读数` : "交易日序列里没有这一天")
        : "下一个交易日还没有盘面");
      return [{ ...base, next: null, nextWhy: why }];
    }
    const review = nextEntry?.reading.review;
    const sameDay=(e:JournalEntry)=>Number.isFinite(Date.parse(e.generatedAt))&&localClock(new Date(e.generatedAt),"Asia/Shanghai").day===e.date;
    const exclusion=!review||!nextEntry?"未见次日复核":!pinned?"旧稿未绑定原始版本":
      entry.slot!=="收盘"||nextEntry.slot!=="收盘"||!sameDay(entry)||!sameDay(nextEntry)?"补写或非收盘手记":
      rows[at]?.settled!==true||nextRow.settled!==true?"盘面未定稿":
      !readingCells(nextRow,undefined).some(c=>c.value!=null)?"缺次日读数":
      entry.unverified?.length||nextEntry.unverified?.length?"手记含未核实数字":"";

    return [{
      ...base,
      next: {
        eligible:!exclusion,...(exclusion&&{exclusion}),entryId:nextEntry?.id,
        date: nextRow.date, settled: nextRow.settled, readings: readingCells(nextRow, rows[at]),
        journal: nextEntry ? { stageName: stageName(persona, nextEntry.reading.stageId), core: firstSentence(nextEntry.reading.core), ...(review && { review }) } : null,
        verdicts: scriptVerdicts(nextRow.settled===true?review:undefined),
      },
    }];
  });
  return {
    available: true as const,
    persona: { name: persona.name, stages: persona.cycle.stages.map(s => ({ id: s.id, name: s.name })) },
    days, ...(marketGap && { marketGap }),
  };
}
