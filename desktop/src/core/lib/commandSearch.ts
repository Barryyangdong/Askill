/**
 * 命令面板的过滤和排序（纯函数）。
 *
 * 一条候选有名字、副标题（代码）、关键词（拼音首字母、别名）。打分：
 *   完全相同 100 > 开头相同 80 > 关键词开头相同 70 > 包含 50 > 按顺序出现（子序列）20。
 * 最近访问过的加分（越近越多），所以「最近访问排在最前」在有输入时也成立。
 * 分组顺序固定，组内按分数排；没有输入时只给「最近」和常用项。
 *
 * 🔴 Core：不认识任何行业对象，分组名由调用方给。
 */

export interface CommandItem {
  id: string;
  group: string;
  label: string;
  sub?: string;
  keywords?: string[];
  /** 最近一次访问的时间戳（ms）；没访问过不填 */
  recentAt?: number;
  /** 后端搜出来的候选：后端已经按代码 / 名称 / 拼音匹配过，前端不再过滤 */
  prematched?: boolean;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, "");

function textScore(text: string, q: string): number {
  const t = norm(text);
  if (!t || !q) return 0;
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  if (t.includes(q)) return 50;
  let i = 0;
  for (const ch of t) { if (ch === q[i]) i += 1; if (i === q.length) return 20; }
  return 0;
}

/** 一条候选对这个输入的分数；0 = 不匹配 */
export function scoreItem(item: CommandItem, query: string, now = Date.now()): number {
  const q = norm(query);
  let best = 0;
  if (!q) best = 1;
  else if (item.prematched) best = 60;
  else {
    best = Math.max(textScore(item.label, q), textScore(item.sub ?? "", q));
    for (const k of item.keywords ?? []) {
      const s = textScore(k, q);
      best = Math.max(best, s === 100 ? 90 : s === 80 ? 70 : s);
    }
  }
  if (!best) return 0;
  if (item.recentAt) {
    const hours = Math.max(0, (now - item.recentAt) / 3_600_000);
    best += Math.max(5, 30 - Math.log2(1 + hours) * 3);
  }
  return best;
}

export interface CommandGroup<T extends CommandItem> { group: string; items: T[] }

/**
 * 过滤 + 排序 + 分组。`order` 是分组顺序；每组最多 `limit` 条。
 * 同一 id 出现多次（最近 + 搜索结果）只留分高的那条。
 */
export function rankCommands<T extends CommandItem>(items: T[], query: string, order: string[], limit = 6, now = Date.now()): CommandGroup<T>[] {
  const best = new Map<string, { item: T; score: number }>();
  for (const item of items) {
    const score = scoreItem(item, query, now);
    if (!score) continue;
    const key = `${item.group}\u0000${item.id}`;
    const prev = best.get(key);
    if (!prev || score > prev.score) best.set(key, { item, score });
  }
  const groups = new Map<string, { item: T; score: number }[]>();
  for (const x of best.values()) {
    const list = groups.get(x.item.group) ?? [];
    list.push(x);
    groups.set(x.item.group, list);
  }
  const out: CommandGroup<T>[] = [];
  const names = [...order, ...[...groups.keys()].filter((g) => !order.includes(g))];
  for (const g of names) {
    const list = groups.get(g);
    if (!list?.length) continue;
    list.sort((a, b) => b.score - a.score || (b.item.recentAt ?? 0) - (a.item.recentAt ?? 0));
    out.push({ group: g, items: list.slice(0, limit).map((x) => x.item) });
  }
  return out;
}

/** 分组展开成一条列表（上下键在里面走） */
export const flattenGroups = <T extends CommandItem>(groups: CommandGroup<T>[]): T[] => groups.flatMap((g) => g.items);
