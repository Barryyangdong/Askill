/**
 * 对话助手的「盘面速查」工具:模型说要看什么,程序只回相关的几行短文字。
 *
 * 🔴 为什么要有它:以前模型想知道「半导体今天怎么样」,只能整份拉题材事件树、涨停池(一份 3–10 万字),
 *    新塞进去的每个字都按没命中缓存的价钱算。这里从程序已经算好的读数里挑出点名的那几行,整个返回控制在约 4 千字。
 * 全部是已经发生的盘面现象,数字照原值写(数字核对按模型实际看到的这段文字核对);
 * 取不到的写一句人话原因,不报错原文、不写数据源代号;未来日期、周末直接说明,不产出「0 家涨停」。
 *
 * 这个文件只有格式化和挑选逻辑;取数在 assistant_market_deps.ts(第一次调用时才加载,插件注册时不拉起取数层)。
 */
import { z } from "zod";
import type { AssistantTool } from "../assistant_bridge.ts";
import type { ToolCite } from "../contract/chat.ts";
import type { ServiceContext } from "../service.ts";
import { kinTheme } from "./news/kin.ts";

// ---------------------------------------------------------------- 取数接口(测试换成假的)

export interface LookupEnvelope {
  status?: unknown;
  errors?: unknown;
  extra?: Record<string, unknown>;
  used_sources?: unknown;
  primary_source?: unknown;
}
export interface LookupGot { envelope: LookupEnvelope; fetched_at: string }
/** 炸板池 / 跌停池里的一只 */
export interface PoolStock { code: string; name: string; boards: number | null; broken_times: number | null }
export interface LookupDeps {
  clock(): { day: string; hm: string };
  /** 今天是不是交易日;不知道 = null */
  todayTrading(signal: AbortSignal): Promise<boolean | null>;
  /** 取一个读数。day 只用来定缓存能用多久(没点名日期时是今天) */
  fetch(endpoint: string, args: Record<string, unknown>, day: string, signal: AbortSignal): Promise<LookupGot>;
  /** 炸板池 / 跌停池;没取到 = null */
  pool(kind: "zb" | "dt", day: string, signal: AbortSignal): Promise<PoolStock[] | null>;
  /** 当天全市场报价(6 位代码 → 名称、涨跌幅);往日没有,给空 */
  quotes(day: string): Map<string, { name: string; pct: number | null }>;
  /** 题材名单(腾讯板块):题材名 → 成分股代码(带不带市场前缀都行);股票代码 → 名称 */
  universe(day: string): { themes: { name: string; members: string[] }[]; stocks: Record<string, string> } | null;
}

// ---------------------------------------------------------------- 参数

export const WANTS = ["overview", "themes", "stocks", "ladder", "rotation"] as const;
export type Want = (typeof WANTS)[number];

export const LOOKUP_SCHEMA = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  want: z.array(z.enum(WANTS)).min(1).max(WANTS.length).optional(),
  themes: z.array(z.string().trim().min(1).max(24)).max(5).optional(),
  stocks: z.array(z.string().trim().min(1).max(20)).max(8).optional(),
}).strict();
export type LookupArgs = z.output<typeof LOOKUP_SCHEMA>;

export const LOOKUP_DESCRIPTION = "盘面速查：按需取某个交易日已经整理好的盘面读数，只回相关的几行短文字（约 4 千字以内）。"
  + "want 可选 overview（情绪读数 + 涨停最多的前 10 个题材）、themes（点名的题材：涨停家数、首封、涨停股及原因、炸板的票、近几日轮动；不点名给前列题材）、"
  + "stocks（点名的股票：涨停 / 炸板 / 跌停、几板、首封、涨停原因、所属题材、涨跌幅）、ladder（连板天梯）、rotation（近几日题材轮动）。"
  + "themes / stocks 填名称或代码；day 不填 = 最近一个交易日。问盘面、题材、个股当天表现时先用它，不够再去取数据源明细。";

/** 整个返回的字数上限,和各块的份额 */
export const LOOKUP_MAX_CHARS = 4_000;
const BLOCK_BUDGET: Record<Want, number> = { overview: 1_500, themes: 2_400, stocks: 1_600, ladder: 900, rotation: 1_100 };
/** 一个题材最多列几只涨停股 */
const MEMBERS_MAX = 12;
/** 一个名字最多对上几个题材 */
const KIN_MAX = 3;

// ---------------------------------------------------------------- 小工具

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? v as Obj : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** 封板时间 093051 / 09:30:51 → 09:30 */
export function hhmm(v: unknown): string {
  const d = str(v).replace(/\D/g, "");
  return d.length >= 4 ? `${d.slice(0, 2)}:${d.slice(2, 4)}` : "";
}
const signed = (p: number) => `${p > 0 ? "+" : ""}${p}%`;
/** 取数时刻按北京时间写到分钟 */
function beijingHm(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t + 8 * 3600_000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}
/** 全角字母数字换半角、去空格:「粤宏远Ａ」和「粤宏远A」、「英 力 特」和「英力特」算同一个名字 */
const normName = (s: string) => s.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\s+/g, "").toUpperCase();
const code6 = (s: string) => s.slice(-6);

/** 按字数放行:放不下的行不给,末尾写明还有几行 */
export function fitLines(lines: string[], budget: number, more = (n: number) => `……这一块还有 ${n} 行没列出`): string[] {
  const out: string[] = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const left = lines.length - i;
    if (used + line.length + 1 > budget && out.length) { out.push(more(left)); return out; }
    out.push(line.length > budget ? `${line.slice(0, Math.max(0, budget - 1))}…` : line);
    used += line.length + 1;
  }
  return out;
}

// ---------------------------------------------------------------- 一份读数的状态

const failed = (env: LookupEnvelope) => env.status === "failed";
/** 取不到时给模型看的原因:只说人话,不带报错原文和数据源代号 */
function missReason(env: LookupEnvelope | null, what: string, day: string | null): string {
  if (!env) return `${what}这次没取到（数据源暂时连不上），可以稍后再问。`;
  const errs = arr(env.errors).map((e) => str(obj(e).error)).join(" ");
  if (/不是交易日/.test(errs)) return `${day ?? "这一天"}不是交易日，没有${what}。`;
  if (str(obj(env.extra).fail_kind) === "not_available" || obj(env.extra).not_yet_published === true) {
    return `${day ?? "这一天"}的${what}还没有（没开盘、还没发布或超出数据源保留期）。`;
  }
  return `${what}这次没取到（数据源暂时取不到），可以稍后再问。`;
}
/** 读数是哪天的、定稿没有 */
function stamp(got: LookupGot): { date: string; when: string } {
  const x = obj(got.envelope.extra);
  const r = obj(x.result);
  const date = str(r.date) || str(x.date) || str(x.quote_date);
  const settled = x.settled === true || r.settled === true;
  const hm = beijingHm(got.fetched_at);
  return { date, when: settled ? "已收盘定稿" : hm ? `截至 ${hm}` : "盘中" };
}

// ---------------------------------------------------------------- 主流程

interface Block { want: Want; title: string; lines: string[]; ok: boolean }

export interface LookupResult { status: "ok" | "partial" | "failed"; day: string | null; text: string; blocks: number; sources: string[]; as_of: string | null }

/** 当天交易日的大致判断:未来、周末、今天开盘前 / 休市 */
async function dayProblem(day: string, deps: LookupDeps, signal: AbortSignal): Promise<string | null> {
  const clock = deps.clock();
  if (day > clock.day) return `${day} 还没到，没有盘面数据。`;
  const wd = new Date(`${day}T00:00:00Z`).getUTCDay();
  if (wd === 0 || wd === 6) return `${day} 是周末，不是交易日，没有盘面数据。`;
  if (day === clock.day) {
    if ((await deps.todayTrading(signal)) === false) return `今天（${day}）不是交易日，没有盘面数据。`;
    if (clock.hm < "09:25") return `今天（${day}）还没开盘，9:25 集合竞价结束后才有涨停数据。要看上一个交易日，不带日期再问一次。`;
  }
  return null;
}

export async function marketLookup(args: LookupArgs, deps: LookupDeps, signal: AbortSignal): Promise<LookupResult> {
  const want = new Set<Want>(args.want ?? []);
  if (args.themes?.length) want.add("themes");
  if (args.stocks?.length) want.add("stocks");
  if (!want.size) want.add("overview");
  const asked = args.day ?? null;
  if (asked) {
    const problem = await dayProblem(asked, deps, signal);
    if (problem) return { status: "failed", day: asked, text: problem, blocks: 0, sources: [], as_of: null };
  }
  const clock = deps.clock();
  const keyDay = asked ?? clock.day;
  const dateArg = asked ? { date: asked } : {};
  const memo = new Map<string, Promise<LookupGot | null>>();
  const sources = new Set<string>();
  let asOf: string | null = null;
  const get = (endpoint: string, extraArgs: Record<string, unknown> = {}) => {
    const key = `${endpoint}${JSON.stringify(extraArgs)}`;
    let p = memo.get(key);
    if (!p) {
      p = deps.fetch(endpoint, { ...dateArg, ...extraArgs }, keyDay, signal).then((got) => {
        for (const s of arr(got.envelope.used_sources)) if (typeof s === "string" && s) sources.add(s);
        if (!arr(got.envelope.used_sources).length && typeof got.envelope.primary_source === "string") sources.add(got.envelope.primary_source);
        if (!failed(got.envelope) && (!asOf || got.fetched_at > asOf)) asOf = got.fetched_at;
        return got;
      }, (e) => { if (signal.aborted) throw e; return null; });
      memo.set(key, p);
    }
    return p;
  };
  const tree = () => get("cn_shortline_themes", { top: 200 });
  const ladder = () => get("cn_shortline_board_ladder");
  const rotation = () => get("cn_shortline_theme_rotation");

  const blocks: Block[] = [];
  let dataDay: string | null = asked;
  const note = (got: LookupGot | null) => { if (got && !failed(got.envelope)) { const s = stamp(got); if (s.date && !dataDay) dataDay = s.date; return s; } return null; };

  if (want.has("overview")) blocks.push(await overviewBlock({ get, tree, note, asked, clock }));
  if (want.has("themes")) blocks.push(await themesBlock(args.themes ?? [], { tree, ladder, rotation, note, deps, keyDayOf: () => dataDay ?? keyDay, live: () => (dataDay ?? keyDay) === clock.day }));
  if (want.has("stocks")) blocks.push(await stocksBlock(args.stocks ?? [], { ladder, note, deps, signal, dayOf: () => dataDay ?? keyDay, live: () => (dataDay ?? keyDay) === clock.day }));
  if (want.has("ladder")) blocks.push(textBlock("ladder", "连板天梯", await ladder(), note, asked, "连板天梯"));
  if (want.has("rotation")) blocks.push(textBlock("rotation", "近几日题材轮动", await rotation(), note, asked, "题材轮动"));

  const head = dataDay && dataDay !== clock.day && !asked && clock.hm < "09:25"
    ? [`盘面速查 · ${dataDay}（今天还没开盘，下面是最近一个交易日的）`]
    : [`盘面速查 · ${dataDay ?? keyDay}`];
  const body = blocks.flatMap((b) => [`【${b.title}】`, ...fitLines(b.lines, BLOCK_BUDGET[b.want])]);
  const lines = fitLines([...head, ...body], LOOKUP_MAX_CHARS, (n) => `……字数到上限，后面还有 ${n} 行没给；要看就少问几项、分开问。`);
  const okCount = blocks.filter((b) => b.ok).length;
  return {
    status: okCount === blocks.length ? "ok" : okCount ? "partial" : "failed",
    day: dataDay ?? asked, text: lines.join("\n"), blocks: blocks.length, sources: [...sources], as_of: asOf,
  };
}

type Note = (got: LookupGot | null) => { date: string; when: string } | null;

function textBlock(want: Want, title: string, got: LookupGot | null, note: Note, day: string | null, what: string): Block {
  const s = note(got);
  const text = got && !failed(got.envelope) ? str(got.envelope.extra?.text) : "";
  if (!s || !text) return { want, title, lines: [missReason(got?.envelope ?? null, what, day)], ok: false };
  return { want, title: `${title}（${s.date || day || ""} ${s.when}）`, lines: text.split("\n").filter(Boolean), ok: true };
}

/** 题材事件树里的一个题材 */
interface TreeTheme { broken_members: { code: string; name: string; broken_times: number | null }[]; tag: string; limit_up: number; first_boards: number | null; consec_boards: number | null; highest: number | null; broken: number | null; first_seal: string; last_seal: string; state: string; prev_members: number | null; prev_still_up: number | null; members: { code: string; name: string; label: string; first_seal: string; broken_times: number | null }[] }
function treeThemes(got: LookupGot | null): TreeTheme[] | null {
  if (!got || failed(got.envelope)) return null;
  const t = obj(obj(obj(got.envelope.extra).result).tree);
  if (t.available === false || !Array.isArray(t.themes)) return null;
  return arr(t.themes).map(obj).filter((x) => str(x.tag)).map((x) => ({
    tag: str(x.tag), limit_up: num(x.limit_up) ?? 0, first_boards: num(x.first_boards), consec_boards: num(x.consec_boards),
    highest: num(x.highest), broken: num(x.broken), first_seal: hhmm(x.first_seal), last_seal: hhmm(x.last_seal), state: str(x.state),
    prev_members: num(x.prev_members), prev_still_up: num(x.prev_still_up),
    members: arr(x.members).map(obj).map((m) => ({ code: str(m.code), name: str(m.name), label: str(m.label), first_seal: hhmm(m.first_seal), broken_times: num(m.broken_times) })),
    broken_members: arr(x.broken_members).map(obj).filter((m) => str(m.code)).map((m) => ({ code: str(m.code), name: str(m.name) || str(m.code), broken_times: num(m.broken_times) })),
  }));
}
function themeLine(t: TreeTheme): string {
  const parts = [`${t.tag} 涨停${t.limit_up}`];
  if (t.first_boards !== null && t.consec_boards !== null) parts[0] += `（首板${t.first_boards}/连板${t.consec_boards}）`;
  if (t.highest !== null) parts[0] += `最高${t.highest}板`;
  if (t.first_seal) parts.push(`首封${t.first_seal}${t.last_seal && t.last_seal !== t.first_seal ? `→末封${t.last_seal}` : ""}`);
  if (t.broken) parts.push(`炸${t.broken}`);
  if (t.prev_members) parts.push(`昨日该题材${t.prev_members}只涨停、今日仍涨停${t.prev_still_up ?? 0}只`);
  return `· ${parts.join("，")}${t.state ? `［${t.state}］` : ""}`;
}

async function overviewBlock(c: { get: (e: string, a?: Record<string, unknown>) => Promise<LookupGot | null>; tree: () => Promise<LookupGot | null>; note: Note; asked: string | null; clock: { day: string } }): Promise<Block> {
  const [emotion, treeGot] = await Promise.all([c.get("cn_shortline_emotion"), c.tree()]);
  const es = c.note(emotion);
  const lines: string[] = [];
  let ok = false;
  const day = c.asked ?? es?.date ?? null;
  if (day === c.clock.day || (!day && !c.asked)) {
    const live = await c.get("cn_shortline_live");
    const s = c.note(live);
    const text = live && s ? str(live.envelope.extra?.text) : "";
    if (text && (!day || s!.date === day)) { lines.push(text); ok = true; }
  } else {
    const facts = await c.get("cn_shortline_facts");
    const text = facts && c.note(facts) ? str(facts.envelope.extra?.text) : "";
    const picked = text.split("\n").filter((l) => /^· (封板质量|亏钱效应)/.test(l));
    if (picked.length) { lines.push(...picked); ok = true; }
  }
  const etext = emotion && es ? str(emotion.envelope.extra?.text) : "";
  if (etext) { lines.push(...etext.split("\n").filter(Boolean)); ok = true; }
  if (!ok) lines.push(missReason(emotion?.envelope ?? null, "情绪读数", c.asked));
  const themes = treeThemes(treeGot);
  const ts = c.note(treeGot);
  if (themes) {
    const hot = themes.filter((t) => t.limit_up > 0);
    lines.push(`涨停最多的题材（前 ${Math.min(10, hot.length)} 个，共 ${hot.length} 个题材有涨停${ts ? `，${ts.when}` : ""}）：`, ...hot.slice(0, 10).map(themeLine));
  } else lines.push(missReason(treeGot?.envelope ?? null, "题材涨停归因", c.asked));
  return { want: "overview", title: `情绪与题材概览${es ? `（${es.date} ${es.when}）` : ""}`, lines, ok };
}

/** 连板天梯里每只涨停股的原因、几板(按代码) */
interface LadderStock { code: string; name: string; boards: number | null; label: string; first_seal: string; last_seal: string; broken_times: number | null; reason: string; tags: string[] }
interface LadderFell { code: string; name: string; prev_label: string; outcome: string; ret: number | null }
function ladderOf(got: LookupGot | null): { up: LadderStock[]; fell: LadderFell[] } | null {
  if (!got || failed(got.envelope)) return null;
  const l = obj(obj(obj(got.envelope.extra).result).ladder);
  if (l.available === false || !Array.isArray(l.levels)) return null;
  const up: LadderStock[] = [], fell: LadderFell[] = [];
  for (const lv of arr(l.levels).map(obj)) {
    for (const s of arr(lv.stocks).map(obj)) up.push({ code: str(s.code), name: str(s.name), boards: num(s.boards), label: str(s.label), first_seal: hhmm(s.first_seal), last_seal: hhmm(s.last_seal), broken_times: num(s.broken_times), reason: str(s.reason), tags: arr(s.tags).filter((x): x is string => typeof x === "string") });
    for (const s of arr(lv.fell).map(obj)) fell.push({ code: str(s.code), name: str(s.name), prev_label: str(s.prev_label), outcome: str(s.outcome), ret: num(s.ret) });
  }
  return { up, fell };
}

interface RotationTheme { tag: string; series: number[]; status: string }
function rotationOf(got: LookupGot | null): { dates: string[]; themes: RotationTheme[] } | null {
  if (!got || failed(got.envelope)) return null;
  const r = obj(obj(obj(got.envelope.extra).result).rotation);
  if (r.available === false || !Array.isArray(r.themes)) return null;
  return {
    dates: arr(r.dates).filter((x): x is string => typeof x === "string"),
    themes: arr(r.themes).map(obj).map((t) => ({ tag: str(t.tag), series: arr(t.series).map((n) => num(n) ?? 0), status: str(t.status) })),
  };
}

/** 题材名单里对上名字的题材,算成分股平均涨跌(只有当天有报价时;少于 5 只不算) */
function memberPct(name: string, deps: LookupDeps, day: string): string | null {
  const quotes = deps.quotes(day);
  if (!quotes.size) return null;
  const uni = deps.universe(day);
  const hit = uni?.themes.find((t) => t.name === name) ?? uni?.themes.find((t) => kinTheme(name, t.name));
  if (!hit) return null;
  const pcts = hit.members.flatMap((c) => { const p = quotes.get(code6(c))?.pct; return typeof p === "number" ? [p] : []; });
  if (pcts.length < 5) return null;
  const avg = Math.round((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 100) / 100;
  return `板块「${hit.name}」成分股 ${pcts.length} 只平均涨跌 ${signed(avg)}`;
}

/** 一个题材最多列几只炸板的票 */
const BROKEN_MAX = 10;

async function themesBlock(names: string[], c: { tree: () => Promise<LookupGot | null>; ladder: () => Promise<LookupGot | null>; rotation: () => Promise<LookupGot | null>; note: Note; deps: LookupDeps; keyDayOf: () => string; live: () => boolean }): Promise<Block> {
  const treeGot = await c.tree();
  const s = c.note(treeGot);
  const themes = treeThemes(treeGot);
  if (!themes) return { want: "themes", title: "题材", lines: [missReason(treeGot?.envelope ?? null, "题材涨停归因", null)], ok: false };
  const title = `题材（${s?.date ?? ""} ${s?.when ?? ""}，按涨停原因归组）`;
  if (!names.length) {
    const hot = themes.filter((t) => t.limit_up > 0);
    return { want: "themes", title, lines: [`共 ${hot.length} 个题材有涨停，前 ${Math.min(15, hot.length)} 个：`, ...hot.slice(0, 15).map(themeLine)], ok: true };
  }
  const [ladderGot, rotGot] = await Promise.all([c.ladder(), c.rotation()]);
  c.note(ladderGot); c.note(rotGot);
  const reasons = new Map((ladderOf(ladderGot)?.up ?? []).map((x) => [x.code, x.reason]));
  const rot = rotationOf(rotGot);
  const per = Math.floor(BLOCK_BUDGET.themes / names.length);
  const lines: string[] = [];
  for (const name of names) {
    const exact = themes.filter((t) => t.tag === name);
    const kin = themes.filter((t) => t.tag !== name && kinTheme(name, t.tag)).sort((a, b) => b.limit_up - a.limit_up);
    const hits = [...exact, ...kin].slice(0, KIN_MAX);
    const part: string[] = [];
    const rotLine = (tag: string) => {
      const r = rot?.themes.find((x) => x.tag === tag);
      return r && rot ? `  近${r.series.length}个交易日涨停只数（${rot.dates[0]?.slice(5) ?? ""}～${rot.dates.at(-1)?.slice(5) ?? ""}）：${r.series.join(" ")}，${r.status}` : null;
    };
    if (!hits.length) {
      const past = rot?.themes.filter((x) => x.tag === name || kinTheme(name, x.tag)).slice(0, KIN_MAX) ?? [];
      part.push(`「${name}」：当天没有涨停股的涨停原因归到这个题材。`);
      for (const r of past) part.push(`  对上近几日的「${r.tag}」：${rot!.dates[0]?.slice(5) ?? ""}～${rot!.dates.at(-1)?.slice(5) ?? ""} 涨停只数 ${r.series.join(" ")}，${r.status}`);
      const pct = c.live() ? memberPct(name, c.deps, c.keyDayOf()) : null;
      if (pct) part.push(`  ${pct}`);
    } else {
      if (hits.length > 1 || hits[0]!.tag !== name) part.push(`「${name}」对上的题材：${hits.map((h) => `「${h.tag}」`).join("、")}${exact.length + kin.length > hits.length ? `（另有 ${exact.length + kin.length - hits.length} 个相近的没列）` : ""}`);
      const pct = c.live() ? memberPct(name, c.deps, c.keyDayOf()) : null;
      if (pct) part.push(pct);
      for (const h of hits) {
        part.push(themeLine(h));
        const shown = h.members.slice(0, MEMBERS_MAX).map((m) => `${m.name}(${m.code}) ${m.label || "1板"} 首封${m.first_seal || "?"}${reasons.get(m.code) ? ` ${reasons.get(m.code)}` : ""}`);
        if (shown.length) part.push(`  涨停股：${shown.join("；")}${h.members.length > MEMBERS_MAX ? `；还有 ${h.members.length - MEMBERS_MAX} 只没列` : ""}`);
        const broke = h.broken_members.slice(0, BROKEN_MAX).map((m) => `${m.name}(${m.code})${m.broken_times ? ` 开板${m.broken_times}次` : ""}`);
        if (broke.length) part.push(`  炸板股：${broke.join("；")}${h.broken_members.length > BROKEN_MAX ? `；还有 ${h.broken_members.length - BROKEN_MAX} 只没列` : ""}`);
        const r = rotLine(h.tag);
        if (r) part.push(r);
      }
    }
    lines.push(...fitLines(part, per, (n) => `  ……「${name}」还有 ${n} 行没列出`));
  }
  if (!rot) lines.push("近几日轮动这次没取到，只给了当天的。");
  return { want: "themes", title, lines, ok: true };
}

async function stocksBlock(queries: string[], c: { ladder: () => Promise<LookupGot | null>; note: Note; deps: LookupDeps; signal: AbortSignal; dayOf: () => string; live: () => boolean }): Promise<Block> {
  if (!queries.length) return { want: "stocks", title: "个股", lines: ["没有点名股票：在 stocks 里写名称或 6 位代码。"], ok: false };
  const ladderGot = await c.ladder();
  const s = c.note(ladderGot);
  const day = c.dayOf();
  const [zb, dt] = await Promise.all([c.deps.pool("zb", day, c.signal), c.deps.pool("dt", day, c.signal)]);
  const lad = ladderOf(ladderGot);
  const quotes = c.live() ? c.deps.quotes(day) : new Map<string, { name: string; pct: number | null }>();
  const uni = c.deps.universe(day);
  const lines: string[] = [];
  if (!lad) lines.push(missReason(ladderGot?.envelope ?? null, "涨停名单", null));
  if (!zb || !dt) lines.push(`${[!zb ? "炸板池" : "", !dt ? "跌停池" : ""].filter(Boolean).join("、")}这次没取到，下面「没炸板 / 没跌停」不能下定论。`);
  // 名字 → 代码:涨停、炸板、跌停、报价、题材名单里出现过的都算
  const names = new Map<string, string>();
  const add = (code: string, name: string) => { if (code && name && !names.has(code)) names.set(code, name); };
  for (const x of lad?.up ?? []) add(x.code, x.name);
  for (const x of lad?.fell ?? []) add(x.code, x.name);
  for (const x of [...(zb ?? []), ...(dt ?? [])]) add(x.code, x.name);
  for (const [code, q] of quotes) add(code, q.name);
  for (const [code, name] of Object.entries(uni?.stocks ?? {})) add(code6(code), name);
  for (const q of queries) {
    let code: string | null = null;
    let matched = "";
    if (/^\d{6}$/.test(q)) code = names.has(q) ? q : null;
    else {
      const want = normName(q);
      const exact = [...names].filter(([, n]) => normName(n) === want);
      const loose = exact.length ? exact : [...names].filter(([, n]) => normName(n).includes(want));
      if (loose.length === 1) { code = loose[0]![0]; if (!exact.length) matched = `（按「${q}」对上「${loose[0]![1]}」）`; }
      else if (loose.length > 1) { lines.push(`「${q}」对上不止一只：${loose.slice(0, 5).map(([c2, n]) => `${n}(${c2})`).join("、")}${loose.length > 5 ? ` 等 ${loose.length} 只` : ""}；请说具体哪只。`); continue; }
    }
    if (!code) { lines.push(`「${q}」：没找到这只股票（名称或代码对不上当天的名单），不给数据。`); continue; }
    const name = names.get(code) ?? q;
    const parts: string[] = [];
    const up = lad?.up.find((x) => x.code === code);
    const broke = zb?.find((x) => x.code === code);
    const down = dt?.find((x) => x.code === code);
    const fell = lad?.fell.find((x) => x.code === code);
    if (up) {
      parts.push(`涨停，${up.boards ?? "?"}板${up.label && up.label !== `${up.boards}板` ? `（${up.label}）` : ""}，首封${up.first_seal || "?"}${up.last_seal && up.last_seal !== up.first_seal ? `、末封${up.last_seal}` : ""}${up.broken_times ? `，开板${up.broken_times}次` : ""}`);
      if (up.reason) parts.push(`涨停原因 ${up.reason}`);
    } else if (broke) parts.push(`炸板（冲过涨停没封住${broke.broken_times ? `，开板${broke.broken_times}次` : ""}）`);
    else if (down) parts.push("跌停");
    else if (lad) parts.push(`没涨停${zb ? "、没炸板" : ""}${dt ? "、没跌停" : ""}`);
    if (fell) parts.push(`前一交易日${fell.prev_label}，今天${fell.outcome}${fell.ret !== null ? ` ${signed(fell.ret)}` : ""}`);
    const pct = quotes.get(code)?.pct;
    if (typeof pct === "number") parts.push(`涨跌幅 ${signed(pct)}`);
    else if (!c.live() && !fell) parts.push("往日没有逐只涨跌幅");
    const tags = up?.tags.length ? up.tags : (uni?.themes ?? []).filter((t) => t.members.some((m) => code6(m) === code)).map((t) => t.name).slice(0, 4);
    if (tags.length) parts.push(`${up?.tags.length ? "涨停原因里的题材" : "所属板块"}：${tags.join("、")}`);
    lines.push(`${name}(${code})${matched}：${parts.join("；")}`);
  }
  return { want: "stocks", title: `个股（${s?.date ?? day} ${s?.when ?? ""}）`, lines, ok: !!lad };
}

// ---------------------------------------------------------------- 工具定义

/** 给对话助手的工具。deps 不给 = 第一次调用时加载真实取数 */
export function marketLookupTool(ctx: ServiceContext, deps?: LookupDeps): AssistantTool {
  let real: Promise<LookupDeps> | null = null;
  const depsOf = () => deps ? Promise.resolve(deps) : (real ??= import("./assistant_market_deps.ts").then((m) => m.lookupDeps(ctx)));
  return {
    name: "market_lookup",
    description: LOOKUP_DESCRIPTION,
    schema: LOOKUP_SCHEMA,
    run: (async (args: LookupArgs, signal: AbortSignal) => marketLookup(args, await depsOf(), signal)) as AssistantTool["run"],
    cite: ((args: LookupArgs, result: unknown): ToolCite => {
      const r = obj(result);
      const target = [...(args.themes ?? []), ...(args.stocks ?? [])].join("、");
      return {
        label: "盘面速查", ...(target ? { target } : {}),
        ...(arr(r.sources).length ? { sources: arr(r.sources) as string[] } : {}),
        ...(typeof r.as_of === "string" ? { as_of: r.as_of } : {}),
        ...(typeof r.blocks === "number" ? { count: r.blocks } : {}),
        ...(r.status === "partial" ? { partial: true } : {}),
      };
    }) as AssistantTool["cite"],
    // 模型只看状态、日期和那段文字;来源、取数时刻只进来源面板
    present: (result) => { const r = obj(result); return { status: r.status, day: r.day, text: r.text }; },
  };
}
