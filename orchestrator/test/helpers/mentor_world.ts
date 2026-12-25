// 游资二代测试共用的夹具：临时目录、假盘面、假日 K、能过校验的手记和看票稿。不起真模型、不联网。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type test from "node:test";
import { fileURLToPath } from "node:url";
import type { DailyBar } from "../../src/finance/contract/stock.ts";
import type { JournalEntry } from "../../src/finance/mentor_journal.ts";
import { stockSteps, type MentorPersona } from "../../src/finance/mentor_persona.ts";
import type { StockFactsDeps } from "../../src/finance/mentor_stock_facts.ts";
import type { readMentorViewFrames, ViewFrame } from "../../src/finance/mentor_view_frames.ts";
import type { lightChatTurn } from "../../src/light_chat.ts";

export const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
export const llm = { provider: "codex", model: "demo" };

/** 一个临时数据目录 */
export function userCtx(t: test.TestContext) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mentor-world-user-"));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  return { repoRoot, dataRoot, node: process.execPath, python: "python" };
}

export const closeFrame = (date: string): ViewFrame => ({
  id: date + "-close-0000000000000000", date, slot: "收盘", asOf: date + "T15:30:00+08:00", kind: "close", candidates: [], gaps: [],
  facts: [{ id: "limit_up_count", label: "市场涨停", text: "市场涨停 226家。", source: "收盘情绪" },
    { id: "broken_rate", label: "收盘炸板率", text: "收盘炸板率 13.1%。", source: "收盘情绪" }],
});
export const intradayFrame = (date: string, hm = "10:00"): ViewFrame => ({
  ...closeFrame(date), id: `${date}-intraday-${hm.replace(":", "")}000000000000`, kind: "intraday", slot: hm, asOf: `${date}T${hm}:30+08:00`,
});
export const frames = (list: ViewFrame[]): typeof readMentorViewFrames => async (_ctx, request) => {
  const day = list.filter(f => !request.date || f.date === request.date);
  const selected = request.frameId ? day.find(f => f.id === request.frameId) ?? null : day.at(-1) ?? null;
  return { date: request.date ?? selected?.date ?? "", available: [], frames: selected ? day.slice(0, day.indexOf(selected) + 1) : [], selected, gaps: [] };
};

/** 能过校验、口气干净的手记 */
export const journalDraft = (persona: MentorPersona, extra: Record<string, unknown> = {}) => ({
  line: "高标还封得住，这个盘我还敢看。",
  stageId: persona.cycle.stages[0]!.id, stageWhy: "涨停 226 家，高标还在。", core: "最高的那只还封着，是眼下的核心。",
  modes: persona.modes.map(m => ({ modeId: m.id, fit: "差一步", have: ["有高标"], lack: ["明天竞价要有量"] })),
  watch: [],
  plan: { better: "高标继续封死，就按打板那一套来。", asExpected: "高标震荡，只看不动。", worse: "高标补跌，等着。" },
  avoid: "后排跟风的板不碰。",
  journal: "今天涨停 226 家，炸板率只有 13.1%，说明封得住。连着好几天有涨停的方向才值得看。高标封得死就跟，封不死就走，别的不用多想。",
  ...extra,
});

/** 能过校验、口气干净的看票稿：只判看票本身的那几步（看大盘、看自己仓位的步骤不在看票里判） */
export const stockDraft = (persona: MentorPersona) => ({
  line: "位置不低了，先看承接再说。", role: "跟风的后排",
  eyes: stockSteps(persona).slice(0, 2).map(o => ({ step: o.step, see: "最近几天一直在收涨。", say: "走得顺，但没人带队。", ok: "存疑" })),
  modes: [{ modeId: persona.modes[0]!.id, fit: "差一步", why: "还缺一个确认的信号。" }],
  want: "明天开盘有人接，量能跟得上，我才认。",
  drop: "开盘没人接、往下走，就不看了。",
  talk: "这票我看着走得挺顺，可顺不等于有人带。我更想看到的是明天开盘那一下有没有人接、量能能不能跟上。接得住，我再多看两眼；接不住，往下一走，那就不是我要的东西，后面也不用再盯。",
});

export const reply = (body: unknown): typeof lightChatTurn => async () => ({ reply: JSON.stringify(body), redacted: 0, duration_ms: 1, session: "unit" });

/** 30 根工作日日 K，最后一根落在 last */
export function bars(last: string, n = 30): DailyBar[] {
  const out: DailyBar[] = [];
  for (let t = Date.parse(last + "T00:00:00Z"); out.length < n; t -= 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    out.unshift({ date: d.toISOString().slice(0, 10), open: 0, high: 0, low: 0, close: 0, volume: 1000 });
  }
  return out.map((b, i) => { const c = 10 + i * 0.1; return { ...b, open: c - 0.05, high: c + 0.1, low: c - 0.1, close: Number(c.toFixed(2)) }; });
}

/** 只给日 K，其余各路一律取不到（记进缺口） */
export function stockDeps(last: string, now?: Date): StockFactsDeps {
  const none = async () => { throw new Error("测试不取"); };
  return {
    daily: async (_ctx, q) => ({ symbol: q.symbol!, bars: bars(last), source: "测试", gaps: [], fetched_at: null }),
    minute: none, dossier: none, themes: none, fetch: none, readFrames: none, ...(now ? { now } : {}),
  };
}

/** 一篇已经写好的手记（直接放进 mentor-public 用） */
export function journalEntry(persona: MentorPersona, date: string, over: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: `${persona.id}-${date}`, mentorId: persona.id, date, slot: "收盘", asOf: date + "T07:30:00.000Z", frameId: date + "-close-0000000000000000",
    generatedAt: date + "T09:00:00.000Z", reading: journalDraft(persona) as unknown as JournalEntry["reading"], unverified: [], gaps: [], edition: persona.edition,
    ...over,
  };
}
