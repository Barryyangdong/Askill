import test from "node:test";
import assert from "node:assert/strict";
import { parseTradeFiles, readTradeFiles, readTradeTable, tradePeriod, TRADE_MAX_FILES } from "../src/verticals/finance/lib/tradeFiles.ts";
import { CSV_MAX_ROWS } from "../src/verticals/finance/lib/tradeCsv.ts";

const header = "成交日期,买卖方向,证券代码,成交数量,成交价格,佣金,印花税,过户费,资金账号";
const buy = header + "\n20250102,买入,000001,200,10,5,0,0.02,测试甲";
const sell = header + "\n20250401,卖出,000001,-100,11,5,0.55,0.01,测试甲";
const signal = new AbortController().signal;

test("同一账号分期导出的表格按时间合并，各自解析表头与编码，原文件名和资金账号不进入预览结果", async () => {
  const excelText = Buffer.from("\uFEFF" + sell.replaceAll(",", "\t"), "utf16le");
  const result = await readTradeFiles([new File([excelText], "测试甲.xls"), new File([buy], "测试甲.csv")], signal);
  assert.ok(result.ok);
  assert.equal(result.fileCount, 2);
  assert.deepEqual(result.rows.map(r => [r.fileNumber, r.line]), [[2, 2], [1, 2]]);
  assert.deepEqual(result.rows.map(r => r.record), [
    { date: "2025-01-02", type: "buy", symbol: "000001", shares: 200, price: 10, fee: 5.02 },
    { date: "2025-04-01", type: "sell", symbol: "000001", shares: 100, price: 11, fee: 5.56 },
  ]);
  assert.deepEqual(tradePeriod(result.rows), { from: "2025-01-02", to: "2025-04-01" });
  assert.doesNotMatch(JSON.stringify(result), /测试甲|accountHint/);
  assert.ok(result.warnings?.some(w => /负数量/.test(w)));
});

test("多份交割单有重叠、跨账号、坏表或超出总行数都不允许部分导入", () => {
  for (const [inputs, reason] of [
    [[buy, sell, buy], /第 1 份和第 3 份.*重叠/],
    [[buy, sell.replace("测试甲", "测试乙")], /不同资金账号/],
    [[buy, ""], /第 2 份.*没有内容/],
    [[buy, header], /第 2 份.*没有找到成交明细/],
    [[buy, sell.replace("卖出", "无效")], /第 2 份.*没有可导入/],
    [[header + buy.slice(header.length).repeat(CSV_MAX_ROWS), sell], /合计超过/],
  ] as const) {
    const result = parseTradeFiles([...inputs]);
    assert.ok(!result.ok);
    assert.match(result.error, reason);
    assert.doesNotMatch(result.error, /测试甲|测试乙/);
  }
});

test("表格内容决定读取方式，避免把 HTML、二进制或损坏的表格当成成交文本", async () => {
  for (const bytes of [[0x50, 0x4b, 3, 4], [0xd0, 0xcf, 0x11, 0xe0]]) {
    const decoded = await readTradeTable(Uint8Array.from(bytes).buffer, signal, async () => ({ text: "Excel" }));
    assert.deepEqual(decoded, { text: "Excel" });
  }
  const html = await readTradeFiles([new File(["<html>" + buy], "交易.xls")], signal);
  assert.ok(!html.ok && /复制粘贴/.test(html.error));
  const file = new File([buy], "表格.csv");
  const many = await readTradeFiles(Array(TRADE_MAX_FILES + 1).fill(file), signal);
  assert.ok(!many.ok && /最多选择/.test(many.error));
  const large = await readTradeFiles([new File([new Uint8Array(2097153)], "表格.xlsx")], signal);
  assert.ok(!large.ok && /2 MB/.test(large.error));
  const canceled = await readTradeFiles([file], AbortSignal.abort());
  assert.ok(!canceled.ok && /取消/.test(canceled.error));
});

test("自动检查的券商文件不上传备注中的自由文本", () => {
  const result = parseTradeFiles([buy.replace("资金账号", "资金账号,备注") + ",账户说明-测试"]);
  assert.ok(result.ok);
  assert.doesNotMatch(JSON.stringify(result), /账户说明-测试/);
  assert.match(String(result.warnings), /备注未导入/);
});
