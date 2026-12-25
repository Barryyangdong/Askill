import assert from "node:assert/strict";
import { createElement } from "react";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";
import { watchChip } from "../src/verticals/finance/shortline/watch/status.ts";
import { statsCore, type StatsData } from "../src/verticals/finance/shortline/statsReadings.ts";
import { isJournalSymbol } from "../src/verticals/finance/lib/marketSymbol.ts";
import { maskPrivateText } from "../src/verticals/finance/lib/privacy.ts";

const base = "/src/verticals/finance";

test("交易流水预览逐类计数，跳过的行不进持仓或日志，统计不显示股数或价格", async () => {
  assert.ok(isJournalSymbol("600519") && isJournalSymbol("000001"));
  for (const code of ["510300", "123001", "010001", "020001", "204001", "00700.HK", "AAPL"]) assert.equal(isJournalSymbol(code), false);
  await withRenderer(async r => {
    const { ImportRoutes, TradeCsvImport } = await r.load(base + "/components/TradeCsvImport.tsx");
    const checked = ["600519", "510300", "00700.HK", "AAPL", "000001"].map((symbol, i) => ({
      row: { record: { symbol, shares: 123456, price: 789.01 } },
      preview: { problem: null, skip_reason: i === 4 ? "超出持有" : null },
    }));
    const text = textOf(r.html(ImportRoutes, { checked }));
    assert.match(text, /已选 5 笔.*持仓与日志 1 仅持仓 3 仅留流水 1/);
    assert.doesNotMatch(text, /123456|789\.01/);
    const draft = textOf(r.html(TradeCsvImport, { method: "average", hide: true, inline: true, onDone: () => {} }));
    assert.match(draft, /不发给 AI.*选择表格.*核对勾选.*确认导入.*持仓与日志 A 股股票.*选择或拖入 Excel、CSV 成交单/);
    assert.match(draft, /同花顺怎么导出成交单.*查询.*交割单.*历史成交.*选好自动检查/);
    assert.match(draft, /可多选.*1000 行.*或粘贴表格.*检查粘贴内容/);
    assert.doesNotMatch(draft, /已选 0 笔/);
    const { PositionImport } = await r.load(base + "/components/PositionImport.tsx");
    const ai = textOf(r.html(PositionImport, { hide: true, onFill: () => {}, existingCodes: [] }));
    assert.match(ai, /选择文件.*AI 转写.*人工核对.*所选文件会交给 AI 识别.*不会自动写入或覆盖持仓/);
  });
});

test("导入核对先说哪几行不导入、为什么：同一种原因合成一条列行号，原因里的股数在隐私模式下遮", async () => {
  await withRenderer(async r => {
    const { heldBack, HeldRows } = await r.load(base + "/components/TradeCsvImport.tsx");
    const rows = [
      { line: "2", why: null }, { line: "12", why: "「撤单」不是买卖成交，已跳过。" }, { line: "30", why: "卖出 500 股超过持有" },
      { line: "45", why: "「撤单」不是买卖成交，已跳过。" }, ...Array.from({ length: 9 }, (_, i) => ({ line: String(60 + i), why: "和已记的一笔完全一样" })),
    ];
    const held = heldBack(rows);
    assert.deepEqual(held.map((g: { why: string; lines: string[] }) => g.lines.length), [2, 1, 9]);
    const text = textOf(r.html(HeldRows, { total: rows.length, held, state: "done", show: (t: string) => t }));
    assert.match(text, /共 13 行，其中 12 行默认不导入/);
    assert.match(text, /「撤单」不是买卖成交，已跳过。 ?第 12、45 行/);
    assert.match(text, /和已记的一笔完全一样 ?第 60、61、62、63、64、65、66、67 等 9 行/);
    const hidden = textOf(r.html(HeldRows, { total: rows.length, held, state: "done", show: maskPrivateText }));
    assert.doesNotMatch(hidden, /500 股/);
    assert.match(textOf(r.html(HeldRows, { total: 3, held: [], state: "done", show: (t: string) => t })), /^共 3 行，都能导入。$/);
    assert.match(textOf(r.html(HeldRows, { total: 3, held: [], state: "checking", show: (t: string) => t })), /正在核对/);
  });
});

test("模式与日志用不同流程解释，回测示意与实际区间分开", async () => {
  await withRenderer(async r => {
    const { TradingGuide } = await r.load(base + "/components/TradingGuide.tsx");
    const guide = (kind: string) => textOf(r.html(TradingGuide, { kind, title: "起步", note: "", children: null }));
    assert.match(guide("modes"), /选择战法.*分配仓位.*运行模式.*模拟记账/);
    assert.match(guide("journal"), /记入成交.*合并进出.*复核交易/);
    assert.match(guide("positions"), /录入流水.*核对再保存.*重算持仓/);
    const { HoldoutTimeline } = await r.load(base + "/components/BacktestHoldout.tsx");
    assert.match(textOf(r.html(HoldoutTimeline, {})), /开发区间 设定规则与参数 留出验证 固定参数，独立复测/);
    const actual = textOf(r.html(HoldoutTimeline, { segments: [{ label: "开发区间", start: "2021-01-01", end: "2022-01-01" }] }));
    assert.match(actual, /开发区间 2021-01-01 至 2022-01-01/);
    assert.doesNotMatch(actual, /设定参数|留出验证/);
  });
});

test("个股时间线可回看，缺数不写成未涨停，旧数据刷新失败有提示", async () => {
  await withRenderer(async r => {
    const { DayStrip, DossierChips } = await r.load(base + "/stock/Dossier.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const date = "2026-12-10";
    const d = {
      days: [{ date, missing: "涨停池暂未取到", limit_up: false }], window: [date], date,
      dragon: [{ date }], alerts: [{ date }], themes: [], limit_up_count: 0,
    };
    const html = r.html(() => createElement(MemoryRouter, null, createElement(DayStrip, { d })), {});
    assert.match(html, /href="\/shortline\?date=2026-12-10"/);
    assert.match(textOf(html), /涨停池暂未取到 龙虎榜 异动 1 条/);
    const chips = textOf(r.html(DossierChips, { d }));
    assert.match(chips, /涨停记录缺失/);
    assert.doesNotMatch(chips, /没有涨停/);
  });
  const old = { phase: "closed", updating: true } as Parameters<typeof watchChip>[0];
  assert.equal(watchChip(old, { error: "网络错误" }).tone, "warn");
  assert.match(watchChip(old, { replay: { date: "2026-12-10", clock: "10:20" }, error: "超时" }).text, /回放/);
  const gap = { history: { context: { available: true, items: [] } } } as unknown as StatsData;
  assert.equal(statsCore(gap).find(t => t.key === "extreme")?.text, "—");
});
