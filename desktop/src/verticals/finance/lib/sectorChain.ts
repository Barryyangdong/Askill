/**
 * 产业链盘面（后端视图 sector_chain）：一条链分几个环节、每个环节今天涨停几只、谁在前排。
 * 这里只有取数和把读数写成一句话的纯函数；全是程序数出来的事实，不经过模型。
 * 没带日期 = 最新的一份：盘中是此刻的报价，收盘后是定稿的读数。
 */
import { beijingText } from "../../../core/lib/beijingTime.ts";
import { callBackend } from "./backend.ts";
import { queryKeys } from "./query/keys.ts";

export interface ChainStat {
  stocks: number; priced: number; up: number; down: number; limit_up: number; limit_down: number; broke: number; halted: number;
  avg_pct: number | null; highest: number;
}
export interface ChainStock {
  code: string; name: string; pct: number | null;
  limit: "up" | "down" | null; boards: number; first_seal: string | null; broke: boolean; halted: boolean;
  /** ST 封在涨停价：不计入涨停只数，只标出来 */
  st_up?: boolean;
  cap_yi: number | null; recent: number | null; reasons: string[]; roles: string[]; facts: string[]; segments: string[];
}
export interface ChainTrendDay { date: string; limit_up: number | null }
export interface ChainBoardRef { name: string; code: string; members: number }
export interface ChainSegment { name: string; whole: boolean; boards: ChainBoardRef[]; stat: ChainStat; trend: ChainTrendDay[]; stocks: ChainStock[]; more: number }
export interface ChainFollowRow { code: string; name: string; prev_boards: number; pct: number | null; limit: "up" | "down" | null; boards: number; broke: boolean; halted: boolean }
/** 上个交易日这条链上涨停的那几只，这一天整体怎么走 */
export interface ChainFollow {
  date: string; count: number; limit_up: number; limit_down: number; broke: number; up: number; down: number; halted: number; avg_pct: number | null;
  stocks: ChainFollowRow[]; more: number;
}
export interface ChainDetail {
  key: string; umbrella: ChainBoardRef[]; missing: string[]; totals: ChainStat; trend: ChainTrendDay[];
  follow: ChainFollow | null;
  fallen: { code: string; name: string; segments: string[]; prev_boards: number }[];
  lead: ChainStock[]; reasons: { tag: string; count: number }[];
  stages: { name: string; segments: ChainSegment[] }[];
  rest: { stat: ChainStat; stocks: ChainStock[]; more: number; industries: { name: string; stocks: number; limit_up: number }[] } | null;
}
export interface ChainBrief { key: string; stocks: number; limit_up: number; limit_down: number; up: number; down: number; priced: number; highest: number; avg_pct: number | null; top_segment: { name: string; limit_up: number } | null }
export interface ChainUncovered { name: string; code: string; members: number; limit_up: number; stocks: { code: string; name: string }[] }
export interface SectorChainBody {
  available: boolean; reason: string | null; date: string | null; live: boolean; as_of: string | null;
  /** 今天开着市、却只能先给更早那天的：放在最上面说清楚 */
  behind?: string | null;
  universe: { date: string; source: string } | null; source: string; days: string[];
  chains: ChainBrief[]; chain: ChainDetail | null;
  expanded: { name: string; stocks: ChainStock[] } | null;
  coverage: { market_limit_up: number; on_chains: number; uncovered: ChainUncovered[] } | null;
  notes: string[];
}

/** 「总概念里没归进环节的」在展开全部时的名字（和后端同值） */
export const REST_SEGMENT = "~rest";

export function sectorChainPath(key: string, seg?: string): string {
  return `/view/sector_chain?${new URLSearchParams({ key, ...(seg ? { seg } : {}) })}`;
}

/** 环节卡在页面里的锚点名；别处要跳到某个环节用 segmentHref */
export const segmentAnchor = (name: string) => `seg-${name.replace(/\s+/g, "")}`;
export const segmentHref = (key: string, name: string) => `/sectors/${key}#${segmentAnchor(name)}`;

/** 盘中（此刻的报价）一分钟重取一次；收盘读数五分钟内不重取 */
export const CHAIN_LIVE_POLL_MS = 60_000;
export const CHAIN_STALE_MS = 5 * 60_000;

/** 一条链的盘面查询。seg 给了就是「展开这个环节的全部成分」那一份 */
export function sectorChainQuery(key: string, seg?: string) {
  return {
    queryKey: queryKeys.market.panel("sector_chain", key, seg ?? ""),
    queryFn: ({ signal }: { signal?: AbortSignal }) => callBackend<SectorChainBody>(sectorChainPath(key, seg), { signal }),
    staleTime: (query: { state: { data?: SectorChainBody } }) => (query.state.data?.live ? CHAIN_LIVE_POLL_MS / 2 : CHAIN_STALE_MS),
    refetchInterval: (query: { state: { data?: SectorChainBody } }) => (query.state.data?.live ? CHAIN_LIVE_POLL_MS : false as const),
    retry: 1,
  };
}

const md = (day: string) => day.slice(5);

/** 手上的报价是不是收盘以后的：当天 15:00 起，或扫描的那天已经不是这份读数的那天（休市日、第二天盘前） */
export function quotesAfterClose(body: Pick<SectorChainBody, "date" | "live" | "as_of">): boolean {
  const at = body.live ? beijingText(body.as_of, "datetime") : "";
  return at !== "" && (at.slice(0, 10) !== body.date || at.slice(11) >= "15:00");
}

/** 这份读数是什么时候的：「12-24 收盘」「盘中 10:31」「12-25 15:01 报价」；休市日看到的是「12-31 收盘报价」 */
export function readingLabel(body: Pick<SectorChainBody, "date" | "live" | "as_of">): string {
  if (!body.date) return "";
  if (!body.live) return `${md(body.date)} 收盘`;
  const hm = beijingText(body.as_of, "time");
  if (!hm) return `${md(body.date)} 此刻`;
  if (beijingText(body.as_of, "date") !== body.date) return `${md(body.date)} 收盘报价`;
  if (hm < "09:30") return `竞价 ${hm}`;
  return hm >= "15:00" ? `${md(body.date)} ${hm} 报价` : `盘中 ${hm}`;
}

/** 涨停最多的几个环节（并列按环节顺序） */
export function hotSegments(chain: ChainDetail, top = 3): { name: string; limit_up: number }[] {
  return chain.stages.flatMap((s) => s.segments).filter((g) => g.stat.limit_up > 0)
    .map((g, i) => ({ name: g.name, limit_up: g.stat.limit_up, i })).sort((a, b) => b.limit_up - a.limit_up || a.i - b.i).slice(0, top)
    .map(({ name, limit_up }) => ({ name, limit_up }));
}

/** 一张环节卡先列几只：至少 4 只；涨停、跌停、炸板、有位置的再多也列出来（后端每个环节最多给 8 只） */
export function briefRows(g: ChainSegment, least = 4): ChainStock[] {
  let n = Math.min(least, g.stocks.length);
  g.stocks.forEach((r, i) => { if (r.limit || r.broke || r.roles.length) n = Math.max(n, i + 1); });
  return g.stocks.slice(0, n);
}

/** 涨停原因列哪几个：出现两次以上的；一个都没有就列前三个（只出现一次的列一排没有意义） */
export function shownReasons(reasons: readonly { tag: string; count: number }[]): { tag: string; count: number }[] {
  const many = reasons.filter((r) => r.count >= 2);
  return many.length ? many : reasons.slice(0, 3);
}

const signedPct = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);

/** 一句话说这条链今天怎么样（程序按读数写，不带判断） */
export function chainHeadline(chain: ChainDetail): string {
  const t = chain.totals;
  if (!t.priced) return `${t.stocks} 只成分股，这一天没有行情`;
  const parts = [`${t.stocks} 只成分股`, t.limit_up ? `涨停 ${t.limit_up} 只${t.highest >= 2 ? `（最高 ${t.highest} 板）` : ""}` : "没有涨停"];
  if (t.broke) parts.push(`炸板 ${t.broke}`);
  if (t.limit_down) parts.push(`跌停 ${t.limit_down}`);
  parts.push(`上涨 ${t.up}、下跌 ${t.down}`, `平均 ${signedPct(t.avg_pct)}`);
  return parts.join("，");
}

/** 上个交易日涨停的那几只，这一天整体怎么走 */
export function followLine(f: ChainFollow): string {
  const parts = [`${md(f.date)} 涨停 ${f.count} 只`, f.limit_up ? `再涨停 ${f.limit_up}` : "没有再涨停的"];
  if (f.broke) parts.push(`炸板 ${f.broke}`);
  if (f.limit_down) parts.push(`跌停 ${f.limit_down}`);
  parts.push(`上涨 ${f.up}、下跌 ${f.down}`);
  if (f.halted) parts.push(`停牌 ${f.halted}`);
  if (f.avg_pct !== null) parts.push(`平均 ${signedPct(f.avg_pct)}`);
  return parts.join("，");
}

/** 交给 AI 助手的页面上下文：只有公开的盘面读数，写短 */
export function chainAiContext(label: string, body: SectorChainBody): string {
  const chain = body.chain;
  if (!body.available || !chain) return "";
  const hot = hotSegments(chain, 4).map((g) => `${g.name} ${g.limit_up}`).join("、");
  const lead = chain.lead.slice(0, 3).map((r) => `${r.name}${r.roles[0] ? `（${r.roles[0]}${r.limit === "up" ? `，${r.boards} 板` : ""}）` : ""}`).join("、");
  const segments = chain.stages.map((s) => `${s.name}：${s.segments.map((g) => g.name).join("、")}`).join("；");
  return [
    `${readingLabel(body)}的盘面读数（程序统计，成分股来自题材名单）：${label}链${chainHeadline(chain)}。`,
    hot ? `涨停集中的环节：${hot}。` : "",
    lead ? `链上前排：${lead}。` : "",
    chain.follow ? `上个交易日涨停的在这一天：${followLine(chain.follow)}。` : "",
    `环节划分：${segments}。`,
  ].filter(Boolean).join("\n");
}

/** 一只票的小标：几板、首封、炸板（停牌写在涨跌幅那一格，不重复） */
export function stockMarks(r: ChainStock): string[] {
  const out: string[] = [];
  if (r.limit === "up") { out.push(r.boards >= 2 ? `${r.boards} 板` : "涨停"); if (r.first_seal) out.push(r.first_seal); }
  else if (r.limit === "down") out.push("跌停");
  if (r.broke) out.push("炸板");
  if (r.st_up) out.push("ST 涨停");
  return out;
}

export const pctText = signedPct;
