/**
 * 打法数据 `tactic_catalog/modeCatalog.json`：在开发机上用长面板离线算好、随包发布（结构见模式重做规格 §6.5）。
 * 这里只读：打法列表（三步向导的第 1 步、打法体检）、行情冷热五档的历史口径、同期上证、内置模式的长历史。
 * 文件还没放进来或读坏了：用到它的接口回 `catalog_unavailable`「打法数据还没准备好」，不崩。
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ServiceError } from "../service.ts";

export type RegimeChoice = "off" | "light" | "normal";
export interface CatalogStats { [k: string]: unknown }
export interface CatalogArchetype {
  key: string; label: string; blurb: string;
  /** 对应的内置战法（预设）编号 */
  tactic: string;
  /** 一句话规则 */
  rule: string;
  range: { first: string; last: string };
  /** 逐笔在单独的文件里（只给前端当静态资源按需取），后端不读 */
  picks_file?: string;
  baseline: { all: CatalogStats; by_regime: CatalogStats[]; by_year: CatalogStats[] };
  suggested: { regimes: RegimeChoice[] };
}
export interface CatalogSplit { first: string; last: string; return_pct: number; index_pct: number | null }
export interface CatalogShowcase {
  id: string; version: number; curve: unknown[]; stats: CatalogStats; by_year: CatalogStats[]; by_regime: CatalogStats[]; notes: string[];
  /** 六条门槛全过是 passed，否则 watching（观察中）；要分钟线、算不了长历史的模式不进目录 */
  status: "passed" | "watching";
  /** SPEC §6.4 六条门槛逐条，label / detail 是大白话 */
  gates: { key: "beat" | "years" | "dd" | "days" | "best5" | "cap"; label: string; pass: boolean; detail: string }[];
  worst_year: { year: string; return_pct: number; index_pct: number | null };
  /** 两段合计：unseen 2022–2024（定规则时没用过）、seen 2025–2026；面板没覆盖到那段是 null */
  split: { unseen: CatalogSplit | null; seen: CatalogSplit | null };
  /** 这个模式固定的一句说明（mode_presets.json 里随模式定义走），没有是 null */
  disclosure: string | null;
  /** 逐笔成交在前端静态文件 modeCatalog.showcase.<id>.json 里（后端不带） */
  trades_file?: string; trades_count?: number;
}
/** 「再挑一挑」的一组单选：第 0 项是不限（conditions 空）。key 是 cap（盘子大小）/ pos（位置）/ turnover（换手） */
export interface CatalogFilter { key: string; label: string; options: { label: string; conditions: unknown[] }[] }
export interface ModeCatalog {
  schema: 1; built_at: string;
  panel: { first: string; last: string; days: number; snapshot_id: string };
  dates: string[];
  regimes: { key: string; label: string; rule?: string }[];
  /** 与 dates 对齐，regimes 的下标；算不出的日子 -1 */
  regime_of_day: number[];
  benchmark: { name: string; close: (number | null)[] };
  archetypes: CatalogArchetype[];
  showcase: CatalogShowcase[];
  /** 三步向导第 1 步的「再挑一挑」；唯一出处，保存时把选中项的 conditions 原样追加到战法副本的个股条件里 */
  filters?: CatalogFilter[];
}

/** 文件位置可换（测试换成夹具） */
export const modeCatalogDeps = { file: fileURLToPath(new URL("./tactic_catalog/modeCatalog.json", import.meta.url)) };

export const CATALOG_MISSING = "打法数据还没准备好，过几天再来看";
let memo: { file: string; mtime: number; value: ModeCatalog } | null = null;

function shapeOk(v: unknown): v is ModeCatalog {
  const c = v as ModeCatalog;
  return !!c && c.schema === 1 && Array.isArray(c.dates) && Array.isArray(c.regimes) && Array.isArray(c.regime_of_day)
    && Array.isArray(c.archetypes) && c.archetypes.every((a) => typeof a?.key === "string" && typeof a.tactic === "string" && typeof a.label === "string")
    && !!c.benchmark && Array.isArray(c.benchmark.close);
}

/** 读到的打法数据；没有或读坏了返回 null */
export function tryCatalog(): ModeCatalog | null {
  const file = modeCatalogDeps.file;
  let mtime: number;
  try { mtime = fs.statSync(file).mtimeMs; } catch { memo = null; return null; }
  if (memo && memo.file === file && memo.mtime === mtime) return memo.value;
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!shapeOk(value)) return null;
    memo = { file, mtime, value };
    return value;
  } catch { return null; }
}

/** 一定要有打法数据的地方用：没有就回「打法数据还没准备好」 */
export function loadCatalog(): ModeCatalog {
  const c = tryCatalog();
  if (!c) throw new ServiceError("catalog_unavailable", CATALOG_MISSING);
  return c;
}

/** 某天的行情冷热（0–4，冰点到高潮）；不在数据里或算不出返回 null */
export function regimeOfDay(c: ModeCatalog, day: string): number | null {
  const i = c.dates.indexOf(day);
  const v = i >= 0 ? c.regime_of_day[i] : undefined;
  return typeof v === "number" && v >= 0 && v <= 4 ? v : null;
}
