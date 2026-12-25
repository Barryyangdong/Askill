/** 题材详情：几格合成一次请求、对齐到同一拍、出错退避、「正在取」和「先看几点的」怎么显示 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";
import { BATCH_MAX, DETAIL_EVERY_MS, detailDelay, detailLoader, nextBeat, PENDING_RETRY_MS, type DetailsReply } from "../src/verticals/finance/shortline/watch/detailLoad.ts";
import type { ThemeDetail } from "../src/verticals/finance/shortline/watchTypes.ts";

const DAY = "2026-12-09";
const DIR = "/src/verticals/finance/shortline/watch";
const detail = (code: string, over: Partial<ThemeDetail> = {}): ThemeDetail => ({
  kind: "theme", code, name: `题材${code}`, stat: null, def: { kind: "concept", level: 2, parent: null, parent_name: null, parent_overlap: null, cross: false, members: 1 },
  members: { ranked: [], others: [], priced: 0, total: 0 }, members_reason: null,
  minute: { date: DAY, source: "腾讯板块指数", points: [{ time: "09:30", pct: 1 }], fetched_at: `${DAY}T02:00:00.000Z` }, minute_reason: null,
  kline: { bars: [{ date: DAY, open: 1, close: 2, high: 3, low: 1, volume: null }], source: "腾讯板块指数", fetched_at: `${DAY}T01:55:00.000Z` }, kline_reason: null,
  fund: null, fund_reason: null, history: [], ...over });
type Body = { action: string; codes: string[]; charts?: string[] };

test("同一拍要的几格合成一次请求；只要成分股的拿不到别人要的走势；一个题材答不出不拖累别的", async () => {
  const sent: Body[] = [];
  const load = detailLoader(async (body): Promise<DetailsReply> => {
    sent.push(body);
    return { details: body.codes.filter((c) => c !== "坏").map((c) => detail(c)), errors: { 坏: "题材名单里没有 坏" } };
  }, 1);
  const [a, b, a2, bad] = await Promise.allSettled([load("a", false), load("b", false), load("a", true), load("坏", false)]);
  assert.deepEqual(sent, [{ action: "details", codes: ["a", "b", "坏"], charts: ["a"] }]);
  assert.equal(a.status === "fulfilled" && a.value.minute, null);
  assert.equal(b.status === "fulfilled" && b.value.code, "b");
  assert.equal(a2.status === "fulfilled" && a2.value.minute?.points.length, 1);
  assert.match(String(bad.status === "rejected" && bad.reason), /题材名单里没有/);
  await Promise.all(Array.from({ length: BATCH_MAX + 1 }, (_, i) => load(`x${i}`, false)));
  assert.deepEqual(sent.slice(1).map((s) => s.codes.length), [BATCH_MAX, 1], "一次最多这么多个");
});

test("切走一格不打断别的格；都不要了才取消；还没发出就不要了的不发", async () => {
  let aborted = false, count = 0;
  const load = detailLoader((_b, signal) => { count++; return new Promise((_r, reject) => signal.addEventListener("abort", () => { aborted = true; reject(new Error("断了")); })); }, 1);
  const x = new AbortController(), y = new AbortController();
  const got = Promise.allSettled([load("a", false, x.signal), load("b", false, y.signal)]);
  await new Promise((r) => setTimeout(r, 15));
  x.abort();
  assert.equal(aborted, false);
  y.abort();
  assert.equal(aborted, true);
  assert.deepEqual((await got).map((g) => g.status), ["rejected", "rejected"]);
  const z = new AbortController();
  const early = load("c", false, z.signal);
  z.abort();
  await assert.rejects(early, { name: "AbortError" });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(count, 1);
});

test("下一次隔多久问：各格落在同一拍；没取到时从正常间隔起退避，不去凑拍子；「正在取」隔一两秒问、几次后回到平常", () => {
  const every = DETAIL_EVERY_MS, now = 1_000_000_000;
  const next = (at: number) => at + nextBeat(at, every, at, 7_000);
  // 前后差几秒挂上的两格，下一次落在同一刻
  const base = Math.floor(now / every) * every + 7_000;
  assert.equal(next(base + 1_000), next(base + 9_000));
  assert.equal(next(base + 20), base + every, "刚过一拍：等下一拍，不马上再来");
  for (let d = 0; d < every; d += 1_000) { const w = nextBeat(base + d, every, base + d, 7_000); assert.ok(w >= every / 2 && w <= every * 1.5, String(w)); }
  const s = (over: object) => ({ status: "success", dataUpdatedAt: now, ...over });
  assert.equal(detailDelay(s({ status: "error", data: { updating: true } }), 2, every, now), every);
  const pending = (n: number) => detailDelay(s({ data: { updating: true } }), n, every, now);
  assert.deepEqual(PENDING_RETRY_MS.map((_, i) => pending(i + 1)), [...PENDING_RETRY_MS]);
  assert.equal(pending(PENDING_RETRY_MS.length + 1), nextBeat(now, every, now));
});

const LINKED = { group: 1, selection: { stock: null, theme: "题材甲", last: "theme" }, pickStock() {}, pickTheme() {} };
const THEMES = { view: { date: DAY, themes: { data: { date: DAY, total: { level1: 0, level2: 1 }, level1: [], level2: [{ code: "a", name: "题材甲", limit_up: 3, pct: 1 }] }, reason: null } }, error: null, loading: false, updatedAt: null };
async function chart(r: Renderer, name: string, data: ThemeDetail, updatedAt = Date.now()) {
  const P = await r.load(`${DIR}/ChartPanels.tsx`), W = await r.load(`${DIR}/WatchData.tsx`);
  const client = r.queryClient() as unknown as { setQueryData(k: unknown[], v: unknown, o?: object): void };
  client.setQueryData(["mkt", "watch", "detail-charts", "theme", "a"], data, { updatedAt });
  const Wrapped = () => createElement(W.WatchPanelLinkContext.Provider, { value: LINKED }, createElement(P[name], { themes: THEMES }));
  return textOf(r.html(Wrapped, {}, { client: client as never }));
}

test("题材分时、日 K：图下写几点取到的；第一次还在取时写「在取」，不写成没取到；真没取到写原因", async () => {
  await withRenderer(async (r) => {
    assert.match(await chart(r, "MinutePanel", detail("a")), /来源：腾讯板块指数 · 10:00 取到/);
    assert.match(await chart(r, "KlinePanel", detail("a", { updating: true })), /来源：腾讯板块指数 · 09:55 取到 · 更新中/);
    const waiting = detail("a", { minute: null, minute_reason: "正在取", kline: null, kline_reason: "正在取", updating: true });
    assert.match(await chart(r, "MinutePanel", waiting), /在取题材甲的分时…/);
    assert.match(await chart(r, "KlinePanel", waiting), /在取题材甲的日 K…/);
    assert.match(await chart(r, "MinutePanel", detail("a", { minute: null, minute_reason: "腾讯没有这个板块" })), /腾讯没有这个板块。/);
  });
});

test("摆着上一次的：没更新上、或隔了很久正在换新时写明是几点的；几格真的只发一次请求", async () => {
  await withRenderer(async (r) => {
    const { detailNote, useThemeDetail, useThemeCharts } = await r.load(`${DIR}/themesData.ts`);
    const at = Date.parse(`${DAY}T10:00:00+08:00`);
    assert.equal(detailNote({ updatedAt: at, failed: true, fetching: false, updating: false }, at + 1000), "没更新上，先看 10:00 的");
    assert.equal(detailNote({ updatedAt: at, failed: false, fetching: true, updating: false }, at + 600_000), "更新中，先看 10:00 的");
    assert.equal(detailNote({ updatedAt: at, failed: false, fetching: true, updating: false }, at + 30_000), null);

    // 用查询客户端真的跑一遍：题材全览四格加一块图
    const seen: { queryFn: (c: { signal: AbortSignal }) => Promise<ThemeDetail> }[] = [];
    const client = r.queryClient() as unknown as { getQueryCache(): { getAll(): { options: (typeof seen)[number] }[] } };
    const Cell = ({ code }: { code: string }) => { useThemeDetail(code); return null; };
    const Chart = () => { useThemeCharts("a"); return null; };
    const Grid = () => createElement("p", null, ...["a", "b", "c", "d"].map((code) => createElement(Cell, { key: code, code })), createElement(Chart));
    r.html(Grid, {}, { client: client as never });
    for (const q of client.getQueryCache().getAll()) seen.push(q.options);
    assert.equal(seen.length, 5);
    const calls: { url: string; body: Body }[] = [], real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Body;
      calls.push({ url: String(url), body });
      return new Response(JSON.stringify({ details: body.codes.map((c) => detail(c)), errors: {} }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const out = await Promise.all(seen.map((o) => o.queryFn({ signal: new AbortController().signal })));
      assert.deepEqual(calls.map((c) => c.body), [{ action: "details", codes: ["a", "b", "c", "d"], charts: ["a"] }]);
      assert.match(calls[0]!.url, /\/view\/shortline_watch_themes$/);
      assert.deepEqual(out.map((d) => [d.code, !!d.minute]), [["a", false], ["b", false], ["c", false], ["d", false], ["a", true]]);
    } finally { globalThis.fetch = real; }
  });
});
