import assert from "node:assert/strict";
import test from "node:test";
import { utils, write } from "xlsx";
import { parseTradeCsv, splitTable } from "../src/verticals/finance/lib/tradeCsv.ts";
import { readTradeWorkbook } from "../src/verticals/finance/lib/tradeWorkbook.ts";

const header = ["成交日期", "买卖标志", "证券代码", "成交数量", "成交价", "成交时间", "备注"];
const number = (v: number, z: string) => ({ t: "n", v, z });
const row = [number(45659, "yyyy/m/d"), "买入", number(1, "000000"), 200, number(10.12345, "0.00"),
  number((9 * 3600 + 35 * 60 + 18) / 86400, "hh:mm:ss"), '先核对\t"数量"\n再复盘'];

function workbook(rows: unknown[][], bookType: "xls" | "xlsx" = "xlsx", other?: unknown[][], date1904 = false): ArrayBuffer {
  const book = utils.book_new(utils.aoa_to_sheet(rows));
  if (other) utils.book_append_sheet(book, utils.aoa_to_sheet(other), "附表");
  book.Workbook = { WBProps: { date1904 } };
  return write(book, { bookType, type: "array", compression: true });
}
function asText(buffer: ArrayBuffer): string {
  const result = readTradeWorkbook(buffer);
  assert.ok("text" in result, "error" in result ? result.error : "");
  return result.text;
}
function failure(buffer: ArrayBuffer): string {
  const result = readTradeWorkbook(buffer);
  assert.ok("error" in result);
  return result.error;
}

for (const ext of ["xls", "xlsx"] as const) {
  test(`${ext} 交割单转文本与粘贴共用校验，保留前导零、时分秒、原始精度，换行备注只在本地读取`, () => {
    const text = asText(workbook([header, row], ext, []));
    const values = splitTable(text, "\t")[1]!.cells;
    assert.deepEqual(values, ["2025-01-02", "买入", "000001", "200", "10.12345", "09:35:18", row[6]]);
    const parsed = parseTradeCsv(text);
    assert.ok(parsed.ok);
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0]!.record?.symbol, "000001");
    assert.equal(parsed.rows[0]!.record?.price, 10.12345);
    assert.equal(parsed.rows[0]!.record?.note, undefined);
    assert.match(String(parsed.warnings), /券商备注未导入/);
  });

  test(`${ext} 按工作簿日期系统读取，纯数字短代码不猜成 A 股`, () => {
    const lines = [header, [number(44197, "m/d/yy"), "买入", "000002", 100, 20], [20250102, "买入", 2, 100, 20]];
    const parsed = parseTradeCsv(asText(workbook(lines, ext, undefined, true)));
    assert.ok(parsed.ok);
    assert.equal(parsed.rows[0]!.record?.date, "2025-01-02");
    assert.equal(parsed.rows[0]!.record?.symbol, "000002");
    assert.match(parsed.rows[1]!.error!, /写满 6 位/);
  });

  test(`${ext} 拒绝多张有数据的表，忽略空表，不能悄悄选第一张`, () => {
    assert.match(failure(workbook([header, row], ext, [header, row])), /多张/);
    assert.match(asText(workbook([], ext, [header, row])), /000001/);
    assert.match(failure(workbook([], ext)), /空/);
  });
}

test("公式与错误值不得当成成交；表尾合计公式不取缓存值；错误信息不携带原始单元格", () => {
  const notForDisplay = "这是测试备注";
  const formula = { t: "n", f: "SUM(D2:D3)", v: 12345678 };
  for (const c of [formula, { t: "n", f: "1+1" }, { t: "e", v: 7 }]) {
    const message = failure(workbook([header, [20250102, "买入", "000001", c, 10, null, notForDisplay]]));
    assert.match(message, /第 2 行.*公式或错误/);
    assert.doesNotMatch(message, /测试备注|12345678|000001/);
  }
  const text = asText(workbook([header, row, ["本页合计：共1笔", null, null, formula]]));
  assert.doesNotMatch(text, /12345678|SUM/);
  assert.match(text, /本页合计：共1笔$/);
  const parsed = parseTradeCsv(text);
  assert.ok(parsed.ok);
  assert.equal(parsed.rows.length, 1);
});

test("损坏、超限或声明解压体积过大的文件不能返回半份表格", () => {
  assert.match(failure(new ArrayBuffer(1)), /无法读取/);
  assert.match(failure(new ArrayBuffer(2 * 1024 * 1024 + 1)), /过大/);
  assert.match(failure(workbook([header, row, Array(129).fill("金额")])), /过大/);
  assert.match(failure(workbook([header, row, ...Array(1100).fill(["一笔"])])), /过大/);
  const bytes = workbook([header, row]);
  new DataView(bytes).setUint32(22, 32 * 1024 * 1024, true);
  assert.match(failure(bytes), /无法读取/);
});

test("隐藏工作表中的成交不自动混入导入结果", () => {
  const book = utils.book_new(utils.aoa_to_sheet([]));
  utils.book_append_sheet(book, utils.aoa_to_sheet([header, row]), "另一张表");
  utils.book_set_sheet_visibility(book, 1, 1);
  assert.match(failure(write(book, { bookType: "xlsx", type: "array" })), /隐藏表/);
});

test("有数据的隐藏行和隐藏列不能随交割单自动提交预览", () => {
  for (const prop of ["!rows", "!cols"] as const) {
    const sheet = utils.aoa_to_sheet([header, row, row]);
    sheet[prop] = [{}, {}, { hidden: true }];
    const data = write(utils.book_new(sheet), { bookType: "xlsx", type: "array", cellStyles: true });
    assert.match(failure(data), /隐藏行或列/);
  }
});
