import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf, type Renderer } from "./helpers/render.ts";

const squash = (s: string) => s.replace(/\s+/g, "");
async function mount(r: Renderer, path: string, name: string) {
  const ui = await r.load(path);
  const { MemoryRouter } = await r.load("react-router-dom");
  const html = (props: Record<string, unknown>) => r.html(() => createElement(MemoryRouter, {}, createElement(ui[name], props)), {});
  return { html, text: (props: Record<string, unknown>) => textOf(html(props)) };
}

test("栏目名说人话；旧链接落到新结构里对应的位置；站内链接默认栏目不带参数", async () => {
  await withRenderer(async r => {
    const lib = await r.load("/src/verticals/finance/lib/mentorHall.ts");
    assert.deepEqual(lib.HALL_TABS.map((t: { label: string }) => t.label), ["今天怎么看", "他的打法", "实际怎么做", "说过的对不对", "跟他练", "原帖"]);
    const at = (query: string) => lib.hallLocation(new URLSearchParams(query));
    assert.deepEqual(at(""), { tab: "today" });
    for (const view of ["desk", "journal", "insight"]) assert.deepEqual(at("view=" + view + "&mentor=tuixue"), { tab: "today" }, view);
    assert.deepEqual(at("view=archive"), { tab: "playbook" });
    assert.deepEqual(at("view=study&tab=方法研习"), { tab: "playbook" });
    for (const tab of ["历史盲练", "今日盘面", "学习档案"]) assert.deepEqual(at("view=study&tab=" + tab), { tab: "drill" }, tab);
    assert.deepEqual(at("view=study&tab=人物原话"), { tab: "sources", seg: "quotes" });
    assert.deepEqual(at("view=study&tab=原帖对话"), { tab: "sources", seg: "dialogues" });
    assert.deepEqual(at("view=materials"), { tab: "sources", seg: "materials" });
    assert.deepEqual(at("tab=ledger&view=desk"), { tab: "ledger" }, "新参数优先");
    assert.deepEqual(at("tab=sources&seg=materials"), { tab: "sources", seg: "materials" });
    assert.deepEqual(at("tab=乱写的"), { tab: "today" });
    assert.equal(lib.hallHref({ mentor: "tuixue" }), "/distillation?mentor=tuixue");
    assert.equal(lib.hallHref({ mentor: "tuixue", tab: "ledger", date: "2026-11-30" }), "/distillation?mentor=tuixue&tab=ledger&date=2026-11-30");
  });
});

test("进板块先看谁：上次选的（有档案才算）→ 当天已看盘的第一位 → 退学炒股", async () => {
  await withRenderer(async r => {
    const { defaultMentorId } = await r.load("/src/verticals/finance/lib/mentorHall.ts");
    const mentors = [{ id: "ghzw" }, { id: "tgb-464623", persona: true }, { id: "tuixue", persona: true }, { id: "tgb-103830", persona: true }];
    const board = { date: "2026-11-30", mentors: [{ id: "tgb-464623", attitude: "未看盘" }, { id: "tgb-103830", attitude: "等信号" }, { id: "tuixue", attitude: "可出手" }] };
    assert.equal(defaultMentorId(mentors, board, "tgb-464623"), "tgb-464623", "上次选的");
    assert.equal(defaultMentorId(mentors, board, "ghzw"), "tgb-103830", "上次选的没有档案不算，取当天已看盘的第一位");
    assert.equal(defaultMentorId(mentors, { date: "", mentors: [] }, ""), "tuixue", "都没看盘取退学炒股");
    assert.equal(defaultMentorId(mentors, undefined, ""), "tuixue", "圆桌没读到也有落点");
    assert.equal(defaultMentorId([{ id: "ghzw" }], undefined, ""), "ghzw");
    assert.equal(defaultMentorId([], undefined, ""), undefined);
  });
});

const seats = [
  { id: "tuixue", name: "退学炒股", attitude: "等信号", lastDate: "2026-11-30", date: "2026-11-30", stageName: "龙头在、强者恒强", core: "核心是算力。", watch: ["a", "b", "c"], ready: 0, near: 3 },
  { id: "tgb-103830", name: "龙飞虎", attitude: "可出手", lastDate: "2026-11-30", date: "2026-11-30", stageName: "主升", core: "机器人。", watch: ["a"], ready: 1, near: 0 },
  { id: "tgb-464623", name: "乔帮主", attitude: "未看盘", lastDate: "2026-11-27" },
  { id: "tgb-494469", name: "令胡冲", attitude: "未看盘", lastDate: null },
];
test("圆桌条：每格是人物、当天的周期定性、态度和盯几只；看得出谁和谁不同；未接入 AI 时「全部看一遍」不能点并给入口", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, "/src/verticals/finance/components/MentorBoard.tsx", "MentorBoardView");
    const props = { board: { date: "2026-11-30", mentors: seats }, currentId: "tuixue", aiReady: true, onSelect() {}, onRound() {}, onStop() {} };
    const view = text(props);
    assert.match(view, /圆桌 2026-11-30 2 位看了盘，态度分成 2 派/);
    assert.match(view, /退学炒股 龙头在、强者恒强 等信号 盯 3 只 龙飞虎 主升 可出手 盯 1 只 乔帮主 上次看盘 11-27 令胡冲/);
    assert.doesNotMatch(view, /还没看过盘|未看盘/, "未生成时，目录不重复状态");
    assert.match(view, /全部看一遍/);
    const markup = html(props);
    assert.deepEqual([...markup.matchAll(/<button type="button" class="mh-seat" aria-pressed="(\w+)" data-attitude="([^"]+)"/g)].map(m => [m[1], m[2]]),
      [["true", "等信号"], ["false", "可出手"], ["false", "未看盘"], ["false", "未看盘"]]);
    assert.doesNotMatch(markup, /<button[^>]*disabled[^>]*>全部看一遍/);
    const off = html({ ...props, aiReady: false });
    assert.match(off, /<button[^>]*disabled[^>]*>全部看一遍<\/button>/);
    assert.match(off, /<a[^>]*href="\/settings"[^>]*>接入 AI<\/a>/);
    const running = text({ ...props, round: { done: 1, total: 4, name: "龙飞虎", failed: [] } });
    assert.match(running, /1\/4 龙飞虎正在看盘 停下/);
    assert.doesNotMatch(running, /全部看一遍/);
    assert.doesNotMatch(running, /已用/, "没给开始时间就不报已用");
    const timed = text({ ...props, round: { done: 1, total: 4, name: "龙飞虎", failed: [], since: Date.now() - 125_000 } });
    assert.match(timed, /1\/4 龙飞虎正在看盘，已用 2 分 [5-7] 秒 停下/);
    assert.match(text({ ...props, board: undefined, loading: true }), /正在请各位入座/);
    assert.match(text({ ...props, board: undefined, error: "连不上" }), /圆桌没读到：连不上/);
    const same = text({ ...props, board: { date: "2026-11-30", mentors: seats.map(s => ({ ...s, attitude: s.stageName ? "等信号" : s.attitude })) } });
    assert.match(same, /2 位看了盘，态度一致/);
  });
});

const persona = {
  id: "tuixue", name: "退学炒股", edition: "persona-1", basis: { quotes: 597, from: "2015-08-11", to: "2018-04-04" },
  portrait: "2013 年大二入市，1.67 万做职业。",
  cycle: { note: "他判断阶段靠几样看得见的东西。", stages: [
    { id: "s1", name: "恐慌杀跌", signs: ["千股跌停"], stance: "找独木。", position: "空仓或只留一个账户试", refs: [13, 43] },
    { id: "s2", name: "强者恒强", signs: ["龙头封得住"], stance: "只做龙头。", position: "回撤 10 个点以内全仓", refs: [7] },
  ] },
  modes: [
    { id: "m1", title: "打板（封死为先）", stages: ["s2", "s1"], setup: "有明确的强势方向。", pick: "市场自己选出来的龙头。", entry: "涨停价排板。", exit: "隔日，弱就卖。", size: "回撤线内全仓。", invalid: "当天封不死就是失败。",
      mistakes: ["没看清是否二封就下单"], cases: [
        { date: "2015-12-10", stock: "东兴证券", what: "赌风格切换去打券商。", outcome: "当天吃面，次日割掉。", refs: [264] },
        { date: "2015-10-21", stock: "三丰智能", what: "换进三丰智能。", outcome: "收盘没封死。", refs: [227] }], refs: [264, 227, 42] },
    { id: "m2", title: "次新开板接力", stages: ["s2"], setup: "最新开板的新股领涨。", pick: "最新一批。", entry: "率先涨停。", exit: "隔日。", size: "分仓。", invalid: "没人带头。", mistakes: [], cases: [], refs: [9] },
  ],
  principles: [{ text: "打板第一看能不能封死。", refs: [264, 42] }, { text: "要的是确定性而不是形式。", refs: [311] }, { text: "只买计划内的票。", refs: [5] }],
  taboos: [{ text: "不买庄股。", refs: [235] }, { text: "不按技术指标操作。", refs: [260] }],
  evolution: [{ period: "2015-10 至 2015-12", change: "退学做职业，起步 1.67 万。", refs: [53] }],
  behavior: [
    { topic: "出手频率", observed: "次日买入新股票的有 23/37（62%）。", sample: "2017-04-24 至 2017-06-27，37 个可核对的交易日" },
    { topic: "重仓日也换股", observed: "7/15（47%） 次日仍买了新股票。", sample: "37 个可核对的交易日", conflict: "他写过卖出当天不再开新仓，交割单显示他经常在卖出当天换股。" },
  ],
  voice: { traits: ["盘中发言极短", "爱用「为什么……？」自问自答"] },
  gaps: ["原料实际只到 2018-04-04"],
};
test("他的打法：周期观、常用打法、原则与禁区、交割单里的实际做法、打法演变、说话方式、档案缺口都有；说的和做的不一样用警告标出", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, "/src/verticals/finance/components/MentorMethod.tsx", "MentorMethodView");
    const view = text({ view: { available: true, persona, refCount: 12, sources: null } });
    assert.match(view, /退学炒股 模拟视角 .*依据 597 条公开发言 · 2015-08-11 至 2018-04-04/);
    assert.match(view, /2 个周期阶段 2 条常用打法 3 条原则 · 2 条禁区 1 处说的和做的不一样 出处 12 条（本机没有原帖索引，不能点开）/);
    assert.match(view, /他怎么看周期 2 个阶段 .*1 恐慌杀跌 2 强者恒强 看到这些，就是这个阶段 千股跌停 做法 找独木。 仓位 空仓或只留一个账户试 用得上 打板 出处 2 条/);
    assert.match(view, /常用打法 2 条 .*1 打板 2 例 · 1 错 2 次新开板接力 0 例 打板（封死为先） 适用阶段 强者恒强 恐慌杀跌 背景 有明确的强势方向。 选股 .* 买点 涨停价排板。 卖点 隔日，弱就卖。 仓位 回撤线内全仓。 失效 当天封不死就是失败。/);
    assert.match(view, /犯过的错 1 没看清是否二封就下单 真实案例 2 2015-10-21 三丰智能 换进三丰智能。 结果 收盘没封死。 出处 1 条 2015-12-10 东兴证券/, "案例按时间排");
    assert.match(view, /原则 3 .*01 打板第一看能不能封死。 出处 2 条 02 要的是确定性而不是形式。/);
    assert.match(view, /禁区 2 .*01 不买庄股。/);
    assert.match(squash(view), /交割单里的实际做法2.*1处说的和做的不一样出手频率次日买入新股票的有23\/37（62%）。样本：.*重仓日也换股说的和做的不一样7\/15（47%）次日仍买了新股票。他写过卖出当天不再开新仓/);
    assert.match(squash(view), /打法是怎么变过来的1段2015-10至2015-12退学做职业，起步1\.67万。/);
    assert.match(view, /他怎么说话 2 .*盘中发言极短/);
    assert.match(squash(view), /这份档案不知道的事1.*原料实际只到2018-04-04/);
    assert.doesNotMatch(view, /\bs1\b|\bm1\b/, "不显示 id");
    const markup = html({ view: { available: true, persona, refCount: 12, sources: null } });
    assert.match(markup, /<li data-conflict="">/);
    assert.equal((markup.match(/<li data-conflict/g) ?? []).length, 1);
    assert.doesNotMatch(markup, /class="mh-ref num"/, "没有原帖索引时不出可点的出处");
  });
});

test("他的打法：本机有原帖索引时出处是新标签页打开原帖的小标签，没对上网址的编号只计数", async () => {
  await withRenderer(async r => {
    const { html } = await mount(r, "/src/verticals/finance/components/MentorMethod.tsx", "MentorMethodView");
    const sources = { total: 600, links: { "264": { date: "2015-12-10 15:20", url: "https://m.tgb.cn/a/x#1" }, "42": { date: "", url: "https://m.tgb.cn/a/y" } } };
    const markup = html({ view: { available: true, persona, refCount: 12, sources } });
    assert.match(markup, /<a class="mh-ref num" href="https:\/\/m\.tgb\.cn\/a\/x#1" target="_blank" rel="noreferrer" title="打开原帖（2015-12-10 15:20）">2015-12-10<\/a>/);
    assert.match(markup, /<a class="mh-ref num" href="https:\/\/m\.tgb\.cn\/a\/y"[^>]*>#42<\/a>/);
    assert.match(textOf(markup), /出处 2015-12-10 #42 共 3 条/, "常用打法 3 条出处里对上 2 条");
    assert.match(textOf(markup), /出处可点开原帖/);
  });
});

const plan = { better: "5 板走到 6 板。", asExpected: "涨停家数继续缩。", worse: "高位带头开板。" };
const cells = [
  { key: "limit_up", label: "涨停家数", unit: "家", value: 188, prev: 226 },
  { key: "highest_board", label: "最高板", unit: "板", value: 6, prev: 5 },
  { key: "broken_rate", label: "炸板率", unit: "%", value: 21.5, prev: 13.1 },
  { key: "money_effect", label: "昨日涨停溢价", unit: "%", value: null, prev: 3.2, why: "缺 赚钱效应中位数" },
];
const ledger = {
  available: true, persona: { name: "退学炒股", stages: [] },
  days: [
    { date: "2026-12-01", slot: "收盘", versions: 1, attitude: "可出手", stageId: "s2", stageName: "强者恒强", core: "核心是算力。", plan, watch: [], next: null, nextWhy: "下一个交易日还没有盘面" },
    { date: "2026-11-30", slot: "收盘", versions: 1, attitude: "等信号", stageId: "s2", stageName: "强者恒强", core: "算力是主线。", plan,
      watch: [{ stock: "证通电子", need: "一字开了再封死。", drop: "半小时封不回去。" }, { stock: "天圣制药", need: "换手封板。", drop: "被砸开。" }],
      next: { date: "2026-12-01", settled: true, readings: cells, journal: { stageName: "强者恒强", core: "核心是算力。", review: "比预期强的那套兑现了，6 板过了。" },
        verdicts: { better: "应验", asExpected: "待对账", worse: "待对账" } } },
    { date: "2026-11-27", slot: "收盘", versions: 2, attitude: "不做", stageId: "s1", stageName: "恐慌杀跌", core: "没有标的。", plan, watch: [],
      next: { date: "2026-11-30", settled: false, readings: cells, journal: null, verdicts: { better: "待对账", asExpected: "待对账", worse: "待对账" } } },
  ],
};
test("说过的对不对：每天的三种剧本和下一交易日实际读数并排，应验的那条一眼看得出；判不了写待对账，取不到写原因", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, "/src/verticals/finance/components/MentorLedger.tsx", "MentorLedgerView");
    const props = { ledger, aiReady: true, onGenerate() {}, results: { "2026-11-30": { 证通电子: { code: "002197", pct: -3.21 } } } };
    const view = text(props);
    assert.match(view, /对账 3 天 模拟视角 .*有剧本应验 1 剧本落空 0 还在走 0 待对账 2/);
    assert.match(view, /只认他第二天手记的对账里点了名的那条剧本/);
    const day = view.slice(view.indexOf("2026-11-30 周一"), view.indexOf("2026-11-27 周五"));
    assert.match(day, /2026-11-30 周一 强者恒强 等信号 算力是主线。 当天写的三种剧本 比预期强 应验 5 板走到 6 板。 和预期一样 待对账 涨停家数继续缩。 比预期弱 待对账 高位带头开板。/);
    assert.match(day, /下一交易日 2026-12-01 周二 实际 涨停家数 188家 较前一日 -38家 最高板 6板 较前一日 \+1板 炸板率 21\.5% 较前一日 \+8\.4点 昨日涨停溢价 没取到 缺 赚钱效应中位数/);
    assert.match(squash(day), /他第二天的定性强者恒强他自己的对账比预期强的那套兑现了，6板过了。/);
    assert.match(day, /当天盯的票 12-01 涨跌幅 证通电子 -3\.21% 天圣制药/);
    assert.doesNotMatch(day, /天圣制药 [-+0-9]/, "没取到行情的票不显示涨跌幅");
    const first = view.slice(view.indexOf("2026-12-01 周二"), view.indexOf("2026-11-30 周一"));
    assert.match(first, /下一交易日实际 下一个交易日还没有盘面。/);
    assert.equal((first.match(/待对账/g) ?? []).length, 3);
    const last = view.slice(view.indexOf("2026-11-27 周五"));
    assert.match(last, /盘中，未定稿/);
    assert.match(last, /他第二天还没看盘，所以没有对账；上面是程序算的实际读数。 让他看 11-30 的盘并对账/);
    const markup = html(props);
    assert.match(markup, /<li data-tone="up" data-verdict="应验">/);
    assert.match(markup, /data-stock-link="002197"/);
    assert.match(textOf(html({ ...props, aiReady: false })), /接入 AI 后可以让他补上这一天。/);
    assert.match(text({ ...props, ledger: { ...ledger, marketGap: "盘面读数没取到（超时）" } }), /盘面读数没取到（超时），下一交易日的读数这次没有。/);
    assert.match(text({ ...props, ledger: { ...ledger, days: [] } }), /对账 0 天 .*他还没看过盘，没有可对的账。/);
  });
});

const journalEntry = {
  id: "e", mentorId: "tuixue", date: "2026-11-30", slot: "收盘", asOf: "", frameId: "", generatedAt: "", unverified: [], gaps: [], edition: "persona-1",
  reading: { stageId: "s2", stageWhy: "涨停 226 家，高标没倒。", core: "核心是算力。后面一句。", modes: [{ modeId: "m1", fit: "差一步", have: [], lack: [] }], watch: [], plan, avoid: "后排不碰。", journal: "正文。" },
};
const stages = [{ id: "s1", name: "恐慌杀跌" }, { id: "s2", name: "强者恒强" }];
test("跟他练：没提交前只有作答表单，他的看法一个字都不露；提交后并排对照并标出阶段一不一致；写的内容只存本机", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, "/src/verticals/finance/components/MentorDrill.tsx", "MentorDrillView");
    const props = { mentorId: "tuixue", mentorName: "退学炒股", date: "2026-11-30", stages, entry: journalEntry, guess: null, aiReady: true, onSubmit() {}, onRedo() {}, onGenerate() {} };
    const form = text(props);
    assert.match(form, /先猜再看 先按自己的理解给这一天定个阶段.*比看十篇手记记得牢。 2026-11-30 你写的只存在这台电脑，不发给 AI/, "练法说明收在标题旁的 ⓘ 里");
    assert.match(form, /2026-11-30 你怎么看 他的看法已经写好，交了才揭开 这一天走到了他周期里的哪个阶段 1 恐慌杀跌 2 强者恒强 说不准 一句话判断 明天的预案 写好了，揭开他的看法/);
    assert.match(form, /不用写价位和数量/);
    assert.doesNotMatch(form, /核心是算力|高标没倒|5 板走到 6 板/, "提交前不露他的看法");
    assert.match(html(props), /<button class="mentor-button is-primary" disabled="">写好了，揭开他的看法<\/button>/);
    assert.match(text({ ...props, entry: undefined }), /他这一天还没看盘，你先写/);

    const guess = { stageId: "s1", judgment: "我觉得是反弹。", plan: "缩量就走。", at: "2026-11-30T10:00:00.000Z" };
    const shown = text({ ...props, guess });
    assert.match(shown, /2026-11-30 的对照 你写的 恐慌杀跌 重写一遍 判断 我觉得是反弹。 预案 缩量就走。/);
    assert.match(shown, /退学炒股写的 强者恒强 等信号 阶段和你不同 模拟视角 .*核心 核心是算力。 凭什么 涨停 226 家，高标没倒。 比预期强 5 板走到 6 板。 和预期一样 涨停家数继续缩。 比预期弱 高位带头开板。 看他这一天的完整判断/);
    assert.match(html({ ...props, guess }), /<a class="link" href="\/distillation\?mentor=tuixue&amp;date=2026-11-30"[^>]*>看他这一天的完整判断<\/a>/);
    assert.match(text({ ...props, guess: { ...guess, stageId: "s2" } }), /阶段和你一致/);
    assert.doesNotMatch(text({ ...props, guess: { ...guess, stageId: "unsure" } }), /阶段和你/);
    const waiting = text({ ...props, guess, entry: undefined });
    assert.match(waiting, /他这一天还没看盘，暂时没得对照。你写的已经存好。 让他看这一天的盘/);
    assert.match(text({ ...props, guess, entry: undefined, aiReady: false }), /接入 AI 后可以让他看这一天。/);
    assert.match(text({ ...props, past: [{ date: "2026-11-27", same: true }, { date: "2026-11-26", same: false }, { date: "2026-11-25", same: null }] }),
      /11-27 阶段一致 11-26 阶段不同 11-25 已写/);
    assert.match(text({ ...props, date: "" }), /先在右上角选一个交易日。/);
  });
});

test("没有档案的人物只有说明：为什么没有那几栏、现在能看什么；不出现旧的观点栏目", async () => {
  await withRenderer(async r => {
    const { text } = await mount(r, "/src/verticals/finance/pages/Distillation.tsx", "NoPersonaNote");
    const view = text({ mentor: { id: "ghzw", name: "股海贼王", summary: "", version: "1", caseCount: 0, quoteCount: 7 } });
    assert.match(view, /股海贼王还没有蒸馏出档案 只有原帖/);
    assert.match(squash(view), /公开原帖太少（现有7条发言、0个可核对的案例）.*能看的是下面的原帖/);
    assert.doesNotMatch(view, /观点跟踪|收盘复盘|盘面研判/);
  });
});

test("原帖：他说过的话、原帖问答、导入素材三段；没有发言时指到导入素材", async () => {
  await withRenderer(async r => {
    const { text } = await mount(r, "/src/verticals/finance/components/MentorSources.tsx", "MentorSourcesView");
    const mentor = { id: "ghzw", name: "股海贼王", summary: "", version: "1", caseCount: 0, quoteCount: 1 };
    const profile = { ...mentor, capabilities: {}, cases: [], attempts: [], plans: [], quotes: [{ date: "2019-03-01", text: "龙头不死，行情不止。", source: "淘股吧 · 回复 12", url: "https://m.tgb.cn/a/q" }] };
    const view = text({ mentor, profile, seg: "quotes", onSeg() {} });
    assert.match(view, /他说过的话 原帖问答 导入素材 他说过的话 1 .*共 1 条，按时间排 2019-03-01 龙头不死，行情不止。 淘股吧 · 回复 12/);
    assert.match(text({ mentor, profile: { ...profile, quotes: [] }, seg: "quotes", onSeg() {} }), /还没有收录他的公开发言。可以到「导入素材」里补。/);
    assert.match(text({ mentor, profile, seg: "dialogues", onSeg() {} }), /现有资料里还没有能核对双方发言的问答。/);
  });
});

test("页面还在读名单时只有标题和读取状态，不先画出某个人", async () => {
  await withRenderer(async r => {
    const { Distillation } = await r.load("/src/verticals/finance/pages/Distillation.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = r.html(() => createElement(MemoryRouter, { initialEntries: ["/distillation?view=desk"] }, createElement(Distillation)), {});
    assert.match(html, /<h1[^>]*>游资<\/h1>/);
    assert.match(textOf(html), /正在读取资料/);
    assert.doesNotMatch(textOf(html), /乔帮主|观点跟踪|收盘复盘|游资研判/);
  });
});

test("未生成手记也能查档案：只标有明确关联的格子，展示当前打法案例、差异和出处", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, "/src/verticals/finance/components/MentorMethod.tsx", "MentorMethodView");
    const sources = { total: 597, links: { "227": { date: "2015-10-21", url: "https://m.tgb.cn/a/x#2" } } };
    const props = { view: { available: true, persona, refCount: 12, sources }, onOpen() {} };
    const markup = html(props);
    assert.equal((markup.match(/class="mx-hit"/g) ?? []).length, 3);
    assert.doesNotMatch(markup, /aria-label="恐慌杀跌 · 次新开板接力"/);
    assert.match(markup, /href="https:\/\/m\.tgb\.cn\/a\/x#2"/);
    assert.match(textOf(markup), /完整打法.*阶段与打法.*三丰智能.*东兴证券.*重仓日也换股/);
    const selected = text({ ...props, initialStage: "s2", initialMode: "m2" });
    assert.match(selected, /最新开板的新股领涨。.*档案未列出该打法的案例/);
    assert.doesNotMatch(selected, /三丰智能/);
  });
});

test("同日圆桌按观察股去重统计，分时点对照，排除其他交易日", async () => {
  await withRenderer(async r => {
    const { text } = await mount(r, "/src/verticals/finance/components/MentorBoard.tsx", "MentorBoardView");
    const mentors = [
      {...seats[0], slot:"收盘", watch:["共同股","共同股","单独股"]},
      {...seats[1], slot:"收盘", watch:["共同股"]},
      {...seats[0], id:"third", slot:"午间", core:"午间观察", watch:["共同股"]},
      {...seats[0], id:"older", date:"2026-11-28", core:"过期观察", watch:["共同股"]},
    ];
    const view = text({ board: { date:"2026-11-30", mentors }, aiReady:false, onSelect() {}, onRound() {}, onStop() {} });
    assert.match(view, /同日观点对照.*3 位 · 2 个时点.*共同股 · 2 位.*单独股 · 1 位.*核心是算力。.*机器人。/);
    assert.doesNotMatch(view, /午间观察|过期观察/);
  });
});
