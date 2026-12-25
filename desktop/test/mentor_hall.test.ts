import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf, type Renderer } from "./helpers/render.ts";
import { hall, journalEntry as worldEntry, mentor, room } from "./helpers/mentorWorld.ts";

const squash = (s: string) => s.replace(/\s+/g, "");
async function mount(r: Renderer, path: string, name: string) {
  const ui = await r.load(path);
  const { MemoryRouter } = await r.load("react-router-dom");
  const html = (props: Record<string, unknown>) => r.html(() => createElement(MemoryRouter, {}, createElement(ui[name], props)), {});
  return { html, text: (props: Record<string, unknown>) => textOf(html(props)) };
}

test("档案栏目名说人话；旧链接落到新结构里对应的位置", async () => {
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
  });
});

test("进游资：大厅列出内置人物和自己加的人物；内置人物的房间能看盘、看票、聊；自己加的人物打开是原帖", async () => {
  await withRenderer(async r => {
    const { Distillation } = await r.load("/src/verticals/finance/pages/Distillation.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
    const { mentorHallQuery } = await r.load("/src/verticals/finance/lib/query/shared.ts");
    const client = r.queryClient();
    const key = queryKeys.kb.any;
    client.setQueryData(key("mentor-load", "list"), { mentors: [{ id: "my-person", name: "我导入的人", persona: false, quoteCount: 3 }] });
    client.setQueryData(mentorHallQuery.queryKey, hall({ mentors: [mentor("m-a", "甲先生"), mentor("m-b", "乙先生")] }));
    client.setQueryData(key("mentor-room", "m-a", ""), room({ entry: worldEntry() }));
    const render = (entry: string) => r.html(() => createElement(MemoryRouter, { initialEntries: [entry] }, createElement(Distillation)), {}, { client });
    try {
      const lobby = textOf(render("/distillation"));
      assert.match(lobby, /甲先生.*乙先生/);
      assert.match(lobby, /我加的人物 .*我导入的人/);
      assert.match(render("/distillation"), /placeholder="输入代码、名称或拼音"/, "拿一只票来问：代码、名称、拼音都能搜");
      const inRoom = textOf(render("/distillation?mentor=m-a"));
      assert.match(inRoom, /甲先生 打法对上了 .*AI 模拟 · 非本人 .*看盘 看票 聊两句/);
      assert.match(inRoom, /12-16 收盘看的盘 .*今天这盘，高标还在。/);
      assert.doesNotMatch(inRoom, /我导入的人/);
      assert.match(textOf(render("/distillation?mentor=my-person&tab=sources")), /我导入的人 只有原帖，没有人格档案，不能看盘和看票/);
    } finally { client.clear(); }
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
    assert.match(view, /对账 3 天 模拟视角 .*第二天实际走的是他写的哪一套 （ 2 天待对账） 和预期一样 0 比预期强 1 比预期弱 0 三套都没对上 0/);
    assert.match(view, /第二天的手记里他自己交代实际走的是哪一套（AI 自评，不是程序判的）/);
    assert.match(view, /只认他第二天手记的对账里点了名的那条剧本/);
    // 新写的手记直接交代走的是哪一套：走到的那套应验，另两套只是没走到；三套都没对上才算没对上；只判了一条落空的仍是待对账
    const next = (verdicts: Record<string, string>) => ({ ...ledger.days[1]!.next!, verdicts });
    const told = { ...ledger, days: [
      { ...ledger.days[1]!, date: "2026-11-30", next: next({ better: "没走这套", asExpected: "应验", worse: "没走这套" }) },
      { ...ledger.days[1]!, date: "2026-11-27", next: next({ better: "落空", asExpected: "落空", worse: "落空" }) },
      { ...ledger.days[1]!, date: "2026-11-26", next: next({ better: "落空", asExpected: "待对账", worse: "待对账" }) },
      { ...ledger.days[1]!, date: "2026-11-25", next: next({ better: "没走这套", asExpected: "没走这套", worse: "应验" }) },
    ] };
    const toldView = text({ ...props, ledger: told });
    assert.match(toldView, /第二天实际走的是他写的哪一套 （ 1 天待对账） 和预期一样 1 比预期强 0 比预期弱 1 三套都没对上 1/);
    assert.match(toldView, /比预期强 没走这套 5 板走到 6 板。 和预期一样 应验 涨停家数继续缩。 比预期弱 没走这套 高位带头开板。/, "没走到的那两套不标落空");
    const lib = await r.load("/src/verticals/finance/lib/mentorHall.ts");
    assert.deepEqual(lib.ledgerTally(told.days), { asExpected: 1, better: 0, worse: 1, none: 1, pending: 1 });
    assert.equal(lib.hitText("worse"), "走的是「比预期弱」那套");
    assert.equal(lib.hitText("none"), "三套预案都没对上");
    assert.equal(lib.hitText(undefined), "");
    const blank = text({ ...props, ledger: { ...ledger, days: [ledger.days[0]!, ledger.days[2]!] } });
    assert.match(blank, /这 2 天都还待对账：手记里没直接交代第二天走的是哪一套。下面逐天看他自己的对账原话和程序算的实际读数。/, "一天都判不出时不摆四个 0");
    assert.doesNotMatch(blank, /三套都没对上 0/);
    const day = view.slice(view.indexOf("2026-11-30 周一"), view.indexOf("2026-11-27 周五"));
    assert.match(day, /2026-11-30 周一 强者恒强 还差一步 算力是主线。 当天写的三种剧本 比预期强 应验 5 板走到 6 板。 和预期一样 待对账 涨停家数继续缩。 比预期弱 待对账 高位带头开板。/);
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
    assert.match(shown, /退学炒股写的 强者恒强 还差一步 阶段和你不同 模拟视角 .*核心 核心是算力。 凭什么 涨停 226 家，高标没倒。 比预期强 5 板走到 6 板。 和预期一样 涨停家数继续缩。 比预期弱 高位带头开板。 看他这一天的完整判断/);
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

test("自己加的人物只有原帖：写明没有人格档案、不能看盘看票；能回大厅；不出现旧的观点栏目", async () => {
  await withRenderer(async r => {
    const { Distillation } = await r.load("/src/verticals/finance/pages/Distillation.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
    const { mentorHallQuery } = await r.load("/src/verticals/finance/lib/query/shared.ts");
    const client = r.queryClient();
    client.setQueryData(queryKeys.kb.any("mentor-load", "list"), { mentors: [{ id: "own-1", name: "自己加的人", summary: "", version: "1", caseCount: 0, quoteCount: 7 }] });
    client.setQueryData(mentorHallQuery.queryKey, hall({ mentors: [mentor("m-a", "甲先生")] }));
    const render = (entry: string) => r.html(() => createElement(MemoryRouter, { initialEntries: [entry] }, createElement(Distillation)), {}, { client });
    try {
      const html = render("/distillation?mentor=own-1&tab=sources");
      const view = textOf(html);
      assert.match(view, /^大厅 自己加的人 只有原帖，没有人格档案，不能看盘和看票/);
      assert.match(html, /<a[^>]*href="\/distillation"[^>]*>大厅<\/a>/);
      assert.doesNotMatch(view, /看盘 看票|观点跟踪|收盘复盘|盘面研判|AI 模拟/);
      assert.match(textOf(render("/distillation?mentor=nobody")), /没有这位人物。 回大厅/);
      const hallView = textOf(render("/distillation"));
      assert.match(hallView, /我加的人物 自己收集原帖的人，只能看原帖 .*自己加的人 7/, "大厅底部列出自己加的人");
    } finally { client.clear(); }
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

test("页面还在读大厅时只有读取状态，不先画出某个人", async () => {
  await withRenderer(async r => {
    const { Distillation } = await r.load("/src/verticals/finance/pages/Distillation.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = r.html(() => createElement(MemoryRouter, { initialEntries: ["/distillation?view=desk&mentor=m-a"] }, createElement(Distillation)), {});
    assert.match(html, /aria-busy="true"/);
    assert.doesNotMatch(textOf(html), /甲先生|观点跟踪|收盘复盘|游资研判/);
  });
});
