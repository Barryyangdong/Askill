/** 公开读数「先摆上次的」和「已过期、后台在补」的标记一路带到页面用的内容上 */
import assert from "node:assert/strict";
import test from "node:test";
import { withRenderer } from "./helpers/render.ts";

class MemStorage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
const F = "/src/verticals/finance";
const day = "2026-10-21";

async function world<T>(run: (r: any, backend: any) => Promise<T>): Promise<T> {
  const g = globalThis as { window?: unknown };
  const had = "window" in g, prev = g.window;
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: { ...(prev as object), localStorage: new MemStorage(), sessionStorage: new MemStorage(), location: { pathname: "/", search: "", hash: "" } } });
  try {
    return await withRenderer(async (r) => {
      // 有 window 时查询库会给每份内容挂清理定时器：用完清掉，进程才退得出来
      try { return await run(r, (await r.load(`${F}/lib/backend.ts`)).backend); }
      finally { (await r.load(`${F}/lib/query/client.ts`)).queryClient.clear(); }
    });
  }
  finally { if (had) g.window = prev; else delete g.window; }
}

test("题材日线、按日公告：取到过一次，下次打开先摆上次的", async () => {
  await world(async (r, backend) => {
    const { barsQuery } = await r.load(`${F}/shortline/ThemePriceChart.tsx`);
    const { announcementsQuery } = await r.load(`${F}/shortline/ThemeNews.tsx`);
    const p = { day, symbols: ["sh000001"] };
    assert.equal(barsQuery.options(p).initialData(), undefined);
    backend.themeBars = async () => ({ day, bars: { sh000001: [[day, 1, 2, 1, 2]] }, pending: [], missing: [], fetched_at: null, archive_final: true });
    backend.fetch = async () => ({ cached: true, fetched_at: "", envelope: { status: "ok", evidence: [{ field: "announcement_title", period: day, value: "公告", note: "url=https://static.cninfo.com.cn/a.pdf" }] } });
    await barsQuery.read(p);
    await announcementsQuery.read({ day, code: "600000" });
    await new Promise((done) => setTimeout(done, 1_100));   // 记住的内容 1 秒内共用同一次读取
    assert.deepEqual(barsQuery.options(p).initialData().rows.sh000001, [{ date: day, open: 1, high: 2, low: 1, close: 2 }]);
    assert.equal(announcementsQuery.options({ day, code: "600000" }).initialData()[0].title, "公告");
  });
});

test("后台先回的旧数：整理以后标记还在，不算新鲜，会自动再取；当天异动不再每次强制现取", async () => {
  await world(async (r, backend) => {
    const { serverStale, staleRefetch } = await r.load(`${F}/lib/query/cached.ts`);
    const { beijingToday } = await r.load("/src/core/lib/beijingTime.ts");
    const { abnormalQuery } = await r.load(`${F}/components/ReviewAbnormalAlerts.tsx`);
    const { brokenPoolQuery } = await r.load(`${F}/components/ReviewBrokenPool.tsx`);
    const { filingsQuery } = await r.load(`${F}/lib/stockQueries.ts`);
    const today = beijingToday();
    const sent: any[] = [];
    let extra: unknown = { date: today, blocks: { near: [], disclosures: [], monitor: [] }, gaps: {} };
    let stale = true;
    backend.fetch = async (endpoint: string, opts: any) => { sent.push([endpoint, opts.refresh]); return { cached: true, ...(stale && { stale }), fetched_at: "", envelope: { status: "ok", extra, evidence: [] } }; };
    const abnormal = await abnormalQuery.read(today);
    assert.deepEqual(sent, [["cn_review_abnormal", false]]);
    assert.equal(serverStale(abnormal), true);
    assert.equal(abnormalQuery.peek(today), undefined, "不当新鲜内容");
    const list = await filingsQuery.read("600000");
    assert.ok(Array.isArray(list) && serverStale(list), "列表也带得住标记");
    assert.equal(staleRefetch({ queryHash: "x", state: { data: list } }), 3_000);
    stale = false;
    extra = { date: day, rows: [], gaps: [] };
    assert.equal(serverStale(await brokenPoolQuery.read(day)), false);
  });
});

test("报价、公告：切走时请求跟着取消", async () => {
  await world(async (r) => {
    const { quoteQuery, filingsQuery } = await r.load(`${F}/lib/stockQueries.ts`);
    const original = globalThis.fetch;
    const signals: (AbortSignal | null | undefined)[] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => { signals.push(init?.signal); return new Response("{}", { status: 500 }); }) as typeof fetch;
    try {
      for (const q of [quoteQuery, filingsQuery]) {
        const c = new AbortController(), options = q.options("600000");
        await options.queryFn({ signal: c.signal, queryKey: options.queryKey }).catch(() => undefined);
        assert.ok(signals.at(-1), "请求带着取消信号");
        c.abort();
        assert.equal(signals.at(-1)!.aborted, true);
      }
    } finally { globalThis.fetch = original; }
  });
});
