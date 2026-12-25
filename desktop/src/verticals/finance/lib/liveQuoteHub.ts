/**
 * 同一页上几处轮询行情（侧栏自选、自选页、个股页的可比……）合成一条：代码取并集，一次请求，各拿各的那几只。
 *
 * - 刚打开、名单变了、点了刷新：要一次整份（休市的也取）。同一刻打开的几处合成一次；在路上的那次已经包含要的代码就并进去，
 *   不包含的马上另发一次，不排队等别人的。
 * - 开着自动取的：开盘的那几只取完隔 everyMs 再取。没取到以后隔多久、被拒、限流、页面藏起来，走全站那一套（pollLoop.ts）。
 * - 没开自动取的只取要的那一次，没取到也不自己重试，由用户点刷新。
 */
import { deniedByServer } from "./accessGate.ts";
import { pollWhileVisible } from "./pollLoop.ts";

/** 接口一次最多收多少只（后端 live_quotes.ts 的 LIVE_QUOTES_MAX），多了分几次 */
export const QUOTES_PER_REQUEST = 200;
/** 都休市时隔多久看一次开盘没有（不发请求） */
const IDLE_MS = 10_000;

export interface QuoteFailureInfo { failures: number; denied: boolean; error: unknown }
export interface QuoteSink<Q> {
  /** 取到了。`asked` = 这次只问了这几只（开盘的）；不给 = 整份 */
  got(quotes: Record<string, Q>, asked?: readonly string[]): void;
  failed(info: QuoteFailureInfo, asked?: readonly string[]): void;
  busy(on: boolean): void;
  polling(on: boolean): void;
}
export interface QuoteSeat {
  /** 名单变了：换上新的，要一次整份 */
  want(codes: readonly string[]): void;
  /** 开关自动取 */
  live(on: boolean): void;
  /** 用户点的刷新：一定重新取，不并进在路上的，也不等限流和退避 */
  refresh(): void;
  leave(): void;
}

export interface QuoteHubOptions<Q> {
  fetch(codes: string[]): Promise<Record<string, Q>>;
  /** 其中此刻开盘的 */
  trading(codes: readonly string[]): readonly string[];
  /** 每次取到的交出去（写回全站共用的报价缓存） */
  publish(quotes: Record<string, Q>): void;
  everyMs: number;
}

interface Seat<Q> { codes: readonly string[]; version: number; live: boolean; sink: QuoteSink<Q>; failures: number; retry: boolean; flights: number }
interface Job<Q> { seat: Seat<Q>; version: number; asked?: readonly string[] }
interface Flight<Q> { codes: Set<string>; jobs: Job<Q>[] }

export function createQuoteHub<Q>(o: QuoteHubOptions<Q>) {
  const seats = new Set<Seat<Q>>();
  /** 等着要整份的；值 = 是不是用户点的刷新 */
  const needs = new Map<Seat<Q>, boolean>();
  const flights = new Set<Flight<Q>>();
  let loop: ReturnType<typeof pollWhileVisible> | null = null;
  let queued = false;
  /** 刚有一处打开了自动取：别等到下一次心跳 */
  let turnedOn = false;

  const covers = (f: Flight<Q>, codes: readonly string[]) => codes.every((c) => f.codes.has(c));
  const pick = (all: Record<string, Q>, codes: readonly string[]) => Object.fromEntries(codes.filter((c) => c in all).map((c) => [c, all[c]!]));
  const enter = (job: Job<Q>) => { job.seat.flights += 1; job.seat.sink.busy(true); };

  /** 发一次请求，结果分给各处。没取到时抛错 */
  async function send(jobs: Job<Q>[]): Promise<void> {
    const codes = [...new Set(jobs.flatMap((j) => [...(j.asked ?? j.seat.codes)]))];
    const flight: Flight<Q> = { codes: new Set(codes), jobs };
    flights.add(flight);
    jobs.forEach(enter);
    const fresh = (j: Job<Q>) => seats.has(j.seat) && j.seat.version === j.version;
    try {
      const parts: string[][] = [];
      for (let i = 0; i < codes.length; i += QUOTES_PER_REQUEST) parts.push(codes.slice(i, i + QUOTES_PER_REQUEST));
      const all: Record<string, Q> = Object.assign({}, ...await Promise.all(parts.map(o.fetch)));
      o.publish(all);
      for (const j of flight.jobs) if (fresh(j)) {
        j.seat.failures = 0; j.seat.retry = false;
        j.seat.sink.got(pick(all, j.asked ?? j.seat.codes), j.asked);
      }
    } catch (error) {
      for (const j of flight.jobs) if (fresh(j)) {
        j.seat.failures += 1;
        // 整份没拿到的，开着自动取时下一拍再要整份（不然休市的那几只就一直空着）
        if (!j.asked) j.seat.retry = true;
        j.seat.sink.failed({ failures: j.seat.failures, denied: deniedByServer(error), error }, j.asked);
      }
      throw error;
    } finally {
      flights.delete(flight);
      for (const j of flight.jobs) { j.seat.flights -= 1; if (!j.seat.flights && seats.has(j.seat)) j.seat.sink.busy(false); }
      // 路上又点了刷新的：等这一拍收完尾再发
      if (needs.size) setTimeout(flush, 0);
    }
  }

  const showPolling = (on: boolean) => { for (const s of seats) s.sink.polling(on && s.live && o.trading(s.codes).length > 0); };
  function close() { loop?.(); loop = null; }

  async function tick(): Promise<number | null> {
    const full = new Set(needs.keys());
    needs.clear();
    for (const s of seats) if (s.live && s.retry) full.add(s);
    const jobs: Job<Q>[] = [...full].map((seat) => ({ seat, version: seat.version }));
    for (const seat of seats) {
      if (!seat.live || full.has(seat)) continue;
      const asked = o.trading(seat.codes);
      if (asked.length) jobs.push({ seat, version: seat.version, asked });
    }
    showPolling(true);
    if (jobs.length) {
      try { await send(jobs); } catch (error) { if ([...seats].some((s) => s.live)) throw error; }
    }
    if (![...seats].some((s) => s.live)) { close(); return null; }
    return [...seats].some((s) => s.live && (s.retry || o.trading(s.codes).length > 0)) ? o.everyMs : IDLE_MS;
  }

  function flush() {
    queued = false;
    const now: Job<Q>[] = [];
    let force = false;
    for (const [seat, forced] of [...needs]) {
      const same = [...flights].find((f) => covers(f, seat.codes));
      if (same) {
        // 点的刷新要重新取：等在路上的这次回来再发；别的并进这一次
        if (forced) continue;
        needs.delete(seat);
        const job: Job<Q> = { seat, version: seat.version };
        same.jobs.push(job); enter(job);
      } else { now.push({ seat, version: seat.version }); force ||= forced; }
    }
    if (flights.size) {
      if (!now.length) return;
      for (const j of now) needs.delete(j.seat);
      void send(now).catch(() => { /* 各处已经知道没取到；开着自动取的由下一拍再要 */ });
      return;
    }
    if (loop) { if (now.length || turnedOn) loop.kick(force); turnedOn = false; return; }
    turnedOn = false;
    if (now.length || [...seats].some((s) => s.live)) {
      loop = pollWhileVisible(tick, o.everyMs, { onFail: (_e, next) => { if (next === false) showPolling(false); } });
    }
  }
  function queue() {
    if (queued) return;
    queued = true;
    queueMicrotask(flush);
  }

  return {
    join(sink: QuoteSink<Q>): QuoteSeat {
      const seat: Seat<Q> = { codes: [], version: 0, live: false, sink, failures: 0, retry: false, flights: 0 };
      seats.add(seat);
      return {
        want(codes) {
          seat.codes = [...codes]; seat.version += 1; seat.failures = 0; seat.retry = false;
          if (codes.length) { needs.set(seat, false); queue(); } else needs.delete(seat);
        },
        live(on) {
          if (seat.live === on) return;
          seat.live = on;
          if (on) { turnedOn = true; queue(); } else sink.polling(false);
        },
        refresh() { if (seat.codes.length) { needs.set(seat, true); queue(); } },
        leave() {
          seats.delete(seat); needs.delete(seat);
          if (!seats.size) close();
        },
      };
    },
  };
}
