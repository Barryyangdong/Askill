/**
 * 「我的票」的公告 / 新闻：一个请求取齐（视图 stock_feed），按时间倒序合并。
 *
 * 🔴 取失败的不能当「这只没有资讯」：没取到的是哪几只由后台逐只写明，全部没取到当错误抛（有存档就保留存档）；
 *    后台还在取的（pending）也单独列出，不能算进「近期暂无」。
 */
import type { FeedKind } from "../../../../../orchestrator/src/finance/contract/batch.ts";
import { announcementRows, newsRows } from "./api.ts";
import { backend, type Evidence } from "./backend.ts";
import { annCategory, type AnnCategory } from "./newsDesk/filters.ts";
import { keepStale } from "./query/cached.ts";
import { watchNameOf } from "./watchlist.ts";

export interface FeedRow { code: string; name: string; when: string; title: string; meta?: string; url?: string; cat?: AnnCategory }
export interface Feed { rows: FeedRow[]; failed: string[]; pending?: string[] }
const MAX_ROWS = 80;

const ts = (s: string) => {
  const raw = (s || "").trim();
  let t = Date.parse(raw);
  if (Number.isNaN(t)) t = Date.parse(raw.replace(" ", "T"));
  return Number.isNaN(t) ? 0 : t;
};

/** 全部没取到时的错误文字（带第一条原因） */
export function allFailedMessage(n: number, what: string, why?: string): string {
  return `关注的 ${n} 只股票${what}都没取到${why ? `（${why}）` : ""}`;
}

export async function loadStockFeed(kind: FeedKind, codes: readonly string[], refresh: boolean, signal?: AbortSignal): Promise<Feed> {
  const feed = await backend.stockFeed(kind, codes, refresh, signal);
  if (feed.failed.length === codes.length) throw new Error(allFailedMessage(codes.length, kind === "filings" ? "的公告" : "的新闻", feed.failed[0]?.reason));
  const out: FeedRow[] = [];
  for (const [c, item] of Object.entries(feed.items)) {
    const name = feed.names[c] || watchNameOf(c) || c;
    const envelope = { evidence: item.evidence as Evidence[] };
    if (kind === "filings") for (const x of announcementRows(envelope)) {
      const title = x.title.replace(/^[^:：]*[:：]/, "");
      out.push({ code: c, name, when: x.date, title, meta: x.type, url: x.url, cat: annCategory(title, x.type) });
    }
    else for (const x of newsRows(envelope)) out.push({ code: c, name, when: x.发布时间 || "", title: x.新闻标题 || "", url: x.新闻链接 });
  }
  // 按真实时间倒序：多新闻源的时间字符串格式不统一，字典序会排乱
  out.sort((p, q) => ts(q.when) - ts(p.when));
  return keepStale(feed, { rows: out.slice(0, MAX_ROWS), failed: feed.failed.map((x) => x.code), pending: feed.pending });
}
