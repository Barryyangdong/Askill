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
 for(const path of ['/','/watch','/watch/intraday','/intel/news'])assert.equal(navPageOf(path)?.section.label,'今日');
 for(const path of ['/workbench','/s/600519','/research','/debate'])assert.equal(navPageOf(path)?.section.label,'个股');
 for(const path of ['/modes','/backtest','/candidates','/sectors','/signals'])assert.equal(navPageOf(path)?.section.label,'研究');
 assert.equal(navPageOf('/observations')?.section.label,'我的');
 assert.equal(navPageOf('/distillation')?.section.label,'人物');
 assert.equal(navPageOf('/player-analysis')?.section.label,'人物');
 assert.equal(navPageOf('/watch/intraday')?.page.to,'/watch','竞价与盘中是盯盘页里的分页，侧栏高亮盯盘');
 assert.equal(navTitle('/s/600519'),'个股行情');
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
test('复盘五个入口在侧栏，AI 报告和统计子页高亮各自入口', () => {
 const review = NAV_SECTIONS.find(s => s.label === '复盘')!;
 assert.ok(isGroup(review));
 assert.deepEqual(review.pages.map(p => p.label), ['盘面','题材','AI 解读','历史与统计','次日验证']);
 assert.equal(navPageOf('/daily-review')?.page.to, '/shortline');
 for (const tab of ['market-report','weekreview']) assert.equal(navPageOf('/shortline/'+tab)?.page.to, '/shortline/review');
 for (const tab of ['history','samples','structure']) assert.equal(navPageOf('/shortline/'+tab)?.page.to, '/shortline/weekly');
});

import {rememberWorkspace} from '../src/verticals/finance/lib/workspaceContext.ts';
test('returning to market does not forget the selected stock',()=>{assert.equal(rememberWorkspace({symbol:'600825'},'/watch','').symbol,'600825');});
