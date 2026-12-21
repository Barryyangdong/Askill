import { read, type CellObject } from "xlsx";
import { SUMMARY } from "./brokerTradeRows.ts";

const MAX_BYTES = 2 * 1024 * 1024;
const INVALID = "无法读取 Excel。请确认文件未加密，或复制带表头的成交明细粘贴。";
const LARGE = "工作簿过大，请只保留成交明细，或分成几份导入。";

// XLSX 是 ZIP。先限制目录中和各本地文件头中声明的解压体积，避免小文件意外展开成大表。
// 只读普通单卷 ZIP。偏移或长度越界时由入口统一处理，不把底层异常（可能含原文）带出去。
function fitsZipBudget(data: DataView): boolean {
  const u16 = (i: number) => data.getUint16(i, true);
  const u32 = (i: number) => data.getUint32(i, true);
  let end = data.byteLength - 22;
  while (end >= 0 && end >= data.byteLength - 65557 && u32(end) !== 0x06054b50) end--;
  if (end < 0 || u32(end) !== 0x06054b50 || u32(end + 4) !== 0 || u16(end + 8) !== u16(end + 10)) return false;
  const count = u16(end + 10);
  if (count > 256) return false;
  let pos = u32(end + 16), size = 0;
  for (let i = 0; i < count; i++) {
    const local = u32(pos + 42);
    if (u32(pos) !== 0x02014b50 || u32(local) !== 0x04034b50) return false;
    size += Math.max(u32(pos + 24), u32(local + 22));
    if (size > 16 * 1024 * 1024) return false;
    pos += 46 + u16(pos + 28) + u16(pos + 30) + u16(pos + 32);
  }
  return pos === end;
}

function value(cell: CellObject): string {
  const v = cell.v;
  if (cell.t === "z" || v == null) return "";
  if (v instanceof Date) {
    // 按工作簿的 1900 / 1904 日期系统读取，保持表内的钟面时间，避免再按浏览器时区偏移。
    const iso = v.toISOString().slice(0, -1).replace(/\.000$/, "");
    const fmt = String(cell.z ?? "");
    if (v.getUTCFullYear() <= 1904 || (/[hs]/i.test(fmt) && !/[yd]/i.test(fmt))) return iso.slice(11);
    return iso.replace(/T00:00:00$/, "").replace("T", " ");
  }
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error();
    // 只有 Excel 明确要求补零才保留显示宽度。价格、费用等一律用原数值，避免显示精度舍入。
    const fmt = String(cell.z ?? "");
    if (/^0{2,20}$/.test(fmt) && Number.isInteger(v) && v >= 0) return String(v).padStart(fmt.length, "0");
  }
  const s = String(v);
  return /[\t"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

const formula = (cell: CellObject) => cell.f !== undefined || cell.F !== undefined || cell.D;

/** 仅在浏览器内把二进制工作簿转为制表符文本。交易字段识别和校验与手工粘贴共用。 */
export function readTradeWorkbook(buffer: ArrayBuffer): { text: string } | { error: string } {
  try {
    if (buffer.byteLength > MAX_BYTES) return { error: LARGE };
    const data = new DataView(buffer);
    const zip = data.getUint32(0) === 0x504b0304;
    if (zip ? !fitsZipBudget(data) : data.getUint32(0) !== 0xd0cf11e0) return { error: INVALID };
    const book = read(buffer, {
      type: "array", dense: true, cellDates: true, cellNF: true, cellText: false, cellHTML: false,
      cellFormula: true, cellStyles: true, sheetStubs: true, bookVBA: true,
    });
    if (book.vbaraw || (zip && book.bookType !== "xlsx")) return { error: INVALID };
    let text = "";
    for (const [index, name] of book.SheetNames.entries()) {
      const sheet = book.Sheets[name];
      if (!sheet || sheet["!type"] === "chart") return { error: INVALID };
      const rows = sheet["!data"] ?? [];
      // 不用 sheetRows 截断，避免截去最后一笔卖出却提示导入成功。上限给标题和汇总行留余量。
      if (rows.length > 1100 || rows.some(row => row.length > 128)) return { error: LARGE };
      if (!rows.some(row => row.some(c => formula(c) || c.t === "e" || String(c.v ?? "").trim()))) continue;
      if (text || book.Workbook?.Sheets?.[index]?.Hidden) {
        return { error: "工作簿包含多张有数据的工作表或隐藏表，请只复制要导入的那张表，连同表头一起粘贴。" };
      }
      const lines: string[] = [];
      let length = 0;
      for (const [r, row] of rows.entries()) {
        const cells = row ?? [];
        if (cells.some((cell, col) => (sheet["!rows"]?.[r]?.hidden || sheet["!cols"]?.[col]?.hidden) &&
          (formula(cell) || cell.t === "e" || String(cell.v ?? "").trim()))) {
          return { error: "检测到隐藏行或列。请先核对表格，只复制要导入的明细和表头粘贴。" };
        }
        const first = cells.find(c => c && String(c.v ?? "").trim() !== "");
        // 券商常在表尾用 SUM 汇总。只保留明确标为合计的行名，绝不采用公式缓存值。
        const summary = first && !formula(first) && SUMMARY.test(String(first.v).replace(/\s/g, ""));
        if (!summary && cells.some(c => formula(c) || c.t === "e")) {
          return { error: `第 ${r + 1} 行包含公式或错误值。请核对后复制成交明细，以纯文本粘贴。` };
        }
        const line = summary ? value(first) : cells.map(value).join("\t");
        length += line.length + 1;
        if (length > MAX_BYTES) return { error: LARGE };
        lines.push(line);
      }
      text = lines.join("\n");
    }
    return text ? { text } : { error: "没有找到成交明细，请检查工作表是否为空。" };
  } catch {
    return { error: INVALID };
  }
}
