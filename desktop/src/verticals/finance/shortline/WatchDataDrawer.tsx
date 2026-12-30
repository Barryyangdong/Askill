/**
 * 盯盘的「数据」抽屉：这一轮取数的缺口、各块数据此刻用的源和各源的成败、语音播报的设置、各行情池的报价覆盖、今天的时点快照（能手动补存一张）、口径和来源。
 * 原来这些散在状态行的弹层、行情池标题后面的一长串覆盖数字、和单独的「竞价与盘中」页里；
 * 后台监测和全市场行情覆盖在顶栏的数据状态灯里，这里不再重复。
 * 抽屉关着也不影响轮询；Esc 关闭。
 */
import { useEffect, type ReactNode } from "react";
import { Camera, X } from "lucide-react";
import { DataState } from "@/components/ui/DataState";
import { cn } from "@/lib/utils";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { PathTable, SlotStrip, type IntradayState } from "./IntradayTab";
import { quoteCoverage } from "./quoteCoverage";
import { VoiceSettingsBlock } from "./VoiceSettings";
import type { DataSourceRow, SourceStatusRow, WatchRow, WatchView } from "./watchTypes";

export interface CaptureControl { capture: () => void; capturing: boolean; captureMsg: string | null }

function Block({ title, meta, children }: { title: string; meta?: ReactNode; children: ReactNode }) {
  return <section className="today-drawer-block">
    <h3 className="flex items-baseline gap-2 text-body font-semibold text-1">{title}{meta && <span className="text-caption font-normal text-3">{meta}</span>}</h3>
    <div className="mt-2">{children}</div>
  </section>;
}

/** 各行情池的报价覆盖：一分钟内 / 较早 / 缺价 / 时间未知 */
export function coverageRows(v: WatchView, now: number) {
  const pools: [string, WatchRow[]][] = [
    ["自选", v.watchlist], ["持仓", v.holdings], ["昨日梯队", v.ladder?.rows ?? []],
    ["大票", [...(v.bigcap?.top ?? []), ...(v.bigcap?.bottom ?? [])]], ["昨日成交额前十", v.turnover?.rows ?? []],
  ];
  return pools.filter(([, rows]) => rows.length).map(([label, rows]) => ({ label, ...quoteCoverage(rows, now) }));
}

export interface SourcesInfo { rows?: DataSourceRow[]; status?: SourceStatusRow[] }

/** 每块数据此刻用的源，和各源各接口最近一次的成败（失败的在前） */
export function SourcesBlock({ s }: { s: SourcesInfo | null | undefined }) {
  if (!s) return <DataState loading rows={2} />;
  const rows = s.rows ?? [], status = [...(s.status ?? [])].sort((a, b) => Number(a.ok) - Number(b.ok));
  if (!rows.length && !status.length) return <p className="text-body text-2">后端还没有给出数据来源（旧版本后端没有这一项）。</p>;
  return <div className="space-y-3">
    {rows.length > 0 && <table className="data-table w-full text-left text-caption">
      <thead className="text-micro text-3"><tr>{["数据", "此刻用的源", "口径与说明"].map(h => <th key={h} className="px-2 py-1 font-medium first:pl-0">{h}</th>)}</tr></thead>
      <tbody>{rows.map(r => <tr key={r.block} className="border-t border-line align-top">
        <td className="py-1 pr-2 whitespace-nowrap text-1">{r.block}</td>
        <td className="px-2 py-1 text-1">{r.source}</td>
        <td className="px-2 py-1 text-3">{[r.basis, r.note].filter(Boolean).join("；") || "—"}</td>
      </tr>)}</tbody>
    </table>}
    {status.length > 0 && <div>
      <p className="text-caption text-3">各源最近一次（失败的源先歇 1 分钟再试，还不行歇 5 分钟，歇着的时候直接用下一个）：</p>
      <ul className="mt-1 space-y-1">{status.map(x => <li key={`${x.source}-${x.iface}`} className={cn("text-caption", x.ok ? "text-2" : "text-warn")}>{x.text}</li>)}</ul>
    </div>}
  </div>;
}

export function WatchDataDrawer({ open, onClose, v, intraday, capture, sources }: {
  open: boolean; onClose: () => void; v: WatchView | null; intraday: IntradayState; capture?: CaptureControl;
  /** 题材读数视图里的数据来源；不给就不画这一块（回看过去的日子） */
  sources?: SourcesInfo | null;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !isImeComposing(e)) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  const r = intraday.state === "done" ? intraday.r : null;
  const closed = r?.trading_day === false;
  const saved = r?.slots.filter(s => s.state === "saved").length ?? 0;
  return <>
    <div className="today-drawer-scrim" hidden={!open} onClick={onClose} />
    <aside className="today-drawer" hidden={!open} role="dialog" aria-modal={open ? "true" : undefined} aria-label="数据与口径">
      <div className="today-drawer-head">
        <h2>数据与口径</h2>
        {v && <span className="num text-caption text-3">北京时间 {v.clock}</span>}
        <button type="button" onClick={onClose} aria-label="关闭" className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded text-2 hover:bg-layer hover:text-1"><X size={15} /></button>
      </div>
      <div className="today-drawer-body">
        <Block title="这一轮的提示" meta={v ? `${v.notes.length} 条` : undefined}>
          {!v ? <DataState loading rows={2} />
            : v.notes.length ? <ul className="space-y-1">{v.notes.map(n => <li key={n} className="text-body text-warn">{n}</li>)}</ul>
            : <p className="text-body text-2">这一轮取数没有缺口。</p>}
        </Block>

        {sources !== undefined && <Block title="数据来源" meta="哪个源能取到用哪个，用的哪个写在这里">
          <SourcesBlock s={sources} />
        </Block>}

        <Block title="语音播报" meta="新到的异动念出来；设置记在本机">
          <VoiceSettingsBlock windowMin={v?.rules.window_min} />
        </Block>

        {v && <Block title="报价覆盖" meta="按行情时间算,一分钟内算新">
          <table className="data-table num w-full text-left text-caption">
            <thead className="text-micro text-3"><tr>{["名单", "只数", "一分钟内", "较早", "缺价", "时间未知"].map(h => <th key={h} className="px-2 py-1 font-medium first:pl-0">{h}</th>)}</tr></thead>
            <tbody>{coverageRows(v, Date.now()).map(c => <tr key={c.label} className="border-t border-line">
              <td className="py-1 pr-2 text-1">{c.label}</td><td className="px-2 py-1">{c.total}</td><td className="px-2 py-1">{c.fresh}</td>
              <td className={cn("px-2 py-1", c.old && "text-warn")}>{c.old}</td><td className={cn("px-2 py-1", c.missing && "text-warn")}>{c.missing}</td><td className="px-2 py-1">{c.unknown}</td>
            </tr>)}</tbody>
          </table>
        </Block>}

        <Block title="今天的时点快照" meta={r ? (closed ? "休市,不存" : `已存 ${saved}/${r.slots.length}`) : undefined}>
          {intraday.state === "loading" ? <DataState loading rows={2} />
            : intraday.state === "failed" ? <DataState error={intraday.why} errorTitle="时点快照没读到" />
            : <div className="space-y-3">
                <p className="text-caption text-3">后台在每个时点的窗口里自动存一张(程序开着就行),过了时点补不回来。情绪路径和验证条件的盘中读数都用这几张。</p>
                <SlotStrip slots={intraday.r.slots} />
                {capture && intraday.r.today && !closed && <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={capture.capture} disabled={capture.capturing} title="在时点窗口里立刻存一张(窗口外会告诉你哪几个时间能存)"
                    className="inline-flex h-7 items-center gap-1.5 rounded border border-line-strong px-2.5 text-caption text-1 hover:bg-layer disabled:opacity-50">
                    <Camera className={cn("h-3.5 w-3.5", capture.capturing && "animate-pulse")} strokeWidth={1.75} /> 现在存一张
                  </button>
                  {capture.captureMsg && <span role="status" className="text-caption text-2">{capture.captureMsg}</span>}
                </div>}
                <PathTable slots={intraday.r.slots} closed={closed} day={intraday.r.today ? null : intraday.r.date} />
              </div>}
        </Block>

        {v && <Block title="口径">
          <ul className="space-y-1.5 text-caption text-2">
            <li>刷新:连续竞价时每 3 秒,集合竞价和午休每 15 秒,其余时段每 60 秒;页面切到后台就停,切回来立刻取。</li>
            <li>异动:{v.rules.window_min} 分钟内涨跌 ≥{v.rules.surge_pct}% 记急拉 / 急跌,碰到 / 离开涨停价记封板 / 开板,同一只同一类 {v.rules.cooldown_min} 分钟内不重复。客观行情事件,不是推荐也不是预测。</li>
            <li>昨日梯队:上一交易日收盘封住的涨停股;「行业」是东财行业,不是题材。</li>
            <li>实际时效以每只股票的行情时间为准;标「非今日」的是上一交易日的读数。</li>
            <li>来源:{v.source}</li>
            <li className="text-3">后台监测和全市场行情覆盖在页面顶栏的数据状态灯里。</li>
          </ul>
        </Block>}
      </div>
    </aside>
  </>;
}
