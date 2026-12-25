/**
 * 盯盘第四批面板共用的小件：题材读数还没到时写原因、脚注、口径 ⓘ、联动跟随条、题材名 → 题材读数的对照。
 * 题材读数来自视图 shortline_watch_themes（WatchData 的 themes 一路，实时或回放帧拼出来的），各块都是 BoardBlock：
 * data 为空时 reason 写原因，照着显示，不画成 0。
 */
import { useMemo, type ReactNode } from "react";
import { X } from "lucide-react";
import { DataState } from "@/components/ui/DataState";
import type { LinkKind } from "../todayBoard";
import { boardFoot, hotFirst } from "../watchBoard";
import { BoardTip } from "../watchBoardBits";
import type { BoardBlock, MemberRow, ThemeStat, WatchThemesView } from "../watchTypes";
import { useThemeDetail, type WatchThemes } from "./themesData";
import { useWatchData, useWatchLink } from "./WatchData";
import "./panels.css";

export { BoardTip };

/** 题材读数里的一块还没有数据：整份没取到 → 错误；还在取 → 骨架；取了没有 → 写原因 */
export function ThemesPending({ themes, block, what }: { themes: WatchThemes; block: BoardBlock<unknown> | null | undefined; what: string }) {
  if (!themes.view) return themes.error
    ? <div className="p-3"><DataState error={themes.error} errorTitle={`${what}没取到`} /></div>
    : <div className="p-3"><DataState loading rows={3} source={what} /></div>;
  if (block?.reason) return <p className="p-3 text-body text-3" role="status">{block.reason}</p>;
  if (!block) return <p className="p-3 text-body text-3" role="status">{what}这次没有要（页面没把这一块算进请求）。</p>;
  return themes.view.updating
    ? <div className="p-3"><DataState loading rows={3} source={what} /></div>
    : <p className="p-3 text-body text-3" role="status">{what}这次没取到。</p>;
}

/** 脚注：什么时候取的、多久刷新；回放帧拼出来的写「回放帧」，回填的精简帧另说 */
export function ThemesFoot({ themes, block, every, extra }: { themes: WatchThemes; block: BoardBlock<unknown> | null | undefined; every: number; extra?: ReactNode }) {
  const replay = themes.view?.source === "回放帧";
  const text = replay ? `回放帧 ${themes.view?.clock.slice(0, 5) ?? ""} 的读数` : boardFoot(themes.view, block ?? null, every);
  if (!text && !extra) return null;
  return <p className="watch-board-foot" data-stale={block?.stale ? "true" : undefined} role="status">{text}{extra && <>{text ? " · " : ""}{extra}</>}</p>;
}

/** 回放帧拼出来的读数：面板头上写一句。收盘后回填的帧写「回填，精简」；盘中实时落的帧题材读数也只留了一部分，写「帧里精简」 */
export const LITE_NOTE = "回填，精简";
export const FRAME_LITE_NOTE = "帧里精简";
export function LiteMark({ on }: { on: boolean | undefined }) {
  const d = useWatchData();
  if (!on) return null;
  const rebuilt = d.mode !== "replay" || Boolean(d.frame?.rebuilt);
  return <span className="wp-lite" title={rebuilt ? "收盘后回填的精简帧：只有部分读数，缺的列写「—」" : "盘中每分钟落的帧：题材读数只留了一部分（全部一级、最热的几十个二级），缺的列写「—」"}>{rebuilt ? LITE_NOTE : FRAME_LITE_NOTE}</span>;
}

// ---------------------------------------------------------------- 题材名 ⇄ 题材读数

/** 没选题材时先看哪个：二级题材里最热的在前（见 hotFirst） */
export const hottestThemes = (view: Pick<WatchThemesView, "themes"> | null | undefined): ThemeStat[] => hotFirst(view?.themes?.data?.level2 ?? []);

/**
 * 联动里的题材是一个名字（题材涨停、昨日风向标里的是涨停原因，题材全景里的是板块名）。
 * 在题材名单里找同名的：先二级、再一级；找不到再去掉「概念」「Ⅱ」这类尾巴比一次。还找不到返回 null（两套归类不是同一份名单）。
 */
export function findTheme(view: Pick<WatchThemesView, "themes"> | null | undefined, name: string | null | undefined): ThemeStat | null {
  const data = view?.themes?.data;
  if (!data || !name) return null;
  const all = [...data.level2, ...data.level1];
  const exact = all.find(t => t.name === name);
  if (exact) return exact;
  const norm = (s: string) => s.replace(/[ⅡⅢ]|概念股?|板块|行业$/g, "").trim();
  const want = norm(name);
  return want ? all.find(t => norm(t.name) === want) ?? null : null;
}
export const NOT_IN_UNIVERSE = (name: string) => `「${name}」不在题材名单里（涨停原因的归类和板块名单不是同一套），在全部题材、自选题材或题材资金流向里点一个题材试试`;

// ---------------------------------------------------------------- 联动跟随

export interface LinkFocus {
  /** 跟着联动换了内容 */
  active: boolean;
  kind: LinkKind | null;
  /** 条上写的「只看 X」 */
  label: string;
  stock: { code: string; name: string } | null;
  theme: string | null;
  /** 选中题材时：题材读数里对上的那个；对不上是 null */
  stat: ThemeStat | null;
  /** 选中题材时：它的成分股（取到之前是 null） */
  members: MemberRow[] | null;
  /** 成分股的代码（选中个股时就是那一只） */
  codes: Set<string> | null;
  pending: boolean;
  /** 跟不了的原因（题材不在名单里、成分股没取到） */
  reason: string | null;
  clear: () => void;
}

/**
 * 面板跟着同编号的联动换内容：kinds = 这个面板跟什么换（注册表 consumes）。
 * 最近选的是个股 → codes 就是那一只；是题材 → 在题材名单里对上，取它的成分股。没有联动编号（信息流、全屏看板）时不跟。
 */
export function useLinkFocus(kinds: readonly LinkKind[]): LinkFocus {
  const link = useWatchLink();
  const d = useWatchData();
  const sel = link.selection;
  const kind: LinkKind | null = !link.group && !link.deck ? null
    : sel.last === "stock" && sel.stock && kinds.includes("stock") ? "stock"
    : sel.last === "theme" && sel.theme && kinds.includes("theme") ? "theme"
    : sel.theme && kinds.includes("theme") && !kinds.includes("stock") ? "theme"
    : sel.stock && kinds.includes("stock") && !kinds.includes("theme") ? "stock" : null;
  const stat = kind === "theme" ? findTheme(d.themes.view, sel.theme) : null;
  const detail = useThemeDetail(stat?.code ?? null, kind === "theme" && Boolean(stat), d.mode === "live", d.replay);
  const members = useMemo(() => (detail.data?.members ? [...detail.data.members.ranked, ...detail.data.members.others] : null), [detail.data]);
  const codes = useMemo(() => (kind === "stock" && sel.stock ? new Set([sel.stock.code]) : members ? new Set(members.map(m => m.code)) : null), [kind, sel.stock, members]);
  const clear = () => (kind === "stock" ? link.pickStock(null) : link.pickTheme(null));
  if (!kind) return { active: false, kind: null, label: "", stock: null, theme: null, stat: null, members: null, codes: null, pending: false, reason: null, clear };
  const reason = kind === "theme" && !stat ? (d.themes.view ? NOT_IN_UNIVERSE(sel.theme!) : "题材名单还没取到")
    : kind === "theme" && detail.error ? `「${sel.theme}」的成分股没取到：${detail.error}`
    : kind === "theme" && detail.data && !detail.data.members ? `「${sel.theme}」的成分股没取到：${detail.data.members_reason ?? "原因不明"}` : null;
  return {
    active: true, kind, label: kind === "stock" ? sel.stock!.name : sel.theme!, stock: kind === "stock" ? sel.stock : null, theme: kind === "theme" ? sel.theme : null,
    stat, members, codes, pending: kind === "theme" && Boolean(stat) && detail.loading, reason, clear,
  };
}

/** 面板顶上一条：「跟随联动 N · 只看 X」+ 跟不了的原因 + 清除 */
export function LinkFocusBar({ focus, what, pin }: { focus: LinkFocus; what: string; pin?: boolean }) {
  const link = useWatchLink();
  if (!focus.active) return null;
  return (
    <div className="wp-follow" role="status">
      <span className="wp-follow-tag num">{link.deck ? "本页" : "联动 " + link.group}</span>
      <span className="min-w-0 truncate">{pin ? `${what}里含「${focus.label}」${focus.kind === "theme" ? "成分股" : ""}的栏排到最前` : focus.kind === "stock" ? `${what}里「${focus.label}」置顶` : `只看「${focus.label}」的成分股`}
        {focus.pending && "（成分股在取）"}{focus.reason && <span className="text-warn"> · {focus.reason}</span>}</span>
      <button type="button" className="wp-follow-x" onClick={focus.clear} aria-label={link.deck ? "清除当前选择" : `清除联动 ${link.group} 选中的${focus.label}`} title="清除这个编号的选中"><X size={12} aria-hidden="true" /></button>
    </div>
  );
}

/** 按联动筛行：选中题材 → 只留成分股（成分股还没到、或对不上时不筛）；选中个股 → 那一只置顶 */
export function focusRows<T>(rows: readonly T[], focus: LinkFocus, code: (r: T) => string): T[] {
  if (!focus.active || !focus.codes) return [...rows];
  if (focus.kind === "theme") return rows.filter(r => focus.codes!.has(code(r)));
  const hit = rows.filter(r => focus.codes!.has(code(r)));
  return [...hit, ...rows.filter(r => !focus.codes!.has(code(r)))];
}
