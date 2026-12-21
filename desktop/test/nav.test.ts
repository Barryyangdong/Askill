import assert from 'node:assert/strict';
import test from 'node:test';
import {MOBILE_TABS,NAV_SECTIONS,isGroup,movedUrl,navPageOf,navTitle,sectionPages} from '../src/verticals/finance/lib/nav.ts';
test('seven task areas; utilities stay outside main navigation',()=>{
 // 2026-11 交互骨架：按交易日节奏排；选手分析、游资蒸馏合成一栏，2026-12-21 起和网站版一样叫「游资」；2026-12-04「模式」升为一级，放在复盘后面
 assert.deepEqual(NAV_SECTIONS.filter(s=>!s.pinned).map(s=>s.label),['今日','复盘','模式','个股','研究','游资','我的']);
 assert.equal(NAV_SECTIONS.some(isGroup),true);
 const paths=NAV_SECTIONS.flatMap(sectionPages).map(p=>p.to);
 assert.equal(new Set(paths).size, paths.length);
});
test('old routes retain task ownership and specific child titles',()=>{
 for(const path of ['/','/watch','/watch/intraday','/intel/news','/companion','/calendar'])assert.equal(navPageOf(path)?.section.label,'今日',path);
 for(const path of ['/workbench','/s/600519','/research','/debate'])assert.equal(navPageOf(path)?.section.label,'个股');
 for(const path of ['/modes','/modes/tactics','/modes/report/r1','/modes/mode-report/r1','/candidates'])assert.equal(navPageOf(path)?.section.label,'模式',path);
 for(const path of ['/sectors','/signals','/backtest','/my-reports','/notes'])assert.equal(navPageOf(path)?.section.label,'研究',path);
 assert.equal(navPageOf('/observations')?.section.label,'我的');
 assert.equal(navPageOf('/distillation')?.section.label,'游资');
 assert.equal(navPageOf('/player-analysis')?.section.label,'游资');
 assert.equal(navPageOf('/watch/intraday')?.page.to,'/watch','竞价与盘中是盯盘页里的分页，侧栏高亮盯盘');
 for(const path of ['/s/600519','/research','/debate','/workbench'])assert.equal(navPageOf(path)?.page.to,'/workbench','个股页的栏目都高亮同一项');
 assert.equal(navTitle('/s/600519'),'个股');
 assert.equal(navPageOf('/signals')?.page.to,'/sectors','产业信号并进产业链');
 assert.equal(navPageOf('/candidates')?.page.to,'/modes','旧条件筛选在交易模式内新建战法');
 assert.equal(navPageOf('/modes/tactics')?.page.to,'/modes','旧战法地址归入交易模式');
 assert.equal(navPageOf('/modes/report/r1')?.page.to,'/modes','战法报告高亮交易模式');
 assert.equal(navPageOf('/modes/mode-report/r1')?.page.to,'/modes','模式报告高亮我的模式');
 assert.equal(navTitle('/backtest'),'AI 回测');
 assert.equal(navPageOf('/notes')?.page.to,'/my-reports','研究记录在资料库里');
 assert.equal(navPageOf('/sectors/humanoid')?.section.label,'研究');
 assert.equal(navPageOf('/journal')?.section.label,'我的');
 assert.equal(navPageOf('/intelx'),null);
});
test('手机底部 5 个 Tab：今日、复盘、模式、个股、我的，都在导航里（游资进侧栏抽屉）',()=>{
 assert.deepEqual(MOBILE_TABS.map(t=>t.label),['今日','复盘','模式','个股','我的']);
 assert.equal(MOBILE_TABS.find(t=>t.label==='模式')!.to,'/modes');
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
 assert.deepEqual(pages('今日'), ['盯盘 /watch','专属盯盘 /watch/personal','市场资讯 /intel','事件日历 /calendar']);
 assert.deepEqual(pages('个股'), ['个股 /workbench']);
 assert.equal(isGroup(NAV_SECTIONS.find(s => s.label === '个股')!), false, '只有一项：侧栏直接是一级链接');
 assert.deepEqual(pages('模式'), ['模式 /modes']);
 assert.equal(isGroup(NAV_SECTIONS.find(s => s.label === '模式')!), false);
 assert.deepEqual(pages('研究'), ['产业链 /sectors','AI 回测 /backtest','资料库 /my-reports']);
 assert.equal(NAV_SECTIONS.find(s => s.label === '研究')!.related, undefined, '产业信号、条件筛选不再挂 related');
 assert.deepEqual(pages('游资'), ['游资 /distillation','选手 /player-analysis']);
 assert.deepEqual(pages('我的'), ['我的票 /my-stocks','提醒 /observations','交易记录 /journal','守规矩了吗 /journal/plans']);
 assert.equal(navPageOf('/inbox')?.page.label, '提醒', '旧收件箱地址跟着「提醒」走');
 assert.equal(NAV_SECTIONS.find(s => s.label === '今日')!.related!.find(p => p.to === '/watch/intraday')!.label, '盯盘回看');
});

import {rememberWorkspace} from '../src/verticals/finance/lib/workspaceContext.ts';
test('returning to market does not forget the selected stock',()=>{assert.equal(rememberWorkspace({symbol:'600825'},'/watch','').symbol,'600825');});

import {legacyModesUrl,PATTERN_PRESETS} from '../src/verticals/finance/lib/modeRoutes.ts';
test('「模式研究」一页三段时的旧地址统一落到交易模式，参数保留',()=>{
 assert.equal(legacyModesUrl(''),null,'新地址不跳');
 assert.equal(legacyModesUrl('?m=m1'),null,'选中的模式照用');
 assert.equal(legacyModesUrl('?simulate=t1&version=2&months=3'),null,'从回测报告创建模式时保留战法版本');
 assert.equal(legacyModesUrl('?view=modes&simulate=t1&version=2'),'/modes?simulate=t1&version=2');
 for(const q of ['?view=watch','?view=rules','?view=patterns','?run=abc','?mode=c1&version=2','?view=modes'])assert.equal(legacyModesUrl(q),'/modes',q);
 assert.equal(legacyModesUrl('?view=modes&m=m1'),'/modes?m=m1');
 assert.equal(legacyModesUrl('?view=tactics'),'/modes?lib=preset');
 assert.equal(legacyModesUrl('?view=tactics&tactic=t1&lib=mine'),'/modes?tactic=t1&lib=mine');
 assert.equal(legacyModesUrl('?preset=first_board&date=2026-11-20','#x'),null);
 assert.equal(legacyModesUrl('?lib=preset'),null);
 assert.equal(legacyModesUrl('?m=m1&pane=rules&tactic=t1&version=3'),null);
 assert.equal(legacyModesUrl('?fromMode=m1&tactic=t1&version=3','#x',true),'/modes?tactic=t1&version=3&m=m1#x');
 assert.equal(legacyModesUrl('?fromMode=m1&pane=daily&preset=first_board','',true),'/modes?pane=daily&preset=first_board&m=m1');
 assert.equal(legacyModesUrl('?new=1','',true),'/modes?new=1');
 assert.equal(legacyModesUrl('','',true),'/modes?lib=preset');
 assert.equal(legacyModesUrl('?pattern=leader'),'/modes?preset=space_leader');
 assert.equal(legacyModesUrl('?pattern=first_board'),'/modes?preset=first_board');
 assert.equal(legacyModesUrl('?pattern=weak_to_strong'),'/modes?preset=weak_to_strong');
 assert.equal(legacyModesUrl('?pattern=unknown'),'/modes','不认识的经典战法回我的模式');
 assert.deepEqual(Object.keys(PATTERN_PRESETS),['leader','first_board','weak_to_strong']);
});
