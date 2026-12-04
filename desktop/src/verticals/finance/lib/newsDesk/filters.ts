import type { DeskItem } from "../../../../../../orchestrator/src/finance/contract/news.ts";

export type FlashMode = "all" | "important" | "mine" | "hot";
export const FLASH_MODES: { key: FlashMode; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "important", label: "重要" },
  { key: "mine", label: "和我的票有关" },
  { key: "hot", label: "今日强势题材" },
];

/**
 * 快讯筛选。全部在本机做：「我的票」的代码（自选 + 持仓）只在浏览器里比对，不发给服务端、不进 AI。
 * - 重要：源站标了要闻（财联社 A/B 档、东财红标、见闻头条），或被两个以上来源同时发
 * - 和我的票有关：点名了自选或持仓里的票
 * - 今日强势题材：打上的题材今天有涨停
 */
export function filterFlash(items: DeskItem[], opts: { mode: FlashMode; theme?: string | null; q?: string; mine?: ReadonlySet<string> }): DeskItem[] {
  const q = (opts.q ?? "").trim();
  return items.filter((it) => {
    if (opts.mode === "important" && !(it.important || it.also.length > 0)) return false;
    if (opts.mode === "mine" && !it.stocks.some((s) => opts.mine?.has(s.code))) return false;
    if (opts.mode === "hot" && !it.themes.some((t) => (t.limit_up ?? 0) > 0)) return false;
    if (opts.theme && !it.themes.some((t) => t.name === opts.theme)) return false;
    if (q && !`${it.title}\n${it.content}`.includes(q) && !it.stocks.some((s) => s.name.includes(q) || s.code === q) && !it.themes.some((t) => t.name.includes(q))) return false;
    return true;
  });
}

/** 比 seen 晚到的条数（「新到 N 条」） */
export function newerThan(items: DeskItem[], seen: string | null): number {
  if (!seen) return 0;
  return items.filter((i) => i.time > seen).length;
}

export type AnnCategory = "业绩" | "重大事项" | "风险提示" | "增减持" | "停复牌" | "其他";
export const ANN_CATEGORIES: AnnCategory[] = ["业绩", "重大事项", "风险提示", "增减持", "停复牌", "其他"];
const ANN_RULES: [AnnCategory, RegExp][] = [
  ["停复牌", /停牌|复牌/],
  ["风险提示", /风险提示|异常波动|严重异常|退市|立案|处罚|监管函|问询函|关注函|警示函|诉讼|仲裁|冻结|违规|\*ST|终止上市/],
  ["增减持", /增持|减持|回购|股份变动|权益变动|质押|解除质押|解禁|限售股/],
  ["业绩", /业绩|年度报告|半年度报告|季度报告|年报|半年报|季报|快报|预告|利润分配|分红/],
  ["重大事项", /重大|合同|中标|收购|并购|重组|资产|投资|募集|发行|定增|合作|协议|项目|对外担保|关联交易/],
];

/** 按公告标题和东财给的类型分档，规则从上到下第一个命中的算（停复牌、风险提示优先） */
export function annCategory(title: string, type = ""): AnnCategory {
  const text = `${type} ${title}`;
  for (const [cat, re] of ANN_RULES) if (re.test(text)) return cat;
  return "其他";
}
