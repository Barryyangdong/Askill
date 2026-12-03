import assert from 'node:assert/strict';
import test from 'node:test';
import {MOBILE_TABS,NAV_SECTIONS,isGroup,movedUrl,navPageOf,navTitle,sectionPages} from '../src/verticals/finance/lib/nav.ts';
test('six task areas; utilities stay outside main navigation',()=>{
 // 2026-11 交互骨架：按交易日节奏排；选手分析、游资蒸馏合成「人物」
 assert.deepEqual(NAV_SECTIONS.filter(s=>!s.pinned).map(s=>s.label),['今日','复盘','个股','研究','人物','我的']);
 assert.equal(NAV_SECTIONS.some(isGroup),true);
 const paths=NAV_SECTIONS.flatMap(sectionPages).map(p=>p.to);
 assert.equal(new Set(paths).size, paths.length);
});
test('old routes retain task ownership and specific child titles',()=>{
 for(const path of ['/','/watch','/watch/intraday','/intel/news','/companion'])assert.equal(navPageOf(path)?.section.label,'今日');
 for(const path of ['/workbench','/s/600519','/research','/debate'])assert.equal(navPageOf(path)?.section.label,'个股');
 for(const path of ['/modes','/backtest','/candidates','/sectors','/signals'])assert.equal(navPageOf(path)?.section.label,'研究');
 assert.equal(navPageOf('/observations')?.section.label,'我的');
 assert.equal(navPageOf('/distillation')?.section.label,'人物');
 assert.equal(navPageOf('/player-analysis')?.section.label,'人物');
 assert.equal(navPageOf('/watch/intraday')?.page.to,'/watch','竞价与盘中是盯盘页里的分页，侧栏高亮盯盘');
 for(const path of ['/s/600519','/research','/debate','/workbench'])assert.equal(navPageOf(path)?.page.to,'/workbench','个股页的栏目都高亮同一项');
 assert.equal(navTitle('/s/600519'),'个股');
 assert.equal(navPageOf('/signals')?.page.to,'/sectors','产业信号并进产业链');
 assert.equal(navPageOf('/candidates')?.page.to,'/modes','条件筛选归模式研究');
 assert.equal(navPageOf('/notes')?.page.to,'/my-reports','研究记录在资料库里');
 assert.equal(navPageOf('/sectors/humanoid')?.section.label,'研究');
 assert.equal(navPageOf('/journal')?.section.label,'我的');
 assert.equal(navPageOf('/intelx'),null);
});
test('手机底部 5 个 Tab：今日、复盘、个股、人物、我的，都在导航里',()=>{
 assert.deepEqual(MOBILE_TABS.map(t=>t.label),['今日','复盘','个股','人物','我的']);
 for(const t of MOBILE_TABS)assert.equal(navPageOf(t.to)?.section.label,t.section,t.to);
});
test('redirects preserve stock, date and anchor',()=>{
 assert.equal(movedUrl('/watch','?symbol=600825&date=2026-11-16','#x'),'/watch?symbol=600825&date=2026-11-16#x');
 assert.equal(movedUrl('/my-stocks','?tab=old&x=1','','hold'),'/my-stocks?tab=hold&x=1');
 assert.equal(movedUrl('/shortline','?date=2026-11-20','',undefined,{mode:'intraday'}),'/shortline?date=2026-11-20&mode=intraday','市场快照跳盘面盘中时态');
});
test('复盘四个入口在侧栏：次日验证并进日报、四个统计地址合成一页', () => {
 const review = NAV_SECTIONS.find(s => s.label === '复盘')!;
 assert.ok(isGroup(review));
 assert.deepEqual(review.pages.map(p => p.label), ['盘面','题材','AI 解读','历史与统计']);
 assert.equal(navPageOf('/daily-review')?.page.to, '/shortline');
 for (const tab of ['verify','weekreview']) assert.equal(navPageOf('/shortline/'+tab)?.page.to, '/shortline/review');
 assert.ok(!review.pages.find(p => p.to === '/shortline/review')!.activePaths!.includes('/shortline/market-report'), '市场解读已删，地址由盘面页落到日报');
 for (const tab of ['weekly','history','samples','structure']) assert.equal(navPageOf('/shortline/'+tab)?.page.to, '/shortline/history');
});
test('2026-12 目标导航：各栏目二级入口', () => {
 const pages = (label: string) => NAV_SECTIONS.find(s => s.label === label)!.pages.map(p => `${p.label} ${p.to}`);
 assert.deepEqual(pages('今日'), ['盯盘 /watch','市场资讯 /intel','随身看板 /companion']);
 assert.deepEqual(pages('个股'), ['个股 /workbench']);
 assert.equal(isGroup(NAV_SECTIONS.find(s => s.label === '个股')!), false, '只有一项：侧栏直接是一级链接');
 assert.deepEqual(pages('研究'), ['产业链 /sectors','模式研究 /modes','历史验证 /backtest','资料库 /my-reports']);
 assert.equal(NAV_SECTIONS.find(s => s.label === '研究')!.related, undefined, '产业信号、条件筛选不再挂 related');
 assert.deepEqual(pages('人物'), ['游资 /distillation','选手 /player-analysis']);
 assert.deepEqual(pages('我的'), ['我的股票 /my-stocks','交易日志 /journal','观察计划 /observations','事件日历 /calendar']);
 assert.equal(NAV_SECTIONS.find(s => s.label === '今日')!.related!.find(p => p.to === '/watch/intraday')!.label, '盯盘回看');
});

import {rememberWorkspace} from '../src/verticals/finance/lib/workspaceContext.ts';
test('returning to market does not forget the selected stock',()=>{assert.equal(rememberWorkspace({symbol:'600825'},'/watch','').symbol,'600825');});
