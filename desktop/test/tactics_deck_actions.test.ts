import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import templates from "../../backtest/tactics/presets.json" with { type: "json" };

const path = "/src/verticals/finance/tactics/";
const ref = { kind: "preset", id: "ice_turnover_first" };
const settings = { range: { months: 6 }, commission_bps: 1, slippage_pct: 0.1, oos_ratio: 0.3, execution: "strict" };
const run = {
  owner: { ...ref, version: null }, status: "done", run_id: "sample", settings, started_at: "2026-12-04T08:00:00.000Z",
  stats: { n: 22, nav_return_pct: -5.21, nav_drawdown_pct: 8.5, nav_closed: 22 },
};
const preset = { ...templates.presets.find(p => p.id === ref.id)!, valid: true,
  rules_text: ["【择时】涨停不超过 35 家"], last_run: run, run_count: 1 };
const view = { presets: [preset], tactics: [], indicators: [], running: [], panel: { first: "2025-01-02", last: "2026-12-18" } };

test("战法卡片打开详情可复制、看规则和回测，报告另开，隐私模式不画预设曲线", async () => {
  await withRenderer(async r => {
    const { DeckActions } = await r.load(path + "DeckActions.tsx");
    const props = { action: { kind: "inspect", ref }, view };
    const html = r.html(DeckActions, props);
    const text = textOf(html);
    assert.match(text, /规则详情.*战法回测.*历史回测.*复制并编辑.*涨停不超过 35 家/);
    assert.match(text, /系统回测.*累计收益曲线.*完整报告.*-5\.21%.*回测战法/);
    assert.doesNotMatch(text, /停用|删除|返回组合|战法库|←/);
    assert.match(html, /aria-label="关闭战法操作"/);
    const linked = r.html(DeckActions, { ...props, context:"我的组合", origin:"m=m1&pane=rules",
      selected:[], addLabel:"加入草稿", onAdd:()=>{} });
    assert.match(textOf(linked), /我的组合.*按日筛选与条件分析.*加入草稿/);
    assert.match(linked, /sample\?m=m1&amp;pane=rules/);
    assert.match(html, /<a [^>]*target="_blank"[^>]*href="\/modes\/report\/sample"/);
    assert.doesNotMatch(textOf(r.html(DeckActions, { ...props, hide: true })), /累计收益曲线/);
  });
});

test("战法回测单独预检，运行中的同一版本可看进度，其他版本不可重复提交", async () => {
  await withRenderer(async r => {
    const { DeckActions } = await r.load(path + "DeckActions.tsx");
    const action = { kind: "run", ref };
    const first = textOf(r.html(DeckActions, { action, view }));
    assert.match(first, /区间.*严格执行.*历史探索.*单独验证战法.*加入模式后按账户仓位计算.*开始回测/);
    assert.match(textOf(r.html(DeckActions, { action, view: { ...view, panel: null } })), /本机暂无可用行情/);
    const live = textOf(r.html(DeckActions, { action, view: { ...view, running: [run] } }));
    assert.match(live, /正在回测.*取消回测/);
    assert.doesNotMatch(live, /开始回测|-5\.21%/);
    const item = { id: "mine", name: "研究", version: 2, enabled: true, run_count: 1,
      versions: [1,2].map(v => ({ ...preset, name: "研究", version: v })),
      last_run: { ...run, owner: { kind: "tactic", id: "mine", version: 1 } } };
    const mine = { ...view, tactics: [item] };
    const current = { kind: "tactic", id: item.id, version: 2 };
    const inspect = textOf(r.html(DeckActions, { action: { kind: "inspect", ref: current }, view: mine }));
    assert.match(inspect, /编辑.*复制并编辑.*停用.*删除/);
    assert.match(inspect, /正在核对当前版本的回测/);
    assert.doesNotMatch(inspect, /-5\.21%/);
    const busy = r.html(DeckActions, { action: { kind: "run", ref: current }, view: { ...mine, running: [item.last_run] } });
    assert.match(textOf(busy), /v1 正在回测/);
    assert.doesNotMatch(textOf(busy), /取消回测/);
    const missing = textOf(r.html(DeckActions, { action: { kind: "edit", ref: { ...current, version: 3 } }, view: mine }));
    assert.match(missing, /找不到对应的战法或版本/);
  });
});

test("战法卡片直接进入新建和复制，保留原版只读", async () => {
  await withRenderer(async r => {
    const { DeckActions } = await r.load(path + "DeckActions.tsx");
    assert.match(textOf(r.html(DeckActions, { action: { kind: "new" }, view })), /新建战法.*保存战法/);
    assert.match(textOf(r.html(DeckActions, { action: { kind: "edit", ref }, view })), /另存为我的战法.*保存战法/);
  });
});

test("模式和战法共用回测设置，成本与验证可拖动也能精确输入，样本外以百分比展示", async () => {
  await withRenderer(async r => {
    const { RunSettingsForm } = await r.load(path + "Detail.tsx");
    const panel = view.panel;
    const html = r.html(RunSettingsForm, { settings: { ...settings, slippage_pct: 0.125 }, panel });
    assert.match(textOf(html), /成本与验证.*佣金万 1 · 滑点 0.125% · 留出 30%.*除权处理/);
    assert.match(html, /type="range"[^>]*aria-label="滑动调整佣金（万分之）"[^>]*min="0" max="30"/);
    assert.match(html, /type="range"[^>]*aria-label="滑动调整滑点（%）"[^>]*min="0" max="2"/);
    assert.match(html, /aria-label="滑点（%）"[^>]*value="0.125"/);
    assert.match(html, /type="range"[^>]*aria-label="滑动调整样本外（%）"[^>]*min="0" max="50"[^>]*value="30"/);
    const mode = r.html(RunSettingsForm, { settings: { ...settings, capital: 50_000, oos_ratio: 0.6 }, panel });
    assert.match(textOf(mode), /样本外比例在 0% 到 50% 之间/);
    assert.doesNotMatch(textOf(mode), /除权处理|50000/);
  });
});

test("保存后只回测服务端返回的版本，预检阻塞或提交超时时不会重复保存", async () => {
  await withRenderer(async r => {
    const { saveTacticDraft } = await r.load(path + "tacticSubmission.ts");
    const { tacticsApi } = await r.load("/src/verticals/finance/lib/tactics.ts");
    const { labApi } = await r.load("/src/verticals/finance/lib/tacticLab.ts");
    let saves = 0, jobs = 0;
    tacticsApi.save = async () => { saves++; return { ok: true, id: "created", version: 3, view }; };
    const fresh = { tactic_id: "created", version: 3 };
    labApi.preflight = async (target: unknown) => {
      assert.deepEqual(target, fresh);
      return { ready: false, blockers: ["缺少区间数据"] };
    };
    tacticsApi.run = async (target: unknown) => {
      assert.deepEqual(target, fresh);
      jobs++;
      throw new Error("回测状态未确认");
    };
    const submit = () => saveTacticDraft("created", 2, preset.tactic, settings, true);
    const blocked = await submit();
    assert.ok(blocked.ok);
    assert.equal(blocked.reason, "缺少区间数据");
    assert.equal(saves, 1);
    assert.equal(jobs, 0);
    labApi.preflight = async () => ({ ready: true });
    const failed = await submit();
    assert.ok(failed.ok);
    assert.equal(failed.source.version, 3);
    assert.equal(failed.reason, "回测状态未确认");
    assert.equal(saves, 2);
    assert.equal(jobs, 1);
  });
});
