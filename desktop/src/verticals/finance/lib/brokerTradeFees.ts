/** 一列总费与多列分项是两种口径。同一行有总费时仅取总费，分项只用于核对。 */
const feeNames = {
  total: ["费用", "交易费用", "总费用", "总费用合计", "费用合计", "费用总额", "费用总计", "合计费用",
    "总手续费", "手续费合计", "总税费", "税费合计", "交易费用合计", "交易总费用", "fee"],
  commission: ["佣金", "交易佣金", "券商佣金", "手续费", "交易手续费"],
  netCommission: ["净佣金"],
  stamp: ["印花税", "印花税额", "交易印花税"],
  transfer: ["过户费", "过户费用", "过户费额", "证券过户费"],
  handling: ["经手费", "交易经手费"],
  regulation: ["监管费", "证管费", "证券监管费", "交易监管费"],
  levy: ["规费", "交易规费"],
  settlement: ["结算费", "清算费"],
  communication: ["通讯费", "通信费"],
  other: ["其他费", "其它费", "其他费用", "其它费用", "其他杂费", "其它杂费", "杂费"],
};
type FeeKind = keyof typeof feeNames;
const kinds = new Map<string, FeeKind>();
for (const [key, names] of Object.entries(feeNames)) for (const name of names) kinds.set(name, key as FeeKind);

/** 未知费用列保留在「没用上」中，有数值时阻止漏算。 */
export function feeColumns(headers: string[]) {
  const indices = new Map<FeeKind, number>();
  const unknown: number[] = [];
  for (const [i, title] of headers.entries()) {
    const kind = kinds.get(title);
    if (kind) {
      if (indices.has(kind)) return { error: "有两列可能是同一项费用，请核对后只保留一列，或只保留一列费用合计。" };
      indices.set(kind, i);
    } else if (/费|税|佣|利息/.test(title)) unknown.push(i);
  }
  return { indices, unknown };
}

type Columns = Extract<ReturnType<typeof feeColumns>, { indices: Map<FeeKind, number> }>;

// 按小数点后八位转为整数相加，避免相同费用因浮点误差没被识别为重复流水。
const SCALE = 100_000_000;
function scaledFee(raw: string): number | null {
  if (!/^\+?(?:(?:\d+|\d{1,3}(?:[,，]\d{3})+)(?:\.\d{1,8})?|\.\d{1,8})$/.test(raw)) return null;
  const n = Math.round(Number(raw.replace(/[,，]/g, "")) * SCALE);
  return Number.isSafeInteger(n) ? n : null;
}

export function readTradeFee(columns: Columns, cells: string[], warnings: Set<string>): { fee: string } | { error: string } {
  const values = new Map<FeeKind, number>();
  for (const [kind, i] of columns.indices) {
    const raw = cells[i]?.trim();
    if (!raw) continue;
    if (raw.startsWith("-")) return { error: "费用不能是负数，请核对金额和方向。" };
    const n = scaledFee(raw);
    if (n === null) return { error: "费用应为非负数字，缺少费用时请留空。" };
    values.set(kind, n);
  }
  const total = values.get("total");
  values.delete("total");
  const unknown = columns.unknown.some(i => cells[i]?.trim());
  const paid = (kind: FeeKind) => (values.get(kind) ?? 0) > 0;
  const parts = paid("handling") || paid("regulation");
  const overlap = (paid("commission") && (paid("netCommission") || paid("levy") || parts)) || (paid("levy") && parts);
  const sum = [...values.values()].reduce((a, b) => a + b, 0);
  if (total !== undefined) {
    if (values.size || unknown) warnings.add("已有费用合计，分项不再累加。请核对总额是否包含所有税费。");
    if ((!overlap && sum > total) || [...values.values()].some(n => n > total)) return { error: "费用合计小于分项费用，请核对。" };
    return { fee: String(total / SCALE) };
  }
  if (unknown) return { error: "有未识别的税费列，请将各项汇总成一列「费用合计」并移除分项。" };
  if (!values.size) return { fee: "" };
  if (overlap) {
    return { error: "佣金或规费与其他分项可能重复，请只保留核对后的费用合计。" };
  }
  const detailCount = columns.indices.size - Number(columns.indices.has("total"));
  if (detailCount > 1) warnings.add("已按非空分项合计费用，请核对分项是否完整。");
  else warnings.add("仅按表内单项费用记账，请核对是否已含全部税费。");
  if (!Number.isSafeInteger(sum)) return { error: "费用合计超出可识别范围，请核对。" };
  return { fee: String(sum / SCALE) };
}
