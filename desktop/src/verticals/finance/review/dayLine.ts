/**
 * 首屏那一句话：把这一天的盘面串成一行 —— 大盘、主线、最高板、接力、亏钱面。
 * 例：「偏强 上证指数 +0.34%，成交额比 20 日均量低 18.0% · 主线 机器人 36 家涨停（昨 4 家），占全部涨停 58%，扩散中
 *      · 最高 3 板 广东鸿图（昨 5 板） · 接力有溢价 昨涨停今中位 +1.98%，红盘 59% · 跌停 14 家 昨涨停 3 只跌停」
 *
 * 和指标带的分工：指标带给数，这一行把数连成话（大盘怎么样、主线是谁、最高板是谁、昨天的涨停股今天赚不赚钱）。
 * 程序按固定规则拼，只陈述已经发生的读数，不判断明天；缺数的段整段省略，不用 0 顶上。
 * 规则原文是 DAY_LINE_RULES，界面的 ⓘ 里原样展示。
 */
import { breadthLabelOf } from "./conclusion.ts";
import { isMain, MAIN_FEW, MAIN_MIN, MAIN_SHARE } from "../../../../../orchestrator/src/finance/shortline/theme_lines.ts";

/** 这一句要用到的读数（FeedReadings 的一部分；带 ? 的两项没给就不写那半句） */
export interface DayLineInput {
  breadthLabel: string | null; upShare: number | null;
  indexName: string | null; indexPct: number | null; volVsMa20: number | null;
  topTheme: string | null; topThemeCount: number | null; themeConcentration: number | null; topThemeState?: string | null;
  /** 这条线前一交易日的涨停家数；没给、是 0 就不括注 */
  topThemePrev?: number | null;
  highest: number | null; highestPrev: number | null; highestName: string | null; highestCount?: number | null;
  moneyMedian: number | null; moneyRedRate: number | null;
  limitDown: number | null; yztLimitDown: number | null;
}

export type DayLineKey = "market" | "theme" | "height" | "relay" | "loss";
export type DayLineTone = "up" | "down";

export interface DayLinePart {
  key: DayLineKey;
  /** 这一段的定性词或主读数（界面上加粗）：偏强 / 主线 / 最高 3 板 / 接力有溢价 / 跌停 14 家 */
  lead: string;
  /** 跟在后面的读数；没有就是空串 */
  text: string;
  /** 定性词的颜色：up = 涨色、down = 跌色；不给 = 不着色 */
  tone?: DayLineTone;
  /** 这一段说的题材（界面上做成可点，进题材页） */
  theme?: string;
  /** 吸顶条里的短版；不给 = 短版里不出现 */
  short?: string;
}

/** 少于这么多家就算「题材分散」 */
export const THEME_SCATTER_BELOW = 3;
/** 成交额和 20 日均量差到这个百分比才写量能 */
export const VOLUME_EPS = 10;
/** 题材的状态里，写进这一句的几种，另有「隔 2 天回流」（其余如「维持」「无昨日题材数据」不写） */
const THEME_STATES = new Set(["今日新出现", "扩散中", "延续", "分歧加大", "高标独活", "降温", "接力断档"]);
const themeStateSaid = (state: string | null | undefined) => !!state && (THEME_STATES.has(state) || state.endsWith("回流"));

export const DAY_LINE_RULES = [
  "按固定规则拼出来的一行，只陈述当天已经发生的读数，不是判断：",
  "大盘看涨跌面 = 上涨 ÷（上涨 + 下跌）：低于 30% 冰点 · 30–45% 偏弱 · 45–55% 中性 · 55–70% 偏强 · 70% 以上普涨；",
  `后面是上证指数当日涨跌幅，沪深两市成交额和 20 日均量差 ${VOLUME_EPS}% 以上才写量能；`,
  `主线 = 涨停家数最多的那条线：同一条线的几种叫法并在一起数，收购、回购这类公司自己的事不算，和题材页是同一份排行；`,
  `至少 ${MAIN_MIN} 家，或至少 ${MAIN_FEW} 家且占全部涨停 ${MAIN_SHARE * 100}% 以上才叫主线，不到就只写「涨停最多」，不足 ${THEME_SCATTER_BELOW} 家写「题材分散」；和前一交易日家数不一样时括注前一交易日的，句尾是这条线的状态；`,
  "最高板写当天最高连板和那只票，和前一交易日不一样时括注前一交易日的板数；",
  "接力看昨日涨停股今天的涨跌幅中位数：为正「有溢价」、为负「亏钱」，红盘 = 其中上涨的占比；",
  "亏钱面写全市场跌停家数，以及昨日涨停的票今天跌停了几只。",
  "涨停、跌停都不含 ST；「昨」指前一交易日；缺数的段不写。",
].join("");

const finite = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v: number) => `${Math.round(v * 100)}%`;
const signedPct = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)}%`;
const EPS = 1e-12;

const BREADTH_TONE: Record<string, DayLineTone | undefined> = { 普涨: "up", 偏强: "up", 偏弱: "down", 冰点: "down" };

export function dayLine(r: DayLineInput): DayLinePart[] {
  const parts: DayLinePart[] = [];

  // 大盘：涨跌面定性 + 指数涨跌幅 + 量能
  const label = (r.breadthLabel && r.breadthLabel.trim()) || breadthLabelOf(r.upShare);
  const idx = finite(r.indexPct);
  const vol = finite(r.volVsMa20);
  const market = [
    r.indexName && idx != null ? `${r.indexName} ${signedPct(idx)}` : "",
    vol != null && Math.abs(vol) >= VOLUME_EPS - EPS ? `成交额比 20 日均量${vol > 0 ? "高" : "低"} ${Math.abs(vol).toFixed(1)}%` : "",
  ].filter(Boolean).join("，");
  if (label) parts.push({ key: "market", lead: label, text: market, tone: BREADTH_TONE[label], short: label });
  else if (market) parts.push({ key: "market", lead: "大盘", text: market });

  // 主线：涨停家数最多的那条线
  const themeCount = finite(r.topThemeCount);
  if (r.topTheme && themeCount != null && themeCount > 0) {
    const share = finite(r.themeConcentration);
    const main = isMain(themeCount, share);
    const prev = finite(r.topThemePrev);
    const was = prev != null && prev > 0 && prev !== themeCount ? `（昨 ${prev} 家）` : "";
    const state = themeStateSaid(r.topThemeState) ? `，${r.topThemeState}` : "";
    parts.push(themeCount < THEME_SCATTER_BELOW
      ? { key: "theme", lead: "题材分散", text: `涨停最多的 ${r.topTheme} 只有 ${themeCount} 家`, theme: r.topTheme, short: "题材分散" }
      : {
          key: "theme", lead: main ? "主线" : "涨停最多", theme: r.topTheme,
          text: `${r.topTheme} ${themeCount} 家${main ? "涨停" : ""}${was}${share != null ? `，占全部涨停 ${pct(share)}` : ""}${state}`,
          short: `${r.topTheme} ${themeCount} 家`,
        });
  }

  // 最高板
  const top = finite(r.highest);
  if (top != null && top >= 1) {
    const prev = finite(r.highestPrev);
    const was = prev != null && prev !== top ? `（昨 ${prev} 板）` : "";
    const count = finite(r.highestCount);
    const names = r.highestName ?? "";
    const shownNames = names ? names.split("、").length : 0;
    const more = names && count != null && count > shownNames ? ` 等 ${count} 只` : !names && count != null ? `${count} 只` : "";
    parts.push(top === 1
      ? { key: "height", lead: "没有连板", text: `全是首板${was}`, short: "没有连板" }
      : { key: "height", lead: `最高 ${top} 板`, text: `${names}${more}${was}`, short: `最高 ${top} 板` });
  }

  // 接力：昨日涨停今天的表现
  const m = finite(r.moneyMedian);
  if (m != null) {
    const red = finite(r.moneyRedRate);
    parts.push({
      key: "relay", lead: m > 0 ? "接力有溢价" : m < 0 ? "接力亏钱" : "接力持平", tone: m > 0 ? "up" : m < 0 ? "down" : undefined,
      text: `昨涨停今中位 ${signedPct(m)}${red != null ? `，红盘 ${pct(red)}` : ""}`,
    });
  }

  // 亏钱面
  const dt = finite(r.limitDown), yzt = finite(r.yztLimitDown);
  if (dt != null) {
    parts.push({ key: "loss", lead: dt > 0 ? `跌停 ${dt} 家` : "没有跌停", text: yzt != null && yzt > 0 ? `昨涨停 ${yzt} 只跌停` : "", tone: dt > 0 ? "down" : undefined });
  } else if (yzt != null) {
    parts.push({ key: "loss", lead: yzt > 0 ? `昨涨停 ${yzt} 只跌停` : "昨涨停没有跌停", text: "", tone: yzt > 0 ? "down" : undefined });
  }
  return parts;
}

/** 纯文本版（测试、无障碍名用） */
export function dayLineText(r: DayLineInput): string {
  return dayLine(r).map(p => (p.text ? `${p.lead} ${p.text}` : p.lead)).join(" · ");
}
