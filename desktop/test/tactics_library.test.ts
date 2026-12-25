// 六格统计、回测设置表单、数据覆盖范围、交易模式的入口与战法抽屉：渲染出来断言用户看得到的内容。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import type { MyTactic, PanelStatus, PresetTactic, RunSummary, TacticAst, TacticStats, TacticsView } from "../src/verticals/finance/lib/tactics.ts";

const AST: TacticAst = {
  name: "首板", scope: "stock", pool_exclude: [], timing: { mode: "all", items: [] }, theme: { mode: "all", items: [] },
  stock: { mode: "all", items: [{ ind: "zt", op: "is", value: true }] }, rank: { by: "amount", dir: "desc", top: 5, skip_prev_selected: true },
  fill: { at: "open", skip_limit_open: true, defer_days: 0 }, exits: [], hold_days: [1, 5], default_hold: 5, expire_at: "close", defer_on_limit_down: true,
};
const stats = (over: Partial<TacticStats> = {}): TacticStats => ({
  n: 289, win_rate: 39.79, profit_loss_ratio: 1.29, avg_return: -0.44, avg_return_ci90: [-1.29, 0.41], median_return: -1.25, avg_excess: -0.3,
  max_gain: 60.05, max_loss: -25.16, max_consecutive_losses: 16, covered_days: 58, total_days: 60, low_sample: false, low_sample_reason: null, ...over,
});
const run = (over: Partial<RunSummary> = {}): RunSummary => ({
  run_id: "20261203-190211-a1b2c3", owner: { kind: "tactic", id: "t1", version: 2 }, name: "首板", status: "done",
  started_at: "2026-12-03T10:02:11.000Z", finished_at: "2026-12-03T10:02:13.000Z",
  settings: { range: { months: 3 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 },
  stats: stats(), default_hold: 5, range: { start: "2026-09-03", end: "2026-12-03" }, trading_days: 60, data_as_of: "2026-12-03", refused: null, error: null, ...over,
});
const LOW = stats({ n: 7, win_rate: 42.86, profit_loss_ratio: null, avg_return: null, avg_return_ci90: null, avg_excess: null, low_sample: true, low_sample_reason: "只有 7 笔，少于 20 笔，不给均值类读数" });
const mine = (over: Partial<MyTactic> = {}): MyTactic => ({
  id: "t1", enabled: true, from_preset: null, version: 2, name: "我的首板",
  versions: [
    { version: 1, created_at: "2026-12-01T01:00:00.000Z", name: "我的首板", tactic: AST, rules_text: ["【择股】（全部满足）收盘涨停：是"], rules: [{ section: "择股", text: "（全部满足）收盘涨停：是" }] },
    { version: 2, created_at: "2026-12-02T01:00:00.000Z", name: "我的首板", tactic: AST, rules_text: ["【选股范围】独立个股", "【择股】（全部满足）收盘涨停：是；连板数 = 1 板"], rules: [{ section: "选股范围", text: "独立个股" }, { section: "择股", text: "（全部满足）收盘涨停：是；连板数 = 1 板" }] },
  ],
  last_run: run(), run_count: 3, ...over,
});
const preset = (over: Partial<PresetTactic> = {}): PresetTactic => ({
  id: "first_board", note: "示例参数，非推荐。", description: "当日第一次涨停、不是一字板。", tactic: AST, valid: true,
  rules_text: ["【选股范围】独立个股", "【择股】（全部满足）收盘涨停：是"], last_run: null, run_count: 0, ...over,
});
const PANEL: PanelStatus = {
  empty: false, first: "2026-04-03", last: "2026-12-03", days: 164, no_package: [], failed: {}, gaps: [], pool_days: ["2026-11-23"],
  columns: { daily: { start: "2026-04-03", source: "", note: "" }, lb: { start: "2026-04-10", source: "", note: "" }, pool: { start: "2026-11-23", source: "", note: "", days: 8 } },
  built_at: "2026-12-03T18:50:00+08:00", source_first_day: "2022-01-04", note: "", updating: null, update_error: null, update_last_at: null,
};
const view = (over: Partial<TacticsView> = {}): TacticsView => ({
  indicators: [], not_in_phase1: [], errors: [], running: [], panel: PANEL,
  presets: [preset(), preset({ id: "second_board", tactic: { ...AST, name: "二板确认" }, last_run: run({ owner: { kind: "preset", id: "second_board", version: null }, stats: stats({ n: 143, win_rate: 48.25, profit_loss_ratio: 1.31 }) }), run_count: 1 })],
  tactics: [
    mine(),
    mine({ id: "t2", name: "冰点试错", version: 1, enabled: false, last_run: run({ owner: { kind: "tactic", id: "t2", version: 1 }, stats: LOW }), run_count: 1 }),
    mine({ id: "t3", name: "还没跑过", version: 1, last_run: null, run_count: 0 }),
    mine({ id: "t4", name: "被拒绝的", version: 1, last_run: run({ owner: { kind: "tactic", id: "t4", version: 1 }, status: "refused", stats: null, refused: { reason: "面板 2026-08-07 还没有算派生列", remedy: "先补面板" } }), run_count: 1 }),
  ],
  ...over,
});
const noop = () => undefined;

test("六格统计：没回测、在跑、没跑成、没有样本、样本不足、盈亏比没有分母各写各的，不写成 0；有净值的换成账户读数", async () => {
  await withRenderer(async r => {
    const { detailCells } = await r.load("/src/verticals/finance/tactics/Detail.tsx");
    const line = (x: RunSummary | null) => detailCells(x).map((c: { label: string; value: string }) => `${c.label} ${c.value}`).join(" ");
    assert.equal(line(run()), "笔数 289 胜率 39.8% 盈亏比 1.29 平均收益 -0.44% 最大单笔盈利 +60.05% 最大单笔亏损 -25.16%");
    assert.match(line(run({ stats: LOW })), /笔数 7 胜率 42\.9% 盈亏比 样本不足 20 笔 平均收益 样本不足 20 笔 最大单笔盈利 \+60\.05%/);
    assert.match(line(run({ stats: stats({ n: 0, win_rate: null, profit_loss_ratio: null, avg_return: null, max_gain: null, max_loss: null }) })), /^笔数 0 胜率 没有样本 盈亏比 没有样本/);
    assert.match(line(run({ stats: stats({ profit_loss_ratio: null, profit_loss_ratio_reason: "没有亏损的样本，盈亏比没有分母" }) })), /盈亏比 没有亏损的样本，盈亏比没有分母 平均收益 -0\.44%/);
    for (const [value, x] of [["未回测", null], ["回测中", run({ status: "running", stats: null })], ["没跑成", run({ status: "refused", stats: null })]] as const) {
      assert.ok(detailCells(x).every((c: { value: string; muted?: boolean }) => c.value === value && c.muted), value);
    }
    assert.equal(line(run({ stats: stats({ n: 0, nav_return_pct: 2.75, nav_drawdown_pct: 0.5, nav_trades: 2, nav_closed: 0, nav_avg_return_pct: null, nav_win_rate: null }) })),
      "累计收益率 +2.75% 最大回撤 -0.50% 买入笔数 2 已平仓 0 平仓胜率 — 单笔平均收益 —");
  });
});

test("数据覆盖范围：能回测的区间和各类数据的起点一条不少；没在补、没有没算好的日子就不写那几行；有缺口、空面板、没读到各写各的", async () => {
  await withRenderer(async r => {
    const { PanelCoverage } = await r.load("/src/verticals/finance/tactics/Detail.tsx");
    const html = r.html(PanelCoverage, { panel: PANEL, onUpdate: noop });
    const text = textOf(html);
    assert.match(text, /已算好、能回测： 2026-04-03 到 2026-12-03 ， 164 个交易日。更早的区间选不了/);
    assert.match(text, /连板数从 2026-04-10 起可用.*涨停池快照.*从 2026-11-23 起，共 8 天/);
    assert.match(text, /补到最近交易日/);
    assert.doesNotMatch(text, /已下载：|还没算好：|正在补|中间缺了/);
    assert.match(textOf(r.html(PanelCoverage, { panel: { ...PANEL, gaps: ["2026-08-07"] } })), /已算好、能回测.*中间缺了交易日：2026-08-07/);
    assert.match(textOf(r.html(PanelCoverage, { panel: { ...PANEL, empty: true, first: null, last: null, days: 0 } })), /本机还没有面板数据，回测跑不了/);
    const missing = textOf(r.html(PanelCoverage, { panel: null, errors: ["面板状态没读到：Python 没跑起来"] }));
    assert.match(missing, /面板状态没读到：Python 没跑起来。不知道本机数据覆盖到哪/);
    assert.doesNotMatch(missing, /面板状态没读到：面板状态没读到/);
  });
});

test("回测设置表单：四档区间加自定义；自定义区间早于数据起点时写明", async () => {
  await withRenderer(async (r) => {
    const { RunSettingsForm } = await r.load("/src/verticals/finance/tactics/Detail.tsx");
    const html = r.html(RunSettingsForm, { settings: { range: { start: "2025-01-01", end: "2025-03-31" }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 }, panel: PANEL, onChange: noop });
    const text = textOf(html);
    assert.match(text, /近 3 个月 近 6 个月 近 12 个月 近 24 个月 自定义/);
    assert.match(text, /本机数据 2026-04-03 到 2026-12-03/);
    assert.match(text, /佣金（万分之）.*滑点（%）.*样本外（%）/);
    assert.match(text, /本机数据从 2026-04-03 起，这段区间里没有数据/);
    assert.match(html, /type="date"[^>]*min="2026-04-03"|min="2026-04-03"[^>]*type="date"/);
    const year = r.html(RunSettingsForm, { settings: { range: { months: 12 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 }, panel: PANEL, onChange: noop });
    assert.match(textOf(year), /本机数据从 2026-04-03 起，不够 12 个月，实际从 2026-04-03 起算/);
  });
});

test("从旧链接定位战法，只打开所指战法而不悄悄切到第一条", async () => {
  await withRenderer(async r => {
    const { requestedCard } = await r.load("/src/verticals/finance/tactics/TacticsTab.tsx");
    const card = (query:string) => requestedCard(view({ migrated_rules:{r9:"t1"} }), new URLSearchParams(query));
    assert.equal(card(""), null);
    assert.equal(card("lib=preset"), null);
    assert.deepEqual(card("preset=second_board"), {kind:"preset", id:"second_board"});
    assert.deepEqual(card("tactic=t1&version=1&preset=second_board"), {kind:"tactic", id:"t1", version:1});
    assert.deepEqual(card("rule=r9"), {kind:"tactic", id:"t1", version:2});
    assert.equal(card("tactic=deleted").id, "deleted");
    assert.equal(card("rule=unknown").id, "");
    assert.equal(card("tactic=t1&version=invalid").version, 0);
  });
});

test("面板状态：已下载到哪天、已算好到哪天、正在补哪一段；被拒绝时原样写出那句说明", async () => {
  await withRenderer(async (r) => {
    const { PanelCoverage } = await r.load("/src/verticals/finance/tactics/Detail.tsx");
    const { panelPollMs } = await r.load("/src/verticals/finance/tactics/TacticsTab.tsx");
    const show = (panel: Partial<PanelStatus> | null, extra: Record<string, unknown> = {}) => r.html(PanelCoverage, { panel: panel ? { ...PANEL, ...panel } : null, onUpdate: noop, ...extra });
    const building = {
      active: true as const, inferred: false, pid: 77010, since: "2026-12-03T20:37:02+08:00", action: "build", range: { start: "2024-12-02", end: "2026-04-02" }, phase: "fetch", current: "2025-04-07",
      text: "另一个任务正在回补历史 2024-12-02 至 2026-04-02（2026-12-03 20:37 开始，正在下载行情，到 2025-04-07）",
    };
    const html = show({
      ready: true, files: { first: "2025-04-07", last: "2026-12-03", days: 405 }, updating: building,
      pending: { count: 241, first: "2025-04-07", last: "2026-04-02", reason: "这些日子的行情已经下载，派生数据要等这一轮回补结束后一起算，算好之前回测不用它们" },
    });
    const text = textOf(html);
    assert.match(text, /已算好、能回测： 2026-04-03 到 2026-12-03 ， 164 个交易日/);
    assert.match(text, /已下载： 2025-04-07 到 2026-12-03 ， 405 天/);
    assert.match(text, /还没算好： 2025-04-07 到 2026-04-02 ， 241 天。 这些日子的行情已经下载.*算好之前回测不用它们/);
    assert.match(text, /正在补 另一个任务正在回补历史 2024-12-02 至 2026-04-02（2026-12-03 20:37 开始，正在下载行情，到 2025-04-07）/);
    assert.match(html, /<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*正在补/, "别人在写面板时不让再点更新");
    // 推断出来的（没有登记进度）：照写那句话
    const inferred = textOf(show({ updating: { ...building, inferred: true, pid: null, since: null, current: null, text: "有进程正在回补行情" } }));
    assert.match(inferred, /有进程正在回补行情 （没有登记进度，是按最近有新文件写入推断的）/);
    // 下载了但一天都没算好
    const notReady = textOf(show({ ready: false, first: null, last: null, days: 0, files: { first: "2025-04-07", last: "2025-06-30", days: 56 } }));
    assert.match(notReady, /行情已经下载，但派生数据还一天都没算好，现在没法回测/);
    assert.match(notReady, /已下载： 2025-04-07 到 2025-06-30/);
    // 刚点更新被拒绝 / 上一次被拒绝：reason 和 remedy 原样
    const refused = { reason: "另一个任务正在补到最近交易日，等它结束再更新", remedy: "面板一次只能有一个任务在写；等它结束后再点一次" };
    assert.match(textOf(show({}, { refused })), /另一个任务正在补到最近交易日，等它结束再更新 （面板一次只能有一个任务在写；等它结束后再点一次）/);
    assert.match(textOf(show({ update_refused: refused })), /另一个任务正在补到最近交易日/);
    const empty = { empty: true, first: null, last: null, days: 0 };
    const first = show(empty);
    assert.match(textOf(first), /本机还没有面板数据.*日线行情需联网.*预计 10–20 分钟/);
    assert.match(first, /<button[^>]*>(?:(?!<\/button>).)*下载近 3 个月行情/);
    assert.doesNotMatch(textOf(first), /命令行|补到最近交易日/);
    assert.doesNotMatch(text, /下载近 3 个月行情/);
    const starting = show({ ...empty, updating: building });
    assert.match(starting, /<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*正在补/);
    assert.match(textOf(starting), /正在下载行情，到 2025-04-07/);
    assert.match(textOf(show({ ...empty, update_error: "下载超时" })), /下载超时/);
    assert.match(textOf(show(empty, { refused })), /等它结束再更新/);
    assert.match(textOf(show(null, { errors: ["面板状态没读到：Python 没起来"] })), /面板状态没读到：Python 没起来/);
    // 补到最近交易日问得勤，回补历史问得稀
    assert.equal(panelPollMs({ ...building, action: "update" }), 4000);
    assert.equal(panelPollMs(building), 20000);
  });
});

test("旁路数据回补的几趟：面板更新前后、21:00 夜间补齐、02:00 夜间重算各写一行；排队、没补全各写各的；老服务端没有夜里两趟也能画", async () => {
  await withRenderer(async (r) => {
    const { SideCoverage } = await r.load("/src/verticals/finance/tactics/Detail.tsx");
    const at = "2026-12-15T13:00:00.000Z";
    const runOf = (phase: string, over: Record<string, unknown> = {}) => ({ phase, day: "2026-12-15", started_at: at, finished_at: at, ok: true, problems: [], notes: [], rederived_since: null, ...over });
    const text = textOf(r.html(SideCoverage, { runs: {
      running: true, pre: runOf("pre"), post: runOf("post", { notes: ["分钟线补了 1 天"] }),
      night: runOf("night", { ok: false, problems: ["龙虎榜停在 2026-12-15：连不上"] }),
      heavy: runOf("heavy", { ok: null, queued: true, finished_at: null }),
    } }));
    assert.match(text, /题材成分快照那一趟补好了/);
    assert.match(text, /面板补到当天后那一趟补好了：分钟线补了 1 天/);
    assert.match(text, /21:00 夜间补齐没补全：龙虎榜停在 2026-12-15：连不上。下一次定时任务会接着补/);
    assert.match(text, /02:00 夜间重算在排队，等复盘补数这些大活做完再开始/);
    const old = textOf(r.html(SideCoverage, { runs: { running: false, pre: runOf("pre"), post: null } }));
    assert.match(old, /题材成分快照那一趟补好了/);
    assert.doesNotMatch(old, /夜间/);
  });
});

test("战法拖动排序：往下拖落在目标后面，往上拖落在目标前面", async () => {
  await withRenderer(async (r) => {
    const { dragOrder } = await r.load("/src/verticals/finance/tactics/TacticWorkspace.tsx");
    assert.deepEqual(dragOrder(["a", "b", "c", "d"], "a", "c"), ["b", "c", "a", "d"]);
    assert.deepEqual(dragOrder(["a", "b", "c", "d"], "d", "b"), ["a", "d", "b", "c"]);
    assert.equal(dragOrder(["a", "b"], "a", "a"), null);
    assert.equal(dragOrder(["a", "b"], "x", "a"), null);
  });
});

test("模式与战法合并：/modes/tactics 仅兼容旧入口；/modes 带旧参数时先跳到新地址（不渲染旧页面）", async () => {
  await withRenderer(async (r) => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { ModesRoute, TacticsRoute } = await r.load("/src/verticals/finance/tactics/ModesRoute.tsx");
    const page = (path: string, C: unknown) => textOf(r.html(() => createElement(MemoryRouter, { initialEntries: [path] }, createElement(C as never)), {}));
    for (const path of ["/modes", "/modes?m=6f1c2a34-0000-4000-8000-000000000001"]) {
      const mine = page(path, ModesRoute);
      assert.match(mine, /交易模式/, path);
      assert.match(mine, /正在读取模式…/, path);
      assert.doesNotMatch(mine, /正在读取战法|战法 模式 观察|我的规则|经典战法/, path);
    }
    for (const old of ["/modes?view=rules", "/modes?view=patterns", "/modes?pattern=leader", "/modes?run=abc", "/modes?view=watch", "/modes?view=tactics&tactic=t1", "/modes?mode=abc"]) {
      assert.equal(page(old, ModesRoute), "", `${old}：先跳走，不渲染`);
    }
    const lib = page("/modes/tactics?tactic=t1", TacticsRoute);
    assert.equal(lib, "", "不挂载旧页面");
  });
});

test("战法目录不向 AI 登记页面上下文，也不碰台账", () => {
  const dir = new URL("../src/verticals/finance/tactics/", import.meta.url);
  for (const name of fs.readdirSync(dir)) {
    if (!/\.tsx?$/.test(name)) continue;
    const source = fs.readFileSync(new URL(name, dir), "utf8");
    assert.doesNotMatch(source, /core\/ai\/pageContext|useAiPage|useAiDraft|AiPageProvider/, `${name} 不能登记页面上下文`);
    assert.doesNotMatch(source, /ledgerUpsert|backend\.ledger|\/ledger\b/, `${name} 不能写台账`);
  }
});

test("交易模式：共用缓存里已有战法视图（侧栏或上次进来取过）就直接画，不再出「正在读取」；没有时才出", async () => {
  await withRenderer(async (r) => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { ModesTab } = await r.load("/src/verticals/finance/tactics/ModesTab.tsx");
    const { TACTICS_VIEW_KEY } = await r.load("/src/verticals/finance/tactics/tacticsViewQuery.ts");
    const page = (client: any, path = "/modes") => textOf(r.html(() => createElement(MemoryRouter, { initialEntries: [path] }, createElement(ModesTab)), {}, { client }));
    const cold = page(r.queryClient());
    assert.match(cold, /正在读取模式/);
    const warm = r.queryClient();
    warm.setQueryData(TACTICS_VIEW_KEY, view({ modes: [], trash: { days: 30, tactics: [], modes: [] } }));
    const shown = page(warm);
    assert.doesNotMatch(shown, /正在读取模式/);
    assert.match(shown, /交易模式.*战法库.*新建模式/);
    assert.doesNotMatch(shown, /我的首板/);
    assert.match(page(warm, "/modes?workspace=tactics"), /战法库.*新建战法.*我的首板/);
  });
});


test("战法对比按段名对齐，保留多组买点、缺项和未变化的服务端文字", async () => {
  await withRenderer(async r => {
    const { RuleCompare } = await r.load("/src/verticals/finance/tactics/RuleFlow.tsx");
    const pool = { section: "选股范围", text: "独立个股" };
    const current = { key: "a", title: "首板 v2", rules: [pool, { section: "盘中买点", text: "第 1 组" }, { section: "盘中买点", text: "第 2 组" }] };
    const options = [{ key: "b", title: "首板 v1", rules: [pool, { section: "卖点", text: "持有到期" }] }];
    const text = textOf(r.html(RuleCompare, { current, options }));
    assert.match(text, /2 项文字差异.*选股范围 独立个股 独立个股.*盘中买点 有差异 第 1 组 第 2 组 无此项.*卖点 有差异 无此项 持有到期/);
  });
});


test("战法抽屉按报告带回的版本打开，缺失的版本不能自动显示其他战法或最新版", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { ModesTab } = await r.load("/src/verticals/finance/tactics/ModesTab.tsx");
    const { TACTICS_VIEW_KEY } = await r.load("/src/verticals/finance/tactics/tacticsViewQuery.ts");
    const client = r.queryClient();
    const ast: TacticAst = { ...AST, stock: { mode: "all", items: [
      ...AST.stock.items, { ind: "lb", op: "between", value: [1, 1] }, { ind: "yz", op: "is", value: false },
    ] } };
    client.setQueryData(TACTICS_VIEW_KEY, view({ presets: [preset({ tactic: ast })] }));
    const page = (p: string) => textOf(r.html(() => createElement(MemoryRouter, { initialEntries: ["/modes?" + p] }, createElement(ModesTab)), {}, { client }));
    const detail = (p:string) => page(p).split("规则详情").at(-1)!;
    assert.match(detail("preset=first_board"), /形态条件 首板 · 非一字.*排序保留 成交额前 5/);
    assert.match(page("tactic=t1&version=1"), /v2（最新） v1.*规则详情.*复制并编辑/);
    assert.match(detail("tactic=t1&version=2"), /复制并编辑.*我的最近回测.*完整报告/);
    for (const p of ["tactic=t1&version=88", "tactic=missing&version=1", "preset=missing", "rule=missing"]) {
      const missing = page(p);
      assert.match(missing, /找不到对应的战法或版本/);
      assert.doesNotMatch(missing, /完整报告|按日筛选与条件分析|规则详情/);
    }
  });
});

test("回测进度区写明断网重连，进度不能串到同名或其他版本", async () => {
  await withRenderer(async r => {
    const { Progress, sameVersion } = await r.load("/src/verticals/finance/tactics/runDesk.tsx");
    const live = run({ status: "running", stats: null, finished_at: null });
    const progress = (retrying: boolean) => textOf(r.html(Progress, { job: live, retrying }));
    assert.match(progress(false), /正在回测.*开始/);
    assert.match(progress(true), /正在重新连接.*无需重新提交/);
    assert.ok(sameVersion(live.owner, {...live.owner}));
    assert.ok(!sameVersion(live.owner, {...live.owner,version:1}));
    assert.ok(!sameVersion(live.owner, {...live.owner,id:"other"}));
    assert.ok(!sameVersion(live.owner, {kind:"preset",id:live.owner.id,version:null}));
  });
});

test("题材数据把首次记录和可用于回测的起点分开，缺分钟线时仍解释历史缺口", async () => {
  await withRenderer(async (r) => {
    const { SideCoverage } = await r.load("/src/verticals/finance/tactics/Detail.tsx");
    const text = textOf(r.html(SideCoverage, { side: { theme: { exact_from: "2026-12-04", start: "2026-12-07", days: 10 } } }));
    assert.match(text, /从\s*2026-12-07\s*起，\s*10\s*天/);
    assert.match(text, /首次记录于\s*2026-12-04\s*，此前无法判断龙头池/);
    assert.match(text, /选股当天或此前最近一次记录/);
  });
});
