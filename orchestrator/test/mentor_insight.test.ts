import {archiveReplay, publicMethodsEdition} from "./helpers/mentor_edition.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildMentorInsight, mentorInsight } from "../src/finance/mentor_insight.ts";
import { fileURLToPath } from "node:url";
import { cachedReviewDay, emptyFrame, frameFromResults, reviewPanelEvidence, type MarketFrame } from "../src/finance/mentor_insight_market.ts";
import { compareMentorCases } from "../src/finance/mentor_case_comparison.ts";
import { marketComparison } from "../src/finance/mentor_market.ts";
import type { MentorPack } from "../src/finance/mentors.ts";
import type { FetchResult } from "../src/service.ts";
import { snapshotKey, writeSnapshot } from "../src/snapshot.ts";
import { VERIFY_METRIC_KEYS } from "../src/finance/shortline/verify_metrics.ts";

const pack:MentorPack=JSON.parse(readFileSync(new URL("../../knowledge/mentors/tuixue.json",import.meta.url),"utf8"));
const date="2026-11-20";
const frame={...emptyFrame(),breadth:20,feedback:2,promotion:0.2,broken:0.25,
  sources:{cn_market_breadth_history:"沪深京",cn_shortline_daily:"东财收盘"}};

test("收盘判断把全市场隔日反馈与题材内的换手接力分开，三段各自引用该人的方法和当天行情",()=>{
  const reader=(id:string):MentorPack=>JSON.parse(readFileSync(new URL("../../knowledge/mentors/"+id+".json",import.meta.url),"utf8"));
  const trader=reader("tgb-154034");
  const current={...frame,reviewEvidence:[{key:"theme-structure",date,title:"题材内封板与接力",source:"收盘题材样本",
    text:"示例题材 涨停 17 只，首板 14只，昨天涨停的 4 只，今天 0 只继续涨停；另一题材 涨停 9 只，昨天涨停的 3 只，今天 2 只继续涨停"}]};
  const view=buildMentorInsight(trader,date,current),verdict=view.closeVerdict!;
  assert.match(verdict.judgment.text,/中位数是 2.00%.*溢价/);
  assert.match(verdict.focus.text,/示例题材.*昨天涨停的 4 只.*没续板/);
  assert.match(verdict.reversal.text,/如果开板换手后.*再调高/);
  for(const passage of Object.values(verdict)){
    const cited=passage.evidenceIds.map(id=>view.evidence.find(e=>e.id===id));
    assert.ok(cited.every(Boolean));
    assert.ok(cited.some(e=>e?.id===trader.id+"/playbook/board-handover-risk"));
    assert.ok(cited.some(e=>e?.kind==="market" && e.date===date));
  }
  const weak=buildMentorInsight(trader,date,{...current,feedback:-2});
  assert.match(weak.closeVerdict!.judgment.text,/反馈偏弱/);
  const theme=buildMentorInsight(reader("tgb-1116585"),date,current).closeVerdict!;
  assert.match(theme.judgment.text,/示例题材/);assert.match(theme.focus.text,/另一题材/);
  assert.notEqual(theme.reversal.text,verdict.reversal.text);
  const unknown=buildMentorInsight(trader,date,{...current,reviewEvidence:current.reviewEvidence.map(e=>({...e,text:"示例题材 涨停 17 只，昨日样本延续 0%"}))});
  assert.doesNotMatch(unknown.closeVerdict!.focus.text,/没续板|没把板接下去/);
  const stale=buildMentorInsight(trader,date,{...current,reviewEvidence:current.reviewEvidence.map(e=>({...e,date:"2026-11-21"}))});
  assert.doesNotMatch(JSON.stringify(stale.closeVerdict),/示例题材/);
  assert.equal(buildMentorInsight(trader,date,emptyFrame()).closeVerdict,undefined);
});

archiveReplay("相同的题库根据当日广度与接力表现给出不同结论、出处及次日条件",()=>{
  const positive=buildMentorInsight(pack,date,frame);
  const negative=buildMentorInsight(pack,date,{...frame,feedback:-2});
  assert.notEqual(positive.headline,negative.headline);
  assert.notEqual(positive.summary,negative.summary);
  assert.notEqual(positive.conditions[0].direction,negative.conditions[0].direction);
  assert.ok(positive.conditions.every(c=>VERIFY_METRIC_KEYS.includes(c.metric)));
  const ids=new Set(positive.evidence.map(e=>e.id));
  assert.ok(positive.observations.concat(positive.counterpoints).every(c=>c.evidenceIds.length>0 && c.evidenceIds.every(id=>ids.has(id))));
  assert.ok(positive.evidence.some(e=>e.kind==="behavior"));
  assert.ok(positive.evidence.some(e=>e.kind==="quote" && e.url));
  assert.deepEqual(positive.hintedCaseIds,positive.evidence.flatMap(e=>e.caseId?[e.caseId]:[]));
});
archiveReplay("11 月 20 日把盘面事实和有出处的人物推理分开，并保留不同历史动作",()=>{
  const current={...frame,breadth:5.64,feedback:-5.08};
  const view=buildMentorInsight(pack,date,current);
  assert.match(view.summary,/上涨的占 5\.64%.*昨日涨停股.*中位数为 -5\.08%/);
  assert.ok(!view.reasoning || view.reasoning.evidenceIds.some(id=>id.includes("/playbook/")));
  assert.match(view.counterpoints[0].text,/8 天仍开了新仓，4 天没有新开仓/);
  const other=buildMentorInsight({...pack,id:"other",methods:[],quotes:[],cases:[],behavior:undefined},date,current);
  assert.equal(view.summary,other.summary);
  assert.equal(other.reasoning,undefined);
  assert.match(buildMentorInsight(pack,date,{...current,breadth:50,feedback:0}).headline,/涨跌家数持平.*涨幅为零/);
});
archiveReplay("历史重放只引用揭晓日及以前的已知动作和已发表原话，隔离当日答案和未来全样本统计",()=>{
  for(const day of ["2017-04-24","2017-06-14","2017-07-25"]) {
    const view=buildMentorInsight(pack,day,emptyFrame());
    assert.ok(view.evidence.some(e=>e.kind==="market"));
    assert.ok(!view.evidence.some(e=>e.title===pack.behavior?.title));
    for(const e of view.evidence) {
      assert.ok(e.date.slice(0,10)<=day);
      if(e.caseId) assert.ok(pack.cases.find(c=>c.id===e.caseId)!.nextDate<=day);
    }
    assert.ok(!view.hintedCaseIds.includes("tx-"+day));
  }
  const last=pack.cases.at(-1)!;
  assert.deepEqual(compareMentorCases(last,[{...last,date:"2016-03-01",nextDate:"2016-03-02",scene:undefined}]),[]);
});

archiveReplay("相同的真实档案更换人物与方法编号后，研判、案例和反例保持一致",async()=>{
  const renamed={...pack,id:"archive-reader-27",name:"独立资料包",methods:pack.methods.map((m,i)=>({...m,id:"lesson-"+i}))};
  const {askMentor}=await import("../src/finance/mentor_interpretation.ts");
  const ctx={dataRoot:"",repoRoot:"",python:"",node:process.execPath};
  for (const [day,market] of [["2017-06-01",emptyFrame()],[date,frame]] as const) {
    const a=buildMentorInsight(pack,day,market), b=buildMentorInsight(renamed,day,market);
    const readings=(v:typeof a)=>v.methodRules.map(r=>[r.title,r.description,r.status]);
    assert.deepEqual(readings(b),readings(a));
    const archive=(v:typeof a)=>v.evidence.filter(e=>!e.id.includes("/playbook/")).map(e=>[e.kind,e.title,e.text,e.source]);
    assert.deepEqual(archive(b),archive(a));
    assert.equal(b.playbook.mentorId,renamed.id);
    assert.ok(b.playbook.rules.every(r=>!a.playbook.rules.some(original=>original.id===r.id)));
    assert.deepEqual(b.hintedCaseIds,a.hintedCaseIds);
    const request={question:"哪些天是反例？",history:["下跌家数超过上涨家数三倍时，是否暂缓新开仓？"]};
    const original=await askMentor(ctx,pack,a,request);
    const copied=await askMentor(ctx,renamed,b,request);
    assert.deepEqual(copied.evidence.map(e=>e.caseId),original.evidence.map(e=>e.caseId));
    assert.ok(copied.evidence.length);
  }
  const undeclared={...renamed,methods:renamed.methods.map(m=>({...m,rule:undefined,marketEvidenceNeeds:undefined}))};
  assert.deepEqual(buildMentorInsight(undeclared,date,frame).methodRules,[]);
  assert.equal(buildMentorInsight(undeclared,date,frame).reasoning,undefined);
});
test("研判回收同日复盘快照，日期冲突、未定稿或晚于复盘日的披露不会进模型资料",t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),"mentor-panels-"));
  t.after(()=>rmSync(dataRoot,{recursive:true,force:true}));
  const ctx={dataRoot,repoRoot:"",python:"",node:""};
  const point=(field:string,value:number,period=date,record_key="market")=>({field,value,period,record_key});
  const put=(endpoint:string,args:Record<string,unknown>,envelope:Record<string,unknown>,fetched_at=date+"T18:03:00+08:00")=>{
    writeSnapshot(dataRoot,snapshotKey(endpoint,"",args),{endpoint,symbol:""},
      {fetched_at,envelope:{status:"ok", ...envelope}},()=>true);
  };
  put("em_market_trend",{days:300,end:date},{evidence:[
    point("index_change_pct",-1.22,date,"index|000001"),point("index_change_pct",71,"2026-11-23","index|999999"),
  ]});
  put("cn_review_industry_close",{date},{extra:{source_close_date:"2026-11-19"},evidence:[point("board_net_sw_close",8)]});
  put("cn_shortline_turnover_top",{date,top:20},{extra:{source_close_date:date},evidence:[point("turnover_amount",12_000_000_000,date,"stock|600000")]});
  put("cn_shortline_emotion",{date},{extra:{date,settled:false},evidence:[point("money_effect_sample",777)]});
  put("cn_review_abnormal",{day:date},{extra:{date},evidence:[point("review_abnormal_near_count",1)]},"2026-11-21T09:30:00+08:00");
  const current: MarketFrame={...frame,reviewEvidence:[],reviewGaps:[],fetchedAt:[]};
  reviewPanelEvidence(ctx,current,date,Date.parse("2026-11-21T23:00:00+08:00"));
  assert.deepEqual(current.reviewEvidence.map(r=>r.key),["index","turnover"]);
  assert.match(current.reviewEvidence[0].text,/-1.22/);
  assert.doesNotMatch(current.reviewEvidence[0].text,/71|999999/);
  assert.equal(current.reviewGaps.length,11);
  assert.ok(current.reviewGaps.some(g=>g.startsWith("当日关键个股事件")));
  const view=buildMentorInsight(pack,date,current);
  assert.ok(view.evidence.some(e=>e.kind==="market" && e.title.includes("沪深京成交额前列")));
  const quoted=view.evidence.filter(e=>e.kind==="quote");
  if (publicMethodsEdition) assert.deepEqual(quoted,[]);
  else assert.ok(quoted.length>1);
});
archiveReplay("上证走势接近的真实留出场景区分少数强势和广泛上涨",()=>{
  const wide=buildMentorInsight(pack,"2017-07-03",emptyFrame());
  const narrow=buildMentorInsight(pack,"2017-07-14",emptyFrame());
  assert.notEqual(wide.headline,narrow.headline);
  assert.ok(wide.observations.some(c=>c.text.includes("78.13%")));
  assert.ok(narrow.observations.some(c=>c.text.includes("32.24%")));
});
test("只有上证日线的论坛案例按相同的指数区间对照，晚披露的操作不会提前出现",()=>{
  const scene=(day:string)=>({asOf:day+"T15:00:00+08:00",metrics:[{key:"indexClose",label:"收盘",value:3000,unit:"点",definition:"上证指数收盘",source:"指数日线"}],missing:[]});
  const base={...pack.cases[0],date:"2021-01-04",nextDate:"2021-01-05",scene:scene("2021-01-04"),market:{pct:0,d5:1,d20:2},
    evidenceType:"author_post" as const,positionPct:null,holdingCount:null,reveal:{action:"open" as const,summary:"作者自述买入",sources:["帖子"],publishedAt:"2021-01-05 15:30"}};
  const current={...base,date:"2021-01-06",scene:scene("2021-01-06")};
  assert.equal(compareMentorCases({...current,date:"2021-01-05"},[base]).length,0);
  const hit=compareMentorCases(current,[base])[0];
  assert.equal(hit.item.id,base.id);
  assert.ok(hit.common.every(metric=>metric.startsWith("上证")));
  assert.deepEqual(compareMentorCases(current,[{...base,market:{...base.market,d20:8}}]),[]);
});
archiveReplay("新人物使用同日可核实的存档行情，证据中只保留自己的方法与操作",async()=>{
  const day="2017-07-14";
  const ctx={dataRoot:"",repoRoot:fileURLToPath(new URL("../../",import.meta.url)),python:"python-disabled",node:process.execPath};
  const fresh:MentorPack={id:"reader",name:"新人物",version:"1",summary:"",cases:[],quotes:[],methods:[]};
  const viewed = await mentorInsight(ctx,fresh,day);
  const original = await mentorInsight(ctx,pack,day);
  const market = (view:typeof original)=>view.evidence.filter(e=>e.kind==="market").map(e=>[e.title,e.text,e.source]);
  assert.equal(viewed.date,day);
  assert.ok(market(viewed).length>=2);
  assert.deepEqual(market(viewed),market(original));
  assert.ok(viewed.evidence.every(e=>e.kind==="market"));
  assert.deepEqual(viewed.hintedCaseIds,[]);
  assert.ok(viewed.gaps.some(g=>g.includes("尚无可核验的人物材料")));
  assert.ok(!viewed.gaps.some(g=>g.includes("原帖披露时间")));
});
archiveReplay("近期同口径对照排除未来和远例；空白人物不继承退学的行为或原话",()=>{
  const view=buildMentorInsight({...pack,id:"new",behavior:undefined,cases:[],quotes:[],methods:[]},date,frame);
  assert.ok(!view.observations.some(r=>r.title==="近期收盘对照"));
  assert.equal(view.reasoning,undefined);
  assert.ok(!view.evidence.some(e=>e.kind!=="market" || e.date>"2026-11-20"));
  assert.ok(view.gaps.some(g=>g.includes("尚无可核验的人物材料")));
});
archiveReplay("打法在收盘用同题材连续样本；中间缺一天就保留当天事实，反例不会升级为方向依据",()=>{
  const mentor:MentorPack=JSON.parse(readFileSync(new URL("../../knowledge/mentors/tgb-1116585.json",import.meta.url),"utf8"));
  const dates=["2026-11-25","2026-11-26","2026-11-27"], day=dates[2]!;
  const current=dates.map((date,i)=>({date,previousDate:dates[i-1] ?? null,acquiredAt:date+"T16:00:00+08:00",feedback:2,promotion:25,broken:15}));
  const days=dates.map((date,i)=>({date,limitUp:[5,2,38][i]!,firstBoards:1,previous:2,continued:0}));
  const window={current,comparison:null,note:"",themes:[{name:"机器人",days}]};
  const full=buildMentorInsight(mentor,day,frame,window);
  assert.equal(full.playbookApplications.find(a=>a.ruleId==="theme-continuity")?.status,"observed");
  assert.ok(full.reasoning?.evidenceIds.some(id=>id.endsWith("/playbook-theme-window")));
  assert.equal(full.playbookApplications.find(a=>a.ruleId==="risk-confirmation")?.status,"conflicted");
  const missing=buildMentorInsight(mentor,day,frame,{...window,themes:[{name:"机器人",days:days.map((d,i)=>i===1?{...d,continued:null}:d)}]});
  assert.equal(missing.playbookApplications.find(a=>a.ruleId==="theme-continuity")?.status,"insufficient");
  assert.match(missing.reasoning?.text ?? "",/2026-11-26.*未能完整核对/);
});
test("当日收盘、已公布时间和非零口径限制实际进入的数据",()=>{
  const result = {cached:true, fetched_at:date+"T17:00:00+08:00",duration_ms:0,out_dir:"",stderr_tail:"",exit_code:0,
    envelope:{status:"ok",extra:{date,settled:true},evidence:[{field:"money_effect_median_ret",value:0,period:date},
      {field:"broken_rate",value:0.5,period:"2026-11-21"}]}} satisfies FetchResult;
  const knownBy=Date.parse("2026-11-21T12:01:00+08:00");
  const v=frameFromResults({cn_shortline_daily:result,cn_review_dragon:{...result,fetched_at:"2026-11-21T12:00:00+08:00"}},date,knownBy);
  assert.equal(v.feedback,0);
  assert.equal(v.broken,null);
  assert.equal(v.dragon,null);
  assert.ok(v.gaps.some(g=>g.includes("龙虎榜")));
  assert.equal(frameFromResults({cn_shortline_daily:{...result,fetched_at:date+"T14:56:00+08:00"}},date,knownBy).feedback,null);
  const first=buildMentorInsight(pack,date,v,undefined,new Date(knownBy));
  const revisit=buildMentorInsight(pack,date,v,undefined,new Date(knownBy+86_400_000));
  assert.equal(first.asOf, new Date(result.fetched_at).toISOString());
  assert.equal(first.asOf,revisit.asOf);
});
test("离线周末需要有实际落盘的最后一场定稿，周一不把周五数据当成周一",t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),"mentor-calendar-"));
  t.after(()=>rmSync(dataRoot,{recursive:true,force:true}));
  const ctx={dataRoot,repoRoot:"",python:"",node:""};
  const weekend=new Date("2026-11-21T10:00:00+08:00");
  assert.equal(cachedReviewDay(ctx,weekend),null);
  const endpoint="cn_shortline_daily";
  writeSnapshot(dataRoot,snapshotKey(endpoint,"",{date}),{endpoint,symbol:""},{
    fetched_at:date+"T16:01:00+08:00",envelope:{status:"ok",extra:{date,settled:true},
      evidence:[{period:date,field:"money_effect_median_ret",value:-2}]}},()=>true);
  assert.equal(cachedReviewDay(ctx,weekend),date);
  assert.equal(cachedReviewDay(ctx,new Date("2026-11-23T17:00:00+08:00")),null);
});
test("周末和盘中沿用日历给出的上一个已收盘业务日",()=>{
  const bars=Array.from({length:21},(_,i)=>({date:"2026-10-"+String(i+1).padStart(2,"0"),close:3200+i}));
  const result=marketComparison(bars,[],"2026-10-21T18:00:00+08:00",new Date("2026-10-24T12:00:00+08:00"),"2026-10-21");
  assert.equal(result.status,"ready");
  assert.equal(result.date,"2026-10-21");
});

archiveReplay("方法规则按实际案例计数并在复盘日隔离未来动作",async()=>{
  const {evaluateMethodRule,methodCounts}=await import("../src/finance/mentor_method_rules.ts");
  const rule=pack.methods.find(m=>m.id==="plan")!.rule!;
  assert.equal(evaluateMethodRule(rule,{breadth:25,premium:null,position:null}),"not_matched");
  assert.equal(evaluateMethodRule(rule,{breadth:null,premium:null,position:null}),"unknown");
  assert.deepEqual(methodCounts(pack,"plan"),{total:12,known:12,support:4,counter:8});
  assert.ok(methodCounts(pack,"plan","2017-06-01")!.total<12);
  const historical=buildMentorInsight(pack,"2017-06-01",emptyFrame());
  assert.ok(historical.methodRules.some(r=>r.methodId==="plan" && r.status==="matched" && r.evidenceIds.length));
  const modern=buildMentorInsight(pack,date,{...frame,feedback:null});
  assert.ok(modern.methodRules.some(r=>r.methodId==="follow" && r.status==="unknown"));
  assert.ok(!modern.evidence.some(e=>e.id.includes("similar-history")));
});

archiveReplay("真实支持与反例使用相同触发规则，缺失数据和方法发表时间保持隔离",()=>{
  for (const id of ["tx-2017-05-23","tx-2017-06-01"]) {
    const c=pack.cases.find(x=>x.id===id)!;
    const rule=buildMentorInsight(pack,c.date,emptyFrame()).methodRules.find(r=>r.methodId==="plan")!;
    assert.equal(rule.status,"matched");
    assert.ok(rule.evidenceIds.length);
  }
  const view=buildMentorInsight(pack,date,frame);
  assert.match(view.methodRules.find(r=>r.methodId==="follow")!.description,/口径不同/);
  assert.match(view.methodRules.find(r=>r.methodId==="manage")!.description,/缺少/);
  assert.equal(buildMentorInsight(pack,"2015-12-01",emptyFrame()).methodRules.length,0);
});

test("股海贼王二手画像受整理日期约束且不伪造案例或原话",()=>{
  const ghzw:MentorPack=JSON.parse(readFileSync(new URL("../../knowledge/mentors/ghzw.json",import.meta.url),"utf8"));
  assert.equal(ghzw.referenceProfile!.rules.length,6);
  assert.deepEqual(ghzw.cases,[]); assert.deepEqual(ghzw.quotes,[]);
  const old=buildMentorInsight(ghzw,"2026-11-23",frame);
  assert.ok(!old.evidence.some(e=>e.id.includes("reference/")));
  const current=buildMentorInsight(ghzw,"2026-11-27",frame);
  const ref=current.evidence.find(e=>e.id.includes("reference/"))!;
  assert.equal(ref.kind,"behavior"); assert.equal(ref.origin,"secondary"); assert.match(ref.text,/同题材/); assert.match(ref.text,/情绪热度 ≥ 55/); assert.match(ref.text,/改判条件/);
  const stats=current.evidence.find(e=>e.id.includes("reference-stats/"));
  if (publicMethodsEdition) assert.equal(stats,undefined);
  else {
    assert.equal(stats!.origin,"secondary"); assert.match(stats!.text,/OCR/); assert.match(stats!.text,/持仓周期/);
  }
  assert.doesNotMatch(ref.text,/权重|未经第三方审计|\.py/);
});

archiveReplay("现代反馈中位数变化不会替换按广度筛选的跨期成交样本",()=>{
  const subset = (feedback:number|null) => {
    const insight = buildMentorInsight(pack,date,{...frame,breadth:60,feedback});
    const claim = insight.observations.find(row=>row.title==="市场广度接近时的历史动作");
    assert.ok(claim);
    assert.match(claim.text,/相差不超过 15 个百分点/);
    assert.ok(!claim.evidenceIds.some(id=>id.endsWith("/feedback")));
    return claim;
  };
  assert.deepEqual(subset(12),subset(-12));
  assert.deepEqual(subset(null),subset(12));
});

test("只有资料日期的二手规则在当日收盘保持未知",()=>{
  const ref:MentorPack = {...pack,id:"example",cases:[],quotes:[],methods:[],behavior:undefined,
    referenceProfile:{source:"整理",scope:"整理样本",url:"https://example.org/ref",asOf:date,metrics:[],rules:[],invalidation:"撤回"}};
  assert.ok(!buildMentorInsight(ref,date,frame).evidence.some(e=>e.origin==="secondary"));
  assert.ok(buildMentorInsight(ref,"2026-11-23",frame).evidence.some(e=>e.origin==="secondary"));
});
