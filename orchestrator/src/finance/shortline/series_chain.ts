/**
 * 板块指数 / 个股的分时、日线、分钟主力净流入，按「腾讯 → 东财 push2」先后候补取。盯盘点开题材 / 个股（watch_themes.ts 的 detail）
 * 和个股抽屉、个股页的分时（stock_dossier.ts 的 stock_minute）走的是这同一条链：同样的先后、同样的冷却、同样的成败记录（source_fallback.ts）。
 *
 * - 一样一样地候补：腾讯一次把要的几样取了，缺哪样再问东财要哪样；冷却中的源跳过（冷却按「源 + 接口」算，不按代码）。
 * - 源站回得好好的、只是没有这只 / 这一天的（代码不对、停牌、北交所没有分钟主力资金，或开盘前还没发布；取数层报 DataNotAvailable / NotYetPublished）：照样问下一家，
 *   但不算源坏了 —— 只记成「还没有」，不算失败、不进冷却，免得点开一只停牌股就让所有票、所有题材都绕开腾讯。
 * - 演练关掉的来源（source_drill.ts）和冷却中的一样跳过，原因写演练。
 * - 一批代码一次问（个股分时后台推送一轮几十只）：每批最多 SERIES_CODES_MAX 只；成败按「这一步、这一样」记一次，有一只取到就算源可用。
 * - `only`：某一样只走哪几个源。口径对不上的源不能当候补（个股分时的主力净流入只用腾讯：东财的主力按它自己的大小单阈值算）。
 */
import { noteFallbackText } from "../../fallback_notes.ts";
import type { fetchEndpoint, FetchResult, ServiceContext } from "../../service.ts";
import { failedNote } from "../schedule.ts";
import { DRILL_MARK } from "../source_drill.ts";
import { cooling, humanReason, noteFallback, recordSource, SOURCE_LABEL, type SourceId, type Tried } from "./source_fallback.ts";
import { sharesPerVolume } from "./theme_calc.ts";

export type SeriesPart = "minute" | "kline" | "fund";
/** 端点一次最多几只（注册表 arg_array_limits.codes） */
export const SERIES_CODES_MAX = 12;

/** 累计成交量：腾讯科创板是股、别的是手；东财一律是手。avg 只有东财个股带（它自己算的当日均价） */
export interface SeriesMinutePoint { time: string; price: number; volume_cum: number | null; amount_cum?: number; avg?: number }
export interface SeriesBoard {
  code: string; errors: Record<string, string>;
  minute?: { date: string; prev_close: number | null; points: SeriesMinutePoint[] };
  fund?: { date: string; points: { time: string; main_net_yuan: number | null; super_net_yuan: number | null; big_net_yuan: number | null }[] };
  kline?: { bars: { date: string; open: number; close: number; high: number; low: number; volume: number | null }[] };
}
export interface SeriesResult { boards: SeriesBoard[] }

type Req = Parameters<typeof fetchEndpoint>[1];
export type SeriesFetch = (ctx: ServiceContext, req: Req) => Promise<Pick<FetchResult, "envelope"> & Partial<Pick<FetchResult, "fetched_at">>>;

/** 要取的一个对象：腾讯、东财各自的代码；哪家没有就跳过那家（东财没有时写 emWhy）。label 是给人看的名字，用了候补时写进这一屏的候补说明 */
export interface SeriesItem { tx: string | null; em: string | null; emWhy?: string; label?: string }
const PART_LABEL: Record<SeriesPart, string> = { minute: "分时", kline: "日线", fund: "分钟主力净流入" };
export interface SeriesGot { board: SeriesBoard; source: SourceId; fetched_at: string | null }
export interface SeriesOutcome {
  got: Partial<Record<SeriesPart, SeriesGot>>;
  /** 每一样按先后试了谁、各自怎样 */
  tried: Record<SeriesPart, Tried[]>;
  /** 没取到的那几样：每家为什么不行，连成一句 */
  why: Partial<Record<SeriesPart, string>>;
}
export interface SeriesOpts extends Pick<Req, "consistency" | "priority"> {
  /** 某一样只走这几个源；不给 = 都走 */
  only?: Partial<Record<SeriesPart, readonly SourceId[]>>;
  /** 日线要几根 */
  count?: number;
}

interface Step { source: SourceId; endpoint: string; code: (it: SeriesItem) => string | null; skip: (it: SeriesItem) => string }
const STEPS: readonly Step[] = [
  { source: "tencent", endpoint: "tx_board_series", code: (it) => it.tx, skip: () => "腾讯没有这个板块（东财独有的题材）" },
  { source: "em_push2", endpoint: "em_board_series", code: (it) => it.em, skip: (it) => it.emWhy ?? "没有对应的东财板块" },
];

const NO_DATA = /^(?:DataNotAvailable|NotYetPublished):\s*/;
const failed = (env: unknown) => !env || typeof env !== "object" || (env as { status?: unknown }).status === "failed";
const resultOf = (env: unknown): SeriesResult | null => {
  const r = (env as { extra?: { result?: unknown } } | null)?.extra?.result;
  return r && typeof r === "object" && Array.isArray((r as SeriesResult).boards) ? (r as SeriesResult) : null;
};
/** 整份信封没取到是因为源站说「没有这只 / 这一天的数据」（不是源站坏了）：那句话；别的情况 null */
export function noDataOf(env: unknown): string | null {
  if (!failed(env)) return null;
  const errs = (env as { errors?: unknown } | null)?.errors;
  const first = Array.isArray(errs) ? errs.find((x): x is { error?: unknown } => !!x && typeof x === "object") : undefined;
  const msg = typeof first?.error === "string" ? first.error : "";
  return NO_DATA.test(msg) ? msg.replace(NO_DATA, "").trim() || "没有数据" : null;
}
/** 整份信封没取到：原因，和它是不是「没有数据」 */
function envelopeError(env: unknown): { text: string; none: boolean } {
  const none = noDataOf(env);
  return none !== null ? { text: none, none: true } : { text: failedNote(env) || "序列没取到", none: false };
}
const whyOf = (t: Tried) => (t.state === "cooling" ? (t.reason?.includes(DRILL_MARK) ? t.reason : `${t.label}在冷却：${t.reason ?? "上次没取到"}`) : t.state === "skipped" ? t.reason ?? `${t.label}不适用` : `${t.label}：${t.reason ?? "没取到"}`);
const noteFallbackSafe = (dataRoot: string, failedSrc: SourceId, part: SeriesPart, used: SourceId, nowMs: number) => { try { noteFallback(dataRoot, failedSrc, part, used, nowMs); } catch { /* 只是记录 */ } };

/** 按先后候补取一批对象的几样序列；结果和 items 一一对应。只有取消时抛错，别的都写进 tried / why */
export async function seriesChain(ctx: ServiceContext, items: readonly SeriesItem[], parts: readonly SeriesPart[], fetch: SeriesFetch, signal: AbortSignal, nowMs: number, opts: SeriesOpts = {}): Promise<SeriesOutcome[]> {
  const out: SeriesOutcome[] = items.map(() => ({ got: {}, tried: { minute: [], kline: [], fund: [] }, why: {} }));
  const failedBy = items.map(() => ({}) as Partial<Record<SeriesPart, SourceId[]>>);
  for (const step of STEPS) {
    const { source } = step, label = SOURCE_LABEL[source];
    const allowed = (p: SeriesPart) => !opts.only?.[p] || opts.only[p]!.includes(source);
    const coolMemo = new Map<SeriesPart, string | null>();
    const coolOf = (p: SeriesPart): string | null => {
      if (!coolMemo.has(p)) { const c = cooling(ctx.dataRoot, source, p, nowMs); coolMemo.set(p, c ? humanReason(c.reason) ?? "上次没取到" : null); }
      return coolMemo.get(p)!;
    };
    // 这一步问哪几只、各要哪几样：要的一样的放一起问
    const groups = new Map<string, number[]>();
    items.forEach((it, i) => {
      const o = out[i]!;
      const left = parts.filter((p) => !o.got[p] && allowed(p));
      if (!left.length) return;
      if (!step.code(it)) { for (const p of left) o.tried[p].push({ source, label, state: "skipped", reason: step.skip(it) }); return; }
      const want = left.filter((p) => {
        const c = coolOf(p);
        if (c !== null) o.tried[p].push({ source, label, state: "cooling", reason: c });
        return c === null;
      });
      if (want.length) groups.set(want.join(","), [...(groups.get(want.join(",")) ?? []), i]);
    });
    const ok = new Set<SeriesPart>(), broke = new Map<SeriesPart, string>(), nodata = new Map<SeriesPart, string>();
    for (const [key, idx] of groups) {
      const want = key.split(",") as SeriesPart[];
      const codes = [...new Set(idx.map((i) => step.code(items[i]!)!))];
      for (let from = 0; from < codes.length; from += SERIES_CODES_MAX) {
        const chunk = codes.slice(from, from + SERIES_CODES_MAX);
        const boards = new Map<string, SeriesBoard>();
        let err: { text: string; none: boolean } | null = null, fetchedAt: string | null = null;
        try {
          const r = await fetch(ctx, {
            endpoint: step.endpoint, args: { codes: chunk, parts: want, ...(opts.count ? { count: opts.count } : {}) }, signal,
            ...(opts.consistency ? { consistency: opts.consistency } : {}), ...(opts.priority ? { priority: opts.priority } : {}),
          });
          const res = resultOf(r.envelope);
          if (failed(r.envelope) || !res) err = envelopeError(r.envelope);
          else for (const b of res.boards) boards.set(b.code, b);
          fetchedAt = r.fetched_at ?? null;
        } catch (e) {
          if (signal.aborted) throw e;
          err = { text: (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 600) || "序列没取到", none: false };
        }
        for (const i of idx) {
          const code = step.code(items[i]!)!;
          if (!chunk.includes(code)) continue;
          const b = boards.get(code), o = out[i]!;
          for (const p of want) {
            if (b?.[p]) {
              o.got[p] = { board: b, source, fetched_at: fetchedAt };
              o.tried[p].push({ source, label, state: "used", reason: null });
              ok.add(p);
              continue;
            }
            const raw = b ? b.errors?.[p] || "没取到" : err?.text ?? "没取到";
            const none = b ? NO_DATA.test(raw) : !!err?.none;
            o.tried[p].push({ source, label, state: "failed", reason: humanReason(raw.replace(NO_DATA, "")) ?? "没取到" });
            if (none) { if (!nodata.has(p)) nodata.set(p, raw.replace(NO_DATA, "")); continue; }
            if (!broke.has(p)) broke.set(p, raw);
            (failedBy[i]![p] ??= []).push(source);
          }
        }
      }
    }
    for (const p of parts) {
      if (ok.has(p)) recordSource(ctx.dataRoot, source, p, "ok", null, nowMs);
      else if (broke.has(p)) recordSource(ctx.dataRoot, source, p, "broken", broke.get(p)!, nowMs);
      else if (nodata.has(p)) recordSource(ctx.dataRoot, source, p, "not_available", nodata.get(p)!, nowMs);
    }
    // 前面没取到的那家，补上「已改用谁」
    out.forEach((o, i) => { for (const p of parts) if (o.got[p]?.source === source) for (const f of failedBy[i]![p] ?? []) noteFallbackSafe(ctx.dataRoot, f, p, source, nowMs); });
  }
  for (const o of out) for (const p of parts) if (!o.got[p]) o.why[p] = o.tried[p].map(whyOf).join("；") || "没取到";
  // 前面的源没取到、用了后面的：这一屏的候补说明记一句（页面在数据状态那里写「用了候补」）
  items.forEach((it, i) => {
    for (const p of parts) {
      const got = out[i]!.got[p];
      const before = out[i]!.tried[p].filter((t) => (t.state === "failed" || t.state === "cooling") && t.source !== got?.source);
      // 给人看的只写哪一家（「东财 push2」写成「东财」）
      const vendor = (s: SourceId) => SOURCE_LABEL[s].replace(/\s.*$/, "");
      if (got && before.length) noteFallbackText(`${it.label ?? it.tx ?? it.em ?? ""} ${PART_LABEL[p]}：${[...new Set(before.map((t) => vendor(t.source)))].join("、")}没取到，用的${vendor(got.source)}`);
    }
  });
  return out;
}

// ---------------------------------------------------------------- 个股分时：两家对齐成同一个口径

/**
 * 分时刻度：09:30–11:30、13:01–15:00，共 241 分钟（和页面的分时图一样）。两家的 09:30 那一笔都含 09:25 集合竞价的成交（2026-12-16 实测量额一致）；
 * 腾讯另给 13:00（和 11:30 一模一样的一笔）和 15:06–15:30 的盘后固定价格交易，东财不给 —— 两家都只留这 241 分钟。
 */
export const onMinuteAxis = (t: string) => (t >= "09:30" && t <= "11:30") || (t > "13:00" && t <= "15:00");

export interface StockMinuteLine { date: string | null; prev_close: number | null; points: { time: string; price: number | null; avg: number | null }[]; gaps: string[] }

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * 一只票的分时 → 价、均价、昨收（出自同一家，不拿别家补）。两家逐分钟比过（2026-12-16 沪主板、深主板、创业板、科创板、北交所各几只）：
 * 价、昨收一模一样；均价腾讯按「累计成交额 ÷ 累计股数」算（成交量单位按当天数据判，科创板是股、别的是手，见 sharesPerVolume），
 * 东财用它自己给的均价（和腾讯这样算的逐分钟差不过 0.001 元；不拿东财按手取整的成交量自己除，成交少的票会差到 0.2%）。
 * 北交所腾讯分时不给成交额，没有均价；东财有。一整天没有成交（停牌、还没开盘）不画线，写明。
 */
export function stockMinuteLine(board: SeriesBoard, source: SourceId): StockMinuteLine {
  const minute = board.minute;
  const date = typeof minute?.date === "string" && minute.date ? minute.date : null;
  const prev = num(minute?.prev_close);
  const rows = (Array.isArray(minute?.points) ? minute.points : []).filter((p) => typeof p?.time === "string" && onMinuteAxis(p.time.slice(0, 5)));
  if (!rows.length) return { date, prev_close: prev, points: [], gaps: ["分时里没有交易时段的点"] };
  if (!rows.some((p) => (num(p.volume_cum) ?? 0) > 0)) return { date, prev_close: prev, points: [], gaps: ["这一天没有成交（停牌，或还没开盘）"] };
  const gaps: string[] = [];
  let avgOf: (p: SeriesMinutePoint) => number | null;
  if (source === "em_push2") {
    avgOf = (p) => ((num(p.volume_cum) ?? 0) > 0 && (num(p.avg) ?? 0) > 0 ? p.avg! : null);
    if (!rows.some((p) => num(p.avg) !== null)) gaps.push("均价没画：东财分时没给均价");
  } else {
    const per = sharesPerVolume(rows.map((p) => ({ price: num(p.price), volume_cum: num(p.volume_cum), amount_cum: num(p.amount_cum) })));
    if (per === null) gaps.push(rows.some((p) => num(p.amount_cum) !== null) ? "均价没画：成交额 ÷ 成交量按手、按股算都不在当天价格范围里" : "均价没画：腾讯分时没给成交额");
    avgOf = (p) => {
      const vol = num(p.volume_cum), amount = num(p.amount_cum);
      return per !== null && amount !== null && vol !== null && vol > 0 ? Math.round((amount / (vol * per)) * 1000) / 1000 : null;
    };
  }
  return { date, prev_close: prev, points: rows.map((p) => ({ time: p.time.slice(0, 5), price: num(p.price), avg: avgOf(p) })), gaps };
}
