/**
 * 盘中时态下的说明条。复盘各查询只有收盘口径，所以页面回落到最近收盘日；
 * 这一条给出当天盘中的几个读数（涨停 / 炸板 / 跌停、上涨 / 下跌家数，取自后端的 review_pulse），
 * 并说明下面是哪一天的数据、给「去今日页」和「切到收盘」两个出口。交易时段每 60 秒取一次。
 */
import { useEffect, useState } from "react";
import { JourneyLink as Link } from "@/components/JourneyLink";
import { Num } from "@/components/ui/Num";
import { backend, type PageResult } from "@/lib/backend";
import { exchangeHeadline, parseReview } from "@/lib/marketReview";
import { fallbackNotice } from "../tense";

type Pulse = { state: "loading" } | { state: "done"; page: PageResult } | { state: "failed"; why: string };

export function LivePulse({ day, onClose }: { day: string | null; onClose: () => void }) {
  const [pulse, setPulse] = useState<Pulse>({ state: "loading" });
  useEffect(() => {
    let active = true;
    let timer = 0;
    const load = () => {
      void backend.page("review_pulse", { mode: "live" }).then(page => {
        if (!active) return;
        setPulse({ state: "done", page });
        // 只有交易时段才值得轮询
        if (page.context?.live) timer = window.setTimeout(load, 60_000);
      }).catch(e => { if (active) setPulse(prev => prev.state === "done" ? prev : { state: "failed", why: e instanceof Error ? e.message : String(e) }); });
    };
    load();
    return () => { active = false; window.clearTimeout(timer); };
  }, []);

  const page = pulse.state === "done" ? pulse.page : null;
  const liveNow = page ? Boolean(page.context?.live) : null;
  const R = page && liveNow ? parseReview(page) : null;
  const head = R ? exchangeHeadline(R.breadth) ?? R.breadth : null;
  const S = R?.short;
  const stamp = page?.oldest_fetched_at ? new Date(page.oldest_fetched_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Shanghai" }) : null;
  const notice = fallbackNotice(day, liveNow);
  return (
    <div className="feed-pulse" role="status" aria-label="盘中读数">
      <div className="feed-pulse-live">
        <span className="status-dot" data-live={liveNow ? "1" : undefined} aria-hidden="true" />
        <span className="text-1">{liveNow ? "盘中" : liveNow === false ? "未在交易时段" : "盘中"}</span>
        {stamp && liveNow && <span className="num text-3">{stamp}</span>}
        {pulse.state === "loading" && <span className="skeleton inline-block h-3 w-40 align-middle" aria-label="盘中读数还在取" />}
        {pulse.state === "failed" && <span className="text-3">盘中读数没取到</span>}
        {liveNow && <>
          <span className="feed-pulse-item">涨停 <Num value={S?.zt ?? R?.breadth?.limitUp} digits={0} colorBy="up" /></span>
          <span className="feed-pulse-item">炸板 <Num value={S?.zb} digits={0} /></span>
          <span className="feed-pulse-item">跌停 <Num value={S?.dt ?? R?.breadth?.limitDown} digits={0} colorBy="down" /></span>
          {head && <span className="feed-pulse-item">上涨 <Num value={head.up} digits={0} colorBy="up" /> / 下跌 <Num value={head.down} digits={0} colorBy="down" /></span>}
        </>}
      </div>
      <p className="feed-pulse-note"><span className="text-1">{notice.title}</span><span className="feed-pulse-detail">{notice.detail}</span></p>
      <div className="feed-pulse-actions">
        <Link to="/watch" className="feed-pulse-link">去今日页</Link>
        <button type="button" className="feed-pulse-link" onClick={onClose}>切到收盘</button>
      </div>
    </div>
  );
}
