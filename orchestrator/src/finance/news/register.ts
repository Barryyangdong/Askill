/**
 * 消息台的视图与后台预取。
 *   news_desk   消息台快讯流(GET ?day=&refresh=1)
 *   news_review 收盘消息复盘(GET ?date=)
 *   news_digest 消息解读:GET ?day= 看已存版本;POST {action:"start",day,window,llm,executionMode} 生成一版
 * 后台:交易时段每分钟取一轮快讯并进存档,其余时间每 10 分钟一轮;每晚 20:05 后取一次新闻联播文字稿。
 */
import path from "node:path";
import { fetchEndpoint, type ServiceContext } from "../../service.ts";
import { registerBackgroundService } from "../../background_services.ts";
import { tryAcquireOwnership } from "../../process_ownership.ts";
import { registerView } from "../../views.ts";
import { clockOf } from "../shortline/intraday.ts";
import { phaseOf } from "../shortline/watch.ts";
import { newsDesk, pullOnce } from "./desk.ts";
import { newsReview } from "./review.ts";
import { newsDigestAct, newsDigestView } from "./digest.ts";

registerView({ id: "news_desk", label: "消息台 · 快讯", run: newsDesk });
registerView({ id: "news_review", label: "收盘消息复盘", run: newsReview });
registerView({ id: "news_digest", label: "消息解读", maxActionBytes: 64 * 1024, run: (ctx, query) => newsDigestView(ctx, query), act: (ctx, body, signal) => newsDigestAct(ctx, body, signal) });

const ACTIVE = new Set(["pre_open", "auction", "morning", "lunch", "afternoon", "closing_auction"]);
export function nextDelayMs(now: Date): number {
  const p = phaseOf(now);
  const { hm } = clockOf(now);
  // 盘前 08:30 起就按分钟取:隔夜和早间消息是开盘前要看的
  return ACTIVE.has(p) && hm >= "08:30" ? 60_000 : 10 * 60_000;
}

registerBackgroundService("finance-news", (ctx: ServiceContext) => {
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let release: (() => void) | null = null;
  const controller = new AbortController();
  let cctvDay = "";
  const tick = async () => {
    if (closed) return;
    try {
      if (!release) release = tryAcquireOwnership(path.join(path.resolve(ctx.dataRoot), "news-loop.owner"));
      if (release) {
        await pullOnce(ctx, controller.signal, true).catch(() => {});
        const { day, hm } = clockOf(new Date());
        if (hm >= "20:05" && cctvDay !== day) {
          await fetchEndpoint(ctx, { endpoint: "cctv_news", args: { date: day, with_content: true }, consistency: { mode: "fresh" }, signal: controller.signal })
            .then(() => { cctvDay = day; }).catch(() => {});
        }
      }
    } catch { /* 拿锁失败:别的进程在取,下一轮再试 */ }
    finally {
      if (!closed) { timer = setTimeout(tick, release ? nextDelayMs(new Date()) : 30_000); timer.unref(); }
    }
  };
  timer = setTimeout(tick, 5_000); timer.unref();
  return () => { closed = true; controller.abort(); clearTimeout(timer); release?.(); };
});
