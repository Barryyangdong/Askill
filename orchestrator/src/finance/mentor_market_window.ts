import fs from "node:fs";
import { readSnapshot, snapshotKey } from "../snapshot.ts";
import { fetchEndpoint, safePath, type FetchResult, type ServiceContext } from "../service.ts";
import { retentionFloor, validDate } from "./shortline/history.ts";
import { cachedMarketSource, settledRows } from "./mentor_view_samples.ts";

const daily = "cn_shortline_daily";
const themesEndpoint = "cn_shortline_themes";
type Row = ReturnType<typeof settledRows>[number];
export interface WindowDay {
  date:string; previousDate:string|null; acquiredAt:string;
  feedback:number|null; promotion:number|null; broken:number|null;
}
export interface ThemeWindowDay {
  date:string; limitUp:number|null; firstBoards:number|null; previous:number|null; continued:number|null;
}
export interface MentorMarketWindow {
  current:WindowDay[];
  comparison:{days:WindowDay[]; matched:boolean; reason:string}|null;
  themes:{name:string; days:ThemeWindowDay[]}[];
  note:string;
}

function numberOf(rows:Row[], field:string, group?:string) {
  const value = rows.find(r=>r.field===field && (group===undefined || r.record_key===group))?.value;
  return typeof value==="number" && Number.isFinite(value) ? value : null;
}
function percentage(value:number|null) {
  return value!==null && value>=0 && value<=1 ? Number((100*value).toFixed(2)) : null;
}
function series(end:string, byDate:Map<string,WindowDay>) {
  const result:WindowDay[]=[];
  let next:string|null=end;
  while (next && result.length<3) {
    const row:WindowDay|undefined=byDate.get(next);
    if (!row) break;
    result.unshift(row);
    next=row.previousDate;
  }
  return result;
}
const measures = [
  {key:"promotion",label:"首板晋级率",tolerance:15},
  {key:"broken",label:"炸板率",tolerance:15},
  {key:"feedback",label:"昨日涨停股反馈",tolerance:2},
] as const;

// The three closing observations use the same data definition. Adjacent days must be
// explicitly linked by the feed's previous trading date, even across a long holiday.
export function compareMarketWindows(current:WindowDay[],byDate:Map<string,WindowDay>):MentorMarketWindow["comparison"] {
  if (current.length!==3) return null;
  const hits:{days:WindowDay[]; matched:boolean; distance:number; endDistance:number; reason:string}[]=[];
  for (const day of byDate.values()) {
    if (day.date>=current[0].date) continue;
    const days=series(day.date,byDate);
    if (days.length!==3) continue;
    let distance=0, endDistance=0, reason="", eligible=true;
    for (const {key,label,tolerance} of measures) {
      for (let i=0;i<3;i++) {
        const a=current[i][key], b=days[i][key];
        if (a===null || b===null) {eligible=false;break;}
        const difference=Math.abs(a-b)/tolerance;
        distance+=difference;
        if (i===2) {endDistance+=difference; if (difference>1) eligible=false;}
        if (i>0) {
          const prevA=current[i-1][key],prevB=days[i-1][key];
          if (prevA!==null && prevB!==null && Math.sign(a-prevA)!==Math.sign(b-prevB) && !reason) {
            const move=(change:number)=>change>0?"上升":change<0?"下降":"持平";
            reason=label+"在"+current[i].date+"较上一日"+move(a-prevA)+"，在"+days[i].date+"较上一日"+move(b-prevB)+"。";
          }
        }
      }
    }
    if (!eligible) continue;
    const levelsClose=measures.every(({key,tolerance})=>days.every((d,i)=>Math.abs(d[key]!-current[i][key]!)<=tolerance));
    const matched=levelsClose && !reason;
    hits.push({days,matched,distance,endDistance,reason:matched?"三个收盘的三项读数均在比较范围内，各项逐日变化方向一致。":reason || "收盘日读数接近，前两个交易日的读数差距超出比较范围。"});
  }
  hits.sort((a,b)=>Number(b.matched)-Number(a.matched) ||
    (a.matched ? a.distance-b.distance : a.endDistance-b.endDistance) || b.days[2].date.localeCompare(a.days[2].date));
  const best=hits[0];
  return best ? {days:best.days,matched:best.matched,reason:best.reason} : null;
}

function themeSeries(root:string,current:WindowDay[],knownBy:number) {
  const blocks=current.map(day=>{
    const source=cachedMarketSource(root,themesEndpoint,day.date);
    return {date:day.date,rows:settledRows(source,day.date,knownBy),acquiredAt:source?.fetched_at ?? ""};
  });
  const names=[...new Set((blocks.at(-1)?.rows ?? []).filter(r=>r.field==="topic_limit_up" && typeof r.value==="number" && r.value>0 && r.record_key)
    .sort((a,b)=>Number(b.value)-Number(a.value)).slice(0,8).map(r=>r.record_key!))];
  return {themes:names.map(name=>({name,days:blocks.map(({date,rows})=>({date,
    limitUp:numberOf(rows,"topic_limit_up",name),firstBoards:numberOf(rows,"topic_first_boards",name),
    previous:numberOf(rows,"topic_prev_members",name),continued:numberOf(rows,"topic_prev_still_up",name)}))})),
    later:blocks.some(b=>b.rows.length && Date.parse(b.acquiredAt)>Date.parse(b.date+"T23:59:59.999+08:00"))};
}

/** Only an explicit close refresh fills missing history. Saved intraday frames stay frozen. */
export async function fillMentorMarketWindow(ctx:ServiceContext,date:string,signal:AbortSignal,fetch=fetchEndpoint) {
  const floor=retentionFloor(new Date());
  const budget=AbortSignal.any([signal,AbortSignal.timeout(18_000)]);
  async function get(endpoint:string,day:string) {
    const cached=cachedMarketSource(ctx.dataRoot,endpoint,day);
    if (settledRows(cached,day,Date.now()).length) return cached;
    if (day<floor || budget.aborted) return null;
    try {
      return await fetch(ctx,{endpoint,args:{date:day},consistency:{mode:"fresh"},signal:budget,timeout_ms:10_000});
    } catch {signal.throwIfAborted();return null;}
  }
  let day=date;
  for (let i=0;i<3 && day>=floor && !budget.aborted;i++) {
    const result=await get(daily,day);
    if (!settledRows(result,day,Date.now()).length) break;
    await get(themesEndpoint,day);
    const prev=(result?.envelope.extra as {prev_date?:unknown}|undefined)?.prev_date;
    if (typeof prev!=="string" || !validDate(prev) || prev>=day) break;
    day=prev;
  }
}
export function readMentorMarketWindow(ctx:Pick<ServiceContext,"dataRoot">,date:string,knownBy:number):MentorMarketWindow {
  const dir=safePath(ctx,"snapshots");
  const byDate=new Map<string,WindowDay>();
  for (const name of fs.existsSync(dir)?fs.readdirSync(dir):[]) {
    if (!/^cn_shortline_daily-[a-f0-9]{12}\.json$/.test(name)) continue;
    const key=name.slice(0,-5);
    const data=readSnapshot<FetchResult>(ctx.dataRoot,key)?.payload;
    const extra=data?.envelope?.extra as {date?:unknown;prev_date?:unknown}|undefined;
    const day=extra?.date;
    if (!data || typeof day!=="string" || !validDate(day) || day>date || snapshotKey(daily,"",{date:day})!==key) continue;
    const rows=settledRows(data,day,knownBy);
    if (!rows.length) continue;
    const previous=extra?.prev_date;
    byDate.set(day,{date:day,previousDate:typeof previous==="string" && validDate(previous) && previous<day ? previous:null,
      acquiredAt:data.fetched_at,feedback:numberOf(rows,"money_effect_median_ret"),
      promotion:percentage(numberOf(rows,"promotion_rate","1进2")),broken:percentage(numberOf(rows,"broken_rate"))});
  }
  const current=series(date,byDate);
  const comparison=compareMarketWindows(current,byDate);
  const {themes,later}=themeSeries(ctx.dataRoot,current,knownBy);
  const retrospective=later || [...current,...(comparison?.days ?? [])].some(d=>Date.parse(d.acquiredAt)>Date.parse(d.date+"T23:59:59.999+08:00"));
  const note=[current.length<3?"连续交易日记录不足，不能判断三日演变。":!comparison?"本机定稿中没有找到收盘三项读数都接近、且可核对连续三天的历史窗口。":"",
    retrospective?"部分定稿于交易日后取得，供事后复盘。":""].filter(Boolean).join(" ");
  return {current,comparison,themes,note};
}
