import type { CSSProperties, ReactNode } from "react";
import { ChartNoAxesColumn, ChartPie, ChartSpline, CircleDollarSign, Grid2X2, Layers, ListFilter, type LucideIcon } from "lucide-react";
import { StockLink } from "@/components/StockLink";
import { finite, hhmm, rate, signed, tierOrder, yi } from "@/shortline/format";
import type { TodayPanels } from "@/shortline/TodayTab";
import type { LadderLevel, ThemeNode } from "@/shortline/types";
import { sectorName } from "@/shortline/sectorName";
import { InfoTip } from "../blocks/InfoTip";

function Box({ icon: Icon, title, note, children, aside, area }: {
  icon: LucideIcon; title: string; note?: string; children: ReactNode; aside?: ReactNode; area: string;
}) {
  return <section className={"mo-panel mo-" + area} aria-label={title}>
    <div className="mo-head"><h3><Icon size={15} />{title}{note && <InfoTip label={title+"口径"}>{note}</InfoTip>}</h3>{aside && <span className="ms-side">{aside}</span>}</div>
    <div className="ms-body">{children}</div>
  </section>;
}

// 按累计家数平分，每次沿长边切开，保留面积比例。输入已过滤掉无涨停的题材。
export function divideTopics(rows: ThemeNode[], x = 0, y = 0, w = 1, h = 1): { row: ThemeNode; x:number; y:number; w:number; h:number }[] {
  if (!rows.length) return [];
  if (rows.length === 1) return [{row:rows[0]!,x,y,w,h}];
  const total = rows.reduce((n,r)=>n+r.limit_up,0);
  let split = 1, sum = rows[0]!.limit_up;
  while (split < rows.length-1 && Math.abs(sum + rows[split]!.limit_up - total/2) < Math.abs(sum-total/2)) sum += rows[split++]!.limit_up;
  const f = sum/total;
  const a = rows.slice(0,split), b = rows.slice(split);
  return w*2.65 > h
    ? [...divideTopics(a,x,y,w*f,h), ...divideTopics(b,x+w*f,y,w*(1-f),h)]
    : [...divideTopics(a,x,y,w,h*f), ...divideTopics(b,x,y+h*f,w,h*(1-f))];
}

export function TopicMap({rows,selected,select,empty}: {rows:ThemeNode[];selected?:ThemeNode;select:(tag:string)=>void;empty:string}) {
  return <Box area="heat" icon={Grid2X2} title="题材热力" aside="面积 · 涨停　色阶 · 最高板" note="前十题材按涨停家数分配面积。由蓝转青表示最高连板从一板升至五板及以上。个股可归入多个题材，不可加总。">
    {rows.length ? <div className="ms-map">{divideTopics(rows).map(({row,x,y,w,h})=>
      <button key={row.tag} className="ms-tile" type="button" aria-pressed={row===selected} onClick={()=>select(row.tag)}
        aria-label={row.tag + " 涨停 " + row.limit_up + " 家，最高 " + row.highest + " 板"}
        title={row.tag+" · 涨停 "+row.limit_up+" 家 · "+row.highest+" 板 · "+row.state}
        style={{top:y*100+"%",left:x*100+"%",width:w*100+"%",height:h*100+"%","--level":Math.min(5,row.highest)} as CSSProperties}>
        <span><b>{row.tag}</b><span>{row.limit_up} 家 <em>· {row.highest} 板</em></span></span>
      </button>)}</div> : <small>{empty}</small>}
  </Box>;
}

function Blank({state,reason}:{state:string;reason?:string}) {
  return <small role="status">{state==="loading"?"正在读取…":reason || "当日无可用样本"}</small>;
}
const outcomes = ["晋级涨停","收红","小跌","跌超5%","跌停"] as const;
export function MarketSignals({panels,levels,selected,day}:{panels:TodayPanels;levels:LadderLevel[];selected?:ThemeNode;day:string}) {
  const f=panels.facts, e=panels.emotion;
  const facts=f.state==="done" && f.result?.date===day ? f.result : undefined;
  const emotion=e.state==="done" && e.result?.date===day ? e.result : undefined;
  const seal=facts?.seal_quality, fb=facts?.feedback, promo=emotion?.promotion;
  const tiers=promo?.available ? Object.entries(promo.tiers ?? {}).filter(([,t])=>t.base>0) : [];
  const matrix=fb?.available ? Object.entries(fb.matrix??{}).filter(([,v])=>v.合计>0).sort((a,b)=>tierOrder(a[0])-tierOrder(b[0])) : [];
  const weakest=fb?.available ? (fb.details??[]).filter(d=>finite(d.ret)!=null && d.ret<0).sort((a,b)=>a.ret-b.ret) : [];
  const stocks=levels.flatMap(l=>l.stocks);
  const top=stocks.filter(s=>finite(s.seal_fund)!=null).sort((a,b)=>b.seal_fund!-a.seal_fund!);
  const members=new Set(selected?.members.map(m=>m.code));
  const times=facts?.themes?.available ? facts.themes.timeline??[] : [];
  const peak=Math.max(1,...times.map(t=>t.count));
  const whole=seal?.available && finite(seal.never_broken)!=null && finite(seal.reopened)!=null && finite(seal.broken_pool)!=null && seal.never_broken!+seal.reopened! === seal.total;
  const total=whole ? seal!.total!+seal!.broken_pool! : 0;
  const ring=total>0 ? { "--solid":seal!.never_broken!*100/total+"%", "--sealed":seal!.total!*100/total+"%" } as CSSProperties : undefined;
  return <>
    <Box title="封单金额" icon={CircleDollarSign} area="fund" aside={stocks.length ? "首封 · "+top.length+" / "+stocks.length+" 家" : undefined} note="天梯中有封单数据的涨停股，按封单金额降序。青色标记为当前题材成员。">
      {top.length ? top.map((s,i)=><div className="ms-fund-row" key={s.code} data-hit={members.has(s.code)||undefined}>
        <i>{String(i+1).padStart(2,"0")}</i><StockLink name={s.name} code={s.code} meta={{date:day,boards:s.boards,themes:s.tags}}/>
        <span>{hhmm(s.first_seal)}</span><b><u style={{width:100*s.seal_fund!/Math.max(top[0]!.seal_fund!,1)+"%"}}/>{yi(s.seal_fund)}</b>
      </div>) : <Blank state={panels.ladder.state} reason="暂无封单数据"/>}
    </Box>
    <Box title="昨板反馈" icon={Layers} area="matrix" aside={fb?.available && (fb.partial?"样本不全":fb.sample!=null?fb.sample+" 家":null)} note="按昨日板位看今日结果，晋级指再次涨停。深跌对应跌超 5% 档，跌停单列。">
      {matrix.length ? <div className="ms-matrix"><div><span>昨板</span>{["晋级","收红","小跌","深跌","跌停"].map(label=><span key={label}>{label}</span>)}</div>
        {matrix.map(([key,v])=><div key={key}><b>{key}</b>{outcomes.map((name,i)=><span key={name} title={key+" · "+name+" "+(v[name]??"—")+" / "+v.合计}
          style={{backgroundColor: v[name] ? "hsl(var("+(i<2?"--up":"--down")+") / "+(.10+.50*v[name]/v.合计)+")":undefined}}>{v[name]??"—"}</span>)}</div>)}
      </div> : <Blank state={f.state} reason={fb?.reason}/>}
    </Box>
    <Box title="晋级路径" icon={ListFilter} area="rates" aside={promo?.available && promo.overall && "整体 "+(promo.overall.base!=null?promo.overall.promoted+" / "+promo.overall.base+" · ":"")+rate(promo.overall.rate)}>
      {tiers.length ? <div className="ms-rates">{tiers.map(([label,t])=><div key={label}>
        <b>{label}</b><span>{t.promoted} / {t.base}</span><strong>{rate(t.rate)}</strong>
        {t.rate!=null && <i><i style={{width:t.rate*100+"%"}}/></i>}
      </div>)}</div> : <Blank state={e.state} reason={promo?.reason}/>}
    </Box>
    <Box title="封板质量" icon={ChartPie} area="quality" aside={seal?.available && "炸板率 "+rate(seal.broken_rate)} note="触板包括最终涨停和炸板未回封两类。未开板、开板回封只统计最终涨停的股票。">
      {seal?.available ? <div className="ms-quality">
        {ring && <div className="ms-ring" style={ring}><span><b>{total}</b>触板</span></div>}
        <dl>{[["未开板",seal.never_broken],["开板回封",seal.reopened],["未回封",seal.broken_pool]].map(([label,n])=><div key={label}><dt>{label}</dt><dd>{n??"—"}</dd></div>)}</dl>
      </div> : <Blank state={f.state} reason={seal?.reason}/>}
    </Box>
    <Box title="首封分布" icon={ChartNoAxesColumn} area="time" aside="时段 · 家" note="按数据源时段统计首次封板家数，横轴标出各时段起点，时段不等长。">
      {times.length ? <div className="ms-times">{times.map(t=><div key={t.slot} title={t.slot+" · "+t.count+" 家"}><div><i style={{height:t.count/peak*100+"%"}}><b>{t.count}</b></i></div><span>{t.slot.slice(0,5)}</span></div>)}</div> : <Blank state={f.state} reason={facts?.themes?.reason}/>}
    </Box>
    <Box title="弱势样本" icon={ChartSpline} area="loss" aside={fb?.partial?"昨日强势 · 样本不全":"昨日强势 · 今日跌幅"}>
      {weakest.length ? weakest.map(s=><div className="ms-fund-row" key={s.code} data-hit={members.has(s.code)||undefined}>
        <StockLink name={s.name} code={s.code} meta={{date:day}}/><span>{s.prev_tier}</span><span>{sectorName(s.sector)||"—"}</span><b className="text-down">{signed(s.ret)}</b>
      </div>): <Blank state={f.state} reason={fb?.available && fb.details?.length?"已取样本中无下跌股":fb?.reason}/>}
    </Box>
  </>;
}
