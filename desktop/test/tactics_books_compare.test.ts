import assert from "node:assert/strict";
import { test } from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

const file = "/src/verticals/finance/tactics/BookComparison.tsx";
const a = { name: "测试模式甲", id: "one", version: 2, versions: [], book: { enabled: true } };
const b = { ...a, name: "测试模式乙", id: "two", book: { enabled: false } };
const noop = () => {};
const props = { modes: [a, b], current: a, open: true, toggle: noop, onOpen: noop, copy: noop, hide: false };

test("只有一套记账时引导复制改一条规则，两套时选账对照，隐私模式不取对照", async () => {
  await withRenderer(async r => {
    const { BookComparison } = await r.load(file);
    const render = (over = {}) => textOf(r.html(BookComparison, { ...props, ...over }));
    assert.doesNotMatch(render(), /高阶|会员|虚构/);
    assert.match(render({ modes: [a] }), /复制这套，改一条规则.*开始每日模拟/);
    assert.match(render(), /测试模式甲.*测试模式乙 · 已停用.*近 20 日.*正在核对/);
    assert.match(render({ hide: true }), /隐私模式已隐藏/);
    assert.doesNotMatch(render({ hide: true }), /测试模式甲|测试模式乙/);
  });
});

test("给出分歧日期、回放与原账入口，成交和候选分开，缺数据不补零", async () => {
  await withRenderer(async r => {
    const { BookResult } = await r.load(file);
    const date = "2026-12-04";
    const row = { code: "000001", name: "样例甲", left: "模拟买入", right: "名额已满", different: true };
    const side = { version: 1, start: date, asOf: date, source: "事后回放", screening: [], metrics: { gain: 4.2, drawdown: 7.5 } };
    const data = {
      date, start: date, count: 1, dates: [date], warnings: ["行情快照不同"], left: side, right: { ...side, metrics: null },
      changes: [{ date, trades: 1, candidates: 1 }], comparedPlans: 1, comparedTrades: 1,
      prior: { note: "2026-12-03 收盘后的共同候选", rows: [row] },
      first: { date, scope: "当日模拟流水", row }, trades: [row], candidates: [{ ...row, left: "首板", right: null }],
    };
    const render = (over = {}) => textOf(r.html(BookResult, { ...props, data: { ...data, ...over }, onDate: noop }));
    const text = render();
    for (const label of ["v1", "账本待更新", "事后回放", "+4.20%", "-7.50%", "查看 B 原账", "行情快照不同", "首处分歧", "流水不同 1 / 1 天", "名额已满", "上一交易日共同入选", "2026-12-03 收盘后的共同候选", "共同 0", "仅 A 1", "未列为候选", "不构成投资建议"]) {
      assert.ok(text.includes(label), label + " 缺失 " + text);
    }
    assert.doesNotMatch(text, /0\.00%/);
    assert.match(text, /缺少 A v1、 B v1 的规则存档/);
    assert.match(text, /当日模拟流水.*仅 A 0 只.*仅 B 0 只.*共同 1 只.*其中 1 只处理不同/);
    assert.match(text, /收盘后候选.*仅 A 1 只.*仅 B 0 只.*共同 0 只/);
    assert.match(render({ candidates: null, trades: null, first: null }), /当日模拟流水 · 缺少完整记录.*缺少当日完整流水.*缺少当日完整计划/);
    const spec = { max_holdings: 5, max_per_theme: null, max_per_stock: 2, pick_cap: 8, default_tier: 6,
      take_order: "by_order", strategies: [{ enabled: true, lot: "equal" }] };
    const latest = { version: 2, spec: { ...spec, max_holdings: 99 }, rules: [{ section: "名额", text: "新版规则" }] };
    const left = { ...a, versions: [latest, { version: 1, spec, rules: [{ section: "风控 1", text: "不开新仓" }] }] };
    const right = { ...b, versions: [latest, { version: 1, spec: { ...spec, max_holdings: 3, max_per_theme: 1 },
      rules_text: ["【风控 1】减仓"] }] };
    const archived = textOf(r.html(BookResult, { ...props, modes: [left, right], data, onDate: noop }));
    assert.match(archived, /账本规则 · A v1 与 B v1.*持股名额.*最多 5 只.*最多 3 只.*同题材上限.*不限.*最多 1 只.*风控 1.*不开新仓.*减仓.*等分.*单只预算/);
    assert.doesNotMatch(archived, /99 只|新版规则|每天候选上限/);
  });
});
