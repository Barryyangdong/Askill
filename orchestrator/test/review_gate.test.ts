// AI 复盘、周报在全站红线之外自己多守的两条句式(短线圈的建议说法),和「止损盘」这类讲抛压的名词的放行。
// 只管这两种稿:全站共用的那张表不因为它们变。
import test from "node:test";
import assert from "node:assert/strict";
import { complianceGate } from "../src/gate.ts";
import { gateText, maskMarketNouns, reviewLineOk } from "../src/finance/shortline/review_gate.ts";

import "../src/finance/register.ts";   // 测试文件也是入口:插件要先注册

const ADVICE = ["适合轻仓试错", "明天可以打板", "可以轻仓打板", "建议小仓位试错", "明天低吸龙头", "下个交易日直接上车", "分歧后不妨打板", "值得低吸"];
const FACTS = ["今天打板资金亏钱", "昨天打板的票今天平均跌 3%", "明天看打板资金的反馈", "可以看到打板成功率回落", "低吸情绪回暖", "试错成本上升",
  "明天打板资金若继续亏钱,说明退潮未止", "下周不打板"];

test("短线圈的建议说法(试错 / 打板 / 低吸 / 上车)带建议口吻或将来时点才拦;讲现象的照常放行", () => {
  for (const t of ADVICE) assert.equal(reviewLineOk(t), false, t);
  for (const t of FACTS) assert.equal(reviewLineOk(t), true, t);
});

test("这两条只管复盘和周报:全站共用的红线对这些说法的判断不变", () => {
  for (const t of ["适合轻仓试错", "明天可以打板", "值得低吸"]) assert.equal(complianceGate(t).ok, true, `${t} 全站那张表原来就不拦`);
  assert.equal(complianceGate("高位股止损盘涌出").ok, false, "没经过放行这一步的调用方行为不变");
});

test("「止损盘」「抄底盘」是讲抛压的名词:先换成中性词再过红线;带动作的照常拦;长度不变", () => {
  for (const t of ["高位股止损盘涌出", "尾盘抄底盘不足", "止盈盘集中在早盘兑现"]) {
    assert.equal(maskMarketNouns(t).length, t.length);
    assert.equal(reviewLineOk(t), true, t);
  }
  for (const t of ["跌破 5 日线止损", "设好止损盘", "可以抄底"]) assert.equal(reviewLineOk(t), false, t);
});

test("一段稿子按行过:命中的行换成一句说明、不回显原话;没命中的行原样留着(「止损盘」对回原文)", () => {
  const draft = ["情绪:高位股止损盘涌出,炸板率 27.1% [ev-1]", "明天可以打板", "主线:人形机器人 19 家涨停 [ev-2]", "建议建仓并设目标价"].join("\n");
  const out = gateText(draft);
  const lines = out.text.split("\n");
  assert.equal(out.redacted, 2);
  assert.equal(lines[0], "情绪:高位股止损盘涌出,炸板率 27.1% [ev-1]");
  assert.equal(lines[2], "主线:人形机器人 19 家涨停 [ev-2]");
  assert.equal(lines[1], lines[3], "两条红线删行后的说明是同一句");
  assert.doesNotMatch(out.text, /打板|建仓|目标价/);
  assert.deepEqual(gateText("情绪:涨停 62 家 [ev-1]"), { text: "情绪:涨停 62 家 [ev-1]", redacted: 0 });
});
