import { readJsonIfExists } from "../../fsutil.ts";
import { safePath, type ServiceContext } from "../../service.ts";

export interface ScanBreadth { observedAt:string; expected:number; sample:number; up:number; down:number; flat:number }
interface Scan {
  day?:string; expected?:number; completed_at?:string;
  quotes?:{symbol?:string; price?:number; pct?:number; quote_time?:string}[];
}

/** Freeze the public scanner's breadth alongside a slot, while its observation is still current. */
export function freshScanBreadth(ctx:ServiceContext,day:string,at:Date):ScanBreadth|null {
  const scan=readJsonIfExists<Scan>(safePath(ctx,"market-scan.json"));
  if(scan?.day!==day || !scan.completed_at || !Number.isSafeInteger(scan.expected) || !(scan.expected!>0) || !Array.isArray(scan.quotes)) return null;
  const completed=Date.parse(scan.completed_at);
  if(!(completed<=at.getTime() && completed>=at.getTime()-60_000)) return null;
  const dayDigits=day.replaceAll("-","");
  const seen=new Set<string>();
  let up=0, down=0, flat=0;
  for(const quote of scan.quotes) {
    if(!quote.symbol || seen.has(quote.symbol) || !/^(sh|sz|bj)\d{6}$/.test(quote.symbol) ||
      !(typeof quote.price==="number" && quote.price>0) || typeof quote.pct!=="number" || !Number.isFinite(quote.pct)) continue;
    const ts=quote.quote_time;
    if(!ts || !/^\d{14}$/.test(ts) || !ts.startsWith(dayDigits)) continue;
    const observed=Date.parse(day+"T"+ts.slice(8,10)+":"+ts.slice(10,12)+":"+ts.slice(12,14)+"+08:00");
    if(!(observed<=completed && observed>=at.getTime()-60_000)) continue;
    seen.add(quote.symbol);
    if(quote.pct>0) up++; else if(quote.pct<0) down++; else flat++;
  }
  return seen.size && seen.size<=scan.expected! ? {observedAt:scan.completed_at,expected:scan.expected!,sample:seen.size,up,down,flat} : null;
}
