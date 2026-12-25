import { useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { useMarketSelection } from "@/components/MarketSelection";
import { StockLink } from "@/components/StockLink";
import { InfoTip } from "../review/blocks/InfoTip";
import { themeCountText } from "../review/readingRules";
import { hhmm, rate, signed, pctColor, safeArray, finite } from "./format";
import type { FeedbackCell, FeedbackDetail, ThemeNode, ThemeTree } from "./types";
import { sectorName } from "./sectorName";
// 分板位反馈的格子样式（rd-*）：复盘和盯盘都用 FeedbackGrid，样式跟着组件走
import "./reviewDetails.css";

const groups = ["晋级涨停", "收红", "小跌", "跌超5%", "跌停"] as const;
type Group = typeof groups[number];
type Cell = { tier: string; group: Group };

/**
 * Click a recorded cohort to see its actual members. Counts never depend on the detail subset.
 * labels / rateLabel：盯盘按时段换列名（竞价「高开 / 平低开」「高开率」、盘中「红盘」），格子和明细仍按五档的键对；
 * totals：板位旁边写昨日涨停多少只（含还没行情的）；不给就写进了格子的只数。fill：明细撑满面板剩下的高度（盯盘看板）。
 */
export function FeedbackGrid({tiers, matrix, details, labels, rateLabel = "晋级率", totals, fill = false}: {
  tiers: string[]; matrix:Record<string, FeedbackCell>; details:FeedbackDetail[];
  labels?: Record<Group, string>; rateLabel?: string; totals?: Record<string, number>; fill?: boolean;
}) {
  const [cell, set] = useState<Cell | null>(null);
  const name = (g: string) => labels?.[g as Group] ?? (g === "晋级涨停" ? "晋级" : g);
  const shown = cell ? details.filter(d => d.prev_tier === cell.tier && d.result === cell.group) : details;
  return <div className={fill ? "rd-feedback rd-feedback-fill" : "rd-feedback"}>
    <div className="rd-matrix" role="group" aria-label="昨日板位与今日结果">
      <div><span>昨板</span>{groups.map(g=><span key={g}>{name(g)}</span>)}<span>{rateLabel}</span></div>
      {tiers.map(tier => {
        const row = matrix[tier]!;
        return <div key={tier}><b>{tier} <small>{totals?.[tier] ?? row.合计}</small></b>
          {groups.map((group,i) => {
            const n = row[group];
            const selected = cell?.group === group && cell.tier === tier;
            return <button type="button" key={group} aria-label={tier+" · "+name(group)+" "+(n ?? "—")+" 家"}
              title={tier+" · "+name(group)+" / "+row.合计} aria-pressed={selected} disabled={!n || !details.length}
              style={n && row.合计 ? {backgroundColor:"hsl(var("+(i<2?"--up":"--down")+") / "+(.11+.51*n/row.合计)+")"} : undefined}
              onClick={()=>set(selected ? null : {tier, group})}>{n ?? "—"}</button>;
          })}
          <strong>{rate(row.晋级率)}</strong>
        </div>;
      })}
    </div>
    {details.length > 0 && <div className="rd-individual">
      <header>{cell ? <button type="button" onClick={()=>set(null)}>{cell.tier} · {name(cell.group)} <X size={12}/></button> : "个股明细"}<span>{shown.length} 只 · 涨幅升序</span></header>
      <div tabIndex={0} aria-label="板位反馈明细">
        {shown.map(d=><div className="rd-pair" key={d.code} title={[d.name,d.code,d.prev_tier,name(d.result),sectorName(d.sector)].join(" · ")}>
          <StockLink code={d.code} name={d.name}/><span>{d.prev_tier}</span><b className={pctColor(d.ret)}>{signed(d.ret)}</b><span>{name(d.result)}</span><span>{sectorName(d.sector)}</span>
        </div>)}
        {!shown.length && <small>该分组暂无个股明细</small>}
      </div>
    </div>}
  </div>;
}

export function TopicBreakdown({tree, rows, open}: {tree?:ThemeTree; rows:ThemeNode[]; open?:(name?:string)=>void}) {
  const current = useMarketSelection();
  const peak = Math.max(1, ...rows.map(t=>t.limit_up));
  const [order, setOrder] = useState<"limit_up"|"highest"|"continuation_rate"|"first_seal">("limit_up");
  const sorted = [...rows].sort((a,b)=>{
    if(order==="first_seal") return (a.first_seal || "99").localeCompare(b.first_seal || "99");
    return (b[order] ?? -1) - (a[order] ?? -1);
  });
  const selected = rows.find(t=>t.tag===current?.theme) ?? sorted[0];
  const sort = (key:typeof order, label:string) => <button type="button" aria-pressed={order===key} onClick={()=>setOrder(key)}>{label}{order===key ? key==="first_seal"?" ↑":" ↓":""}</button>;
  return <div className="rd-topics">
    <header><span>{themeCountText(tree?.tag_count, tree?.theme_count_today)}</span><span>覆盖 {tree?.covered ?? "—"}/{tree?.total_limit_up ?? "—"} 只</span>
      <span>头部 {rate(tree?.concentration)}</span>
      <InfoTip label="归因来源与口径">平台归因，非公司确认。深蓝表示首板，青色表示连板。{tree?.source_note}</InfoTip>
    </header>
    <div className="rd-topic-table" tabIndex={0} aria-label="题材对照">
      <div className="rd-topic-row rd-topic-heading"><span>题材</span><span>状态</span>{sort("limit_up","涨停")}{sort("highest","最高")}{sort("first_seal","首封")}{sort("continuation_rate","延续")}</div>
      {sorted.map(t=><button type="button" className="rd-topic-row" key={t.tag}
        title={t.tag+" · 首板 "+t.first_boards+" · 连板 "+t.consec_boards+" · "+t.state}
        aria-pressed={t===selected} onClick={()=>current?.chooseTheme(t.tag)}>
        <b>{t.tag}</b><span data-state={t.state}>{t.state}</span>
        <span className="rd-stack"><i><i style={{width:100*t.first_boards/peak+"%"}}/><i style={{width:100*t.consec_boards/peak+"%"}}/></i>{t.limit_up}</span>
        <span>{t.highest ?? "—"} 板</span><span>{hhmm(t.first_seal)}</span><span>{rate(t.continuation_rate)}</span>
      </button>)}
    </div>
    {selected && <div className="rd-members">
      <header><b>{selected.tag}</b><span>{selected.state}</span>
        {open && <button type="button" onClick={()=>open(selected.tag)}>题材复盘<ArrowUpRight size={12}/></button>}</header>
      <div>首板 {selected.first_boards}　连板 {selected.consec_boards}　炸板 {selected.broken}　跌停 {selected.limit_down}</div>
      <div>首封 {hhmm(selected.first_seal)}　末封 {hhmm(selected.last_seal)}　昨日 {selected.prev_members ?? "—"} 家 · 延续 {selected.prev_still_up ?? "—"} 家</div>
      <div className="rd-member-list">
        {safeArray<ThemeNode["members"][number]>(selected.members).map(m=><div key={m.code} title={m.code+" · 首封 "+hhmm(m.first_seal)}>
          <StockLink code={m.code} name={m.name} meta={{boards:m.boards,themes:[selected.tag]}}/>
          <span>{m.label ?? m.boards+"板"}</span><span>{hhmm(m.first_seal)}</span>
        </div>)}
      </div>
    </div>}
  </div>;
}

export function FractionBar({value, color="accent"}:{value?:number|null; color?: "accent"|"up"|"down"|"warn"}) {
  const n=finite(value);
  return n == null ? null : <div className="rd-fraction" aria-hidden><i style={{background:"hsl(var(--"+color+"))", width:Math.max(0,Math.min(100,n*100))+"%"}}/></div>;
}
