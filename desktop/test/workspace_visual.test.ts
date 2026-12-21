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
  // 2026-11 体验重构：按交易日节奏 今日 → 复盘 → 个股 → 研究 → 游资 → 我的；选手分析与游资蒸馏并成一栏（2026-12-21 起叫「游资」，原名「人物」）
  // 2026-12-04「模式」升为一级，放在复盘后面：盘后复盘完接着看模式明天怎么做
  assert.deepEqual(NAV_SECTIONS.map((s) => s.label), ["今日", "复盘", "模式", "个股", "研究", "游资", "我的", "设置"]);
  assert.deepEqual(NAV_SECTIONS.find(s => s.label === "游资")!.pages.map(p => p.to), ["/distillation", "/player-analysis"]);
  assert.deepEqual(NAV_SECTIONS.filter((s) => s.pinned).map((s) => s.label), ["设置"]);
  // 2026-12-05 侧栏改双栏：左边一列图标栏（一级栏目），右边是当前栏目的面板（二级页面 + 该栏目的速览）
  assert.match(layout, /<nav aria-label="工作台导航" className="sb-rail">[\s\S]*?\{MAIN_SECTIONS\.map\(railItem\)\}[\s\S]*?\{PINNED_SECTIONS\.map\(railItem\)\}[\s\S]*?data-ai-identity/, "设置和 AI 接入钉在图标栏底部");
  // 页面里的小分类（资讯来源、海外产业线索）只在页面里切，不占侧栏 —— 但页面里必须真的能切到
  assert.doesNotMatch(layout, /\/intel\/|\/signals\//);
  // 例外：产业研究的各板块列在侧栏二级里（Simon 10-09），名单读产业研究页同一份数据
  assert.match(layout, /const SECTIONS = withSectors\(NAV_SECTIONS, sectorsData\.sectors\);/);
  assert.match(layout, /navPageOf\(pathname, SECTIONS\)/, "当前页按接上板块后的栏目认，板块页高亮它自己");
  assert.match(layout, /navPageOf\(pathname, SECTIONS\)/, "当前路由识别所属页面");
  assert.match(layout, /<Link key=\{s\.label\} \{\.\.\.sidebarDestination\(navSectionHome\(s\)\)\}/, "点一级图标进入总览或首个二级");
  assert.match(layout, /className="sb-scroll"/, "面板内容超高自己滚动");
  assert.match(read("index.css"), /\.sb-scroll \{[^}]*overflow-y: auto/);
  for (const icon of ["Bot", "Cpu", "MemoryStick", "CircuitBoard", "Rocket", "Database"]) assert.match(layout, new RegExp(`\\b${icon}\\b`), `板块图标 ${icon} 要接进图标表`);
  // 图标是自绘的双色图标（线稿 + 填充面），选中时填充点亮成渐变
  const glyph = read("verticals/finance/components/layout/NavGlyph.tsx");
  for (const s of NAV_SECTIONS) assert.match(glyph, new RegExp(`${s.label}: "`), `一级栏目「${s.label}」要有图标`);
  assert.match(layout, /<NavGlyphDefs \/>/, "选中渐变在外壳里挂一次");
  // 面板：展开时跟着当前栏目；收起成图标栏时，悬停或键盘聚焦图标浮出该栏目面板，Escape 关掉
  assert.match(layout, /const shown = compact \? peek : current;/);
  // 折叠时悬停、聚焦都展开分区(同时预取那一页,lib/pagePrefetch.ts)
  assert.match(layout, /onMouseEnter=\{\(\) => \{ if \(compact\) setPeek\(s\);[^}]*\}\}/);
  assert.match(layout, /onFocus=\{\(\) => \{ if \(compact\) setPeek\(s\);[^}]*\}\}/);
  assert.match(layout, /if \(e\.key === "Escape"\) \{ e\.preventDefault\(\); setPeek\(null\); \}/);
  assert.match(layout, /aria-label=\{compact \? "固定侧栏面板" : "收起侧栏"\}/, "面板标题行的按钮收起 / 固定面板");
  assert.match(layout, /\{compact && <button type="button" onClick=\{\(\) => setCollapsed\(false\)\} aria-label="展开侧栏"/, "收起后图标栏里有展开按钮");
  assert.match(layout, /workspace-frame flex min-w-0 flex-1/, "正文区是内嵌在外框里的一块面板");
  assert.match(read("verticals/finance/pages/Intel.tsx"), /navigate\(\{ pathname: `\/intel\/\$\{key\}`, search: focused/);
  assert.match(read("verticals/finance/pages/SectorDetail.tsx"), /to=\{`\/sectors\/\$\{s\.key\}`\}/);
  // 不在任何栏目的页面（任务、提醒）面板停在上一次的栏目，不空掉
  assert.match(layout, /const current = here\?\.section \?\? lastSection;/);

  assert.doesNotMatch(layout, /FinanceAiConsole|consoleOpen|vr-ai-console|openAgent|打开普通对话/);
  // 2026-11 视觉地基：上游项目、抖音、GitHub、功能升级从侧栏移到 设置 → 关于；侧栏底部只留收起按钮
  assert.doesNotMatch(layout, /phoenixtree\.ai|douyin|duanxianwang\.bufengai/);
  assert.ok(layout.includes("收起侧栏"));
  const settings = read("verticals/finance/pages/Settings.tsx");
  assert.match(settings, /href: "https:\/\/phoenixtree\.ai\/"/);
  for (const label of ["功能升级", "短线王抖音", "上游项目", "GitHub"]) assert.ok(settings.includes(`label: "${label}"`), `设置 → 关于 要有「${label}」`);
  assert.match(layout, /const \[collapsed, setCollapsed\] = useState\(\(\) => storageGet\("vr-sidebar"\) === "collapsed"\);/, "没点过收起就是展开的文字栏目");
  // 宽度：图标栏 60 + 面板 172 = 232，和原来单栏 216 差不多
  assert.match(read("index.css"), /\.sb-rail \{[^}]*width: 60px/);
  assert.match(read("index.css"), /\.sb-panel \{[^}]*width: 172px/);
  assert.match(layout, /workspace-topbar flex h-11/, "顶栏 44px");
  // 2026-11 交互骨架：AI 入口是顶栏里的普通按钮（不再浮在右上角、外壳也不用给它让位）；侧栏非模态并排
  assert.doesNotMatch(layout, /--ai-trigger-space/);
  assert.match(layout, /<FinanceAiTrigger \/>/);
  const dock = read("core/ai/AiDock.tsx");
  assert.match(dock, /export function AiDockTrigger/);
  assert.doesNotMatch(dock, /showModal|backdrop:/, "AI 侧栏不再是模态框、没有遮罩");
  assert.match(layout, /<FinanceAiDock/);
  assert.match(layout, /workspace-sidebar/);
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
test("短线王品牌和 Askill 仓库一致", () => {
  assert.equal(PRODUCT_NAME, "短线王");
  assert.equal(REPO_URL, "https://github.com/Barryyangdong/Askill");
  // 2026-12-05 仓库主人：视觉以他的要求为准，侧栏可以用渐变、模糊和光效；文字发光仍不用
  assert.doesNotMatch(read("index.css"), /text-shadow: 0 0/);
});
test("死代码首页已删除：根路径跳今日，不再有首页对话", () => {
  assert.throws(() => read("verticals/finance/pages/Home.tsx"));
  assert.doesNotMatch(read("verticals/finance/components/ui/FinanceAiDock.tsx"), /FinanceHomeAgent/);
  assert.match(read("verticals/finance/router.tsx"), /workspaceRoute\("\/"\), element: <Moved to="\/watch" \/>/);
});
