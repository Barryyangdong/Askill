import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { legacyModesUrl } from "../../desktop/src/verticals/finance/lib/modeRoutes.ts";
import { NAV_SECTIONS, navPageOf, sectionPages } from "../../desktop/src/verticals/finance/lib/nav.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC = path.join(REPO, "desktop", "src");
const FINANCE = path.join(SRC, "verticals", "finance");

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
}
const rel = (p: string) => path.relative(SRC, p);

/**
 * 前端的 Core / 垂类边界。
 *
 * 🔴 **2026-08-26 界面整套换成开源版 Vibe-Research 之后,前端的形状变了**:
 *    整套 UI(外壳 / 导航 / 组件 / 页面)都在 `verticals/finance/` 里,
 *    Core 只剩 `src/` 顶层那几个文件(组装根 + 全局样式)。
 *    ⇒ 断言必须跟着改。旧版查的是 `src/core/` 与 `lib/nav.ts`,那两样**已经不存在**,
 *      而 `walk()` 对不存在的目录返回空数组 ⇒ 前三条会**全绿地什么都没查**。
 *      (第四条读文件才炸出来 —— 否则这条棘轮会静默失效,那正是它最该防的事。)
 */

const coreFiles = () =>
  walk(SRC).filter((f) => !rel(f).startsWith("verticals" + path.sep));

test("🔴 Core UI 确实存在 —— 目录改名 / 搬走时,后面几条不许静默变成空查", () => {
  const files = coreFiles().map(rel);
  assert.ok(files.includes("main.tsx"), `没找到组装根 main.tsx,现有 Core 文件:${files.join(", ")}`);
  assert.ok(fs.existsSync(FINANCE), "垂类目录 verticals/finance 不在了");
  assert.ok(walk(FINANCE).length > 20, `垂类文件太少(${walk(FINANCE).length}),路径大概不对`);
});

test("🔴 只有组装根可以 import 垂类 —— 别处 import 等于绕开注册点", () => {
  const roots = new Set(["main.tsx"]);
  const bad: string[] = [];
  for (const f of coreFiles()) {
    const r = rel(f);
    if (roots.has(r)) continue;
    const s = fs.readFileSync(f, "utf8");
    for (const m of s.matchAll(/from\s+"([^"]+)"/g)) {
      if (/verticals\//.test(m[1]!)) bad.push(`${r} → ${m[1]}`);
    }
  }
  assert.deepEqual(bad, [], `只有 main.tsx 能接垂类:\n  ${bad.join("\n  ")}`);
});

test("Core UI 里不许出现行业词(它换个行业要能原样搬走)", () => {
  // ⚠️ 收词优先收完整术语;"证伪 / 目标"这类二字词会命中普通中文,反而制造噪音。
  const WORDS = ["持仓", "涨停", "复盘", "板块", "行情", "标的", "estimates", "valuation",
    "成本", "建仓", "仓位", "裁决点", "证伪条件", "开盘", "收盘", "换手", "账户", "论点", "股票"];
  const hits: string[] = [];
  for (const f of coreFiles()) {
    const s = fs.readFileSync(f, "utf8");
    for (const w of WORDS) if (s.includes(w)) hits.push(`${rel(f)}:${w}`);
  }
  assert.deepEqual(hits, [], `Core UI 出现行业词:\n  ${hits.join("\n  ")}`);
});

test("导航与路由双向对得上 —— 有导航没路由=点了白屏,有路由没导航=永远点不到", () => {
  // ⚠️ 不动态 import .tsx —— Node 的测试跑不了 JSX。路由按文本解析;导航结构在纯数据的 nav.ts 里,直接读。
  const routerSrc = fs.readFileSync(path.join(FINANCE, "router.tsx"), "utf8");
  const layoutSrc = fs.readFileSync(path.join(FINANCE, "components", "layout", "Layout.tsx"), "utf8");
  assert.match(layoutSrc, /NAV_SECTIONS/, "侧栏要从 nav.ts 渲染,否则这里查的不是用户看到的导航");

  const routes = [...routerSrc.matchAll(/\{\s*path:\s*workspaceRoute\("([^"]+)"\)/g)].map((m) => m[1]!);
  // 一级栏目的总览页（产业研究 → /sectors）也算导航能点到的；各板块走 /sectors/:key
  const navTos = NAV_SECTIONS.flatMap((s) => sectionPages(s).map((p) => p.to));
  assert.ok(routes.length >= 10 && navTos.length >= 10,
    `解析出来太少,正则可能失效:routes=${routes.length} nav=${navTos.length}`);

  // 参数路由(`/sectors/:key`)覆盖它的静态前缀 —— 导航里的子项走的就是这条
  const staticRoutes = routes.filter((p) => !p.includes(":"));
  const paramPrefixes = routes.filter((p) => p.includes(":")).map((p) => p.slice(0, p.indexOf("/:")));
  const reachable = (to: string) =>
    staticRoutes.includes(to) || paramPrefixes.some((pre) => to.startsWith(pre + "/"));

  assert.deepEqual(navTos.filter((t) => !reachable(t)), [], "有导航项没有对应路由(点了白屏)");

  // 反向:每条静态路由要么在导航里,要么是明示的旧地址兼容跳转。
  const redirects = [...routerSrc.matchAll(/\{\s*path:\s*workspaceRoute\("([^"]+)"\)\s*,\s*element:\s*<(?:Navigate|Moved)\b/g)].map((m) => m[1]!);
  // 旧战法库由懒加载的 TacticsRoute 迁移，目标随查询参数变化，不属于上面的静态跳转。
  const oldTactics = "/modes/tactics";
  assert.ok(staticRoutes.includes(oldTactics), "已收藏的战法库地址仍须可打开");
  assert.ok(!navTos.includes(oldTactics), "战法已并入交易模式，不再提供独立导航");
  const tacticsTarget = legacyModesUrl("", "", true);
  assert.equal(tacticsTarget, "/modes?lib=preset", "旧入口默认定位到交易模式内的预设战法");
  const tacticsPath = tacticsTarget.split("?")[0]!;
  assert.equal(navPageOf(oldTactics)?.page.to, tacticsPath, "旧链接与新页面高亮同一导航");
  redirects.push(oldTactics);
  // 全屏看板不进侧栏，从盘面页 / 题材页 / 历史与统计 / 盯盘里的「沉浸式」入口进；入口真的挂在页面上才算点得到
  const boards = ["/shortline/immersive", "/shortline/themes/immersive", "/shortline/stats/immersive", "/watch/immersive"];
  const shortlineSrc = fs.readFileSync(path.join(FINANCE, "pages", "Shortline.tsx"), "utf8");
  assert.ok((shortlineSrc.match(/<ImmersiveEntry\b/g) ?? []).length >= 3, "盘面页、题材页、历史与统计都要挂全屏看板入口");
  assert.match(shortlineSrc, /<ImmersiveEntry\b[^>]*\broute=\{THEME_ROUTE\}/, "题材看板的入口要指向题材路由");
  assert.match(shortlineSrc, /<ImmersiveEntry\b[^>]*\broute=\{STATS_ROUTE\}/, "历史与统计看板的入口要指向统计路由");
  const watchSrc = fs.readFileSync(path.join(FINANCE, "pages", "Watch.tsx"), "utf8");
  assert.match(watchSrc, /<ImmersiveEntry\b[^>]*\broute=\{TODAY_ROUTE\}/, "盯盘要挂今日看板入口");
  // 并进别的页的地址（个股页的研究/多空栏目、资料库里的研究记录等）挂在所属导航项的 activePaths 上，点导航项就能到
  const merged = NAV_SECTIONS.flatMap((s) => sectionPages(s).flatMap((p) => p.activePaths ?? []));
  // 模式的子页（三步向导、高级编辑）不进侧栏，从模式首页和单个模式页里的入口进；入口真的挂在页面上才算点得到
  const modeSubPages = ["/modes/new", "/modes/advanced"];
  const modesHomeSrc = fs.readFileSync(path.join(FINANCE, "modes", "ModesHome.tsx"), "utf8");
  const modePageSrc = fs.readFileSync(path.join(FINANCE, "modes", "ModePage.tsx"), "utf8");
  assert.match(modesHomeSrc, /\/modes\/new/, "模式首页要有定我的模式（三步向导）的入口");
  assert.match(modePageSrc, /\/modes\/advanced/, "单个模式页要有高级编辑的入口");
  const orphan = staticRoutes.filter((p) => p !== "/" && !navTos.includes(p) && !merged.includes(p) && !["/tasks", "/inbox", ...boards, ...modeSubPages].includes(p) && !redirects.includes(p));
  assert.deepEqual(orphan, [], "有路由不在导航里(永远点不到)");
  // 旧地址要跳到导航里还在的页面,不能跳到另一个旧地址或白屏
  const targets = [...routerSrc.matchAll(/element:\s*<(?:Navigate replace|Moved) to="([^"]+)"/g)].map((m) => m[1]!);
  targets.push(tacticsPath);
  assert.ok(targets.length >= redirects.length, `旧地址跳转只解析出 ${targets.length} 个目标`);
  // 旧的战法报告地址跳到模式的高级编辑（入口在上面查过）
  assert.deepEqual(targets.filter((t) => !navTos.includes(t) && !modeSubPages.includes(t)), [], "旧地址跳到了导航里没有的页面");

  // 参数路由的静态父路径必须真的存在,否则它谁也点不到
  assert.deepEqual(paramPrefixes.filter((p) => p !== "" && !staticRoutes.includes(p)), [],
    "参数路由的静态父路径要有页面");
});

// The sidebar attribution and startup instructions are exercised through the real router
// in desktop/test/watch_workspace_browser.test.ts, including collapsed and recovery states.
test("开发代理说明本机服务未启动，而不是要求用户手工启动 API 进程", () => {
  const viteSrc = fs.readFileSync(path.join(REPO, "desktop", "vite.config.ts"), "utf8");
  assert.match(viteSrc, /本机服务没有启动或已经关闭/);
  assert.doesNotMatch(viteSrc, /先执行 node orchestrator\/src\/api\.ts/);
});

test("根路径进入盯盘，设置独立固定", () => {
  const routerSrc = fs.readFileSync(path.join(FINANCE, "router.tsx"), "utf8");
  assert.match(routerSrc, /path:\s*workspaceRoute\("\/"\),\s*element:\s*<Moved to="\/watch"/);
  assert.equal(NAV_SECTIONS[0]!.pages[0]!.to, "/watch");
  assert.equal(NAV_SECTIONS.find(s => s.pages.some(p => p.to === "/settings"))?.pinned, true);
});

test("个股深挖只有一个入口、多空辩论是研究工具下单独一页，旧地址跳转且归档保留名称代码与状态时间", () => {
  const routerSrc = fs.readFileSync(path.join(FINANCE, "router.tsx"), "utf8");
  const researchSrc = fs.readFileSync(path.join(FINANCE, "components", "StockResearch.tsx"), "utf8");

  // 2026-12 全站优化：个股行情、个股研究、多空辩论合成一个个股页；/research、/debate 地址保留，是个股页的栏目
  assert.match(routerSrc, /path:\s*workspaceRoute\("\/stock-data"\)\s*,\s*element:\s*<Moved\s+to="\/workbench"\s*\/>/);
  assert.match(routerSrc, /path:\s*workspaceRoute\("\/debate"\)\s*,\s*lazy:/);
  assert.match(routerSrc, /path:\s*workspaceRoute\("\/research"\)\s*,\s*lazy:/);
  const pages = NAV_SECTIONS.flatMap(s => sectionPages(s));
  const stock = pages.filter(p => p.to === "/workbench");
  assert.equal(stock.length, 1, "个股只有一个导航入口");
  assert.deepEqual([...(stock[0]!.activePaths ?? [])].sort(), ["/debate", "/research", "/s"]);
  // v2.1 起港美股接通六阶段研究:输入按三市场规范形识别,认不出的拒绝;港股去掉 .HK 后缀,港美股把市场一起传
  assert.match(researchSrc, /const market = marketOfSymbol\(code\);\s*if \(!market\) \{ setErr\(/, "认不出市场的代码不能启动研究");
  assert.match(researchSrc, /const runSymbol = market === "HK" \? code\.slice\(0, 5\) : code;/);
  assert.match(researchSrc, /startResearch\(\{[\s\S]{0,400}symbol:\s*runSymbol,\s*\.\.\.\(market === "CN" \? \{\} : \{ market \}\),[\s\S]{0,400}endpoints:\s*scope,/, "代码和市场必须传到真实研究入口");
  const archive = researchSrc;
  // 2026-09-06 Simon 确认补充状态和时间；不改变原导航与研究入口。
  assert.match(archive, /<ResearchRunItem key=\{r\.run_id\} run=\{r\}/);
  const item = fs.readFileSync(path.join(FINANCE, "components", "ResearchRunItem.tsx"), "utf8");
  assert.match(item, /run\.name\s*\?\?\s*"个股"/);
  assert.match(item, /run\.symbol\s*\?\?\s*"—"/);
  assert.match(item, /run\.status/); assert.match(item, /run\.started_at/);
});

test("AI 侧栏是可发送的真实对话区,不是装饰输入框(首页对话已随死代码首页删除)", () => {
  // 2026-11 交互骨架：死代码首页（pages/Home.tsx、FinanceHomeAgent）删除，AI 只走顶栏按钮 + 非模态侧栏
  assert.ok(!fs.existsSync(path.join(FINANCE, "pages", "Home.tsx")), "死代码首页不应复活");
  const dockSrc = fs.readFileSync(path.join(FINANCE, "components", "ui", "FinanceAiDock.tsx"), "utf8");
  const layoutSrc = fs.readFileSync(path.join(FINANCE, "components", "layout", "Layout.tsx"), "utf8");
  const llmSrc = fs.readFileSync(path.join(FINANCE, "lib", "llm.ts"), "utf8");

  assert.doesNotMatch(dockSrc, /export function FinanceHomeAgent/);
  assert.match(dockSrc, /backend\.chat\(message, session, signal(?:, undefined, onProgress)?\)/,
    "侧栏 submit 必须最终接到真实后端对话接口");
  assert.match(dockSrc, /FinanceAiConsole[\s\S]*configured=\{runtime\.status === "ok"\}/);
  assert.match(dockSrc, /FinanceAiDock[\s\S]*configured=\{runtime\.status === "ok"\}/);
  const hasLlmBlock = llmSrc.slice(llmSrc.indexOf("export function hasLlm"), llmSrc.indexOf("export function loadLlm"));
  assert.match(hasLlmBlock, /readAiRuntime\(\)/, "全局对话必须识别浏览器里保存的 AI 来源");
  assert.doesNotMatch(hasLlmBlock, /cached|optimistic|backendProvider/,
    "首次接入必须由用户明确选择，不能暗中回落到后端环境变量");
  assert.match(layoutSrc, /pathname !== "\/" && <Suspense[^>]*><FinanceAiDock/);
  assert.doesNotMatch(layoutSrc, /FinanceAiConsole|vr-ai-console|toggleConsole/,
    "首页与右上角是聊天入口，不恢复左下角旧卡片");
});

test("全局 AI 来源在品牌区、对话面板与模型页三处口径一致，不再有 Agent 开关和普通对话", () => {
  const layoutSrc = fs.readFileSync(path.join(FINANCE, "components", "layout", "Layout.tsx"), "utf8");
  const dockSrc = fs.readFileSync(path.join(FINANCE, "components", "ui", "FinanceAiDock.tsx"), "utf8");
  const settingsSrc = fs.readFileSync(path.join(FINANCE, "pages", "Settings.tsx"), "utf8");

  // 品牌小字从 brand.ts 取(VA 与上游 VR 只在 brand.ts 不同)。全局去噪后它从侧栏挪到了 设置 → 关于,
  // 侧栏只留 AI 来源一行;两处都不许把小字写死
  assert.match(settingsSrc, /\{PRODUCT_TAGLINE\}/);
  for (const src of [layoutSrc, settingsSrc]) assert.doesNotMatch(src, /短线研究工作台/);
  assert.match(fs.readFileSync(path.join(FINANCE, "lib", "brand.ts"), "utf8"), /PRODUCT_TAGLINE = "短线研究工作台"/);
  assert.match(layoutSrc, /aiConnectionLabel\(aiRuntime\)/);
  const connectionSrc = fs.readFileSync(path.join(FINANCE, "lib", "aiConnection.ts"), "utf8");
  assert.match(connectionSrc, /Claude订阅/);
  assert.match(connectionSrc, /WorkBuddy CLI/);
  assert.equal(fs.existsSync(path.join(FINANCE, "components", "ui", "AgentToggle.tsx")), false, "Agent 开关已取消");
  for (const [name, src] of [["Layout", layoutSrc], ["FinanceAiDock", dockSrc], ["Settings", settingsSrc]]) {
    assert.doesNotMatch(src, /AgentToggle|agentEnabled|saveExecutionMode|普通对话|Agent 已关闭|默认关闭|开启 ?Agent/,
      `${name} 里还有 Agent 开关或普通对话的文案`);
  }
  assert.match(dockSrc, /研究助手/);
  // 入口在去噪时改成克制的文字按钮「AI ⌘J」;面板里的接入状态和品牌区读同一个来源名(aiSourceName),不写死
  assert.match(dockSrc, /trigger: "AI"/);
  assert.match(dockSrc, /已接入 \$\{aiSourceName\(runtime\.config\.source\.provider\)\}/);
  assert.match(connectionSrc, /已接入AI：\$\{aiSourceName\(runtime\.config\.source\.provider\)\}/);
  assert.match(settingsSrc, /一、连接 AI/);
  assert.match(settingsSrc, /二、接入后能做什么/);
  assert.match(settingsSrc, /等待连接 AI/, "未配置时不能冒充已经选中了某个运行时");
  assert.match(settingsSrc, /本地 API 已连接/);
  assert.match(settingsSrc, /WorkBuddy \/ CodeBuddy/);
  // 安装与授权提示收在设置页和接入弹窗共用的组件里
  assert.match(settingsSrc, /CodeBuddyAccessHelp/);
  assert.match(fs.readFileSync(path.join(FINANCE, "components", "ui", "CodeBuddyAccessHelp.tsx"), "utf8"), /@tencent-ai\/codebuddy-code/);
  assert.doesNotMatch(settingsSrc, /适配器尚未完成|目前只接通 Codex 与 Claude Code/);
});

test("产品能力与密钥文案不许超过代码实际做到的范围", () => {
  const dailySrc = fs.readFileSync(path.join(FINANCE, "pages", "DailyReview.tsx"), "utf8");
  const settingsSrc = fs.readFileSync(path.join(FINANCE, "pages", "Settings.tsx"), "utf8");
  const readme = fs.readFileSync(path.join(REPO, "README.md"), "utf8");
  const english = fs.readFileSync(path.join(REPO, "README_en.md"), "utf8");

  // 浏览器直连模型的「市场解读」已删（2026-12）：AI 复盘只走后端日报，逐个核对数字、存版本
  assert.doesNotMatch(dailySrc, /MarketInterpretation|已经取到的客观数据、缺口与读法护栏交给所选模型整理/);

  const runtimeBlock = settingsSrc.slice(settingsSrc.indexOf("const runtimeState"), settingsSrc.indexOf("return (", settingsSrc.indexOf("const runtimeState")));
  // 「✓ 」是去掉绿色以后的状态符号(不只靠颜色表达状态),不是额外的能力承诺
  assert.match(runtimeBlock, /info\s*\?\s*\{\s*label:\s*"(?:✓ )?本地 API 已连接"/);
  assert.match(runtimeBlock, /err\s*\?\s*\{\s*label:\s*"本地 API 未连接"/);
  assert.ok(!/label:\s*"(?!(?:✓ )?本地 API )[^"\n]*已连接"/.test(runtimeBlock),
    `运行状态只能证明本地 API 连通:${runtimeBlock}`);

  // 截到下一个二级标题;找不到小节时 section 为空,下面的 match 会直接变红
  const section = (md: string, head: string) => {
    const start = md.indexOf(`\n${head}\n`);
    if (start < 0) return "";
    const end = md.indexOf("\n## ", start + head.length + 1);
    return md.slice(start, end < 0 ? undefined : end);
  };
  const zhSecurity = section(readme, "## 安全与隐私");
  const enSecurity = section(english, "## Security and privacy");
  assert.match(zhSecurity, /后端默认 provider 的 key 只走环境变量/);
  assert.match(zhSecurity, /浏览器里填写的 API key[^\n]*localStorage/);
  assert.match(zhSecurity, /仅在调用时经本机后端转给所选模型服务商/);
  assert.ok(!/密钥只走环境变量/.test(zhSecurity), "浏览器已支持 localStorage，README 不能继续声称全部密钥只走环境变量");
  assert.match(enSecurity, /backend's default provider come only from environment variables/);
  assert.match(enSecurity, /API key entered in the browser[^\n]*localStorage/);
  assert.match(enSecurity, /sent through the local backend to the selected model provider only when used/);
  assert.ok(!/Secrets via environment variables only/i.test(enSecurity), "English README 不能继续声称全部密钥只走环境变量");
});

test("架构图（已从 README 移到 docs/development(_en).md）区分本地 Agent 运行时与模型供应商；Codex Harness 只能以「已移除」的身份出现", () => {
  const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");
  // 架构图在开发文档里;README 本身也不许把 Codex Harness 写成现行底座
  const readme = `${read("README.md")}\n${read("docs/development.md")}`;
  const english = `${read("README_en.md")}\n${read("docs/development_en.md")}`;

  for (const [name, source] of [["中文", readme], ["英文", english]] as const) {
    assert.match(source, /Local Agent Runtime/, `${name} 开发文档架构图没有本地 Agent 运行时`);
    assert.match(source, /Model Provider/, `${name} 开发文档架构图没有把模型供应商拆成独立一层`);
    // v2 不再内置 Harness:提到它的每一行都必须同时说明已经移除,不能再当成现行底座介绍
    const stale = source.split("\n").filter((line) => /Codex Harness/i.test(line) && !/不再|移除|removed|no longer|dropped/i.test(line));
    assert.deepEqual(stale, [], `${name} README 仍把 Codex Harness 当现行底座:${stale.join(" | ")}`);
    assert.doesNotMatch(source, /badge\/runtime-Codex/i, `${name} README 首屏还挂着 Codex Harness 运行时徽标`);
    assert.doesNotMatch(source, /(?:→|->)\s*Codex Harness/i, `${name} README 架构图还把来源路由到 Codex Harness`);
  }
});

test("v2 界面不再有产品专用的 Codex 登录与旧 Responses 引擎文案；Codex 与另外两家同级，用用户自己的 CLI 登录", () => {
  const bad = [/startCodexLogin|\/local-agents\/codex\/login/, /产品专用|产品自带引擎/, /Codex Harness/, /Responses (?:API|引擎)/, /login_pending|login_failed/];
  const offenders: string[] = [];
  for (const f of walk(SRC)) {
    const s = fs.readFileSync(f, "utf8");
    for (const re of bad) if (re.test(s)) offenders.push(`${rel(f)}: ${re}`);
  }
  assert.deepEqual(offenders, [], `界面里还有 v1 的产品专用登录 / 旧引擎文案:\n  ${offenders.join("\n  ")}`);
  const quick = fs.readFileSync(path.join(FINANCE, "components", "ui", "QuickAiConnect.tsx"), "utf8");
  assert.match(quick, /codex login/, "Codex 没登录时要告诉用户去终端运行 codex login");
  const settingsSrc = fs.readFileSync(path.join(FINANCE, "pages", "Settings.tsx"), "utf8");
  assert.match(settingsSrc, /\["cli-codex", "cli-claude", "cli-codebuddy"\]\.includes\(selectedProvider\)/,
    "Codex 是本机订阅 Agent 之一，接入后的说明要与另外两家一致");
  assert.match(settingsSrc, /npm install -g @openai\/codex/);
});
