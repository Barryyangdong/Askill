/**
 * 台账记录读出来时的换算(Plugin.readLedgerRecord):北交所换过代码的股票,记录里的老代码一律给现在的代码(bse_codes.ts),存着的不改。
 *
 * 🔴 带代码的种类一个不落,不只换成交:持有、清仓、交易标注、计划复核、自选、观察条件、论点、行动、研究记录都互相按代码对,
 *    只换其中几种就会一边新代码、一边老代码,标注挂不上、同一只股票列成两行。
 * 跟着换的还有两处:来源信息里的代码(「回到原处」的链接用),和程序写的标题末尾的代码(「多空辩论 · 831832」,找上一场按标题对)。
 * 用户自己写的文字(备注、陈述、正文)不动。
 */
import type { LedgerRecord } from "../ledger.ts";
import { currentCode, withCurrentCode } from "./bse_codes.ts";

/** 来源信息(ledger_kinds.ts 的 WORKSPACE_SOURCE)里放代码的几项 */
const SOURCE_CODES = ["symbol", "firstSymbol", "groupSymbol"] as const;

export function readFinanceRecord(_kind: string, record: LedgerRecord): LedgerRecord {
  let out = withCurrentCode(record);
  if (out !== record && typeof record.title === "string") {
    const tail = ` · ${String(record.symbol)}`;
    if (record.title.endsWith(tail)) out = { ...out, title: `${record.title.slice(0, -tail.length)} · ${String(out.symbol)}` };
  }
  const source = record.workspace_source;
  if (source && typeof source === "object") {
    const at = source as Record<string, unknown>;
    const moved = SOURCE_CODES.flatMap((k) => { const v = at[k]; return typeof v === "string" && currentCode(v) !== v ? [[k, currentCode(v)] as const] : []; });
    if (moved.length) out = { ...out, workspace_source: { ...at, ...Object.fromEntries(moved) } };
  }
  return out;
}
