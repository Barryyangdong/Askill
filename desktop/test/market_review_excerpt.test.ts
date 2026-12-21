import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

const path = "/src/verticals/finance/journal/MarketReviewExcerpt.tsx";
const date = "2026-12-11";
const source = { id: "ev-0123456789ab", line: "涨停家数 = 32只 (2026-12-11) [ev-0123456789ab]" };
const audit = { total: 1, bound: 1, derived: 0, loose: 0, bad_math: [] };
const cycle = {
  id: "cycle", label: "私人标签", status: "done", text: "结论：盘面分化。\n当日涨停32只[ev-0123456789ab]。",
  audit, evidence_count: 3, cited: [source], unknown_cites: [],
};
const version = {
  date, imported: false, settled: true, finished_at: "2026-12-13T16:01:02.000Z", data_changes: [], sections: [cycle],
  gaps: ["私人缺口"], conditions_note: "私人验证", ai: "私人配置",
};

test("默认收起，只用有效日期读取现有档案，撤销后丢弃迟到的响应", async t => {
  await withRenderer(async r => {
    const { MarketReviewExcerpt, readMarketReviewExcerpt } = await r.load(path);
    const { backend } = await r.load("/src/verticals/finance/lib/backend.ts");
    const controller = new AbortController();
    const read = t.mock.method(backend, "shortlineView", async () => ({ date, versions: [version] }));
    const closed = r.html(MarketReviewExcerpt, { date });
    assert.match(closed, /aria-expanded="false"/);
    assert.match(textOf(closed), /查看前一交易日 AI 市场复盘/);
    assert.equal(r.html(MarketReviewExcerpt, { date: "2026-02-30" }), "");
    await readMarketReviewExcerpt("2026-02-30", controller.signal);
    assert.equal(read.mock.callCount(), 0);
    const pending = readMarketReviewExcerpt(date, controller.signal);
    assert.equal(read.mock.callCount(), 1);
    assert.deepEqual(read.mock.calls[0]!.arguments, ["shortline_review", { date }, controller.signal]);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    await assert.rejects(readMarketReviewExcerpt(date, controller.signal), { name: "AbortError" });
    assert.equal(read.mock.callCount(), 1);
  });
});

test("仅摘录同日同版公开市场结论、来源、生成时点和可核对的原行，不混入汇总、自选、运行中内容", async t => {
  await withRenderer(async r => {
    const { MarketReviewBody, readMarketReviewExcerpt } = await r.load(path);
    const { backend } = await r.load("/src/verticals/finance/lib/backend.ts");
    const other = { ...cycle, text: "结论：私人段落[ev-0123456789ab]" };
    const sections = [
      cycle, { ...cycle, id: "mainline", text: "结论：题材分散[ev-0123456789ab]" },
      { ...other, id: "summary" }, { ...other, id: "verify" }, { ...other, id: "sentiment" },
      { ...other, id: "capital", text: "自选：私人内容[ev-0123456789ab]" },
      { ...other, id: "leader", cited: [{ ...source, line: "watch_quiet 私人内容" }] },
    ];
    t.mock.method(backend, "shortlineView", async () => ({
      date, runs: [{ stages: [other] }], versions: [
        { ...version, date: "2026-12-10", sections: [other] }, { ...version, sections }, { ...version, sections: [other] },
      ],
    }));
    const result = await readMarketReviewExcerpt(date, new AbortController().signal);
    assert.doesNotMatch(JSON.stringify(result), /私人|自选|watch_quiet/);
    const text = textOf(r.html(MarketReviewBody, { date, result }));
    assert.match(text, /情绪复盘 · AI 复盘/);
    assert.match(text, /2026-12-11 收盘数据已定稿/);
    assert.match(text, /2026-12-14 00:01:02（北京时间）生成/);
    assert.match(text, /情绪周期 盘面分化。/);
    assert.match(text, /主线 题材分散/);
    assert.match(text, /查看本段 1 条依据 ev-0123456789ab 涨停家数 = 32只/);
    assert.match(text, /生成时间可能晚于入场/);
    assert.match(text, /不会调用 AI 或发送个人交易/);
  });
});

test("空档、错算、引用对不上或行情已修订时不展示未核对内容", async t => {
  await withRenderer(async r => {
    const { MarketReviewBody, readMarketReviewExcerpt } = await r.load(path);
    const { backend } = await r.load("/src/verticals/finance/lib/backend.ts");
    let view: { date: string; versions: unknown[] } = { date, versions: [] };
    t.mock.method(backend, "shortlineView", async () => view);
    const render = async () => textOf(r.html(MarketReviewBody, {
      date, result: await readMarketReviewExcerpt(date, new AbortController().signal),
    }));
    assert.match(await render(), /本机没有 2026-12-11 的 AI 复盘档案/);
    view = { date: "2026-12-10", versions: [version] };
    assert.match(await render(), /暂时无法读取/);
    const badSections = [
      { status: "failed" }, { audit: undefined }, { audit: { ...audit, loose: 1 } }, { audit: { ...audit, total: 2 } },
      { audit: { ...audit, bad_math: [{ raw: "2+2=3", stated: 3, recomputed: 4, percent: false }] } },
      { cited: [] }, { cited: [{ ...source, line: " " }] }, { unknown_cites: ["ev-abcdef"] },
      { text: cycle.text + "[ev-abcdef]" }, { cited: [{ ...source, id: "ev-abcdef" }] },
      { cited: [{ ...source, line: "原行使用其他编号 [ev-abcdef]" }] },
    ];
    const badVersions = [
      { settled: false }, { settled: null }, { imported: true }, { finished_at: "" }, { data_changes: [{ reason: "更新" }] },
      ...badSections.map(change => ({ sections: [{ ...cycle, ...change }] })),
    ];
    for (const change of badVersions) {
      view = { date, versions: [{ ...version, ...change }] };
      const text = await render();
      assert.match(text, /没有可展示的市场段落/, JSON.stringify(change));
      assert.doesNotMatch(text, /盘面分化|涨停家数/);
    }
  });
});
