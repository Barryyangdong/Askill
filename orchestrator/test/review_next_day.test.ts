/** AI 复盘、周报:第二天(下一周)不开市时,提示词里说清往后看的是哪一天;照常开市的一个字不多 */
import assert from "node:assert/strict";
import test from "node:test";

import { openDayWords } from "../src/finance/mentor_day_words.ts";
import { messageFor as reviewMessage, type Session, type StageState } from "../src/finance/shortline/review.ts";
import { messageFor as weeklyMessage } from "../src/finance/shortline/weekly_review.ts";

const stage = (id: string) => ({ id, label: id, desc: "", status: "pending", text: "", evidence_count: 0 }) as unknown as StageState;
const session = (date: string, ids: readonly string[]) => ({
  date, settled: true, stages: ids.map(stage),
  dossiers: new Map(ids.map((id) => [id, { text: "- 涨停 69 只[ev-28234f771d6d]", count: 1, values: [], scaled: [], lines: new Map(), gaps: [] }])),
}) as unknown as Session;
const REVIEW = ["cycle", "mainline", "leader", "capital", "summary"], WEEKLY = ["trend", "themes", "verify", "summary"];

test("周五、节前写的复盘:每一段都说清第二天不开市、往后看的是哪天;第二天开市的一个字不多", () => {
  const say = (date: string, id: string) => reviewMessage(session(date, REVIEW), stage(id));
  const NOTE = /第二天不开市,往后看的是(下周一|下个交易日):要说接下来看什么,写「\1」,不写「明天」。/;
  for (const id of REVIEW) {
    for (const [date, word] of [["2026-12-25", "下周一"], ["2026-12-31", "下周一"], ["2027-02-04", "下个交易日"]] as const) assert.equal(NOTE.exec(say(date, id))?.[1], word, `${date} ${id}`);
    // 平日那篇没有这一句,其余逐字一样:固定的那一大段才能一直命中缓存
    assert.equal(say("2026-12-31", id).replace(NOTE, "").replaceAll("2026-12-31", "2026-12-30"), say("2026-12-30", id));
  }
});

test("稿子里照习惯写的「明天」换成下一次开市的那天;第二天开市的、不是在说日子的不动", () => {
  const said = "如果明天涨停继续增加,说明天梯补上了,见明日验证;明早竞价看承接,明日看炸板率。";
  assert.equal(openDayWords(said, "下周一"), "如果下周一涨停继续增加,说明天梯补上了,见明日验证;下周一早上竞价看承接,下周一看炸板率。");
  assert.equal(openDayWords(said, "明天"), said);
  const off = ["明天不开市", "明天就是元旦", "明日起休市三天", "明天（1月1日）全天休市", "明天周五元旦休市", "明天A股不交易"].join(",");
  assert.equal(openDayWords(off, "下周一"), off, "说的就是不开市那天的不换");
  assert.equal(openDayWords("明天竞价看元旦消费,明天不开板就算过", "下周一"), "下周一竞价看元旦消费,下周一不开板就算过");
});

test("下一周整周休市(春节)时,周报往后看的写节后第一周;只休几天的照旧写下周", () => {
  const say = (ws: string, id: string) => weeklyMessage({ ws, days: [ws], lastWeek: [], closed: [] })(session(ws, WEEKLY), stage(id));
  for (const id of WEEKLY) {
    assert.match(say("2027-02-01", id), /下周整周休市,往后看的是节后第一周:/);
    for (const ws of ["2026-12-21", "2026-12-28", "2026-09-28"]) assert.doesNotMatch(say(ws, id), /整周休市/, `${ws} ${id}`);
  }
});
