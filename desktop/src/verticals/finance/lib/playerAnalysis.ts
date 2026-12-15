export interface Contest {
  matchId: string; matchName: string; divisionId: string; divisionName: string; dates: string[];
}
export interface Metric { value: number | null; numerator: number | null; denominator: number; ids: string[] }
export interface Bin { label: string; ids: string[] }
export interface Group {
  ids: string[]; reportedIds: string[]; reported: number; disclosedIds?: string[]; disclosed?: number; profit: Metric; dayReturn: Metric; exposure: Metric; rising: Metric;
  exposureBins: Bin[]; returnBins: Bin[];
}
export interface Holdings {
  holders: string[]; denominator: number; comparable: number; added: string[]; kept: string[]; exited: string[]; net: number | null;
}
export interface Stock { symbol: string; preference: number | null; all: Holdings; top: Holdings; bottom: Holdings }
export interface PlayerRow {
  screenshot?: {id:string; exposure:boolean; holdings:boolean; exposureId?:string; holdingsId?:string};
  id: string; name: string; rank: number | null; state: string; holdingsState: string; symbols: string[];
  dayReturn: number | null; totalReturn: number | null; exposure: number | null;
}
export interface Player extends PlayerRow {
  followed: boolean; migration: string | null; streak: number | null; streakIsLowerBound:boolean; topDays: number; rankDays: number;
  holdingsComparable: boolean; windowDays: number; reportDays: number; disclosedDays?: number; drawdown: number | null; drawdownRange?: string[] | null; eligible: boolean;
}
export interface Analysis {
  date: string; previousDate: string | null; rankDate: string | null; rankBasis: string; size: number; groupReason: string | null;
  coverage: { expected: number | null; reported: number; disclosed?: number; published?:number; carried: number; missing: number; unknown: number; complete: number; roster: number };
  groups: Record<'all'|'top'|'bottom',Group>; stocks: Stock[]; players: Player[]; digest: {symbol:string;text:string}[];
}
export interface AnalysisResult {
  officialMatchSeq?:string;
  matches: Contest[]; analysis: Analysis; followed: string[]; date: string; revision: number; asOf: string;
  importedAt: string; versions: {revision:number;importedAt:string}[];
}
export const reportLabels: Record<string,string> = {
  reported:"已报单", published:"榜单已披露", leave:"请假沿用", suspended:"停牌沿用", missing:"未报单", unknown:"状态未知", withdrawn:"已退赛",
};
export const holdingsLabels: Record<string,string> = {complete:"完整",empty:"空仓",partial:"部分遮挡",unknown:"未知"};
export function ratio(value: number | null | undefined) {
  return value == null ? "—" : new Intl.NumberFormat("zh-CN",{style:"percent",maximumFractionDigits:2}).format(value);
}
/** 选手页的小控件（按钮、下拉、输入框共用）：和 <Button size="sm"> / <Input size="sm"> 同一种 28px、6px 圆角、极淡描边 */
export const playerControl = "btn h-7 rounded-lg border border-line-strong/80 bg-panel px-2.5 text-caption text-1 hover:border-line-strong hover:bg-layer disabled:opacity-50";
export const playerTabs = "h-6 rounded-[3px] px-2.5 text-caption text-2 transition-colors hover:text-1 aria-pressed:bg-selected aria-pressed:font-medium aria-pressed:text-1";


export type GroupKey = "all" | "top" | "bottom";
export const groupKeys: GroupKey[] = ["all", "top", "bottom"];
export const groupLabels: Record<GroupKey, string> = {all:"全组", top:"领先组", bottom:"落后组"};
export const migrationLabels: Record<string, string> = {new:"新晋", stayed:"留榜", out:"跌出"};
/** 持有率：分母为 0 时没有可读样本，返回 null 而不是 0 */
export function holdRate(h: Holdings): number | null {
  return h.denominator ? h.holders.length / h.denominator : null;
}
/** 带正负号的整数，缺失显示「—」 */
export function signedInt(value: number | null | undefined) {
  return value == null ? "—" : value > 0 ? "+" + value : String(value);
}
/** 偏好差（百分点） */
export function pp(value: number | null | undefined) {
  return value == null ? "—" : (value > 0 ? "+" : "") + value.toFixed(1);
}
/** 「2026-11-20」→「11-20 周五」 */
export function dayLabel(date: string) {
  const d = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(d.getTime())) return date;
  return date.slice(5) + " 周" + "日一二三四五六"[d.getUTCDay()];
}

/** 有效报单：主动报单 + 官网榜单披露。同步采集的数据只有后者；旧版后端没有这个字段时按两项相加 */
export function disclosedCount(c: Analysis["coverage"]) {
  return c.disclosed ?? c.reported + (c.published ?? 0);
}
export function disclosedIdsOf(g: Group, byState: (id: string) => string | undefined) {
  return g.disclosedIds ?? g.ids.filter(id => ["reported","published"].includes(byState(id) ?? ""));
}
export function disclosedDaysOf(p: Player) {
  return p.disclosedDays ?? p.reportDays;
}
