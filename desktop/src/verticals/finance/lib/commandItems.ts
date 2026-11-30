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
  "AI 解读": "aijd", 历史与统计: "lsytj", 次日验证: "cryz", 个股行情: "gghq", 个股研究: "ggyj", 多空观点: "dkgd",
  题材与产业: "tcycy", 模式研究: "msyj", 历史验证: "lsyz huice", 研报资料: "ybzl", 研究记录: "yjjl", 产业信号: "cyxh",
  候选筛选: "hxsx", 游资: "yz youzi", 选手: "xs xuanshou", 自选与持仓: "zxycc zixuan", 交易日志: "jyrz", 观察计划: "gcjh",
  事件日历: "sjrl", 随身看板: "ssbk", 设置: "sz shezhi",
};

export interface PageItem extends CommandItem { kind: "page"; to: string }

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
  out.push({ kind: "page", id: "/inbox", to: "/inbox", group: GROUPS.page, label: "提醒", keywords: ["tx", "tixing", "inbox"] });
  out.push({ kind: "page", id: "/tasks", to: "/tasks", group: GROUPS.page, label: "任务进度", keywords: ["rwjd", "tasks"] });
  return out;
}

export type CommandId = "day-prev" | "day-next" | "day-latest" | "mode-toggle" | "ai-toggle" | "privacy" | "theme" | "help";
export interface ActionItem extends CommandItem { kind: "command"; command: CommandId; hint?: string }

export const COMMANDS: ActionItem[] = ([
  ["day-prev", "上一个交易日", "[", ["syg", "shangyige", "前一天", "昨天"]],
  ["day-next", "下一个交易日", "]", ["xyg", "xiayige", "后一天"]],
  ["day-latest", "回到最新交易日", "", ["zx", "zuixin", "今天", "jt"]],
  ["mode-toggle", "盘中 / 收盘 切换", "i", ["pz", "sp", "panzhong", "shoupan", "时态"]],
  ["ai-toggle", "打开 / 关闭 AI", "mod+j", ["ai", "dk"]],
  ["privacy", "隐私模式", ".", ["ysms", "yinsi", "privacy"]],
  ["theme", "切换主题（墨 / 纸）", "", ["qhzt", "zhuti", "theme", "深色", "浅色"]],
  ["help", "快捷键速查", "?", ["kjj", "kuaijiejian", "help"]],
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
