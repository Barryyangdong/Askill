import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import "../src/finance/register.ts";
import type { PersonalWatchBar, PersonalWatchCatalog, PersonalWatchMembers, PersonalWatchPlan, PersonalWatchProbe } from "../src/finance/contract/personal_watch.ts";
import { rememberCalendar } from "../src/finance/shortline/calendar_cache.ts";
import type { MarketQuote } from "../src/finance/shortline/market_scan.ts";
import { PERSONAL_BEAT, PERSONAL_EVENTS, personalWatchAction, personalWatchCatalog, personalWatchDigest, personalWatchNames, personalWatchProbe, personalWatchSummary, personalWatchView, samplePersonalMarket, samplePersonalWatches } from "../src/finance/shortline/personal_watch.ts";
import { missingSpans, personalWatchReadings, recordPersonalWatch, themeSealedCounts, type WatchRound } from "../src/finance/shortline/personal_watch_readings.ts";
import { type Universe, universeFile } from "../src/finance/shortline/theme_universe.ts";
import { outboundSettled, notifyAction, notifyOverview } from "../src/notify.ts";
import { wechatPoll, wechatPull, wechatStart, wechatStatus } from "../src/notify_wechat.ts";
import type { ServiceContext } from "../src/service.ts";
import { snapshots } from "../src/snapshots.ts";
import { userStore } from "../src/user_store.ts";
import { runView, runViewAction, viewStamp, viewStreamable } from "../src/views.ts";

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

test("此刻的价以这一轮扫描为准：封死的板、午后刚开盘、停牌、无涨跌幅限制的新股都判得出来", () => {
  const f = frame("10:00:00");
  const read = (extra: Partial<WatchRound>) => personalWatchReadings({ ...f, ...extra })(plan);
  // 这一轮扫描够新，票自己几分钟没成交（报价时间停在 09:40）：价格没变，照算
  const quiet = read({ quotes: [quote("sh600000","09:40:00",11), f.quotes[1]!, quote("sz000001","09:40:00",10.1)] });
  assert.equal(quiet.met, true);
  assert.deepEqual(quiet.sealed_codes, ["600000"]);
  assert.equal(quiet.reason, null);
  // 13:00 刚开盘，取回来的还是 11:30 的那一笔
  const noon = personalWatchReadings({ ...frame("13:00:05"), quotes: frame("11:30:00").quotes })(plan);
  assert.equal(noon.met, true);
  // 名单里一只今天没有报价（最新一笔是上个交易日的）：确定不高于昨收，不拖成「判断不了」
  const idle = read({ quotes: [f.quotes[0]!, { ...f.quotes[1]!, quote_time: "20261030150000" }, f.quotes[2]!] });
  assert.equal(idle.stocks[0]?.up, false);
  assert.equal(idle.stocks[0]?.reason, "今日无报价");
  assert.equal(idle.theme_valid, 2);
  assert.equal(idle.met, true);
  // 无涨跌幅限制的新股（取数层给 -1）：没有涨停价，确定不算涨停；和「没取到涨停价」不是一回事
  const free = read({ quotes: [{ ...f.quotes[0]!, limit_up: -1 }, f.quotes[1]!, f.quotes[2]!] });
  assert.equal(free.sealed, 0);
  assert.equal(free.theme_valid, 2);
  assert.equal(free.met, false);
  assert.equal(read({ quotes: [{ ...f.quotes[0]!, limit_up: null }, f.quotes[1]!, f.quotes[2]!] }).met, null);
  // 逐只带上是不是在涨停价上
  assert.deepEqual(personalWatchReadings({ ...f, quotes: [f.quotes[0]!, quote("sh600001","10:00:00",11), f.quotes[2]!] })(plan).stocks.map(s => s.sealed), [true, false]);
  // 题材成分表晚了两天照用，超过一周不用
  assert.equal(read({ universe: { ...universe, date: "2026-10-28" } }).met, true);
  assert.match(read({ universe: { ...universe, date: "2026-10-20" } }).reason ?? "", /超过一周/);
  assert.equal(read({ universe: { ...universe, date: "2026-10-20" } }).met, null);
});

test("页面现算的参考读数：不看时段和规则建立时间，按最近一轮扫描算", () => {
  const scan = frame("14:59:47");
  const late = { ...plan, created_at: at("18:00").toISOString() };
  const ref = personalWatchReadings({ ...scan, now: at("18:30"), reference: true });
  assert.equal(ref(late).met, true);
  assert.equal(ref(late).scanned_at, at("14:59:47").toISOString());
  assert.equal(personalWatchReadings({ ...scan, now: at("18:30") })(late).met, null, "后台留存仍然只认时段内、规则建好之后的行情");
  // 周末看：扫描是上周五的，今天的日期对不上也照算
  assert.equal(personalWatchReadings({ ...scan, now: at("10:00","2026-11-07"), previousDay: "2026-11-06", reference: true })(late).met, true);
  // 还没选题材的草稿：只出名单读数，不报题材的问题
  const draft = ref({ ...late, theme: "", theme_name: "" });
  assert.equal(draft.up, 1);
  assert.equal(draft.sealed, null);
  assert.equal(draft.reason, null);
  assert.deepEqual([...themeSealedCounts(scan)], [["T", 1]]);
  assert.deepEqual([...themeSealedCounts({ ...scan, quotes: [] })], [["T", null]]);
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
  await assert.rejects(personalWatchAction(ctx,save,at("09:00")), /还没准备好/);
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
  await assert.rejects(personalWatchView(ctx,{date:"2026-11-03"},at("20:00")), /不晚于今天/);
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
  await assert.rejects(personalWatchAction(ctx,{action:"stop",id:"someone"},at("09:29")), /已停止或已改过/);
  snapshot("09:30:30");
  await samplePersonalMarket(ctx,signal,()=>at("09:30:30"),scan);
  assert.equal(requests,0,"盘中不另起扫描");
  await Promise.all([sample("09:31:00"), sample("09:31:00")]);
  assert.equal((await personalWatchView(ctx,{},at("09:31"))).records[0]?.samples,2,"同一轮并发核对只记一次");
  await sample("09:31:30",false);
  await sample("09:32:00");
  await sample("09:32:30",false);
  const summary = await personalWatchSummary(ctx,at("09:33"));
  assert.equal(summary.now,at("09:33").toISOString()); // 页面按后台的时间算「刚发生」
  assert.equal(summary.rows.length,1);
  const brief=summary.rows[0]!;
  assert.deepEqual({id:brief.id,name:brief.name,at:brief.at,met:brief.met,closed:brief.closed},{id,name:rule.name,at:at("09:32:30").toISOString(),met:false,closed:false});
  assert.deepEqual({theme_name:brief.theme_name,total:brief.total,min_sealed:brief.min_sealed,min_up:brief.min_up,sealed:brief.sealed,up:brief.up},
    {theme_name:"测试题材",total:2,min_sealed:1,min_up:1,sealed:0,up:1});
  assert.deepEqual(brief.events,[{kind:"first",at:at("09:30:30").toISOString(),met:true,sealed:1,up:1},{kind:"lost",at:at("09:31:30").toISOString(),met:false,sealed:0,up:1}],
    "全站提醒靠这几条：当时的读数跟着事件走");
  // 09:30:30 满足 → 09:31:30 不再 → 09:32 又满足 → 09:32:30 又不满足：提醒只有前两次，摘要还要带上最近这一次
  assert.deepEqual([brief.first,brief.lost,brief.changed],[at("09:30:30").toISOString(),at("09:31:30").toISOString(),{at:at("09:32:30").toISOString(),met:false}]);
  assert.equal(requests,0);
  const missingClose = await personalWatchView(ctx, {date}, at("09:30","2026-11-03"));
  assert.match(missingClose.notice ?? "", /没有核对到收盘/);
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
  // 调整前的那一版在收盘前就停了：摘要里标出来，页面不把它停之前的结论当成现在的
  assert.deepEqual(archive.rows.map(r=>r.stopped===true),[true,false,false]);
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
  assert.equal(inbox.length,3);
  for (const event of ["first", "lost"]) {
    assert.equal(inbox.filter(m=>m.link===`/watch/personal?plan=${id}&day=${date}&event=${event}`).length,1);
  }
  const closeNote=inbox.find(m=>m.link===`/watch/personal?plan=${review.records[2]!.plan.id}&day=${date}`)!;
  assert.equal(closeNote.title,"收盘 · 2 条规则，1 条满足","两条规则同一轮收盘，合成一条");
  assert.doesNotMatch(JSON.stringify(inbox),/独立测试|另一规则/);
  assert.doesNotMatch(JSON.stringify(inbox),/600001|000001/,"提醒会发到外面的去处：不写规则名和名单里的代码");
  const firstNote=inbox.find(m=>m.link?.endsWith(`plan=${id}&day=${date}&event=first`))!;
  assert.equal(firstNote.title,"测试题材 · 条件满足");
  assert.match(firstNote.lines.join(" "),/09:30 · 题材内涨停 1 家（要 1 家），名单里 1 只高于昨收（要 1 只）/);
  assert.match(firstNote.lines.join(" "),/不构成投资建议/);
  assert.deepEqual((await userStore(root).docs.list("personal-watch-days")).map(d=>d.id),[date]);
  for (const p of next.plans) await personalWatchAction(ctx,{action:"stop",id:p.id},at("17:00"));
  assert.equal((await personalWatchSummary(ctx,at("17:00"))).rows.length,0);
  assert.equal((await personalWatchView(ctx,{date},at("17:00"))).records.length,3);
});

test("先收到 14:59 和空报价不定稿，15:05 后仍可补扫，收盘只提醒一次", async t => {
  const { ctx, snapshot } = watchSite(t);
  await personalWatchAction(ctx,save,at("09:29"));
  await samplePersonalWatches(ctx,frame("14:59:00",false),signal);
  const attempts: string[] = [];
  const check = (time:string) => samplePersonalMarket(ctx,signal,()=>at(time),async () => {
    attempts.push(time);
    const quotes = time < "15:03" ? frame("14:59:59").quotes : time < "15:05" ? [] : frame("15:00:00").quotes;
    snapshot(time,quotes);
  });
  await Promise.all([check("15:01:00"),check("15:01:00")]);
  await check("15:02:00");
  await check("15:03:00");
  const interim=(await personalWatchView(ctx,{},at("15:04"))).records[0]!;
  assert.equal(interim.close,null);
  assert.equal(interim.latest.at,at("14:59:00").toISOString());
  assert.equal((await notifyOverview(ctx,{def:null})).inbox.items.length,0);
  await check("15:06:00");
  await check("15:08:00");
  await check("15:09:00");
  assert.deepEqual(attempts,["15:01:00","15:03:00","15:06:00"]);
  const closed=(await personalWatchView(ctx,{},at("15:10"))).records[0]!;
  assert.equal(closed.close?.met,true);
  assert.equal(closed.close?.stocks[0]?.time,"15:00:00");
  assert.equal(closed.samples,2);
  const inbox=(await notifyOverview(ctx,{def:null})).inbox.items;
  assert.equal(inbox.length,1);
  assert.match(inbox[0]!.link!,/&event=close$/);
  // 收盘这一轮才首次满足：站内、群里只说收盘结果，页面弹的也只有这一件
  assert.equal(closed.first?.at,closed.close?.at);
  assert.deepEqual((await personalWatchSummary(ctx,at("15:10"))).rows[0]?.events?.map(e=>e.kind),["close"]);
});

test("收盘缓存标有完成时间也要验证每个计划，缺项限次补扫，最后保留单轮最佳证据或如实报缺", async t => {
  const { ctx, snapshot } = watchSite(t);
  await personalWatchAction(ctx,save,at("09:29"));
  await personalWatchAction(ctx,{...save,name:"必须看乙",codes:["600001"]},at("09:29"));
  const good = frame("15:00:00").quotes;
  snapshot("15:01:00",[good[0]!,good[2]!]);
  const attempts:string[]=[];
  for (const minute of [1,2,3,4,5,6,7,8,9]) {
    const time = "15:0"+minute+":10";
    await samplePersonalMarket(ctx,signal,()=>at(time),async () => {
      attempts.push(time);
      snapshot(time,minute===3?[good[1]!]:[]);
    });
    if(minute<8) {
      assert.equal((await notifyOverview(ctx,{def:null})).inbox.items.length,0);
      assert.equal((await personalWatchView(ctx,{},at(time))).records.length,0);
    }
  }
  assert.deepEqual(attempts,["15:01:10","15:03:10","15:05:10","15:08:10"]);
  const rows=(await personalWatchView(ctx,{},at("15:10"))).records;
  const first=rows.find(x=>x.plan.name===rule.name)!;
  assert.equal(first.close?.met,true,"部分报价已足以确认满足，不能被后续失败覆盖");
  assert.equal(first.close?.scanned_at,at("15:01:00").toISOString());
  assert.equal(first.close?.theme_valid,1,"不同轮次不能拼凑");
  assert.match(first.close?.reason??"",/没取到报价/);
  const second=rows.find(x=>x.plan.name==="必须看乙")!;
  assert.equal(second.close?.met,null);
  assert.equal(second.close?.scanned_at,at("15:03:10").toISOString());
  const notes=(await notifyOverview(ctx,{def:null})).inbox.items;
  assert.equal(notes.length,1);
  assert.equal(notes[0]!.title,"收盘 · 2 条规则，1 条满足，1 条读数不全");
  assert.match(notes[0]!.lines[1]!,/^测试题材：满足，.*只算取到报价的$/);
  assert.match(notes[0]!.lines[2]!,/^测试题材：.*没取到报价/,"读数不全的写明为什么");
});

test("15:07 才启动时强扫一次，持续空报价到窗口末尾才通知缺失", async t => {
  const { ctx, snapshot } = watchSite(t);
  await personalWatchAction(ctx,save,at("09:29"));
  let attempts=0;
  snapshot("15:06:00",[]);
  const check=(time:string)=>samplePersonalMarket(ctx,signal,()=>at(time),async()=>{
    attempts++;
    snapshot(time,[]);
  });
  await check("15:07:00");
  assert.equal(attempts,1);
  assert.equal((await personalWatchView(ctx,{},at("15:07"))).records.length,0);
  await check("15:09:00");
  await check("15:09:30");
  assert.equal(attempts,2);
  const row=(await personalWatchView(ctx,{},at("15:10"))).records[0]!;
  assert.equal(row.close?.met,null);
  assert.equal(row.close?.up,null);
  assert.equal(row.close?.sealed,null);
  assert.equal((await notifyOverview(ctx,{def:null})).inbox.items.length,1);
});

test("打开就有数：刚保存、收盘后按最近一轮扫描现算，盘中标明是此刻的读数", async t => {
  const { ctx, snapshot } = watchSite(t);
  snapshot("14:59:47");
  const saved = await personalWatchAction(ctx,save,at("18:30"));
  const id = saved.plans[0]!.id;
  assert.equal(saved.records.length,0,"收盘后保存，后台还没核对过");
  assert.equal(saved.live[id]?.met,true);
  assert.equal(saved.live[id]?.scanned_at,at("14:59:47").toISOString());
  assert.equal(saved.live_fresh,false);
  assert.deepEqual(saved.names,{ "600000":"甲" },"题材里涨停的那只带上名字");
  assert.equal(saved.notice,null);
  snapshot("10:00:00");
  const open = await personalWatchView(ctx,{},at("10:00:20"));
  assert.equal(open.live_fresh,true);
  assert.equal((await personalWatchView(ctx,{},at("10:02:00"))).live_fresh,false,"盘中超过 90 秒没有新扫描：读数照给，但不说是此刻的");
  assert.deepEqual((await personalWatchView(ctx,{date:previousDay},at("10:00:20"))).live,{},"看往日不现算");
  assert.equal("themes" in open,false,"题材清单不再跟着每次刷新下发");
});

test("挑题材和试算：各题材此刻涨停家数、名单落在哪些题材里，都不保存", async t => {
  const { ctx, root, snapshot } = watchSite(t);
  snapshot("14:59:47");
  const catalog: PersonalWatchCatalog = personalWatchCatalog(ctx,at("18:30"));
  assert.deepEqual(catalog,{ date:previousDay, as_of:at("14:59:47").toISOString(), themes:[{ code:"T",name:"测试题材",members:2,sealed:1 }] });
  const first: PersonalWatchProbe = personalWatchProbe(ctx,{ action:"probe",codes:["600001","000001"] },at("18:30"));
  assert.deepEqual(first.overlap,[{ code:"T",name:"测试题材",members:2,hit:1,sealed:1 }]);
  assert.equal(first.snapshot.up,1);
  assert.equal(first.snapshot.sealed,null);
  const themed = personalWatchProbe(ctx,{ action:"probe",codes:["600001","000001"],theme:"T" },at("18:30"));
  assert.equal(themed.snapshot.sealed,1);
  assert.deepEqual(themed.names,{ "600000":"甲" });
  assert.deepEqual(personalWatchProbe(ctx,{ action:"probe",codes:["000001"] },at("18:30")).overlap,[]);
  for (const bad of [{codes:[]},{codes:["510300"]},{codes:["600001","600001"]},{}]) assert.throws(()=>personalWatchProbe(ctx,{ action:"probe",...bad },at("18:30")));
  // 自选里只存了代码：挑名单时按代码查名称，查不到的、不是 A 股的不返回
  assert.deepEqual(personalWatchNames(ctx,{ action:"names",codes:["000001","600001","600999","510300",7] },at("18:30")).names,{ "000001":"丙","600001":"乙" });
  assert.throws(()=>personalWatchNames(ctx,{ action:"names",codes:Array.from({length:501},()=>"000001") },at("18:30")),/最多查/);
  assert.throws(()=>personalWatchNames(ctx,{ action:"names" },at("18:30")));
  for (const kind of ["personal-watch-plans","personal-watch-days"]) assert.deepEqual(await userStore(root).docs.list(kind),[]);
});

test("核对完一轮发一个节拍给开着的页面；有规则状态变了才动事件那一份，内容不含个人数据", async t => {
  const { ctx } = watchSite(t);
  const snap = snapshots(ctx.dataRoot);
  await personalWatchAction(ctx,save,at("09:29"));
  assert.equal(viewStreamable("personal_watch") && viewStreamable("personal_watch:events"),true);
  await samplePersonalWatches(ctx,frame("09:30:30",false),signal);
  const beat = await snap.read(PERSONAL_BEAT);
  assert.deepEqual(JSON.parse(beat!.body),{ scanned_at:at("09:30:30").toISOString(), at:at("09:30:30").toISOString() });
  assert.equal(await snap.read(PERSONAL_EVENTS),null,"没有规则状态变化：事件那一份不动");
  assert.equal(viewStamp(ctx,"personal_watch"),beat!.stamp);
  await samplePersonalWatches(ctx,frame("09:31:00"),signal);
  const events = await snap.read(PERSONAL_EVENTS);
  assert.ok(events && viewStamp(ctx,"personal_watch:events")===events.stamp);
  assert.notEqual((await snap.read(PERSONAL_BEAT))!.stamp,beat!.stamp);
  await samplePersonalWatches(ctx,frame("09:31:30"),signal);
  assert.equal((await snap.read(PERSONAL_EVENTS))!.stamp,events.stamp,"还是满足：不再发事件");
  assert.doesNotMatch(beat!.body+events.body,/独立测试|600001|测试题材/);
});

test("名单里的票怎样算数有四档：高于昨收、涨 3% 以上、涨 5% 以上、涨停；涨幅按两位小数比", () => {
  const f = frame("10:00:00");
  const read = (bar: PersonalWatchBar | undefined, price: number, limit: number | null = 11) => personalWatchReadings({ ...f,
    quotes: [f.quotes[0]!, f.quotes[1]!, { ...quote("sz000001","10:00:00",price), limit_up: limit }] })({ ...plan, ...(bar ? { bar } : {}) });
  assert.equal(read(undefined,10.01).up,1,"不写就是高于昨收");
  assert.equal(read("up",10).up,0);
  assert.equal(read("pct3",10.29).up,0);
  assert.equal(read("pct3",10.3).up,1,"正好 3.00% 算数（10.3/10 在浮点里并不正好是 1.03）");
  assert.equal(read("pct5",10.49).up,0);
  assert.equal(read("pct5",10.5).up,1);
  assert.equal(read("sealed",10.99).up,0);
  assert.equal(read("sealed",11).up,1);
  assert.equal(read("sealed",11).met,true);
  assert.equal(read("pct5",10.2).met,false,"题材够了、名单没到这一档：不满足");
  // 涨停这一档要有涨停价可比：没有就是不知道，不当成没涨停；价格照常给
  const unknown = read("sealed",11,null);
  assert.deepEqual([unknown.stocks[1]!.up, unknown.stocks[1]!.price, unknown.stocks[1]!.reason],[null,11,"没取到涨停价"]);
  assert.equal(unknown.met,null);
  assert.match(unknown.reason ?? "",/名单里 1 只没取到报价或涨停价/);
  // 无涨跌幅限制的新股（涨停价给 -1）：确定不算涨停
  assert.equal(read("sealed",30,-1).stocks[1]!.up,false);
});

test("保存、试算、摘要和提醒都带着名单这一档；同名单同条件、档位不同不算重复", async t => {
  const { ctx, snapshot } = watchSite(t);
  await assert.rejects(personalWatchAction(ctx,{ ...save, bar:"pct9" },at("09:20")),/怎样算数/);
  const first = await personalWatchAction(ctx,{ ...save, bar:"up" },at("09:20"));
  assert.equal("bar" in first.plans[0]!,false,"高于昨收是缺省值，不另存");
  const second = await personalWatchAction(ctx,{ ...save, bar:"pct3" },at("09:21"));
  assert.deepEqual(second.plans.map(p=>p.bar),["pct3",undefined]);
  await assert.rejects(personalWatchAction(ctx,{ ...save, bar:"pct3" },at("09:22")),/重复/);
  const quotes = (price: number) => [quote("sh600000","10:00:00",11), quote("sh600001","10:00:00",10), quote("sz000001","10:00:00",price)];
  await samplePersonalWatches(ctx,{ ...frame("10:00:00"), quotes: quotes(10.1) },signal);
  let rows = (await personalWatchSummary(ctx,at("10:00:10"))).rows;
  assert.deepEqual(rows.map(r=>[r.bar,r.met,r.up]),[["pct3",false,0],[undefined,true,1]]);
  await samplePersonalWatches(ctx,{ ...frame("10:01:00"), quotes: quotes(10.31).map(q=>({ ...q, quote_time: q.quote_time.replace("100000","100100") })) },signal);
  rows = (await personalWatchSummary(ctx,at("10:01:10"))).rows;
  assert.deepEqual(rows.map(r=>[r.bar,r.met,r.up]),[["pct3",true,1],[undefined,true,1]]);
  const notes = (await notifyOverview(ctx,{def:null})).inbox.items.map(n=>n.lines.join(" "));
  assert.equal(notes.filter(n=>/名单里 1 只涨 3% 以上（要 1 只）/.test(n)).length,1);
  assert.equal(notes.filter(n=>/名单里 1 只高于昨收（要 1 只）/.test(n)).length,1);
  snapshot("10:01:00",quotes(10.31));
  const probe = (bar: string) => personalWatchProbe(ctx,{ action:"probe",codes:save.codes,theme:"T",bar },at("10:01:10")).snapshot.up;
  assert.deepEqual([probe("up"),probe("pct3"),probe("pct5"),probe("sealed")],[1,1,0,0]);
  assert.throws(()=>personalWatchProbe(ctx,{ action:"probe",codes:save.codes,bar:"x" },at("10:01:10")),/怎样算数/);
});

test("同时最多开 10 条；停掉一条才能再建，调整已有的不占名额", async t => {
  const { ctx } = watchSite(t);
  const codes = ["600000","600001","000001"];
  const variants = codes.flatMap((c,i)=>["up","pct3","pct5","sealed"].map(bar=>({ ...save, name:`规则${i}${bar}`, codes:[c], bar })));
  for (const v of variants.slice(0,10)) await personalWatchAction(ctx,v,at("09:20"));
  await assert.rejects(personalWatchAction(ctx,variants[10]!,at("09:21")),/最多同时开 10 条规则，请先停掉不用的/);
  const now = await personalWatchView(ctx,{},at("09:21"));
  assert.deepEqual([now.max_plans,now.plans.length],[10,10]);
  const edited = await personalWatchAction(ctx,{ ...variants[0]!, id:now.plans.at(-1)!.id, min_sealed:2 },at("09:22"));
  assert.deepEqual([edited.plans.length,edited.plans[0]!.version],[10,2]);
  await personalWatchAction(ctx,{ action:"stop",id:edited.plans[0]!.id },at("09:23"));
  assert.equal((await personalWatchAction(ctx,variants[10]!,at("09:24"))).plans.length,10);
});

const traded = (symbol: string, time: string, price: number, amount: number | null = 100): MarketQuote => ({ ...quote(symbol,time,price), amount });
/** 09:25 撮合出来的一份行情：题材里 600000 竞价涨停（hit）或平开，名单里 000001 高开 */
const opening = (hit = true) => [traded("sh600000","09:25:00",hit?11:10), traded("sh600001","09:25:00",10), traded("sz000001","09:25:03",10.1)];
const auctionRound = (time: string, quotes: MarketQuote[]): WatchRound => ({ now: at(time), close: false, auction: true, scannedAt: at(time).toISOString(), previousDay, universe, quotes });

test("竞价结果的读数：只认 09:25 撮合后带成交的报价，撮合前的虚拟价不算；没成交的过了 09:26 才算竞价没成交", () => {
  const early = { ...plan, created_at: at("09:00").toISOString() };
  const read = (time: string, quotes: MarketQuote[]) => personalWatchReadings(auctionRound(time,quotes))(early);
  // 这一轮取回来的还是撮合前的虚拟匹配价（时间早于 09:25、没有成交额）：再高也不算
  const virtual = read("09:25:20",[traded("sh600000","09:24:57",11,0), traded("sh600001","09:24:57",10.5,0), traded("sz000001","09:24:57",10.6,0)]);
  assert.equal(virtual.met,null);
  assert.equal(virtual.auction,true);
  assert.match(virtual.reason ?? "",/名单里 2 只还没等到竞价结果；题材里 2 只还没等到竞价结果/);
  // 撮合出来了：竞价涨停、高开当场算数
  const fixed = read("09:25:20",opening());
  assert.equal(fixed.met,true);
  assert.deepEqual(fixed.sealed_codes,["600000"]);
  assert.deepEqual(fixed.stocks.map(s=>s.up),[false,true]);
  assert.equal(fixed.reason,null);
  // 备源不给成交额：时间在 09:25 之后、有价就认
  assert.equal(read("09:25:20",opening().map(q=>({ ...q, amount:null }))).met,true);
  // 主源的成交额按万元取整：竞价只成交了几千元的显示成 0，看成交量认它撮合了
  const tiny = read("09:26:10",opening().map(q=>q.symbol==="sz000001"?{ ...q, amount:0, volume:3 }:q));
  assert.deepEqual([tiny.met,tiny.stocks.map(s=>[s.up,s.reason])],[true,[[false,null],[true,null]]]);
  // 名单里两只都没有成交迹象：09:26 之前等一等，不当成没涨
  const quiet = [traded("sh600000","09:25:00",11), traded("sh600001","09:24:57",10.5,0), traded("sz000001","09:25:03",0,0)];
  const wait = read("09:25:40",quiet);
  assert.equal(wait.met,null);
  assert.deepEqual(wait.stocks.map(s=>s.reason),["竞价结果还没出","竞价结果还没出"]);
  // 09:26 之后扫完的一轮一定是撮合之后取的：没有成交迹象就是竞价没成交，不高于昨收、不在涨停价上
  const sure = read("09:26:10",quiet);
  assert.deepEqual(sure.stocks.map(s=>[s.up,s.sealed,s.reason]),[[false,false,"竞价没成交"],[false,false,"竞价没成交"]]);
  assert.equal(sure.theme_valid,2);
  assert.equal(sure.met,false);
  // 停牌的照旧是今日无报价
  assert.equal(read("09:26:10",[opening()[0]!, { ...opening()[1]!, quote_time:"20261030150000" }, opening()[2]!]).stocks[0]?.reason,"今日无报价");
  // 这一轮扫描早于 09:25，或已经过去太久：不算
  assert.equal(personalWatchReadings({ ...auctionRound("09:25:10",opening()), scannedAt: at("09:24:50").toISOString() })(early).met,null);
  assert.equal(personalWatchReadings({ ...auctionRound("09:28:00",opening()), scannedAt: at("09:25:20").toISOString() })(early).met,null);
  // 页面现算：扫描落在 09:25–09:30 就按竞价结果认；撮合前的扫描照当时的价给，不标成竞价结果
  const refFixed = personalWatchReadings({ now: at("09:27"), close:false, reference:true, scannedAt: at("09:26:40").toISOString(), previousDay, universe, quotes: quiet })(early);
  assert.equal(refFixed.auction,true);
  assert.equal(refFixed.met,false);
  const refEarly = personalWatchReadings({ now: at("09:20:30"), close:false, reference:true, scannedAt: at("09:20:10").toISOString(), previousDay, universe,
    quotes: [traded("sh600000","09:20:09",11,0), traded("sh600001","09:20:09",10,0), traded("sz000001","09:20:09",10.1,0)] })(early);
  assert.equal(refEarly.auction,undefined);
  assert.equal(refEarly.met,true);
});

test("竞价就满足算首次满足；竞价那几轮不发不再满足、读数不全不记成盘中缺口；结论留最早得出的那一份", () => {
  const early = { ...plan, created_at: at("09:00").toISOString() };
  const read = (time: string, quotes: MarketQuote[]) => personalWatchReadings(auctionRound(time,quotes))(early);
  let row = recordPersonalWatch(early,date,read("09:25:20",[traded("sh600000","09:24:57",11,0)]),false);
  assert.equal(row.auction?.met,null);
  assert.deepEqual(row.gaps,[]);
  assert.deepEqual(row.pending,[]);
  row = recordPersonalWatch(early,date,read("09:25:50",opening()),false,row);
  assert.equal(row.first?.auction,true);
  assert.equal(row.auction,row.first);
  assert.deepEqual(row.pending,["first"]);
  const same = recordPersonalWatch(early,date,read("09:26:20",opening()),false,row);
  assert.equal(same.auction?.at,at("09:25:50").toISOString());
  assert.equal(same.samples,3);
  // 后一轮把读数更正成不满足：竞价结果换成新的，但不发「不再满足」
  const corrected = recordPersonalWatch(early,date,read("09:26:50",opening(false)),false,same);
  assert.equal(corrected.auction?.met,false);
  assert.equal(corrected.lost,null);
  assert.deepEqual(corrected.pending,["first"]);
  // 开盘后不满足：这时才是不再满足；09:25–09:30 不算盘中的缺口，首次满足维持多久从 09:30 起算
  const open = recordPersonalWatch(early,date,personalWatchReadings(frame("09:30:30",false))(early),false,same);
  assert.equal(open.lost?.at,at("09:30:30").toISOString());
  assert.deepEqual(open.pending,["first","lost"]);
  assert.deepEqual(open.gaps,[]);
  assert.equal(open.first_span_seconds,30);
  assert.equal(open.auction?.at,at("09:25:50").toISOString());
  // 竞价没满足、盘中才满足：竞价结果和首次满足是两件事
  const unmet = recordPersonalWatch(early,date,read("09:26:10",opening(false)),false);
  assert.equal(unmet.auction?.met,false);
  assert.deepEqual(unmet.pending,[]);
  const later = recordPersonalWatch(early,date,personalWatchReadings(frame("09:31:00"))(early),false,unmet);
  assert.equal(later.first?.auction,undefined);
  assert.equal(later.auction?.met,false);
  assert.deepEqual(missingSpans(date,at("09:25:20").toISOString(),at("09:30:20").toISOString()),[]);
});

test("后台 09:25 起核对竞价结果：之前不核对、不另起扫描；竞价就满足当场提醒一次，开盘后不满足再提醒", async t => {
  const { ctx, snapshot } = watchSite(t);
  const id = (await personalWatchAction(ctx,save,at("09:10"))).plans[0]!.id;
  const tick = async (time: string, quotes: readonly MarketQuote[]) => {
    snapshot(time,[...quotes]);
    await samplePersonalMarket(ctx,signal,()=>at(time),async () => { assert.fail("竞价时段不另起扫描"); });
  };
  await tick("09:24:40",[traded("sh600000","09:24:39",11,0), traded("sh600001","09:24:39",10,0), traded("sz000001","09:24:39",10.1,0)]);
  assert.equal((await personalWatchSummary(ctx,at("09:24:50"))).rows[0]?.at,null,"09:25 之前的虚拟匹配价不核对");
  await tick("09:25:20",opening());
  const brief = await personalWatchSummary(ctx,at("09:25:30"));
  assert.deepEqual(brief.rows[0]?.events,[{ kind:"first",auction:true,at:at("09:25:20").toISOString(),met:true,sealed:1,up:1 }]);
  await tick("09:25:50",opening());
  await tick("09:26:20",opening());
  const record = (await personalWatchView(ctx,{},at("09:26:30"))).records[0]!;
  assert.equal(record.samples,3);
  assert.equal(record.auction?.at,at("09:25:20").toISOString());
  assert.equal(record.auction?.auction,true);
  let inbox=(await notifyOverview(ctx,{def:null})).inbox.items;
  assert.equal(inbox.length,1,"竞价那几轮只提醒一次");
  assert.equal(inbox[0]?.title,"测试题材 · 竞价结果就满足");
  assert.match(inbox[0]!.lines.join(" "),/09:25 竞价结果 · 题材内涨停 1 家（要 1 家），名单里 1 只高于昨收（要 1 只）/);
  assert.equal(inbox[0]?.link,`/watch/personal?plan=${id}&day=${date}&event=first`);
  await tick("09:30:30",frame("09:30:30",false).quotes);
  inbox=(await notifyOverview(ctx,{def:null})).inbox.items;
  assert.equal(inbox.length,2);
  assert.ok(inbox.some(m=>m.title==="测试题材 · 条件不再满足"));
  const after = await personalWatchSummary(ctx,at("09:31"));
  assert.deepEqual(after.rows[0]?.events?.map(e=>[e.kind,e.auction===true]),[["first",true],["lost",false]]);
});

test("提醒发到自己接上的去处：群机器人和微信各发一次，正文不带规则名和股票代码，同一条不重发；在微信里说话时回执附上今天最近一次核对的结果", async t => {
  const { ctx, snapshot } = watchSite(t);
  const id = (await personalWatchAction(ctx,save,at("09:20"))).plans[0]!.id;
  // 接上企业微信群机器人和微信（微信要本人先说一句话才能发）
  const sent: { host: string; text: string }[] = [];
  let inbound: unknown[] = [];
  const fake = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url)), body = init?.body ? JSON.parse(String(init.body)) : null;
    if (u.pathname.endsWith("/get_bot_qrcode")) return new Response(JSON.stringify({ qrcode:"Q", qrcode_img_content:"https://liteapp.weixin.qq.com/q/x?qrcode=Q" }));
    if (u.pathname.endsWith("/get_qrcode_status")) return new Response(JSON.stringify({ status:"confirmed", bot_token:"tok-SECRET", ilink_user_id:"me", baseurl:"https://ilinkai.weixin.qq.com" }));
    if (u.pathname.endsWith("/getupdates")) { const msgs = inbound; inbound = []; return new Response(JSON.stringify({ ret:0, get_updates_buf:"b", msgs })); }
    if (u.pathname.endsWith("/sendmessage")) { sent.push({ host:"wechat", text: body.msg.item_list[0].text_item.text }); return new Response(JSON.stringify({ message_id:"7500478461193313672" })); }
    sent.push({ host:u.hostname, text: body.text.content });
    return new Response(JSON.stringify({ errcode:0 }));
  }) as typeof fetch;
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  t.after(() => { globalThis.fetch = real; });
  await notifyAction(ctx,"webhooks/add",{ url:"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=693a91f6-7xxx-4bc4-97a0-0ec2sifa5aaa" },{ def:null });
  await wechatStart(ctx.dataRoot);
  assert.deepEqual(await wechatPoll(ctx.dataRoot,undefined),{ status:"bound" });
  inbound = [{ from_user_id:"me", message_type:1, create_time_ms:Date.now(), context_token:"c1", item_list:[{ type:1, text_item:{ text:"在吗" } }] }];
  assert.equal((await wechatPull(ctx)).got,true);
  assert.equal(sent.length,1,"第一句话的回执；今天还没核对过，不附读数");
  assert.doesNotMatch(sent[0]!.text,/专属盯盘/);
  sent.length = 0;

  snapshot("09:31:00");
  await samplePersonalMarket(ctx,signal,()=>at("09:31:10"));
  await outboundSettled();
  const want = /^【专属盯盘 · 测试题材 · 条件满足】\n2026-11-02 09:31 · 题材内涨停 1 家（要 1 家），名单里 1 只高于昨收（要 1 只）\n按你设的条件核对行情，不构成投资建议。\n(?:在本机)?打开:\S+\/watch\/personal\?plan=\S+&day=2026-11-02&event=first$/;
  assert.deepEqual(sent.map(x=>x.host).sort(),["qyapi.weixin.qq.com","wechat"]);
  for (const m of sent) { assert.match(m.text,want); assert.doesNotMatch(m.text,/独立测试|600001|000001/,"不带规则名和股票代码"); }
  assert.equal((await notifyOverview(ctx,{def:null})).inbox.items[0]?.link,`/watch/personal?plan=${id}&day=${date}&event=first`);
  // 下一轮还是满足：不再提醒、不再外发
  snapshot("09:31:30");
  await samplePersonalMarket(ctx,signal,()=>at("09:31:40"));
  await outboundSettled();
  assert.equal(sent.length,2);
  const ov = await notifyOverview(ctx,{def:null});
  assert.ok(ov.settings.webhooks[0]!.last_ok_at && ov.settings.wechat!.last_ok_at,"每个去处记着上次发到的时间");
  assert.equal((await wechatStatus(ctx.dataRoot))!.remaining,8,"回执 1 条、提醒 1 条");

  // 在微信里说话：回执里附上今天最近一次核对的结果（只读后台记下的，不现算）
  assert.deepEqual(await personalWatchDigest(ctx,at("09:32")),[
    "专属盯盘今天最近一次核对：",
    "测试题材：09:31 满足，题材内涨停 1 家（要 1 家），名单里 1 只高于昨收（要 1 只）",
    "按你设的条件核对行情，不构成投资建议。",
  ]);
  await personalWatchAction(ctx,{ action:"stop",id },at("09:33"));
  assert.deepEqual(await personalWatchDigest(ctx,at("09:34")),[],"没有开着的规则：不附");
});

test("同一轮里几条规则出了同一件事合成一条：一起满足、一起收盘各提醒一次，重试不重发；只有一条变的照旧单发", async t => {
  const { ctx } = watchSite(t);
  await personalWatchAction(ctx,{ ...save, name:"规则一" },at("09:20"));
  await personalWatchAction(ctx,{ ...save, name:"规则二", codes:["600000"] },at("09:21"));
  const plans = (await personalWatchAction(ctx,{ ...save, name:"规则三", min_sealed:2 },at("09:22"))).plans;
  const inbox = async () => (await notifyOverview(ctx,{def:null})).inbox.items;
  await samplePersonalWatches(ctx,frame("09:31:00"),signal);
  let [note, ...rest] = await inbox();
  assert.equal(rest.length,0,"两条一起满足，只提醒一次");
  assert.equal(note!.title,"2 条规则条件满足");
  assert.deepEqual(note!.lines,["2026-11-02 09:31",
    "测试题材：满足，题材内涨停 1 家（要 1 家），名单里 1 只高于昨收（要 1 只）", "测试题材：满足，题材内涨停 1 家（要 1 家），名单里 1 只高于昨收（要 1 只）",
    "按你设的条件核对行情，不构成投资建议。"]);
  const idOf = (name: string) => plans.find(p => p.name === name)!.id;
  assert.equal(note!.link,`/watch/personal?plan=${idOf("规则二")}&day=${date}`,"点开选中第一行那条");
  // 只有规则一的名单掉下来了：这一条自己发，点开就是它
  const f = frame("09:31:30");
  await samplePersonalWatches(ctx,{ ...f, quotes:[f.quotes[0]!,f.quotes[1]!,quote("sz000001","09:31:30",10)] },signal);
  [note, ...rest] = await inbox();
  assert.equal(rest.length,1);
  assert.equal(note!.title,"测试题材 · 条件不再满足");
  assert.equal(note!.link,`/watch/personal?plan=${idOf("规则一")}&day=${date}&event=lost`);
  // 收盘：三条合成一条，满足的排前面，正文不带规则名和股票代码
  const c = frame("15:01:00");
  const closing = { ...c, quotes:[quote("sh600000","15:00:00",11),quote("sh600001","15:00:00",10),quote("sz000001","15:00:00",10)] };
  await samplePersonalWatches(ctx,closing,signal);
  [note, ...rest] = await inbox();
  assert.equal(rest.length,2);
  assert.equal(note!.title,"收盘 · 3 条规则，1 条满足");
  assert.equal(note!.link,`/watch/personal?plan=${idOf("规则二")}&day=${date}`,"点开就是满足的那条");
  assert.deepEqual(note!.lines.map(l => l.slice(0,8)),["2026-11-","测试题材：满足，","测试题材：未满足","测试题材：未满足","按你设的条件核对"]);
  assert.match(note!.lines[0]!,/^2026-11-02 15:01$/);
  assert.doesNotMatch(note!.title + note!.lines.join(),/规则[一二三]|600000|600001|000001/);
  // 进了提醒列表、还没来得及记下「发过了」就断了：下一轮重试按同一个编号，不会多出一条
  const docs = userStore(ctx.dataRoot).docs, saved = await docs.get("personal-watch-days",date);
  await docs.put("personal-watch-days",date,JSON.stringify((JSON.parse(saved!.body) as object[]).map(row => ({ ...row, pending:["close"] }))));
  await samplePersonalWatches(ctx,{ ...closing, now:at("15:02:00") },signal);
  assert.equal((await inbox()).length,3);
  assert.deepEqual((JSON.parse((await docs.get("personal-watch-days",date))!.body) as { pending: string[] }[]).map(row => row.pending),[[],[],[]]);
});
