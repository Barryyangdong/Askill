// 数据源报警线:用网站版 2026-12-17 ~ 12-23 五个交易日盘中的真实次数回放(该报的报、没坏的不报),加上「还在过线 / 已恢复」的判断。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { settledHour, sourceAlarms } from "../src/finance/source_alarm.ts";
import { sourceAlarmsToday } from "../src/finance/source_overview.ts";
import { recordSourceHour, type SourceHourRow } from "../src/source_health.ts";
import { rememberCalendar, resetCalendarCache } from "../src/finance/shortline/calendar_cache.ts";

const DAY = "2026-12-18";
const row = (h: number, source: string, iface: string, ok: number, broken = 0, incomplete = 0, day = DAY): SourceHourRow =>
  ({ hour: `${day} ${String(h).padStart(2, "0")}`, source, iface, ok, broken, incomplete, not_available: 0, bad_params: 0 });
const label = (s: string, i: string) => (i ? `${s}·${i}` : s);
const run = (rows: SourceHourRow[], hm = "24:00") => sourceAlarms(rows, DAY, hm, label);
const brief = (rows: SourceHourRow[], hm?: string) => run(rows, hm).map((a) => [a.kind, a.source, a.iface, a.since, a.hour, a.active]);

test("真断过的小时报:东财 12-17 / 12-18 的 09 点(32%、36%)、涨停池两家同时取不到的 12-18 09 点", () => {
  assert.deepEqual(brief([row(9, "eastmoney", "", 38, 24, 12)]), [["broken", "eastmoney", "", "09", "09", false]]);
  assert.deepEqual(brief([row(9, "eastmoney", "", 43, 26, 4)]), [["broken", "eastmoney", "", "09", "09", false]]);
  assert.deepEqual(brief([row(9, "eastmoney+ths+calc", "", 19, 29)]), [["broken", "eastmoney+ths+calc", "", "09", "09", false]]);
  assert.equal(run([row(9, "eastmoney", "", 43, 26, 4)])[0]!.text, "eastmoney：09 点坏了 26 次，占 36%（报警线 10%）");
});

test("没断的日子里最高的那几个小时不报", () => {
  assert.deepEqual(brief([
    row(9, "eastmoney", "", 42, 13), row(10, "eastmoney", "", 74, 15, 1),   // 24%、17%(不到 20 次)
    row(9, "tencent", "", 4312, 0, 544), row(11, "eastmoney+calc", "", 120, 8),  // 11%、6%
    row(12, "sina", "", 6, 1), row(9, "prediction-markets(kalshi+polymarket)", "", 0, 7),
    row(9, "em_push2", "kline", 0, 13), row(10, "em_push2", "kline", 0, 13),    // 候补自己坏了
    row(9, "em_push2ex", "limit_pools", 577, 2), row(9, "ths", "limit_pools", 11, 2),
  ]), []);
});

test("09 点和别的小时同一条线(原来东财 09 点单独定 30%:那时候把只当候补、连不上的那一路也算了进来)", () => {
  assert.deepEqual(brief([row(9, "eastmoney", "", 80, 20)]), [["broken", "eastmoney", "", "09", "09", false]]);
  assert.deepEqual(brief([row(10, "eastmoney", "", 80, 20)]), [["broken", "eastmoney", "", "10", "10", false]]);
});

test("取得少的来源:至少坏 5 次、占一半以上才报", () => {
  assert.deepEqual(brief([row(9, "baostock", "", 5, 4)]), []);
  assert.deepEqual(brief([row(9, "baostock", "", 6, 5)]), []);
  assert.deepEqual(brief([row(9, "baostock", "", 5, 5)]), [["broken", "baostock", "", "09", "09", false]]);
});

test("正常回了话、只是还没写的也算取过(2026-12-29 早上 90 次里 75 次在等同花顺写原因,偶尔超时不报);一直连不上的照报", () => {
  const waiting = (ok: number, broken: number, incomplete: number, not_available: number) => brief([{ ...row(9, "eastmoney+ths+calc", "", ok, broken, incomplete), not_available }]);
  assert.deepEqual(waiting(1, 5, 9, 75), []);
  assert.deepEqual(waiting(1, 0, 40, 6), [["incomplete", "eastmoney+ths+calc", "", "09", "09", false]]);
  assert.deepEqual(waiting(19, 29, 35, 50), [["broken", "eastmoney+ths+calc", "", "09", "09", false]], "12-18 那天涨停池真断过");
});

test("这个小时还没过半:次数少的先不看(12-24、12-25、12-28 每天 09:27 都报过一条「6 次里 5 次」),坏得多的照报", () => {
  const few = [row(9, "eastmoney+ths+calc", "", 1, 0, 5)], many = [row(9, "eastmoney+ths+calc", "", 1, 0, 28)];
  assert.deepEqual(brief(few, "09:27"), []);
  assert.deepEqual(brief(few, "09:40"), [["incomplete", "eastmoney+ths+calc", "", "09", "09", true]]);
  assert.deepEqual(brief(many, "09:34"), [["incomplete", "eastmoney+ths+calc", "", "09", "09", true]]);
  assert.deepEqual([settledHour(10, "10:29"), settledHour(10, "10:30"), settledHour(10, "11:01"), settledHour(14, "24:00")], [false, true, true, true]);
});

test("主用断了几回:一小时 4 回就报;连着两个小时都断过又都用了候补也报;只断一小时、没候补顶上的一次不报", () => {
  assert.deepEqual(brief([row(9, "em_push2ex", "limit_pools", 85, 3)]), []);
  assert.deepEqual(brief([row(10, "em_push2ex", "limit_pools", 400, 4)]), [["cooldown", "em_push2ex", "limit_pools", "10", "10", false]]);
  assert.equal(run([row(10, "em_push2ex", "limit_pools", 400, 4)])[0]!.text, "em_push2ex·limit_pools：10 点主用断了 4 回，断的时候用候补顶着（报警线一小时 4 回）");
  const two = [row(10, "em_push2ex", "limit_pools", 400, 1), row(10, "ths", "limit_pools", 4), row(11, "em_push2ex", "limit_pools", 400, 1), row(11, "ths", "limit_pools", 4)];
  assert.deepEqual(brief(two), [["cooldown", "em_push2ex", "limit_pools", "11", "11", false]]);
  assert.match(run(two)[0]!.text, /连着 2 个小时都用过候补/);
  assert.deepEqual(brief(two.slice(0, 3)), []);
});

test("还在过线 / 已恢复:这个小时过线是;上个小时过线、这个小时取得还少先当没恢复;这个小时好了、收盘后、还没到的小时都不是", () => {
  const nine = row(9, "eastmoney", "", 43, 26, 4);
  assert.equal(run([nine], "09:50")[0]!.active, true);
  assert.equal(run([nine, row(10, "eastmoney", "", 3)], "10:02")[0]!.active, true);
  assert.equal(run([nine, row(10, "eastmoney", "", 30)], "10:20")[0]!.active, false);
  assert.equal(run([nine], "11:10")[0]!.active, false);
  assert.deepEqual(brief([row(13, "tencent", "", 10, 90), row(14, "tencent", "", 10, 90)], "14:30"), [["broken", "tencent", "", "13", "14", true]]);
  assert.equal(run([row(14, "tencent", "", 10, 90)], "15:00")[0]!.active, false);
  assert.deepEqual(brief([row(15, "tencent", "", 10, 90), row(8, "tencent", "", 10, 90)]), [], "盘外的小时不看");
  assert.deepEqual(brief([row(10, "tencent", "", 10, 90, 0, "2026-12-17")]), [], "别的日子不看");
});

test("从库里读今天的:工作日照看,周末和日历写明休市的不看", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-source-alarm-"));
  const at = (s: string) => new Date(`${s}+08:00`);
  try {
    for (const d of ["2026-12-18", "2026-12-19"]) for (let i = 0; i < 25; i++) recordSourceHour(root, "tencent", "", "broken", at(`${d}T10:05:00`));
    assert.deepEqual(sourceAlarmsToday(root, at("2026-12-18T10:30:00")).map((a) => a.text), ["腾讯：10 点坏了 25 次，占 100%（报警线 10%）"]);
    assert.deepEqual(sourceAlarmsToday(root, at("2026-12-19T10:30:00")), []);
    rememberCalendar(root, "2026-12-18", { is_today_trading_day: false, last_trading_day: "2026-12-17", previous_trading_day: "2026-12-17", session_phase: "non_trading_day" }, []);
    assert.deepEqual(sourceAlarmsToday(root, at("2026-12-18T10:30:00")), []);
  } finally { resetCalendarCache(); fs.rmSync(root, { recursive: true, force: true }); }
});
