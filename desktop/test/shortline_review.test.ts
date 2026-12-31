// 情绪复盘 · AI 复盘:字段照后端 orchestrator/src/finance/shortline/review.ts,断言用户看得到什么。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";
import { splitGaps } from "../../orchestrator/src/finance/shortline/review_gaps.ts";

const FILE = "/src/verticals/finance/shortline/ReviewTab.tsx";
const noop = () => {};
const A = "ev-aaaaaaaaaaaa", B = "ev-bbbbbbbbbbbb", C = "ev-cccccccccccc";
const SECTIONS = [
  { id: "sentiment", label: "情绪", desc: "赚钱效应、晋级率" },
  { id: "capital", label: "资金", desc: "两市成交额、两融" },
  { id: "theme", label: "题材", desc: "题材事件树、首板名单" },
  { id: "dragon_tiger", label: "龙虎榜", desc: "上榜只数" },
  { id: "leader", label: "龙头", desc: "最高标" },
  { id: "summary", label: "汇总", desc: "最重要的几点" },
];
const METRICS = [
  { key: "limit_up_count", label: "涨停家数", unit: "家", kind: "count", eps: 5 },
  { key: "broken_rate", label: "炸板率", unit: "", kind: "rate", eps: 0.05 },
];
const DIRS = [{ key: "up", label: "上升" }, { key: "down", label: "下降" }, { key: "flat", label: "持平" }];
const stage = (id: string, extra: Record<string, unknown> = {}) => ({ ...SECTIONS.find((s) => s.id === id)!, status: "done", text: "", evidence_count: 3, cited: [], unknown_cites: [], ...extra });
const audit = (extra: Record<string, unknown> = {}) => ({ total: 3, bound: 2, derived: 1, loose: 0, bad_math: [], ...extra });

const SAVED = {
  id: "v2", date: "2026-10-09", settled: true, ai: "Claude订阅", started_at: "2026-10-10T10:40:00.000Z", finished_at: "2026-10-10T10:46:00.000Z", created_at: "2026-10-10T10:46:00.000Z",
  sections: [
    stage("sentiment", {
      text: `涨停 69 只[${A}],比昨天多 69-43=26 只。\n炸板率 16.9%[${A}, ${B}];另见[ev-deadbeef0000]。`,
      audit: audit({ loose: 1, bad_math: [{ raw: "4+1=6", stated: 6, recomputed: 5, percent: false }] }),
      cited: [{ id: A, line: "涨停家数 = 69只 (2026-10-09) [ev-aaaaaaaaaaaa]" }, { id: B, line: "炸板率 = 16.9% (2026-10-09) [ev-bbbbbbbbbbbb]" }],
      unknown_cites: ["ev-deadbeef0000"],
    }),
    stage("capital", { text: `两市成交额 19005.4 亿元[${C}]。`, audit: audit({ total: 1, bound: 1, derived: 0 }), cited: [{ id: C, line: "market_amount_total = 1900540000000元 [ev-cccccccccccc]" }] }),
    stage("theme", { status: "failed", error: "bad_output_format:模型没有交回可用的中文正文,已重试一次" }),
    stage("dragon_tiger", { status: "skipped", error: "资料都没取到,这一段不写:龙虎榜(按净买额排):没取到(东财超时)", evidence_count: 0 }),
    stage("leader", { text: "最高 9 板。", audit: audit({ total: 0, bound: 0, derived: 0 }) }),
    stage("summary", { text: `定性:情绪回暖、涨停扩散\n要点:今天涨停 69 只[${A}]。\n要点:两市成交额 2023260682391.95元[${C}]。\n存疑:无`, audit: audit({ total: 1, bound: 1, derived: 0 }), cited: [{ id: A, line: "limit_up_count = 69只" }, { id: C, line: "market_amount_total = 2023260682391.95元" }] }),
  ],
  gaps: ["首板名单(按首封时间):共 57 条记录,资料包只放了前 15 条,其余 42 条没放进来"],
  conditions: [{ metric: "limit_up_count", direction: "up", reason: "如果涨停继续增加,说明情绪延续" }, { metric: "broken_rate", direction: "down", reason: "" }],
  conditions_note: "另有 1 条建议不在读数清单里,没采用",
};
const OLDER = { ...SAVED, id: "v1", finished_at: "2026-10-10T09:00:00.000Z", created_at: "2026-10-10T09:00:00.000Z", settled: false };
const base = { date: "2026-10-09", sections: SECTIONS, metrics: METRICS, directions: DIRS, versions: [] as unknown[], dates: [], runs: [] as unknown[] };

test("写好的复盘:汇总当头条(定性、要点、明天看的读数),分项折叠成一行结论;数字悬停看依据、编出来的标红;核对明细和缺口收起", async () => {
  await withRenderer(async (r) => {
    const { ReviewView } = await r.load(FILE);
    const html = r.html(ReviewView, { r: { ...base, versions: [SAVED, OLDER] }, onChanged: noop });
    const t = textOf(html);
    assert.match(t, /再写一版/);
    assert.match(t, /这一天写过 2 版： 10-10 18:46（最新） 10-10 17:00/);
    assert.match(t, /Claude订阅 写 · 10-10 18:46 写完/);
    assert.doesNotMatch(t, /还没收盘/, "默认看最新那版(已收盘)");
    const pickedOld = textOf(r.html(ReviewView, { r: { ...base, versions: [SAVED, OLDER] }, onChanged: noop, pick: "v1", onPick: noop }));
    assert.match(pickedOld, /还没收盘/, "外层传进来的选择照用(外层用同一个选择生成 Agent 上下文)");
    // 头条:定性大字、要点编号、「存疑:无」不显示;大额金额换成万亿
    assert.match(t, /今日定性 数字已核对 情绪回暖、涨停扩散 1 今天涨停 69 只 。 2 两市成交额 2\.02万亿元 。/);
    assert.doesNotMatch(t, /定性:|要点:|存疑/, "标签行不原样露出;存疑写「无」不显示");
    assert.match(html, /<h3[^>]*>情绪回暖、涨停扩散<\/h3>/);
    assert.ok(t.indexOf("今日定性") < t.indexOf("情绪 涨停"), "汇总排第一");
    // 明天看的读数:名字、方向、理由;按钮在下
    assert.match(t, /下周一看这几个读数 涨停家数 上升 如果涨停继续增加，说明情绪延续 炸板率 下降 另有 1 条建议不在读数清单里，没采用 加进明日验证/);
    assert.match(html, /bg-up\/15 text-up"><svg[\s\S]*?<\/svg>上升</, "上升红");
    assert.match(html, /bg-down\/15 text-down"><svg[\s\S]*?<\/svg>下降</, "下降绿");
    // 分项:一行一句结论(旧格式取第一句),右边核对小结;正文在展开里
    assert.match(t, /分项 · 点开看依据 全部展开/);
    assert.match(t, /情绪 涨停 69 只，比昨天多 69-43=26 只 1 处算式对不上/, "旧格式没有「结论:」行:取第一句");
    assert.match(t, /资金 两市成交额 19005\.4 亿元 数字已核对/);
    // 数字悬停或点一下看依据;[A, B] 两个都认;资料包里没有的标红问号;正文不露编号原文
    assert.match(html, /<button type="button" title="涨停家数：69只（2026-10-09）" aria-haspopup="dialog" aria-expanded="false" class="[^"]*decoration-dotted[^"]*">69 只<\/button>/);
    assert.match(html, /title="涨停家数[^"]*\n炸板率[^"]*"[^>]*>16\.9%</);
    assert.match(html, /title="资料里没有它标的这条依据" class="ml-px font-semibold text-error">\?</);
    assert.doesNotMatch(t.slice(0, t.indexOf("查看依据")), /ev-aaaaaaaaaaaa/, "正文里不露出编号原文(只在查看依据里)");
    assert.doesNotMatch(t, /\[1\] ，比昨天/, "不再打角标");
    // 核对明细:默认收起,内容照旧
    assert.doesNotMatch(html, /<details open/, "核对明细、分项、缺口默认都收起");
    assert.match(t, /有 1 处算式重算对不上（算式是它自己写的）： 「4\+1=6」→ 重算应为 5\.00/);
    assert.match(t, /引了 1 个资料包里没有的证据编号/);
    assert.match(t, /数字 3 个： 2 个对得上资料包 · 1 个写了算式且重算通过 · 1 个没给来源\s?（不等于错，但这一档没经过核对）/);
    assert.match(t, /核对明细 · 查看依据（2 条） 有 1 处算式[\s\S]*1\. 涨停家数：69只（2026-10-09） 2\. 炸板率：16\.9%/);
    // 没写成 / 跳过:状态 + 原因(去掉错误码前缀)
    assert.match(t, /题材 没写成 模型没有交回可用的中文正文，已重试一次/, "错误码前缀不给人看");
    assert.match(t, /龙虎榜 跳过 资料都没取到，这一段不写/);
    assert.match(t, /龙头 最高 9 板/);
    assert.match(t, /取材范围 · 数据来源 取材范围 首板名单（按首封时间）：共 57 条记录.*来源：AI 按这一天/);
    assert.doesNotMatch(t, /资料缺口/, "只放了前几条不算缺");
  });
});

test("资料缺口只数真没取到的;放了前几条、没自选、没写验证这些归到取材范围;认不出的当缺口", () => {
  const missing = ["题材对应的快讯:这段时间的快讯没有存下，所以下面每个题材都配不上", "行业资金流(东财主力净额):这个来源只给当天,复盘 2026-12-21 时没有", "成交额前十:没取到(tdx+calc 连不上)",
    "情绪四项:不完整(东财涨停池少给了 3 只)", "自选:龙虎榜缺失、不全或未定稿，不能断言未上榜", "「主线」重写过一次仍有毛病:数字没标出处", "以后新加的一句"];
  const scope = ["盘面事实:共 19 条记录,资料包只放了前 10 条,其余 9 条没放进来", "题材轮动:共 50 条题材线,资料包只放了今天的前 8 条和昨天有、今天退下来的 4 条", "当日题材:今天有涨停的题材线排前 6 条的放进来了,后面的没放",
    "主要指数与两市成交额:资料包放不下,后 3 条没进这一段", "两融余额(T 日数据 T+1 才发布):去掉了 4 条 2026-12-21 之后的数据", "昨天写的验证:2026-12-18 晚上没写条件", "自选:还没有自选股",
    "当前自选共 60 只，仅核对前 50 只", "明日验证:另有 2 条事后记录,未计入事前判断", "题材对应的快讯:机器人、网络安全 没找到对应消息", "本周的题材线:有涨停的一共 78 条,资料包只放了一周里涨停最多的 8 条"];
  assert.deepEqual(splitGaps([...missing, ...scope]), { missing, scope });
});

test("日报页:AI 复盘在上,明日验证嵌在下面,两份各自加载", async () => {
  await withRenderer(async (r) => {
    const { ReviewTab } = await r.load(FILE);
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const t = textOf(r.html(() => createElement(AiPageProvider, {}, createElement(ReviewTab, { day: "2026-10-09", refreshNonce: 0, onBusy: noop })), {}));
    assert.match(t, /AI 复盘加载中… .*明日验证 涨停次日跟踪 明日验证加载中…/);
  });
});

test("新版分段(情绪周期 / 主线 / 龙头与空间 / 资金):汇总头条下面接昨天写的验证和我的自选,标签行不露出", async () => {
  await withRenderer(async (r) => {
    const { ReviewBody } = await r.load(FILE);
    const st = (id: string, label: string, extra: Record<string, unknown>) => ({ id, label, desc: "", status: "done", text: "", evidence_count: 3, cited: [], unknown_cites: [], ...extra });
    const stages = [
      st("cycle", "情绪周期", { text: `结论:分歧,高标断板但首板还在扩\n昨日涨停中位收益 -2.1%[${A}]。`, audit: audit({ total: 1, bound: 1, derived: 0 }), cited: [{ id: A, line: "money_effect_median_ret = -2.1%" }] }),
      st("mainline", "主线", { text: "结论:量子密码第 3 天,快讯在先。" }),
      st("leader", "龙头与空间", { text: "结论:最高 7 板断板,空间被压在 5 板。" }),
      st("capital", "资金", { text: "结论:成交比昨天少。" }),
      st("summary", "汇总", {
        text: [
          "定性:分歧:高标断板、首板扩散",
          `要点:昨日涨停中位收益 -2.1%[${A}]。`,
          "回看:昨晚写的 2 条对了 1 条,炸板率没降。",
          "自选:600825 今天没出现在梯队、首板和龙虎榜里。",
          "存疑:无",
        ].join("\n"),
        audit: audit({ total: 1, bound: 1, derived: 0 }), cited: [{ id: A, line: "money_effect_median_ret = -2.1%" }],
      }),
    ];
    const t = textOf(r.html(ReviewBody, { v: { ...SAVED, stages, sections: stages, when: "x" }, r: base }));
    assert.match(t, /今日定性 数字已核对 分歧：高标断板、首板扩散 1 昨日涨停中位收益 -2\.1% 。 昨天写的验证 昨晚写的 2 条对了 1 条，炸板率没降。 我的自选 600825 今天没出现在梯队、首板和龙虎榜里。/);
    assert.doesNotMatch(t, /定性:|要点:|回看:|自选:|存疑/);
    for (const x of ["情绪周期 分歧，高标断板但首板还在扩", "主线 量子密码第 3 天，快讯在先。", "龙头与空间 最高 7 板断板", "资金 成交比昨天少。"]) assert.ok(t.includes(x), x);
    assert.ok(t.indexOf("情绪周期") < t.indexOf("主线 ") && t.indexOf("主线 ") < t.indexOf("龙头与空间") && t.indexOf("龙头与空间") < t.indexOf("资金 成交"), "按存下的顺序列");
  });
});

test("这晚的条件锁了:AI 建议照样显示,不给「加进明日验证」", async () => {
  await withRenderer(async (r) => {
    const { ReviewBody } = await r.load(FILE);
    const v = { ...SAVED, stages: SAVED.sections, when: "x" };
    const open = textOf(r.html(ReviewBody, { v, r: base, plan: { locked: false, onAdopted: noop } }));
    assert.match(open, /加进明日验证/);
    const locked = textOf(r.html(ReviewBody, { v, r: base, plan: { locked: true, onAdopted: noop } }));
    assert.match(locked, /下周一看这几个读数 涨停家数 上升/, "这一天是周五,第二天不开市");
    const { Conditions } = await r.load(FILE);
    assert.match(textOf(r.html(Conditions, { date: "2026-10-12", conds: SAVED.conditions, note: "", metrics: METRICS, directions: DIRS })), /^明天看这几个读数/);
    assert.match(locked, /下一个交易日已开盘竞价，这晚的条件锁了，建议只作参考。/);
    assert.doesNotMatch(locked, /加进明日验证/);
  });
});

test("AI 正文里的半角标点显示成全角:数字中间的逗号、时刻不动,编号照样点得开,存下的原文不改", async () => {
  await withRenderer(async (r) => {
    const { ReviewBody } = await r.load(FILE);
    const text = `结论:涨停69只[${A}],比昨天多26只;首封最早09:25(竞价)。\n\n成交额1,234.5亿元[${A}],炸板率[${B}]没降。`;
    const cited = [{ id: A, line: `涨停家数 = 69只 (2026-10-09)  [${A}]` }, { id: B, line: `炸板率 = 16.9%  [${B}]` }];
    const stages = [stage("sentiment", { text, cited }), stage("summary", { text: "定性:修复:涨停多、接力弱", cited: [] })];
    const html = r.html(ReviewBody, { v: { ...SAVED, stages, sections: stages, conditions: [], conditions_note: "", when: "x" }, r: base });
    const t = textOf(html);
    assert.match(t, /今日定性 修复：涨停多、接力弱/);
    assert.match(t, /涨停 ?69只 ?， ?比昨天多26只；首封最早09:25（竞价）。/);
    assert.match(t, /成交额 ?1,234\.5亿元 ?， ?炸板/);
    assert.match(html, /title="涨停家数：69只（2026-10-09）"[^>]*>69只</, "编号照样对得上依据");
    assert.doesNotMatch(t, /\[ev-|[一-鿿],|,[一-鿿]/);
    assert.equal(stages[0].text, text, "存下的原文一个字不动");
    // 手机上一行窄:依据后面的标点跟着它走,不单独换到下一行打头;圆点再跟住前一个字
    assert.match(html, /<span class="whitespace-nowrap"><button[^>]*>1,234\.5亿元<\/button>，<\/span>/);
    const dots = [stage("summary", { text: `定性:两条线并行[${A}]。机器人21只[${A}][${B}],在前。`, cited })];
    const two = r.html(ReviewBody, { v: { ...SAVED, stages: dots, sections: dots, conditions: [], conditions_note: "", when: "x" }, r: base });
    assert.match(two, /两条线并<span class="whitespace-nowrap">行<button[^>]*><span role="img" aria-label="依据"[^>]*><\/span><\/button>。<\/span>/);
    assert.match(two, /title="涨停家数[^"]*\n炸板率[^"]*"[^>]*>21只<\/button>，<\/span>在前。/, "挨着的两个编号算一处:都在这个数上");
  });
});

test("没写过 / 正在写 / 刚才那次没存下来;旧版是没收盘时写的要说", async () => {
  await withRenderer(async (r) => {
    const { ReviewView, ReviewBody, unsavedNote, clock } = await r.load(FILE);
    const empty = textOf(r.html(ReviewView, { r: base, onChanged: noop }));
    assert.match(empty, /让 AI 复盘 2026-10-09/);
    assert.match(empty, /2026-10-09 还没写过 AI 复盘。/);
    assert.doesNotMatch(empty, /先接入 AI/, "还没点就不提示");

    const run = {
      id: "r1", date: "2026-10-09", settled: true, ai: "Codex订阅版", started_at: "2026-10-10T10:43:00.000Z", finished_at: null,
      stages: [stage("sentiment", { text: `涨停 69 只[${A}]。`, audit: audit(), cited: [{ id: A, line: "x" }] }),
        stage("capital", { status: "running", text: "" }), stage("theme", { status: "pending", text: "" }),
        stage("dragon_tiger", { status: "skipped", error: "资料都没取到" }), stage("leader", { status: "pending" }), stage("summary", { status: "pending" })],
      gaps: [], conditions: [], conditions_note: "", done: false, outcome: "running", saved_id: null, save_error: null,
    };
    const t = textOf(r.html(ReviewView, { r: { ...base, runs: [run] }, onChanged: noop }));
    assert.match(t, /正在写 2\/6 段 停止/, "写完和跳过的都算");
    assert.doesNotMatch(t, /再写一版/);
    assert.match(t, /Codex订阅版 写 · 10-10 18:43 开始/);
    assert.match(t, /资金 在写…/);
    assert.match(t, /题材 排队中 题材事件树、首板名单/);
    assert.match(t, /今日定性 排队中 汇总在最后写/, "汇总还没写:头条位置说清楚写完是什么");
    // 重写时:旧版留在页面上,上面一行说新版写到哪;写完换上来
    const again = textOf(r.html(ReviewView, { r: { ...base, versions: [SAVED], runs: [run] }, onChanged: noop }));
    assert.match(again, /正在写 2\/6 段 停止/);
    assert.match(again, /新的一版正在写，写完自动换上来。下面是上一版。 情绪 写好了 资金 在写… 题材 排队中/);
    assert.match(again, /Claude订阅 写 · 10-10 18:46 写完/);
    assert.match(again, /今日定性 数字已核对 情绪回暖、涨停扩散/, "旧版正文还在");
    // 中途停的那一版:写完的段留着,说清只有几段
    const half = { ...SAVED, sections: [stage("sentiment", { text: "结论:涨停变多。" }), stage("capital", { status: "cancelled" }), stage("summary", { status: "cancelled" })], conditions: [], conditions_note: "" };
    const kept = textOf(r.html(ReviewView, { r: { ...base, versions: [half] }, onChanged: noop }));
    assert.match(kept, /这一版中途停了，只留下已经写完的几段。/);
    assert.match(kept, /情绪 涨停变多。/);

    const cancelled = { ...run, done: true, outcome: "cancelled" };
    assert.equal(unsavedNote(cancelled), "10-10 18:43 开始的那次停得太早，一段都没写完，没存。");
    assert.equal(unsavedNote({ ...run, done: true, outcome: "failed", stages: [stage("sentiment", { status: "failed", error: "ValueError: AI 掉线" })] }),
      "10-10 18:43 开始的那次一段都没写成，没存：AI 掉线。");
    assert.equal(unsavedNote({ ...run, done: true, outcome: "completed", save_error: "没存上:sections 不对" }), "10-10 18:43 开始的那次写完了但没存上：sections 不对。");
    assert.equal(unsavedNote({ ...run, done: true, outcome: "completed", saved_id: "x" }), null);
    assert.equal(unsavedNote(run), null);
    const shown = textOf(r.html(ReviewView, { r: { ...base, versions: [SAVED], runs: [cancelled] }, onChanged: noop }));
    assert.match(shown, /10-10 18:43 开始的那次停得太早，一段都没写完，没存。/);
    assert.match(shown, /Claude订阅 写 · 10-10 18:46 写完/, "没存下的那次不挡住已存的版本");

    const old = textOf(r.html(ReviewBody, { v: { ...OLDER, stages: OLDER.sections, when: "x" }, r: base }));
    assert.match(old, /写的时候 2026-10-09 还没收盘，里面的数字后来可能变了/);
    assert.match(old, /数字和证据编号由程序核对/);
    // 旧版导入的:不能说「由程序核对」,改说原文照搬;导入时写进 gaps 的提示照常显示
    const imp = { ...OLDER, imported: true, ai: "旧版导入(deepseek)", gaps: ["从旧版导入:原文照搬,数字和证据编号没有按新版规则重新核对"],
      conditions: [], conditions_note: "旧版这一晚的明日验证条件已经导进「明日验证」" };
    const impText = textOf(r.html(ReviewBody, { v: { ...imp, stages: imp.sections, when: "x" }, r: base }));
    assert.match(impText, /旧版导入\(deepseek\) 写/);
    assert.match(impText, /从旧版导入：原文照搬，数字和证据编号没有按新版规则重新核对/);
    assert.match(impText, /来源：旧版 Vibe AStock 当时写的复盘，原文照搬；证据编号对照的是旧版当时的资料包，数字没有重算/);
    assert.doesNotMatch(impText, /由程序核对/);
    // 条件已经直接导进「明日验证」:只剩说明、没有可点的建议,标题不再说「AI 建议」
    assert.match(impText, /明日验证 旧版这一晚的明日验证条件已经导进「明日验证」/);
    assert.doesNotMatch(impText, /看这几个读数|加进明日验证/);
    assert.equal(clock("2026-10-09T23:05:00.000Z"), "10-10 07:05", "按北京时间");
    assert.equal(clock("不是时间"), "不是时间");
    assert.equal(clock(null), "");
  });
});

test("加进明日验证:人写过的读数不改,满 8 条不再加;一条都没加就不存", async () => {
  await withRenderer(async (r) => {
    const { mergeConditions, reviewSummary } = await r.load(FILE);
    const have = [{ metric: "broken_rate", direction: "up", reason: "我自己写的" }];
    const conds = [{ metric: "limit_up_count", direction: "up", reason: "AI" }, { metric: "broken_rate", direction: "down", reason: "AI" }];
    assert.equal(mergeConditions([], [{ metric: "limit_up_count", direction: "up", reason: "如果高于 69 只[ev-aaaaaaaaaaaa],说明延续" }]).items[0].reason,
      "如果高于 69 只，说明延续", "存进明日验证前去掉证据编号，标点按页面的写法");
    const m = mergeConditions(have, conds);
    assert.deepEqual(m.items, [{ metric: "broken_rate", direction: "up", reason: "我自己写的" }, { metric: "limit_up_count", direction: "up", reason: "AI" }]);
    assert.equal(m.text, "加了 1 条到「明日验证」；1 条的读数这晚已经写过，没改");
    const full = Array.from({ length: 7 }, (_, i) => ({ metric: `m${i}`, direction: "up", reason: "" }));
    const f = mergeConditions(full, [...conds, { metric: "deep_loss_count", direction: "down", reason: "" }]);
    assert.equal(f.items.length, 8);
    assert.equal(f.text, "加了 1 条到「明日验证」；2 条超出 8 条上限没加");
    const none = mergeConditions(have, [conds[1]]);
    assert.equal(none.items, null);
    assert.equal(none.text, "1 条的读数这晚已经写过，没改");

    assert.equal(reviewSummary(base), "2026-10-09 还没写过 AI 复盘。");
    const s = reviewSummary({ ...base, versions: [SAVED, OLDER] });
    assert.match(s, /^2026-10-09 的 AI 复盘\(10-10 18:46 写完;这一天写过 2 版,这是最新一版\):\n【情绪】涨停 69 只\[ev-aaaaaaaaaaaa\]/);
    // 🔴 选了旧版:发给 Agent 的是页面上那一版,不是最新版(2026-10-11 审计)
    const old = { ...OLDER, sections: [stage("sentiment", { text: "旧版写的:涨停 50 只。" })] };
    const picked = reviewSummary({ ...base, versions: [SAVED, old] }, "v1");
    assert.match(picked, /^2026-10-09 的 AI 复盘\(10-10 17:00 写完;这一天写过 2 版,这是用户选的较早一版,不是最新\):\n【情绪】旧版写的:涨停 50 只。$/);
    assert.equal(reviewSummary({ ...base, versions: [SAVED, old] }, "不存在"), s, "选的版本没了就回到最新");
    // 正在重写:页面上还是选的那一版,发给 Agent 的也是它;还没有版本时才是写到一半的那次
    const writing = { id: "r9", date: "2026-10-09", settled: true, ai: "x", started_at: "2026-10-10T11:00:00.000Z", finished_at: null, done: false, outcome: "running", saved_id: null, save_error: null,
      stages: [stage("sentiment", { text: "新写的一段。" }), stage("capital", { status: "running", text: "" })], gaps: [], conditions: [], conditions_note: "" };
    assert.match(reviewSummary({ ...base, versions: [SAVED, old], runs: [writing] }, "v1"), /不是最新;新的一版正在写,页面上还是这一版\):\n【情绪】旧版写的:涨停 50 只。$/);
    assert.equal(reviewSummary({ ...base, runs: [writing] }),
      "2026-10-09 的 AI 复盘正在写(10-10 19:00 开始),页面上是写到一半的这一版:\n【情绪】新写的一段。\n【资金】在写…");
    assert.match(s, /【题材】没写成\n【龙虎榜】跳过/);
    assert.match(reviewSummary({ ...base, versions: [{ ...SAVED, imported: true }] }), /^2026-10-09 的 AI 复盘\(10-10 18:46 写完;从旧版导入,原文照搬,数字没按新版规则核对\):/);
  });
});

test("数据后来补全、更新过:这一版正文上方一句话说哪些变了,能说条数就说;没变、旧版没指纹什么都不显示", async () => {
  await withRenderer(async (r) => {
    const { ReviewView, dataChangeNote, reviewSummary } = await r.load(FILE);
    const changes = [{ name: "涨停池", what: "filled", more: 3, unit: "只" }, { name: "龙虎榜", what: "updated" }];
    const t = textOf(r.html(ReviewView, { r: { ...base, versions: [{ ...SAVED, data_changes: changes }] }, onChanged: noop }));
    assert.match(t, /Claude订阅 写 · 10-10 18:46 写完 这版复盘生成后，涨停池补全了（多了 3 只），龙虎榜也更新过，可以重新生成一版。 今日定性/, "在这一版正文上方");
    for (const v of [{ ...SAVED, data_changes: [] }, SAVED]) {
      assert.doesNotMatch(textOf(r.html(ReviewView, { r: { ...base, versions: [v] }, onChanged: noop })), /生成后|重新生成/);
    }
    // 生成时没取到的、少了的、名字多的
    assert.equal(dataChangeNote([
      { name: "行业资金流（东财主力净额）", what: "appeared" }, { name: "首板名单", what: "updated", more: 3, unit: "只" },
      { name: "题材事件树", what: "updated" }, { name: "成交额前十", what: "updated", more: -1, unit: "只" },
    ], "复盘"), "这版复盘生成后，行业资金流（东财主力净额）现在取到了，首板名单（多了 3 只）、题材事件树、成交额前十（少了 1 只）也更新过，可以重新生成一版。");
    assert.equal(dataChangeNote([{ name: "龙虎榜", what: "updated" }], "复盘"), "这版复盘生成后，龙虎榜更新过，可以重新生成一版。");
    const many = ["情绪四项", "情绪周期", "盘面事实", "题材轮动", "连板天梯"].map((name) => ({ name, what: "updated" }));
    assert.equal(dataChangeNote(many, "复盘"), "这版复盘生成后，情绪四项、情绪周期、盘面事实、题材轮动 等 5 项更新过，可以重新生成一版。");
    assert.equal(dataChangeNote([], "复盘"), null);
    assert.equal(dataChangeNote(undefined, "复盘"), null);
    // 发给 Agent 的页面上下文也带上这句(页面和 Agent 看到的是同一份)
    assert.match(reviewSummary({ ...base, versions: [{ ...SAVED, data_changes: changes }] }),
      /写完\):\n这版复盘生成后，涨停池补全了（多了 3 只），龙虎榜也更新过，可以重新生成一版。\n【情绪】涨停 69 只/);
  });
});

test("还没写过:四行说清写出来有什么;休市日按钮不可点并说原因;资料没定稿时按钮旁说到了哪一步", async () => {
  await withRenderer(async (r) => {
    const { ReviewView } = await r.load(FILE);
    const { reviewTiming } = await r.load("/src/verticals/finance/shortline/reviewTiming.ts");
    const empty = r.html(ReviewView, { r: base, onChanged: noop });
    const t = textOf(empty);
    for (const x of ["情绪 今天处在情绪周期的哪一步", "主线与龙头 今天是哪条线", "资金 成交额放了还是缩了", "明日验证 下个交易日看哪几个读数", "每个数字都对过数据，点得开出处。"]) assert.ok(t.includes(x), x);
    const start = (html: string) => /<button[^>]*>(?:(?!<\/button>).)*让 AI 复盘/.exec(html)![0];
    assert.doesNotMatch(start(empty), /disabled=""/);

    const cal = { tradingDates: ["2026-12-23", "2026-12-24"], verifiedFrom: "2026-12-21", latest: "2026-12-24", phase: "post_close" };
    const at = (day: string, clock: string, kind = "daily", c: object = cal) => reviewTiming(day, kind, c, new Date(`${clock}+08:00`));
    assert.match(at("2026-12-24", "2026-12-24T15:20").note, /^涨停池 17:00 定稿，龙虎榜 18:30 公布；现在写的这一版，涨停家数可能还会变，也不含龙虎榜$/);
    assert.match(at("2026-12-24", "2026-12-24T17:30").note, /^涨停池已定稿，龙虎榜 18:30 公布；现在写的这一版不含龙虎榜$/);
    assert.deepEqual(at("2026-12-24", "2026-12-24T18:30"), { closed: null, note: null });
    assert.deepEqual(at("2026-12-23", "2026-12-24T15:20"), { closed: null, note: null }, "往日都定稿了");
    assert.doesNotMatch(at("2026-12-24", "2026-12-24T15:20", "weekly").note, /龙虎榜/, "周报不用龙虎榜");
    assert.equal(at("2026-12-24", "2026-12-24T17:30", "weekly").note, null);
    // 周六、工作日休市的今天、日历核对过的往日休市
    assert.equal(at("2026-12-26", "2026-12-26T10:00").closed, "今天休市，没有新的复盘");
    assert.equal(at("2026-12-25", "2026-12-25T10:00", "daily", { ...cal, phase: "non_trading_day" }).closed, "今天休市，没有新的复盘");
    assert.equal(at("2026-12-22", "2026-12-24T19:00").closed, "2026-12-22 休市，没有新的复盘");
    // 休市日看的是上一个交易日:照样能写,说清写的是哪天
    assert.deepEqual(at("2026-12-24", "2026-12-26T10:00"), { closed: null, note: "今天休市，写的是 12-24 的复盘" });

    const closed = r.html(ReviewView, { r: base, onChanged: noop, timing: at("2026-12-26", "2026-12-26T10:00") });
    assert.match(textOf(closed), /今天休市，没有新的复盘。/);
    assert.match(start(closed), /disabled=""/);
    assert.doesNotMatch(textOf(closed), /写出来有这些/);
    const early = r.html(ReviewView, { r: base, onChanged: noop, timing: at("2026-12-24", "2026-12-24T17:30") });
    assert.match(textOf(early), /现在写的这一版不含龙虎榜。/);
    assert.doesNotMatch(start(early), /disabled=""/, "只说明,不拦着写");
  });
});

test("没给来源的数列出是哪几处,依据对不上的说清;「回看:无」「自选:无」不占一行", async () => {
  await withRenderer(async (r) => {
    const { ReviewBody } = await r.load(FILE);
    const s = stage("summary", { text: "定性:修复\n要点:净卖 3.43 亿元。\n回看:无\n自选:无。\n存疑:无",
      audit: audit({ total: 2, bound: 0, derived: 0, loose: 2, loose_items: [{ raw: "77只", near: "炸板 77 只" }, { raw: "0.713", near: "情绪相对分 0.713", miscited: true }] }) });
    const t = textOf(r.html(ReviewBody, { v: { ...SAVED, stages: [s], when: "x" }, r: base }));
    assert.match(t, /2 个数没给来源/);
    assert.match(t, /77只 ：「炸板 77 只」/);
    assert.match(t, /0\.713 （标的那条依据里不是这个数）：「情绪相对分 0\.713」/);
    assert.doesNotMatch(t, /昨天写的验证|我的自选|存疑/);
  });
});
