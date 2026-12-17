import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";

test("原帖题先展示当时原话，揭晓后开放前后两条来源；未披露仓位与空仓区分", async () => {
  await withRenderer(async renderer => {
    const ui = await renderer.load("/src/verticals/finance/components/MentorPractice.tsx");
    const before = '/mentor-archives/first/作者/topic/阅读.html#r10';
    const after = '/mentor-archives/first/作者/topic/阅读.html#r22';
    const lesson = {id:'post',evidenceType:'author_post',date:'2020-07-01',nextDate:'2020-07-06',prompt:'此前原帖提到什么条件？',
      holdingCount:null,positionPct:null,market:{pct:null,d5:null,d20:null},
      context:{date:'2020-07-01 10:00',text:'这里是作答前已经公开的内容',source:'当时的发言',url:'https://m.tgb.cn/test-a',archivePath:before}};
    const props={id:'example',lesson,update:()=>{}};
    const initial=renderer.html(ui.LessonPanel,props);
    assert.match(textOf(initial),/作答前已经公开的内容/);
    assert.match(textOf(initial),/会买入.*暂不买入.*资料不足/);
    assert.doesNotMatch(initial,/新开仓/);
    assert.match(textOf(initial),/起始持股 未披露.*仓位 未披露/);
    assert.doesNotMatch(initial,/href=.*#r10|#r22|核对揭晓来源|后续原话内容/);
    const answer={caseId:'post',at:'2020-07-06',choice:'open',reason:'等待条件',condition:'披露仓位',hinted:false,feedback:'核对依据',
      reveal:{action:'unknown',summary:'后续原话内容',sources:['公开发言'],sourcePosts:[{title:'后续发言',url:'https://m.tgb.cn/test-b',archivePath:after}]}};
    const done=renderer.html(ui.LessonPanel,{...props,answer});
    assert.ok(done.includes(before) && done.includes(after));
    assert.match(textOf(done),/我的初答 会买入/);
    assert.match(textOf(done),/后续原帖揭晓.*后续原话内容/);
    assert.doesNotMatch(textOf(done),/实盘揭晓|核对成交来源/);
    const indexOnly={...lesson,context:undefined,scene:{asOf:'2020-07-01T15:00:00+08:00',missing:[],
      metrics:[{key:'indexClose',label:'上证收盘',value:3172,unit:'点',source:'指数日线',definition:'当日收盘'}]}};
    const indexView=textOf(renderer.html(ui.LessonPanel,{...props,lesson:indexOnly,answer}));
    assert.match(indexView,/上证指数.*上证收盘.*3172点/);
    assert.match(indexView,/后续原帖揭晓/);
    assert.doesNotMatch(indexView,/市场广度|核对成交来源/);
  });
});

test("原帖练习要求先作答再核对原话", async () => {
  await withRenderer(async renderer => {
    const ui=await renderer.load("/src/verticals/finance/components/MentorArchive.tsx");
    const profile={id:'any-profile',name:'任意人物',sourceExercises:[{prompt:'满仓一只适用于什么情形？',quoteUrl:'https://m.tgb.cn/test'},
      {prompt:'同一原话的第二道题',quoteUrl:'https://m.tgb.cn/test'}],quotes:[{date:'2018-09-21',source:'原帖',text:'仅揭晓时显示的回答',url:'https://m.tgb.cn/test',archivePath:'/mentor-archives/batch10/t/a.html#r32035459'}]};
    const html=renderer.html(ui.ForumPractice,{profile});
    assert.match(textOf(html),/满仓一只/);
    assert.match(html,/<textarea/);
    assert.match(html,/<button[^>]*disabled/);
    assert.match(textOf(html),/1 \/ 2.*下一题/);
    assert.doesNotMatch(html,/仅揭晓时显示的回答|实盘揭晓|同一原话的第二道题/);
  });
});

test('人物包入口直接提交标准 JSON，呈现格式说明和服务端冲突',async t=>{
  await withRenderer(async r=>{
    const page=await r.load('/src/verticals/finance/mentor/MyMentors.tsx');
    const html=r.html(page.MentorPicker,{items:[],onCreate:()=>{},onImported:()=>{},onSelect:()=>{}});
    assert.match(html,/导入人物包/);
    assert.match(html,/href="\/mentor-pack-format.md"/);
    const pack={id:'new-id',name:'新人物',version:'1'};
    let accepted=true, count=0;
    t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit) => {
      count++;assert.equal(url,'/api/mentors/import-pack');assert.equal(init.method,'POST');
      assert.deepEqual(JSON.parse(init.body as string),pack);
      return accepted ? Response.json(pack) : Response.json({message:'已有版本冲突'},{status:409});
    });
    assert.equal((await page.importPackFile(new File([JSON.stringify(pack)],'包.json'))).id,pack.id);
    accepted=false;
    await assert.rejects(page.importPackFile(new File([JSON.stringify(pack)],'包.json')),/已有版本冲突/);
    await assert.rejects(page.importPackFile(new File(['{'], 'bad.json')),/无法解析 JSON/);
    await assert.rejects(page.importPackFile({size:32*1024*1024+1}),/32 MiB/);
    assert.equal(count,2);
  });
});

test('人物包资源使用自定义路径，旧档案继续按旧入口读取，笔记兼容旧地址',async t=>{
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:(key:string)=>key==='mentor-source-note:https://site.test/old'?'原笔记':null}});
  t.after(()=>{if(descriptor) Object.defineProperty(globalThis,'localStorage',descriptor); else Reflect.deleteProperty(globalThis,'localStorage');});
  await withRenderer(async r=>{
    const ui=await r.load('/src/verticals/finance/components/MentorArchive.tsx');
    assert.deepEqual(ui.archiveResources({id:'new',archiveResources:{dialogues:'/api/mentors/new/dialogues'}}),{dialogues:'/api/mentors/new/dialogues',home:undefined});
    assert.equal(ui.archiveResources({id:'old',archiveEvidence:true}).home,'/mentor-archives/people/old.html');
    assert.equal(ui.archiveResources({id:'new',archiveResources:{home:'//wrong.test'}}).home,undefined);
    const profile={id:'old',quotes:[
      {date:'2010-01-01',url:'https://site.test/old',text:'其他日期',archivePath:'/mentor-archives/other.html'},
      {date:'2010-02-01',url:'https://site.test/old',text:'答案',archivePath:'/mentor-archives/right.html'}],
      sourceExercises:[{prompt:'原题',quoteDate:'2010-02-01',quoteUrl:'https://site.test/old'},{prompt:'新题',quoteUrl:'https://site.test/old'}]};
    const savedHtml=r.html(ui.ForumPractice,{profile,savedOnly:true});
    assert.match(savedHtml,/right.html/);
    assert.doesNotMatch(savedHtml,/other.html/);
    const saved=textOf(savedHtml);
    assert.match(saved,/原题.*原笔记/);
    assert.doesNotMatch(saved,/新题|下一题/);
  });
});

test("游资研习在初答前隐藏实盘结果，下一题推荐排除已看提示的样本", async () => {
  await withRenderer(async renderer => {
    const page = await renderer.load("/src/verticals/finance/components/MentorPractice.tsx");
    const lesson = { id: "a", date: "2017-06-01", nextDate: "2017-06-02", prompt: "是否新增持仓？", market: {pct:1,d5:2,d20:3}, positionPct:50,holdingCount:1 };
    const lessonWithRule = {...lesson,methodRules:[{methodId:'plan',title:'收盘广度',status:'matched',description:'符合市场广度条件。',evidenceIds:[]}]};
    const first = textOf(renderer.html(page.LessonPanel, { id:"tuixue",lesson:lessonWithRule,update:()=>{} }));
    assert.match(first,/保存初答并揭晓/);
    assert.match(first,/考虑新开仓.*暂缓新开仓/);
    assert.doesNotMatch(first,/实盘揭晓|核对成交来源|当日方法核对/);
    const answer = {caseId:"a",at:"2017-06-01",hinted:false,choice:"unknown",reason:"涨幅大",condition:"跌破均线",feedback:"核对持仓",reveal:{summary:"当日未开新仓",sources:["交割单原始行"]}};
    const reveal = textOf(renderer.html(page.LessonPanel,{id:"tuixue",lesson:lessonWithRule,answer,update:()=>{}}));
    assert.match(reveal,/收盘广度.*条件满足/);
    assert.match(reveal,/当日未开新仓/);
    assert.match(reveal,/交割单原始行/);
    const guide = textOf(renderer.html(page.PracticeGuide,{profile:{attempts:[answer],cases:[lesson,{...lesson,id:"b",hinted:true,date:"2017-06-05"},{...lesson,id:"c",date:"2017-06-08"}]},open:()=>{}}));
    assert.match(guide,/原持仓/);
    assert.match(guide,/2017-06-08/);
    assert.doesNotMatch(guide,/2017-06-05/);
  });
});

test("历史现场写明指标口径、来源和缺了哪些资料", async () => {
  await withRenderer(async renderer => {
    const ui = await renderer.load("/src/verticals/finance/components/MentorLearning.tsx");
    const scene = textOf(renderer.html(ui.HistoricalScene,{ lesson: {market:{pct:-1,d5:2},scene:{asOf:"2017-05-12",metrics:[{key:"fall",label:"下跌家数",value:320,unit:"家",definition:"收盘下跌家数",source:"数据源"}],missing:[{label:"连板梯队",reason:"未取得日内明细"}]}} }));
    assert.match(scene,/当日上证下跌，近五日累计上涨/);
    assert.match(scene,/320家/);
    assert.match(scene,/收盘下跌家数/);
    assert.match(scene,/连板梯队 · 未取得日内明细/);
  });
});

test("游资页还在读大厅时只有读取状态，不先画出某个人", async () => {
  await withRenderer(async r => {
    const { Distillation } = await r.load("/src/verticals/finance/pages/Distillation.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = r.html(() => createElement(MemoryRouter, {}, createElement(Distillation)), {});
    assert.match(html, /role="status"[^>]*aria-busy="true"/);
    assert.match(textOf(html), /加载中/);
    assert.doesNotMatch(textOf(html), /蒸馏游资|退学炒股|观点跟踪|收盘复盘/);
  });
});

test('人物原文草稿可解码券商 GB18030 文本和 UTF-8，并限制预览长度', async () => {
  await withRenderer(async r => {
    const {decodePublicMaterial} = await r.load('/src/verticals/finance/components/MentorMaterials.tsx');
    assert.equal(decodePublicMaterial(Uint8Array.from([0xc8,0xd5,0xc6,0xda])), '日期');
    assert.equal(decodePublicMaterial(new TextEncoder().encode('示例人物原话')), '示例人物原话');
    assert.throws(() => decodePublicMaterial(new Uint8Array([97,0,98])), /文本格式/);
    assert.throws(() => decodePublicMaterial(new TextEncoder().encode('a'.repeat(60_001))), /6 万/);
  });
});
