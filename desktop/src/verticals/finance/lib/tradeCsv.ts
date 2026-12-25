/**
 * 从表格导入交易流水:把 CSV / 从表格软件复制来的内容,按列名转成一笔笔流水(在本机解析,不发给 AI)。
 *
 * 🔴 每一行都过 `tradeRecord`,和手动「记一笔」同一套检查;不对的行写原因、不导入,不猜不补。
 * 🔴 1–5 位纯数字代码一律拒:表格软件会把 000001 存成 1、把 00700 存成 700,
 *    这时分不清原来是 A 股还是港股(手动记一笔时 700 当港股是对的,导入时这样猜会把 A 股记成港股)。
 * 🔴 仅券商成交表、明确标为卖出的负成交数量可转正，并在核对时提示。其他负数量仍拒收。
 */
import { tradeRecord, emptyTradeForm, type TradeForm, type TradeType } from "./holdings.ts";
import { feeColumns, readTradeFee } from "./brokerTradeFees.ts";
import { checkAccounts, checkBrokerRows, literal, SUMMARY } from "./brokerTradeRows.ts";
import { codeBackThen } from "./marketSymbol.ts";

export const CSV_MAX_ROWS = 1000;

type Field = "date" | "type" | "symbol" | "name" | "shares" | "price" | "fee" | "amount" | "ratio" | "note";
const FIELD_NAMES: Record<Field, string> = {
  date: "日期", type: "类型", symbol: "代码", name: "名称", shares: "数量", price: "价格", fee: "费用", amount: "金额", ratio: "比例", note: "备注",
};
/** 列名别名(比较前去掉空格、括号里的单位,英文不分大小写) */
const HEADER_ALIASES: Record<Exclude<Field, "fee">, string[]> = {
  date: ["日期", "成交日期", "交易日期", "发生日期", "成交日", "交易日", "成交日期时间", "date"],
  type: ["类型", "操作", "买卖", "买卖标志", "买卖标识", "买卖方向", "买卖类别", "买卖类型", "方向",
    "业务名称", "业务类型", "业务类别", "业务摘要", "摘要", "操作类型", "交易方向", "交易类别", "交易类型", "成交方向", "成交类别", "成交类型", "type"],
  symbol: ["代码", "证券代码", "股票代码", "symbol", "code"],
  name: ["名称", "证券名称", "股票名称", "name"],
  shares: ["数量", "成交数量", "成交股数", "成交数", "成交量", "发生数量", "发生股数", "股数", "shares"],
  price: ["价格", "成交价", "成交价格", "成交均价", "成交单价", "每股成本", "price"],
  amount: ["金额", "到账金额", "分红金额", "发生金额", "amount"],
  ratio: ["比例", "送转比例", "ratio"],
  note: ["备注", "note"],
};
const REQUIRED = ["date", "type", "symbol"] as const;
const TYPE_ALIASES: Record<TradeType, string[]> = {
  buy: ["买入", "买", "证券买入", "股票买入", "买入成交", "买入证券", "普通买入", "买入股票", "buy", "b"],
  sell: ["卖出", "卖", "证券卖出", "股票卖出", "卖出成交", "卖出证券", "普通卖出", "卖出股票", "sell", "s"],
  dividend: ["现金分红", "分红", "红利", "红利入账", "股息", "股息入账", "dividend"],
  split: ["送转", "拆股", "送转拆股", "送转/拆股", "合股", "split"],
  opening: ["期初持仓", "期初", "opening"],
};

const norm = (s: string) => s.replace(/\s/g, "").toLowerCase();
// 只移除支持的单位，不能把「数量(手)」当成股，或把「买入(已撤)」当成成交。
function headerOf(raw: string): string {
  const s = norm(raw);
  const unit = /[(（](股|元|元\/股|人民币|人民币元|元人民币|rmb|cny)[)）]$/.exec(s);
  if (!unit) return s;
  const name = s.slice(0, unit.index);
  const field = HEADER_OF.get(name);
  if (unit[1] === "股") return field === "shares" ? name : s;
  if (unit[1] === "元/股") return field === "price" ? name : s;
  return field === "price" || field === "amount" || /费|税|佣|利息|金额|^fee$/.test(name) ? name : s;
}
const HEADER_OF = new Map<string, Field>();
for (const [f, names] of Object.entries(HEADER_ALIASES) as [Field, string[]][]) for (const n of names) HEADER_OF.set(norm(n), f);
const TYPE_OF = new Map<string, TradeType>();
for (const [t, names] of Object.entries(TYPE_ALIASES) as [TradeType, string[]][]) for (const n of names) TYPE_OF.set(norm(n), t);

export interface CsvRow {
  /** 在原文里是第几行(从 1 数,含表头) */
  line: number;
  /** 同一文件内成交编号及明细一致时指向首行，仅用于默认勾选。 */
  sameFillLine?: number;
  /** 原样的几格,预览列表用 */
  cells: { date: string; type: string; symbol: string; name: string };
  /** 能导入的台账记录;这一行不对时为 null,原因在 error */
  record: Record<string, unknown> | null;
  error: string | null;
}
export type CsvParse =
  | { ok: true; rows: CsvRow[]; columns: Field[]; unused: string[]; delimiter: "," | "\t";
      source?: "broker"; warnings?: string[];
      /** 仅供浏览器内多份表格比对，不展示、不随流水发送。 */
      accountHint?: string }
  | { ok: false; error: string };

/** 一段表格文本 → 一行行格子(RFC 4180:引号里可以有分隔符、换行,"" 是一个引号)。每行带它开始的行号 */
export function splitTable(text: string, delimiter: "," | "\t"): { line: number; cells: string[] }[] {
  return readDelimited(text, delimiter).rows;
}

function readDelimited(text: string, delimiter: "," | "\t") {
  const out: { line: number; cells: string[] }[] = [];
  let cells: string[] = [], cell = "", quoted = false, line = 1, start = 1, i = 0;
  const end = () => { cells.push(cell); out.push({ line: start, cells }); cells = []; cell = ""; };
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else { if (c === "\n") line++; cell += c; }
    } else if (c === '"' && cell.trim() === "") { quoted = true; cell = ""; }
    else if (c === delimiter) { cells.push(cell); cell = ""; }
    else if (c === "\n") { end(); line++; start = line; }
    else cell += c;
  }
  if (cell !== "" || cells.length) end();
  return { rows: out, unclosed: quoted };
}

const ORDER_ERROR = "检测到委托信息。请改用「历史成交」或「交割单」，委托单可能含撤单、未成交或部分成交。";
const isHeader = (fields: string[]) => {
  const keys = new Set(fields.map(h => HEADER_OF.get(h)));
  return REQUIRED.every(f => keys.has(f) || (f === "date" && fields.includes("成交时间")));
};

/** 前置说明可能另有逗号或制表符，分隔符看表头。整表仍由 splitTable 读取，保留引号内换行与原始行号。 */
function delimiterOf(text: string): "," | "\t" {
  const lines = text.split("\n", 30);
  for (const line of lines) {
    for (const delimiter of ["\t", ","] as const) {
      if (!line.includes(delimiter)) continue;
      const row = splitTable(line, delimiter)[0];
      if (row && isHeader(row.cells.map(headerOf))) return delimiter;
    }
  }
  const first = lines.find(l => l.trim()) ?? "";
  return first.includes("\t") ? "\t" : ",";
}

/** 日期:YYYY-MM-DD、YYYY/M/D、YYYY.M.D、YYYYMMDD;后面带时间的只取日期 */
export function normalizeDate(raw: string): string {
  const s = raw.trim().replace(/[T\s].*$/, "");
  let m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(s);
  if (!m) m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  return m ? `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}` : raw.trim();
}

/** 只有千分位才能去掉逗号，避免把 12,5 读成 125。 */
function normalizeNumber(raw: string) {
  const s = raw.replace(/\s/g, "");
  return /^[+-]?\d{1,3}(?:[,，]\d{3})+(?:\.\d+)?$/.test(s) ? s.replace(/[,，]/g, "") : s;
}

/** 表格文本 → 每行一笔流水(或原因)。表头不对、行数超限直接整体报错 */
export function parseTradeCsv(input: string): CsvParse {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const delimiter = delimiterOf(text);
  const parsed = readDelimited(text, delimiter);
  if (parsed.unclosed) return { ok: false, error: "表格中有未闭合的双引号，请检查原表，避免后续成交被并到同一行。" };
  const all = parsed.rows.filter(r => r.cells.some(c => c.trim() !== ""));
  const start = Math.max(0, all.slice(0, 30).findIndex(r => isHeader(r.cells.map(headerOf))));
  const head = all[start];
  if (!head) return { ok: false, error: "没有内容：请粘贴表格，或选一个 CSV 文件" };
  const headers = head.cells.map(headerOf);
  const prefix = all.slice(0, start).map(r => r.cells);
  // 同花顺教程的第二种交割单会额外列出「委托类别」，方向取业务名称。
  // 只放行这个参考列；委托单标题、委托数量、委托状态等继续拒绝。
  const settlement = ["发生日期", "证券代码", "业务名称", "成交价格", "成交数量", "成交金额"].every(h => headers.includes(h));
  if (prefix.some(cells => cells.some(c => /历史委托|当日委托|委托查询|委托明细|委托记录/.test(c)))
    || headers.some(h => !(settlement && h === "委托类别") && /^(?:委托|申报|撤单|未成)(?:数量|价格|股数|价|状态|方向|日期|类别|结果)|^未成交数量/.test(h))) {
    return { ok: false, error: ORDER_ERROR };
  }

  const fees = feeColumns(headers);
  if (fees.error !== undefined) return { ok: false, error: fees.error };
  const feeIndices = new Set(fees.indices.values());
  const col = new Map<Field, number>();
  const sideIndices: number[] = [];
  const unused: string[] = [];
  const warnings = new Set<string>();
  const timeAsDate = !headers.some(h => HEADER_OF.get(h) === "date");
  const statuses = headers.flatMap((h, i) => /^((?:成交|交易|委托|申报)?状态(?:说明|描述)?|委托标志|委托结果|委托说明|申报结果)$/.test(h) ? [i] : []);
  for (const [i, h] of headers.entries()) {
    const f = timeAsDate && h === "成交时间" ? "date" : HEADER_OF.get(h);
    if (feeIndices.has(i)) {
      if (!col.has("fee")) col.set("fee", i);
      continue;
    }
    if (!f) {
      if (h && !statuses.includes(i)) unused.push(head.cells[i]!.trim());
      continue;
    }
    if (f === "type" && !sideIndices.some(j => headers[j] === h)) {
      sideIndices.push(i);
      if (sideIndices.length > 1) continue;
    }
    if (col.has(f)) return { ok: false, error: `有两列都是「${FIELD_NAMES[f]}」：第 ${col.get(f)! + 1} 列和第 ${i + 1} 列，请删掉一列` };
    col.set(f, i);
  }
  if (timeAsDate && headers.includes("交收日期") && !col.has("date")) {
    return { ok: false, error: "只有交收日期，无法确定成交日期。请导出带成交日期的历史成交明细。" };
  }
  const missing = REQUIRED.filter(f => !col.has(f));
  if (missing.length) {
    return { ok: false, error: `请检查表头，至少要有${missing.map(f => `「${FIELD_NAMES[f]}」`).join("")}这几列（认得的写法：${missing.map(f => HEADER_ALIASES[f].join(" / ")).join("；")}）。可以先点「填入格式示例」照着改` };
  }

  const table = all.slice(start + 1).filter(r => !SUMMARY.test(norm(r.cells.find(c => c.trim()) ?? "")));
  if (table.length > CSV_MAX_ROWS) return { ok: false, error: `一次最多导入 ${CSV_MAX_ROWS} 行，这份有 ${table.length} 行：请分成几份` };
  if (table.some(r => isHeader(r.cells.map(headerOf)))) return { ok: false, error: "发现多组表头，请将不同表格分开导入。" };
  const sourceRows = table.map(r => r.cells);
  const accounts = checkAccounts(headers, prefix, sourceRows);
  if (accounts.error) return { ok: false, error: accounts.error };
  const get = (cells: string[], f: Field) => (col.has(f) ? (cells[col.get(f)!] ?? "").trim() : "");
  // 明确的成交量、成交价列才允许转正卖出数量，避免普通手填表中的负数量被悄悄更正。
  const signedQuantity = /^(成交|发生)/.test(headers[col.get("shares")!] ?? "") && /^成交/.test(headers[col.get("price")!] ?? "");
  const broker = signedQuantity || Boolean(accounts.accountHint)
    || headers.some(h => /^(成交时间|成交编号|成交序号|成交号|成交流水号|成交金额|合同编号|资金[账帐](?:号|户号?)|股东(?:[账帐]号|代码)|买卖方向|业务名称)$/.test(h));
  const turnoverCol = headers.indexOf("成交金额");
  const rows: CsvRow[] = table.map(({ line, cells }) => {
    const sides = sideIndices.map(i => (cells[i] ?? "").trim()).filter(Boolean);
    const c = { date: get(cells, "date"), type: sides[0] ?? "", symbol: get(cells, "symbol"), name: get(cells, "name") };
    const row = (error: string): CsvRow => ({ line, cells: c, record: null, error });
    if (cells.slice(headers.length).some(v => v.trim())) return row("这一行的列数超出表头，请检查分隔符或千分位。");
    if (statuses.some(i => !/^(已成|全成|成交|已成交|全部成交|正常成交|成交确认)$/.test(norm(cells[i] ?? "")))) return row(ORDER_ERROR);
    const type = TYPE_OF.get(norm(c.type));
    if (sides.length > 1 && sides.some(v => !type || TYPE_OF.get(norm(v)) !== type)) {
      return row("买卖方向列不一致或含未知类型，请核对后只保留一列。");
    }
    if (!type && broker && /^(其他|其它|撤单|废单|未成交|申购配号|融券回购|融券购回)$/.test(norm(c.type))) {
      return row(`「${c.type}」不是买卖成交，已跳过。`);
    }
    if (!type) return row(broker
      ? `「${c.type || "类型是空的"}」不算买入或卖出，没有导入。如果它是一笔成交，请把类型改成买入或卖出。`
      : `类型「${c.type || "空"}」不认识，请写买入、卖出、现金分红、送转或期初持仓。`);
    const symbol = literal(c.symbol);
    const note = get(cells, "note");
    if (broker && (type === "buy" || type === "sell")) {
      if (/未成交|已撤|废单|撤单|部撤|部分成交|未成$/.test(note)
        || (type === "buy" ? /证券卖出|股票卖出/ : /证券买入|股票买入/).test(note)) {
        return row("备注中的成交状态或买卖方向与记录不符，请核对原表。");
      }
      // 部分交割单把逆回购利率放在「成交均价」，把扣税、中签等也写作买卖。
      if (/^(?:sh|sz)?(?:204\d{3}|1318\d{2})(?:\.(?:sh|sz))?$/i.test(symbol) || /逆回购|融券回购|融券购回/.test(note)) {
        return row("回购利率不能当作股票成交价，已跳过。");
      }
      if (/配号|申购中签|中签资金扣款|股息红利|红利扣税|股息入账|红利入账/.test(note)) {
        return row("配号、中签扣款或股息税款不作为买卖导入，请单独核对。");
      }
    }
    if (/^\d{1,5}$/.test(symbol)) {
      return row(`代码「${symbol}」只有 ${symbol.length} 位：表格软件常把开头的 0 去掉。A 股请写满 6 位（如 000001），港股写成 00700.HK 这样`);
    }
    if (/^(sh|sz|bj)\d+$/i.test(symbol) && symbol.length !== 8) return row("A 股代码请写满 6 位。");
    const fee = type === "buy" || type === "sell" ? readTradeFee(fees, cells, warnings) : { fee: "" };
    if ("error" in fee) return row(fee.error);
    let shares = normalizeNumber(get(cells, "shares"));
    if (signedQuantity && type === "sell" && /^-\d+(?:\.\d+)?$/.test(shares)) {
      shares = shares.slice(1);
      warnings.add("券商表中明确标为卖出的负数量已转为正数，请核对卖出股数。");
    }
    const price = normalizeNumber(get(cells, "price"));
    const omitNote = broker || /(?:资金|股东|证券|客户)[账帐](?:户|号)|股东代码|客户号|客户编号/.test(note);
    if (omitNote && note) warnings.add("券商备注未导入，以免带入姓名或账号。");
    const turnover = normalizeNumber(cells[turnoverCol]?.trim() ?? "");
    if (broker && turnover && (type === "buy" || type === "sell")) {
      const delta = Math.abs(Math.abs(Number(turnover)) - Number(shares) * Number(price));
      if (!Number.isFinite(delta) || delta > 0.010001) {
        // 均价末位舍入能解释的小额差异提示复核，差距更大则不能当作普通股票成交。
        const digits = price.split(".")[1]?.length ?? 0;
        const tolerance = Math.abs(Number(shares)) * 0.5 * 10 ** -Math.max(2, digits) + 0.01;
        if (!Number.isFinite(delta) || delta > tolerance) return row("成交金额与数量乘价格不符，请核对数量单位和成交价。");
        warnings.add("部分成交均价有舍入，按表中数量和价格记账，金额可能与交割单略有差异。");
      }
    }
    const form: TradeForm = {
      ...emptyTradeForm(type), symbol, name: c.name, date: normalizeDate(literal(c.date)),
      shares, price, fee: fee.fee,
      amount: normalizeNumber(get(cells, "amount")), ratio: normalizeNumber(get(cells, "ratio")), note: omitNote ? "" : note,
    };
    const r = tradeRecord(form);
    if ("error" in r) return row(r.error);
    if (codeBackThen(String(r.record.symbol), String(r.record.date))) warnings.add("北交所换代码以前的成交，按现在的代码记，和换代码以后的算同一只股票。");
    return { line, cells: c, record: r.record, error: null };
  });
  if (broker) checkBrokerRows(headers, sourceRows, rows, warnings);
  return { ok: true, rows, columns: [...col.keys()], unused, delimiter,
    ...(broker ? { source: "broker" } : {}), ...(warnings.size ? { warnings: [...warnings] } : {}),
    ...(accounts.accountHint ? { accountHint: accounts.accountHint } : {}) };
}

/** 读文件:先按 UTF-8 严格解;解不了按 GB18030(券商、旧版表格软件导出的中文 CSV 常是 GBK) */
export function decodeTableFile(buf: ArrayBuffer | Uint8Array): { text: string } | { error: string } {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return { error: "这是 Excel 工作簿（.xlsx），读不了：请在表格软件里「另存为 CSV」，或者直接选中表格复制、粘贴到下面" };
  }
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }; } catch { /* 不是 UTF-8 */ }
  try { return { text: new TextDecoder("gb18030").decode(bytes) }; } catch { return { error: "文件编码认不出：请另存为「CSV UTF-8」再选" }; }
}

/** 模板:列名 + 每种类型一行。数量、价格是格式示例,不是谁的真实交易;导入前换成自己的 */
export const TRADE_CSV_TEMPLATE = [
  "日期,类型,代码,名称,数量,价格,费用,金额,比例,备注",
  "2020-01-02,期初持仓,AAPL,Apple,10,300,,,,示例:开始记账前就有的写期初持仓",
  "2020-08-31,送转,AAPL,Apple,,,,,4,示例:1 拆 4 比例写 4;10 转 5 写 1.5",
  "2025-01-02,买入,600519,贵州茅台,100,1500,5,,,示例:A 股写满 6 位",
  "2025-02-03,买入,00700.HK,腾讯控股,200,380,25,,,示例:港股写成 00700.HK",
  "2025-03-04,卖出,00700.HK,腾讯控股,100,420,30,,,示例",
  "2025-06-20,现金分红,00700.HK,腾讯控股,,,,340,,示例:金额写到账的(税后)",
].join("\n");
