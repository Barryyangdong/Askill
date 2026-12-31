/**
 * 原有面板（连板天梯、行情池、异动、题材涨停、昨日风向标、综合排名）跟着联动换内容：面板本身不改，这里按同编号选中的个股 / 题材
 * 先把它要画的数据筛一遍或换个先后，再交给原来的面板画；顶上一条写明「跟随联动 N」和怎么跟的，可一键清除。
 * - 选中题材：在题材名单里对上它，取它的成分股，只留成分股（题材涨停、风向标按涨停原因归组，同名的那一栏或含成分股的栏排到最前）。
 * - 选中个股：行情池、竞价、持仓里那一只置顶；异动只看它的；题材涨停、风向标里含它的那一栏排到最前。
 * 信息流、全屏看板里没有联动编号，原样画。
 */
import type { ReactNode } from "react";
import { StockLink } from "@/components/StockLink";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { LiveLadder } from "../LiveLadderPanel";
import { AlertTile, PoolTile } from "../LiveTab";
import { RanksPanel } from "../RanksPanel";
import { ThemeLimitsPanel } from "../ThemeLimitsPanel";
import { VanePanel } from "../VanePanel";
import type { WatchBoard } from "../watchBoardBits";
import type { LineParts, MemberRow, WatchView } from "../watchTypes";
import type { WatchPoll } from "../useWatchPoll";
import { LinkFocusBar, focusRows, useLinkFocus, type LinkFocus } from "./panelBits";
import { useWatchData } from "./WatchData";

/** 盯盘轮询按联动筛一遍：各个池、昨日梯队、异动（异动在选中个股时也只留它的） */
export function focusPoll(v: WatchView, focus: LinkFocus): WatchView {
  if (!focus.active || !focus.codes) return v;
  const f = <T extends { code: string }>(rows: readonly T[]) => focusRows(rows, focus, r => r.code);
  return {
    ...v,
    holdings: f(v.holdings), watchlist: f(v.watchlist),
    ladder: v.ladder ? { ...v.ladder, rows: f(v.ladder.rows) } : null,
    turnover: v.turnover ? { ...v.turnover, rows: f(v.turnover.rows) } : null,
    bigcap: v.bigcap ? { ...v.bigcap, top: f(v.bigcap.top), bottom: f(v.bigcap.bottom) } : null,
    alerts: v.alerts.filter(a => focus.codes!.has(a.code)),
  };
}
const withPoll = (poll: WatchPoll, focus: LinkFocus): WatchPoll => (poll.data && focus.active && focus.codes ? { ...poll, data: focusPoll(poll.data, focus) } : poll);

/** 题材涨停 / 昨日风向标的栏：栏名（或并进这一栏的写法）和选中的题材同名、或栏里有选中的个股 / 成分股，排到最前 */
export function pinColumns<T extends LineParts & { tag: string; stocks: { code: string }[] }>(cols: readonly T[], focus: LinkFocus): T[] {
  if (!focus.active) return [...cols];
  const hit = (c: T) => (focus.kind === "theme" && (c.tag === focus.theme || c.parts?.some(p => p.tag === focus.theme))) || Boolean(focus.codes && c.stocks.some(s => focus.codes!.has(s.code)));
  return [...cols.filter(hit), ...cols.filter(c => !hit(c))];
}
function withBoard(board: WatchBoard, focus: LinkFocus, which: "themes" | "vane"): WatchBoard {
  const view = board.view;
  if (!view || !focus.active) return board;
  if (which === "themes" && view.themes.data) return { ...board, view: { ...view, themes: { ...view.themes, data: { ...view.themes.data, themes: pinColumns(view.themes.data.themes, focus) } } } };
  if (which === "vane" && view.vane.data) return { ...board, view: { ...view, vane: { ...view.vane, data: { ...view.vane.data, themes: pinColumns(view.vane.data.themes, focus) } } } };
  return board;
}

function Follow({ focus, what, pin, children }: { focus: LinkFocus; what: string; pin?: boolean; children: ReactNode }) {
  if (!focus.active) return <>{children}</>;
  return <div className="wp-col"><LinkFocusBar focus={focus} what={what} pin={pin} /><div className="min-h-0 flex-1 overflow-auto">{children}</div></div>;
}

export function LinkedLiveLadder({ v }: { v: WatchView | null }) {
  const focus = useLinkFocus(["theme"]);
  const shown = v && focus.active && focus.codes ? focusPoll(v, focus) : v;
  return <Follow focus={focus} what="连板天梯"><LiveLadder v={shown} /></Follow>;
}
export function LinkedPool({ poll }: { poll: WatchPoll }) {
  const focus = useLinkFocus(["stock", "theme"]);
  return <Follow focus={focus} what="行情池"><PoolTile poll={withPoll(poll, focus)} /></Follow>;
}
export function LinkedAlerts({ poll }: { poll: WatchPoll }) {
  const focus = useLinkFocus(["stock", "theme"]);
  return <Follow focus={focus} what="异动"><AlertTile poll={withPoll(poll, focus)} /></Follow>;
}
export function LinkedThemeLimits({ board }: { board: WatchBoard }) {
  const focus = useLinkFocus(["stock", "theme"]);
  return <Follow focus={focus} what="题材涨停" pin><ThemeLimitsPanel board={withBoard(board, focus, "themes")} picked={focus.theme} first={focus.active ? focus.codes : null} /></Follow>;
}
export function LinkedVane({ board }: { board: WatchBoard }) {
  const focus = useLinkFocus(["stock", "theme"]);
  return <Follow focus={focus} what="昨日风向标" pin><VanePanel board={withBoard(board, focus, "vane")} /></Follow>;
}

/** 选中题材时的综合排名：这个题材的成分股按涨幅、跌幅、成交额各排一榜（涨速只有全市场扫描那份有，这里不排） */
export function memberRanks(members: readonly MemberRow[], n = 10): { gainers: MemberRow[]; losers: MemberRow[]; amount: MemberRow[] } {
  const priced = members.filter(m => m.pct != null);
  return {
    gainers: [...priced].sort((a, b) => b.pct! - a.pct!).slice(0, n),
    losers: [...priced].sort((a, b) => a.pct! - b.pct!).slice(0, n),
    amount: members.filter(m => (m.amount_yuan ?? 0) > 0).sort((a, b) => b.amount_yuan! - a.amount_yuan!).slice(0, n),
  };
}

/** 回放时综合排名只能用帧里的榜（成分股此刻的报价不留帧）：榜里只留成分股 */
export function focusRanks(board: WatchBoard, codes: ReadonlySet<string>): WatchBoard {
  const data = board.view?.ranks.data;
  if (!board.view || !data) return board;
  const keep = <T extends { code: string }>(rows: T[] | null) => (rows ? rows.filter(r => codes.has(r.code)) : rows);
  const boards = Object.fromEntries(Object.entries(data.boards).map(([k, l]) => [k, { gainers: keep(l.gainers)!, losers: keep(l.losers)!, amount: keep(l.amount)!, speed: keep(l.speed) }])) as typeof data.boards;
  return { ...board, view: { ...board.view, ranks: { ...board.view.ranks, data: { ...data, boards } } } };
}

export function LinkedRanks({ board }: { board: WatchBoard }) {
  const focus = useLinkFocus(["theme"]);
  const d = useWatchData();
  if (d.mode !== "live" && focus.active && focus.codes) return <Follow focus={focus} what="综合排名"><RanksPanel board={focusRanks(board, focus.codes)} /></Follow>;
  if (!focus.active || !focus.members) return <Follow focus={focus} what="综合排名"><RanksPanel board={board} /></Follow>;
  const r = memberRanks(focus.members);
  const lists: { key: keyof typeof r; title: string; value: (m: MemberRow) => ReactNode }[] = [
    { key: "gainers", title: "涨幅榜", value: m => <Num value={m.pct} unit="%" signed colorBy="sign" /> },
    { key: "losers", title: "跌幅榜", value: m => <Num value={m.pct} unit="%" signed colorBy="sign" /> },
    { key: "amount", title: "成交额榜", value: m => <Num value={m.amount_yuan} scale="auto" digits={1} /> },
  ];
  return (
    <Follow focus={focus} what="综合排名">
      <Panel title="综合排名" dense meta={<span className="num">「{focus.label}」成分股 {focus.members.length} 只 · 涨速只有全市场扫描那份有，这里不排</span>}>
        <div className="watch-ranks" role="group" aria-label={`综合排名 · ${focus.label}成分股`}>
          {lists.map(l => <section key={l.key} className="watch-rank-list" aria-label={l.title}>
            <header><span className="text-caption font-semibold text-1">{l.title}</span></header>
            {!r[l.key].length ? <p className="px-3 py-2 text-caption text-3">{l.key === "amount" && r.gainers.length ? "还没有成交。" : "成分股还没有报价。"}</p>
              : <ol>{r[l.key].map((m, i) => <li key={m.code}><span className="watch-rank-no num">{i + 1}</span><StockLink code={m.code} name={m.name} className="watch-rank-name" />
                  <span className="watch-rank-value">{l.value(m)}</span><span className="watch-rank-sub num text-3">{m.price == null ? "—" : m.price.toFixed(2)}</span></li>)}</ol>}
          </section>)}
        </div>
      </Panel>
    </Follow>
  );
}

/** 「涨跌分布与量能」顶上一行：上证点位和流通市值最大的几个一级行业（大盘情绪那一块的指数和权重题材），读数来自题材读数的风向标块 */
export function MarketMoodStrip({ vane }: { vane: import("../watchTypes").TodayVaneData | null }) {
  if (!vane) return null;
  const sh = vane.market.indices.find(x => x.symbol.endsWith("000001") || x.name.includes("上证")) ?? null;
  const weights = vane.market.weights.slice(0, 4);
  if (!sh && !weights.length) return null;
  return (
    <div className="wp-tools" role="group" aria-label="指数与权重题材">
      {sh && <span className="text-caption text-3">{sh.name} <span className="num text-1">{sh.price == null ? "—" : sh.price.toFixed(2)}</span> <Num value={sh.pct} unit="%" signed colorBy="sign" /></span>}
      {weights.length > 0 && <span className="min-w-0 truncate text-caption text-3">权重：{weights.map((w, i) => <span key={w.code}>{i ? "、" : ""}{w.name} <Num value={w.pct} unit="%" signed colorBy="sign" /></span>)}</span>}
    </div>
  );
}
