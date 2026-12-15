import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { activeMembership, contestId, profileId } from "../src/verticals/finance/lib/playerEnrollment.ts";
import { withRenderer, textOf } from "./helpers/render.ts";
import { analyzePlayers, type PlayerDay } from "../../orchestrator/src/finance/player_analysis_metrics.ts";

test("比赛主操作登录后开始采集，同时保留独立的默认浏览器查看入口",async()=>{
  await withRenderer(async r=>{
    const {PlayerSync}=await r.load("/src/verticals/finance/components/PlayerSync.tsx");
    const html=r.html(PlayerSync,{onChanged:()=>{}});
    assert.match(html,/<form\b[\s\S]*?登录并采集<\/button>[\s\S]*?<button type="button"[^>]*>用默认浏览器查看<\/button>[\s\S]*?<\/form>/);
  });
});

test("未绑定、非在赛或过期时只展示参赛核验与报名入口",async()=>{
  const now=Date.now();
  const record={userId:"123",checkedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+600_000).toISOString(),expired:false,matches:[{matchId:"m",name:"我的比赛"}]};
  assert.equal(profileId("https://www.tgb.cn/blog/123"),"123");
  assert.equal(profileId("123"),"123");
  assert.equal(profileId("https://www.tgb.cn.example.org/blog/123"),null);
  assert.equal(contestId("https://www.tgb.cn/spmatch/matchAll?tid=abc12"),"abc12");
  assert.equal(contestId("https://www.tgb.cn/spmatch/matchAll?tid=a&tid=b"),null);
  assert.equal(contestId("https://www.tgb.cn.example.org/spmatch/matchAll?tid=a"),null);
  assert.equal(activeMembership(record,now),true);
  for(const v of [null,{...record,matches:[]},{...record,expired:true},{...record,expiresAt:new Date(now).toISOString()}])assert.equal(activeMembership(v,now),false);
  await withRenderer(async r=>{
    const {PlayerEnrollment}=await r.load("/src/verticals/finance/components/PlayerEnrollment.tsx");
    const html=r.html(PlayerEnrollment,{membership:null,onChecking:()=>{},onVerified:()=>{}});
    assert.match(textOf(html),/核验参赛记录.*报名.*核验我的比赛/);
    assert.doesNotMatch(textOf(html),/导入数据|自选股收盘速览|读取选手持仓/);
  });
});

test("首次导入显示真实来源、表格入口和文件格式，展示预览前没有保存操作", async () => {
  await withRenderer(async r => {
    const {PlayerImport} = await r.load("/src/verticals/finance/components/PlayerImport.tsx");
    const membership={userId:"1234",checkedAt:"2026-11-22T00:00:00Z",expiresAt:"2026-11-23T00:00:00Z",expired:false,matches:[{matchId:"100",name:"赛组测试",spmatchSeq:"88"}]};
    const html = r.html(PlayerImport, {onImported:()=>{},membership});
    assert.ok(html.includes('href="https://www.tgb.cn/spmatch/matchAll?tid=100"'));
    assert.match(textOf(html),/赛组测试/);
    assert.match(textOf(html),/从官网读取全场榜单.*下载本场读取书签/);
    assert.match(textOf(html),/从表格粘贴/);
    assert.match(textOf(html),/下载格式示例/);
    assert.doesNotMatch(textOf(html),/确认导入/);
  });
});

test("有数据的首屏、股票表及选手榜展示同一版本", async () => {
  const date="2026-11-20";
  const day:PlayerDay={date,rankComplete:true,expected:2,players:[
    {id:"p1",name:"参赛甲",rank:1,state:"reported",dayReturn:.1,totalReturn:.2,exposure:.5,holdingsState:"complete",symbols:["600000"]},
    {id:"p2",name:"参赛乙",rank:2,state:"reported",dayReturn:0,totalReturn:0,exposure:0,holdingsState:"empty",symbols:[]}
  ]};
  const analysis=analyzePlayers([day],{date,rankBasis:"today",n:1,watch:["600000"]});
  const contest={matchId:"m",matchName:"测试比赛",divisionId:"all",divisionName:"总榜",dates:[date]};
  const props={result:{analysis,date,revision:2,asOf:date,importedAt:"2026-11-20T10:00:00Z",followed:[]},contest,query:"",onReload:()=>{}};
  await withRenderer(async r=>{
    const {PlayerResults}=await r.load("/src/verticals/finance/components/PlayerResults.tsx");
    const {MemoryRouter}=await r.load("react-router-dom");
    const page=(tab:string)=>textOf(r.html(()=>createElement(MemoryRouter,{initialEntries:["/player-analysis?tab="+tab]},createElement(PlayerResults,props)),{}));
    const overview=page("overview");
    assert.match(overview,/当日有效报单.*2 \/ 2.*全组盈利占比.*50%.*领先 100% · 落后 0%/);
    assert.match(overview,/分组对照.*盈利人数占比.*50%.*1 \/ 2 人/);
    assert.match(overview,/领先组在拿什么.*600000.*\+50\.0 pp/);
    assert.match(overview,/收盘仓位分布.*关注选手盘后变化.*还没有关注选手.*自选股收盘速览/);
    assert.match(overview,/测试比赛 · 总榜 · 本地快照 v2/);
    assert.match(page("stocks"),/偏好差.*600000.*50%.*100%/);
    assert.match(page("players"),/参赛甲.*10%.*20%.*50%.*参赛乙/);
    assert.match(page("players"),/全部.*领先组.*落后组.*新晋.*跌出.*持续领先.*我关注的/);
    assert.match(page("stocks"),/全组持有率.*领先组持有率.*落后组持有率.*净增/);
    assert.match(page("players&player=p1"),/连续领先.*近20日有报单.*当日持仓.*报单原图.*报单与原图不一致.*选手时间轴/);
    assert.match(page("stocks&symbol=600000"),/偏好差 \+50\.0 pp.*当日持有.*查看截至 2026-11-20 的 K 线.*近五日持仓变化/);
  });
});

test("观察来源保留可返回的本地快照链接，隐私视图关闭链接",async()=>{
  await withRenderer(async r=>{
    const {ObservationEvidence}=await r.load("/src/verticals/finance/components/ui/ObservationEvidence.tsx");
    const note="示例赛组\n/player-analysis?date=2026-11-20&revision=2&symbol=600000";
    assert.match(r.html(ObservationEvidence,{text:note,hide:false}),/href="\/player-analysis\?date=2026-11-20&amp;revision=2&amp;symbol=600000"/);
    assert.doesNotMatch(r.html(ObservationEvidence,{text:note,hide:true}),/href=/);
  });
});

test("同步采集的榜单（官网披露、无主动报单）在看板上算作有效报单，不显示成 0", async () => {
  const date="2026-11-20";
  const day:PlayerDay={date,rankComplete:true,expected:3,players:[
    {id:"p1",name:"参赛甲",rank:1,state:"published",dayReturn:.1,totalReturn:.2,exposure:.5,holdingsState:"complete",symbols:["600000"]},
    {id:"p2",name:"参赛乙",rank:2,state:"published",dayReturn:0,totalReturn:0,exposure:0,holdingsState:"empty",symbols:[]},
    {id:"p3",name:"参赛丙",rank:3,state:"missing",dayReturn:null,totalReturn:-.1,exposure:null,holdingsState:"unknown",symbols:[]},
  ]};
  const analysis=analyzePlayers([day],{date,rankBasis:"today",n:1,watch:[]});
  assert.equal(analysis.coverage.reported,0);
  assert.equal(analysis.coverage.disclosed,2);
  const contest={matchId:"m",matchName:"测试比赛",divisionId:"all",divisionName:"全部选手",dates:[date]};
  const props={result:{analysis,date,revision:1,asOf:date,importedAt:"2026-11-20T10:00:00Z",followed:[]},contest,query:"",onReload:()=>{}};
  await withRenderer(async r=>{
    const {PlayerResults}=await r.load("/src/verticals/finance/components/PlayerResults.tsx");
    const {MemoryRouter}=await r.load("react-router-dom");
    const text=(tab:string)=>textOf(r.html(()=>createElement(MemoryRouter,{initialEntries:["/player-analysis?tab="+tab]},createElement(PlayerResults,props)),{}));
    assert.match(text("overview"),/当日有效报单 2 \/ 3/);
    assert.match(text("overview"),/有效报单 \/ 组内人数 2 \/ 3/);
    assert.match(text("players"),/参赛甲.*1 \/ 1 日/);
  });
});

test("两日换位与持仓只统计可比样本；单日不把缺失当零，姓名旁可加入对比", async () => {
  const date = "2026-11-20", previousDate = "2026-11-19";
  const today: PlayerDay = { date, rankComplete:true, expected:2, players:[
    {id:"p1",name:"参赛甲",rank:1,state:"reported",dayReturn:.1,totalReturn:.2,exposure:.5,holdingsState:"complete",symbols:["600000","601000"]},
    {id:"p2",name:"参赛乙",rank:2,state:"reported",dayReturn:0,totalReturn:0,exposure:0,holdingsState:"unknown",symbols:[]},
  ]};
  const prior: PlayerDay = { ...today, date:previousDate, players:[
    {...today.players[0]!,rank:2,symbols:["600000","602000"]},
    {...today.players[1]!,rank:1,holdingsState:"empty"},
  ]};
  const contest = {matchId:"m",matchName:"测试比赛",divisionId:"all",divisionName:"总榜",dates:[date]};
  await withRenderer(async r => {
    const {PlayerResults} = await r.load("/src/verticals/finance/components/PlayerResults.tsx");
    const {MemoryRouter} = await r.load("react-router-dom");
    function page(days:PlayerDay[],tab = "overview") {
      const analysis = analyzePlayers(days, {date,previousDate,rankBasis:"today",n:1});
      const props = {result:{analysis,date,revision:1,asOf:date,importedAt:"2026-11-20T10:00:00Z",followed:[]},contest,query:"",onReload(){}};
      return r.html(() => createElement(MemoryRouter,{initialEntries:["/player-analysis?tab=" + tab]},createElement(PlayerResults,props)),{});
    }
    const both = page([prior,today]);
    assert.match(textOf(both), /领先组换位.*新晋 1 人 参赛甲.*留榜 0 人.*跌出 1 人 参赛乙/);
    for (const label of ["新增","延续","退出"]) {
      assert.ok(both.includes('aria-label="领先组' + label + '1 只"'));
      assert.ok(both.includes('aria-label="落后组' + label + '无可比样本"'));
    }
    assert.match(textOf(page([today])), /两日领先组名单不全.*无连续两日完整持仓/);
    const players = page([prior,today], "players");
    assert.match(players, /同期对比栏.*同期对比 参赛甲.*参赛甲.*同期对比 参赛乙/);
    assert.match(textOf(page([prior,today], "players&player=p1")), /加入同期对比/);
  });
});
