/**
 * 盯盘取数的「先后候补」：同一个量按 腾讯 → 东财（数据页转发、push2，各接口自己排先后）→ 新浪（有的才排）的顺序取，哪个能取到用哪个；
 * 并记下每个源、每个接口最近一次的成败和原因。失败的源进冷却（先歇 FIRST_COOLDOWN_MS，再试还坏才歇 COOLDOWN_MS），不每次请求都去撞一遍 502。
 *
 * - 题材分类只有一套（腾讯名单 + 东财按名称补充，见 theme_em_supplement.ts）；候补只发生在「同一个量」上，题材代码不跟着源变。
 * - 不同源同一个量的口径不一样（例：主力净额的大小单阈值），由调用方写进返回的 basis；这里只管顺序、冷却和记录。
 * - 记录落在 `<数据根>/shortline/source-status.json`：本机 API 进程和后台进程各自写自己那几条（按「源 + 接口」合并，新的覆盖旧的），
 *   冷却判断也读它 —— 一个进程撞到 502，另一个进程也跟着歇。`scripts/doctor` 和盯盘「数据与口径」读的都是这份。
 * - 只是观测与调度：记录写不进去不影响取数本身。
 * - 结果分四类（见 Core 的 source_health.ts）：ok 取到；broken 坏了（进冷却）；incomplete 内容不全（记失败、不进冷却 —— 来源是通的）；
 *   not_available 数据还没有、bad_params 参数不对（都不算失败，状态不变）。每一次都按小时记进 Core 的统计；
 *   坏了的按「阵」记：冷却还没到点又报来的坏，是歇之前就发出去的那几个请求，和前一个算同一次（sameSpell）。
 * - 取数层 / 工具报来的来源尝试（信封 extra.source_attempts、工具输出的 source_attempts）经 noteAttempts 记进这里。
 * - 演练（../source_drill.ts）关掉的来源：cooling() 当它暂时不可用，不去请求；演练造成的失败不记。
 */
import fs from "node:fs";
import path from "node:path";

import { writePrivateJson } from "./monitor_state.ts";
import { dateFormat } from "../../intl_cache.ts";
import { recordSourceHour, type SourceAttempt, type SourceOutcome } from "../../source_health.ts";
import { DRILL_MARK, drillGroupOf, drillOf, drillText } from "../source_drill.ts";

// 取数层(Python)也按这套编号记来源尝试(sources/_http.py 的 note_source,进信封 extra.source_attempts),
// 并读 source-status.json 里的冷却:row.source / row.iface / row.ok / row.cool_until 这四个字段是两边共用的约定,改名要连带改 Python。
export type SourceId = "tencent" | "em_push2" | "em_relay" | "em_push2ex" | "em_datacenter" | "em_search" | "ths" | "sina" | "szse" | "sse" | "local";
export const SOURCE_LABEL: Record<SourceId, string> = { tencent: "腾讯", em_push2: "东财 push2", em_relay: "东财数据页转发", em_push2ex: "东财涨停池接口",
  em_datacenter: "东财数据中心", em_search: "东财搜索联想", ths: "同花顺", sina: "新浪", szse: "深交所", sse: "上交所", local: "本机聚合" };

export type Iface = "quotes" | "board_rank" | "stock_flow" | "minute" | "kline" | "fund" | "auction" | "em_boards" | "limit_pools" | "dragon" | "search";
export const IFACE_LABEL: Record<Iface, string> = {
  quotes: "全市场报价", board_rank: "板块资金流榜", stock_flow: "逐只主力净额", minute: "分时", kline: "日线", fund: "分钟主力净流入",
  auction: "竞价成交", em_boards: "东财板块与成分（补充题材名单）", limit_pools: "涨停 / 炸板 / 跌停池", dragon: "龙虎榜", search: "股票搜索",
};
export const isSourceId = (x: string): x is SourceId => Object.prototype.hasOwnProperty.call(SOURCE_LABEL, x);
export const isIface = (x: string): x is Iface => Object.prototype.hasOwnProperty.call(IFACE_LABEL, x);
export const COOLDOWN_MS = 5 * 60_000;
/**
 * 第一次坏先歇这么久再试，歇完还坏才歇 COOLDOWN_MS。源站高峰时常常只断几十秒：2026-12-28 东财涨停池 09:30:24 起断了一分钟左右，
 * 按「坏一次就歇 5 分钟」，网站用候补用到 09:35:59，开盘头五分钟「今日涨停」最多少数 4 只。
 * 取数层自己数冷却的那一处（sources/limit_pools.py）是同一条规则、同两个数。
 */
export const FIRST_COOLDOWN_MS = 60_000;

// ---------------------------------------------------------------- 原因：给人看的中文

const HOST_LABEL: [RegExp, string][] = [
  [/push2his\.eastmoney\.com/, "东财历史行情接口"],
  [/(?:\d+\.)?push2(?:delay)?\.eastmoney\.com/, "东财实时接口"],
  [/data\.eastmoney\.com/, "东财数据页"],
  [/datacenter(?:-web)?\.eastmoney\.com/, "东财数据中心"],
  [/eastmoney\.com/, "东财"],
  [/gtimg\.cn|qq\.com/, "腾讯行情接口"],
  [/sina\.(?:com\.cn|cn)|sinajs\.cn/, "新浪行情接口"],
];
/** 一段原始错误归成一类问题：what 是给人看的说法，detail 进括号，blocked = 像是被拦（403 / 502 / 连接被断开） */
function problemOf(t: string): { what: string; detail: string | null; blocked: boolean } | null {
  const proc = /取数进程超时\((\d+)\s*秒\)/.exec(t);
  if (proc) return { what: `取数超过 ${proc[1]} 秒被停止`, detail: null, blocked: false };
  const http = /HTTP\s*(\d{3})\b/i.exec(t);
  if (http) {
    const code = http[1]!;
    if (["403", "451", "502"].includes(code)) return { what: "拒绝访问", detail: `HTTP ${code}`, blocked: true };
    if (code === "429") return { what: "限流", detail: "HTTP 429", blocked: false };
    return { what: "返回错误", detail: `HTTP ${code}`, blocked: false };
  }
  if (/RemoteDisconnected|Connection aborted|ConnectionReset|reset by peer|ECONNRESET/i.test(t)) return { what: "连不上", detail: "连接被对方断开", blocked: true };
  if (/ECONNREFUSED|Connection refused/i.test(t)) return { what: "连不上", detail: "拒绝连接", blocked: true };
  if (/Name or service not known|getaddrinfo|ENOTFOUND|NameResolution/i.test(t)) return { what: "连不上", detail: "域名解析失败", blocked: false };
  if (/timed out|Timeout|ETIMEDOUT/i.test(t)) return { what: "响应超时", detail: null, blocked: false };
  if (/SSLError|CERTIFICATE|certificate verify/i.test(t)) return { what: "连不上", detail: "加密连接出错", blocked: false };
  return null;
}
const hostLabel = (t: string): string | null => {
  const m = /(?:host=['"]?)?((?:[a-z0-9-]+\.)+(?:com\.cn|com|cn))/i.exec(t);
  return m ? HOST_LABEL.find(([re]) => re.test(m[1]!.toLowerCase()))?.[1] ?? null : null;
};
const RAW_HINT = /Error\b|Exception|Traceback|Timeout|timed out|\bHTTP\s*\d{3}|errno|ECONN|ETIMEDOUT|RemoteDisconnected|Connection aborted|取数进程超时/i;
/** 还带着原始错误吗：中文括号里的「（HTTP 502）」这类是已经转过的说明，不算 */
const isRaw = (t: string) => RAW_HINT.test(t.replace(/（[^）]*）/g, ""));
const PREFIX = /^\s*(腾讯|东财 push2|东财数据页转发|东财涨停池接口|东财搜索联想|同花顺|新浪|本机聚合|东财)\s*[：:]\s*/;

/** 一段（同一个来源）的原始错误：按主机分段，各段归类，同一主机标签的合成一句 */
function humanBody(body: string): string {
  const segs = body.split(/;(?=\s*(?:[a-z0-9-]+\.)+(?:com|cn))/i);
  const groups = new Map<string, { label: string | null; whats: string[]; details: string[]; n: number; blocked: boolean; sameAll: boolean }>();
  for (const seg of segs) {
    const p = problemOf(seg);
    if (!p) continue;
    const label = hostLabel(seg);
    const k = label ?? "";
    const g = groups.get(k) ?? { label, whats: [], details: [], n: 0, blocked: false, sameAll: true };
    if (g.n && (g.whats[0] !== p.what || (g.details[0] ?? null) !== p.detail)) g.sameAll = false;
    if (!g.whats.includes(p.what)) g.whats.push(p.what);
    if (p.detail && !g.details.includes(p.detail)) g.details.push(p.detail);
    g.n++; g.blocked ||= p.blocked;
    groups.set(k, g);
  }
  if (!groups.size) {
    const rest = body.replace(/\b[A-Za-z_.]*(?:Error|Exception|Timeout)\s*:\s*/g, "").replace(/\(\s*['"(].*$/, "")
      .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{1,6}\b/gi, "").replace(/^\s*(?:eastmoney|tencent|sina|ths|baidu)\s+/i, "")
      .replace(/[\s:：;；,，]+$/, "").replace(/\s+/g, " ").trim();
    // 剩下的没有中文说明（多半是源站改了格式、程序读不出）：不把英文异常摆上页面
    if (!/[\u4e00-\u9fff]/.test(rest)) return "源站返回的数据读不出（多半是源站改了格式，原始报错在日志里）";
    return rest.slice(0, 120);
  }
  return [...groups.values()].map((g) => {
    const extra = [...g.details, ...(g.n > 1 && g.sameAll ? [`${g.n} 台主机都一样`] : [])];
    const hint = g.blocked && g.label?.startsWith("东财") ? "，多半是本机网络出口不在大陆" : "";
    return `${g.label ?? ""}${g.whats.join(" / ")}${extra.length ? `（${extra.join("，")}）` : ""}${hint}`;
  }).join("；");
}

/**
 * 源站失败的原始原因（Python 异常、HTTP 码、超时）→ 给人看的一句中文。所有源状态的原因都过这一道（记录、候补列表、体检、页面）。
 * 已经是中文说明的原样返回；「东财 push2：…；东财数据页转发：…」这种候补拼起来的逐段转。原始文本由 recordSource 写进日志（source-errors.log），不上页面。
 */
export function humanReason(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).replace(/\s+/g, " ").trim();
  if (!text) return null;
  if (!isRaw(text)) return text.slice(0, 240);
  const chunks = text.split(/[；;](?=\s*(?:腾讯|东财 push2|东财数据页转发|东财涨停池接口|东财搜索联想|同花顺|新浪|本机聚合|东财)\s*[：:])/);
  return chunks.map((c) => {
    const pm = PREFIX.exec(c);
    let body = pm ? c.slice(pm[0].length) : c;
    const cool = /[；;]?\s*冷却到 (\d{1,2}:\d{2})\s*$/.exec(body);
    if (cool) body = body.slice(0, cool.index);
    // 「这次没取到：」这类中文引子留着
    const lead = /^([^A-Za-z]{1,12}?[：:])\s*(?=.*(?:Error|HTTP|取数进程|timed out|Timeout))/.exec(body);
    if (lead) body = body.slice(lead[0].length);
    const out = lead || PREFIX.test(body) ? humanReason(body) ?? "" : isRaw(body) ? humanBody(body) : body.trim();
    return `${pm ? `${pm[1]}：` : ""}${lead ? lead[1] : ""}${out}${cool ? `；冷却到 ${cool[1]}` : ""}`;
  }).join("；").slice(0, 240);
}

/** 原始原因写进日志（不上页面）：每行一条，超过 512KB 时只留后一半 */
export const errorLogFile = (dataRoot: string) => path.join(dataRoot, "shortline", "source-errors.log");
function logRaw(dataRoot: string, source: SourceId, iface: Iface, raw: string, nowMs: number): void {
  try {
    const f = errorLogFile(dataRoot);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    try { const st = fs.statSync(f); if (st.size > 512 * 1024) { const keep = fs.readFileSync(f, "utf8").slice(-256 * 1024); fs.writeFileSync(f, keep.slice(keep.indexOf("\n") + 1), { mode: 0o600 }); } } catch { /* 还没有日志 */ }
    fs.appendFileSync(f, `${new Date(nowMs).toISOString()}\t${source}\t${iface}\t${raw.replace(/\s+/g, " ").slice(0, 2000)}\n`, { mode: 0o600 });
  } catch { /* 日志写不进去不影响取数 */ }
}

export interface SourceRecord {
  source: SourceId; iface: Iface;
  ok: boolean;
  /** 最近一次请求的时间（ISO） */
  at: string;
  reason: string | null;
  /** 连续失败次数 */
  fails: number;
  last_ok_at: string | null;
  /** 冷却到什么时候（ISO）；没在冷却是 null（内容不全的失败不进冷却） */
  cool_until: string | null;
  /** 这次失败后实际改用了哪个源（同一接口后面的候补成功时补上） */
  fallback_to: SourceId | null;
  /** 失败是哪一类：broken 坏了 / incomplete 内容不全（成功时没有这个字段） */
  fault?: "broken" | "incomplete";
}
/** cooling() 的结果：演练关掉的来源也当作暂时不可用，drill 为 true、cool_until 是演练到期时间 */
export type Unavailable = SourceRecord & { drill?: boolean };
interface Store { mem: Map<string, SourceRecord>; fileStamp: number; file: Map<string, SourceRecord>; savedAt: number; dirty: boolean }

const stores = new Map<string, Store>();
export const statusFile = (dataRoot: string) => path.join(dataRoot, "shortline", "source-status.json");
const keyOf = (s: SourceId, i: Iface) => `${s}|${i}`;
const SAVE_EVERY_MS = 10_000;

function storeOf(dataRoot: string): Store {
  let s = stores.get(dataRoot);
  if (!s) { s = { mem: new Map(), fileStamp: -1, file: new Map(), savedAt: 0, dirty: false }; stores.set(dataRoot, s); }
  let stamp = 0;
  try { stamp = fs.statSync(statusFile(dataRoot)).mtimeMs; } catch { stamp = 0; }
  if (stamp !== s.fileStamp) {
    s.fileStamp = stamp;
    s.file = new Map();
    try {
      const j = JSON.parse(fs.readFileSync(statusFile(dataRoot), "utf8")) as { rows?: SourceRecord[] };
      for (const r of j.rows ?? []) if (r && typeof r.source === "string" && typeof r.iface === "string" && typeof r.at === "string") s.file.set(keyOf(r.source, r.iface), r);
    } catch { /* 还没有记录或读不出：从空的开始 */ }
  }
  return s;
}

/**
 * 内存里的和文件里的（另一个进程写的）合起来，同一个「源 + 接口」取时间新的那条。
 * 比此刻还晚一个冷却以上的不算：那是电脑的钟走快过、后来校准回来了，认它的话这个来源要一直歇到那一刻，新记的也都排在它后面。
 */
function merged(s: Store, nowMs: number): Map<string, SourceRecord> {
  const out = new Map<string, SourceRecord>(), late = new Date(nowMs + COOLDOWN_MS).toISOString();
  for (const rows of [s.file, s.mem]) for (const [k, r] of rows) { const f = out.get(k); if (r.at <= late && (!f || f.at <= r.at)) out.set(k, r); }
  return out;
}

function save(dataRoot: string, s: Store, nowMs: number, force = false): void {
  if (!s.dirty || (!force && nowMs - s.savedAt < SAVE_EVERY_MS)) return;
  try {
    const rows = [...merged(storeOf(dataRoot), nowMs).values()].sort((a, b) => a.source.localeCompare(b.source) || a.iface.localeCompare(b.iface));
    writePrivateJson(statusFile(dataRoot), { schema: 1, updated_at: new Date(nowMs).toISOString(), cooldown_ms: COOLDOWN_MS, rows });
    s.savedAt = nowMs; s.dirty = false;
    try { s.fileStamp = fs.statSync(statusFile(dataRoot)).mtimeMs; s.file = new Map(rows.map((r) => [keyOf(r.source, r.iface), r])); } catch { /* 下次再读 */ }
  } catch { /* 观测写不进去不影响取数 */ }
}

/** 上一次坏了歇到几点；上一次取到了、内容不全、没记过 = null */
const restUntil = (r: SourceRecord | null | undefined): number | null => (r && !r.ok && r.cool_until ? Date.parse(r.cool_until) : null);

/** 这一次的坏和前一次是不是同一阵：冷却还没到点又报来一次，是歇之前就发出去的，不算又坏一次 */
const sameSpell = (prev: SourceRecord | null | undefined, nowMs: number): boolean => (restUntil(prev) ?? 0) > nowMs;

/** 这一次坏了歇多久：头一回 1 分钟；歇完再试还坏 5 分钟；同一阵里跟着断的，照这一阵的 */
function restMs(prev: SourceRecord | null | undefined, nowMs: number): number {
  const until = restUntil(prev);
  if (until === null) return FIRST_COOLDOWN_MS;
  return until > nowMs ? until - Date.parse(prev!.at) : COOLDOWN_MS;
}

/**
 * 记一次结果，并按小时记进 Core 的统计。ok 清掉冷却；broken 记失败、进冷却（歇多久见 restMs）；incomplete 记失败、不进冷却；
 * not_available / bad_params 不算失败，状态不变（返回原来那条）。原因带演练标记的失败（演练关掉的来源）什么都不记。
 * 状态翻转时立刻落盘，否则至多 10 秒落一次。
 */
export function recordSource(dataRoot: string, source: SourceId, iface: Iface, outcome: SourceOutcome, reason: string | null = null, nowMs = Date.now()): SourceRecord | null {
  const prev = merged(storeOf(dataRoot), nowMs).get(keyOf(source, iface)) ?? null;
  if ((outcome === "broken" || outcome === "incomplete") && reason?.includes(DRILL_MARK)) return prev;
  if (outcome !== "broken" || !sameSpell(prev, nowMs)) recordSourceHour(dataRoot, source, iface, outcome, new Date(nowMs));
  return updateRecord(dataRoot, source, iface, outcome, reason, nowMs);
}

/** 只改来源状态，不记按小时的统计（来源尝试的那份由 Core 记） */
function updateRecord(dataRoot: string, source: SourceId, iface: Iface, outcome: SourceOutcome, reason: string | null, nowMs: number): SourceRecord | null {
  const s = storeOf(dataRoot);
  const prev = merged(s, nowMs).get(keyOf(source, iface));
  if (outcome === "not_available" || outcome === "bad_params") return prev ?? null;
  const ok = outcome === "ok";
  const at = new Date(nowMs).toISOString();
  if (!ok && reason && humanReason(reason) !== reason) logRaw(dataRoot, source, iface, reason, nowMs);
  const rec: SourceRecord = ok
    ? { source, iface, ok: true, at, reason: null, fails: 0, last_ok_at: at, cool_until: null, fallback_to: null }
    : { source, iface, ok: false, at, reason: humanReason(reason) ?? (outcome === "incomplete" ? "内容不全" : "原因不明"), fails: (prev && !prev.ok ? prev.fails : 0) + (outcome === "broken" && sameSpell(prev, nowMs) ? 0 : 1), last_ok_at: prev?.last_ok_at ?? null,
      cool_until: outcome === "broken" ? new Date(nowMs + restMs(prev, nowMs)).toISOString() : null, fallback_to: null, fault: outcome === "incomplete" ? "incomplete" : "broken" };
  s.mem.set(keyOf(source, iface), rec);
  s.dirty = true;
  save(dataRoot, s, nowMs, !prev || prev.ok !== ok);
  return rec;
}

/**
 * 取数层 / 工具报来的来源尝试（Core 的 source_health.ts 转来，按小时的统计由 Core 记）记进这里的来源状态：
 * ok 记成功，同一接口排在它前面没取到的（坏了、内容不全、冷却中、演练关掉）补上「已改用它」；broken 记失败并进冷却；
 * incomplete 记失败、不进冷却；not_available / bad_params 不算失败、cooling / disabled 没去取，状态都不变。编号不认识的只留在按小时的统计里。
 * 返回同一阵里跟着断的那几条，Core 不再另算一次。
 */
export function noteAttempts(dataRoot: string, attempts: readonly SourceAttempt[], now: Date = new Date()): SourceAttempt[] {
  const nowMs = now.getTime();
  const same: SourceAttempt[] = [];
  const before = new Map<Iface, SourceId[]>();
  const push = (iface: Iface, s: SourceId) => { const a = before.get(iface) ?? []; if (!a.includes(s)) a.push(s); before.set(iface, a); };
  for (const a of attempts) {
    if (!isSourceId(a.source) || !isIface(a.iface)) continue;
    const { source, iface } = a;
    if (a.outcome === "ok") {
      updateRecord(dataRoot, source, iface, "ok", null, nowMs);
      for (const f of before.get(iface) ?? []) if (f !== source) noteFallback(dataRoot, f, iface, source, nowMs);
    } else if (a.outcome === "broken" || a.outcome === "incomplete") {
      if (!a.note.includes(DRILL_MARK)) {
        if (a.outcome === "broken" && sameSpell(merged(storeOf(dataRoot), nowMs).get(keyOf(source, iface)), nowMs)) same.push(a);
        updateRecord(dataRoot, source, iface, a.outcome, a.note || null, nowMs);
      }
      push(iface, source);
    } else if (a.outcome === "cooling" || a.outcome === "disabled") push(iface, source);
  }
  return same;
}

/** 失败的源后来由谁顶上：只改还在失败状态的那条 */
export function noteFallback(dataRoot: string, failed: SourceId, iface: Iface, used: SourceId, nowMs = Date.now()): void {
  const s = storeOf(dataRoot);
  const r = merged(s, nowMs).get(keyOf(failed, iface));
  if (!r || r.ok || r.fallback_to === used) return;
  s.mem.set(keyOf(failed, iface), { ...r, fallback_to: used });
  s.dirty = true;
  save(dataRoot, s, nowMs, true);
}

/** 这个源的这个接口此刻能不能用：在冷却里返回那条记录；演练关掉了返回一条 drill 为 true 的（不落盘） */
export function cooling(dataRoot: string, source: SourceId, iface: Iface, nowMs = Date.now()): Unavailable | null {
  const group = drillGroupOf(source);
  const drill = group ? drillOf(dataRoot, group, nowMs) : null;
  if (drill) {
    return { source, iface, ok: false, at: new Date(nowMs).toISOString(), reason: drillText(drill), fails: 0, last_ok_at: null, cool_until: drill.until, fallback_to: null, drill: true };
  }
  const r = merged(storeOf(dataRoot), nowMs).get(keyOf(source, iface));
  return r && !r.ok && r.cool_until && Date.parse(r.cool_until) > nowMs ? r : null;
}

export function sourceRecords(dataRoot: string, nowMs = Date.now()): SourceRecord[] {
  return [...merged(storeOf(dataRoot), nowMs).values()].sort((a, b) => a.iface.localeCompare(b.iface) || a.source.localeCompare(b.source));
}

const hm = (iso: string | null) => {
  if (!iso) return "";
  return dateFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
};

/** 给人看的一行：「东财 push2 · 逐只主力净额：不可用，东财实时接口拒绝访问（HTTP 502），多半是本机网络出口不在大陆；12:03 起冷却到 12:08；已改用东财数据页转发」 */
export function describeRecord(r: SourceRecord, nowMs = Date.now()): string {
  const head = `${SOURCE_LABEL[r.source]} · ${IFACE_LABEL[r.iface]}`;
  if (r.ok) return `${head}：可用（${hm(r.at)} 取到）`;
  const used = r.fallback_to ? `；已改用${SOURCE_LABEL[r.fallback_to]}` : "";
  if (r.fault === "incomplete") return `${head}：内容不全，${humanReason(r.reason) ?? "原因不明"}（${hm(r.at)} 那次）${used}`;
  const cool = r.cool_until && Date.parse(r.cool_until) > nowMs ? `；${hm(r.at)} 起冷却到 ${hm(r.cool_until)}` : `；${hm(r.at)} 那次没取到`;
  return `${head}：不可用，${humanReason(r.reason) ?? "原因不明"}${cool}${used}`;
}

// ---------------------------------------------------------------- 按顺序试

export interface Tried { source: SourceId; label: string; state: "used" | "failed" | "cooling" | "skipped"; reason: string | null }
export interface StepResult<T> { data: T; used: SourceId; errors?: Partial<Record<SourceId, string>> }
export interface Step<T> {
  /** 这一步能走哪几个源（一个调用可能内部换几条路，比如东财数据页转发 → push2） */
  sources: SourceId[];
  /** allowed = sources 里没在冷却的；返回 null 表示这一步取到了但不能用（比如日期不对），原因写在 why 里 */
  run: (allowed: SourceId[]) => Promise<StepResult<T> | { none: string; errors?: Partial<Record<SourceId, string>> }>;
  /** 不能走这一步的原因（比如没有对应的板块代码）；给了就直接跳过 */
  skip?: string | null;
}
export interface ChainResult<T> { data: T | null; used: SourceId | null; tried: Tried[]; reason: string | null }

/** 一步失败时带上每个源各自的原因 */
export class SourceStepError extends Error {
  readonly errors: Partial<Record<SourceId, string>>;
  constructor(message: string, errors: Partial<Record<SourceId, string>>) { super(message); this.errors = errors; }
}
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 600) || "原因不明";

/**
 * 按顺序试几步：冷却中的源跳过（写明还冷却到几点），一步成功就停；成功的源记成功，失败的记失败并进冷却，
 * 失败的那几个再补上「已改用谁」。都没取到时 data 为 null，reason 把每个源为什么不行连起来。
 */
export async function runChain<T>(dataRoot: string, iface: Iface, steps: Step<T>[], nowMs: () => number = Date.now): Promise<ChainResult<T>> {
  const tried: Tried[] = [];
  const failedSources: SourceId[] = [];
  for (const step of steps) {
    if (step.skip) { for (const s of step.sources) tried.push({ source: s, label: SOURCE_LABEL[s], state: "skipped", reason: step.skip }); continue; }
    const allowed: SourceId[] = [];
    for (const s of step.sources) {
      const c = cooling(dataRoot, s, iface, nowMs());
      if (c) { tried.push({ source: s, label: SOURCE_LABEL[s], state: "cooling", reason: c.drill ? c.reason : `${humanReason(c.reason) ?? "上次没取到"}；冷却到 ${hm(c.cool_until)}` }); failedSources.push(s); }
      else allowed.push(s);
    }
    if (!allowed.length) continue;
    let res: StepResult<T> | { none: string; errors?: Partial<Record<SourceId, string>> };
    try { res = await step.run(allowed); }
    catch (e) {
      const errs = e instanceof SourceStepError ? e.errors : {};
      for (const s of allowed) {
        const r0 = errs[s] ?? why(e);
        recordSource(dataRoot, s, iface, "broken", r0, nowMs());
        const r = humanReason(r0) ?? "原因不明";
        tried.push({ source: s, label: SOURCE_LABEL[s], state: "failed", reason: r });
        failedSources.push(s);
      }
      continue;
    }
    for (const [s, r] of Object.entries(res.errors ?? {}) as [SourceId, string][]) {
      if (!allowed.includes(s)) continue;
      recordSource(dataRoot, s, iface, "broken", r, nowMs());
      tried.push({ source: s, label: SOURCE_LABEL[s], state: "failed", reason: humanReason(r) });
      failedSources.push(s);
    }
    if ("none" in res) {
      const left = allowed.filter((s) => !(s in (res.errors ?? {})));
      // 取到了但不能用（日期不对之类）：不算源坏了，不进冷却（按小时记成「数据还没有」）
      for (const s of left) { recordSource(dataRoot, s, iface, "not_available", res.none, nowMs()); tried.push({ source: s, label: SOURCE_LABEL[s], state: "failed", reason: res.none }); }
      continue;
    }
    recordSource(dataRoot, res.used, iface, "ok", null, nowMs());
    for (const f of failedSources) noteFallback(dataRoot, f, iface, res.used, nowMs());
    tried.push({ source: res.used, label: SOURCE_LABEL[res.used], state: "used", reason: null });
    return { data: res.data, used: res.used, tried, reason: null };
  }
  return { data: null, used: null, tried, reason: tried.length ? tried.map((t) => `${t.label}：${t.reason ?? "没取到"}`).join("；") : "没有可用的源" };
}

/** 测试用 */
export function resetSourceStatus(): void { stores.clear(); }
export function flushSourceStatus(dataRoot: string, nowMs = Date.now()): void { const s = stores.get(dataRoot); if (s) save(dataRoot, s, nowMs, true); }
