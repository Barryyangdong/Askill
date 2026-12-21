/**
 * 命令面板的候选（纯数据，单测可跑）：页面、命令，以及「敲日期直接跳」。
 * 个股、题材、游资在组件里取（要请求后端 / 读题材库）。
 */
import type { CommandItem } from "../../../core/lib/commandSearch.ts";
import { NAV_SECTIONS, sectionPages, type NavSection } from "./nav.ts";

export const GROUPS = { recent: "最近", stock: "个股", theme: "题材", person: "游资", page: "页面", command: "命令" } as const;
export const GROUP_ORDER: string[] = [GROUPS.recent, GROUPS.stock, GROUPS.theme, GROUPS.person, GROUPS.page, GROUPS.command];

/** 页面名的拼音首字母（没有拼音库：手写一份，页面就这么多）。改了导航里的名字要跟着改，测试守着每页都有。 */
const PINYIN: Record<string, string> = {
  盯盘: "dp dingpan", 专属盯盘: "zsdp zhuanshudingpan 固定名单 题材联动 盯盘计划", 市场资讯: "sczx zixun kx kuaixun 快讯 xxt 消息台 dianbao 电报", 今日速览: "jrsl sulan ssbk 随身看板 shouji 手机", 今日: "jr jinri", 盯盘回看: "dphk jjypz jingjia 竞价与盘中",
  盘面: "pm panmian", 题材: "tc ticai", "AI 解读": "aijd jiedu rb zb 日报 周报", 历史与统计: "lsytj tj tongji",
  个股: "gg gegu hq gghq 行情", 产业链: "cyl chanye tcycy",
  模式: "ms moshi 交易模式 jyms 我的模式 wdms 内置模式 nzms 招牌模式 zpms msyj 模式研究 今天的计划 实跑记录", "AI 回测": "aihc huice hc lsyz lssy 历史验证",
  资料库: "zlk ziliao ybzl 研报", 游资: "yz youzi rw 人物 游资人物 游资案例 人物档案 盲练 打法 历史案例", 选手: "xs xuanshou rw 人物",
  我的票: "wdp wdgp wodepiao 我的股票 zxycc zixuan chicang 自选 持仓", 提醒: "tx tixing inbox 收件箱 sjx 观察条件 gctj 提醒条件",
  交易记录: "jyjl jyrz 交易日志 记一笔 导入成交单 盈亏分析 个人报告", 守规矩了吗: "sgjlm ajhlm guiju 纪律 按规矩 我的底线 执行复核 逐笔核对 按计划", 事件日历: "sjrl rili 题材催化 宏观",
  设置: "sz shezhi jrai 接入AI",
};

export interface PageItem extends CommandItem {
  kind: "page"; to: string;
  /** 跳转时带上的 location.state（如次日验证把焦点放进第一个输入框） */
  state?: Record<string, unknown>;
}

/**
 * 不在侧栏、但用户会直接找的去处：顶栏图标、全屏看板、设置里的分区，以及合页以后的页内栏目直达
 * （个股页的深度研究 / 多空辩论、交易日志的两个栏目、日报里的明日验证、产业链的信号视图……）。
 */
const EXTRA_PAGES: { to: string; label: string; sub?: string; keywords: string[]; state?: Record<string, unknown> }[] = [
  { to: "/tasks", label: "任务进度", keywords: ["rwjd", "tasks"] },
  { to: "/shortline/immersive", label: "沉浸式复盘", sub: "复盘", keywords: ["cjs", "chenjinshi", "fp", "全屏", "看板", "immersive"] },
  { to: "/shortline/themes/immersive", label: "题材看板", sub: "复盘", keywords: ["tckb", "全屏", "沉浸式"] },
  { to: "/shortline/stats/immersive", label: "历史与统计看板", sub: "复盘", keywords: ["lsytjkb", "tjkb", "全屏", "沉浸式"] },
  { to: "/watch/immersive", label: "今日看板", sub: "今日", keywords: ["jrkb", "dpkb", "全屏", "沉浸式"] },
  { to: "/shortline/verify", label: "次日验证", sub: "复盘 · 日报", keywords: ["cryz", "mryz", "明日验证", "yanzheng", "验证条件"], state: { focusVerifyPlan: true } },
  { to: "/workbench?tab=research", label: "个股 · 深度研究", sub: "个股", keywords: ["ggsdyj", "sdyj", "ggyj", "shendu", "个股研究", "研究"] },
  { to: "/workbench?tab=debate", label: "个股 · 多空辩论", sub: "个股", keywords: ["ggdkbl", "dkbl", "dkgd", "duokong", "多空观点", "辩论"] },
  { to: "/sectors/ai-computing?view=overseas", label: "海外产业线索", sub: "产业链", keywords: ["hwcyxs", "haiwai", "赛道资讯", "sdzx", "rss", "海外"] },
  { to: "/intel/filings", label: "我的票 · 公告与新闻", sub: "市场资讯", keywords: ["wdp", "gonggao", "公告", "xinwen", "新闻"] },
  { to: "/intel/outside", label: "政策与外围", sub: "市场资讯", keywords: ["zcywr", "xwlb", "新闻联播", "waiwei", "外盘", "事件概率", "sjgl"] },
  { to: "/modes?lib=preset", label: "预设战法", sub: "模式 · 高级", keywords: ["战法库", "zfk", "zhanfa", "zf", "tjsx", "tiaojian", "条件筛选", "xuangu", "选股", "jdzf", "经典战法", "战法回测", "规则回测"] },
  { to: "/modes?preset=first_board", label: "首板回测", sub: "模式 · 高级", keywords: ["sbhc", "首板战法", "首板回测", "first_board"] },
  { to: "/modes?new=1", label: "新建战法", sub: "模式 · 高级", keywords: ["xjzf", "xinjian", "xzzf", "新增战法", "写战法"] },
  { to: "/modes?pane=daily&compare=books", label: "多模式持续验证", sub: "模式 · 高级", keywords: ["dmscxyz", "双账本", "多模式对照", "模拟账本对比"] },
  { to: "/modes/new", label: "定我的模式", sub: "模式 · 三步", keywords: ["dwdms", "dms", "定模式", "新建模式", "xjms", "我的模式", "打法体检", "tijian"] },
  { to: "/notes", label: "研究记录", sub: "资料库", keywords: ["yjjl", "biji", "笔记"] },
  { to: "/my-stocks?tab=all", label: "我的票 · 总览", sub: "我的", keywords: ["wdpzl", "wdgpzl", "zl", "zonglan", "总览", "我的股票"] },
  { to: "/journal/records?entry=record", label: "记一笔", sub: "交易记录", keywords: ["jyb", "jiyibi", "记账", "买入", "卖出", "成交"] },
  { to: "/journal/records?entry=import", label: "导入成交单", sub: "交易记录", keywords: ["drcjd", "daoru", "交割单", "成交单", "导入"] },
  { to: "/observations?tab=received", label: "收到的提醒", sub: "提醒", keywords: ["sddtx", "shoujianxiang", "收件箱", "inbox", "消息"] },
  { to: "/observations?due=1", label: "到复核日的提醒条件", sub: "提醒 · 我设的", keywords: ["dfhr", "fuhe", "panding", "判定", "到期", "观察条件"] },
  { to: "/observations?new=1", label: "新建提醒条件", sub: "提醒 · 我设的", keywords: ["xjtxtj", "tixing", "涨停提醒", "跌停提醒", "提醒我", "观察条件"] },
  { to: "/journal/analysis", label: "交易分析", sub: "交易记录", keywords: ["jyfx", "fenxi", "nlkd", "grbg", "ykfx", "个人报告", "盈亏分析", "哪里亏的", "kuisun", "年度报告", "战法对照"] },
  { to: "/settings?section=data", label: "数据与更新", sub: "设置", keywords: ["sjygx", "更新", "升级", "旧版导入", "监测", "gx"] },
  { to: "/settings?section=remote", label: "手机与远程", sub: "设置", keywords: ["sjyyc", "shouji", "手机", "远程", "穿透", "yc"] },
  { to: "/settings?section=privacy", label: "隐私与备份", sub: "设置", keywords: ["ysybf", "隐私", "备份", "bf"] },
  { to: "/settings?section=notifications", label: "通知设置", sub: "设置", keywords: ["tzsz", "通知", "tz"] },
];

export function pageItems(sections: NavSection[] = NAV_SECTIONS): PageItem[] {
  const seen = new Set<string>();
  const out: PageItem[] = [];
  for (const s of sections) {
    for (const p of sectionPages(s)) {
      if (p.to === "/" || seen.has(p.to)) continue;
      seen.add(p.to);
      out.push({
        kind: "page", id: p.to, to: p.to, group: GROUPS.page, label: p.label,
        sub: s.label === p.label ? undefined : s.label,
        keywords: [...(PINYIN[p.label]?.split(" ") ?? []), s.label, p.to.replace(/^\//, "")],
      });
    }
  }
  for (const x of EXTRA_PAGES) {
    if (seen.has(x.to)) continue;
    seen.add(x.to);
    out.push({ kind: "page", id: x.to, to: x.to, group: GROUPS.page, label: x.label, sub: x.sub, keywords: x.keywords, ...(x.state ? { state: x.state } : {}) });
  }
  return out;
}

export type CommandId = "day-prev" | "day-next" | "day-latest" | "mode-toggle" | "ai-toggle" | "ai-tools" | "privacy" | "theme" | "help";
export interface ActionItem extends CommandItem { kind: "command"; command: CommandId; hint?: string }

/**
 * 全站快捷键的键位，只写这一份：GlobalHotkeys 登记、命令面板旁边的提示都从这里取，不会一边改了另一边还是旧的。
 * ⌘J 由 AI 侧栏（core）登记，这里只是同一个写法。
 */
export const GLOBAL_KEYS = {
  dayPrev: "[", dayNext: "]", mode: "i", privacy: ".", help: "?", palette: "mod+k", ai: "mod+j",
} as const;

export const COMMANDS: ActionItem[] = ([
  ["day-prev", "上一个交易日", GLOBAL_KEYS.dayPrev, ["syg", "shangyige", "前一天", "昨天"]],
  ["day-next", "下一个交易日", GLOBAL_KEYS.dayNext, ["xyg", "xiayige", "后一天"]],
  ["day-latest", "回到最新交易日", "", ["zx", "zuixin", "今天", "jt"]],
  ["mode-toggle", "盘中 / 收盘 切换", GLOBAL_KEYS.mode, ["pz", "sp", "panzhong", "shoupan", "时态"]],
  ["ai-tools", "AI 工具", "", ["ai能做什么", "研究工具", "工具箱"]],
  ["ai-toggle", "打开 / 关闭 AI", GLOBAL_KEYS.ai, ["ai", "dk"]],
  ["privacy", "隐私模式", GLOBAL_KEYS.privacy, ["ysms", "yinsi", "privacy"]],
  ["theme", "切换主题（墨 / 纸）", "", ["qhzt", "zhuti", "theme", "深色", "浅色"]],
  ["help", "快捷键速查", GLOBAL_KEYS.help, ["kjj", "kuaijiejian", "help"]],
] as const).map(([command, label, hint, keywords]) => ({
  kind: "command" as const, id: `cmd:${command}`, command, group: GROUPS.command, label, hint: hint || undefined, keywords: [...keywords],
}));

/**
 * 敲日期直接跳：1120 / 11-20 / 2026-11-20 / 20261120。认不出返回 null。
 * 只有月日时取「不晚于 today 的那一年」。
 */
export function parseDayQuery(q: string, today: string): string | null {
  const t = q.trim();
  let y: number, m: number, d: number;
  let r = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(t);
  if (r) { y = +r[1]!; m = +r[2]!; d = +r[3]!; }
  else if ((r = /^(\d{1,2})[-/.](\d{1,2})$/.exec(t)) || (r = /^(\d{2})(\d{2})$/.exec(t))) {
    m = +r[1]!; d = +r[2]!; y = +today.slice(0, 4);
    const candidate = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (candidate > today) y -= 1;
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const check = new Date(`${iso}T12:00:00Z`);
  return check.toISOString().slice(0, 10) === iso && iso <= today ? iso : null;
}
