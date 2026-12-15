import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf, type Renderer } from "./helpers/render.ts";

const persona = {
  name: "退学炒股", edition: "persona-1",
  stages: [{ id: "leader-rally", name: "龙头在、强者恒强" }, { id: "one-way-down", name: "单边下跌、赚钱效应差" }],
  modes: [{ id: "limit-up-board", title: "打板（封死为先）" }, { id: "sub-new-open-board", title: "次新开板接力" }, { id: "crash-day-rebound", title: "暴跌日抢反弹" }],
};
const reading = {
  stageId: "leader-rally", stageWhy: "涨停 226 家，高标没倒。", core: "全筑股份 5 板，眼下最高。",
  modes: [
    { modeId: "crash-day-rebound", fit: "不适用", have: [], lack: ["今天不是暴跌日"] },
    { modeId: "limit-up-board", fit: "差一步", have: ["有 5 板的高标"], lack: ["明天竞价要有量"] },
    { modeId: "sub-new-open-board", fit: "条件齐", have: ["次新有开板的"], lack: [] },
  ],
  watch: [{ stock: "全筑股份", modeId: "limit-up-board", why: "5 板，09:25 就封死。", need: "明天竞价有量。", drop: "开盘没人接。" }],
  plan: { better: "高标继续封死，打板这张卡生效。", asExpected: "高标震荡，只看不动。", worse: "高标补跌，等着。" },
  avoid: "后排跟风的板不碰。",
  journal: "今天涨停 226 家，炸板率只有 13.1%，封得住。高标封得死就跟，封不死就走。",
  review: "上周五等的高标封死，兑现了。",
};
const entry = {
  id: "v2", mentorId: "tuixue", date: "2026-11-30", slot: "收盘", asOf: "2026-11-30T07:30:00.000Z", frameId: "f", generatedAt: "2026-11-30T08:00:00.000Z",
  reading, unverified: [] as string[], gaps: [] as string[], edition: "persona-1",
};
const list = (latest = entry, versions = 2) => ({
  available: true, persona,
  days: [{ date: "2026-11-30", versions, latest }, { date: "2026-11-27", versions: 1, latest: { ...entry, id: "old", date: "2026-11-27" } }],
});

async function setup(r: Renderer) {
  const ui = await r.load("/src/verticals/finance/components/MentorJournal.tsx");
  const { MemoryRouter } = await r.load("react-router-dom");
  const html = (props: Record<string, unknown>) => r.html(() => createElement(MemoryRouter, {},
    createElement(ui.MentorJournalView, { mentorName: "退学炒股", date: "2026-11-30", aiReady: true, onGenerate: () => {}, onDate: () => {}, ...props })), {});
  return { html, text: (props: Record<string, unknown>) => textOf(html(props)) };
}

// 数字包在等宽数字的标签里，文字和数字之间会多出空格；比对成段文字时把空白去掉
const squash = (s: string) => s.replace(/\s+/g, "");

test("首屏先是结论区：阶段色块、态度、模拟视角、核心一句话、三个要点和阶段轨；然后才是正文", async () => {
  await withRenderer(async r => {
    const { html, text } = await setup(r);
    const view = text({ list: list() });
    const flat = squash(view);
    assert.match(flat, /龙头在、强者恒强阶段1\/2可出手模拟视角/, "阶段色块后面跟着态度和模拟视角");
    assert.match(view, /按公开发帖和交割单蒸馏的人格档案生成，不是本人发言，不构成买卖建议/);
    assert.match(flat, /2026-11-30·收盘·第2版/);
    assert.match(flat, /全筑股份5板，眼下最高。1只在盯1条打法条件齐·1条打法差一步数字已逐个核对/);
    assert.match(view, /1 龙头在、强者恒强 2 单边下跌、赚钱效应差 凭什么这么定 涨停 226 家，高标没倒。/);
    assert.ok(flat.indexOf("数字已逐个核对") < flat.indexOf("对昨天的账上周五等的高标封死，兑现了。"), "结论区在正文前面");
    assert.doesNotMatch(view, /leader-rally|limit-up-board/, "阶段和模式显示名称，不显示 id");
    assert.doesNotMatch(view, /没在当日数据里找到|这篇缺的资料/);
    const markup = html({ list: list() });
    assert.match(markup, /<span class="mh-stage-badge"[^>]*>龙头在、强者恒强<\/span>/);
    assert.match(markup, /<li aria-current="step"[^>]*>.*?龙头在、强者恒强/);
    assert.equal((markup.match(/aria-current="step"/g) ?? []).length, 1);
    assert.match(markup, /<span class="num mh-n">13\.1%<\/span>/, "正文里的数字用等宽数字");
    // 态度跟着模式适配走
    const waiting = { ...entry, reading: { ...reading, modes: reading.modes.filter(m => m.fit !== "条件齐") } };
    assert.match(squash(text({ list: list(waiting) })), /阶段1\/2等信号/);
    const none = { ...entry, reading: { ...reading, modes: [reading.modes[0]] } };
    assert.match(squash(text({ list: list(none) })), /阶段1\/2不做.*没有用得上的常用打法/);
  });
});

test("手记正文按句拆开：第一句做导语，「一、二、三」拆成条目，句中认得出的股票名变成能点的标签；拆不出来原样显示", async () => {
  await withRenderer(async r => {
    const { html } = await setup(r);
    const long = { ...entry, reading: { ...reading, journal: "小明，226 家涨停，手又痒了？先数一数。为什么不急？一，全筑股份一字买不到；二，6 板断了；三，新龙头没选出来。行情我认。等不到就看戏。" } };
    const markup = html({ list: list(long), codes: { 全筑股份: "603030" } });
    assert.match(markup, /<p class="mh-lead">小明，<span class="num mh-n">226<\/span> 家涨停，手又痒了？<\/p>/);
    assert.match(markup, /<p class="mh-line">先数一数。<\/p><p class="mh-line">为什么不急？<\/p>/);
    const items = [...markup.matchAll(/<ol class="mh-points">(.*?)<\/ol>/g)].map(m => textOf(m[1]!));
    assert.deepEqual(items.map(squash), ["全筑股份一字买不到6板断了新龙头没选出来。"]);
    assert.equal((markup.match(/<ol class="mh-points">.*?<\/ol>/)![0].match(/<li>/g) ?? []).length, 3);
    assert.match(markup, /<p class="mh-line">行情我认。<\/p><p class="mh-line">等不到就看戏。<\/p>/);
    assert.match(markup, /<ol class="mh-points"><li><span><span[^>]*><a[^>]*data-stock-link="603030"[^>]*class="[^"]*mh-stock[^"]*"[^>]*>全筑股份<\/a>/, "正文里的股票名能点开个股");
    const lib = await r.load("/src/verticals/finance/lib/mentorHall.ts");
    assert.deepEqual(lib.proseBlocks("就一句没有句号"), [{ kind: "lead", text: "就一句没有句号" }]);
    assert.deepEqual(lib.proseBlocks("二，只有一条带序号的不拆。"), [{ kind: "lead", text: "二，只有一条带序号的不拆。" }]);
    assert.deepEqual(lib.proseParts("中电鑫龙 3 板，鑫龙不是", ["鑫龙", "中电鑫龙"]).filter((p: { kind: string }) => p.kind !== "text"),
      [{ kind: "stock", text: "中电鑫龙" }, { kind: "num", text: "3" }, { kind: "stock", text: "鑫龙" }]);
    assert.deepEqual(lib.proseParts("涨停 226 家").map((p: { kind: string }) => p.kind), ["text", "num", "text"]);
  });
});

test("盯的票一票一块：三行各带标签；查到代码的能点开个股并显示当天收盘价和涨幅，没查到的保持文字、不显示成 0", async () => {
  await withRenderer(async r => {
    const { html, text } = await setup(r);
    const view = text({ list: list(), codes: { 全筑股份: "603030" }, quotes: { "603030": { price: 9.45, change_pct: 10.01 } } });
    assert.match(view, /盯的票 1 .*观察条件，不是买卖建议。.*J K 换一只 Enter 看个股/);
    assert.match(squash(view), /全筑股份6030309\.45\+10\.01%打板凭什么5板，09:25就封死。要看到明天竞价有量。就划掉开盘没人接。/);
    const linked = html({ list: list(), codes: { 全筑股份: "603030" } });
    assert.match(linked, /<a[^>]*href="\/s\/603030\?date=2026-11-30"[^>]*data-stock-link="603030"[^>]*>全筑股份<\/a>/);
    assert.match(linked, /<ul class="mh-cards"[^>]*aria-keyshortcuts="J K Enter"/);
    assert.match(linked, /<span class="mh-tag" data-tone="plain" title="打板（封死为先）">打板<\/span>/);
    assert.match(linked, /<span class="mh-tag" data-tone="accent">要看到<\/span>/);
    assert.match(linked, /<span class="mh-tag" data-tone="warn">就划掉<\/span>/);
    assert.doesNotMatch(textOf(linked), /0\.00/, "没有行情时不显示价格");
    const plain = html({ list: list() });
    assert.doesNotMatch(plain, /data-stock-link/);
    assert.match(textOf(plain), /全筑股份 打板/);
  });
});

test("模式适配一卡一块，按档案顺序；块里有状态文字和「已满足 n / 共 m」；默认展开第一张不是「不适用」的卡，对照已满足和还差", async () => {
  await withRenderer(async r => {
    const { html, text } = await setup(r);
    const view = text({ list: list() });
    assert.match(view, /模式适配 2\/3 .*差一步 打板 已满足 1 \/ 共 2 条件齐 次新开板接力 已满足 1 \/ 共 1 不适用 暴跌日抢反弹 已满足 0 \/ 共 1 打板（封死为先） 已满足 1 有 5 板的高标 还差 1 明天竞价要有量/);
    assert.doesNotMatch(view, /今天不是暴跌日|次新有开板的/, "没点开的卡不展开");
    const markup = html({ list: list() });
    const tabs = [...markup.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map(m => m[0]);
    assert.deepEqual(tabs.map(t => /data-fit="([^"]+)"/.exec(t)?.[1]), ["差一步", "条件齐", "不适用"]);
    assert.deepEqual(tabs.map(t => /aria-selected="(\w+)"/.exec(t)?.[1]), ["true", "false", "false"]);
    assert.match(markup, /<span class="mh-seg" aria-hidden="true"><i data-on=""><\/i><i><\/i><\/span>/, "进度按条数分段");
    const none = { ...entry, reading: { ...reading, modes: reading.modes.map(m => ({ ...m, fit: "不适用" })) } };
    assert.match(text({ list: list(none) }), /模式适配 0\/3 .*打板（封死为先） 已满足 1/);
    const ready = { ...entry, reading: { ...reading, modes: [reading.modes[2]] } };
    assert.match(text({ list: list(ready) }), /次新开板接力 已满足 1 次新有开板的 还差 0 不差了。/);
  });
});

test("三种剧本是三个并列色块；今天不碰按「一、二、三」或分号拆成条，拆不出来原样显示", async () => {
  await withRenderer(async r => {
    const { html, text } = await setup(r);
    const view = text({ list: list() });
    assert.match(view, /明天的三种剧本 .*比预期强 高标继续封死.* 和预期一样 高标震荡.* 比预期弱 高标补跌/);
    assert.match(view, /今天不碰 后排跟风的板不碰。/);
    const markup = html({ list: list() });
    assert.deepEqual([...markup.matchAll(/<div class="mh-script" data-tone="(\w+)">/g)].map(m => m[1]), ["up", "flat", "down"]);
    assert.match(markup, /<section class="mh-block" data-tone="warn" aria-label="今天不碰">/);
    const lib = await r.load("/src/verticals/finance/lib/mentorJournal.ts");
    assert.deepEqual(lib.splitPoints("一，大盘子不打，封单再大也不打。二，跟风的首板不买。三，一日游方向不抄。"),
      { lead: "", items: ["大盘子不打，封单再大也不打。", "跟风的首板不买。", "一日游方向不抄。"] });
    assert.deepEqual(lib.splitPoints("这几样不碰：一、大盘子；二、跟风板"), { lead: "这几样不碰：", items: ["大盘子", "跟风板"] });
    assert.deepEqual(lib.splitPoints("后排跟风不碰；断板的高位不赌反包"), { lead: "", items: ["后排跟风不碰", "断板的高位不赌反包"] });
    assert.equal(lib.splitPoints("后排跟风的板不碰。"), null);
    assert.equal(lib.splitPoints("二，只有一条带序号的不拆。"), null);
    const listed = { ...entry, reading: { ...reading, avoid: "一，流通 267.23 亿的大盘子不打。二，跟风的首板不买。" } };
    assert.match(squash(text({ list: list(listed) })), /今天不碰2流通267\.23亿的大盘子不打。跟风的首板不买。/);
    assert.equal(lib.shortModeTitle("暴跌日抢反弹（早期打法，后期基本放弃）"), "暴跌日抢反弹");
    assert.equal(lib.shortModeTitle("三个高确定性买点：烂板次日走强"), "三个高确定性买点");
  });
});

test("日期轨列出他看过的交易日，同一天多版显示版数，当前这天有标记；跟着最新时看圆桌上的那天", async () => {
  await withRenderer(async r => {
    const { html, text } = await setup(r);
    const view = text({ list: list() });
    assert.match(view, /看过的日子 11-30 周一 2 版 11-27 周五 共 2 天/);
    assert.match(html({ list: list() }), /<button[^>]*aria-current="date"[^>]*>\s*<span>11-30 周一/);
    const single = { ...list(entry, 1), days: [{ date: "2026-11-30", versions: 1, latest: entry }] };
    assert.match(text({ list: single }), /看过的日子 11-30 周一 共 1 天/);
    const empty = text({ list: list(), date: "2026-11-26" });
    assert.match(empty, /11-26 周四 没写/);
    assert.match(empty, /2026-11-26 退学炒股还没看盘。/);
    assert.match(empty, /模拟视角/, "没有手记时模拟视角标签也在");
    assert.match(empty, /让他看这一天的盘/);
    assert.doesNotMatch(empty, /重新生成|模式适配 \d/);
    const noHistory = text({ list: { ...list(), days: [] }, date: "" });
    assert.match(noHistory, /退学炒股还没看过盘。/);
    assert.doesNotMatch(noHistory, /看过的日子/, "首次生成前不显示空历史轨");
    // 没选日子：圆桌在看 12-01，而他只写到 11-30 —— 显示 12-01 还没看盘，不拿旧的一篇顶上
    const behind = text({ list: list(), date: "", latestDate: "2026-12-01" });
    assert.match(behind, /2026-12-01 退学炒股还没看盘。/);
    assert.doesNotMatch(behind, /凭什么这么定/);
    assert.match(text({ list: list(), date: "", latestDate: "2026-11-27" }), /2026-11-27 · 收盘/);
  });
});

test("没找到的数字用警告列出来，正文照常显示；缺的资料写明原因；一只都没看上时直说", async () => {
  await withRenderer(async r => {
    const { html, text } = await setup(r);
    const flagged = { ...entry, unverified: ["88", "9.11"], gaps: ["连板天梯没取到（上游连不上），这篇不落到个股。"], reading: { ...reading, watch: [] } };
    const view = text({ list: list(flagged, 1) });
    assert.match(view, /2 个数字没核对上/);
    assert.match(view, /以下数字没在当日数据里找到： 88、9.11/);
    assert.doesNotMatch(view, /数字已逐个核对/);
    assert.match(squash(view), /今天涨停226家，炸板率只有13\.1%，封得住。/);
    assert.match(view, /这篇缺的资料 连板天梯没取到（上游连不上），这篇不落到个股。/);
    assert.match(view, /盯的票 0 .*一只都没看上。/);
    assert.match(view, /0 只在盯/);
    const marked = { ...entry, unverified: ["226"] };
    assert.match(html({ list: list(marked, 1) }), /<span class="num mh-n" data-unverified="" title="这个数字没在当日数据里找到">226<\/span>/);
  });
});

test("没接入 AI 时给出去接入的入口且不能点生成；生成出错时说明原因", async () => {
  await withRenderer(async r => {
    const { html, text } = await setup(r);
    const off = html({ list: list(), aiReady: false });
    assert.match(textOf(off), /接入 AI 后才能让他看盘。/);
    assert.match(off, /<a[^>]*href="\/settings"[^>]*>接入 AI<\/a>/);
    assert.match(off, /<button[^>]*disabled[^>]*>重新生成<\/button>/);
    assert.doesNotMatch(text({ list: list() }), /后才能让他看盘/);
    assert.match(text({ list: list(), error: "手记两次都没通过校验，没有保存。" }), /这次没看成 手记两次都没通过校验，没有保存。 重试/);
    assert.match(text({ list: list(), aiReady: false, date: "2026-11-26" }), /2026-11-26 退学炒股还没看盘。.* 先去 接入 AI ，接好后回来让他看盘。/);
    const busy = text({ list: list(), busy: true });
    assert.match(busy, /退学炒股正在看 2026-11-30 的盘：读当日盘面，逐条过常用打法，写完再核对数字。/);
    assert.match(busy, /盯的票/);
  });
});

test("生成要好几分钟：照实报已用时间、通常要多久、离开这页会怎样；不画进度条", async () => {
  await withRenderer(async r => {
    const { text, html } = await setup(r);
    const ui = await r.load("/src/verticals/finance/components/MentorJournal.tsx");
    const parts = await r.load("/src/verticals/finance/components/mentorParts.tsx");
    const started = Date.now() - 75_000;
    const busy = text({ list: list(), busy: true, busySince: started, brain: "WorkBuddy" });
    assert.match(busy, /已用 1 分 1[5-7] 秒/);
    assert.match(busy, /WorkBuddy 写一篇通常要 2–4 分钟/);
    assert.match(busy, /离开这页也会接着写完，回来就能看到/);
    assert.doesNotMatch(html({ list: list(), busy: true, busySince: started }), /role="progressbar"|<progress/);
    assert.match(text({ list: list(), busy: true, busySince: started }), /写一篇通常要几分钟/, "不是 WorkBuddy 就不说 2–4 分钟");
    assert.doesNotMatch(text({ list: list(), busy: true }), /已用/, "没给开始时间就不报");
    assert.doesNotMatch(text({ list: list(), busySince: started }), /已用/, "不在生成就不报");

    const fixed = textOf(r.html(ui.JournalWait, { since: 0, now: 42_900 }));
    assert.match(fixed, /已用 42 秒/);
    assert.equal(parts.elapsedText(185_000), "3 分 5 秒");
    assert.equal(parts.elapsedText(-1), "0 秒");
  });
});

test("没有人格档案的人物不渲染这一栏", async () => {
  await withRenderer(async r => {
    const { html } = await setup(r);
    assert.equal(html({ list: { available: false } }), "");
  });
});
