import { useState } from "react";
import { StockLink } from "@/components/StockLink";
import { ChannelHint } from "@/components/notify/Channels";
import { beijingText } from "../../../../core/lib/beijingTime";
import { AUCTION_AT, BAR_TEXT, auctionStage, barOf, byPct, dayStory, headline, pctOf, pctText, ruleText, sinceFirst, spanText, statusText, stockState, stockStateText, verdictOf, type Day, type Plan, type Snapshot, type View } from "./model";

const price = (n: number | null) => n === null ? "—" : n.toFixed(2);
/** 题材里涨停的最多先列这么多只，其余点开看 */
const SEALED_SHOW = 12;

function Meter({ label, count, partial, goal, unit, detail }: { label: string; count: number | null; partial: boolean; goal: number; unit: string; detail: string }) {
  const ok = count !== null && count >= goal;
  return <div className="pw-metric" data-ok={ok}>
    <h3>{label}</h3>
    <div className="pw-value">{count === null ? "—" : count + (partial ? "+" : "")}<small>{unit} · 要 {goal} {unit}</small></div>
    <div className="pw-meter" aria-hidden="true"><i style={{ width: Math.min(100, 100 * (count ?? 0) / goal) + "%" }} /></div>
    <p>{detail}</p>
  </div>;
}

function Reading({ plan: p, s, names, first }: { plan: Plan; s: Snapshot; names: Record<string, string>; first?: Snapshot | null }) {
  const [all, showAll] = useState(false);
  const missing = s.stocks.filter(x => x.up === null).length;
  const partial = s.theme_total !== null && s.theme_valid < s.theme_total;
  const sealed = all ? s.sealed_codes : s.sealed_codes.slice(0, SEALED_SHOW);
  const bar = barOf(p);
  // 不满足的时候说清楚和首次满足时差在哪
  const since = s.met === false ? sinceFirst(first, s, p) : null;
  return <>
    <div className="pw-stats">
      <Meter label={p.theme_name + "里涨停"} unit="家" goal={p.min_sealed} count={s.sealed} partial={partial}
        detail={s.theme_total === null ? "没有这个题材的成分股" : `成分 ${s.theme_total} 只${partial ? `，${s.theme_total - s.theme_valid} 只没取到，按取到的算` : ""}${s.universe_date ? ` · ${s.universe_date.slice(5)} 的成分` : ""}`} />
      <Meter label={`名单 ${p.codes.length} 只里${BAR_TEXT[bar]}`} unit="只" goal={p.min_up} count={s.up} partial={!!missing}
        detail={missing ? `${missing} 只没取到，按取到的算` : "每只都取到了报价"} />
    </div>
    {since && <div className="pw-now">和首次满足时（{beijingText(first!.at, "time")}）比：{since}</div>}
    {s.reason && <div className="pw-warn">{s.reason}。没取到的不当成没涨，能确定的才下结论。</div>}
    {s.sealed_codes.length > 0 && <div className="pw-stack" style={{ gap: 7 }}>
      <h3>{p.theme_name}里涨停的 {s.sealed_codes.length} 只</h3>
      <div className="pw-chips">
        {sealed.map(code => <StockLink key={code} code={code} name={names[code] ?? code} />)}
        {!all && s.sealed_codes.length > SEALED_SHOW && <button type="button" className="pw-more" onClick={() => showAll(true)}>还有 {s.sealed_codes.length - SEALED_SHOW} 只</button>}
      </div>
    </div>}
    <div className="pw-stack" style={{ gap: 4 }}>
      <h3>我的名单</h3>
      <table className="pw-table">
        <thead><tr><th>股票</th><th>现价</th><th>涨幅</th><th>状态</th></tr></thead>
        <tbody>{byPct(s.stocks).map(x => {
          const pct = pctOf(x), state = stockState(x, bar);
          return <tr key={x.code}>
            <th scope="row"><StockLink code={x.code} name={x.name || x.code} /><small>{x.code}</small></th>
            <td>{price(x.price)}</td>
            <td className={pct === null || pct === 0 ? undefined : pct > 0 ? "pw-up" : "pw-down"}>{pctText(pct)}</td>
            <td><span className="pw-tag" data-s={state}>{stockStateText(x, bar)}</span></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </>;
}

/** 一条规则的盯盘视图：现在的结论和两个数、今天的经过、名单里每只的价。点今天经过里的某一刻，看那一刻的读数 */
export function Board({ view, plan: p, record: r, event, connect = () => {} }: {
  view: View; plan: Plan; record?: Day; event?: string | null;
  /** 点「接到微信…」：打开页面上那个提醒去处的对话框 */
  connect?: () => void;
}) {
  const story = r ? dayStory(r) : [];
  const [at, pick] = useState<string | null>(() => (event === "first" || event === "lost" || event === "close") && r ? r[event]?.at ?? null : null);
  const picked = story.find(x => x.at === at) ?? null;
  const head = headline(view, p, r);
  const snap = picked?.snap ?? head.snap;
  const v = verdictOf(snap);
  // 现算的读数落在竞价时段：撮合前的价随时会变，撮合后的就是竞价结果
  const stage = !picked && head.kind === "live" && snap?.scanned_at ? auctionStage(beijingText(snap.scanned_at, "time")) : null;
  const when = picked ? (picked.snap.auction ? `${AUCTION_AT} 竞价结果` : `${beijingText(picked.at, "time-sec")} 那一刻`)
    : !snap ? ""
    : head.kind === "close" ? `${r!.date.slice(5)} 收盘`
    : stage === "matching" ? `竞价中 · ${beijingText(snap.scanned_at, "time-sec")}`
    : stage === "fixed" ? `竞价结果 · ${beijingText(snap.scanned_at, "time-sec")}`
    : head.kind === "live" ? (view.live_fresh ? `此刻 · ${beijingText(snap.scanned_at, "time-sec")}` : `${beijingText(snap.scanned_at, "md-time")} 的读数`)
    : `${beijingText(snap.at, "md-time")} 最后一次读到`;
  const stageNote = picked?.snap.auction || stage === "fixed" ? "这是 09:25 竞价撮合出来的结果：价是开盘价，涨停指竞价就在涨停价上。"
    : stage === "matching" ? "09:25 撮合前的价是虚拟匹配价，随时会变；竞价结果出来后核对一次，再从 09:30 起盯盘中。" : "";
  return <div className="pw-stack">
    <div className="pw-stack" style={{ gap: 5 }}>
      <div className="pw-line">
        <strong className="pw-dot pw-verdict" data-v={v}>{picked ? picked.label : statusText(snap, head.kind === "close")}</strong>
        <span>{when}{!picked && head.kind === "live" && !view.live_fresh && !stage ? " · 交易时段约每半分钟更新" : ""}</span>
      </div>
      <p className="pw-rule">{ruleText(p)}时提醒</p>
      {stageNote && <p className="pw-sub">{stageNote}</p>}
    </div>
    {story.length > 0 && <div className="pw-story" role="group" aria-label={r!.date === view.today ? "今天的经过" : "这一天的经过"}>
      {story.map(x => <button type="button" key={x.at} aria-pressed={picked?.at === x.at} onClick={() => pick(picked?.at === x.at ? null : x.at)}><b>{x.snap.auction ? AUCTION_AT : beijingText(x.at, "time")}</b>{x.label}</button>)}
      {picked && <button type="button" onClick={() => pick(null)}>回到{head.kind === "live" ? "现在" : "最后"}</button>}
    </div>}
    {snap ? <Reading key={snap.at + (picked ? "p" : "")} plan={p} s={snap} names={view.names ?? {}} first={r?.first} /> : <div className="pw-wait">
      <strong>还没有读数</strong>
      <p>规则已保存。交易时段由后台持续核对，关掉页面也照常核对，提醒放进站内消息。<ChannelHint onOpen={connect} /></p>
    </div>}
    {!r && snap && <p>{view.live_fresh ? "这条规则刚开始盯：后台下一轮核对起算（约半分钟内），两个数同时达到时提醒你。" : "这条规则还没开始核对：后台从下一个交易时段起盯，两个数同时达到时提醒你。"}<ChannelHint onOpen={connect} /></p>}
    {r && <p>{r.date === view.today ? "今天" : r.date.slice(5)}核对了 {r.samples} 轮{r.first && r.lost && spanText(r.first_span_seconds) ? `，首次满足维持了 ${spanText(r.first_span_seconds)}` : ""}{r.changes > 1 ? `，满足和不满足之间变了 ${r.changes} 次` : ""}{r.first ? "" : "，还没出现过同时满足"}。
      {r.changes > 10 ? "经过里只留首次满足、首次不再满足和最近 10 次变化。" : ""}</p>}
    {r && r.gaps.length > 0 && <details><summary>有 {r.gaps.length} 段时间没读全行情，这些时候的状态不确定</summary>
      {r.gaps.map(g => <div key={g.from + g.to + g.reason} className="pw-sub">{beijingText(g.from, "time-sec")} — {beijingText(g.to, "time-sec")}　{g.reason}</div>)}</details>}
  </div>;
}
