/**
 * 消息台的视图与后台预取。
 *   news_desk   消息台快讯流(GET ?day=&refresh=1)
 *   news_review 收盘消息复盘(GET ?date=):套数据仓 —— 当天 15:30 以后(窗口截到 15:00,涨停池、涨停原因收盘后稳下来)算出来齐了就存,
 *               往日、今天定稿后打开直接读;今天还没定稿时读后台常备算好的(review_today_warm.ts)
 *   news_digest 消息解读:GET ?day= 看已存版本;POST {action:"start",day,window,llm,executionMode} 生成一版
 * 后台:交易时段每分钟取一轮快讯并进存档、顺手把当天的消息台(配盘面、打标签)整份算好写进数据根(页面请求只读这份),
 * 其余时间每 10 分钟一轮;每晚 20:05 后取一次新闻联播文字稿。
 */
import { fetchEndpoint, type ServiceContext } from "../../service.ts";
import { registerBackgroundService } from "../../background_services.ts";
import { tryAcquireOwnership } from "../../process_ownership.ts";
import { registerView } from "../../views.ts";
import { clockOf } from "../shortline/intraday.ts";
import { afterFirstFeed } from "../shortline/monitor_state.ts";
import { newsDesk, newsLoopDelay, newsOwnerFile, pullOnce, warmDesk } from "./desk.ts";
import { newsReview, newsReviewComplete } from "./review.ts";
import { archived } from "../review_archive.ts";
import { newsDigestAct, newsDigestView } from "./digest.ts";

registerView({ id: "news_desk", label: "消息台 · 快讯", run: (ctx, query, signal) => newsDesk(ctx, query, signal) });
registerView({ id: "news_review", label: "收盘消息复盘", run: archived("news_review", newsReview, { ok: newsReviewComplete }) });
registerView({ id: "news_digest", label: "消息解读", maxActionBytes: 64 * 1024, run: (ctx, query) => newsDigestView(ctx, query), act: (ctx, body, signal) => newsDigestAct(ctx, body, signal) });

/** 节拍定义在 desk.ts(常备那份按它判断新旧),这里沿用旧名 */
export const nextDelayMs = newsLoopDelay;

registerBackgroundService("finance-news", (ctx: ServiceContext) => {
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let release: (() => void) | null = null;
  const controller = new AbortController();
  let cctvDay = "";
  const tick = async () => {
    if (closed) return;
    try {
      if (!release) release = tryAcquireOwnership(newsOwnerFile(ctx));
      if (release) {
        await pullOnce(ctx, controller.signal).catch(() => {});
        // 配盘面要近 5 个交易日的涨停名单:刚起来时让盯盘先取完头一轮
        await afterFirstFeed(ctx.dataRoot);
        if (closed) return;
        // 快讯没取到这轮也照样算:盘面(涨停、涨跌)每分钟在变
        await warmDesk(ctx, controller.signal).catch(() => {});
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
