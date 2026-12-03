/**
 * 命令面板的候选（纯数据，单测可跑）：页面、命令，以及「敲日期直接跳」。
 * 个股、题材、人物在组件里取（要请求后端 / 读题材库）。
 */
import type { CommandItem } from "../../../core/lib/commandSearch.ts";
import { NAV_SECTIONS, sectionPages, type NavSection } from "./nav.ts";

export const GROUPS = { recent: "最近", stock: "个股", theme: "题材", person: "人物", page: "页面", command: "命令" } as const;
export const GROUP_ORDER: string[] = [GROUPS.recent, GROUPS.stock, GROUPS.theme, GROUPS.person, GROUPS.page, GROUPS.command];

/** 页面名的拼音首字母（没有拼音库：手写一份，页面就这么多） */
const PINYIN: Record<string, string> = {
  盯盘: "dp dingpan", 市场资讯: "sczx", 今日: "jr jinri", 竞价与盘中: "jjypz jingjia", 盘面: "pm panmian", 题材: "tc ticai",
  "AI 解读": "aijd jiedu", 历史与统计: "lsytj", 次日验证: "cryz", 个股行情: "gghq", 个股研究: "ggyj", 多空观点: "dkgd",
  题材与产业: "tcycy", 模式研究: "msyj", 历史验证: "lsyz huice", 研报资料: "ybzl", 研究记录: "yjjl", 产业信号: "cyxh",
  候选筛选: "hxsx", 游资: "yz youzi", 选手: "xs xuanshou", 自选与持仓: "zxycc zixuan", 交易日志: "jyrz", 观察计划: "gcjh",
  事件日历: "sjrl", 随身看板: "ssbk", 设置: "sz shezhi jrai 接入AI",
};

export interface PageItem extends CommandItem { kind: "page"; to: string }

/** 不在侧栏、但用户会直接找的去处：顶栏图标、全屏看板、设置里的分区 */
const EXTRA_PAGES: { to: string; label: string; sub?: string; keywords: string[] }[] = [
  { to: "/inbox", label: "提醒", keywords: ["tx", "tixing", "inbox"] },
  { to: "/tasks", label: "任务进度", keywords: ["rwjd", "tasks"] },
  { to: "/shortline/immersive", label: "沉浸式复盘", sub: "复盘", keywords: ["cjs", "chenjinshi", "fp", "全屏", "看板", "immersive"] },
  { to: "/shortline/themes/immersive", label: "题材看板", sub: "复盘", keywords: ["tckb", "全屏", "沉浸式"] },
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
  for (const x of EXTRA_PAGES) if (!seen.has(x.to)) { seen.add(x.to); out.push({ kind: "page", id: x.to, to: x.to, group: GROUPS.page, label: x.label, sub: x.sub, keywords: x.keywords }); }
  return out;
}

export type CommandId = "day-prev" | "day-next" | "day-latest" | "mode-toggle" | "ai-toggle" | "privacy" | "theme" | "help";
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
