/**
 * 复盘页的「当日题材」按题材线数（纯函数，有单测）。
 *
 * 为什么：复盘页原来按单个涨停原因标签数，题材页按题材线数，同一天说出两条主线 ——
 * 2026-12-21 复盘写「数据安全 12 家」，题材页写「机器人 21 只」。12-03 至 12-24 这 16 个交易日里有 7 天排第一的不是同一条，
 * 其余 9 天是同一条、按单个标签数的只数大多只有一半左右（12-24 是 19 家和 36 家）。
 * 现在复盘的首屏一句话、题材热力、题材强度、当日题材、看板、分享图都用这一份，和题材页是同一份排行（theme_lines.ts）；AI 复盘的资料也从这里取（review_lines.ts）。
 *
 * 每条线的读数全从连板天梯来：今天几只、首板连板、最高板、首封末封看当天的名单；昨天的票今天去哪了，天梯里逐只写着
 * （接着涨停、炸板、跌停、没涨停）。2026-11-30 至 12-24 的 304 个题材节点逐个核过，单个标签这样推出来的八项和取数层的题材树全都一样。
 * 状态词的规则也和取数层同一套（.agents/skills/data-access/scripts/sources/shortline_themes.py 的 `_state_of`），
 * 只有「昨天没有」分得更细：窗口里前几天有过的写「隔几天回流」，不写成「今日新出现」。
 */
import { factsOf, followOf, LINE_RULE, type LadderStockView, type LadderView, type LineBook, type LineRow } from "./theme_lines.ts";

/** 题材树的一个节点，和取数层题材树（cn_shortline_themes）同一个形状，多带「并了哪些标签」 */
export interface LineNode {
  tag: string; tags: string[]; state: string;
  limit_up: number; first_boards: number; consec_boards: number; highest: number;
  broken: number; limit_down: number; broken_rate: number | null;
  first_seal: string | null; last_seal: string | null;
  prev_members: number; prev_still_up: number; prev_broken_or_down: number; continuation_rate: number | null;
  members: { code: string; name: string; boards: number; label?: string; first_seal: string | null; broken_times: number | null }[];
  /** 「炸 N」是哪几只：昨天涨停、今天炸板的 */
  broken_members: { code: string; name: string }[];
}

/** 列当天前几条、另补几条昨天有今天没再涨停的：和取数层题材树列的条数一样 */
export const LINES_SHOWN = 10, FADED_SHOWN = 6;

export const LINE_TREE_NOTE = `${LINE_RULE}列出当天前 ${LINES_SHOWN} 条，另补最多 ${FADED_SHOWN} 条昨天有、今天没再涨停的。`;

type Counts = Pick<LineNode, "limit_up" | "first_boards" | "highest" | "prev_members" | "continuation_rate" | "broken_rate">;

/** 状态词。known = 昨天那份名单每只都有涨停原因（有缺的，昨天没有就说不准）；back = 窗口里前几天有过时的说法 */
export function stateOf(n: Counts, { hasPrev, known, back }: { hasPrev: boolean; known: boolean; back?: string }): string {
  if (!hasPrev) return "无昨日题材数据";
  if (!n.limit_up && n.prev_members) return "昨日题材未再涨停";
  if (!n.prev_members) return known ? back || "今日新出现" : "昨日覆盖样本未见";
  if (n.continuation_rate != null && n.continuation_rate <= 0.15 && n.limit_up <= 2) return "接力断档";
  if ((n.broken_rate ?? 0) >= 0.5) return "分歧加大";
  // 扩散 = 涨停的比昨天多、还有新面孔
  if (n.limit_up >= 4 && n.first_boards >= 2 && n.limit_up > n.prev_members) return "扩散中";
  if (n.highest >= 3 && n.limit_up <= 2) return "高标独活";
  // 掉了一半以上：以前也写「维持」，2026-12-25 机器人 36 只变 4 只看着像没变。昨天不到 4 只的一两只来去不算
  if (n.prev_members >= 4 && n.limit_up * 2 <= n.prev_members) return "降温";
  return n.continuation_rate != null && n.continuation_rate >= 0.5 ? "延续" : "维持";
}

const round = (n: number) => Math.round(n * 1000) / 1000;

const stocksIn = (ladder: LadderView) => new Map((ladder.levels ?? []).flatMap(l => l.stocks.map(s => [s.code, s] as const)));

/** 一条线（或一个标签）当天的全部读数 */
export function lineNode(row: LineRow, book: LineBook, ladder: LadderView, stocks: ReadonlyMap<string, LadderStockView> = stocksIn(ladder)): LineNode {
  const tags = book.tagsOf(row.tag) ?? [row.tag], today = book.days.at(-1)!, prev = book.days.at(-2);
  const now = factsOf(tags, today)!;
  const members = now.codes.flatMap(code => {
    const s = stocks.get(code);
    return s ? [{ code, name: s.name, boards: Math.max(1, s.boards), label: s.label, first_seal: s.first_seal || null, broken_times: s.broken_times ?? null }] : [];
  });
  const seals = members.flatMap(m => m.first_seal ? [m.first_seal] : []).sort();
  // 昨天的票今天去哪了。昨天的名单、或它们今天的去向有一样没取到，就整段当没有昨天的数，不写成 0 只延续
  const before = factsOf(tags, prev), follow = before ? followOf(before.codes, prev!.date, ladder) : null;
  const broken = follow?.broken.length ?? 0, down = follow?.down.length ?? 0, attempts = now.count + broken;
  const counts = {
    limit_up: now.count, first_boards: now.firstBoards, consec_boards: now.consecBoards, highest: now.highest,
    broken, limit_down: down, broken_rate: attempts ? round(broken / attempts) : null,
    prev_members: follow?.total ?? 0, prev_still_up: follow?.up ?? 0, prev_broken_or_down: broken + down,
    continuation_rate: follow?.total ? round(follow.up / follow.total) : null,
  };
  return {
    tag: row.tag, tags, ...counts,
    state: stateOf(counts, { hasPrev: Boolean(follow), known: !prev?.unknown, back: /^隔 \d+ 天回流/.exec(row.status)?.[0] }),
    first_seal: seals[0] ?? null, last_seal: seals.at(-1) ?? null, members, broken_members: follow?.broken ?? [],
  };
}

export interface LineTree {
  source_note: string;
  /** 全部题材数（含昨天有、今天一只没有的），和其中今天有涨停的 */
  tag_count: number; theme_count_today: number;
  themes: LineNode[];
  /** 第一条线占当天全部涨停的比例 */
  concentration: number | null;
}

/** 题材线的排行 → 题材树的形状（面板、一句话、分享图读的都是这个形状）。tree = 取数层那份，只留它的覆盖说明 */
export function lineTree<T extends object>(book: LineBook, ladder: LadderView, tree: T): T & LineTree {
  // 收购、回购这类公司自己的事不算方向，和题材页一样不排
  const rows = book.rows.filter(r => !r.event);
  const up = rows.filter(r => r.today > 0 && !r.inside), faded = rows.filter(r => !up.includes(r));
  const stocks = stocksIn(ladder);
  const total = book.days.at(-1)!.total;
  return {
    ...tree, source_note: LINE_TREE_NOTE, tag_count: rows.length, theme_count_today: up.length,
    themes: [...up.slice(0, LINES_SHOWN), ...faded.slice(0, FADED_SHOWN)].map(r => lineNode(r, book, ladder, stocks)),
    concentration: up[0] && total ? round(up[0].today / total) : null,
  };
}
