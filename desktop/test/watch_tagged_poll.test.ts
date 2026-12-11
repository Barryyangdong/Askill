// 盯盘公共两屏的取法：GET 带上一次的指纹，没变（304）沿用上一份、界面不变；新版到了换新；回包不带指纹就改用 POST 带动取数
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";

interface Call { url: string; method: string; ifNoneMatch: string | null; cache: string | undefined; body?: string }
type Reply = { status: number; etag?: string; body?: unknown };

/** 按顺序回包，记下每次请求 */
function mockFetch(replies: Reply[]): { calls: Call[]; restore: () => void } {
  const prev = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input, init) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(input), method: init?.method ?? "GET", ifNoneMatch: headers.get("If-None-Match"), cache: init?.cache, body: init?.body as string | undefined });
    const r = replies.shift();
    if (!r) throw new Error("没有准备的回包");
    return new Response(r.status === 304 ? null : JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json", ...(r.etag ? { ETag: r.etag } : {}) } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = prev; } };
}

const board = (clock: string) => ({ date: "2026-12-11", clock, poll_ms: 15_000, ranks: null, sectors: null, indices: null, breadth: null });

test("盘中面板：GET 带指纹；304 时界面数据不变、不画成空白；新版到了换新", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load("/src/verticals/finance/shortline/useWatchBoard.ts");
    mod.pollBoard.reset();
    const Probe = () => { const b = mod.useWatchBoard(true); return createElement("p", null, b.view ? `盘中面板 ${b.view.clock}` : "还没有读数"); };
    const client = r.queryClient();
    const show = async (v: unknown) => { client.setQueryData(mod.watchBoardKey, v); return textOf(r.html(Probe, {}, { client })); };
    const f = mockFetch([
      { status: 200, etag: "\"s1\"", body: board("10:00:00") },
      { status: 304 },
      { status: 200, etag: "\"s2\"", body: board("10:00:05") },
    ]);
    try {
      const v1 = await mod.pollBoard("all", {}, { action: "poll" });
      assert.equal(await show(v1), "盘中面板 10:00:00");
      const v2 = await mod.pollBoard("all", {}, { action: "poll" });
      assert.equal(v2, v1, "304：还给同一份，查询数据不变、不重画");
      assert.equal(await show(v2), "盘中面板 10:00:00", "304 不画成空白");
      const v3 = await mod.pollBoard("all", {}, { action: "poll" });
      assert.equal(await show(v3), "盘中面板 10:00:05", "新版到了换新");
    } finally { f.restore(); }
    assert.deepEqual(f.calls.map((c) => [c.method, c.url, c.ifNoneMatch, c.cache]), [
      ["GET", "/api/view/shortline_watch_board", null, "no-store"],
      ["GET", "/api/view/shortline_watch_board", "\"s1\"", "no-store"],
      ["GET", "/api/view/shortline_watch_board", "\"s1\"", "no-store"],
    ]);
  });
});

test("盘中面板：回包不带指纹（没有常备读数）就改用 POST 带动取数，一分钟内直接 POST，之后再试 GET", async () => {
  await withRenderer(async (r) => {
    const tp = await r.load("/src/verticals/finance/shortline/watch/taggedPoll.ts");
    let now = 1_000_000;
    const poll = tp.taggedPoll("shortline_watch_board", () => now);
    const f = mockFetch([
      { status: 200, body: board("10:00:00") },
      { status: 200, body: board("10:00:01") },
      { status: 200, body: board("10:00:02") },
      { status: 200, etag: "\"s9\"", body: board("10:00:03") },
    ]);
    try {
      assert.equal((await poll("all", {}, { action: "poll" })).clock, "10:00:01", "用 POST 的结果");
      now += 30_000;
      assert.equal((await poll("all", {}, { action: "poll" })).clock, "10:00:02");
      now += tp.UNTAGGED_RETRY_MS;
      assert.equal((await poll("all", {}, { action: "poll" })).clock, "10:00:03");
    } finally { f.restore(); }
    assert.deepEqual(f.calls.map((c) => [c.method, c.ifNoneMatch]), [["GET", null], ["POST", null], ["POST", null], ["GET", null]]);
    assert.deepEqual(JSON.parse(f.calls[1]!.body!), { action: "poll" });
  });
});

test("题材面板：GET 带上要的块和取法，各取法各记各的指纹；304 沿用上一份", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load("/src/verticals/finance/shortline/watch/themesData.ts");
    mod.pollThemes.reset();
    const v = { date: "2026-12-11", poll_ms: 15_000, themes: { data: { level2: [{ name: "光模块" }] } } };
    const f = mockFetch([
      { status: 200, etag: "\"t1.a\"", body: v },
      { status: 200, etag: "\"t1.b\"", body: { ...v, themes: null } },
      { status: 304 },
    ]);
    try {
      const a = await mod.pollThemes("themes,flow|auto|", { parts: "themes,flow", flow_source: "auto" }, { action: "poll", parts: ["themes", "flow"], flow_source: "auto" });
      await mod.pollThemes("ladder|auto|", { parts: "ladder", flow_source: "auto" }, { action: "poll", parts: ["ladder"], flow_source: "auto" });
      const again = await mod.pollThemes("themes,flow|auto|", { parts: "themes,flow", flow_source: "auto" }, { action: "poll", parts: ["themes", "flow"], flow_source: "auto" });
      assert.equal(again, a);
    } finally { f.restore(); }
    assert.deepEqual(f.calls.map((c) => [c.method, decodeURIComponent(c.url), c.ifNoneMatch]), [
      ["GET", "/api/view/shortline_watch_themes?parts=themes,flow&flow_source=auto", null],
      ["GET", "/api/view/shortline_watch_themes?parts=ladder&flow_source=auto", null],
      ["GET", "/api/view/shortline_watch_themes?parts=themes,flow&flow_source=auto", "\"t1.a\""],
    ]);
  });
});
