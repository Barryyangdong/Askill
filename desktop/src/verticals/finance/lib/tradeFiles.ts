import { CSV_MAX_ROWS, decodeTableFile, parseTradeCsv, type CsvParse, type CsvRow } from "./tradeCsv.ts";

const FILE_BYTES = 2 * 1024 * 1024;
export const TRADE_MAX_FILES = 12;
type Table = Extract<CsvParse, { ok: true }>;
type FileRow = CsvRow & { fileNumber?: number };
export type TradeBatch = Exclude<CsvParse, Table> | (Omit<Table, "rows"> & { rows: FileRow[]; fileCount?: number });
type Decoded = { text: string } | { error: string };

export function tradePeriod(rows: CsvRow[]) {
  const dates = rows.flatMap(row => row.record ? [String(row.record.date)] : []).sort();
  return dates.length ? { from: dates[0]!, to: dates[dates.length - 1]! } : null;
}

/** 各文件可以有不同的列名和编码。只拼同一账户分期导出的表，不把疑似重叠的成交默认为两笔。 */
export function parseTradeFiles(tables: string[]): TradeBatch {
  const rows: FileRow[] = [];
  const periods: { from: string; to: string; index: number }[] = [];
  const accounts = new Set<string>();
  const warnings = new Set<string>();
  const unused = new Set<string>();
  let first: Table | undefined;
  let broker = false;
  for (const [i, text] of tables.entries()) {
    const index = i + 1;
    const label = tables.length > 1 ? "第 " + index + " 份表格：" : "";
    const table = parseTradeCsv(text);
    if (!table.ok) return { ok: false, error: label + table.error };
    if (!table.rows.length) return { ok: false, error: label + "没有找到成交明细，请检查日期范围和表头。" };
    if (rows.length + table.rows.length > CSV_MAX_ROWS) return { ok: false, error: "合计超过 " + CSV_MAX_ROWS + " 行，请按时间分批导入。" };
    first ??= table;
    broker ||= table.source === "broker";
    if (table.accountHint) accounts.add(table.accountHint);
    if (accounts.size > 1) return { ok: false, error: "检测到不同资金账号。交易日志会合并同一股票，请只选同一账号的成交单。" };
    const period = tradePeriod(table.rows);
    if (period) {
      const clash = periods.find(p => period.from <= p.to && period.to >= p.from);
      if (clash) return { ok: false, error: "第 " + clash.index + " 份和第 " + index + " 份表格的日期范围重叠。请按不重叠的日期导出，或分开导入并核对重复记录。" };
      periods.push({ ...period, index });
    } else if (tables.length > 1) {
      return { ok: false, error: label + "没有可导入的记录，请单独选择这份表格查看原因。" };
    }
    table.warnings?.forEach(w => warnings.add(w));
    table.unused.forEach(h => unused.add(h));
    for (const row of table.rows) {
      // 券商备注有时含姓名、账号等自由文本。文件选中后立即预览，不把这类备注带到服务端。
      if (table.source === "broker" && row.record?.note) {
        delete row.record.note;
        warnings.add("券商文件的备注未导入。若要保留备注，请先移除个人信息，再复制表格粘贴。");
      }
      rows.push({ ...row, fileNumber: index });
    }
  }
  if (!first) return { ok: false, error: "请选择成交单。" };
  // 保留每张表内的同日顺序。账号只在浏览器里比对，不进入预览对象和流水。
  if (tables.length > 1) {
    const rank = new Map(periods.sort((a, b) => a.from.localeCompare(b.from)).map((p, i) => [p.index, i]));
    rows.sort((a, b) => rank.get(a.fileNumber!)! - rank.get(b.fileNumber!)!);
  }
  return { ok: true, rows, columns: first.columns, delimiter: first.delimiter, fileCount: tables.length,
    source: broker ? "broker" : undefined, unused: [...unused], warnings: [...warnings] };
}

/** Excel 单独起 Worker，用完即关，选择普通文本表格时不加载工作簿解析库。 */
function excelInWorker(buffer: ArrayBuffer, signal: AbortSignal): Promise<Decoded> {
  return new Promise(resolve => {
    const worker = new Worker(new URL("./tradeWorkbook.worker.ts", import.meta.url), { type: "module" });
    const finish = (result: Decoded) => {
      clearTimeout(timer);
      worker.terminate();
      signal.removeEventListener("abort", stop);
      resolve(result);
    };
    const stop = () => finish({ error: "已取消读取。" });
    const timer = setTimeout(() => finish({ error: "读取工作簿超时，请缩小日期范围或复制表格粘贴。" }), 15000);
    signal.addEventListener("abort", stop, { once: true });
    worker.onmessage = (e: MessageEvent<Decoded>) => finish(e.data);
    worker.onerror = () => finish({ error: "无法读取工作簿，请复制表格粘贴或另存为 CSV。" });
    worker.postMessage(buffer, [buffer]);
  });
}

export function readTradeTable(buffer: ArrayBuffer, signal: AbortSignal, excel = excelInWorker): Decoded | Promise<Decoded> {
  const bytes = new Uint8Array(buffer);
  const prefix = (...values: number[]) => values.every((b, i) => bytes[i] === b);
  // 有些交易软件会给制表符文本加 .xls 后缀，按文件内容判断。
  if (prefix(0x50, 0x4b, 3, 4) || prefix(0xd0, 0xcf, 0x11, 0xe0)) return excel(buffer, signal);
  const decoded = prefix(0xff, 0xfe) || prefix(0xfe, 0xff)
    ? { text: new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(buffer) }
    : decodeTableFile(buffer);
  if ("error" in decoded) return decoded;
  if (/^\s*</.test(decoded.text) || decoded.text.includes("\0")) {
    return { error: "未识别此文件格式。请在表格软件里打开，连同表头复制粘贴，或另存为 Excel 工作簿。" };
  }
  return decoded;
}

export async function readTradeFiles(files: File[], signal: AbortSignal): Promise<TradeBatch> {
  if (files.length > TRADE_MAX_FILES) return { ok: false, error: "一次最多选择 " + TRADE_MAX_FILES + " 份表格，请分批导入。" };
  const tables: string[] = [];
  for (const [i, file] of files.entries()) {
    const label = files.length > 1 ? "第 " + (i + 1) + " 份表格：" : "";
    if (file.size > FILE_BYTES) return { ok: false, error: label + "文件超过 2 MB，请分成几份导入。" };
    try {
      const buffer = await file.arrayBuffer();
      if (signal.aborted) return { ok: false, error: "已取消读取。" };
      const table = await readTradeTable(buffer, signal);
      if ("error" in table) return { ok: false, error: label + table.error };
      tables.push(table.text);
    } catch {
      return { ok: false, error: label + "文件读取失败，请重新选择或复制表格粘贴。" };
    }
  }
  return parseTradeFiles(tables);
}
