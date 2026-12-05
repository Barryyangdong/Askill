import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { withRenderer, textOf } from "./helpers/render.ts";
import { PRODUCT_NAME, REPO_URL } from "../src/verticals/finance/lib/brand.ts";
import { NAV_SECTIONS } from "../src/verticals/finance/lib/nav.ts";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
test("七项主导航与设置归属正确，保留真实 AI 入口", () => {
  const layout = read("verticals/finance/components/layout/Layout.tsx");
  // 2026-10 Simon：左侧栏目太多要合并成两级（方案与 Codex gpt-6-astra 讨论定稿）；
  // 10-09 Simon 重排：先看自己的股票（首页）→ 复盘 → 产业资讯 → 产业研究 → 研究工具（候选池放最后）
  // 10-10 Vibe AStock 偏短线：复盘一组，情绪复盘排第一；首页和复盘之间加盯盘一组
  // 10-10 复盘后面接交易日志（一个页面，页内分页），复完盘对照自己的单子
  // 2026-11 体验重构：按交易日节奏 今日 → 复盘 → 个股 → 研究 → 人物 → 我的；选手分析与游资蒸馏并入「人物」
  // 2026-12-04「模式」升为一级，放在复盘后面：盘后复盘完接着看模式明天怎么做
  assert.deepEqual(NAV_SECTIONS.map((s) => s.label), ["今日", "复盘", "模式", "个股", "研究", "人物", "我的", "设置"]);
  assert.deepEqual(NAV_SECTIONS.find(s => s.label === "人物")!.pages.map(p => p.to), ["/distillation", "/player-analysis"]);
  assert.deepEqual(NAV_SECTIONS.filter((s) => s.pinned).map((s) => s.label), ["设置"]);
  assert.match(layout, /\{MAIN_SECTIONS\.map\(renderSection\)\}[\s\S]*?\{PINNED_SECTIONS\.map\(renderSection\)\}/, "接入 AI 在导航下面单独一块，不随导航滚动");
  // 页面里的小分类（资讯来源、GPU 租金）只在页面里切，不占侧栏 —— 但页面里必须真的能切到
  assert.doesNotMatch(layout, /\/intel\/|\/signals\//);
  // 例外：产业研究的各板块列在侧栏二级里（Simon 10-09），名单读产业研究页同一份数据
  assert.match(layout, /const SECTIONS = withSectors\(NAV_SECTIONS, sectorsData\.sectors\);/);
  assert.match(layout, /navPageOf\(pathname, SECTIONS\)/, "当前页按接上板块后的栏目认，板块页高亮它自己");
  assert.match(layout, /navPageOf\(pathname, SECTIONS\)/, "当前路由识别所属页面");
  assert.match(layout, /max-h-\[calc\(100dvh-16px\)\][^"]*overflow-y-auto/, "收起侧栏时弹出的二级（产业研究 20 项）超高自己滚动");
  assert.match(layout, /<Link \{\.\.\.sidebarDestination\(navSectionHome\(s\)\)\}/, "点一级栏目进入总览或首个二级");
  assert.match(layout, /flyoutSection\.overview\s*\?\s*<Link to=\{flyoutSection\.overview\.to\}/, "收起侧栏时，弹出层的标题能点回总览");
  for (const icon of ["Bot", "Cpu", "MemoryStick", "CircuitBoard", "Rocket", "Database"]) assert.match(layout, new RegExp(`\\b${icon}\\b`), `板块图标 ${icon} 要接进图标表`);
  // 分组标题的折角：收起朝下、展开朝上，不用往右的箭头（Simon 10-09）
  assert.match(layout, /<path d="M3\.5 4\.75 6 7\.25l2\.5-2\.5"/);
  assert.match(layout, /open && "rotate-180"/);
  assert.doesNotMatch(layout, /ChevronRight|-rotate-90/);
  // 2026-12 侧栏重做：收起的组不能被 Tab 到（内容留在 DOM 里做展开动画）；收起按钮在品牌行，收成图标栏时标志就是展开按钮
  assert.match(layout, /className="sb-group-body" inert=\{!open\}/);
  assert.match(layout, /\.filter\(el => !el\.closest\("\[inert\]"\)\)/, "手机抽屉的焦点循环跳过收起的组");
  assert.match(layout, /<div className="sb-head">[\s\S]*?aria-label="展开侧栏"[\s\S]*?aria-label="收起侧栏"/);
  assert.match(layout, /workspace-frame flex min-w-0 flex-1/, "正文区是内嵌在外框里的一块面板");
  assert.match(read("verticals/finance/pages/Intel.tsx"), /navigate\(\{ pathname: `\/intel\/\$\{key\}`, search: focused/);
  assert.match(read("verticals/finance/pages/SectorDetail.tsx"), /to=\{`\/sectors\/\$\{s\.key\}`\}/);
  // 一级文字进第一个页面，箭头只展开 / 收起；展开状态按栏目记住，没点过就跟着当前页走
  assert.match(layout, /const isOpen = \(s: NavSection\) => openGroups\[s\.label\] \?\? here\?\.section === s;/);
  assert.match(layout, /const groupKey = \(label: string\) => `vr-nav3-\$\{label\}`;/);
  const toggle = layout.slice(layout.indexOf("const toggleGroup ="), layout.indexOf("};", layout.indexOf("const toggleGroup =")));
  assert.doesNotMatch(toggle, /setMobileOpen/, "手机抽屉里展开 / 收起组不关抽屉");
  // 侧栏收成图标时，点一级图标弹出二级；Escape 关掉并把焦点还给图标
  assert.match(layout, /e\.key === "Escape"\) \{ e\.preventDefault\(\); setFlyout\(null\); flyoutOpener\.current\?\.focus\(\); \}/);
  assert.match(layout, /aria-haspopup="true" aria-expanded=\{flyout\?\.label === s\.label\}/);

  assert.doesNotMatch(layout, /FinanceAiConsole|consoleOpen|vr-ai-console|openAgent|打开普通对话/);
  // 2026-11 视觉地基：上游项目、抖音、GitHub、功能升级从侧栏移到 设置 → 关于；侧栏底部只留收起按钮
  assert.doesNotMatch(layout, /phoenixtree\.ai|douyin|duanxianwang\.bufengai/);
  assert.ok(layout.includes("收起侧栏"));
  const settings = read("verticals/finance/pages/Settings.tsx");
  assert.match(settings, /href: "https:\/\/phoenixtree\.ai\/"/);
  for (const label of ["功能升级", "短线王抖音", "上游项目", "GitHub"]) assert.ok(settings.includes(`label: "${label}"`), `设置 → 关于 要有「${label}」`);
  assert.match(layout, /const \[collapsed, setCollapsed\] = useState\(\(\) => storageGet\("vr-sidebar"\) === "collapsed"\);/, "没点过收起就是展开的文字栏目");
  assert.match(layout, /compact \? "w-14" : "w-\[216px\]"/);
  assert.match(layout, /workspace-topbar flex h-11/, "顶栏 44px");
  // 2026-11 交互骨架：AI 入口是顶栏里的普通按钮（不再浮在右上角、外壳也不用给它让位）；侧栏非模态并排
  assert.doesNotMatch(layout, /--ai-trigger-space/);
  assert.match(layout, /<FinanceAiTrigger \/>/);
  const dock = read("core/ai/AiDock.tsx");
  assert.match(dock, /export function AiDockTrigger/);
  assert.doesNotMatch(dock, /showModal|backdrop:/, "AI 侧栏不再是模态框、没有遮罩");
  assert.match(layout, /<FinanceAiDock/);
  assert.match(layout, /workspace-sidebar/);
  assert.match(layout, /aria-expanded=\{open\} onClick=\{\(\) => toggleGroup\(s\)\}/);
  assert.match(layout, /aria-label=\{label\}/);
  assert.match(layout, /const closeMobileNav = \(\) => \{\s*setMobileOpen\(false\);[\s\S]*?requestAnimationFrame\(\(\) => menuRef\.current\?\.focus\(\)\)/);
  assert.equal((layout.match(/onClick=\{closeMobileNav\}/g) ?? []).length, 2);
  assert.match(layout, /event\.key === "Escape"[^\n]*closeMobileNav\(\)/);
});
test("标题说明、状态与操作默认可见；页签正确标记选中项", async () => {
  await withRenderer(async r => {
    const { PageHeader } = await r.load("/src/verticals/finance/components/ui/PageHeader.tsx");
    const html = r.html(PageHeader, { title: "盯盘", subtitle: "行情延迟 · 14:29", description: "详细口径", actions: "刷新" });
    assert.match(textOf(html), /盯盘 详细口径 行情延迟 · 14:29 刷新/);
    assert.doesNotMatch(html, /<details/);
    assert.doesNotMatch(html, /<details[^>]* open/);
    const { PageTabs } = await r.load("/src/verticals/finance/components/ui/PageTabs.tsx");
    const tabs = r.html(PageTabs, { value: "live", label: "盯盘分页", options: [{key:"live",label:"实时动态"},{key:"intraday",label:"竞价与盘中"}], onChange: () => {} });
    assert.match(tabs, /aria-pressed="true"[^>]*>实时动态/);
    assert.match(tabs, /aria-pressed="false"[^>]*>竞价与盘中/);
  });
});
test("短线王品牌和 Askill 仓库一致，工作台不使用光晕与背景渐变", () => {
  assert.equal(PRODUCT_NAME, "短线王");
  assert.equal(REPO_URL, "https://github.com/Barryyangdong/Askill");
  assert.doesNotMatch(read("index.css"), /radial-gradient|linear-gradient|blur\(|text-shadow: 0 0/);
});
test("死代码首页已删除：根路径跳今日，不再有首页对话", () => {
  assert.throws(() => read("verticals/finance/pages/Home.tsx"));
  assert.doesNotMatch(read("verticals/finance/components/ui/FinanceAiDock.tsx"), /FinanceHomeAgent/);
  assert.match(read("verticals/finance/router.tsx"), /workspaceRoute\("\/"\), element: <Moved to="\/watch" \/>/);
});
