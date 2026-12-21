import type { CsvRow } from "./tradeCsv.ts";

export const SUMMARY = /^(?:(?:本页|当日|本日|本期|全部|成交)?(?:合计|小计|总计|汇总)(?:[:：]?(?:共?\d+[笔条]))?|共\d+[笔条])[:：]?$/;

/** 券商给文本代码套的引号不是公式。只认纯文本常量，不执行或求值。 */
export function literal(value: string): string {
  const s = value.trim();
  return (/^="([^"]*)"$/.exec(s)?.[1] ?? s.replace(/^['\x60]/, "")).trim();
}

const ACCOUNT = /^(?:资金(?:账号|帐号|账户|帐户|账户号|帐户号)|客户(?:号|编号))$/;
const SPLIT_ACCOUNTS = "发现多个资金账号或客户号。交易日志会合并同一股票，请分开整理，只选一个账户的流水。";

/** 仅在浏览器中核对账号。股东代码按市场区分，不能当作资金账号。 */
export function checkAccounts(headers: string[], prefix: string[][], rows: string[][]): { accountHint?: string; error?: string } {
  const accounts = new Set<string>(), clients = new Set<string>();
  function add(title: string, raw: string) {
    const value = literal(raw);
    if (value && value !== "--") (title.startsWith("客户") ? clients : accounts).add(value);
  }
  function readIdentifiers(cell: string) {
    for (const match of cell.matchAll(/(资金[账帐](?:号|户号?)|客户号|客户编号)\s*[:：=]\s*([^\s，,;；]+)/g)) add(match[1]!, match[2]!);
  }
  for (const cells of prefix) {
    for (const [i, cell] of cells.entries()) {
      readIdentifiers(cell);
      const title = cell.trim().replace(/[:：]$/, "");
      if (ACCOUNT.test(title) && cells[i + 1]) add(title, cells[i + 1]!);
    }
  }
  for (const [i, title] of headers.entries()) {
    if (ACCOUNT.test(title)) for (const cells of rows) add(title, cells[i] ?? "");
    if (title === "备注" || title === "note") for (const cells of rows) readIdentifiers(cells[i] ?? "");
  }
  if (accounts.size > 1 || clients.size > 1) return { error: SPLIT_ACCOUNTS };
  return { accountHint: accounts.values().next().value ?? clients.values().next().value };
}

/** 支持 HHMMSS、H:mm:ss、日期带时分秒；缺时间不能假设先后次序。 */
function clock(raw: string): number | null {
  const s = literal(raw).replace(/^\d{4}[-/.年]?\d{1,2}[-/.月]?\d{1,2}日?[T\s]+/, "");
  const m = /^(\d{1,2})(:?)(\d{2})\2(\d{2})(?:\.(\d{1,3}))?$/.exec(s);
  if (!m) return null;
  const hours = Number(m[1]), minutes = Number(m[3]), seconds = Number(m[4]);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  const t = (hours * 3600 + minutes * 60 + seconds) * 1000 + Number((m[5] ?? "").padEnd(3, "0"));
  return t === 0 ? null : t;
}

/** 仅调整买卖成交在同日内的顺序。行号、异常行位置不变，不存时间、编号。 */
export function checkBrokerRows(headers: string[], table: string[][], rows: CsvRow[], warnings: Set<string>) {
  const timeCol = headers.includes("成交时间") ? headers.indexOf("成交时间")
    : headers.findIndex(h => /^(成交时刻|成交日期时间|交易时间|时间)$/.test(h));
  const idCol = headers.findIndex(h => /^(成交编号|成交序号|成交号|成交流水号)$/.test(h));
  const seen = new Set<string>();
  const exact = new Map<string, number>();
  const days = new Map<string, { index: number; time: number | null }[]>();
  for (const [index, { cells, record }] of rows.entries()) {
    if (!record || (record.type !== "buy" && record.type !== "sell")) continue;
    const date = String(record.date);
    const source = table[index]!;
    const id = literal(source[idCol] ?? "");
    const rawTime = source[timeCol] ?? cells.date;
    const time = clock(rawTime);
    if (id && !/^[-0]+$/.test(id)) {
      const key = [date, record.symbol, record.type, id].join("|");
      if (seen.has(key)) warnings.add("发现同日同代码、方向和成交编号都相同的记录，请核对勾选，避免重复导入。");
      seen.add(key);
      const fill = JSON.stringify([key, time ?? rawTime, record.shares, record.price, record.fee]);
      const line = exact.get(fill);
      if (line === undefined) exact.set(fill, rows[index]!.line);
      else rows[index]!.sameFillLine = line;
    }
    const day = date + "|" + record.symbol;
    const group = days.get(day) ?? [];
    group.push({ index, time });
    days.set(day, group);
  }
  for (const group of days.values()) {
    if (group.length < 2) continue;
    if (group.some(r => r.time === null)) {
      warnings.add("同日成交缺少完整时间，沿用表格顺序，请核对当天的买卖先后。");
      continue;
    }
    const sorted = [...group].sort((a, b) => a.time! - b.time!).map(r => rows[r.index]!);
    if (group.some((r, i) => rows[r.index] !== sorted[i])) {
      warnings.add("同一股票的同日买卖已按成交时间从早到晚排列，行号对应原表。");
      group.forEach((r, i) => { rows[r.index] = sorted[i]!; });
    }
  }
}
