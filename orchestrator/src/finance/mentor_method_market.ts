import type { MentorPack } from "./mentors.ts";
import type { MarketFrame } from "./mentor_insight_market.ts";
import type { FetchResult, ServiceContext } from "../service.ts";
import { readSnapshot, snapshotKey } from "../snapshot.ts";
import { KLINE_COUNT } from "./abnormal.ts";
import { packEvidenceAtClose } from "./mentor_pack_evidence.ts";
import fs from "node:fs";
import path from "node:path";

export interface ThemeSample {
  name:string; count:number; previous:number|null; continued:number|null;
  members:{name:string;code:string}[];
}
export interface MethodSamples {
  themes?:ThemeSample[];
  dragons?:{code:string;net:number}[];
  daily?:string[];
  minute?:string[];
}

function requirements(pack:MentorPack,date:string) {
  const ref=pack.referenceProfile;
  const rules=[
    ...(ref && packEvidenceAtClose(ref.asOf,date) ? ref.rules : []),
    ...pack.methods.filter(m=>packEvidenceAtClose(m.quoteDate,date)),
  ];
  return new Set(rules.flatMap(r=>r.marketEvidenceNeeds ?? []));
}

function candidates(samples:MethodSamples) {
  return [...new Set((samples.themes ?? []).flatMap(t=>t.members.map(m=>m.code)))];
}

// Request shapes used by the dashboard and public kline tool. Only read the
// selected symbols, and only snapshots acquired after this close on that day.
export function readMethodStockBars(ctx:ServiceContext,frame:MarketFrame,pack:MentorPack,date:string,now=Date.now()) {
  const samples=frame.methodSamples;
  if (!samples || !requirements(pack,date).has("stock_price_volume")) return;
  const cutoff=Date.parse(date+"T15:00:00+08:00");
  const end=Math.min(now,Date.parse(date+"T23:59:59.999+08:00"));
  samples.daily=[];
  samples.minute=[];
  for (const symbol of candidates(samples)) {
    for (const period of ["day","m5"] as const) {
      const argsList:Record<string,unknown>[]=period==="day"
        ? [{count:KLINE_COUNT},{count:500},{period:"day",adjust:"qfq",count:320},{}]
        : [{period:"m5"},{period:"m5",count:320}];
      for (const args of argsList) {
        const key=snapshotKey("tx_kline",symbol,args);
        if (!fs.existsSync(path.join(ctx.dataRoot,"snapshots",key+".json"))) continue;
        const result=readSnapshot<FetchResult>(ctx.dataRoot,key)?.payload;
        if (!result || result.envelope.status!=="ok" || !(Date.parse(result.fetched_at)>=cutoff && Date.parse(result.fetched_at)<=end)) continue;
        const extra=result.envelope.extra as {code?:string;period?:string;last3?:{date?:string;datetime?:string;close?:number;volume?:number}[]}|undefined;
        if (extra?.code?.replace(/^(sh|sz|bj)/i,"")!==symbol || extra.period!==period || !Array.isArray(extra.last3)) continue;
        const [prev,last]=extra.last3.slice(-2);
        if (!prev || !last || !Number.isFinite(last.close) || !Number.isFinite(prev.close) || !(prev.close!>0 && last.close!>0)) continue;
        if (period==="day") {
          if (last.date!==date || !prev.date || prev.date>=date || !Number.isFinite(prev.volume) || !Number.isFinite(last.volume) || !(prev.volume!>0 && last.volume!>=0)) continue;
          samples.daily.push(symbol+" 收盘较 "+prev.date+" "+((last.close!/prev.close!-1)*100).toFixed(2)+"%，成交量为对应前一根日线的 "+(last.volume!/prev.volume!).toFixed(2)+" 倍");
        } else {
          if (last.datetime!==date+" 15:00" || prev.datetime!==date+" 14:55") continue;
          samples.minute.push(symbol+" 14:55 收于 "+prev.close+" 元，15:00 收于 "+last.close+" 元");
        }
        frame.fetchedAt.push(result.fetched_at);
        break;
      }
    }
  }
}

export function methodMarketContext(pack:MentorPack,date:string,frame:MarketFrame) {
  const needs=requirements(pack,date);
  const evidence:{key:string;title:string;text:string;source:string}[]=[];
  const gaps:string[]=[];
  const samples=frame.methodSamples ?? {};
  const themes=samples.themes ?? [];
  if (needs.has("theme_followthrough")) {
    if (themes.length) evidence.push({key:"method-theme-followthrough",title:"题材涨停样本与市场对照",
      source:"收盘题材事件树（涨停原因归组）"+(frame.breadth!==null?"、沪深京收盘涨跌家数":""),
      text:themes.map(t=>t.name+" 涨停 "+t.count+" 只"+
        (t.previous!==null && t.continued!==null?"；上日涨停 "+t.previous+" 只中本日仍涨停 "+t.continued+" 只":"")+
        (t.members.length?"；按有效高度排列的部分涨停样本 "+t.members.map(m=>m.name+"("+m.code+")").join("、"):"")).join("。")+
        (frame.breadth!==null?"。全市场上涨占涨跌家数 "+frame.breadth.toFixed(2)+"%（剔平盘）。":"。")+"涨停样本有选择偏差，无法据此判断整个题材跑赢市场。"});
    else gaps.push("缺少所选日的题材涨停样本，无法逐题材核对跟随。");
    gaps.push("缺少同日完整题材成分及各股涨跌幅，无法比较整组上涨占比、涨幅中位数和市场基准。");
  }
  if (needs.has("stock_price_volume")) {
    if (samples.daily?.length) evidence.push({key:"method-stock-price-volume",title:"题材样本个股收盘量价",source:"腾讯个股日 K、收盘题材事件树",text:samples.daily.slice(0,6).join("；")+"。仅覆盖所列涨停样本。"});
    else gaps.push("题材样本缺少配对的个股收盘价与成交量，无法核对个股价涨量增。");
    if (samples.minute?.length) evidence.push({key:"method-stock-minutes",title:"题材样本尾盘五分钟价格",source:"腾讯个股五分钟 K、收盘题材事件树",text:samples.minute.slice(0,6).join("；")+"。仅覆盖尾盘两点，无法确认全天资金承接。"});
    else gaps.push("题材样本缺少可核对的个股分时数据，无法判断盘中持续承接。");
  }
  if (needs.has("dragon_activity")) {
    const codes=new Set(candidates(samples));
    const matched=samples.dragons?.filter(r=>codes.has(r.code)).slice(0,8) ?? [];
    if (matched.length) evidence.push({key:"method-dragon-activity",title:"题材涨停样本中的当日龙虎榜披露",source:"题材事件树与当日龙虎榜披露按股票代码匹配",
      text:matched.map(r=>r.code+" 披露净额 "+(r.net/1e8).toFixed(2)+" 亿元").join("；")+"。披露可能包含多日区间，仅核对当日披露的榜单记录。"});
    else gaps.push("所取题材样本与当日龙虎榜缺少可配对的记录，无法判断这些个股的龙虎活跃度。");
  }
  return {evidence,gaps};
}
