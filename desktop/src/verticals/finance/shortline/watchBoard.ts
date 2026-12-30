/**
 * 盯盘 · 盘中四个面板（涨跌分布与量能、题材涨停、综合排名、昨日风向标）的排版和文案计算（纯函数，不引组件）。
 * 读数由后端算好（watch_board.ts），这里只管怎么摆：柱高、比例条、金额写法、分栏和折叠、脚注、章节读数。
 */
import type { BoardBlock, BreadthBin, Distribution, LineParts, RankBoard, RankLists, RankRow, SoloStock, ThemeColumn, ThemeLimitsData, VaneStock, VolumeRead, WatchBoardView } from "./watchTypes.ts";

// ---------------------------------------------------------------- 通用

/** 金额（元）→「1.63 万亿」「8,432 亿」「162.3 亿」；不到 1 亿写到两位小数 */
export function yiText(yuan: number | null | undefined): string {
  if (typeof yuan !== "number" || !Number.isFinite(yuan)) return "—";
  const yi = yuan / 1e8;
  if (Math.abs(yi) >= 10000) return `${(yi / 10000).toFixed(2)} 万亿`;
  if (Math.abs(yi) >= 1000) return `${Math.round(yi).toLocaleString("en-US")} 亿`;
  if (Math.abs(yi) >= 100) return `${yi.toFixed(1)} 亿`;
  return `${yi.toFixed(2)} 亿`;
}

/** 「093050」→「09:30」 */
export const sealText = (t: string | null | undefined): string => (t && /^\d{6}$/.test(t) ? `${t.slice(0, 2)}:${t.slice(2, 4)}` : "—");

const SH_CLOCK = typeof Intl === "undefined" ? null : new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
/** ISO 时间 → 北京时间「10:32:05」 */
export function clockText(iso: string | null | undefined): string {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) && SH_CLOCK ? SH_CLOCK.format(new Date(t)) : "";
}

/**
 * 面板脚注：这份读数是什么时候的、多久刷新一次。不在交易时段时写明下面是哪一天收盘的读数、什么时候再刷新。
 * everySec = 这一块在交易时段多久取一次。
 */
export function boardFoot(view: Pick<WatchBoardView, "session" | "phase" | "trading_day" | "quote_day" | "date"> | null, block: BoardBlock<unknown> | null, everySec: number): string {
  if (!view || !block?.data) return "";
  const at = clockText(block.as_of);
  if (block.stale) return `最近一次没取到（${block.reason ?? "原因不明"}），下面是 ${at || "上一次"} 取到的。`;
  if (view.session) return `${at} 取到 · 交易时段约每 ${everySec} 秒刷新`;
  if (view.trading_day === false || view.phase === "weekend") return `今天休市：下面是 ${view.quote_day ?? "上一个交易日"} 收盘时的读数，下个交易日开盘后再刷新。`;
  if (view.phase === "closed") return "已收盘：下面是今天收盘时的读数，只在交易时段刷新。";
  if (view.phase === "lunch") return `午间休市：${at} 取到，每 5 分钟取一次，13:00 后恢复。`;
  if (view.phase === "pre_open") return "还没开盘：只在交易时段刷新。";
  return at ? `${at} 取到` : "";
}

// ---------------------------------------------------------------- 涨跌分布与量能

export interface BreadthBar extends BreadthBin { /** 柱高占图高的比例（0–1）；有家数的至少露 2% */ height: number; /** 面板窄时用的短标签（涨跌靠颜色分，不带正负号和百分号） */ short: string }
const BIN_SHORT: Record<string, string> = { limit_up: "涨停", up7: ">7", up5: "5~7", up2: "2~5", up0: "0~2", flat: "平", down0: "0~2", down2: "2~5", down5: "5~7", down7: ">7", limit_down: "跌停" };

export function breadthBars(dist: Distribution): BreadthBar[] {
  const max = Math.max(1, ...dist.bins.map(b => b.count));
  return dist.bins.map(b => ({ ...b, short: BIN_SHORT[b.key] ?? b.label, height: b.count > 0 ? Math.max(0.02, b.count / max) : 0 }));
}

/** 上涨 / 平 / 下跌三段的宽度（%，合计 100；有家数的至少 1%） */
export function breadthShares(dist: Pick<Distribution, "up" | "flat" | "down">): { up: number; flat: number; down: number } | null {
  const total = dist.up + dist.flat + dist.down;
  if (!(total > 0)) return null;
  const raw = [dist.up, dist.flat, dist.down].map(n => (n > 0 ? Math.max(1, (n / total) * 100) : 0));
  const sum = raw.reduce((a, b) => a + b, 0);
  const [up, flat, down] = raw.map(v => Math.round((v / sum) * 1000) / 10);
  return { up: up!, flat: flat!, down: down! };
}

export interface VolumeCell { key: string; label: string; value: string; sub: string; tone?: "up" | "down" }
const signed1 = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
const toneOf = (v: number | null): "up" | "down" | undefined => (v == null || v === 0 ? undefined : v > 0 ? "up" : "down");

/**
 * 量能几格：此刻两市成交额 → 昨日同刻（估）→ 推算全天 → 昨日全天。
 * 已收盘时没有「同刻」和「推算」，改成全天、昨日全天、较昨日三格。没有的数写「—」并在 sub 里写原因。
 */
export function volumeCells(v: VolumeRead): VolumeCell[] {
  const bj = v.bj_amount_yuan != null ? `北交所另有 ${yiText(v.bj_amount_yuan)}` : "沪深两市合计";
  const prev: VolumeCell = { key: "prev", label: "昨日全天", value: yiText(v.prev_full_yuan), sub: v.prev_date ?? (v.prev_pending ? "正在取" : "没取到") };
  if (v.closed) {
    return [
      { key: "now", label: "全天成交额", value: yiText(v.amount_yuan), sub: bj },
      prev,
      { key: "change", label: "较昨日", value: v.change_pct == null ? "—" : signed1(v.change_pct), sub: v.change_pct == null ? "缺一边，不比" : "全天比全天", tone: toneOf(v.change_pct) },
    ];
  }
  const progress = v.progress != null ? `昨日 ${v.progress_clock ?? ""} 成交了全天的 ${(v.progress * 100).toFixed(1)}%` : v.reason ?? "没有昨日同刻";
  return [
    { key: "now", label: "此刻成交额", value: yiText(v.amount_yuan), sub: bj },
    { key: "same", label: "昨日同刻（估）", value: yiText(v.prev_same_time_yuan), sub: progress },
    { key: "projected", label: "推算全天", value: yiText(v.projected_yuan),
      sub: v.projected_yuan == null ? v.reason ?? "不推算" : v.change_pct == null ? "昨日全天没取到，不比" : `较昨日 ${signed1(v.change_pct)}`, tone: v.projected_yuan == null ? undefined : toneOf(v.change_pct) },
    prev,
  ];
}

// ---------------------------------------------------------------- 题材涨停

export const THEME_COLS = [3, 5, 8] as const;
export type ThemeCols = (typeof THEME_COLS)[number];
export const THEME_COLS_DEFAULT: ThemeCols = 5;
export const parseThemeCols = (v: unknown): ThemeCols => (THEME_COLS as readonly number[]).includes(Number(v)) ? (Number(v) as ThemeCols) : THEME_COLS_DEFAULT;

export interface ThemeColumnView extends ThemeColumn { shown: ThemeColumn["stocks"]; rest: number }
/** 取前 cols 栏；每栏先列 rows 只（展开的栏全列），多的收成「另有 N 只」（至少收 2 只才收，免得收起来比列出来还占地方） */
export function themeView(themes: readonly ThemeColumn[], cols: number, rows: number, expanded: readonly string[] = []): ThemeColumnView[] {
  return themes.slice(0, cols).map(t => {
    const all = expanded.includes(t.tag) || t.stocks.length <= rows + 1;
    const shown = all ? t.stocks : t.stocks.slice(0, rows);
    return { ...t, shown, rest: t.stocks.length - shown.length };
  });
}

/**
 * 题材按热度排：涨停多的在前。按地区、按政策口号圈的大名单（数字经济 382 只）排到最后：里面的票互不相干，涨停多只是因为名单大，
 * 它的成分股、分时、日 K 看不出热点在哪；和「龙头模式」的主线同一条规矩。
 */
export const hotFirst = <T extends { wide?: boolean; limit_up: number | null; pct: number | null }>(list: readonly T[]): T[] =>
  [...list].sort((a, b) => Number(!!a.wide) - Number(!!b.wide) || (b.limit_up ?? -1) - (a.limit_up ?? -1) || (b.pct ?? -99) - (a.pct ?? -99));

/** 单独成栏的题材：两只以上涨停。只有一只票的题材不占一栏（弱市里占满了也只列得到零星几只），那只票在「其余」里；联动选中的那个例外 */
export const groupColumns = (themes: readonly ThemeColumn[], picked: string | null = null): ThemeColumn[] => themes.filter(t => t.limit_up >= 2 || t.tag === picked);

/**
 * 「涨停归因」这类只有几行的地方：两只以上同一个题材的在前（先后照后端排好的），不够的用其余的票补，一只票只占一行（写它的第一个原因）。
 * 弱市里一只 4 板的票挂着三个原因，按题材排会连占三行。
 */
export function reasonRows(data: Pick<ThemeLimitsData, "themes" | "solo"> | null | undefined, n: number): ThemeColumn[] {
  const themes = data?.themes ?? [];
  const rows = data?.solo ? [...groupColumns(themes), ...data.solo.filter(s => s.reason).map(s => ({ tag: s.reason.split("、")[0]!, limit_up: 1, limit_down: null, highest: s.boards, stocks: [s] }))] : themes;
  return rows.slice(0, n);
}

/** 没列进上面那几栏的涨停股，一只写一次：板数高的在前，同板数按首封时间；first 里的（联动选中的）排最前 */
export function restStocks(data: Pick<ThemeLimitsData, "themes" | "solo">, shown: readonly ThemeColumn[], first: ReadonlySet<string> | null = null): SoloStock[] {
  const seen = new Set(shown.flatMap(t => t.stocks.map(s => s.code))), out: SoloStock[] = [];
  for (const s of [...(data.solo ?? []), ...data.themes.flatMap(t => t.stocks.map(x => ({ ...x, reason: t.tag })))]) if (!seen.has(s.code)) { seen.add(s.code); out.push(s); }
  const lead = (s: SoloStock) => Number(first?.has(s.code) ?? false);
  return out.sort((a, b) => lead(b) - lead(a) || b.boards - a.boards || (a.first_seal ?? "999999").localeCompare(b.first_seal ?? "999999") || a.code.localeCompare(b.code));
}

// ---------------------------------------------------------------- 综合排名

export const RANK_BOARD_TEXT: Record<RankBoard, string> = { all: "全部", main: "主板", chinext: "创业板", star: "科创板", bse: "北交所" };
export type RankKind = keyof RankLists;
export const RANK_KINDS: { key: RankKind; title: string; unit: string }[] = [
  { key: "gainers", title: "涨幅榜", unit: "涨幅" },
  { key: "losers", title: "跌幅榜", unit: "跌幅" },
  { key: "speed", title: "涨速榜", unit: "涨速" },
  { key: "amount", title: "成交额榜", unit: "成交额" },
];
/** 一行里右边那个主要的数：涨幅 / 跌幅榜是今日涨跌幅，涨速榜是涨速，成交额榜是成交额 */
export function rankValue(kind: RankKind, row: RankRow): { text: string; tone?: "up" | "down" } {
  if (kind === "amount") return { text: yiText(row.amount_yuan) };
  const v = kind === "speed" ? row.speed_pct : row.pct;
  return v == null ? { text: "—" } : { text: `${v > 0 ? "+" : ""}${v.toFixed(2)}%`, tone: toneOf(v) };
}

// ---------------------------------------------------------------- 昨日风向标

/** 角色写成事实，列头已经写了「昨日」，这里不再重复：「最高板 5板」「首封最早 09:25」 */
export function vaneRoleText(s: Pick<VaneStock, "roles" | "label" | "first_seal">): string {
  return s.roles.map(r => (r === "昨日最高板" ? `最高板 ${s.label}` : r === "昨日首封最早" ? `首封最早 ${sealText(s.first_seal)}` : r.replace(/^昨日/, ""))).join(" · ");
}

/**
 * 并了几种写法的题材，鼠标停在家数上看得到各几只：「机器人 4、人形机器人 1」。
 * 一只票写了两种的，两边各算一次：加起来会比家数多（2026-12-28 光纤 5 家，六种写法加起来是 6），这时写明。
 */
export function partsText(t: LineParts & { limit_up: number }): string | undefined {
  if (!t.parts) return undefined;
  const sum = t.parts.reduce((n, p) => n + p.count, 0);
  return t.parts.map(p => `${p.tag} ${p.count}`).join("、") + (sum > t.limit_up ? "（有的票写了两种，各算一次）" : "");
}

// ---------------------------------------------------------------- 章节读数

/** 「题材与排名」一章开头的一句话：涨停家数最多的几个题材；没取到时不写 */
export function boardReadout(view: WatchBoardView | null): { sentence: string; short: string; stats: { label: string; text: string; tone?: "up" | "down" }[] } {
  const t = view?.themes.data;
  if (!t || !t.themes.length) return { sentence: "", short: "", stats: [] };
  const top = t.themes.slice(0, 3);
  return {
    sentence: `${t.date} 涨停 ${t.total_limit_up} 只，按题材归组，最多的是${top.map(c => `${c.tag} ${c.limit_up} 只`).join("、")}。`,
    short: `${top[0]!.tag} ${top[0]!.limit_up}`,
    stats: top.map(c => ({ label: c.tag, text: `${c.limit_up} 只`, tone: "up" as const })),
  };
}
