import { useId, useState } from "react";
import { ArrowUpRight, ChevronDown, CircleAlert, Clock3, Sunrise } from "lucide-react";
import { Link } from "react-router-dom";
import type { WatchData } from "./WatchData";
import "./watchSession.css";

const opening = [["09:15", "集合竞价"], ["09:25", "竞价结果"], ["09:30", "盘中异动"]] as const;
const timetable = [
  ["00:00", "切换到新的一天，等待当日报价。"],
  ["09:15", "集合竞价开始，涨跌分布、题材和排名等数据陆续更新。"],
  ["09:25", "撮合后开始采集竞价结果、涨停池和盘中快照。"],
  ["09:30", "连续竞价开始，监测异动并推算量能。涨速需积累约 3 分钟报价。"],
  ["11:30", "午休，保留上午行情。"],
  ["13:00", "下午开盘，恢复异动监测。"],
  ["14:57", "收盘集合竞价，停止异动监测。"],
  ["15:00", "收盘，保留当日行情。休市日显示最近交易日。"],
];

interface Notice {
  title: string;
  body: string;
  next?: number;
  review?: string | null;
  warn?: boolean;
  retry?: boolean;
}

// 时段以行情服务为准。界面手动切换的盘中/收盘模式和浏览器时区都不能代替交易日历。
function sessionNotice(data: WatchData, snapshot: boolean): Notice | null {
  const { poll, board, themes } = data;
  const v = poll.data;
  const partial = board.error || themes.error;
  if (!snapshot && (poll.error || partial)) return {
    title: poll.error && !v ? "暂时无法获取盯盘行情" : "部分行情刷新失败",
    body: v ? `上次行情时间 ${v.date} ${v.clock.slice(0, 5)}，请稍后重试或查看数据与口径。` : "请检查连接后重试，已保存的看板不会丢失。",
    retry: true, warn: true,
  };
  const session = v ?? board.view ?? themes.view;
  if (!session) return snapshot ? null : { title: "正在读取盯盘行情", body: "正在确认交易日与行情时段…" };
  const { trading_day, phase, quote_day, date, clock } = session;
  if (trading_day === false || phase === "weekend") return {
    title: "今日休市", body: (quote_day ? `当前行情日为 ${quote_day}。` : "暂无最近交易日的行情。") + "下个交易日 09:15 起更新。", review: quote_day,
  };
  if (trading_day == null) return { title: "暂时无法确认交易日", body: "交易日历尚未返回，以下为常规交易时段。", warn: true, retry: !snapshot };
  if (phase === "pre_open") {
    const prev = v?.ladder?.sample_date;
    return { title: "盘前，今日行情尚未开始", body: "北京时间 09:15 起，各面板随报价到达陆续更新。", next: 0, review: prev && prev < date ? prev : null };
  }
  if (phase === "auction") return clock.slice(0, 5) < "09:25"
    ? { title: "集合竞价中", body: "报价陆续到达，09:25 撮合后开始采集涨停池。", next: 1 }
    : { title: "开盘竞价已结束", body: "竞价结果陆续更新，09:30 开始监测盘中异动。", next: 2 };
  if (phase === "lunch") return { title: "午间休市", body: "保留上午行情，13:00 恢复交易与异动监测。" };
  if (phase === "closing_auction") return { title: "收盘集合竞价中", body: "异动监测已结束，15:00 收盘后保留当日行情。" };
  if (phase === "closed") return { title: "今日已收盘", body: "保留当日行情，下个交易日 09:15 起更新。", review: quote_day };
  if (!snapshot && v && board.view && !board.view.breadth.data && !board.view.ranks.data && !v.live_now?.counts &&
    !v.ladder?.rows.some(row => row.today && Number.isFinite(row.pct))) {
    const busy = v.updating || board.view.updating;
    return { title: busy ? "正在更新盘中行情" : "部分盘中数据尚未到达",
      body: "当前已开盘。收到有效报价后，各面板会陆续显示数据。", warn: !busy, retry: true };
  }
  return null;
}

export function WatchSession({ data, refresh, snapshot = false, delayed = false }: {
  data: WatchData; refresh?: () => void; snapshot?: boolean; delayed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (data.replay || data.mode === "replay") return null;
  const n = sessionNotice(data, snapshot);
  if (!n) return null;
  const Icon = n.warn ? CircleAlert : n.next === 0 ? Sunrise : Clock3;
  return <section className="watch-session" aria-label="盯盘时段" data-warn={n.warn || undefined}>
    <div className="ws-head">
      <div className="ws-line">
        <Icon size={22} strokeWidth={1.7} aria-hidden />
        <div role="status">
          <h2>{snapshot ? "快照时段 · " : delayed ? "延迟行情 · " : ""}{n.title}</h2>
          <p>{n.body}{snapshot && " 访客快照不会自动更新。"}{delayed && " 此处时间以行情快照为准。"}</p>
        </div>
      </div>
      {n.next != null && <ol className="ws-steps" aria-label="开盘时序（北京时间）">
        {opening.map(([time, label], i) => <li key={time} data-next={n.next === i || undefined}>
          <b className="num">{time}</b><span>{label}</span>
        </li>)}
      </ol>}
      <div className="ws-actions">
        {n.review && <Link to={`/shortline?date=${n.review}`}>{n.review.slice(5).replace("-", "/")} 复盘<ArrowUpRight size={14} aria-hidden /></Link>}
        {n.retry && refresh && <button type="button" onClick={refresh}>重新获取</button>}
        {n.retry && data.onOpenData && <button type="button" onClick={data.onOpenData}>数据与口径</button>}
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>交易时段<ChevronDown size={14} aria-hidden /></button>
      </div>
    </div>
    <div className="ws-guide" id={id} hidden={!open}>
      <p>交易日 · 北京时间　各项时间为开始采集或监测的时点，实际显示取决于行情到达和页面刷新。</p>
      <dl>{timetable.map(([time, label]) => <div key={time}><dt className="num">{time}</dt><dd>{label}</dd></div>)}</dl>
    </div>
  </section>;
}
