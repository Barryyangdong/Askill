import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";

test("原帖题先展示当时原话，揭晓后开放前后两条来源；未披露仓位与空仓区分", async () => {
  await withRenderer(async renderer => {
    const ui = await renderer.load("/src/verticals/finance/pages/Distillation.tsx");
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

test('新人物方法卡精确引用同日原话，无配对案例不显示案例控件',async()=>{
  await withRenderer(async r=>{
    const ui=await r.load('/src/verticals/finance/components/MentorLearning.tsx');
    const quote={date:'2020-01-01',text:'同日另一条',url:'https://site.test/1',source:'原楼'};
    const profile={id:'new-author',name:'新人物',summary:'第一手资料',cases:[],quotes:[quote,{...quote,url:'https://site.test/2',text:'指定原话'}],
      methods:[{id:'rule',title:'条件',principle:'原则',trigger:'条件出现',limits:'边界',quoteDate:quote.date,quoteUrl:'https://site.test/2',exampleIds:[]}]};
    const view=textOf(r.html(ui.MethodsPanel,{profile,practice:()=>{},onHint:()=>{}}));
    assert.match(view,/指定原话.*从原话提炼的方法/);
    assert.doesNotMatch(view,/同日另一条|先盲练可保留|用历史案例核对|查看历史记录与方法解读/);
  });
});

test('人物包入口直接提交标准 JSON，呈现格式说明和服务端冲突',async t=>{
  await withRenderer(async r=>{
    const page=await r.load('/src/verticals/finance/pages/Distillation.tsx');
    const html=r.html(page.MentorPicker,{items:[],onCreate:()=>{},onImported:()=>{},onSelect:()=>{},onSources:()=>{}});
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
    const page = await renderer.load("/src/verticals/finance/pages/Distillation.tsx");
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

test("方法卡默认展示原话、方法边界及可独立练习的日期，实盘动作需主动揭晓", async () => {
  await withRenderer(async renderer => {
    const ui = await renderer.load("/src/verticals/finance/components/MentorLearning.tsx");
    const profile = {
      id: "sample", behavior: {title:"他新开的股票，上一日有多强？",scope:"同日样本",metrics:[{label:"涨幅",value:"4.2%",comparison:"对照中位数 0.8%"}],source:"交割单",interpretation:"用于描述选择"}, quotes: [{ date:"2017-05-10",text:"示例讨论原文",source:"主题楼层",url:"https://example.org/a" }],
      methods:[{id:"m",title:"如何观察仓位",quoteDate:"2017-05-10",pairedEvidence:{date:"2017-05-10",stock:"历史样例",source:"源图定位",note:"原帖与快照同日同标的"},testResult:{total:8,known:7,support:4,counter:3},principle:"示例原则",trigger:"观察变化",limits:"缺少同期成交量",exampleIds:["c"]}],
      cases:[{id:"c",date:"2017-05-12",positionPct:40,holdingCount:2,reveal:{summary:"实际开仓信息"}},
        {id:"d",date:"2017-05-13",positionPct:60,holdingCount:null}, {id:"e",date:"2017-05-14",positionPct:null,holdingCount:4}]
    };
    const view = textOf(renderer.html(ui.MethodsPanel, {profile,practice:()=>{},onHint:()=>{}}));
    assert.match(view,/同日同标的/);
    assert.match(view,/仓位中位数：50%（2 个现场；日期范围 2017-05-12 至 2017-05-13）/);
    assert.match(view,/持仓数量中位数：3只（2 个现场；日期范围 2017-05-12 至 2017-05-14）/);
    assert.match(view,/不能推断持仓时长/);
    assert.match(view,/对照中位数 0.8%/);
    assert.match(view,/可核定 7 日/);
    assert.match(view,/示例讨论原文/);
    assert.match(view,/缺少同期成交量/);
    assert.match(view,/练习这个现场/);
    assert.doesNotMatch(view,/实际开仓信息|支持案例|边界与反例/);
    const scene = textOf(renderer.html(ui.HistoricalScene,{ lesson: {market:{pct:-1,d5:2},scene:{asOf:"2017-05-12",metrics:[{key:"fall",label:"下跌家数",value:320,unit:"家",definition:"收盘下跌家数",source:"数据源"}],missing:[{label:"连板梯队",reason:"未取得日内明细"}]}} }));
    assert.match(scene,/320家/);
    assert.match(scene,/收盘下跌家数/);
    assert.match(scene,/未取得日内明细/);
    const today = textOf(renderer.html(ui.ShortlineScene,{today:{ shortline:{date:"2017-05-12",groups:[{title:"情绪",source:"归档",rows:[{label:"涨停",value:"25 家"}],gap:null},{title:"题材",source:"归档",rows:[],gap:"当日题材未归档"}]}}}));
    assert.match(today,/25 家/);
    assert.match(today,/当日题材未归档/);
  });
});

test("参考方法画像展示来源和规则，不虚构盲练", async () => {
  await withRenderer(async renderer => {
    const ui = await renderer.load("/src/verticals/finance/components/MentorLearning.tsx");
    const profile = {id:'ghzw', name:'参考人物', summary:'参考', cases:[], quotes:[], methods:[], attempts:[], plans:[], referenceProfile:{source:'参考资料',url:'https://example.org/source',asOf:'2024-01-01',scope:'方法范围',metrics:[{label:'风格',value:'观察'}],rules:[{title:'规则一',condition:'内部条件标记',observation:'观察一',weight:2}],invalidation:'失效条件一'}};
    const html = renderer.html(ui.MethodsPanel, {profile,practice:()=>{},onHint:()=>{}});
    const view = textOf(html);
    assert.match(view,/参考人物的交易方法/);
    assert.match(view,/规则一/);
    assert.match(view,/失效条件一/);
    assert.match(view,/观察一/);
    assert.match(view,/参考资料对照练习.*根据整理资料.*核对整理资料/);
    assert.doesNotMatch(view,/练习这个现场|权重|内部条件标记/);
  });
});



test("研判独立页加载时展示标题并保留读取状态",async()=>{
 await withRenderer(async r=>{
  const {Distillation}=await r.load('/src/verticals/finance/pages/Distillation.tsx');
  const { MemoryRouter } = await r.load('react-router-dom');
  const html=r.html(() => createElement(MemoryRouter, {}, createElement(Distillation)),{});assert.match(html,/<h1[^>]*>游资<\/h1>/);
  assert.match(textOf(html),/正在读取资料/);assert.doesNotMatch(textOf(html),/蒸馏游资/);
 });
});

test('研判保留收盘事实和可核对的来源，旧的本地推演不会顶替 AI 观点', async () => {
  await withRenderer(async r => {
    const {InsightReport, DailyChecks} = await r.load('/src/verticals/finance/components/MentorInsight.tsx');
    const {MemoryRouter} = await r.load('react-router-dom');
    // 报告里有站内链接，要在 Router 里渲染
    const report = (props: object) => r.html(() => createElement(MemoryRouter, {}, createElement(InsightReport, props)), {});
    const data = {mentorName:'人物甲', version:'1.2', date:'2017-05-12', asOf:'2017-05-12T15:00:00+08:00', status:'partial',
      headline:'昨日强势股的反馈减弱', summary:'本日资料覆盖不全', observations:[{title:'观察延续性',text:'昨日强势股承压',evidenceIds:['p1']}],
      reasoning:{title:'先看同题材有多少股票跟上',text:'题材中的其他股票需要同步走强',evidenceIds:['p1']},
      counterpoints:[{title:'相同条件下也有例外',text:'历史行为存在分歧',evidenceIds:['c1']}],gaps:['当日缺少题材成分'],
      evidence:[{id:'p1',kind:'market',title:'昨日涨停股收益',date:'2017-05-12'},{id:'c1',kind:'case',title:'历史成交记录', date:'2017-05-08'}]};
    const view = textOf(report({data}));
    for (const fragment of ['收盘事实','昨日强势股的反馈减弱','部分数据待补','当日盘面','昨日涨停股收益','人物材料与历史成交','历史成交记录','当日缺少题材成分']) assert.ok(view.includes(fragment), fragment);
    // 没有 AI 观点时，可以显示标明「按人物方法复盘」的本地推演；旧的观察、反例段落不出现
    assert.match(view, /按人物方法复盘.*先看同题材有多少股票跟上/);
    assert.doesNotMatch(view, /人物甲的观察方法|观察延续性|相同条件下也有例外/);
    const checks = (changes: object) => r.html(() => createElement(MemoryRouter, {}, createElement(DailyChecks, {
      data:{...data,mentorId:'sample',conditions:[],savedMetrics:[], ...changes}
    })), {});
    const rulesView = textOf(checks({methodRules:[
      {methodId:'plan',title:'收盘广度',status:'matched',description:'下跌家数超过上涨家数三倍。',evidenceIds:['p1']},
      {methodId:'manage',title:'已有持仓',status:'unknown',description:'缺少该日账户仓位。',evidenceIds:[]},
    ]}));
    for (const label of ['本日核对','2017-05-12','当日方法核对','收盘广度','条件满足','已有持仓','资料不足','缺少该日账户仓位']) assert.ok(rulesView.includes(label),label);
    const reference = checks({referenceChecks:[{title:'量价观察',observation:'关注成交量变化。'}]});
    assert.match(textOf(reference),/本日核对.*量价观察.*待核对/);
    assert.match(reference,/mentor=sample&amp;date=2017-05-12&amp;view=study/);
    assert.doesNotMatch(reference,/保存我的计划|开始第一堂练习/);
    const saved = textOf(report({data:{...data,synthesis:{mode:'ai',text:'先看前排股票能否带动同题材走强。',evidenceIds:['p1']}}}));
    assert.ok(saved.indexOf('先看前排股票能否带动同题材走强。') > 0);
    assert.ok(saved.indexOf('先看前排股票能否带动同题材走强。') < saved.indexOf('收盘事实'));
    assert.ok(!saved.includes('先看同题材有多少股票跟上') && !saved.includes('按人物方法复盘'), '有 AI 观点时本地推演不顶替它');
    const secondary = {id:'s1',kind:'behavior',origin:'secondary',title:'公开方法整理',text:'先看前排表现。',date:'2016-04-01',source:'整理帖'};
    const voice = report({data:{...data,synthesis:{mode:'ai',text:'先看前排。\n没有跟上的，我先放一边。',evidence:[secondary],evidenceIds:['s1']}}});
    assert.match(textOf(voice), /AI 收盘推演 · 二手整理/, "依据他人整理的方法时要标明二手");
    assert.match(voice, /<p>先看前排。<\/p><p>没有跟上的，我先放一边。<\/p>/);
    assert.match(voice, /<details class="mentor-voice-sources"><summary>核对这段判断的依据/);
  });
});

test('同一人物、日期、证据和模型共享研判请求，切换模型后重新查找', async t => {
  const savedStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let model = 'mentor-model-a';
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:{getItem:() => JSON.stringify({
    provider:'openai-compatible', baseURL:'https://example.org/v1', apiKey:'test-key', model,
  })}});
  t.after(() => {
    if (savedStorage) Object.defineProperty(globalThis, 'localStorage', savedStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const calls: {url:string;body:{llm:{model:string};basis?:string}}[] = [];
  t.mock.method(globalThis, 'fetch', async (url:string, init:RequestInit) => {
    calls.push({url,body:JSON.parse(init.body as string)});
    return Response.json(url.endsWith('/insight') ? {status:'ready'} : {mode:'ai',text:'证据支持的观点',evidenceIds:[]});
  });
  await withRenderer(async r => {
    const {mentorApi} = await r.load('/src/verticals/finance/lib/distillation.ts');
    const day = '2020-05-12';
    await mentorApi.insight('sample', day);
    await Promise.all([mentorApi.synthesize('sample', day, 'source-a'), mentorApi.synthesize('sample', day, 'source-a')]);
    assert.equal(mentorApi.cachedSynthesis('sample', day, 'source-a').mode, 'ai');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].body.llm.model, 'mentor-model-a');
    assert.equal(calls[1].body.basis, 'source-a');
    model = 'mentor-model-b';
    assert.equal(mentorApi.cachedSynthesis('sample', day, 'source-a'), undefined);
    await mentorApi.insight('sample', day);
    await mentorApi.synthesize('sample', day, 'source-a');
    assert.deepEqual(calls.slice(2).map(call=>call.body.llm.model), ['mentor-model-b','mentor-model-b']);
  });
});

test('解读正文以可展开的短编号展示经过核对的引用', async () => {
  await withRenderer(async r => {
    const {AnswerText} = await r.load('/src/verticals/finance/components/MentorInsight.tsx');
    const id = 'abcd'.repeat(8), tag = '[资料:' + id + ' p.-]';
    const html = r.html(AnswerText, {reply:{text:'样本覆盖有限。'+tag+'还有另一处观察。'+tag}, evidence:[]});
    assert.equal((html.match(/aria-label="核对引用 1"/g) ?? []).length, 2);
    assert.doesNotMatch(textOf(html), /资料:abcd/);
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
