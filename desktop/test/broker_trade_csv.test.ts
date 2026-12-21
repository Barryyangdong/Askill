import assert from "node:assert/strict";
import test from "node:test";
import { parseTradeCsv, TRADE_CSV_TEMPLATE } from "../src/verticals/finance/lib/tradeCsv.ts";

const head = "成交日期,证券代码,买卖方向,成交数量,成交价格";
const buy = "2025-09-03,000001,证券买入,100,10";
const sell = "2025-09-04,000001,股票卖出,-100,11";
const parse = (s: string) => {
  const result = parseTradeCsv(s);
  assert.ok(result.ok, result.ok ? "" : result.error);
  return result;
};
const reject = (s: string, reason: RegExp) => {
  const result = parseTradeCsv(s);
  assert.ok(!result.ok);
  assert.match(result.error, reason);
};

test("历史成交表：从说明行后找制表符表头，忽略汇总与账号，成交编号仅供本次核对", () => {
  const p = parse([
    "历史成交查询,仅作演示", "资金账号：TEST_ONLY", "",
    "交易日期\t证券代码\t买卖方向\t成交股数（股）\t成交均价(元/股)\t成交编号\t股东代码\t成交时间",
    '20250904\t="000001"\t股票卖出\t-100\t11\tDUMMY-ID\tTEST-SH\t10:20:30.400',
    "20250903\t'000001\tB\t100\t10\tDUMMY-ID\tTEST-SZ\t093010",
    "合计：2笔\t\t\t200",
  ].join("\r\n"));
  assert.equal(p.source, "broker");
  assert.equal(p.delimiter, "\t");
  assert.equal(p.accountHint, "TEST_ONLY");
  assert.deepEqual(p.rows.map(r => r.line), [5, 6]);
  assert.deepEqual(p.rows.map(r => r.record), [
    { type: "sell", date: "2025-09-04", symbol: "000001", shares: 100, price: 11 },
    { type: "buy", date: "2025-09-03", symbol: "000001", shares: 100, price: 10 },
  ]);
  assert.match(String(p.warnings), /负数量/);
  assert.doesNotMatch(String(p.warnings), /TEST|000001|100|DUMMY|编号/);
});

test("分项费用只加一次，零费用与缺省不同，合计列优先", () => {
  const rows = parse([
    head + ",佣金,印花税,过户费,其他费用,费用合计",
    buy + ",5,0,0.1,0.2,",
    sell + ",5,1.1,0.1,0.2,6.4",
    buy + ",,,,,",
    buy + ",0,0,0,0,0",
    sell + ",5,1.1,0.1,,1",
  ].join("\n"));
  assert.deepEqual(rows.rows.slice(0, 4).map(r => r.record?.fee), [5.3, 6.4, undefined, 0]);
  assert.match(rows.rows[4]!.error!, /费用合计/);
  assert.match(String(rows.warnings), /不再累加/);
  const p = parse([head + ",手续费,印花税,过户费", sell + ",5,0.55,0.01"].join("\n"));
  assert.equal(p.rows[0]!.record?.fee, 5.56);
});

test("未知费用、重复费用、非法值和重叠规费不静默遗漏或相加", () => {
  reject([head + ",手续费,佣金", buy + ",5,5"].join("\n"), /费用/);
  for (const [headers, parts] of [
    ["佣金,未名税", "1,3"], ["佣金,过户费", "1,不是金额"], ["佣金,过户费", "1,-1"],
    ["佣金,规费", "1,0.2"], ["规费,经手费", "0.2,0.1"],
  ]) {
    const p = parse([head + "," + headers, buy + "," + parts].join("\n"));
    assert.equal(p.rows[0]!.record, null);
    assert.match(p.rows[0]!.error!, /费用|税费|规费/);
  }
  const p = parse([head + ",总费用,未名费", buy + ",5,2"].join("\n"));
  assert.equal(p.rows[0]!.record?.fee, 5);
  assert.match(String(p.warnings), /核对总额/);
});

test("只给明确卖出方向且有成交量价的行转正，买入、普通表和短代码继续报错", () => {
  const p = parse([head + ",业务名称", sell + ",卖出", sell + ",买入", sell + ",撤单", sell.replace("股票卖出", "买入") + ",",
    sell.replace("000001", '="1"') + ",", sell.replace("股票卖出", "卖出（已撤）") + ","].join("\n"));
  assert.equal(p.rows[0]!.record?.shares, 100);
  for (const row of p.rows.slice(1)) assert.equal(row.record, null);
  assert.match(p.rows[1]!.error!, /方向/);
  assert.match(p.rows[3]!.error!, /数量要大于/);
  assert.match(p.rows[4]!.error!, /写满 6 位/);
  const ordinary = parse("日期,代码,类型,数量,价格\n" + sell);
  assert.equal(ordinary.rows[0]!.record, null);
  assert.equal(ordinary.source, undefined);
  assert.equal(parse(TRADE_CSV_TEMPLATE).warnings, undefined);
});

test("委托单和已撤记录不可当作成交，错位列与重复表头不入账", () => {
  reject(["历史委托", head, buy].join("\n"), /委托/);
  reject([head + ",委托状态,委托数量", buy + ",未成交,100"].join("\n"), /委托/);
  reject([head, buy, head, sell].join("\n"), /多组表头/);
  const p = parse([head + ",状态", buy + ",已撤", buy + ",已成", buy + ",已成,多余"].join("\n"));
  assert.deepEqual(p.rows.map(r => Boolean(r.record)), [false, true, false]);
  reject([head + ",备注", buy + ',"引号没结束', sell].join("\n"), /未闭合/);
  const shifted = parse([head, buy.replace(",100,", ',"12,5",'), buy.replace(",100,", ',"1,000",')].join("\n"));
  assert.equal(shifted.rows[0]!.record, null);
  assert.equal(shifted.rows[1]!.record?.shares, 1000);
});

test("同日按时间排列并保留行号，重复成交编号提示核对，不会自动删除分笔", () => {
  const p = parse([head + ",成交时间,成交编号",
    buy + ",10:00:00.201,E101", buy + ",10:00:00.100,E101", buy + ",93000,E102",
  ].join("\n"));
  assert.deepEqual(p.rows.map(r => r.line), [4, 3, 2]);
  assert.match(String(p.warnings), /成交编号/);
  assert.doesNotMatch(String(p.warnings), /E101/);
  const incomplete = parse([head + ",成交时间", buy + ",10:00:00", buy + ",", buy + ",9:31:00"].join("\n"));
  assert.deepEqual(incomplete.rows.map(r => r.line), [2, 3, 4]);
  assert.match(String(incomplete.warnings), /缺少完整时间/);
});

test("同一文件不同资金账号或客户号需分开，账号只用于浏览器比对，不入流水", () => {
  for (const title of ["资金账号", "资金帐号", "资金账户", "客户号"]) {
    reject([head + "," + title, buy + ",TEST_A", sell + ",TEST_B"].join("\n"), /分开/);
  }
  const p = parse([head + ",资金帐号,股东代码", buy + ",TEST_A,TEST_B", sell + ",TEST_A,TEST_C"].join("\n"));
  assert.equal(p.accountHint, "TEST_A");
  assert.doesNotMatch(JSON.stringify([p.rows, p.warnings]), /TEST_/);
  assert.equal(parse([head + ",股东代码", buy + ",TEST_B"].join("\n")).accountHint, undefined);
});

test("成交时间包含日期时可单列导入，未知手数单位和公式不会被当作股份或代码", () => {
  const p = parse([
    "成交时间,股票代码,操作,成交量,成交单价",
    "20250903 10:00:00,600000.SH,普通卖出,-100,10",
    "20250903 09:31:00,sh600000,普通买入,100,9",
    '20250903 09:32:00,="000001"+1,买入,100,9',
  ].join("\n"));
  assert.deepEqual(p.rows.map(r => r.record?.type), ["buy", "sell", undefined]);
  assert.equal(parse([head.replace("数量", "数量(手)"), buy].join("\n")).rows[0]!.record, null);
});

test("同价同量的成交仅在编号及明细也相同时标为疑似重复，标记不入流水", () => {
  const p = parse([head + ",成交时间,成交编号",
    buy + ",10:00:00,E1", buy + ",10:00:00,E1", buy + ",10:00:00,E2", buy + ",10:00:01,E1",
  ].join("\n"));
  assert.deepEqual(p.rows.map(r => r.sameFillLine), [undefined, 2, undefined, undefined]);
  assert.doesNotMatch(JSON.stringify(p.rows.map(r => r.record)), /sameFillLine|E1|E2/);
});

test("状态说明里的撤单不入账，个别股票缺少时间不影响其他股票的买卖先后", () => {
  const p = parse([head + ",状态说明,成交时间", buy + ",已撤,09:31:00", buy + ",已成,14:30:00",
    buy.replace("000001", "000002") + ",已成,", buy + ",已成,09:40:00"].join("\n"));
  assert.equal(p.rows[0]!.record, null);
  assert.deepEqual(p.rows.map(r => r.line), [2, 5, 4, 3]);
});

test("同花顺制表符交割单的 19 个字段和尾空列：含其他杂费，备注只在本地检查", () => {
  // 依照公开的历史成交样本结构自行造数；保留「真实操作」数字字段以验证不把它当成方向。
  const titles = "成交日期 成交时间 证券代码 证券名称 操作 成交数量 成交均价 成交金额 后证余额 合同编号 成交编号 手续费 印花税 其他杂费 发生金额 备注 交易市场 真实操作 结算费".split(" ");
  const data = ["20250904", "14:30:05", "000001", "测试", "卖出", "100.000", "10.000", "1000.000", "0",
    "例合同", "例编号", "5.000", "0.500", "0.021", "994.469", "证券卖出，股东账号：测试股东", "1", "-1", "0.01"];
  const variant = (code: string, note: string) => data.map((v, i) => i === 2 ? code : i === 15 ? note : v);
  const p = parse([titles, data, variant("204001", "融券购回"), variant("131810", ""), variant("000001", "股息红利扣税")]
    .map(cells => [...cells, ""].join("\t")).join("\r\n"));
  assert.deepEqual(p.rows[0]!.record, { type: "sell", symbol: "000001", name: "测试", date: "2025-09-04", price: 10, shares: 100, fee: 5.531 });
  assert.doesNotMatch(JSON.stringify(p), /例合同|例编号|测试股东/);
  assert.deepEqual(p.rows.slice(1).map(r => r.record), [null, null, null]);
  assert.match(p.rows[1]!.error!, /回购/);
  assert.match(p.rows[3]!.error!, /股息/);
});

test("交割单有委托类别参考列，以业务名称取方向；不拿交收日期代替成交日", () => {
  const cols = "发生日期,证券代码,证券名称,业务名称,委托类别,成交价格,成交数量,成交金额";
  const line = "20250903,000001,测试,买入,普通,11.234,100,1123.4";
  const p = parse([cols, line, line.replace("1123.4", "1123.41"), line.replace("1123.4", "112340")].join("\n"));
  assert.equal(p.rows[0]!.record?.type, "buy");
  assert.equal(p.rows[1]!.record?.price, 11.234);
  assert.match(p.rows[2]!.error!, /单位/);
  reject([cols + ",委托数量", line + ",200"].join("\n"), /委托/);
  reject(["委托查询", cols, line].join("\n"), /委托/);
  reject([head.replace("成交日期", "交收日期"), buy].join("\n"), /交收日期/);
  assert.equal(parse([head + ",交收日期", buy + ",20250904"].join("\n")).rows[0]!.record?.date, "2025-09-03");
});

test("核对券商备注内的账号、方向和状态，避免将未成交或不同账号混成一轮", () => {
  const cols = "交易日期,证券代码,买卖方向,数量,价格,备注";
  const line = "20250903,000001,买入,100,10,";
  const p = parse([cols, line + "资金账户：TEST_A", line + "股东账号：TEST_B", line + "未成交", line + "证券卖出"].join("\n"));
  assert.equal(p.accountHint, "TEST_A");
  assert.doesNotMatch(JSON.stringify(p.rows), /TEST/);
  assert.deepEqual(p.rows.map(r => Boolean(r.record)), [true, true, false, false]);
  reject([cols, line + "资金账户：TEST_A", line + "资金账户：TEST_B"].join("\n"), /分开/);
  for (const h of [head.replace("数量", "数量(元)"), head.replace("价格", "价格(股)")]) {
    assert.equal(parse([h, buy].join("\n")).rows[0]!.record, null);
  }
});
