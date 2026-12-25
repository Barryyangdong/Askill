import { readSnapshot,snapshotKey } from "../snapshot.ts";
import type { FetchResult } from "../service.ts";
import { lineThemes,savedLadder } from "./mentor_theme_lines.ts";
import type { Basis,Quote } from "./shortline/intraday.ts";

export interface ThemeMember { code:string; name:string }
/** ways = 这条线里几种涨停原因写法各几只;只有一种时为 null */
export interface ThemePool { name:string; members:ThemeMember[]; count:number; previous:number|null; continued:number|null; ways:string|null }
export interface FrozenGroup {
  name:string; sourceDay:string; sourceAt:string;
  firstSlot?:string;
  members:(ThemeMember & {pct:number|null; quoteTime:string|null; atLimit?:boolean|null})[];
}

interface SourceRow { field?:string; record_key?:string; period?:string; value?:unknown }
export function cachedMarketSource(root:string,endpoint:string,date:string) {
  return readSnapshot<FetchResult>(root,snapshotKey(endpoint,"",{date}))?.payload ?? null;
}
export function settledRows(source:FetchResult|null,day:string,knownBy:number):SourceRow[] {
  const stamp=Date.parse(source?.fetched_at ?? "");
  const env=source?.envelope;
  const extra=env?.extra as {date?:string;settled?:boolean}|undefined;
  if (!env || env.status!=="ok" && env.status!=="partial" || extra?.date!==day || extra.settled!==true
    || !(stamp>=Date.parse(day+"T15:00:00+08:00") && stamp<=knownBy) || !Array.isArray(env.evidence)) return [];
  return (env.evidence as SourceRow[]).filter(row=>row.period===day);
}

export function themePools(rows:SourceRow[]):ThemePool[] {
  const counts=rows.filter(r=>r.field==="topic_limit_up" && typeof r.record_key==="string" && r.record_key.trim() && Number.isSafeInteger(r.value) && Number(r.value)>0);
  const pools=new Map<string,ThemePool>();
  for (const row of counts) {
    const name=row.record_key!;
    if (pools.has(name)) continue;
    const related=rows.filter(r=>r.record_key===name);
    const raw=related.find(r=>r.field==="topic_members")?.value;
    const members=new Map<string,ThemeMember>();
    for (const entry of typeof raw==="string" ? raw.split("、") : []) {
      const match=/^([^（）()]{1,32})[（(](\d{6})[）)]/.exec(entry.trim());
      if (match) members.set(match[2],{code:match[2],name:match[1].trim()});
    }
    const countOf=(key:string)=>{
      const value=related.find(r=>r.field===key)?.value;
      return Number.isSafeInteger(value) && Number(value)>=0 ? Number(value) : null;
    };
    const ways=related.find(r=>r.field==="topic_ways")?.value;
    pools.set(name,{name,count:Number(row.value),members:[...members.values()].slice(0,8),previous:countOf("topic_prev_members"),continued:countOf("topic_prev_still_up"),
      ways:typeof ways==="string" && ways ? ways : null});
  }
  return [...pools.values()].sort((a,b)=>b.count-a.count || a.name.localeCompare(b.name)).slice(0,8);
}

// 盘中只和开盘前已经收录的上日题材明细做关联，历史截面从不事后配题材。
export function frozenThemePlans(root:string,day:string,prev:string,slot:string,at:Date,prior?:FrozenGroup[]):FrozenGroup[] {
  let groups:FrozenGroup[];
  if (prior?.length) groups=prior;
  else {
    const {source}=lineThemes(root,prev,savedLadder(root,prev));
    const pools=themePools(settledRows(source,prev,Math.min(at.getTime(),Date.parse(day+"T09:25:00+08:00"))));
    groups=pools.filter(p=>p.members.length).map(p=>({name:p.name,sourceDay:prev,sourceAt:source!.fetched_at,members:p.members.map(m=>({...m,pct:null,quoteTime:null}))}));
  }
  const provisional=savedLadder(root,day);
  const env=provisional?.envelope,extra=env?.extra as {date?:string;settled?:boolean}|undefined;
  const acquired=Date.parse(provisional?.fetched_at ?? "");
  if (!provisional || !env || env.status!=="partial" && env.status!=="ok" || extra?.date!==day || extra.settled!==false ||
      !(acquired>=Date.parse(day+"T09:30:00+08:00") && acquired< Date.parse(day+"T15:00:00+08:00") && acquired<=at.getTime()) || !Array.isArray(env.evidence)) return groups;
  // 当天临时池只说明首次看到这个标签；其当时的前排样本一旦入组即冻结，避免用今天后面的入选股改早盘分母。
  const {source,lines}=lineThemes(root,day,provisional);
  if (!source || !lines) return groups;
  // 昨天叫「人形机器人」、今天并成了「机器人」的是同一条线,不当成新出现的
  const seen=new Set(groups.flatMap(g=>[g.name,lines.book.parentOf(g.name) ?? g.name]));
  const slotsLeft=Math.max(0,3-groups.filter(g=>g.sourceDay===day).length);
  const additions=themePools((source.envelope.evidence as SourceRow[]).filter(r=>r.period===day)).filter(p=>p.members.length && !seen.has(p.name)).slice(0,slotsLeft);
  return [...groups,...additions.map(p=>({name:p.name,sourceDay:day,sourceAt:source.fetched_at,firstSlot:slot,
    members:p.members.map(m=>({...m,pct:null,quoteTime:null}))}))];
}
export function measureGroups(groups:FrozenGroup[],day:string,basis:Basis,slot:string,end:Date,quotes:ReadonlyMap<string,Quote>):FrozenGroup[] {
  const endMs=end.getTime();
  // 午收/收盘抓取工作可在交易停止后数分钟完成，此时 11:30/15:00 的最后行情仍有效。
  const reference=["11:30","15:00"].includes(slot) ? Math.min(endMs,Date.parse(day+"T"+slot+":00+08:00")) : endMs;
  return groups.map(g=>({...g,members:g.members.map(({code,name})=>{
    const q=quotes.get(code);
    const match=/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(q?.quote_time ?? "");
    if (q && match && match.slice(1,4).join("-")===day) {
      const quoteTime=day+"T"+match.slice(4).join(":")+"+08:00";
      const ms=Date.parse(quoteTime);
      const timeOK=basis==="open" ? ms>=Date.parse(day+"T09:25:00+08:00") : ms>=reference-90_000;
      const px=basis==="open" ? q.open : q.price;
      if (timeOK && ms<=endMs && px!=null && px>0 && q.last_close!=null && q.last_close>0)
        return {code,name,pct:Number(((px/q.last_close-1)*100).toFixed(4)),quoteTime,
          atLimit:basis==="latest" && q.limit_up!=null && q.limit_up>0 ? px>=q.limit_up-1e-6 : null};
    }
    return {code,name,pct:null,quoteTime:null};
  })}));
}
