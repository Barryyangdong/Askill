/**
 * 一只票在那天的题材线里的位置(纯函数):它的涨停原因落在哪几条线、那条线几只涨停、排第几、最高几板。
 * 个股档案、多空辩论的资料、游资看票都从这里拿,和复盘页、题材页说的是同一条线、同一个名次。
 *
 * 为什么不按单个涨停原因标签找:2026-12-25 全市场最高的广东鸿图(4 板)原因写的是「机器人关节模组壳体」,
 * 单个标签的排行里没有这个叫法,档案里写着「没有对应的题材」,其实它就是「机器人」这条线的最高标。
 */
import type { DossierTheme } from "../contract/stock.ts";
import { rankedLines, type DayLines } from "./theme_line_day.ts";
import { lineNode } from "./theme_line_tree.ts";

/** 那天有涨停的线里,这只所在的(它当天涨停)或它最近一次涨停的原因所在的(lastTags);都没有 = 空 */
export function stockLines(got: DayLines, symbol: string, lastTags: readonly string[]): DossierTheme[] {
  const { book, ladder } = got, up = rankedLines(got);
  const own = book.days.at(-1)!.stocks.find((s) => s.code === symbol);
  const label = ladder.levels?.flatMap((l) => l.stocks).find((s) => s.code === symbol)?.label;
  const tags = own ? own.tags : lastTags, home = (tag: string) => book.parentOf(tag) ?? tag;
  const out: DossierTheme[] = [];
  for (const name of new Set(tags.map(home))) {
    const row = book.all.find((r) => r.tag === name);
    // 它自己在的线整条并在更大的线里时,更大的那条已经列着(它的票都在里面)
    if (!row?.today || row.event || (own && row.inside)) continue;
    const node = lineNode(row, book, ladder), via = tags.filter((t) => t !== name && home(t) === name);
    out.push({
      tag: name, ...(via.length ? { via } : {}), limit_up: node.limit_up,
      rank: row.inside ? null : 1 + up.filter((x) => x.today > row.today).length, of: up.length, ...(row.inside ? { inside: row.inside } : {}),
      highest: node.highest, state: node.state,
      member: own ? { boards: own.boards, label: label || `${own.boards}板` } : null, is_top: !!own && own.boards >= node.highest,
    });
  }
  return out.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || b.limit_up - a.limit_up);
}
