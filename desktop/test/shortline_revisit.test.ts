import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cachedQuery } from "../src/verticals/finance/lib/query/cached.ts";
import { createQueryClient } from "../src/verticals/finance/lib/query/client.ts";
import { withRenderer } from "./helpers/render.ts";

test("复盘切回合并进行中的加载，强刷带 refresh，跨收盘重新读取，按内容定新鲜期", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-19T14:59:55+08:00") });
  const client = createQueryClient();
  let finish!: (v: string) => void;
  let calls = 0;
  const refreshes: boolean[] = [];
  const market = cachedQuery<string, string>({
    client, key: id => ["mkt", "test", id], id: id => id,
    fetch: async (_id, { refresh }) => {
      calls++;
      refreshes.push(refresh);
      if (calls === 1) return new Promise<string>(resolve => { finish = resolve; });
      return String(calls);
    },
    ttl: value => value === "bad" ? 0 : 60_000,
  });
  const read = (fresh = false) => market.read("market", fresh);
  const earlier = read();
  const joined = read();
  await Promise.resolve();
  assert.equal(calls, 1, "进行中的加载合并");
  finish("old");
  assert.equal(await earlier, "old");
  assert.equal(await joined, "old");
  assert.equal(market.peek("market"), "old");
  assert.equal(await read(true), "2");
  assert.deepEqual(refreshes, [false, true]);
  assert.equal(await read(), "2");
  // 15:00 收盘是新的交易阶段：不拿盘中的数顶着
  t.mock.timers.tick(5000);
  assert.equal(await read(), "3");
  t.mock.timers.tick(60_000);
  assert.equal(market.peek("market"), undefined);
  assert.equal(await read(), "4");
  assert.deepEqual(refreshes, [false, true, false, false]);
});

test("复盘首页按所选日复用表头和四组市场数据，手动刷新照常取数", async () => {
  await withRenderer(async renderer => {
    const { backend } = await renderer.load("/src/verticals/finance/lib/backend.ts");
    const { loadEmotion, loadBlocks } = await renderer.load("/src/verticals/finance/shortline/api.ts");
    let calls = 0;
    const original = backend.page;
    backend.page = async (_query: string, opts: {blockArgs: Record<string, {date: string}>}) => {
      calls++;
      return { context: { review_date: "2026-11-16" }, blocks: Object.entries(opts.blockArgs).map(([id, {date}]) =>
        ({ id, status: "ok", envelope: { extra: { result: { date, settled: true } } } })) };
    };
    const visit = async (date: string, refresh = false) => {
      await loadEmotion({ date, refresh });
      await Promise.all([
        loadBlocks("shortline_facts", ["facts"], date, refresh),
        loadBlocks("shortline_themes", ["themes", "firstboard"], date, refresh),
        loadBlocks("shortline_cycle", ["cycle"], date, refresh),
        loadBlocks("shortline_ladder", ["ladder"], date, refresh),
      ]);
    };
    try {
      await visit("2026-11-16");
      assert.equal(calls, 5);
      await visit("2026-11-16");
      assert.equal(calls, 5);
      await visit("2026-11-16", true);
      assert.equal(calls, 10);
      await visit("2026-11-13");
      assert.equal(calls, 15);
    } finally { backend.page = original; }
  });
});

test("复盘公开统计和结构变化按窗口复用，报告和个人验证每次读取", async () => {
  await withRenderer(async renderer => {
    const { backend } = await renderer.load("/src/verticals/finance/lib/backend.ts");
    const { readShortlineView } = await renderer.load("/src/verticals/finance/shortline/useView.ts");
    let calls = 0;
    let gaps: string[] = [];
    const original = backend.shortlineView;
    backend.shortlineView = async (_id: string, q: {date: string}) => ({
      date: q.date, gaps, series: gaps.length ? [] : [{status: "ok", values: {limit_up: 0}}], call: ++calls,
    });
    const read = (id: string, days = 5, refresh = false) => readShortlineView(id, "2026-11-16", days, refresh, new AbortController().signal);
    try {
      assert.equal((await read("shortline_history")).call, 1);
      assert.equal((await read("shortline_history")).call, 1);
      assert.equal((await read("shortline_history", 20)).call, 2);
      gaps = ["数据缺失"];
      assert.equal((await read("shortline_history", 5, true)).call, 3);
      assert.equal((await read("shortline_history")).call, 4);
      for (const id of ["shortline_review", "shortline_weekly_review", "shortline_verify"]) {
        const first = await read(id);
        assert.equal((await read(id)).call, first.call + 1);
      }
      // 结构变化:公开那部分有新鲜期(往日 30 分钟、定稿 7 天),回访复用;登记制度事件后由页面 reload 强制重读
      const structure = await read("shortline_structure");
      assert.equal((await read("shortline_structure")).call, structure.call);
    } finally { backend.shortlineView = original; }
  });
});

test("10月9日情绪历史与涨停样本保留来源缺口，短时回访各只取一次", async t => {
  await withRenderer(async renderer => {
    const { backend } = await renderer.load("/src/verticals/finance/lib/backend.ts");
    const { readShortlineView } = await renderer.load("/src/verticals/finance/shortline/useView.ts");
    const fixture = JSON.parse(readFileSync(new URL("./fixtures/shortline-views-2026-10-09.json", import.meta.url), "utf8"));
    const original = backend.shortlineView;
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-19T13:45:00+08:00") });
    try {
      for (const kind of ["history", "samples"]) {
        const data = fixture[kind];
        assert.ok(data.gaps.length > 0);
        let requests = 0;
        backend.shortlineView = async () => { requests++; return data; };
        const read = (refresh = false, date = data.date) => readShortlineView("shortline_" + kind, date, data.days, refresh, new AbortController().signal);
        assert.deepEqual((await read()).gaps, data.gaps);
        assert.deepEqual((await read()).gaps, data.gaps);
        assert.equal(requests, 1);
        t.mock.timers.tick(30_000);
        await read();
        await read(true);
        assert.equal(requests, 3);
        await read(false, "2026-10-08");
        await read(false, "2026-10-08");
        assert.equal(requests, 5);
      }
    } finally { backend.shortlineView = original; }
  });
});
