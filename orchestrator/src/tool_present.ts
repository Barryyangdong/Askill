/**
 * 对话里取数结果交给模型看的样子。
 *
 * 模型每次新收到的工具结果都按全价计费,所以给它的是「够回答的最小一份」,不是整份原样:
 *  1. 数据源自带一段程序写好的摘要(`extra.text`)时,默认只给摘要 + 状态、时间、条数、出错说明,
 *     并告诉模型:要逐条明细就在调用里带 `detail: { match: [关键词], limit }` 再取一次。
 *  2. 带了 `detail`:只给匹配关键词的那几条,每条压成一行(保留证据编号、字段、数值、单位、期间、备注),
 *     有条数和字数上限,超了写明一共匹配多少条。
 *  3. 没有摘要的数据源:逐条明细照旧给,所有条目都相同的字段提到 `evidence_shared` 里只写一次;
 *     附加信息里和逐条明细重复的大块结构不给(写明省掉了哪些键);仍放不下时只给前面若干条并写明总数。
 *     没有逐条明细、内容都在附加信息的列表里时,列表按条裁到上限以内并写明总数。
 * 本机路径、原始文件位置、子进程输出这类模型用不上的内部信息一律不交出去。
 * 只改交给模型的文本;来源面板、失败判定、快照都还按原始结果算。
 */

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Obj : null);

/** 每条证据里对话用不上的内部字段(研究线程要拿 raw_ref 喂序列计算,那边不去掉,见 compactEnvelopeText) */
const ROW_INTERNAL: ReadonlySet<string> = new Set(["raw_ref"]);
/** 附加信息里模型用不上的内部字段(原始文件清单、绑定方式、运行环境版本、子进程报错尾巴) */
const EXTRA_INTERNAL = new Set(["raw_files", "raw_binding", "provenance", "traceback_tail"]);
/** 有逐条明细时,附加信息里单个键超过这么大就当成重复的大块结构不给 */
const EXTRA_KEY_MAX = 1_500;
/** 带 detail 时默认 / 最多给几条 */
export const DETAIL_DEFAULT = 40;
export const DETAIL_MAX = 200;

const same = (a: unknown, b: unknown) => a === b || (typeof a === "object" && JSON.stringify(a) === JSON.stringify(b));
const size = (v: unknown) => JSON.stringify(v ?? null).length;

/** 所有条目都有、且值都一样的字段 → 提出来只写一次;`drop` 里的字段每条都去掉 */
export function hoistShared(rows: Obj[], drop: ReadonlySet<string> = ROW_INTERNAL): { shared: Obj; rows: Obj[] } {
  if (rows.length < 2) return { shared: {}, rows: drop.size ? rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !drop.has(k)))) : rows };
  const shared: Obj = {};
  for (const [key, value] of Object.entries(rows[0]!)) {
    if (key === "id" || drop.has(key)) continue;
    if (rows.every((r) => key in r && same(r[key], value))) shared[key] = value;
  }
  return {
    shared,
    rows: rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !(k in shared) && !drop.has(k)))),
  };
}

/** 信封里除 evidence 外的部分,附加信息去掉内部字段 */
function envelopeShell(env: Obj): Obj {
  const out: Obj = {};
  const extra = obj(env.extra);
  for (const [key, value] of Object.entries(env)) {
    if (key === "evidence") continue;
    out[key] = key === "extra" && extra ? Object.fromEntries(Object.entries(extra).filter(([k]) => !EXTRA_INTERNAL.has(k))) : value;
  }
  return out;
}

/**
 * 一份取数信封(顶层有 evidence 数组和 status)→ 交给模型读的紧凑文本;不是信封返回 null。
 * 无损:每条证据的字段一个不少(raw_ref 也留着,序列计算要照抄它),只是各条相同的提到 `evidence_shared` 写一次;
 * 不缩进,每条 evidence 单占一行(分段读时可以在条目之间断开)。只去掉附加信息里的内部字段。
 */
export function compactEnvelopeText(env: unknown): string | null {
  const e = obj(env);
  if (!e || !Array.isArray(e.evidence) || !("status" in e)) return null;
  const rows = e.evidence as unknown[];
  const { shared, rows: slim } = rows.every((r) => obj(r) !== null) ? hoistShared(rows as Obj[], new Set()) : { shared: {}, rows: rows as Obj[] };
  const head = JSON.stringify({ ...envelopeShell(e), ...(Object.keys(shared).length ? { evidence_shared: shared } : {}) });
  const list = slim.length ? `[\n${slim.map((r) => JSON.stringify(r)).join(",\n")}\n]` : "[]";
  return `${head.slice(0, -1)}${head.length > 2 ? "," : ""}"evidence":${list}}`;
}

const TRUNCATED_NOTE = "条目太多，只给了前面这些；总数以 total 为准，不要拿给出的条数当总数。要找特定的几条，在调用里带 detail: { match: [关键词] }。";
export const SUMMARY_HINT = "这是数据源自带的整份摘要。要逐条明细时，在同一调用里带 detail: { match: [\"关键词\", …], limit } 再取一次（按名称、代码、字段名或备注里的字匹配），不要不带关键词整份拉取。";

/** 取数时可选的明细筛选 */
export interface FetchDetail { match?: string[]; limit?: number }

/** 一条证据 → 一行:编号 | 主体 | 字段=数值单位 | 期间 | 备注 */
export function evidenceLine(r: Obj): string {
  const subject = typeof r.symbol === "string" && r.symbol !== "MARKET" ? r.symbol : "";
  const unit = typeof r.unit === "string" && r.unit !== "n/a" ? r.unit : "";
  const value = typeof r.value === "string" ? r.value : JSON.stringify(r.value ?? null);
  return [r.id, subject, `${String(r.field ?? "")}=${value}${unit}`, r.period, r.note]
    .filter((x) => typeof x === "string" && x !== "").join(" | ");
}

const clip = (v: unknown) => (typeof v === "string" ? v : "").replace(/\s+/g, " ").slice(0, 200);
const compactErrors = (v: unknown) => (Array.isArray(v) ? v.slice(0, 5).map((e) => {
  const o = obj(e);
  return o ? { ...(o.source ? { source: clip(o.source) } : {}), error: clip(o.error) } : clip(e);
}) : []);

/** 外层状态(状态、时间、出错):摘要和明细两种样子都带 */
function header(top: Obj, env: Obj): Obj {
  const extra = obj(env.extra) ?? {};
  const asOf = typeof extra.as_of === "string" ? extra.as_of : typeof extra.date === "string" ? extra.date : undefined;
  const errors = compactErrors(env.errors);
  return {
    status: env.status,
    ...(typeof env.symbol === "string" && env.symbol ? { symbol: env.symbol } : {}),
    ...(asOf ? { as_of: asOf } : {}),
    ...(typeof top.fetched_at === "string" ? { fetched_at: top.fetched_at } : typeof env.fetched_at === "string" ? { fetched_at: env.fetched_at } : {}),
    ...(top.cached === true ? { cached: true } : {}),
    ...(top.stale === true ? { stale: true } : {}),
    ...(errors.length ? { errors } : {}),
    ...(Array.isArray(env.missing) && env.missing.length ? { missing: env.missing.slice(0, 20) } : {}),
    ...(typeof extra.degraded === "string" ? { degraded: extra.degraded } : {}),
  };
}

/** 一条是否匹配关键词:主体、字段、备注、记录键、文字数值、期间里含任一关键词 */
function matches(r: Obj, words: string[]): boolean {
  if (!words.length) return true;
  const hay = [r.symbol, r.field, r.note, r.record_key, r.value, r.period].filter((x) => typeof x === "string").join(" ").toLowerCase();
  return words.some((w) => hay.includes(w));
}

function presentDetail(top: Obj, env: Obj, rows: Obj[], detail: FetchDetail, maxChars: number): unknown {
  const words = [...new Set((detail.match ?? []).map((w) => w.trim().toLowerCase()).filter(Boolean))];
  const limit = Math.max(1, Math.min(DETAIL_MAX, Math.floor(detail.limit ?? DETAIL_DEFAULT)));
  const hit = rows.filter((r) => matches(r, words));
  const head = { ...header(top, env), total: rows.length, matched: hit.length, ...(words.length ? { match: words } : {}) };
  let budget = maxChars - size(head) - 400;
  const shown: string[] = [];
  let cut = false;
  for (const r of hit.slice(0, limit)) {
    const line = evidenceLine(r);
    budget -= size(line) + 1;
    if (budget < 0) { cut = true; break; }
    shown.push(line);
  }
  const note = !hit.length
    ? "没有匹配关键词的条目；换个关键词（名称、代码或字段名）再试，不要当成没有数据。"
    : hit.length > shown.length
      ? `匹配到 ${hit.length} 条，只给了前 ${shown.length} 条${cut ? "（字数到上限）" : `（limit=${limit}）`}；总数以 matched 为准，要更多就换更具体的关键词。`
      : "";
  return { ...head, rows: shown, ...(note ? { rows_note: note } : {}) };
}

/** 取数工具的结果 → 交给模型的样子(见文件头) */
export function presentFetchResult(result: unknown, maxChars: number, detail?: FetchDetail): unknown {
  const top = obj(result);
  const env = obj(top?.envelope);
  if (!top || !env) return result;
  const rawRows = Array.isArray(env.evidence) ? env.evidence : null;
  const objectRows = (rawRows ?? []).filter((r): r is Obj => obj(r) !== null);
  const extra = obj(env.extra);
  const text = typeof extra?.text === "string" && extra.text.trim() ? extra.text : null;

  if (detail) return presentDetail(top, env, objectRows, detail, maxChars);

  if (text) {
    const head = { ...header(top, env), evidence_count: rawRows?.length ?? 0, hint: SUMMARY_HINT };
    const room = maxChars - size(head) - 200;
    if (size(text) <= room) return { ...head, text };
    // 摘要本身放不下:按字截到上限(中文转义前后一样长,换行算两个字)
    let n = Math.max(0, room - 60);
    while (n > 0 && size(text.slice(0, n)) > room - 60) n = Math.floor(n * 0.9);
    return { ...head, text: `${text.slice(0, n)}……（摘要太长，后面没给；要看哪部分用 detail 按关键词取）` };
  }

  // 没有摘要:逐条明细。有明细时附加信息里的大块结构不给(和明细重复)
  const omitted: string[] = [];
  const cleanExtra: Obj = {};
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (EXTRA_INTERNAL.has(k)) continue;
    if (objectRows.length && size(v) > EXTRA_KEY_MAX) { omitted.push(k); continue; }
    cleanExtra[k] = v;
  }
  const shell = (rows: unknown[] | null, shared: Obj, truncated?: { shown: number; total: number }, extraOverride?: Obj) => {
    const envelope: Obj = {};
    for (const [key, value] of Object.entries(env)) {
      if (key === "evidence") continue;
      envelope[key] = key === "extra" && extra ? (extraOverride ?? cleanExtra) : value;
    }
    return {
      envelope: {
        ...envelope,
        ...(omitted.length ? { extra_omitted: { keys: omitted, note: "附加信息里这些大块结构和逐条明细重复，没有给。" } } : {}),
        ...(Object.keys(shared).length ? { evidence_shared: shared } : {}),
        ...(rows ? { evidence: rows } : {}),
        ...(truncated ? { evidence_truncated: { ...truncated, note: TRUNCATED_NOTE } } : {}),
      },
      ...("cached" in top ? { cached: top.cached } : {}),
      ...("fetched_at" in top ? { fetched_at: top.fetched_at } : {}),
      ...(top.stale === true ? { stale: true } : {}),
    };
  };
  const allObjects = objectRows.length === (rawRows?.length ?? 0);
  const { shared, rows } = rawRows && allObjects ? hoistShared(objectRows) : { shared: {}, rows: (rawRows ?? []) as Obj[] };
  const full = shell(rawRows ? rows : null, shared);
  if (size(full) <= maxChars) return full;
  const largest = (fits: (n: number) => boolean, total: number) => {
    let lo = 0, hi = total;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(mid)) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
  if (!rows.length) {
    // 没有逐条明细、内容在附加信息的列表里:最大的那个列表按条裁
    const key = Object.entries(cleanExtra).filter(([, v]) => Array.isArray(v)).sort((a, b) => size(b[1]) - size(a[1]))[0]?.[0];
    if (!key) return full;
    const list = cleanExtra[key] as unknown[];
    const cutExtra = (n: number): Obj => ({ ...cleanExtra, [key]: list.slice(0, n), [`${key}_truncated`]: { shown: n, total: list.length, note: TRUNCATED_NOTE } });
    const n = largest((m) => size(shell(rawRows ? [] : null, shared, undefined, cutExtra(m))) <= maxChars, list.length);
    return shell(rawRows ? [] : null, shared, undefined, cutExtra(n));
  }
  // 放不下:二分找最多能放几条(带上截断说明一起量)
  const n = largest((m) => size(shell(rows.slice(0, m), shared, { shown: m, total: rows.length })) <= maxChars, rows.length);
  return shell(rows.slice(0, n), shared, { shown: n, total: rows.length });
}
