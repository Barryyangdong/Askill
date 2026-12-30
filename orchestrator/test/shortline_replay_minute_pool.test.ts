/**
 * 回填帧用分钟池补读数：昨日梯队逐只的报价、题材涨停每栏的票、昨日风向标（replay_minute_pool.ts）。
 * 分钟池文件格式照 backtest/tactics/sources/minute.py：{date, codes: {代码: {auc, t, c, …}}, facts: {代码: {first_seal}}}。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { test } from "node:test";

import { POOL_APPROX, closeOf, enrichRebuilt, minutePoolFile, panelDayFile, readPanelDay, poolDaysBefore, poolEnrich, poolQuote, priceAt, readMinutePool, resetPoolCache, type LadderLines, type MinutePool } from "../src/finance/shortline/replay_minute_pool.ts";
import { boardLines, resetWatchBoard, type BoardFetch, type LadderDay } from "../src/finance/shortline/watch_board.ts";
import type { ReplayFrame } from "../src/finance/shortline/watch_replay.ts";

const DAY = "2026-12-03", PREV = "2026-12-02", PREV2 = "2026-12-01", PREV3 = "2026-11-28";
const bars = (closes: [number, number][], auc: number | null = null) => ({ auc: auc === null ? null : [auc, 100] as [number, number], t: closes.map((x) => x[0]), c: closes.map((x) => x[1]) });

const today: MinutePool = {
  date: DAY,
  codes: {
    "600001": bars([[930, 10.5], [1029, 10.9], [1030, 11.0], [1031, 10.8]], 10.2),   // 昨日 2 板，今天 10:30 摸到涨停价 11.00
    "000002": bars([[930, 19.0], [1030, 18.0]], 19.5),                               // 昨日首板，今天跌停价 18.00
    "300003": bars([[930, 30.0], [945, 36.0]], 30.0),                                // 今天首板（创业板 20%），09:45 封
    "600004": bars([[930, 8.0], [1400, 8.8]], 8.0),                                  // 今天首板，14:00 才封
  },
  facts: { "300003": { first_seal: 945 }, "600004": { first_seal: 1400 } },
};
const prevPool: MinutePool = { date: PREV, codes: { "600001": bars([[1500, 10]]), "000002": bars([[1500, 20]]), "300003": bars([[1500, 30]]), "600004": bars([[1500, 8]]) } };
const prev2Pool: MinutePool = { date: PREV2, codes: { "600001": bars([[1500, 9.09]]), "000002": bars([[1500, 18.18]]) } };
const prev3Pool: MinutePool = { date: PREV3, codes: { "600001": bars([[1500, 8.26]]), "000002": bars([[1500, 18]]) } };

const stock = (code: string, name: string, boards: number, tags: string[], first_seal: string | null) => ({ code, name, boards, label: boards > 1 ? `${boards}板` : "首板", first_seal, tags });
const ladder = (date: string, prev_date: string, levels: LadderDay["levels"]): LadderLines => {
  const day: LadderDay = { date, prev_date, settled: true, levels, total: levels.reduce((n, l) => n + l.stocks.length, 0), covered: 0, note: "", reasonOk: true };
  return { ...day, lines: boardLines([day]) };
};
const prevLadder = ladder(PREV, PREV2, [{ boards: 2, stocks: [stock("600001", "甲股份", 2, ["机器人"], "093100")] }, { boards: 1, stocks: [stock("000002", "乙科技", 1, ["人形机器人"], "100000")] }]);
const todayLadder = ladder(DAY, PREV, [{ boards: 1, stocks: [stock("300003", "丙电子", 1, ["光模块"], "094500"), stock("600004", "丁材料", 1, ["光模块PCB"], "140000")] }]);
const frame = (t: string): ReplayFrame => ({ t, at: "2026-12-03T08:00:00.000Z", rebuilt: true, approx: ["题材涨跌幅是腾讯板块指数的分时"], indices: null, breadth: null, themes: null, theme_limits: null, ranks: null, flow: null, gate: null, vane: null, dragon: null });
const history = [{ date: PREV3, pool: prev3Pool }, { date: PREV2, pool: prev2Pool }, { date: PREV, pool: prevPool }].map((h) => ({ date: h.date, close: (code: string) => closeOf(h.pool.codes[code]) }));

test("价格：不晚于这一分钟的最后一根 1 分钟线收盘价；09:25 用竞价价；那一刻之前没成交是 null", () => {
  const b = today.codes["600001"];
  assert.deepEqual([priceAt(b, "09:25"), priceAt(b, "09:30"), priceAt(b, "10:29"), priceAt(b, "10:30"), priceAt(b, "14:00")], [10.2, 10.5, 10.9, 11, 10.8]);
  assert.equal(priceAt(bars([[1000, 5]]), "09:45"), null, "没有竞价那一笔、09:45 之前也没成交");
  assert.equal(priceAt(undefined, "10:00"), null);
});

test("涨幅按上一交易日分钟池的收盘价算，涨跌停价按板块幅度推算；上一交易日不在池里不给涨幅", () => {
  assert.deepEqual(poolQuote(today, prevPool, "600001", "甲股份", "10:30"), { price: 11, pct: 10, limit: "up" });
  assert.deepEqual(poolQuote(today, prevPool, "000002", "乙科技", "10:30"), { price: 18, pct: -10, limit: "down" });
  assert.deepEqual(poolQuote(today, prevPool, "300003", "丙电子", "09:45"), { price: 36, pct: 20, limit: "up" }, "创业板 20%");
  assert.deepEqual(poolQuote(today, null, "600001", "甲股份", "10:30"), { price: 11, pct: null, limit: null }, "没有基准不硬算，不写 0");
  // 面板日文件给了昨收和涨跌停价就用它（不在上一交易日分钟池里的首板票也有涨幅）
  const ref = new Map([["600004", { pc: 8, up: 8.8, dn: 7.2, c: 8.8 }]]);
  assert.deepEqual(poolQuote(today, null, "600004", "丁材料", "14:00", ref), { price: 8.8, pct: 10, limit: "up" });
});

test("回填帧补上昨日梯队、题材涨停每栏的票（首封不晚于这一分钟）、昨日风向标；approx 写明来自分钟池", () => {
  const out = poolEnrich(frame("10:30"), DAY, today, prevPool, todayLadder, prevLadder, history);
  assert.deepEqual(out.cohort, { sample_date: PREV, rows: [
    { code: "600001", name: "甲股份", boards: 2, label: "2板", sector: "机器人", price: 11, pct: 10, at_limit: true, limit: "up" },
    { code: "000002", name: "乙科技", boards: 1, label: "首板", sector: "人形机器人", price: 18, pct: -10, at_limit: false, limit: "down" },
  ] });
  const cols = out.board!.themes!;
  assert.equal(cols.total_limit_up, 1, "14:00 才封的那只 10:30 还不在");
  assert.deepEqual(cols.themes.map((c) => [c.tag, c.stocks.map((s) => [s.code, s.pct])]), [["光模块", [["300003", 20]]]]);
  const vane = out.board!.vane!;
  assert.equal(vane.sample_date, PREV);
  assert.equal(vane.themes[0]!.tag, "机器人");
  assert.equal(vane.themes[0]!.avg_pct, 0, "(+10 − 10) / 2");
  const top = vane.themes[0]!.stocks.find((s) => s.code === "600001")!;
  assert.deepEqual([top.pct, top.prev_pct, top.d3_pct], [10, 10.01, 33.17], "昨日涨幅 = 10 ÷ 9.09 − 1；近 3 日 = 11 ÷ 8.26 − 1");
  assert.equal(out.board!.breadth, null, "涨跌分布要全市场逐分钟数据，分钟池覆盖不了");
  assert.equal(out.board!.ranks, null);
  assert.ok(out.approx!.includes(POOL_APPROX));
  assert.equal(out.approx![0], "题材涨跌幅是腾讯板块指数的分时", "原来的近似说明还在");
  const withDragon = { ...frame("10:30"), dragon: [{ code: "gn1", name: "光模块", limit_up: 1, leaders: [{ code: "300003", name: "丙电子", roles: ["龙一"], boards: 1, pct: null }] }] };
  assert.equal(poolEnrich(withDragon, DAY, today, prevPool, todayLadder, prevLadder, history).dragon![0]!.leaders[0]!.pct, 20, "龙头此刻涨幅从分钟池补");
  const late = poolEnrich(frame("14:00"), DAY, today, prevPool, todayLadder, prevLadder, history).board!.themes!;
  assert.deepEqual([late.total_limit_up, late.themes.map((c) => [c.tag, c.limit_up])], [2, [["光模块", 2]]], "一条线的两种写法并成一栏");
});

test("分钟池或天梯缺了照原样返回，写明为什么补不上；盘中实录的帧不动", () => {
  const none = poolEnrich(frame("10:30"), DAY, null, null, todayLadder, prevLadder, []);
  assert.equal(none.cohort, undefined);
  assert.match(none.approx!.at(-1)!, /分钟池里没有 2026-12-03 的分钟线/);
  const noLadder = poolEnrich(frame("10:30"), DAY, today, prevPool, null, null, history);
  assert.equal(noLadder.cohort, undefined);
  assert.equal(noLadder.board, undefined);
  assert.ok(noLadder.approx!.some((a) => /上一交易日的连板天梯没取到/.test(a)));
  assert.ok(noLadder.approx!.some((a) => /2026-12-03 的连板天梯没取到/.test(a)));
});

test("读分钟池文件：<数据根>/tactics/side/minute/<年>/<日期>.json.gz；没有文件是 null；按日期列出之前的几天", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-pool-"));
  try {
    resetPoolCache();
    for (const p of [prev3Pool, prev2Pool, prevPool, today]) {
      const file = minutePoolFile(root, p.date);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(p)));
    }
    assert.equal(minutePoolFile(root, DAY), path.join(root, "tactics", "side", "minute", "2026", `${DAY}.json.gz`));
    assert.deepEqual(readMinutePool(root, DAY)!.codes["600001"]!.c, [10.5, 10.9, 11, 10.8]);
    assert.equal(readMinutePool(root, "2026-12-04"), null);
    assert.deepEqual(poolDaysBefore(root, DAY, 3), [PREV3, PREV2, PREV]);
    assert.deepEqual(poolDaysBefore(root, PREV2, 3), [PREV3]);
    // 面板日文件：按 cols 读 pc / up / dn / c
    const pf = panelDayFile(root, DAY);
    fs.mkdirSync(path.dirname(pf), { recursive: true });
    fs.writeFileSync(pf, zlib.gzipSync(JSON.stringify({ date: DAY, cols: ["code", "name", "pc", "o", "c", "up", "dn"], rows: [["600004", "丁材料", 8, 8, 8.8, 8.8, 7.2]] })));
    assert.deepEqual(readPanelDay(root, DAY)!.get("600004"), { pc: 8, up: 8.8, dn: 7.2, c: 8.8 });
    assert.equal(readPanelDay(root, PREV), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); resetPoolCache(); }
});

test("看一帧时天梯还没取到：到点就回这一帧、写明还在取，后台接着取；取到以后再看就带上，不重复取", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "va-pool-late-"));
  resetPoolCache(); resetWatchBoard();
  try {
    for (const p of [today, prevPool]) { const f = minutePoolFile(root, p.date); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, zlib.gzipSync(JSON.stringify(p))); }
    const ctx = { repoRoot: root, dataRoot: root, python: "python3", node: "node" };
    const asked: string[] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const fetch: BoardFetch = async (_ctx, req) => {
      const day = String((req.args as { date: string }).date);
      asked.push(day);
      await gate;
      const l = day === DAY ? todayLadder : prevLadder;
      return { envelope: { status: "ok", extra: { result: { date: day, prev_date: l.prev_date, settled: true, ladder: { available: true, reason_available: true, total_limit_up: l.total, reason_covered: l.covered,
        levels: l.levels.map((v) => ({ boards: v.boards, stocks: v.stocks })) } } } } };
    };
    const first = await enrichRebuilt(ctx, frame("10:30"), DAY, fetch, 20);
    assert.equal(first.cohort ?? null, null);
    assert.match(first.approx!.at(-1)!, /还在取/);
    open();
    await new Promise((r) => setTimeout(r, 20));
    const again = await enrichRebuilt(ctx, frame("10:30"), DAY, fetch, 20);
    assert.deepEqual([again.cohort?.sample_date, again.cohort?.rows.length], [PREV, 2]);
    assert.ok(!again.approx!.some((x) => /还在取/.test(x)));
    assert.deepEqual([...asked].sort(), [PREV2, PREV, DAY], "并题材线还要看前几天的，每天只取一次");
  } finally { resetPoolCache(); resetWatchBoard(); fs.rmSync(root, { recursive: true, force: true }); }
});
