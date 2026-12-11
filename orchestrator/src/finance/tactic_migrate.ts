/**
 * 旧「模式研究 → 观察」里存的规则，一次性转成「我的战法」（2026-12-04「模式」升为一级之后，观察下线）。
 *
 * 观察的规则是条件筛选的查询：范围（自选 / 某个指数的成分）+ 7 个读数区间（涨跌幅、量比、市盈率、市净率、总市值、成交额、换手率）
 * + 排除 ST / 停牌。战法的股票池和择股层都能写出来：
 * - 范围是自选 → 股票池「在我的自选里：否」即剔除；是指数 → 股票池「指数成分 不属于 某指数」即剔除；
 *   是持仓 → 不迁（持仓不进任何规则），写进迁移记录。
 * - 排除 ST → 股票池「是否 ST：是」即剔除；排除停牌 → 战法本来就不选当天停牌的股票，不用另写。
 * - 读数区间 → 择股层条件（两头都有 = 介于，只有一头 = ≥ / ≤）。
 * - 每天取前几只：按成交额从大到小取 50 只（战法允许的上限）、不去连续入选 —— 条件筛选本来就是把符合的全列出来。
 * - 成交与卖出：用编辑器新建战法时的默认值（T+1 开盘买、不设卖点、持有 1 / 3 / 5 / 10 日、默认看 5 日）。
 * 组合和观察快照不迁（「几条规则 + 名额」由「模式」接替），只在迁移记录里写个数。
 *
 * 做法：第一次读战法时（`tacticsView`）发现 `<数据根>/mode-studio.json` 还在就迁；规则由 Python 校验（和保存战法同一条路），
 * 战法 id 由规则 id 推出（同一条规则迁两次还是同一个 id，已经有了就跳过），全部写进战法库后把原文件改名为
 * `mode-studio.migrated-<日期>.json` 留档，不删。迁移记录在 `<数据根>/tactics/mode-studio-migration.json`
 * （旧规则 id → 新战法 id，旧地址 `?rule=` 可以照它落到对应的战法）。
 * 校验没跑成（Python 起不来）就不改名，下次读战法时再迁。本文件自己读原 JSON，不依赖 mode_studio.ts。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { safePath, type ServiceContext } from "../service.ts";
import { tryAcquireOwnershipIn } from "../process_ownership.ts";
import { userStore } from "../user_store.ts";
import { MAX_TACTICS, MIGRATION_ID, SOURCE_ID, mutate, validate, type Ast, type StoredTactic, type Validated } from "./tactics.ts";
import { dateFormat } from "../intl_cache.ts";

export const SOURCE_FILE = "mode-studio.json";
const RECORD_FILE = "mode-studio-migration.json";

/** 条件筛选的范围里的指数（和 candidates.ts 的 INDEX_UNIVERSES、Python 的 sources/indexes.py 同一份） */
export const INDEX_LABELS: Record<string, string> = {
  hs300: "沪深300", a500: "中证A500", zz500: "中证500", zz1000: "中证1000", zz2000: "中证2000", sz50: "上证50", kc50: "科创50", cyb: "创业板指",
};

/** 条件筛选的读数 → 战法的指标。单位一致（成交额、总市值都是亿元，换手率、涨跌幅是 %）；口径不同的写进说明 */
const METRICS: { key: string; ind: string; label: string; note?: string }[] = [
  { key: "change_pct", ind: "pct", label: "涨跌幅" },
  { key: "volume_ratio", ind: "vol_ratio", label: "量比", note: "量比：原来是腾讯行情的量比，战法里是收盘后的「当日成交量 ÷ 前 5 个交易日平均成交量」" },
  { key: "pe_ttm", ind: "pe_ttm", label: "市盈率(TTM)" },
  { key: "pb", ind: "pb", label: "市净率" },
  { key: "market_cap", ind: "total_cap", label: "总市值", note: "总市值：战法里是收盘价 × 当日总股本（A+H 股的总股本含 H 股，是近似）" },
  { key: "amount", ind: "amount", label: "成交额" },
  { key: "turnover", ind: "turnover", label: "换手率" },
];

/** 和编辑器「新增战法」的起点一致（desktop/.../tactics/editorModel.ts 的 emptyTactic） */
const SELL_DEFAULTS = {
  fill: { at: "open", skip_limit_open: true, defer_days: 0 },
  exits: [], hold_days: [1, 3, 5, 10], default_hold: 5, expire_at: "close", defer_on_limit_down: true,
};

export interface OldRule { id: string; version: number; name: string; query: Record<string, string>; created_at?: string }
export interface MigrationRecord {
  migrated_at: string;
  source: string;
  /** 原文件改名后的名字（在数据根下）；原文件读不出来时也照样改名留档 */
  archived_as: string;
  converted: { rule_id: string; rule_version: number; name: string; tactic_id: string; already: boolean; notes: string[] }[];
  skipped: { rule_id: string; rule_version: number | null; name: string; reason: string }[];
  not_migrated: { combinations: number; snapshots: number; note: string };
}

const num = (raw: string | undefined): number | null | "bad" => {
  if (raw === undefined || raw.trim() === "") return null;
  const v = Number(raw);
  return Number.isFinite(v) && Math.abs(v) < 1e9 ? v : "bad";
};

/** 一条旧规则 → 战法 AST（还没经过 Python 校验）。不能迁的给原因 */
export function ruleToTactic(rule: OldRule, today: string): { tactic: Ast; notes: string[] } | { skip: string } {
  const q = rule.query && typeof rule.query === "object" ? rule.query : {};
  const notes: string[] = [];
  const pool: Ast[] = [];
  const universe = q.universe ?? "watch";
  if (universe === "position") return { skip: "范围是「我的持仓」：持仓不进任何规则，没有迁移" };
  if (universe === "watch") pool.push({ ind: "in_watchlist", op: "is", value: false });
  else if (INDEX_LABELS[universe]) pool.push({ ind: "index_member", op: "not_in", value: [universe] });
  else return { skip: `范围「${String(universe).slice(0, 20)}」认不出来，没有迁移` };
  if (q.exclude_st === "1") pool.push({ ind: "st", op: "is", value: true });
  if (q.exclude_halted === "1") notes.push("排除停牌：战法本来就不选当天停牌的股票，不用另写");
  const items: Ast[] = [];
  for (const m of METRICS) {
    const lo = num(q[`${m.key}_min`]);
    const hi = num(q[`${m.key}_max`]);
    if (lo === "bad" || hi === "bad") { notes.push(`${m.label}的区间不是合法数字，没有迁这一条`); continue; }
    if (lo === null && hi === null) continue;
    if (lo !== null && hi !== null) {
      if (lo > hi) { notes.push(`${m.label}的下限大于上限，没有迁这一条`); continue; }
      items.push({ ind: m.ind, op: "between", value: [lo, hi] });
    } else if (lo !== null) items.push({ ind: m.ind, op: ">=", value: lo });
    else items.push({ ind: m.ind, op: "<=", value: hi as number });
    if (m.note) notes.push(m.note);
  }
  if (!items.length) return { skip: "没有能迁的读数条件（战法至少要有一条择股条件）" };
  const name = (typeof rule.name === "string" && rule.name.trim() ? rule.name.trim() : "迁移的规则").slice(0, 40);
  return {
    tactic: {
      name, note: `由旧「观察」规则「${name}」v${rule.version} 迁来（${today}）`.slice(0, 200), scope: "stock",
      pool_exclude: pool, timing: { mode: "all", items: [] }, stock: { mode: "all", items },
      rank: { by: "amount", dir: "desc", top: 50, skip_prev_selected: false },
      ...SELL_DEFAULTS,
    },
    notes,
  };
}

/** 旧规则 id → 战法 id：同一条规则迁几次都是同一个 id（中途断了重来不会多出一份） */
export function migratedId(ruleId: string): string {
  const h = crypto.createHash("sha1").update(`mode-studio:${ruleId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** 每条规则只取最新版本 */
export function latestRules(raw: unknown): OldRule[] {
  const rules = raw && typeof raw === "object" && Array.isArray((raw as { rules?: unknown }).rules) ? (raw as { rules: unknown[] }).rules : [];
  const by = new Map<string, OldRule>();
  for (const r of rules) {
    if (!r || typeof r !== "object") continue;
    const rule = r as OldRule;
    if (typeof rule.id !== "string" || !rule.id || !Number.isInteger(rule.version)) continue;
    const have = by.get(rule.id);
    if (!have || have.version < rule.version) by.set(rule.id, rule);
  }
  return [...by.values()];
}

/** 归档文件名里的日子按北京时间（和页面、定时任务一致，不跟本机时区） */
const localDay = (d: Date) => dateFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** 留档的编号（文件名去掉 .json）：已经有了就加 -2、-3 */
async function archiveId(ctx: ServiceContext, day: string): Promise<string> {
  for (let i = 1; ; i += 1) {
    const id = `${SOURCE_ID}.migrated-${day}${i > 1 ? `-${i}` : ""}`;
    if (!(await userStore(ctx.dataRoot).docs.get("mode-studio", id))) return id;
  }
}

/** 迁移记录在默认存储里的位置 */
export const recordFile = (ctx: ServiceContext) => safePath(ctx, "tactics", RECORD_FILE);

/**
 * 迁一次。原文件不在 → null；别的进程正在迁 → null；校验没跑成 → 抛错（原文件不动，下次再来）。
 * 迁完返回迁移记录（也落盘）。
 */
export async function migrateModeStudio(ctx: ServiceContext, signal?: AbortSignal, now = new Date()): Promise<MigrationRecord | null> {
  const docs = userStore(ctx.dataRoot).docs;
  if (!(await docs.get("mode-studio", SOURCE_ID))) return null;
  const lock = safePath(ctx, "tactics", "mode-studio-migrate.owner");
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const release = tryAcquireOwnershipIn(lock);
  if (!release) return null;
  try {
    const source = await docs.get("mode-studio", SOURCE_ID);
    if (!source) return null;          // 别的进程刚迁完
    const day = localDay(now);
    let raw: unknown = null;
    let unreadable = false;
    try { raw = JSON.parse(source.body); } catch { unreadable = true; }
    const rules = latestRules(raw);
    const skipped: MigrationRecord["skipped"] = [];
    const ready: { rule: OldRule; value: Validated; notes: string[] }[] = [];
    if (unreadable) skipped.push({ rule_id: "", rule_version: null, name: "", reason: "原文件读不出来（不是合法 JSON），原样留档，没有迁移" });
    for (const rule of rules) {
      const conv = ruleToTactic(rule, day);
      if ("skip" in conv) { skipped.push({ rule_id: rule.id, rule_version: rule.version, name: String(rule.name ?? ""), reason: conv.skip }); continue; }
      const checked = await validate(ctx, conv.tactic, signal);     // Python 起不来会抛错：整次不算，原文件不动
      if (!checked.ok) {
        skipped.push({ rule_id: rule.id, rule_version: rule.version, name: String(rule.name ?? ""), reason: `转成战法后没通过校验：${checked.errors.map((e) => e.message).join("；")}` });
        continue;
      }
      ready.push({ rule, value: checked.value, notes: conv.notes });
    }
    const createdAt = now.toISOString();
    const converted: MigrationRecord["converted"] = [];
    await mutate(ctx, (store) => {
      for (const { rule, value, notes } of ready) {
        const id = migratedId(rule.id);
        const already = store.tactics.some((t) => t.id === id) || store.trash.some((t) => t.tactic.id === id);
        if (!already && store.tactics.length >= MAX_TACTICS) {
          skipped.push({ rule_id: rule.id, rule_version: rule.version, name: value.name, reason: `我的战法已经有 ${MAX_TACTICS} 条（上限），没放进去；原规则在留档文件里` });
          continue;
        }
        if (!already) {
          const created: StoredTactic = { id, enabled: true, from_preset: null, versions: [{ version: 1, created_at: createdAt, ...value }] };
          store.tactics.push(created);
        }
        converted.push({ rule_id: rule.id, rule_version: rule.version, name: value.name, tactic_id: id, already, notes });
      }
    });
    const o = (raw && typeof raw === "object" ? raw : {}) as { combinations?: unknown; runs?: unknown };
    const record: MigrationRecord = {
      migrated_at: createdAt, source: SOURCE_FILE, archived_as: `${await archiveId(ctx, day)}.json`, converted, skipped,
      not_migrated: {
        combinations: Array.isArray(o.combinations) ? o.combinations.length : 0, snapshots: Array.isArray(o.runs) ? o.runs.length : 0,
        note: "组合（几条规则 + 观察名额）和观察快照没有迁：这部分由「模式」接替；原样留在改名后的文件里",
      },
    };
    await docs.put("tactics-migration", MIGRATION_ID, JSON.stringify(record));
    // 原文件改名留档：先存一份留档，再删原文件（中途断了，下次再迁：战法 id 不变，只多一份留档）
    await docs.put("mode-studio", record.archived_as.slice(0, -".json".length), source.body);
    await docs.remove("mode-studio", SOURCE_ID);
    return record;
  } finally { release(); }
}
