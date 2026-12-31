import assert from "node:assert/strict";
import test from "node:test";
import { stillFresh } from "../src/finance/mentor_shared.ts";

const at = (bj: string) => new Date(bj + "+08:00");
const close = (date: string, written: string) => ({ date, slot: "收盘", generatedAt: at(written).toISOString() });

test("收盘后写的：到下一个工作日 09:25 前都算新，09:25 起不算", () => {
  // 2026-12-15 周二
  const e = close("2026-12-15", "2026-12-15T17:20:00");
  assert.equal(stillFresh(e, at("2026-12-15T23:59:00")), true);
  assert.equal(stillFresh(e, at("2026-12-16T09:24:00")), true);
  assert.equal(stillFresh(e, at("2026-12-16T09:25:00")), false);
  assert.equal(stillFresh(e, at("2026-12-16T15:30:00")), false);
  assert.equal(stillFresh(e, at("2026-12-17T08:00:00")), false, "隔了一个工作日早就不新了");
});

test("周五收盘后写的：周六、周日、周一早上 09:25 前都算新", () => {
  const e = close("2026-12-18", "2026-12-18T17:15:00");
  for (const now of ["2026-12-18T22:00:00", "2026-12-19T12:00:00", "2026-12-20T20:00:00", "2026-12-21T09:00:00"]) assert.equal(stillFresh(e, at(now)), true, now);
  assert.equal(stillFresh(e, at("2026-12-21T09:30:00")), false);
});

test("节前收盘写的：工作日休市那天（元旦是周五）整天都算新，到节后头一个交易日 09:25 才不算", () => {
  const e = close("2026-12-31", "2026-12-31T17:20:00");
  for (const now of ["2027-01-01T09:30:00", "2027-01-01T15:00:00", "2027-01-03T20:00:00", "2027-01-04T09:24:00"]) assert.equal(stillFresh(e, at(now)), true, now);
  assert.equal(stillFresh(e, at("2027-01-04T09:25:00")), false);
  // 放假当天重写的那份（写的还是节前收盘）也一样，不会每隔 15 分钟再写一遍
  assert.equal(stillFresh(close("2026-12-31", "2027-01-01T09:40:00"), at("2027-01-01T11:00:00")), true);
});

test("盘中写的：15 分钟内算新，过了就不算；「收盘」开头的槽位才按收盘算", () => {
  const e = { date: "2026-12-16", slot: "盘中 10:00", generatedAt: at("2026-12-16T10:00:00").toISOString() };
  assert.equal(stillFresh(e, at("2026-12-16T10:14:59")), true);
  assert.equal(stillFresh(e, at("2026-12-16T10:15:01")), false);
  assert.equal(stillFresh({ ...e, slot: "10:00" }, at("2026-12-16T10:20:00")), false);
  // 当天 14:59 写的盘中稿，晚上也不算新
  assert.equal(stillFresh({ ...e, generatedAt: at("2026-12-16T14:59:00").toISOString() }, at("2026-12-16T20:00:00")), false);
});

test("写成时刻在将来或无法解析：一律不算新", () => {
  assert.equal(stillFresh(close("2026-12-16", "2026-12-16T17:00:00"), at("2026-12-16T16:00:00")), false);
  assert.equal(stillFresh({ date: "2026-12-16", slot: "收盘", generatedAt: "不是时间" }, at("2026-12-16T18:00:00")), false);
});
