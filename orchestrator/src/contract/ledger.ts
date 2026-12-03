/**
 * 用户自有台账:/ledger、/ledger/:kind、/ledger/:kind/delete。
 * 记录种类、字段与显示名都由垂类声明,Core 只认信封的四个键。
 */
import { z } from "zod";

/** Core 拥有的信封字段;其余字段由垂类声明。**这四个键垂类不许重名**(注册期校验) */
export interface LedgerRecord {
  id: string;
  kind: string;
  created_at: string;
  updated_at: string;
  [field: string]: unknown;
}

/** 一条不符合垂类契约的磁盘记录。**不删不改**,只是把问题说出来 */
export interface LedgerIssue { id: string; why: string }

/** 一种记录的表单定义(界面据此渲染) */
export interface LedgerKindDef { label: string; properties: Record<string, unknown>; required: string[] }

/** 字段 / 枚举的显示名(没声明的界面退回原键名) */
export interface LedgerLabels { fields: Record<string, string>; enums: Record<string, string> }

/** GET /ledger:种类、显示名与同一次读盘的记录和问题 */
export interface LedgerOverview {
  kinds: Record<string, LedgerKindDef>;
  labels: LedgerLabels;
  records: Record<string, LedgerRecord[]>;
  issues: Record<string, LedgerIssue[]>;
}

/** GET /ledger/:kind */
export type LedgerList = Record<string, LedgerRecord[]>;

/** POST /ledger/:kind/delete 的请求体 */
export const LedgerDeleteRequest = z.object({ id: z.string() });
export type LedgerDeleteRequest = z.infer<typeof LedgerDeleteRequest>;

/** POST /ledger/:kind/delete */
export interface LedgerRemoved { removed: boolean }
