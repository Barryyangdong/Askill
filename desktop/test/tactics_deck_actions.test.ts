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

// ------------------------------------------------------------------ 2026-12-24：按钮灰着说原因、提交和排队有字、跑完给小结

test("「开始回测」灰着时原因写在按钮旁：正在核对数据、设置有问题各写各的", async () => {
  await withRenderer(async r => {
    const { DeckActions } = await r.load(path + "DeckActions.tsx");
    const action = { kind: "run", ref };
    const checking = r.html(DeckActions, { action, view });
    assert.match(checking, /<span class="deck-why" role="status">正在核对数据，核对完就能开始<\/span>/);
    assert.match(textOf(checking), /正在核对数据，核对完就能开始 开始回测/);
    const bad = r.html(DeckActions, { action, view: { ...view, presets: [{ ...preset, valid: false }] } });
    assert.match(bad, /<span class="deck-why" role="status">预设当前无法使用。<\/span>/);
    assert.doesNotMatch(r.html(DeckActions, { action, view: { ...view, running: [run] } }), /deck-why/, "已经在跑时不再解释按钮");
  });
});

test("回测进度：刚点下去写「正在提交」，等了几秒写「正在排队」和不用再点，开跑后写「正在回测」，都带时间", async () => {
  await withRenderer(async r => {
    const { Progress } = await r.load(path + "runDesk.tsx");
    const show = (props: object) => textOf(r.html(Progress, props as any));
    assert.match(show({ since: Date.now() }), /正在提交回测 00:0[01] 正在核对规则和可用计算资源，请勿重复提交。/);
    assert.match(show({ since: Date.now() - 9000 }), /正在排队 00:(09|1\d) 前面有回测在跑，轮到就开始，不用再点（最长约半分钟）。/);
    const job = { run_id: "x", owner: { ...ref, version: null }, started_at: new Date(Date.now() - 65_000).toISOString() };
    assert.match(show({ job }), /正在回测.*开始 01:0[5-9] 后台按交易日模拟买卖和仓位。完成后在这里展示结果/);
    assert.match(show({ job, retrying: true }), /正在重新连接.*暂时没读到进度。恢复连接后自动核对这次回测，无需重新提交。/);
    assert.match(show({ job: { ...job, started_at: new Date(Date.now() - 3725_000).toISOString() } }), /1 小时 02 分/, "卡了很久也不写成一长串分钟数");
  });
});

test("战法弹层里最近一次回测带小结；早先没有买入笔数的记录按已平仓笔数写，不写成一笔都没买成", async () => {
  await withRenderer(async r => {
    const { DeckActions } = await r.load(path + "DeckActions.tsx");
    const text = textOf(r.html(DeckActions, { action: { kind: "inspect", ref }, view }));
    assert.match(text, /近 6 个月每个选股日等额买入入选的票，累计 -5\.21%，期间最深回撤 8\.50%。 22 笔已平仓。/);
    assert.match(text, /程序按这次回测的数字写成，没有经过模型 逐笔样本/);
    assert.doesNotMatch(text, /一笔都没买成/);
  });
});

test("战法弹层：最近一次回测没跑成、出错、已取消、样本不足各写原因，不显示成 0；探索类预设写明样本极少", async () => {
  await withRenderer(async r => {
    const { DeckActions } = await r.load(path + "DeckActions.tsx");
    const show = (last: object, over: object = {}) => textOf(r.html(DeckActions, { action: { kind: "inspect", ref },
      view: { ...view, presets: [{ ...preset, ...over, last_run: { ...run, stats: null, ...last } }] } }));
    const refused = show({ status: "refused", refused: { reason: "面板 2026-08-07 还没有算派生列", remedy: "先补面板" } });
    assert.match(refused, /我的最近回测.*面板 2026-08-07 还没有算派生列 先补面板/);
    assert.doesNotMatch(refused, /完整报告|累计收益率/);
    assert.match(show({ status: "failed", error: "回测超过 300 秒" }), /我的最近回测.*回测超过 300 秒/);
    const cancelled = show({ status: "cancelled" });
    assert.match(cancelled, /我的最近回测.*回测已取消/);
    assert.doesNotMatch(cancelled, /没跑成|出错|完整报告/);
    const low = show({ stats: { n: 7, win_rate: 42.86, profit_loss_ratio: null, avg_return: null, max_gain: 60.05, max_loss: -5, low_sample: true, low_sample_reason: "只有 7 笔，少于 20 笔，不给均值类读数" } });
    assert.match(low, /笔数 7 胜率 42\.9% 盈亏比 样本不足 20 笔 平均收益 样本不足 20 笔/);
    // 最近一次带一段结论：样本少的提醒由结论按笔数写，不再另外重复一句
    assert.match(low, /近 6 个月共 7 笔样本。 赚钱的占 42\.9%。 只有 7 笔样本，不到 20 笔，样本太少，这些数说明不了什么。/);
    assert.doesNotMatch(low, /不给均值类读数/);
    assert.doesNotMatch(low, /样本极少/);
    assert.match(show({}, { explore: true }), /样本极少，仅供探索。/);
  });
});

test("战法弹层的规则按执行口径展示：默认用严格口径的文字，选过历史探索时用原始规则", async () => {
  await withRenderer(async r => {
    const { DeckActions } = await r.load(path + "DeckActions.tsx");
    const { rememberTacticSettings } = await r.load(path + "tacticSubmission.ts");
    const strictView = { ...view, presets: [{ ...preset, rules_text: ["【择时】原始规则文字"], strict_rules_text: ["【择时】严格口径文字"] }] };
    const show = () => textOf(r.html(DeckActions, { action: { kind: "inspect", ref }, view: strictView }));
    const strict = show();
    assert.match(strict, /严格执行.*严格口径文字/);
    assert.doesNotMatch(strict, /原始规则文字/);
    const kept = new Map<string, string>();
    const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); },
    } });
    try {
      rememberTacticSettings({ ...settings, execution: "explore" });
      const explore = show();
      assert.match(explore, /历史探索.*原始规则文字/);
      assert.doesNotMatch(explore, /严格口径文字/);
    } finally {
      if (before) Object.defineProperty(globalThis, "localStorage", before);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});
