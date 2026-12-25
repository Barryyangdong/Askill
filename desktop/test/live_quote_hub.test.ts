// 自选报价的轮询（lib/liveQuoteHub.ts）：打开只取一次、几处合成一条、写回公用缓存、没取到时的规则。
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { accessRegained } from "../src/verticals/finance/lib/accessGate.ts";
import { createQuoteHub, QUOTES_PER_REQUEST } from "../src/verticals/finance/lib/liveQuoteHub.ts";
import { withRenderer } from "./helpers/render.ts";

const flush = async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); };
/** 开头是 6、0 的当开盘，其余当休市 */
const trading = (codes: readonly string[]) => codes.filter((c) => /^[06]/.test(c));

function setup(t: { after(fn: () => void): void }) {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const calls: { codes: string[]; ok(): Promise<void>; fail(status: number, retryAfterMs?: number): Promise<void> }[] = [];
  const published: string[][] = [];
  const hub = createQuoteHub<number>({
    everyMs: 3_000, trading,
    publish: (q) => published.push(Object.keys(q)),
    fetch: (codes) => new Promise((resolve, reject) => calls.push({
      codes,
      ok: async () => { resolve(Object.fromEntries(codes.map((c) => [c, calls.length]))); await flush(); },
      fail: async (status, retryAfterMs) => { reject({ status, retryAfterMs }); await flush(); },
    })),
  });
  const seats: { leave(): void }[] = [];
  const join = (codes: string[], live = true) => {
    const log = { got: [] as [Record<string, number>, readonly string[] | undefined][], failed: [] as [number, boolean, readonly string[] | undefined][], polling: false, busy: false };
    const seat = hub.join({
      got: (q, asked) => log.got.push([q, asked]), failed: (i, asked) => log.failed.push([i.failures, i.denied, asked]),
      busy: (on) => { log.busy = on; }, polling: (on) => { log.polling = on; },
    });
    seats.push(seat);
    seat.want(codes); seat.live(live);
    return { ...seat, log };
  };
  const after = async (ms: number) => { mock.timers.tick(ms); await flush(); };
  t.after(() => { seats.forEach((s) => s.leave()); mock.timers.reset(); });
  return { calls, published, join, after };
}

test("同一刻打开的几处：只发一次，代码取并集，各拿各的；之后只问开盘的，还是一条", async (t) => {
  const h = setup(t);
  const a = h.join(["600519", "AAPL"]), b = h.join(["600519", "000001"]);
  await flush();
  assert.equal(h.calls.length, 1, "刚打开只取一次：不再是首取一次、轮询又一次");
  assert.deepEqual(h.calls[0]!.codes, ["600519", "AAPL", "000001"]);
  assert.ok(a.log.busy && a.log.polling);
  await h.calls[0]!.ok();
  assert.deepEqual([Object.keys(a.log.got[0]![0]), a.log.got[0]![1]], [["600519", "AAPL"], undefined]);
  assert.deepEqual(Object.keys(b.log.got[0]![0]).sort(), ["000001", "600519"]);
  assert.equal(a.log.busy, false);
  await h.after(3_000);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.calls[1]!.codes, ["600519", "000001"], "休市的不再问");
  await h.calls[1]!.ok();
  assert.deepEqual(a.log.got[1]![1], ["600519"]);
  assert.equal(h.published.length, 2, "每次取到的都交给公用缓存");
});

test("在路上的那次已经包含要的代码就并进去；不包含的马上另发；点刷新的等它回来重新取，连点只多一次", async (t) => {
  const h = setup(t);
  const a = h.join(["600519", "000001"]);
  await flush();
  const b = h.join(["600519"], false);
  await flush();
  assert.equal(h.calls.length, 1);
  const c = h.join(["000002"], false);
  await flush();
  assert.deepEqual(h.calls[1]!.codes, ["000002"]);
  a.refresh(); a.refresh();
  await flush();
  assert.equal(h.calls.length, 2);
  await h.calls[1]!.ok();
  await h.calls[0]!.ok();
  assert.deepEqual([b.log.got.length, c.log.got.length], [1, 1]);
  await h.after(0);
  assert.equal(h.calls.length, 3);
  await h.calls[2]!.ok();
  await h.after(0);
  assert.equal(h.calls.length, 3);
});

test("换了名单：旧的回来不算数，新的马上取", async (t) => {
  const h = setup(t);
  const a = h.join(["600519"]);
  await flush();
  a.want(["000001"]);
  await flush();
  assert.deepEqual(h.calls[1]!.codes, ["000001"]);
  await h.calls[1]!.ok();
  await h.calls[0]!.ok();
  assert.deepEqual(a.log.got.map(([q]) => Object.keys(q)), [["000001"]]);
});

test("没开自动取的：只取一次，没取到也不自己重试，点了刷新才再取", async (t) => {
  const h = setup(t);
  const a = h.join(["600519"], false);
  await flush();
  await h.calls[0]!.fail(502);
  assert.deepEqual(a.log.failed, [[1, false, undefined]]);
  await h.after(120_000);
  assert.equal(h.calls.length, 1);
  a.refresh();
  await h.after(0);
  assert.equal(h.calls.length, 2);
  await h.calls[1]!.ok();
  await h.after(120_000);
  assert.equal(h.calls.length, 2, "取到以后也不轮询");
});

test("没取到越隔越久，整份没拿到的下次还要整份；限流听本机服务的；被拒就停、能用了再取", async (t) => {
  const h = setup(t);
  const a = h.join(["600519", "AAPL"]);
  await flush();
  await h.calls[0]!.fail(502);
  await h.after(5_999);
  assert.equal(h.calls.length, 1);
  await h.after(1);
  assert.deepEqual(h.calls[1]!.codes, ["600519", "AAPL"]);
  await h.calls[1]!.fail(429, 45_000);
  await h.after(44_999);
  assert.equal(h.calls.length, 2);
  await h.after(1);
  await h.calls[2]!.fail(403);
  assert.equal(a.log.failed.at(-1)![1], true);
  assert.equal(a.log.polling, false);
  await h.after(600_000);
  assert.equal(h.calls.length, 3);
  accessRegained(); await flush();
  assert.equal(h.calls.length, 4);
  await h.calls[3]!.ok();
  assert.equal(a.log.got.length, 1);
  await h.after(3_000);
  assert.equal(h.calls.length, 5, "回到 3 秒");
});

test("代码多过接口上限：分几次发，合成一份交回", async (t) => {
  const h = setup(t);
  const codes = Array.from({ length: QUOTES_PER_REQUEST + 5 }, (_, i) => String(600000 + i));
  const a = h.join(codes, false);
  await flush();
  assert.deepEqual(h.calls.map((c) => c.codes.length), [QUOTES_PER_REQUEST, 5]);
  await h.calls[0]!.ok(); await h.calls[1]!.ok();
  assert.equal(Object.keys(a.log.got[0]![0]).length, codes.length);
});

test("别处取到的报价放进公用缓存：算新鲜、不进浏览器存储；页面打开先摆出来", async () => {
  await withRenderer(async (r) => {
    const { quoteQuery } = await r.load("/src/verticals/finance/lib/stockQueries.ts");
    const { useLiveQuotes } = await r.load("/src/verticals/finance/hooks/useLiveQuotes.ts");
    const { createElement } = await import("react");
    const { textOf } = await import("./helpers/render.ts");
    const { queryClient } = await r.load("/src/verticals/finance/lib/query/client.ts");
    try {
      const View = () => { const q = useLiveQuotes(["600519"], true); return createElement("p", null, String(q.quotes["600519"]?.price ?? "—")); };
      assert.equal(textOf(r.html(View, {})), "—");
      quoteQuery.put("600519", { price: 1688, fetched_at: "2026-12-24T02:00:00Z" });
      assert.equal(quoteQuery.peek("600519").price, 1688, "个股抽屉打开时直接用，不再取一次");
      assert.equal(textOf(r.html(View, {})), "1688");
    } finally { queryClient.clear(); }
  });
});
