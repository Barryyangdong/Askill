// 模式重做（首屏、模式页三个页签、三步向导、盘中版、旧地址）：渲染展示组件，断言用户看得到的内容
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createElement, type ComponentType } from "react";
import { withRenderer, textOf, type Renderer } from "./helpers/render.ts";

const dir = "/src/verticals/finance/modes/";
const catalogDir = new URL("../src/verticals/finance/tactics/catalog/", import.meta.url);
const catalog = JSON.parse(fs.readFileSync(new URL("modeCatalog.json", catalogDir), "utf8"));
const picksOf = (key: string) => JSON.parse(fs.readFileSync(new URL(`modeCatalog.${key}.json`, catalogDir), "utf8")).picks;
const noop = () => {};
/** 目录里的百分数在页面上的写法（正数带 +），拼进正则用；目录重算后数字会变，断言从目录取，不写死 */
const sp = (v: number) => (v > 0 ? "\\+" : "") + v.toFixed(2) + "%";
const BANNED = /战法|示例|账本|回放|指纹|望月分时|分时模拟|目标价/;

async function inRouter(r: Renderer, url: string, component: ComponentType<any>, props: object, client?: unknown) {
  const { MemoryRouter } = await r.load("react-router-dom");
  return r.html(() => createElement(MemoryRouter, { initialEntries: [url] }, createElement(component, props)), {}, client ? { client: client as never } : undefined);
}

const provenance = (name: string, version = 1) => ({ mode_id: "m1", name, version, statement: "历史统计不代表未来收益，不构成投资建议", computed_by: "程序" });
const summary = (over: object = {}) => ({ status: "recording", start: "2026-12-01", days: 21, trading_days: 15, equity: 203000, return_pct: 1.5, max_drawdown_pct: 2.1, corrections: 0, as_of: "2026-12-19", note: null, ...over });
/** 目录里的内置模式（名字、版本、数字都从目录读；目录重算或换阵容后不用改测试） */
const SC = catalog.showcase[0];
/** 拼进正则用 */
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const showcaseEntry = { id: "s1", kind: "showcase", name: SC.name, version: SC.version, description: "按行情换打法", today: { day: "2026-12-19", for_day: "2026-12-22", action: "trade", text: "可以出手，2 只符合", preview: false }, today_note: null, record: summary() };
const intradayEntry = { id: "intraday", kind: "intraday", name: "乌江望月 · 盘中版", version: 1, description: null, today: null, today_note: null, record: null };
const home = (over: object = {}) => ({ mine: [], showcase: [showcaseEntry, intradayEntry], statement: "", ...over });

test("首屏：还没有我的模式时看到「你平时怎么做短线？」和 6 个打法（各带每天都做的平均每笔）；内置模式观察中，卡片写门槛和固定说明", async () => {
  await withRenderer(async r => {
    const { ModesHomeView } = await r.load(dir + "ModesHome.tsx");
    const closing = { id: "s3", kind: "showcase", name: "乌江望月 · 收盘版", version: 3, description: "六条打法轮动", today: null, today_note: "还没开始记", record: summary({ status: "off", start: null, trading_days: 0, note: "还没开始记" }) };
    const html = await inRouter(r, "/modes", ModesHomeView, { home: home({ showcase: [showcaseEntry, closing, intradayEntry] }), homeError: null, catalog, catalogError: null, picked: null, onPick: noop, onAdopt: noop });
    const text = textOf(html);
    assert.match(text, /你平时怎么做短线？/);
    assert.equal(html.match(/role="radio"/g)?.length, 6);
    const fb = catalog.archetypes.find((a: { key: string }) => a.key === "first_board");
    assert.match(text, new RegExp(`打首板 每天都做 平均每笔 ${sp(fb.baseline.all.avg_pct)}`));
    // 标题「内置模式」加「观察中」，下面一行说明；门槛逐条在 ⓘ 里
    assert.match(text, /内置模式 观察中 .*还没有哪个内置模式过了我们自己定的六条门槛，下面这几个每天收盘后照常记计划，看实跑记录说话。/);
    assert.match(html, /aria-label="六条门槛"/);
    for (const g of SC.gates) assert.ok(html.includes(g.label), g.label);
    assert.doesNotMatch(text, /招牌/);
    assert.doesNotMatch(html, /modes-pass-tag/, "现在没有过关的，卡上不标「过关」");
    // 有目录条目的卡：历史一行（年数按目录区间算）、门槛过了几条和没过的那几条、固定说明
    const st = SC.stats;
    const years = Math.max(1, Math.round((Date.parse(st.last) - Date.parse(st.first)) / 86_400_000 / 365));
    const miss = SC.gates.filter((g: { pass: boolean }) => !g.pass);
    const gatesText = miss.length ? `六条门槛过了 ${SC.gates.length - miss.length} 条，没过：${miss.map((g: { label: string; detail: string }) => `${g.label}（${g.detail}）`).join("；")}` : "六条门槛都过了";
    assert.match(text, new RegExp(`${esc(SC.name)} 按行情换打法 12-22：可以出手，2 只符合 实跑第 15 天 · 累计 \\+1.50% · 刚开始记 ${years} 年回测 ${st.first.slice(0, 7)} 至 ${st.last.slice(0, 7)}：累计 ${sp(st.total_pct)} ，同期上证 ${sp(st.benchmark_pct)} ，最大回撤 ${st.max_dd_pct.toFixed(2)}% ${esc(gatesText)} ${esc(SC.disclosure)}`));
    // 没有目录条目的收盘版：写明多年回测算不了
    assert.match(text, /乌江望月 · 收盘版 六条打法轮动 实跑记录从第一个收盘日起记 要用到分钟数据，多年回测算不了，只看实跑记录/);
    // 盘中版只在页脚留入口
    assert.doesNotMatch(text.slice(0, text.indexOf("高级：")), /盘中版/);
    assert.match(text, /盘中按分钟出手的： ?乌江望月 · 盘中版/);
    assert.match(html, /href="\/modes\?m=intraday"/);
    assert.match(text, /高级：战法库与规则编辑器/);
    assert.match(html, /href="\/modes\/advanced"/);
    assert.doesNotMatch(text.replace("高级：战法库与规则编辑器", ""), BANNED);
    assert.doesNotMatch(text, /体检结果/, "没选打法前不出体检");
    const fresh = textOf(await inRouter(r, "/modes", ModesHomeView, { home: home({ showcase: [{ ...showcaseEntry, record: summary({ status: "waiting", start: null, trading_days: 0, note: "从 12-22 收盘后开始记" }) }] }), homeError: null, catalog, catalogError: null, picked: null, onPick: noop, onAdopt: noop }));
    assert.match(fresh, /实跑记录从第一个收盘日起记/);
    assert.equal(fresh.match(/实跑记录从第一个收盘日起记/g)?.length, 1, "同一句只出现一次");
    assert.doesNotMatch(fresh, /从 12-22 收盘后开始记/);
    // 将来有过关的：那张卡上标「过关」，标题旁不再写观察中
    const passed = { ...catalog, showcase: [{ ...SC, status: "passed", gates: SC.gates.map((g: object) => ({ ...g, pass: true })) }] };
    const ok = textOf(await inRouter(r, "/modes", ModesHomeView, { home: home(), homeError: null, catalog: passed, catalogError: null, picked: null, onPick: noop, onAdopt: noop }));
    assert.match(ok, /最大回撤 [\d.]+% 过关 六条门槛都过了/);
    assert.doesNotMatch(ok, /观察中|还没有哪个内置模式/);
    // 旧链接指向已下线的模式：顶上一条能关掉的轻提示，用后端原话
    const gone = await inRouter(r, "/modes", ModesHomeView, { notice: "「冰点首板模式」已经下线：五年回测亏损", onDismiss: noop, home: home(), homeError: null, catalog, catalogError: null, picked: null, onPick: noop, onAdopt: noop });
    assert.match(textOf(gone), /^模式 「冰点首板模式」已经下线：五年回测亏损 知道了/);
  });
});

test("首屏体检：每笔数字主推、样本少照写、五档都亏写成一句大字，主按钮只有一个", async () => {
  await withRenderer(async r => {
    const { ModesHomeView } = await r.load(dir + "ModesHome.tsx");
    for (const a of catalog.archetypes) {
      const html = await inRouter(r, "/modes", ModesHomeView, { home: home(), homeError: null, catalog, catalogError: null, picked: a.key, onPick: noop, onAdopt: noop });
      const text = textOf(html);
      assert.match(text, new RegExp(`${a.label} · 体检结果`));
      assert.match(text, /每天都做 .*平均每笔 .*赚钱的笔数占比 .*出手天数/);
      assert.match(text, /按行情冷热拆开|行情冷热 出手天数 赚钱的笔数占比 平均每笔/);
      if (a.baseline.every_regime_loses) assert.match(text, /过去 \d+ 年，每一档行情平均每笔都是亏的/);
      if (a.baseline.by_regime.some((x: { days: number }) => x.days < 30)) assert.match(text, /样本少/);
      const checkup = text.slice(text.indexOf("体检结果"), text.indexOf("内置模式"));
      assert.doesNotMatch(checkup, /累计/, "体检不推累计收益");
      assert.equal(html.match(/加筛选再看|只在这几档做，定成我的模式/g)?.length, 1);
      // 五档都亏：主按钮引去加筛选，「照样定下来」只是文字链接；有赚的档：只在这几档做
      if (a.baseline.every_regime_loses) assert.match(checkup, /加筛选再看 照样定下来/);
      else assert.match(checkup, /只在这几档做，定成我的模式/);
    }
  });
});

test("首屏：已经有我的模式的人看到横条卡，写明是哪天的计划；本机不限个数，「再定一个」一直能点", async () => {
  await withRenderer(async r => {
    const { ModesHomeView } = await r.load(dir + "ModesHome.tsx");
    const mine = { id: "my1", kind: "mine", name: "我的首板", version: 3, description: null, today: { day: "2026-12-19", for_day: "2026-12-22", action: "rest", text: "休息（行情中性）", preview: false }, today_note: "行情中性这一档你定的是不做", record: summary({ trading_days: 25 }) };
    const member = textOf(await inRouter(r, "/modes", ModesHomeView, { home: home({ mine: [mine] }), homeError: null, catalog, catalogError: null, picked: null, onPick: noop, onAdopt: noop }));
    assert.match(member, /我的模式 再定一个 我的首板 · 第 3 版 12-22 休息 实跑第 25 天 · 累计 \+1.50%/);
    assert.doesNotMatch(member, /你平时怎么做短线|明天|今天/, "写日期，不写「明天 / 今天」");
    assert.match(member, new RegExp(`${esc(SC.name)} 按行情换打法 12-22：可以出手，2 只符合`));
    // 生效日日历算不出来：写哪天收盘后记下；预演带小标
    const noDay = textOf(await inRouter(r, "/modes", ModesHomeView, { home: home({ mine: [{ ...mine, today: { ...mine.today, for_day: null, action: "trade", text: "可以出手，3 只符合", preview: true } }] }), homeError: null, catalog, catalogError: null, picked: null, onPick: noop, onAdopt: noop }));
    assert.match(noDay, /我的首板 · 第 3 版 12-19 收盘后记下：看 3 只 预演/);
    const waiting = textOf(await inRouter(r, "/modes", ModesHomeView, { home: home({ mine: [{ ...mine, today: null, today_note: "从 2026-12-23 收盘后开始记", record: summary({ status: "waiting", start: null, trading_days: 0, note: "从 2026-12-23 收盘后开始记" }) }] }), homeError: null, catalog, catalogError: null, picked: null, onPick: noop, onAdopt: noop }));
    assert.equal(waiting.match(/从 2026-12-23 收盘后开始记/g)?.length, 1, "同一句只出现一次");
    const many = await inRouter(r, "/modes", ModesHomeView, { home: home({ mine: [mine, { ...mine, id: "my2", name: "我的低吸" }, { ...mine, id: "my3", name: "我的连板" }] }), homeError: null, catalog, catalogError: null, picked: null, onPick: noop, onAdopt: noop });
    assert.doesNotMatch(many, /<button[^>]*disabled=""[^>]*>再定一个/);
    assert.match(textOf(many), /我的首板 .*我的低吸 .*我的连板/);
    assert.doesNotMatch(textOf(many), /会员|一次记 1 个|名额/);
  });
});

// ---------------------------------------------------------------- 模式页 · 今天

const candidate = {
  order: 1, code: "600001", name: "样例一", reasons: ["打首板 · 当天成交额第 1", "题材：机器人"], buy_text: "开盘买，开盘就涨停则放弃", planned_amount: 40000,
  facts: [{ label: "连板", text: "首板" }, { label: "成交额", text: "3.2 亿" }],
  checks: [{ text: "当天涨停", reading: "是" }, { text: "换手率 ≤ 20%", reading: "8.1%" }],
};
const holding = { code: "600002", name: "样例二", buy_date: "2026-12-17", hold_days: 2, max_hold_days: 5, state: "拿着，最多还拿 3 天", sell: [{ text: "止损价 9.10（买入价下方 7%）", price: 9.1, due: false }, { text: "最晚 12-24 收盘卖", price: null, due: false }], float_pnl: 1200, float_pct: 3.2 };
const today = (over: object = {}) => ({
  provenance: provenance(SC.name, SC.version), kind: "showcase",
  day: "2026-12-19", for_day: "2026-12-22", next_note: null, days: ["2026-12-19", "2026-12-18", "2026-12-17"], replayed: false, recorded_at: "2026-12-19T17:45:00+08:00",
  action: "trade", headline: "12-22（周一）的计划：可以出手，1 只符合",
  reason: { regime: { day: "2026-12-19", index: 18, band: 0, label: "冰点", choice: "normal", in_range: true, note: null }, max_holdings: 5, per_stock: 2, cap_tenths: 10, text: "" },
  candidates: [candidate], holdings: [holding], empty_reason: null, past: false, plan_status: "ready", preview: false, preview_note: null, statement: "", ...over,
});

test("今天：最大的字是结论，理由一行，符合规矩的票逐条看默认收起，底部写出处和不构成投资建议", async () => {
  await withRenderer(async r => {
    const { TodayPanel } = await r.load(dir + "ModePage.tsx");
    const html = await inRouter(r, "/modes?m=s1", TodayPanel, { view: today(), onDay: noop, hide: false, reconcile: false });
    const text = textOf(html);
    assert.match(html, /class="modes-hero is-trade">12-22（周一）的计划：可以出手，1 只符合</);
    assert.match(text, /12-19 收盘后记下 /, "翻日条写信号日");
    assert.match(text, /12-19 收盘行情冰点（情绪指数 18），在这套规矩的出手范围 最多拿 5 只，每只最多 2 成/);
    assert.match(text, /符合规矩的 1 只 .*样例一.*开盘买，开盘就涨停则放弃 计划 40,000 元 首板 成交额 3.2 亿 打首板 · 当天成交额第 1 · 题材：机器人 逐条看 当天涨停 是 换手率 ≤ 20% 8.1%/);
    assert.doesNotMatch(text, /连板 首板/);
    assert.match(html, /<details class="modes-checks"><summary>逐条看/);
    assert.doesNotMatch(html, /<details class="modes-checks" open/);
    assert.match(text, /模拟账户手里的 1 只 程序按规矩记的虚拟账户，不是你的真实持仓 .*样例二.*拿着，最多还拿 3 天 \+3.20% · 1,200 元 止损价 9.10（买入价下方 7%） · 最晚 12-24 收盘卖/);
    assert.doesNotMatch(text, /（9.10）|明天|今天/);
    assert.ok(text.includes(`出自「${SC.name}」第 ${SC.version} 版 · 程序按规矩算出，不经过 AI · 历史统计不代表未来收益，不构成投资建议`));
    assert.doesNotMatch(text, /今天你是按规矩做的吗/, "内置模式不连交易日志");
    assert.doesNotMatch(text, BANNED);
    const masked = textOf(await inRouter(r, "/modes?m=s1", TodayPanel, { view: today(), onDay: noop, hide: true, reconcile: false }));
    assert.doesNotMatch(masked, /40,000|1,200 元|9\.10/);
    assert.match(masked, /••••/);
  });
});

test("今天：我的模式能去核对自己守没守规矩；17:45 以前写明这是昨天收盘后记下的；没有票写原因", async () => {
  await withRenderer(async r => {
    const { TodayPanel } = await r.load(dir + "ModePage.tsx");
    const regime = { day: "2026-12-18", index: 32.4, band: 1, label: "低迷", choice: "off", in_range: false, note: null };
    const mine = today({ kind: "mine", provenance: provenance("我的首板", 3), day: "2026-12-18", for_day: "2026-12-21", days: ["2026-12-18"], candidates: [], holdings: [], action: "rest",
      headline: "12-21（周一）的计划：休息（行情低迷）", next_note: "下一份计划在 12-21 收盘后（约 17:45）记下", empty_reason: "这天没有符合选票条件的票",
      reason: { regime, max_holdings: 5, per_stock: 2, cap_tenths: 0, text: "行情低迷这一档你定的是不做" } });
    const text = textOf(await inRouter(r, "/modes?m=my1", TodayPanel, { view: mine, onDay: noop, hide: false, reconcile: true }));
    assert.match(text, /12-18 收盘后记下 下一份计划在 12-21 收盘后（约 17:45）记下 12-21（周一）的计划：休息（行情低迷） 12-18 收盘行情低迷（情绪指数 32.4） 行情低迷这一档你定的是不做。最多拿 5 只，每只最多 2 成 这天没有符合选票条件的票/);
    assert.doesNotMatch(text, /符合规矩的 0 只|不开新仓|仓位档位|第 \d 档|明天|今天/);
    assert.match(text, /对照我的真实买入：守规矩了吗/);
    assert.match(text, /出自「我的首板」第 3 版/);
    // 休息但选出了票：只是符合选票条件、这天不出手；不写买法和计划金额，默认露 3 只
    const five = Array.from({ length: 5 }, (_, i) => ({ ...candidate, code: `60000${i}`, name: `样例${i}`, planned_amount: 0 }));
    const resting = await inRouter(r, "/modes?m=my1", TodayPanel, { view: { ...mine, candidates: five, empty_reason: null }, onDay: noop, hide: false, reconcile: true });
    const rt = textOf(resting);
    assert.match(rt, /符合选票条件、但这天不出手的 5 只/);
    assert.doesNotMatch(rt, /开盘买|计划 0 元|计划 /);
    assert.equal(resting.match(/class="modes-row"/g)?.length, 3);
    assert.match(rt, /再看 2 只/);
    assert.match(resting, /modes-resting/);
    // 仓位档位开着、每条打法都卡在自己的行情条件上：结论是休息，逐条写为什么没出票，不写「这天仓位上限」
    const why = ["普涨炸板收强：上涨占比至少 70%，这天 29.23%", "普跌日小振幅：上涨占比不到 20%，这天 29.23%"];
    const quiet = await inRouter(r, "/modes?m=s1", TodayPanel, { view: today({ candidates: [], holdings: [], action: "rest", headline: "12-22（周一）的计划：休息（行情不符合出手条件）",
      reason: { regime: { day: "2026-12-19", index: 42.7, band: 2, label: "中性", choice: null, in_range: true, note: null }, max_holdings: 5, per_stock: 2, cap_tenths: 10, text: "这天仓位上限 10 成" },
      empty_reason: why.join("；"), why_none: why }), onDay: noop, hide: false, reconcile: false });
    const qt = textOf(quiet);
    assert.match(qt, /12-22（周一）的计划：休息（行情不符合出手条件） 12-19 收盘行情中性（情绪指数 42.7） 普涨炸板收强：上涨占比至少 70%，这天 29.23% 普跌日小振幅：上涨占比不到 20%，这天 29.23%/);
    assert.doesNotMatch(qt, /仓位上限|最多拿 5 只|可以出手|这天没有符合选票条件的票/);
    assert.equal(quiet.match(/<li>/g)?.length, 2);
    // 旧接口没有 why_none：照旧写一句
    const old = textOf(await inRouter(r, "/modes?m=s1", TodayPanel, { view: today({ candidates: [], holdings: [], action: "rest", headline: "12-22（周一）的计划：可以出手，但没有符合规矩的票", empty_reason: "没有股票满足选股条件" }), onDay: noop, hide: false, reconcile: false }));
    assert.match(old, /这天没有符合选票条件的票/);
    // 出手但计划金额是 0：不写「计划 0 元」
    const zero = textOf(await inRouter(r, "/modes?m=s1", TodayPanel, { view: today({ candidates: [{ ...candidate, planned_amount: 0 }] }), onDay: noop, hide: false, reconcile: false }));
    assert.match(zero, /开盘买，开盘就涨停则放弃/);
    assert.doesNotMatch(zero, /计划 0 元/);
    // 已经触发的卖法排最前、正文色
    const due = await inRouter(r, "/modes?m=s1", TodayPanel, { view: today({ holdings: [{ ...holding, state: "12-22 开盘卖：断板卖出（跌停卖不出就顺延）", sell: [{ text: "12-22 开盘卖：断板卖出（跌停卖不出就顺延）", price: null, due: true }, ...holding.sell] }] }), onDay: noop, hide: false, reconcile: false });
    assert.match(due, /<span class="text-1">12-22 开盘卖：断板卖出（跌停卖不出就顺延） · <\/span>止损价 9.10/);
  });
});

test("今天：还没有记录也没有预演时只有一句话加这套规矩；刚定下来在算时有进度；预演照常画计划、顶上一行轻提示", async () => {
  await withRenderer(async r => {
    const { TodayPanel } = await r.load(dir + "ModePage.tsx");
    const rulesView = rules("mine");
    const empty = today({ day: null, for_day: null, days: [], action: null, headline: "还没有计划", candidates: [], holdings: [], plan_status: "none",
      reason: { regime: { day: null, index: null, band: null, label: null, choice: null, in_range: false, note: "还没有计划" }, max_holdings: null, per_stock: null, cap_tenths: null, text: "" } });
    const html = await inRouter(r, "/modes?m=my1", TodayPanel, { view: empty, onDay: noop, hide: false, reconcile: false, rules: rulesView, side: "实跑记录小卡" });
    const text = textOf(html);
    assert.match(text, /第一份计划会在下一个交易日收盘后（约 17:45）记下，记下后不改。 什么行情出手 冰点、低迷正常出手，其余休息/);
    assert.doesNotMatch(text, /符合规矩的 0 只|行情冷热算不出来|这是 — |实跑记录小卡/);
    assert.doesNotMatch(html, /aria-label="换一天"/);
    const computing = await inRouter(r, "/modes?m=my1", TodayPanel, { view: { ...empty, plan_status: "computing" }, onDay: noop, hide: false, reconcile: false, rules: rulesView });
    assert.match(textOf(computing), /正在按你的规矩算最近一个收盘日的计划…/);
    assert.match(computing, /class="modes-progress"/);
    assert.match(textOf(await inRouter(r, "/modes?m=my1", TodayPanel, { view: { ...empty, plan_status: "computing" }, onDay: noop, hide: false, reconcile: false, gaveUp: true })), /还没算出来，稍后刷新页面再看/);
    const note = "按 12-18 收盘算的预演，不计入实跑记录；第一条记录在 12-22 收盘后记下";
    const preview = textOf(await inRouter(r, "/modes?m=my1", TodayPanel, { view: today({ plan_status: "preview", preview: true, preview_note: note, day: "2026-12-18", days: ["2026-12-18"], headline: "预演 · 按 2026-12-18 收盘算：可以出手，1 只符合" }), onDay: noop, hide: false, reconcile: false }));
    assert.match(preview, new RegExp(`^${note} 按 12-18 收盘算 预演 · 按 2026-12-18 收盘算：可以出手，1 只符合`));
    assert.match(preview, /符合规矩的 1 只/);
  });
});

// ---------------------------------------------------------------- 模式页 · 战绩

// 夹具从网站版真实返回裁出来（我的模式）
const realHistory = {
  source: "run", version: 1, range: { start: "2025-12-18", end: "2026-12-18" }, same_as_estimate: true, range_note: null, return_pct: -21.4, max_drawdown_pct: 34.72, trading_days: 243,
  trades: 406, win_rate: 42.6, index_pct: -6.47,
  by_year: [
    { year: "2025", start: "2025-12-18", end: "2025-12-31", return_pct: -5.2, max_drawdown_pct: 6.78, trades: 16, win_rate: 31.3, index_pct: 2.55 },
    { year: "2026", start: "2026-01-05", end: "2026-12-18", return_pct: -17.09, max_drawdown_pct: 34.72, trades: 390, win_rate: 43.1, index_pct: -8.8 },
  ],
  curve: [{ day: "2025-12-18", return_pct: 0 }, { day: "2026-12-18", return_pct: -21.4 }],
  trade_rows: [
    ["2025-12-19", "000950", "重药控股", 6.727, "2025-12-22", 6.833, 1.48, "冒烟·打首板（v1）：按「成交额」从大到小排在该战法当天第 3 名", "断板卖出"],
    ["2025-12-19", "600628", "新世界", 9.009, "2025-12-22", 9.101, 0.92, "冒烟·打首板（v1）：按「成交额」从大到小排在该战法当天第 2 名", "断板卖出"],
  ],
  trades_file: null, trades_count: 406, run_id: "20261221-234642-e3af21", statement: "历史统计不代表未来收益，不构成投资建议",
};
const curve = Array.from({ length: 22 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, equity: 200000 + i * 100, return_pct: i * 0.05, index_pct: i * 0.02 }));
const showcaseMain = catalog.showcase[0];
/** 内置模式的历史回测：后端照打法目录给（逐笔在静态文件） */
const catalogHistory = {
  ...realHistory, source: "catalog", version: showcaseMain.version, range: { start: showcaseMain.stats.first, end: showcaseMain.stats.last },
  return_pct: showcaseMain.stats.total_pct, max_drawdown_pct: showcaseMain.stats.max_dd_pct, trades: showcaseMain.stats.trades, win_rate: showcaseMain.stats.win_rate, index_pct: showcaseMain.stats.benchmark_pct,
  by_year: showcaseMain.by_year.map((y: any) => ({ year: y.year, start: y.first, end: y.last, return_pct: y.total_pct, max_drawdown_pct: y.max_dd_pct, trades: y.trades, win_rate: y.win_rate, index_pct: y.benchmark_pct })),
  curve: showcaseMain.curve.map((v: number, i: number) => ({ day: catalog.dates[i], return_pct: (v - 1) * 100 })),
  trade_rows: [], trades_file: showcaseMain.trades_file, trades_count: showcaseMain.trades_count, run_id: null,
};
const record = (over: object = {}) => ({
  provenance: provenance(SC.name, SC.version), kind: "showcase",
  summary: summary({ trading_days: 22 }), curve, benchmark: { name: "上证指数", return_pct: 0.42, note: null },
  entries: [{ seq: 1, kind: "plan", day: "2026-12-19", version: 2, at: "", text: "2026-12-19 收盘后记下下一个交易日的计划：可以出手，1 只符合", hash: "h", prev: null }], entries_total: 1, page: 1, pages: 1,
  chain: { ok: true, broken_at: null },
  trades: [
    { buy_date: "2026-12-10", code: "600001", name: "样例一", buy_price: 10, sell_date: "2026-12-12", sell_price: 11, return_pct: 9.8, pnl: 1000, why_bought: "冰点首板", why_sold: "冲高卖" },
    { buy_date: "2026-12-15", code: "600003", name: "样例三", buy_price: 8, sell_date: null, sell_price: null, return_pct: null, pnl: null, why_bought: "冰点首板", why_sold: null },
  ],
  history: catalogHistory, history_note: null,
  versions: [{ version: 1, id: "old1", current: false }, { version: 2, id: "m1", current: true }],
  statement: "", ...over,
});

test("战绩：实跑记录在上（带同期上证），历史回测在下（要知道的事紧跟数字），每一笔按时间倒序、点开抽屉；旧版能只读切过去", async () => {
  await withRenderer(async r => {
    const { RecordPanel } = await r.load(dir + "ModePage.tsx");
    const html = await inRouter(r, "/modes?m=m1&tab=record", RecordPanel, { view: record(), catalog, hide: false, onPage: noop, onVersion: noop });
    const text = textOf(html);
    assert.match(text, /实跑记录 第 1 版 第 2 版（现在） \+1.50% 累计 · 同期上证 \+0.42% 从 12-01 开始记 · 22 个交易日 · 出手 2 天 · 最大回撤 2.10%/);
    assert.match(html, /aria-label="实跑记录和同期上证"/);
    assert.match(text, /每个交易日收盘后记下下一个交易日的计划，记下后不改；行情数据事后更正会单独记一条说明/);
    assert.ok(text.indexOf("实跑记录 第 1 版") < text.indexOf("历史回测"), "实跑记录在上");
    const st = showcaseMain.stats;
    // 历史回测标题下：六条门槛逐条（过的打勾、没过的警示色）、两段对比、固定说明；不再标「规则定下来之前的年份」
    const gateLines = showcaseMain.gates.map((g: { label: string; detail: string }) => `${g.label}：${g.detail}`).join(" ");
    const seg = (label: string, x: any) => `${label} ${x.first.slice(0, 4)}–${x.last.slice(0, 4)}：${sp(x.return_pct)}（同期上证 ${sp(x.index_pct)}）`;
    assert.match(text, new RegExp(`历史回测 六条门槛过了 ${showcaseMain.gates.filter((g: { pass: boolean }) => g.pass).length} 条，观察中 ${esc(gateLines)} ${seg("定规矩时没用过的", showcaseMain.split.unseen)}；${seg("用过的", showcaseMain.split.seen)} ${esc(showcaseMain.disclosure)} ${sp(st.total_pct)} 累计`));
    for (const g of showcaseMain.gates) assert.match(html, new RegExp(`<li class="${g.pass ? "is-pass" : "is-miss"}"><svg[^>]*aria-label="${g.pass ? "过了" : "没过"}"`));
    assert.doesNotMatch(text, /规则定下来之前/);
    assert.match(text, new RegExp(`累计 · 同期上证 ${sp(st.benchmark_pct)} ${st.first} 至 ${st.last} · 最大回撤 ${st.max_dd_pct.toFixed(2)}% · 出手 ${st.days} 天 · 成交 ${st.trades} 笔 · 赚钱的笔数占比 ${st.win_rate.toFixed(1)}% 模拟本金 20 万，每笔已扣成本。 ${showcaseMain.notes[0]}`), "要知道的事紧跟在数字下面");
    for (const n of showcaseMain.notes) assert.ok(text.includes(n), n);
    assert.ok(text.indexOf(showcaseMain.notes.at(-1)) < html.length && html.indexOf("要知道的事") < html.indexOf("历史回测和同期上证"), "要知道的事在曲线上面");
    assert.match(text, /年份 累计 最大回撤 出手天数 成交笔数 赚钱的笔数占比 同期上证/);
    if (showcaseMain.by_year.some((y: { days: number }) => y.days < 30)) assert.match(text, /\d+ 天 · 样本少/);
    assert.match(text, /行情冷热 出手天数 赚钱的笔数占比 平均每笔 冰点/);
    assert.doesNotMatch(text, /正式回测/, "内置模式的历史回测不是保存后跑的那次");
    assert.match(text, /每一笔 实跑记录 历史回测 买入日 股票 .*2026-12-15 样例三 8.00 还拿着 .*2026-12-10 样例一 10.00 2026-12-12 11.00 \+9.80% 冰点首板 冲高卖/);
    assert.match(html, /<tr[^>]*>.*?600003/, "每行可点开个股抽屉");
    assert.ok(text.includes(`出自「${SC.name}」第 ${SC.version} 版`));
    assert.doesNotMatch(text, BANNED);
    const old = textOf(await inRouter(r, "/modes?m=m1&tab=record", RecordPanel, { view: record({ provenance: { ...provenance(SC.name, SC.version - 1), mode_id: "old1" }, history: null, history_note: "这是 v1 的实跑记录；历史回测看最新一版" }), catalog, hide: false, onPage: noop, onVersion: noop }));
    assert.match(old, /第 1 版已经换下来了，这里只读，不再往后记。/);
    assert.match(old, /历史回测 这是 v1 的实跑记录；历史回测看最新一版/);
  });
});

test("战绩（我的模式，真实返回）：还没开始记时实跑缩成一行排到历史回测后面；历史回测写明是正式回测；逐笔直接画、按信号日拆冷热", async () => {
  await withRenderer(async r => {
    const { RecordPanel } = await r.load(dir + "ModePage.tsx");
    const mine = record({ kind: "mine", provenance: provenance("冒烟", 1), summary: summary({ status: "waiting", start: null, trading_days: 0, note: "从 2026-12-22 收盘后开始记" }), curve: [], entries: [], entries_total: 0, trades: [], history: realHistory, versions: [] });
    const html = await inRouter(r, "/modes?m=my1&tab=record", RecordPanel, { view: mine, catalog, hide: false, onPage: noop });
    const text = textOf(html);
    assert.ok(text.indexOf("历史回测") < text.indexOf("实跑记录：从 2026-12-22 收盘后开始记"), "历史回测排到最上面");
    assert.equal(text.match(/从 2026-12-22 收盘后开始记/g)?.length, 1, "同一句只出现一次");
    assert.match(text, /历史回测 -21.40% 累计 · 同期上证 -6.47% 2025-12-18 至 2026-12-18 · 最大回撤 34.72% · 出手 1 天 · 成交 406 笔 · 赚钱的笔数占比 42.6%/);
    assert.match(text, /正式回测，和定模式时右侧的估算是同一段时间；估算只用每天前 20 只、撮合做了简化，两者会有出入/);
    assert.match(text, /出手只有 1 天，样本太少，这个结果还不能当真/);
    // 正式回测和估算不是同一段时间：用后端写好的话，不说「同一段时间」
    const note = "正式回测用的是本机面板现有的 2025-12-18 至 2026-12-18；定模式时右侧的估算用的是 2024-12-02 起的更长历史，两段时间不同，数字不能直接比";
    const diff = textOf(await inRouter(r, "/modes?m=my1&tab=record", RecordPanel, { view: { ...mine, history: { ...realHistory, same_as_estimate: false, range_note: note } }, catalog, hide: false, onPage: noop }));
    assert.match(diff, new RegExp(`正式回测。${note}。`));
    assert.doesNotMatch(diff, /同一段时间/);
    assert.match(text, /2025 -5.20% 6.78% 1 天 · 样本少 16 笔 31.3% \+2.55%/);
    assert.match(text, /行情冷热 出手天数/);
    assert.match(text, /每一笔 买入日 股票 .*2025-12-19 重药控股 6.73 2025-12-22 6.83 \+1.48% 打首板 · 当天成交额第 3 断板卖出/, "没开始记就直接看历史回测的逐笔，不出切换");
    const masked = textOf(await inRouter(r, "/modes?m=my1&tab=record", RecordPanel, { view: mine, catalog, hide: true, onPage: noop }));
    assert.doesNotMatch(masked, /6\.73|6\.83/);
    const none = textOf(await inRouter(r, "/modes?m=my1&tab=record", RecordPanel, { view: { ...mine, history: null, history_note: "回测正在跑，跑完就能看" }, catalog, hide: false, onPage: noop }));
    assert.match(none, /历史回测 回测正在跑，跑完就能看/);
  });
});

test("战绩：实跑不到 20 个交易日不画线，写「刚开始记，还说明不了什么」", async () => {
  await withRenderer(async r => {
    const { RecordPanel } = await r.load(dir + "ModePage.tsx");
    const short = record({ kind: "mine", provenance: provenance("我的首板", 1), summary: summary({ trading_days: 6 }), curve: curve.slice(0, 6), trades: [], history: null, history_note: "还没回测过", versions: [] });
    const html = await inRouter(r, "/modes?m=my1&tab=record", RecordPanel, { view: short, catalog, hide: false, onPage: noop });
    const text = textOf(html);
    assert.match(text, /刚开始记，还说明不了什么（6 个交易日，满 20 个才画线）/);
    assert.match(text, /从 12-01 开始记 · 6 个交易日 · 出手 0 天 /);
    assert.doesNotMatch(text, /最大回撤 2.10%/, "不足 20 个交易日不写回撤");
    assert.doesNotMatch(html, /aria-label="实跑记录和同期上证"/);
    assert.match(text, /历史回测 还没回测过/);
    assert.match(text, /每一笔 买入日|实跑记录里还没有成交/);
  });
});

// ---------------------------------------------------------------- 模式页 · 规矩

const rules = (kind: string) => ({
  provenance: provenance(kind === "mine" ? "我的首板" : SC.name, SC.version), kind, statement: "", groups: [],
  rules: [
    { key: "when", title: "什么行情出手", text: "冰点、低迷正常出手，其余休息", detail: ["情绪指数 < 40"] },
    { key: "what", title: "买什么", text: "首板：当天第一次涨停", detail: [] },
    { key: "sell", title: "怎么卖", text: "按打法原来的卖法；最多拿 10 天", detail: [] },
    { key: "size", title: "下多大注", text: "最多同时拿 5 只，每只最多 2 成", detail: [] },
  ],
});

test("规矩：四句白话可展开精确条件；内置模式能定成我的模式，我的模式能改规矩，高级编辑只是小链接", async () => {
  await withRenderer(async r => {
    const { RulesPanel } = await r.load(dir + "ModePage.tsx");
    const show = await inRouter(r, "/modes?m=s1&tab=rules", RulesPanel, { rules: rules("showcase"), onAdopt: noop, onEdit: noop, advanced: null });
    assert.match(textOf(show), /什么行情出手 冰点、低迷正常出手，其余休息 精确条件 买什么 首板：当天第一次涨停 怎么卖 .* 下多大注 .* 定成我的模式/);
    assert.match(show, /<button type="button" class="modes-four-more" aria-expanded="false">精确条件<\/button>/, "精确条件是句子右侧的小链接，默认收起");
    assert.doesNotMatch(textOf(show), /情绪指数 < 40/);
    const multi = { ...rules("showcase"), rules: [{ key: "sell", title: "怎么卖", text: "断板第二天开盘卖\n亏 7% 卖\n最多拿 5 天，到期收盘卖", detail: [] }] };
    const lines = await inRouter(r, "/modes?m=s1&tab=rules", RulesPanel, { rules: multi, onAdopt: noop, onEdit: noop, advanced: null });
    assert.equal(lines.match(/<li class="modes-four-text">/g)?.length, 3, "每条卖法一行");
    assert.doesNotMatch(textOf(show), /改规矩|高级编辑/);
    const mine = await inRouter(r, "/modes?m=my1&tab=rules", RulesPanel, { rules: rules("mine"), onAdopt: noop, onEdit: noop, advanced: "/modes/advanced?m=my1&pane=rules" });
    assert.match(textOf(mine), /改规矩 高级编辑 改规矩会存成新的一版/);
    assert.doesNotMatch(textOf(mine), /定成我的模式/);
    assert.match(mine, /href="\/modes\/advanced\?m=my1&amp;pane=rules"/);
  });
});

// ---------------------------------------------------------------- 三步向导

test("向导：选打法 → 估算跟着变 → 保存的内容就是选的那些", async () => {
  await withRenderer(async r => {
    const m = await r.load(dir + "model.ts");
    const picks = { first_board: picksOf("first_board"), dip: picksOf("dip") };
    let s = m.newWizard(["first_board"], catalog);
    assert.equal(s.name, "我的打首板");
    const fb = catalog.archetypes.find((a: { key: string }) => a.key === "first_board");
    // 目录重算后数字会变：按目录里这个打法是不是五档都亏来断言默认值
    const own = fb.suggested.regimes.every((c: string) => c === "off") ? ["normal", "normal", "normal", "normal", "normal"] : fb.suggested.regimes.map((c: string) => c === "off" ? "off" : "normal");
    assert.deepEqual(s.regimes, own, "五档都亏的打法默认五档都正常，不一进来就 0 天");
    const dipOnly = m.newWizard(["dip"], catalog);
    const dip = catalog.archetypes.find((a: { key: string }) => a.key === "dip");
    assert.deepEqual(dipOnly.regimes, dip.suggested.regimes.map((c: string) => c === "off" ? "off" : "normal"), "有赚的档：默认只做历史上不亏的档");
    // 「最多拿几天」默认用 wizard_load 给的（打法自己的天数，几个打法取最长）
    const load = { options: { max_hold: 3 }, archetypes: [{ key: "first_board", hold_days: 2, sell: ["断板卖"] }, { key: "dip", hold_days: 5, sell: ["跌 7% 止损", "涨 15% 止盈"] }] };
    assert.equal(m.newWizard(["first_board"], catalog, load).max_hold, 2);
    assert.equal(m.toggleArchetype(m.newWizard(["first_board"], catalog, load), "dip", catalog, load).max_hold, 5);
    assert.equal(m.toggleArchetype({ ...m.newWizard(["first_board"], catalog, load), max_hold: 10, holdTouched: true }, "dip", catalog, load).max_hold, 10, "自己动过就不跟着换");
    assert.equal(m.newWizard(["leader"], catalog, { options: { max_hold: 4 }, archetypes: [] }).max_hold, 4);
    assert.equal(m.newWizard(["leader"], catalog).max_hold, 10, "没读到 wizard_load、目录也没有打法天数：退回 10 天");
    // 确认屏「怎么卖」：打法原来的卖法一条一行，再加止损和天数；两个打法卖法不同时前面带打法名
    const both = { ...m.newWizard(["first_board", "dip"], catalog, load), stop_loss: 5 };
    const pickedBoth = [{ key: "first_board", label: "打首板" }, { key: "dip", label: "大跌日低吸" }];
    assert.deepEqual(m.sellLines(both, pickedBoth, load),
      ["打首板：断板卖", "大跌日低吸：涨 15% 止盈", "跌 5% 止损", "最多拿 5 天，到期收盘卖"], "设了亏多少卖就换掉打法原来的止损，和保存的规矩一致");
    assert.deepEqual(m.sellLines({ ...both, stop_loss: null }, pickedBoth, load),
      ["打首板：断板卖", "大跌日低吸：跌 7% 止损", "大跌日低吸：涨 15% 止盈", "最多拿 5 天，到期收盘卖"], "不设就照打法原来的");
    assert.equal(m.hasOwnStop(["打首板：断板卖", "大跌日低吸：跌 7% 止损"]), true);
    assert.equal(m.hasOwnStop(["断板卖", "涨 15% 止盈"]), false);
    assert.doesNotMatch(m.fourRules(both, catalog, load).map((x: { text: string }) => x.text).join("｜"), /按打法原来的卖法/);
    // 第 2 步按现在的筛选现算：不选筛选时和打法目录的基线一样，选了以后跟着变
    const fbPicks = { first_board: picksOf("first_board") };
    assert.deepEqual(m.regimeTable(s, catalog, fbPicks), fb.baseline.by_regime.map((x: any) => ({ days: x.days, trades: x.trades, closed: x.closed, win_rate: x.win_rate, avg_pct: x.avg_pct })));
    assert.notDeepEqual(m.regimeTable({ ...s, filters: { cap: 1, pos: 0, turnover: 0 } }, catalog, fbPicks), m.regimeTable(s, catalog, fbPicks));
    assert.match(m.estimateHeadline({ years: 2, total_pct: -51, benchmark_pct: 8.82 }, false), /^照这样做，过去 2 年 20 万会变成 9.8 万$/);
    assert.equal(m.estimateHeadline({ years: 2, total_pct: 27.5, benchmark_pct: 8.82 }, false), "照这样做，过去 2 年 20 万会变成 25.5 万，同期上证 +8.82%");
    assert.doesNotMatch(m.estimateHeadline({ years: 2, total_pct: 27.5, benchmark_pct: 8.82 }, true), /25\.5/);
    // 剩不到 0.1 万不写「0.0 万」；隐私模式照旧遮住
    assert.equal(m.estimateHeadline({ years: 5, total_pct: -99.97, benchmark_pct: -0.43 }, false), "照这样做，过去 5 年 20 万几乎亏光，剩不到 0.1 万");
    assert.equal(m.estimateHeadline({ years: 5, total_pct: -99.97, benchmark_pct: -0.43 }, true), "照这样做，过去 5 年 20 万会变成 ••••");
    assert.equal(m.estimateHeadline({ years: 5, total_pct: -99.5, benchmark_pct: -0.43 }, false), "照这样做，过去 5 年 20 万会变成 0.1 万");
    // 保存后那一句用后端 first_plan 的原话（日子由后端定）；没开始记用 record_note
    assert.equal(m.savedLine({ record_note: null, first_plan: { state: "computing", based_on: "2026-12-18", preview: false, note: "正在按 2026-12-18 收盘算第一份计划，这就是第一条实跑记录" }, backtest: { status: "running", run_id: "r" } }),
      "定好了。正在按 2026-12-18 收盘算第一份计划，这就是第一条实跑记录；历史回测正在跑，跑完在「战绩」里看。");
    assert.match(m.savedLine({ record_note: "已经有一个模式在记实跑", first_plan: null, backtest: { status: "skipped", note: "名额满了" } }), /^定好了，但还没开始记：已经有一个模式在记实跑；历史回测这次没跑：名额满了。$/);
    const e1 = m.estimateOf(s, catalog, picks);
    s = m.toggleArchetype(s, "dip", catalog);
    assert.equal(s.name, "我的打首板 + 大跌日低吸");
    const e2 = m.estimateOf(s, catalog, picks);
    assert.notDeepEqual([e1.trades, e1.total_pct], [e2.trades, e2.total_pct], "加一个打法，估算跟着变");
    s = { ...s, regimesTouched: true, regimes: ["off", "off", "off", "off", "off"] };
    assert.equal(m.estimateOf(s, catalog, picks).days_traded, 0, "五档都不做就一天都不出手");
    s = { ...s, regimes: ["normal", "light", "off", "off", "off"], stop_loss: 7, max_holdings: 3, per_stock: 3, max_hold: 5, filters: { cap: 1, pos: 0, turnover: 0 }, name: " 冰点低吸 ", named: true };
    assert.deepEqual(m.payloadOf(s), { name: "冰点低吸", archetypes: ["first_board", "dip"], regimes: ["normal", "light", "off", "off", "off"], max_holdings: 3, per_stock: 3, stop_loss: 7, max_hold: 5, filters: { cap: 1 } });
    assert.equal(m.toggleArchetype(m.toggleArchetype(s, "leader", catalog), "broken_board", catalog).archetypes.length, 3, "最多 3 个");
    const four = m.fourRules(s, catalog).map((x: { text: string }) => x.text).join("｜");
    assert.match(four, /冰点正常出手，低迷轻仓（每只减半），其余休息｜.*；只挑.*｜按打法原来的卖法\n跌 7% 止损\n最多拿 5 天，到期收盘卖｜最多同时拿 3 只，每只最多 3 成/);
  });
});

test("向导：一屏一步，估算写成一句人话并标明是粗算；第 2 步按筛选现算、五档都亏照实说；五档都不做时按钮旁说明；确认屏唯一主按钮", async () => {
  await withRenderer(async r => {
    const m = await r.load(dir + "model.ts");
    const { WizardView } = await r.load(dir + "ModeWizard.tsx");
    const picks = { first_board: picksOf("first_board") };
    const state = m.newWizard(["first_board"], catalog);
    const estimate = m.estimateOf(state, catalog, picks);
    const base = { catalog, state, estimate, regimeRows: m.regimeTable(state, catalog, picks), estimateError: null, editing: null, saving: false, errors: [], onChange: noop, onPick: noop, onStep: noop, onSave: noop };
    const step1 = await inRouter(r, "/modes/new", WizardView, { ...base, step: 1 });
    assert.match(textOf(step1), /1 做哪种票 2 什么行情出手 3 仓位和止损 做哪种票？/);
    assert.equal(step1.match(/role="checkbox" aria-checked="true"/g)?.length, 1);
    assert.match(textOf(step1), /再挑一挑/);
    assert.doesNotMatch(step1, /<details class="modes-more" open/);
    assert.match(await inRouter(r, "/modes/new", WizardView, { ...base, step: 1, more: true }), /<details class="modes-more" open/, "从「加筛选再看」进来就展开");
    assert.match(textOf(step1), new RegExp(`按现在的选择，过去 \\d+ 年 粗算，定下来后给正式回测 照这样做，过去 \\d+ 年 20 万(?:会变成 [\\d.]+ 万|几乎亏光，剩不到 0\\.1 万) 出手天数 ${estimate.days_traded} 天 成交笔数 ${estimate.trades} 笔`));
    assert.match(textOf(step1), /同期上证/);
    const masked = textOf(await inRouter(r, "/modes/new", WizardView, { ...base, step: 1, hide: true }));
    assert.match(masked, /20 万会变成 ••••/);
    const step2 = textOf(await inRouter(r, "/modes/new", WizardView, { ...base, step: 2 }));
    // 目录重算后数字会变：从目录和现算的表里取
    const rows = m.regimeTable(state, catalog, picks);
    const ice = `冰点 低于 20 分 ${m.pct(rows[0].avg_pct)} · 出手 ${rows[0].days} 天`;
    assert.match(step2, new RegExp(`什么行情出手？ .*行情冷热 过去平均每笔 这一档 ${esc(ice)} 不做 轻仓 正常`));
    if (m.everyRegimeLoses(rows)) assert.match(step2, /这个做法过去 \d+ 年每一档行情平均每笔都是亏的。可以照样定下来看它以后的实跑，也可以回上一步加筛选。/);
    const narrowed = { ...state, filters: { cap: 1, pos: 0, turnover: 0 } };
    const step2f = textOf(await inRouter(r, "/modes/new", WizardView, { ...base, state: narrowed, regimeRows: m.regimeTable(narrowed, catalog, picks), step: 2 }));
    assert.match(step2f, /过去平均每笔（按你现在的筛选）/);
    assert.doesNotMatch(step2f, new RegExp(esc(ice)), "选了筛选，数字跟着变");
    const step3 = await inRouter(r, "/modes/new", WizardView, { ...base, step: 3 });
    assert.match(textOf(step3), /最多同时拿几只 1 只 2 只 3 只 4 只 5 只 每只最多几成 .* 亏多少卖 不设 5% 7% 10% 最多拿几天 1 天 3 天 5 天 10 天/);
    assert.match(textOf(step3), /上一步 看规矩/);
    assert.match(textOf(step3), /「不设」= 只按打法原来的卖法；设了就按这个幅度止损，打法原来有止损的换成这一条。/, "没读到打法卖法时也说清是换掉");
    const own = { archetypes: [{ key: "first_board", hold_days: 5, sell: ["哪天收盘没涨停，下一个交易日开盘卖", "跌 7% 止损"] }] };
    assert.match(textOf(await inRouter(r, "/modes/new", WizardView, { ...base, rules: own, step: 3 })),
      /打法原来的卖法：哪天收盘没涨停，下一个交易日开盘卖；跌 7% 止损。「不设」= 只按打法原来的卖法；设了就换掉打法原来的止损，改成跌到这个幅度就卖。/);
    const noStop = { archetypes: [{ key: "first_board", hold_days: 5, sell: ["哪天收盘没涨停，下一个交易日开盘卖"] }] };
    assert.match(textOf(await inRouter(r, "/modes/new", WizardView, { ...base, rules: noStop, step: 3 })), /设了就多一条：跌到这个幅度就卖。/);
    const stopped = textOf(await inRouter(r, "/modes/new", WizardView, { ...base, rules: own, state: { ...state, stop_loss: 5 }, step: 4 }));
    assert.match(stopped, /怎么卖 哪天收盘没涨停，下一个交易日开盘卖 跌 5% 止损 最多拿/);
    assert.doesNotMatch(stopped, /跌 7% 止损/, "确认屏不再同时写两条止损");
    // 成本从打法目录读：逐笔买入价已含买入滑点，估算再扣 cost_pct，合起来写往返成本
    assert.ok(textOf(step3).includes(`按模拟本金 20 万算，每笔已扣买卖成本（往返约 ${Math.round((catalog.cost_pct + 0.1) * 100) / 100}%）`));
    assert.doesNotMatch(textOf(step3) + textOf(step1), /扣 0\.2% 成本/);
    assert.match(textOf(await inRouter(r, "/modes/new", WizardView, { ...base, state: { ...state, max_hold: 2 }, step: 3 })), /最多拿几天 1 天 2 天 3 天/, "打法自己的天数不在常用档里也能选中");
    const few = textOf(await inRouter(r, "/modes/new", WizardView, { ...base, step: 3, estimate: { ...estimate, days_traded: 12 } }));
    assert.match(few, /出手只有 12 天，样本太少，这个结果还不能当真/);
    const off = { ...state, regimes: ["off", "off", "off", "off", "off"], regimesTouched: true };
    const idle = await inRouter(r, "/modes/new", WizardView, { ...base, state: off, step: 4 });
    assert.match(textOf(idle), /五档都选了不做：这套规矩不会出手.*定下来，开始记 五档都选了不做，这套规矩不会出手。回第 2 步至少选一档/, "按钮旁一句话说明");
    assert.match(idle, /<button[^>]*disabled=""[^>]*>定下来，开始记/);
    const confirm = await inRouter(r, "/modes/new", WizardView, { ...base, step: 4 });
    assert.match(textOf(confirm), /这就是你的规矩 什么行情出手 冰点、低迷、中性、活跃、高潮正常出手 买什么 打首板：.* 怎么卖 按打法原来的卖法 最多拿 10 天，到期收盘卖 下多大注 最多同时拿 5 只，每只最多 2 成.* 名字 .*定下来，开始记/);
    assert.doesNotMatch(textOf(confirm), /回第 2 步至少选一档/);
    assert.match(confirm, /value="我的打首板"/);
    assert.equal(confirm.match(/定下来，开始记/g)?.length, 1);
    const edit = textOf(await inRouter(r, "/modes/new?id=my1", WizardView, { ...base, step: 4, editing: 3 }));
    assert.match(edit, /改成第 4 版的规矩.*存成新的一版/);
    assert.doesNotMatch(textOf(step1) + step2 + textOf(step3), BANNED);
  });
});


test("向导：同一画面里连点几下（第二下落在重画之前）也都记上，不会后一下盖掉前一下", async () => {
  await withRenderer(async r => {
    const m = await r.load(dir + "model.ts");
    const { WizardView } = await r.load(dir + "ModeWizard.tsx");
    const picks = { first_board: picksOf("first_board") };
    const state = m.newWizard(["first_board"], catalog);
    const kids = (el: any): any[] => { const c = el?.props?.children; return c == null ? [] : [c].flat(Infinity); };
    const all = (el: any, out: any[] = []): any[] => { if (el && typeof el === "object") { out.push(el); kids(el).forEach((k) => all(k, out)); } return out; };
    // 分段切换在 transition 里改状态：连点时几下都出自同一次画面。WizardView 和各步不用钩子，直接调出那一步，按同一份 props 连点
    const stepOf = (step: number, updates: Array<(s: any) => any>) => {
      const view = WizardView({ catalog, state, step, estimate: m.estimateOf(state, catalog, picks), regimeRows: m.regimeTable(state, catalog, picks), estimateError: null,
        editing: null, saving: false, errors: [], onChange: (u: (s: any) => any) => updates.push(u), onPick: noop, onStep: noop, onSave: noop });
      const el = all(view).find((e) => typeof e.type === "function" && e.props?.state === state && typeof e.props?.onChange === "function");
      return all(el.type(el.props));
    };
    const regimes: Array<(s: any) => any> = [];
    const step2 = stepOf(2, regimes);
    for (const label of ["冰点做不做", "低迷做不做", "中性做不做"]) step2.find((e) => e.props?.label === label).props.onChange("off");
    const after2 = regimes.reduce((s, u) => u(s), state);
    assert.deepEqual(after2.regimes, ["off", "off", "off", state.regimes[3], state.regimes[4]], "三下都记上");
    assert.equal(after2.regimesTouched, true);
    const size: Array<(s: any) => any> = [];
    const step3 = stepOf(3, size);
    step3.find((e) => e.props?.label === "最多同时拿几只").props.onChange(3);
    step3.find((e) => e.props?.label === "亏多少卖").props.onChange(5);
    const after3 = size.reduce((s, u) => u(s), state);
    assert.deepEqual([after3.max_holdings, after3.stop_loss], [3, 5], "两下都记上");
  });
});
test("估算面板：没选打法、算不出来都写明白", async () => {
  await withRenderer(async r => {
    const { EstimatePanel } = await r.load(dir + "ModeWizard.tsx");
    assert.match(textOf(r.html(EstimatePanel, { estimate: null, error: null, empty: true })), /先选打法/);
    assert.match(textOf(r.html(EstimatePanel, { estimate: null, error: "打法数据前后对不上，刷新页面再试", empty: false })), /打法数据前后对不上/);
  });
});

// ---------------------------------------------------------------- 地址

test("旧地址：带旧参数的 /modes 去高级（参数原样带过去），旧盘中版编号改到 intraday，新页面自己的参数不动", async () => {
  await withRenderer(async r => {
    const { modesTarget } = await r.load(dir + "routes.tsx");
    assert.equal(modesTarget(""), null);
    assert.equal(modesTarget("?m=s1&tab=record"), null);
    assert.equal(modesTarget("?m=s1&date=2026-12-16"), null);
    assert.equal(modesTarget("?lib=preset"), "/modes/advanced?lib=preset");
    assert.equal(modesTarget("?preset=first_board", "#x"), "/modes/advanced?preset=first_board#x");
    assert.equal(modesTarget("?m=m1&pane=daily&compare=books"), "/modes/advanced?m=m1&pane=daily&compare=books");
    assert.equal(modesTarget("?new=1"), "/modes/advanced?new=1");
    assert.equal(modesTarget("?workspace=tactics"), "/modes/advanced?workspace=tactics");
    assert.equal(modesTarget("?m=wujiang-intraday"), "/modes?m=intraday");
    const { toAdvanced } = await r.load("/src/verticals/finance/tactics/ModesRoute.tsx");
    assert.equal(toAdvanced("/modes?lib=preset"), "/modes/advanced?lib=preset");
    assert.equal(toAdvanced("/modes"), "/modes/advanced");
  });
});

test("盘中版并进同一骨架：今天是本机盘中选股（交易时段每分钟刷新）；规矩页四组打法各一句", async () => {
  await withRenderer(async r => {
    const { IntradayToday, IntradayRules } = await r.load(dir + "ModeIntraday.tsx");
    const today = textOf(await inRouter(r, "/modes?m=intraday", IntradayToday, {}));
    assert.match(today, /按已经走完的分钟选股并模拟持仓/);
    assert.doesNotMatch(today, /组合回测|单看这一组|后续版本/, "页头和分页由模式页给，今天只放盘中选股");
    assert.match(today, /出自「乌江望月 · 盘中版」第 1 版 · 程序按规矩算出，不经过 AI/);
    const view = { ...rules("intraday"), provenance: provenance("乌江望月 · 盘中版", 1), groups: [
      { key: "probe", name: "试仓", text: "盘中先买一小点", enabled: true, scale: 1 },
      { key: "flow", name: "回流", text: "资金回流时跟", enabled: false, scale: 0.8 },
    ] };
    const rulesText = textOf(await inRouter(r, "/modes?m=intraday&tab=rules", IntradayRules, { rules: view }));
    assert.match(rulesText, /四组打法 试仓 盘中先买一小点 仓位 100% 回流 资金回流时跟 关/);
    assert.doesNotMatch(rulesText, /单组回测|分时模拟|望月分时/);
  });
});

test("模式页页头：内置模式写「内置模式 · 第 N 版 · 观察中」；下线的旧编号算跳回首屏，不当出错；模式页目录里不出现「招牌」", async () => {
  await withRenderer(async r => {
    const { kindLine, isRetired } = await r.load(dir + "ModePage.tsx");
    assert.equal(kindLine("showcase", 3), "内置模式 · 第 3 版 · 观察中");
    assert.equal(kindLine("intraday", 1), "内置模式 · 盘中按分钟出手 · 观察中");
    assert.equal(kindLine("mine", 2), "我的模式 · 第 2 版");
    assert.equal(isRetired({ code: "mode_retired", message: "已经下线" }), true);
    assert.equal(isRetired({ code: "not_found" }), false, "普通的「模式不存在」照常出错");
  });
  const modesDir = new URL("../src/verticals/finance/modes/", import.meta.url);
  for (const f of fs.readdirSync(modesDir)) assert.doesNotMatch(fs.readFileSync(new URL(f, modesDir), "utf8"), /招牌/, f);
});
