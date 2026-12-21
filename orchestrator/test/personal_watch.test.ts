import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import "../src/finance/register.ts";
import type { PersonalWatchMembers, PersonalWatchPlan } from "../src/finance/contract/personal_watch.ts";
import { rememberCalendar } from "../src/finance/shortline/calendar_cache.ts";
import type { MarketQuote } from "../src/finance/shortline/market_scan.ts";
import { personalWatchAction, personalWatchSummary, personalWatchView, samplePersonalMarket, samplePersonalWatches } from "../src/finance/shortline/personal_watch.ts";
import { missingSpans, personalWatchReadings, recordPersonalWatch, type WatchRound } from "../src/finance/shortline/personal_watch_readings.ts";
import { type Universe, universeFile } from "../src/finance/shortline/theme_universe.ts";
import { notifyOverview } from "../src/notify.ts";
import type { ServiceContext } from "../src/service.ts";
import { runView, runViewAction } from "../src/views.ts";
import { userStore } from "../src/user_store.ts";

const signal = new AbortController().signal;
const date = "2026-11-02", previousDay = "2026-10-30";
const at = (time: string, day = date) => new Date(`${day}T${time}+08:00`);
const universe: Universe = {
  schema: 1, date: previousDay, built_at: at("18:00", previousDay).toISOString(), source: "样例", rule: "样例",
  counts: { level1: 0, level2: 1, stocks: 3, concept: 1, industry2: 0 }, failed: [], excluded: [],
  themes: [{ code: "T", name: "测试题材", kind: "concept", level: 2, parent: null, parent_overlap: null, cross: false, members: ["sh600000","sh600001"] }],
  stocks: { sh600000: ["甲",null,null,null], sh600001: ["乙",null,null,null], sz000001: ["丙",null,null,null] },
};
const rule = { name: "独立测试", codes: ["600001","000001"], theme: "T", min_sealed: 1, min_up: 1 };
const plan: PersonalWatchPlan = { ...rule, theme_name: "测试题材", id: "id", version: 1, previous: null, created_at: at("09:29").toISOString(), stopped_at: null };
const quote = (symbol: string, time: string, price: number): MarketQuote => ({
  symbol, name: universe.stocks[symbol]![0], price, pct: null, open: null, high: null, low: null, amount: null,
  last_close: 10, limit_up: 11, quote_time: date.replaceAll("-","") + time.replaceAll(":",""), source: "测试快照",
});
function frame(time: string, hit = true): WatchRound {
  const now = at(time);
  return {
    now, close: time >= "15:00", scannedAt: now.toISOString(), previousDay, universe,
    quotes: [quote("sh600000", time, hit ? 11 : 10), quote("sh600001", time, 10), quote("sz000001", time, 10.1)],
  };
}

test("同轮核对：题材和固定名单分别计数，平盘不算高于昨收，未覆盖不作零", () => {
  const f = frame("10:00:00");
  const read = (extra: Partial<WatchRound>) => personalWatchReadings({ ...f, ...extra })(plan);
  assert.deepEqual(read({}).sealed_codes, ["600000"]);
  assert.deepEqual(read({}).stocks.map(s => s.up), [false, true]);
  assert.equal(read({}).met, true);
  assert.equal(read({ quotes: f.quotes.slice(1) }).met, null);
  assert.equal(read({ quotes: f.quotes.slice(0,2) }).met, null);
  assert.equal(read({ quotes: [] }).up, null);
  assert.equal(read({ quotes: [] }).sealed, null);
  assert.equal(read({ quotes: [f.quotes[0]!,f.quotes[2]!] }).met, true);
  assert.equal(read({ quotes: [f.quotes[0]!,f.quotes[1]!,quote("sz000001","10:00:00",10)] }).met, false);
  assert.equal(read({ universe: { ...universe, date } }).met, null);
  assert.equal(read({ scannedAt: at("09:51").toISOString() }).met, null);
  assert.equal(read({ now: at("10:02") }).met, null);
  assert.equal(personalWatchReadings(f)({ ...plan, created_at: at("10:00:01").toISOString() }).met, null);
  assert.equal(read({ quotes: f.quotes.map(q => ({ ...q, limit_up: null })) }).met, null);
  assert.equal(read({ quotes: f.quotes.map(q => ({ ...q, quote_time: "20261030150000" })) }).met, null);
  assert.equal(read({ ...frame("15:01:00"), quotes: frame("14:59:59").quotes }).met, null);
  assert.equal(read({ ...frame("15:03:00"), quotes: frame("15:00:00").quotes }).met, true);
});

test("切换不重报，未知不报失效，缺口排除午休，首存证据不被反复命中冲掉", () => {
  assert.deepEqual(missingSpans(date, at("11:29").toISOString(), at("13:01").toISOString()), []);
  assert.equal(missingSpans(date, at("11:26").toISOString(), at("13:05").toISOString()).length, 2);
  const snap = (t: string, hit = true) => personalWatchReadings(frame(t, hit))(plan);
  let row = recordPersonalWatch(plan, date, snap("09:30:30"), false);
  assert.equal(recordPersonalWatch(plan, date, row.latest, false, row), row);
  assert.equal(recordPersonalWatch(plan,date,snap("09:32:00",false),false,row).first_span_seconds,90);
  const unknown = { ...snap("09:31:00",false), met: null };
  row = recordPersonalWatch(plan,date,unknown,false,row);
  assert.equal(row.lost,null);
  assert.equal(row.changes,0);
  for (let i=0;i<16;i++) row = recordPersonalWatch(plan,date,snap(`09:${32+i}:00`,i%2===1),false,row);
  assert.equal(row.first_span_seconds, null, "09:31 无法判定，不能声称连续满足");
  assert.equal(row.changes, 16);
  assert.equal(row.transitions?.length, 10);
  assert.equal(row.first?.at,at("09:30:30").toISOString());
  assert.equal(row.lost?.at,at("09:32:00").toISOString());
  assert.deepEqual(row.pending,["first","lost"]);
  row = recordPersonalWatch(plan,date,snap("15:01:00"),true,row);
  assert.equal(recordPersonalWatch(plan,date,snap("15:05:00",false),true,row),row);
  assert.deepEqual(row.pending,["first","lost","close"]);
  assert.ok(row.gaps.some(g => g.reason.includes("超过两分钟")));
});

test("首段时长只计交易时段，核对中断、缺报或收盘等待都不能冒充持续满足", () => {
  const tick = (t: string, met = true) => ({ ...personalWatchReadings(frame(t))(plan), met, reason: null });
  const start = recordPersonalWatch(plan,date,tick("11:29:00"),false);
  assert.equal(recordPersonalWatch(plan,date,tick("13:01:00",false),false,start).first_span_seconds,120);
  assert.equal(recordPersonalWatch(plan,date,tick("13:03:00",false),false,start).first_span_seconds,null);
  const partial = recordPersonalWatch(plan,date,{...tick("11:29:30"),reason:"名单有一只缺报"},false,start);
  assert.equal(recordPersonalWatch(plan,date,tick("13:01:00",false),false,partial).first_span_seconds,null);
  const pm = recordPersonalWatch(plan,date,tick("14:59:00"),false);
  assert.equal(recordPersonalWatch(plan,date,tick("15:06:00"),true,pm).first_span_seconds,60);
});

function context(dataRoot: string): ServiceContext {
  return { dataRoot, node: process.execPath, python: "python3", repoRoot: process.cwd() };
}
function putUniverse(root: string, u = universe) {
  fs.mkdirSync(path.join(root, "snapshots"), { recursive: true });
  fs.writeFileSync(universeFile(root, u.date), JSON.stringify(u));
}
const save = { ...rule, action: "save" };
test("视图读写和成分名单都要核实。请求不能伪造版本、时间和题材名", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"pw-access-"));
  t.after(() => fs.rmSync(root,{ recursive:true,force:true }));
  const ctx = context(root);
  await assert.rejects(personalWatchAction(ctx,save,at("09:00")), /名单未就绪/);
  putUniverse(root);
  for (const bad of [{codes:[]},{codes:["600000","600000"]},{codes:["510300"]},{codes:["600999"]},{codes:["000001.HK"]},
    {min_up:3},{min_up:0},{min_up:1.5},{min_sealed:3},{theme:"unknown"},{name:" "},{id:"someone"}]) {
    await assert.rejects(personalWatchAction(ctx,{...save,...bad},at("09:00")));
  }
  const current = await personalWatchAction(ctx, { ...save, version:9, theme_name:"假的", created_at:"伪造" }, at("09:00"));
  assert.equal(current.plans[0]?.theme_name,"测试题材");
  assert.equal(current.plans[0]?.version,1);
  assert.equal(current.plans[0]?.created_at,at("09:00").toISOString());
  await assert.rejects(personalWatchAction(ctx,{...save,codes:[...save.codes].reverse()},at("09:00")), /重复/);
  await assert.rejects(personalWatchView(ctx,{date:"2026-11-03"},at("20:00")), /存档日期/);
  const historical = { ...universe, date:"2020-01-01" };
  putUniverse(root,historical);
  const roster = await runView(ctx,"personal_watch",{theme:"T"},signal) as PersonalWatchMembers;
  assert.deepEqual(roster.stocks.map(s=>s.code),["600000","600001"]);
  const saved = await runViewAction(ctx,"personal_watch",{ ...save, name:"经视图保存", min_up:2 },signal) as { plans: PersonalWatchPlan[] };
  assert.equal(saved.plans.length,2);
});

function watchSite(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"pw-local-"));
  t.after(() => fs.rmSync(root,{ recursive:true,force:true }));
  const ctx = context(root);
  putUniverse(root);
  rememberCalendar(root,date,{last_trading_day:date,is_today_trading_day:true,previous_trading_day:previousDay,session_phase:"trading"},[previousDay,date]);
  let stamp=Date.now();
  const snapshot = (time:string, quotes=frame(time).quotes) => {
    const file=path.join(root,"market-scan.json");
    fs.writeFileSync(file,JSON.stringify({day:date,completed_at:at(time).toISOString(),quotes}));
    const next = new Date(stamp += 1_000);
    fs.utimesSync(file,next,next);
  };
  return { ctx, root, snapshot };
}

test("后台沿用全市场扫描、提醒去重；停用和改版留存旧版，可按日复核", async t => {
  const { ctx, root, snapshot } = watchSite(t);
  const sample = (time:string, hit=true) => samplePersonalWatches(ctx,frame(time,hit),signal);
  let requests=0;
  const scan = async () => { requests++;snapshot("15:01:00"); };
  const settle = () => samplePersonalMarket(ctx,signal,()=>at("15:01:00"),scan);
  await settle();
  assert.equal(requests,0,"没有计划不补扫");
  const id = (await personalWatchAction(ctx,save,at("09:29"))).plans[0]!.id;
  await assert.rejects(personalWatchAction(ctx,{action:"stop",id:"someone"},at("09:29")), /版本已更新/);
  snapshot("09:30:30");
  await samplePersonalMarket(ctx,signal,()=>at("09:30:30"),scan);
  assert.equal(requests,0,"盘中不另起扫描");
  await Promise.all([sample("09:31:00"), sample("09:31:00")]);
  assert.equal((await personalWatchView(ctx,{},at("09:31"))).records[0]?.samples,2,"同一轮并发核对只记一次");
  await sample("09:31:30",false);
  await sample("09:32:00");
  await sample("09:32:30",false);
  const summary = await personalWatchSummary(ctx,at("09:33"));
  assert.deepEqual(summary.rows,[{id,name:rule.name,at:at("09:32:30").toISOString(),met:false,closed:false}]);
  assert.equal(requests,0);
  const missingClose = await personalWatchView(ctx, {date}, at("09:30","2026-11-03"));
  assert.match(missingClose.notice ?? "", /缺少收盘核对/);
  assert.equal(missingClose.records[0]?.close,null,"跨日不补造收盘");
  const current=await personalWatchAction(ctx,{...save,id,min_up:2},at("09:35:00"));
  assert.equal(current.plans[0]?.version,2);
  assert.equal(current.plans[0]?.previous,id);
  await sample("09:36:00");
  const next=await personalWatchAction(ctx,{...save,name:"另一规则"},at("09:37:00"));
  assert.equal(next.plans.length,2);
  await settle();
  await settle();
  assert.equal(requests,1,"多个计划仅一轮收盘扫描");
  const review=await personalWatchView(ctx,{date},at("17:30","2026-11-03"));
  assert.deepEqual(review.dates,[date]);
  assert.equal(review.records.length,3);
  const archive=await personalWatchSummary(ctx,at("17:30","2026-11-03"),date);
  assert.equal(archive.rows.length,3);
  assert.equal(archive.rows[0]?.lost,at("09:31:30").toISOString());
  assert.equal(archive.rows[0]?.version,1);
  assert.equal(archive.rows[1]?.version,2);
  assert.equal(archive.rows[2]?.closed,true);
  assert.equal((await personalWatchSummary(ctx,at("17:30","2026-11-03"),"2026-11-03")).rows.length,0);
  await assert.rejects(personalWatchSummary(ctx,at("17:30"),"2099-01-01"),/不晚于/);
  const row=review.records[0]!;
  assert.equal(row.plan.min_up,1);
  assert.equal(row.plan.stopped_at,at("09:35").toISOString());
  assert.equal(row.first?.at,at("09:30:30").toISOString());
  assert.equal(row.lost?.at,at("09:31:30").toISOString());
  assert.equal(row.close,null);
  assert.equal(review.records[1]?.close?.met,false);
  assert.equal(review.records[2]?.close?.met,true);
  const inbox=(await notifyOverview(ctx,{def:null})).inbox.items;
  assert.equal(inbox.length,4);
  for (const event of ["first", "lost"]) {
    assert.equal(inbox.filter(m=>m.link===`/watch/personal?plan=${id}&day=${date}&event=${event}`).length,1);
  }
  assert.equal(inbox.filter(m=>m.link?.endsWith("&event=close")).length,2);
  assert.doesNotMatch(JSON.stringify(inbox),/独立测试|另一规则/);
  assert.deepEqual((await userStore(root).docs.list("personal-watch-days")).map(d=>d.id),[date]);
  for (const p of next.plans) await personalWatchAction(ctx,{action:"stop",id:p.id},at("17:00"));
  assert.equal((await personalWatchSummary(ctx,at("17:00"))).rows.length,0);
  assert.equal((await personalWatchView(ctx,{date},at("17:00"))).records.length,3);
});

test("先收到 14:59 和空报价不定稿，15:05 后仍可补扫，收件箱只收到一次收盘", async t => {
  const { ctx: shared, snapshot } = watchSite(t);
  const a = shared;
  await personalWatchAction(a,save,at("09:29"));
  await samplePersonalWatches(shared,frame("14:59:00",false),signal);
  const attempts: string[] = [];
  const check = (time:string) => samplePersonalMarket(shared,signal,()=>at(time),async () => {
    attempts.push(time);
    const quotes = time < "15:03" ? frame("14:59:59").quotes : time < "15:05" ? [] : frame("15:00:00").quotes;
    snapshot(time,quotes);
  });
  await Promise.all([check("15:01:00"),check("15:01:00")]);
  await check("15:02:00");
  await check("15:03:00");
  const interim=(await personalWatchView(a,{},at("15:04"))).records[0]!;
  assert.equal(interim.close,null);
  assert.equal(interim.latest.at,at("14:59:00").toISOString());
  assert.equal((await notifyOverview(a,{def:null})).inbox.items.length,0);
  await check("15:06:00");
  await check("15:08:00");
  await check("15:09:00");
  assert.deepEqual(attempts,["15:01:00","15:03:00","15:06:00"]);
  const closed=(await personalWatchView(a,{},at("15:10"))).records[0]!;
  assert.equal(closed.close?.met,true);
  assert.equal(closed.close?.stocks[0]?.time,"15:00:00");
  assert.equal(closed.samples,2);
  const inbox=(await notifyOverview(a,{def:null})).inbox.items;
  assert.equal(inbox.length,1);
  assert.match(inbox[0]!.link!,/&event=close$/);
});

test("收盘缓存标有完成时间也要验证每个计划，缺项限次补扫，最后保留单轮最佳证据或如实报缺", async t => {
  const { ctx: shared, snapshot } = watchSite(t);
  const a = shared;
  await personalWatchAction(a,save,at("09:29"));
  await personalWatchAction(a,{...save,name:"必须看乙",codes:["600001"]},at("09:29"));
  const good = frame("15:00:00").quotes;
  snapshot("15:01:00",[good[0]!,good[2]!]);
  const attempts:string[]=[];
  for (const minute of [1,2,3,4,5,6,7,8,9]) {
    const time = "15:0"+minute+":10";
    await samplePersonalMarket(shared,signal,()=>at(time),async () => {
      attempts.push(time);
      snapshot(time,minute===3?[good[1]!]:[]);
    });
    if(minute<8) {
      assert.equal((await notifyOverview(a,{def:null})).inbox.items.length,0);
      assert.equal((await personalWatchView(a,{},at(time))).records.length,0);
    }
  }
  assert.deepEqual(attempts,["15:01:10","15:03:10","15:05:10","15:08:10"]);
  const rows=(await personalWatchView(a,{},at("15:10"))).records;
  const first=rows.find(x=>x.plan.name===rule.name)!;
  assert.equal(first.close?.met,true,"部分报价已足以确认满足，不能被后续失败覆盖");
  assert.equal(first.close?.scanned_at,at("15:01:00").toISOString());
  assert.equal(first.close?.theme_valid,1,"不同轮次不能拼凑");
  assert.match(first.close?.reason??"",/缺有效报价/);
  const second=rows.find(x=>x.plan.name==="必须看乙")!;
  assert.equal(second.close?.met,null);
  assert.equal(second.close?.scanned_at,at("15:03:10").toISOString());
  assert.equal((await notifyOverview(a,{def:null})).inbox.items.length,2);
});

test("15:07 才启动时强扫一次，持续空报价到窗口末尾才通知缺失", async t => {
  const { ctx: shared, snapshot } = watchSite(t);
  const a = shared;
  await personalWatchAction(a,save,at("09:29"));
  let attempts=0;
  snapshot("15:06:00",[]);
  const check=(time:string)=>samplePersonalMarket(shared,signal,()=>at(time),async()=>{
    attempts++;
    snapshot(time,[]);
  });
  await check("15:07:00");
  assert.equal(attempts,1);
  assert.equal((await personalWatchView(a,{},at("15:07"))).records.length,0);
  await check("15:09:00");
  await check("15:09:30");
  assert.equal(attempts,2);
  const row=(await personalWatchView(a,{},at("15:10"))).records[0]!;
  assert.equal(row.close?.met,null);
  assert.equal(row.close?.up,null);
  assert.equal(row.close?.sealed,null);
  assert.equal((await notifyOverview(a,{def:null})).inbox.items.length,1);
});
