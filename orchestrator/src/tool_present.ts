/**
 * 对话里取数结果交给模型看的样子。
 *
 * 一份取数结果的大头是 evidence:每一条都重复带着来源、取数时间、端点说明、原始文件位置等元数据,
 * 真正每条不同的只有编号、字段、数值、单位、期间和备注。整份原样交出去,行数多的数据源一次能上十万字,
 * 超过单次上限就整份拒给,模型只好在回答里写「取不到」。这里做两件事:
 *  1. 所有条目都相同的字段提到 `evidence_shared` 里只写一次;本机路径、原始文件位置、子进程输出这类
 *     模型用不上的内部信息不交出去。数值、编号、备注一个不少。
 *  2. 仍超过上限时只给前面若干条,并在 `evidence_truncated` 里写明给了几条、一共几条,
 *     要求不要拿给出的条数当总数。`extra.text`(整份摘要)放得下就照旧给。
 * 只改交给模型的文本;来源面板、失败判定、快照都还按原始结果算。
 */

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Obj : null);

/** 每条证据里对话用不上的内部字段(研究线程要拿 raw_ref 喂序列计算,那边不去掉,见 compactEnvelopeText) */
const ROW_INTERNAL: ReadonlySet<string> = new Set(["raw_ref"]);
/** 附加信息里模型用不上的内部字段(原始文件清单、绑定方式、运行环境版本、子进程报错尾巴) */
const EXTRA_INTERNAL = new Set(["raw_files", "raw_binding", "provenance", "traceback_tail"]);

const same = (a: unknown, b: unknown) => a === b || (typeof a === "object" && JSON.stringify(a) === JSON.stringify(b));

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

const TRUNCATED_NOTE = "条目太多，只给了前面这些；总数以 total 为准，不要拿给出的条数当总数。整份摘要见 extra.text（若有）。";

/** 取数工具的结果 → 交给模型的样子(见文件头) */
export function presentFetchResult(result: unknown, maxChars: number): unknown {
  const top = obj(result);
  const env = obj(top?.envelope);
  if (!top || !env) return result;
  const rawRows = Array.isArray(env.evidence) ? env.evidence : null;
  const cleanEnv = envelopeShell(env);
  const shell = (rows: unknown[] | null, shared: Obj, truncated?: { shown: number; total: number }) => ({
    envelope: {
      ...cleanEnv,
      ...(Object.keys(shared).length ? { evidence_shared: shared } : {}),
      ...(rows ? { evidence: rows } : {}),
      ...(truncated ? { evidence_truncated: { ...truncated, note: TRUNCATED_NOTE } } : {}),
    },
    ...("cached" in top ? { cached: top.cached } : {}),
    ...("fetched_at" in top ? { fetched_at: top.fetched_at } : {}),
    ...(top.stale === true ? { stale: true } : {}),
  });
  if (!rawRows) return shell(null, {});
  const objectRows = rawRows.every((r) => obj(r) !== null);
  const { shared, rows } = objectRows ? hoistShared(rawRows as Obj[]) : { shared: {}, rows: rawRows as Obj[] };
  const full = shell(rows, shared);
  if (JSON.stringify(full).length <= maxChars) return full;
  // 放不下:二分找最多能放几条(带上截断说明一起量)
  const fits = (n: number) => JSON.stringify(shell(rows.slice(0, n), shared, { shown: n, total: rows.length })).length <= maxChars;
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid; else hi = mid - 1;
  }
  return shell(rows.slice(0, lo), shared, { shown: lo, total: rows.length });
}
