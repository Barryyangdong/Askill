// 游资页测试共用的假数据：大厅、房间、看票、看盘。人物、代码、价格都是编的，不对应真实的人和行情。
export const card = (glyph: string, hue: number, over: Record<string, unknown> = {}) => ({
  tier: "hot", glyph, hue, signature: "board", tagline: glyph + "的一句话打法", tags: [glyph + "标签一", glyph + "标签二"], status: "这两年还在场上",
  claims: [{ text: "自述做过某年冠军", by: "自述" }], seats: [], ...over,
});

export const today = (over: Record<string, unknown> = {}) => ({
  date: "2026-12-16", slot: "收盘", generatedAt: "2026-12-16T08:00:00.000Z", attitude: "等信号", lean: 0.5,
  stageId: "s2", stageName: "主升", line: "高标还在，等分歧转一致。", watch: [{ stock: "样本甲", code: "600001" }], ...over,
});

export const mentor = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, card: card(name.slice(0, 1), 20), basis: { quotes: 300, from: "2019-01-02", to: "2025-06-30" },
  steps: ["先看情绪", "再看位置", "最后看量"], modes: 3, cases: 12, today: null, said: [name + "公开说过的一句话"], recent: null, ...over,
});

export const take = (id: string, mentorId: string, appetite: string, line: string, over: Record<string, unknown> = {}) => ({
  id, mentorId, symbol: "600001", name: "样本甲", date: "2026-12-16", slot: "收盘", generatedAt: "2026-12-16T08:30:00.000Z", appetite, line, ...over,
});

export const hall = (over: Record<string, unknown> = {}) => ({ date: "2026-12-16", mentors: [], table: [], ...over });

const bars = Array.from({ length: 6 }, (_, i) => ({
  date: `2026-12-${String(9 + i).padStart(2, "0")}`, open: 10 + i * 0.2, high: 10.6 + i * 0.2, low: 9.8 + i * 0.2, close: 10.3 + i * 0.2, volume: 1000 + i * 100,
}));

export const stockTake = (mentorId: string, over: Record<string, unknown> = {}, takeOver: Record<string, unknown> = {}) => ({
  id: "take-" + mentorId, mentorId, symbol: "600001", name: "样本甲", date: "2026-12-16", slot: "收盘", generatedAt: "2026-12-16T08:30:00.000Z", appetite: "再看看",
  take: {
    line: "位置太高，我不追。", role: "高位的跟风",
    eyes: [
      { step: "先看情绪", see: "涨停 80 家", say: "情绪还行。", ok: "过关" },
      { step: "再看位置", see: "已经 5 板", say: "高了。", ok: "存疑" },
      { step: "最后看量", see: "缩量一字", say: "买不进。", ok: "不过" },
    ],
    marks: [{ date: "2026-12-12", note: "首板放量" }],
    modes: [{ modeId: "m1", fit: "差一步", why: "缺换手。" }],
    want: "明天换手板回封。", drop: "开盘直接低开 5 个点。", talk: "这票我看了，节奏走完了。", ...takeOver,
  },
  unverified: [], gaps: [], bars, ...over,
});

export const persona = (over: Record<string, unknown> = {}) => ({
  id: "m-a", name: "甲先生", edition: "persona-3", basis: { quotes: 420, from: "2018-03-01", to: "2025-11-30" },
  portrait: "做龙头接力出身。", card: card("甲", 200, { signature: "relay" }),
  cycle: { note: "看高标和亏钱效应。", stages: [
    { id: "s1", name: "冰点", signs: ["跌停多"], stance: "空仓等。", position: "一成以内", refs: [1] },
    { id: "s2", name: "主升", signs: ["高标连板"], stance: "只做最高标。", position: "可以重仓", refs: [2] },
  ] },
  modes: [
    { id: "m1", title: "龙头接力（二板以上）", stages: ["s2"], setup: "主线明确。", pick: "最高标。", entry: "分歧转一致。", exit: "断板走。", size: "半仓。", invalid: "主线退潮。", mistakes: [], cases: [], refs: [3] },
    { id: "m2", title: "冰点低吸", stages: ["s1"], setup: "连续冰点。", pick: "超跌龙头。", entry: "恐慌盘出来。", exit: "反弹即走。", size: "一成。", invalid: "继续杀跌。", mistakes: [], cases: [], refs: [4] },
  ],
  principles: [{ text: "只做主线。", refs: [5] }], taboos: [{ text: "不碰后排。", refs: [6] }], evolution: [], gaps: [],
  look: { order: [{ step: "先看情绪", ask: "今天赚钱效应怎样？", pass: "涨停多", kill: "跌停多" }, { step: "再看位置", ask: "第几板？", pass: "二三板", kill: "太高" }], loves: ["换手板"], hates: ["一字板"] },
  now: [], voice: { traits: ["话少"], lines: [] }, ...over,
});

export const reading = (over: Record<string, unknown> = {}) => ({
  line: "今天这盘，高标还在。", stageId: "s2", stageWhy: "涨停 80 家，最高 6 板。", core: "高标没倒。",
  modes: [
    { modeId: "m1", fit: "差一步", have: ["有 6 板高标。"], lack: ["明天要换手，", "主线要扩散。"] },
    { modeId: "m2", fit: "不适用", have: [], lack: ["不是冰点"] },
  ],
  watch: [
    { stock: "样本甲", modeId: "m1", why: "6 板，最高标。", need: "换手回封。", drop: "低开 5 个点。" },
    { stock: "样本乙", modeId: "m1", why: "跟风。", need: "放量。", drop: "破位。" },
  ],
  plan: { better: "比预期强：高标继续封死就跟。", asExpected: "高标震荡，只看不动。", worse: "高标补跌，空仓。" },
  avoid: "后排跟风不碰。", journal: "先说结论。今天涨停 80 家。最高 6 板还在。", review: "昨天说等分歧，今天等到了。", ...over,
});

export const journalEntry = (over: Record<string, unknown> = {}) => ({
  id: "e1", mentorId: "m-a", date: "2026-12-16", slot: "收盘", asOf: "2026-12-16T07:30:00.000Z", frameId: "f1", generatedAt: "2026-12-16T08:00:00.000Z",
  reading: reading(), unverified: [], gaps: [], edition: "persona-3", watchCodes: { 样本甲: "600001" }, ...over,
});

export const room = (over: Record<string, unknown> = {}) => ({
  persona: persona(), refCount: 12, sources: null, today: today({ attitude: "可出手" }), dates: ["2026-12-16", "2026-12-15"], entry: null, versions: 0, ...over,
});
