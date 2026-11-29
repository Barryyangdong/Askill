import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {archivePath,registerArchive} from "../src/finance/mentor_archive_evidence.ts";
import {retrieveMentorEvidence as search,mentorRetrievalFingerprint as fingerprint} from "../src/finance/mentor_retrieval.ts";
import {buildMentorInsight} from "../src/finance/mentor_insight.ts";
import {emptyFrame} from "../src/finance/mentor_insight_market.ts";
import type {MentorPack} from "../src/finance/mentors.ts";

const quote=(date:string,text:string)=>({date,text,source:"访谈",url:"https://example.org/q"});
test("只有本人原话的方法可检索，若同分钟多条发言则按原帖链接精确选择",()=>{
  const stamp="2020-01-01 10:30";
  const unrelated={...quote(stamp,"首次讨论的标的是天文仪器"),url:"https://example.org/one"};
  const anchor={...quote(stamp,"第二次讨论的标的是稀土"),url:"https://example.org/two"};
  const profile:MentorPack={id:"unregistered-author",name:"新作者",summary:"",version:"1",quotes:[unrelated,anchor],cases:[],
    methods:[{id:"new-label",title:"材料跟踪",principle:"比对现货库存与产量",trigger:"库存周期",limits:"观察样本有限",quoteDate:stamp,quoteUrl:anchor.url}]};
  const view=buildMentorInsight(profile,"2020-01-02",emptyFrame());
  assert.equal(view.evidence.find(e=>e.title==="材料跟踪")?.text,anchor.text);
  const cards=search(profile,view,"库存周期",6).filter(e=>e.id.includes("/lesson/"));
  assert.equal(cards.length,1);
  assert.equal(cards[0].url,anchor.url);
  assert.equal(cards[0].origin,"secondary");
  assert.deepEqual(search(profile,buildMentorInsight(profile,"2019-12-31",emptyFrame()),"库存周期"),[]);
});
const pack:MentorPack={
  id:"demo",version:"1",name:"样例",summary:"",methods:[],cases:[],
  quotes:[quote("2020-01-01","他把临场起意当作复盘重点。"),quote("2020-01-03 15:01","涨停后供应骤减。"),quote("2020-01-03","涨停需要耐心。")],
  referenceProfile:{source:"整理档案",url:"https://example.org/r",scope:"观察样本",asOf:"2020-01-02",
    metrics:[],invalidation:"变化时重新核对",rules:[
      {title:"分时量价",weight:5,condition:"检查成交量",observation:"看分时量价能否同步"},
      {title:"主题覆盖",weight:3,condition:"检查主题内股票数量"},
    ]},
};
const view=buildMentorInsight(pack,"2020-01-03",emptyFrame());

test("盘面优先采用当时可见的署名复盘，截图仍可按题检索",()=>{
  const historic="昨天涨停的又开板，板块里没人跟，所以下午我先等。";
  const mistake="那天开盘追高是我犯的错；如果板块不跟，封板也要再看。";
  const q1={...quote("2018-05-11",historic+"[引用原文已无法访问]提问者的话"),url:"https://example.org/author1"};
  const q2={...quote("2019-02-01",mistake),url:"https://example.org/author2"};
  const profile:MentorPack={...pack,archiveEvidence:true,quotes:[
    q1,q2,{...q1,date:"2019-03-02"},{...q1,text:"新年快乐！"},
    {...q2,date:"2020-01-03 15:01",text:"收市后才公开的涨停与板块判断，因为我没有追。"},
  ],records:[{kind:"image",origin:"secondary",date:"2018-01-01",text:"涨停 封板 开板 板块 追高 条件",
    source:"整理者图片",url:"https://example.org/image"}]};
  const issued=buildMentorInsight(profile,"2020-01-03",emptyFrame());
  const hits=search(profile,issued,"涨停 封板 开板 板块 追高 条件",2,"market");
  assert.deepEqual(new Set(hits.map(e=>e.originalExcerpt)),new Set([historic,mistake]));
  assert(hits.every(e=>e.kind==="quote" && e.origin==="firsthand" && e.url));
  assert.equal(search(profile,issued,"封板截图")[0]?.title,"配图与图像识别记录");
});

test("原话、带署名的双方对话和截图 OCR 各自保留出处，并按公开日期查找",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"tgb-retrieval-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const p={...pack,archiveEvidence:true as const};
  const archive="/mentor-archives/batch10/样例/post123/阅读.html#r121";
  const base={date:"2019-01-05 14:20",url:"https://example.com/post",archivePath:archive,origin:"secondary",source:"测试帖子"};
  const file=path.join(root,"evidence.json");
  fs.writeFileSync(file,JSON.stringify([
    {...base,kind:"dialogue",text:"提问者甲：分仓怎么样？楼主乙：需要看持仓规模。"},
    {...base,kind:"image",text:"原图 OCR：分仓记录\n证 券 名 称　五 洲 交 通"},
    {...base,date:"2020-01-03 15:01",kind:"image",text:"未来收盘后的截图"},
  ]));
  registerArchive(p,"test-dialogue",file);
  assert.equal(search(p,view,"分仓对话")[0]?.title,"已核对的对话");
  assert.deepEqual(search(p,view,"2019-01-05的截图").map(x=>[x.title,x.archivePath]),[["配图与图像识别记录",archive]]);
  for (const query of ["2019-01-05 的持仓截图有哪些持仓？","五洲交通截图"]) {
    assert.match(search(p,view,query)[0]?.text ?? "",/五 洲 交 通/);
  }
  assert.deepEqual(search(p,view,"分仓原话"),[]);
  assert.deepEqual(search(p,view,"2020-01-03截图"),[]);
  assert.equal(archivePath.safeParse(archive.replace("样例","%2e%2e")).success,false);
});

test("规则拆条检索，归因和改判条件完整；同日时间未知或收盘后资料隔离",()=>{
  const hit=search(pack,view,"分时量价",1)[0]!;
  assert.equal(hit.title,"分时量价"); assert.equal(hit.origin,"secondary");
  assert.match(hit.text,/相对评分：5/);assert.match(hit.text,/重新核对/); assert.doesNotMatch(hit.text,/主题覆盖/);
  assert.deepEqual(search(pack,view,"涨停"),[]);
  assert.deepEqual(search({...pack,id:"other"},view,"量价"),[]);
  assert.deepEqual(search(pack,view,"中生代化石"),[]);
  assert.match(search(pack,view,"临时冲进去下单",1)[0]!.text,/临场起意/);
});

test("长资料检索命中位置并限制可引用原文，同版本更正与导入触发内容失效",()=>{
  const long={...pack,quotes:[quote("2019-05-12", "天气晴朗。".repeat(350)+"稀土供需转折发生在发布后。")]};
  const insight=buildMentorInsight(long,"2020-01-03",emptyFrame());
  const [hit]=search(long,insight,"稀土供需转折",1);
  assert.ok(hit);assert.match(hit.text,/稀土供需/);assert.equal(hit.text,hit.originalExcerpt);assert.ok(hit.text.length<=800);
  const revision={...long,quotes:[quote("2019-05-12","铜矿库存逐步增长。")]};
  const revised=buildMentorInsight(revision,insight.date,emptyFrame());
  assert.notEqual(fingerprint(long,insight),fingerprint(revision,revised));
  assert.deepEqual(search(revision,revised,"稀土供需转折"),[]);
  const material={id:"import1",kind:"quote" as const,origin:"firsthand" as const,title:"早期采访",source:"采访",date:"2018-01-01",text:"氧化铝需求回升。"};
  const imported={...revised,evidence:[...revised.evidence,material]};
  assert.notEqual(fingerprint(revision,revised),fingerprint(revision,imported));
  assert.equal(search(revision,imported,"氧化铝需求",1)[0]?.id,"import1");
});

test("长追问包含库外核心词时拒绝偶然词；股票代码精确匹配",()=>{
  const sample={...pack,quotes:[quote("2019-05-12","我只复核涨停概率与盘面温度；股票代码 600621。"),
    quote("2019-05-13","[持仓截图] 持有：通合科技")]};
  const insight=buildMentorInsight(sample,"2020-01-03",emptyFrame());
  for(const question of ["科研中的量子隧穿概率？","蓝莓芝士蛋糕烘烤温度是多少","股票代码 200077","为什么中微子振荡和量子纠缠有关？"]) {
    assert.deepEqual(search(sample,insight,question),[],question);
  }
  assert.match(search(sample,insight,"股票代码600621",1)[0]!.text,/600621/);
  for (const ticker of ["SH600621","600621.SH","ＳＨ６００６２１"]) assert.match(search(sample,insight,ticker,1)[0]!.text,/600621/);
  assert.deepEqual(search(sample,insight,"ＳＨ２０００７７ 股票代码"),[]);
  assert.equal(search(sample,insight,"通合科技",1)[0]!.kind,"behavior");
  assert.equal(search(sample,insight,"通合科技",1)[0]!.origin,undefined);
});

test("原话按公开日期和来源限定，题材词保留，日期范围含首尾",()=>{
  const source={...pack,quotes:[quote("2019-01-10","有色金属需求变动。"),quote("2019-01-11","有色金属报价继续上涨。"),
    {...quote("2019-01-11","有色金属消息来自转载。"),origin:"secondary" as const},quote("2019-01-12","有色金属库存下降。")]};
  const insight=buildMentorInsight(source,"2020-01-03",emptyFrame());
  assert.deepEqual(search(source,insight,"2019年1月11日他谈有色金属的原话？").map(e=>e.text),["有色金属报价继续上涨。"]);
  assert.deepEqual(search(source,insight,"2019-01-10至2019-01-11本人说了什么？").map(e=>e.date),["2019-01-11","2019-01-10"]);
  assert.deepEqual(search(source,insight,"2019年1月13日他谈有色金属的原话？"),[]);
  assert.deepEqual(search(source,insight,"2019年1月11日他谈硅片库存的原话？"),[]);
  const jan12=buildMentorInsight(source,"2019-01-12",emptyFrame());
  assert.deepEqual(search(source,jan12,"他昨天说了什么？").map(e=>e.text),["有色金属报价继续上涨。"]);
  assert.deepEqual(search(source,jan12,"今天他说了什么？"),[]);
});
