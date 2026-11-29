import test from "node:test";
import assert from "node:assert/strict";
import {compareMarketWindows,type WindowDay} from "../src/finance/mentor_market_window.ts";

function block(dates:string[],promotion:number[],feedback:number[],broken:number[]):WindowDay[] {
  return dates.map((date,i)=>({date,previousDate:dates[i-1] ?? null,acquiredAt:date+"T16:00:00+08:00",promotion:promotion[i],feedback:feedback[i],broken:broken[i]}));
}
test("records that resemble a closing day can follow a different path, and overlapping intervals never count",()=>{
  const current=block(["2026-11-25","2026-11-26","2026-11-27"],[20,21.6,43.1],[-4.47,5.07,6.27],[37,30.9,9.2]);
  const prior=block(["2026-11-06","2026-11-09","2026-11-10"],[6.3,38.1,31.1],[-1.74,5.17,4.6],[30.4,44.9,17]);
  const byDate=new Map([...prior,...current].map(d=>[d.date,d]));
  const different=compareMarketWindows(current,byDate);
  assert.equal(different?.matched,false);assert.match(different!.reason,/晋级率.+上升.+下降/);
  const other=block(["2026-10-26","2026-10-27","2026-10-28"],[21,23,42],[-5,4.8,6.2],[36,30,10]);
  for(const day of other) byDate.set(day.date,day);
  assert.equal(compareMarketWindows(current,byDate)?.days[2].date,"2026-10-28");
  assert.equal(compareMarketWindows(current,byDate)?.matched,true);
  assert.equal(compareMarketWindows(current,new Map(current.map(d=>[d.date,d]))),null);
  byDate.delete(other[1].date);byDate.delete(prior[0].date);
  assert.equal(compareMarketWindows(current,byDate),null);
});
