import type { Excerpt } from "./MarketReviewExcerpt.tsx";
import { money, moneySigned, pctSigned, ratePct } from "../lib/journal.ts";
import { breakdown, dimensions, type Dimension, type PatternItem, type Profile, type TradingSignals } from "./tradeProfile.ts";

export interface Finding { heading: string; body: string; question: string; dimension: Dimension; group?: string }
const minGroup = 10;
const sample = (count: number) => count < minGroup ? "样本少，只描述这段记录。" : "";

/** 所有个性化句子只插入已复算的读数，追问不包含下一笔操作建议。 */
export function findings(p: Profile, hide: boolean): Finding[] {
  if (!p.count) return [];
  const out: Finding[] = [];
  const g = p.top;
  if (g) {
    const tied = breakdown(p.items, "pattern").filter(i => i.label !== "资料不足" && i.count === g.count);
    const label = tied.length > 1 ? tied.map(i => i.label).join("、") : g.label;
    out.push({
      heading: tied.length > 1 ? "出现次数相同的主要模式" : "最常见的入场模式",
      body: label + (tied.length > 1 ? "各" : "") + "有 " + g.count + " 轮，占已识别交易的" +
        (tied.length > 1 ? "比例各为 " : " ") + ratePct(g.count / p.recognized) + "。" +
        (tied.length > 1 ? "" : "这组平均每轮 " + pctSigned(g.avg) + "。") + sample(g.count),
      question: "同样的成交位置，在你的计划里是否对应同一种买入理由？",
      dimension: "pattern", group: tied.length === 1 ? g.label : undefined,
    });
  } else {
    const most = breakdown(p.items, "behavior")[0]!;
    out.push({ heading: "从成交节奏看", body: "入场行情不足，暂不判断打板或接力。按买入节奏看，" +
      most.label + "有 " + most.count + " 轮，平均每轮 " + pctSigned(most.avg) + "。",
      question: "回看同一只股票的多笔成交，哪些是拆单成交，哪些是后续主动再买？", dimension: "behavior", group: most.label });
  }
  if (!hide && p.review.largest && p.count > 1 && p.review.withoutLargest !== null) {
    const l = p.review.largest;
    out.push({ heading: "单轮影响有多大",
      body: l.date + " 入场的 " + (l.name || l.symbol) + " 净盈亏 " + moneySigned(l.realized_pnl) +
        " 元。剔除这一轮，其余 " + (p.count - 1) + " 轮合计 " + moneySigned(p.review.withoutLargest) + " 元。",
      question: "这轮影响大，主要来自涨跌幅，还是当时的投入规模？", dimension: "month", group: l.date.slice(0, 7) });
  } else if (p.avgGain !== null && p.avgLoss !== null) {
    out.push({ heading: "一次赚多少，亏多少", body: "盈利轮次平均 " + pctSigned(p.avgGain) + "，亏损轮次平均 " +
      pctSigned(p.avgLoss) + "。每轮等权计算。", question: "回看亏损幅度大的交易，当时的退出理由和最初预想是否一致？", dimension: "exit" });
  }
  // 先按样本数选取可比的两组，避免只挑极值。每个格子样本不足时宁可不比较。
  const cross = breakdown(p.items, "pattern").filter(x => x.label !== "资料不足").map(x => ({
    name: x.label, groups: breakdown(x.items, "mood").filter(m => m.label !== "情绪未知" && m.count >= minGroup),
  })).find(x => x.groups.length > 1);
  if (cross) {
    const [a, b] = cross.groups;
    out.push({ heading: "同一模式，不同市场情绪",
      body: cross.name + "中，前日情绪为" + a!.label + "的 " + a!.count + " 轮平均 " + pctSigned(a!.avg) +
        "，" + b!.label + "的 " + b!.count + " 轮平均 " + pctSigned(b!.avg) + "。只列样本较多的两组，不能据此判断因果。",
      question: "两组的入场位置和持有天数是否也有差异？", dimension: "pairing" });
  } else if (p.weak) {
    out.push({ heading: "值得回看的入场模式", body: "除最常见的模式外，在至少 " + minGroup + " 轮的其他模式中，" + p.weak.label +
      "平均收益率最低，" + p.weak.count + " 轮平均 " + pctSigned(p.weak.avg) + "。",
      question: "亏损是否集中在个别月份或同一种情绪下？", dimension: "pattern", group: p.weak.label });
  } else if (p.matched) {
    out.push({ heading: "与战法候选的交集", body: "有名单可比的 " + p.covered + " 轮中，" + p.matched +
      " 轮与至少一套预设的次日候选重合。每轮只算一次。", question: "同一只股票入选多套战法时，你当时关注的是哪项特征？", dimension: "tactic" });
  } else if (p.withMood) {
    out.push({ heading: "市场情绪的覆盖范围", body: "有 " + p.withMood + " 轮能查到入场前一交易日的市场情绪。同一模式下还缺少两组各十轮的可比记录。",
      question: "当时的市场强弱和你事后记得的一致吗？", dimension: "mood" });
  }
  return out;
}

export const method = "按首次买入日归组，只计完整清仓的 A 股交易。净额已扣费，不含分红。胜率按每轮收益率计算，持平不进分母。平均收益率按轮等权。";
export const caveat = "同一轮可与多套预设重合，不能跨战法累加。候选重合不代表按该战法执行。历史统计不代表未来收益，不构成投资建议。";

/** 在样本最多且有盈亏两方的同一模式下，各取最近的一个例子，不挑最大涨跌。 */
export function reviewPair(p: Profile) {
  for (const g of breakdown(p.items, "pattern")) {
    if (g.label === "资料不足") continue;
    const win = g.items.find(i => i.row.pnl_pct > 0 && i.market?.prev_date);
    const loss = g.items.find(i => i.row.pnl_pct < 0 && i.market?.prev_date);
    if (win && loss) return [win, loss];
  }
  return [];
}

/** 两例限定为「最近盈利、最近亏损」。差值基于卡片显示的百分数，便于按原读数复核。 */
export function contrast(pair: PatternItem[]) {
  const [win, loss] = pair;
  if (!win || !loss) return "";
  const observations: string[] = [];
  if (win.mood !== "情绪未知" && loss.mood !== "情绪未知") {
    observations.push(win.mood === loss.mood ? "两次入场前一日的市场情绪都是" + win.mood
      : "盈利这轮入场前一日的情绪为" + win.mood + "，亏损这轮为" + loss.mood);
  }
  const common = win.signal?.hits.filter(h => loss.signal?.hits.some(other => h.id === other.id)) ?? [];
  if (common.length) observations.push("两轮交易在各自入场前一日都与 " + common.length + " 套相同预设的候选重合");
  if (win.relative != null && loss.relative != null) {
    const diff = Math.round(win.relative * 100) - Math.round(loss.relative * 100);
    observations.push(diff === 0 ? "两轮首日买入均价相对前收的涨跌幅相同"
      : "与亏损这轮相比，盈利这轮的买入均价相对前收" + (diff > 0 ? "高 " : "低 ") + (Math.abs(diff) / 100).toFixed(2) + " 个百分点");
  }
  if (win.row.hold_days != null && loss.row.hold_days != null && win.row.hold_days !== loss.row.hold_days) {
    observations.push("盈利这轮持有 " + win.row.hold_days + " 个交易日，亏损这轮持有 " + loss.row.hold_days + " 个交易日");
  }
  return observations.length ? observations.join("。") + "。两例仅供复核，不能说明盈亏原因。" : "这两轮的入场依据和退出理由有什么不同？";
}

export function caseMetrics(i: PatternItem) {
  const m = i.market;
  return [
    "前日情绪 " + i.mood + (m?.prev_emotion_index != null ? " " + m.prev_emotion_index + " 分" : ""),
    "入场前五日 " + pctSigned(m?.prev_5d_pct),
    "首日买入均价相对前收 " + pctSigned(i.relative),
    i.behavior + " · " + i.exit,
    i.signal ? i.signal.hits.length ? "重合预设 " + i.signal.hits.map(h => h.name).join("、") : "未与预设候选重合" : "缺战法对照",
  ];
}

export function reportText(p: Profile, index: TradingSignals | null, excerpts?: Map<string, Excerpt>) {
  const lines = [
    "个人交易分析报告", "入场区间 " + p.range.start + " 至 " + p.range.end, method,
    p.count + " 轮完整清仓，" + p.review.wins + " 胜、" + p.review.losses + " 负、" + p.review.flat + " 平。胜率 " +
      ratePct(p.rate) + "，净盈亏 " + moneySigned(p.net) + " 元，平均每轮 " + pctSigned(p.avg) + "。",
    "费用合计 " + money(p.allFees) + " 元，" + p.review.estimated + " 轮含费用估算。",
    "识别入场模式 " + p.recognized + " 轮，有前日情绪 " + p.withMood + " 轮，有战法对照 " + p.covered + " 轮。",
    "未计入完整交易的轮次  " + Object.entries(p.review.excluded).map(([k, n]) => k + " " + n).join("，"),
    ...findings(p, false).flatMap(f => ["", f.heading, f.body, f.question]),
    "", "战法候选按前一交易日收盘名单比对。入场模式的分类优先顺序为涨停价成交、前日板位、首日买入均价相对前收的位置。",
    index ? "预设候选对照区间 " + index.start + " 至 " + index.end : "预设战法名单未加载。", caveat,
  ];
  const pair = reviewPair(p);
  if (pair.length) {
    lines.push("", "同一模式的两次入场 · " + pair[0]!.pattern, "各取最近一轮盈利和亏损。", contrast(pair));
    for (const i of pair) {
      const date = i.market!.prev_date!;
      lines.push(i.row.date + " " + (i.row.name || i.row.symbol) + " " + pctSigned(i.row.pnl_pct), caseMetrics(i).join("，"));
      const review = excerpts?.get(date);
      if (review?.state === "ready") {
        lines.push("前一交易日 " + date + " 的 AI 市场复盘，生成于北京时间 " + review.generated + "，仅供事后参考。");
        for (const para of review.paragraphs) {
          lines.push(para.title + "  " + para.headline, ...para.sources.map(s => "[" + s.id + "] " + s.line));
        }
      }
    }
  }
  for (const [dimension, name] of Object.entries(dimensions)) {
    lines.push("", name, "分组\t轮数\t胜率\t平均收益率\t净盈亏（元）");
    for (const g of breakdown(p.items, dimension as Dimension)) {
      lines.push([g.label, g.count, ratePct(g.rate), pctSigned(g.avg), moneySigned(g.net), sample(g.count)].join("\t"));
    }
  }
  const hits = new Map(p.items.flatMap(i => i.signal?.hits.map(h => [h.name, h.hash] as const) ?? []));
  if (hits.size) lines.push("", "重合预设的规则指纹", ...[...hits].map(([name, hash]) => name + "  " + hash));
  return lines.join("\n");
}
