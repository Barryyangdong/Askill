/**
 * 个股短线档案：近 20 个交易日这只的涨停、所属题材的位置、龙虎榜、异动。
 * 数据是后端视图 stock_shortline（只有公开盘面，不含持仓）；个股页和个股抽屉用同一份。
 * 每块都能点回来源页面：题材 → 题材页，龙虎榜 → 盘面复盘那天。
 */
import { isImeComposing } from "../../../core/lib/hotkeys";
import { useState, type CSSProperties, type ReactNode } from "react";
import "./dossier.css";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { DossierDay, StockDossier } from "../../../../../orchestrator/src/finance/contract/stock.ts";
import { DataState } from "@/components/ui/DataState";
import { formatNum } from "@/components/ui/numFormat";
import { dossierQuery } from "@/lib/stockQueries";
import { nextPoll } from "@/lib/stockCharts";
import { dossierChips } from "@/lib/stockPage";
import { cn } from "@/lib/utils";

/** 只有 A 股有短线档案 */
export const hasDossier = (symbol: string) => /^\d{6}$/.test(symbol);

export function useStockDossier(symbol: string, date?: string) {
  // 统一查询层（lib/stockQueries.ts）：抽屉、个股页同一份，记住上一次，下次打开先摆出来；
  // 服务端用了几分钟前的今天读数（stale）时一两秒后再要一次
  return useQuery({ ...dossierQuery.options({ symbol, date }), enabled: hasDossier(symbol), retry: 1,
    refetchInterval: (q: { state: { data?: { stale?: boolean } } }) => nextPoll(q.state.data, false) });
}

const sealText = (d: DossierDay) => [d.first_seal && `首封 ${d.first_seal.slice(0, 5)}`, d.broken_times != null && `开板 ${d.broken_times} 次`].filter(Boolean).join("，");
const money = (v: number | null) => formatNum(v, { scale: "auto", digits: 2 });
const signedMoney = (v: number | null) => (v == null ? "—" : `${v > 0 ? "+" : ""}${formatNum(v, { scale: "auto", digits: 2 })}`);
const tone = (v: number | null) => (v == null || v === 0 ? "text-2" : v > 0 ? "text-up" : "text-down");

export function DossierChips({ d, onInspect }: { d: StockDossier | null | undefined; onInspect?: () => void }) {
  const chips = dossierChips(d);
  if (!chips.length || !d) return null;
  const missing = d.days.filter(x => x.missing).length;
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="短线标签">
      {chips.map((c, i) => {
        const cls = cn("inline-flex h-5 items-center rounded-xs px-1.5 text-micro", c.tone === "up" ? "bg-up/10 text-up" : "bg-layer text-2");
        if (c.to) return <Link key={c.text} to={c.to} className={cn(cls, "hover:text-1")}>{c.text}</Link>;
        const label = i === 0 && missing && d.limit_up_count === 0 ? (missing === d.days.length ? "涨停记录缺失" : "可用日期未见涨停") : c.text;
        return onInspect ? <button key={c.text} type="button" title="查看短线档案" onClick={onInspect} className={cn(cls, "hover:ring-1 hover:ring-accent")}>{label}</button> : <span key={c.text} className={cls}>{label}</span>;
      })}
      {missing > 0 && <span className="text-micro text-warn">{missing} 日涨停池缺数</span>}
      {d.stale && <span role="status" className="text-micro text-3">档案更新中</span>}
    </div>
  );
}

/** 选择交易日只改变本地档案摘要，点击「复盘」才切换页面。 */
export function DayStrip({ d }: { d: StockDossier }) {
  const [date, setDate] = useState<string | null>(null);
  const day = d.days.find(x => x.date === date) ?? d.days.at(-1);
  if (!day) return <p className="text-caption text-3">暂无逐日涨停记录。</p>;
  const marker = (x: DossierDay) => x.missing ? "涨停池没取到" : x.limit_up ? x.label ?? "涨停" : "未涨停";
  const boards = new Set(d.dragon.map(x => x.date));
  const alerts = d.alerts.filter(a => a.date === day.date);
  return (
    <div className="dossier-events space-y-1.5">
      <ol aria-label={`近 ${d.window.length} 个交易日涨停`} className="grid gap-0.5" style={{ "--event-days": d.days.length } as CSSProperties}>
        {d.days.map((x,i) => {
          const label = [x.date, marker(x), boards.has(x.date) && "龙虎榜", x.reason].filter(Boolean).join(" · ");
          return (
            <li key={x.date}>
              <button type="button" title={label} aria-label={label} aria-pressed={day.date === x.date}
                tabIndex={day.date === x.date ? 0 : -1}
                onClick={() => setDate(x.date)}
                onKeyDown={e => {
                  if (isImeComposing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
                  const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? d.days.length - 1 : null;
                  if (next === null) return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (!d.days[next]) return;
                  setDate(d.days[next]!.date);
                  e.currentTarget.closest("ol")?.querySelectorAll("button")[next]?.focus();
                }}
                className={cn("num relative flex h-8 w-full items-center justify-center rounded-xs text-micro hover:ring-1 hover:ring-accent aria-pressed:ring-1 aria-pressed:ring-accent",
                  x.missing ? "border border-dashed border-line-strong text-3" : x.limit_up ? "bg-up text-white" : "bg-layer text-3")}>
                {x.missing ? "·" : x.limit_up ? x.boards ?? "停" : ""}
                {boards.has(x.date) && <i aria-hidden="true" className="absolute bottom-1 h-1 w-1 rounded-full bg-current" />}
              </button>
            </li>
          );
        })}
      </ol>
      <p className="flex flex-wrap items-center justify-between gap-x-2 text-micro text-3">
        <span className="num">{d.window[0]?.slice(5)}</span><span className="event-legend">数字为连板数 · 圆点为龙虎榜 · 虚线为缺数</span><span className="num">{d.date.slice(5)}</span>
      </p>
      <div className="flex flex-wrap items-center gap-x-2 rounded-md bg-layer/60 px-2 py-1.5 text-caption text-2" aria-live="polite">
        <Link to={`/shortline?date=${day.date}`} className="num text-accent hover:underline">{day.date.slice(5)} 复盘 ↗</Link>
        <span className={day.missing ? "text-warn" : day.limit_up ? "text-up" : undefined}>{day.missing ? day.missing : marker(day)}</span>
        {!day.missing && day.limit_up && <span className="num">{sealText(day)}</span>}
        {boards.has(day.date) && <span>龙虎榜</span>}
        {alerts.length > 0 && <span>异动 {alerts.length} 条</span>}
        {day.reason && <span className="basis-full text-micro text-2">{day.reason}</span>}
      </div>
    </div>
  );
}

function Loading({ q, children }: { q: ReturnType<typeof useStockDossier>; children: (d: StockDossier) => ReactNode }) {
  if (q.data) return <>{children(q.data)}</>;
  return <DataState loading={q.isPending} error={q.isError ? q.error : null} errorTitle="短线档案没取到" onRetry={() => void q.refetch()} skeleton="text" rows={3} source="涨停池、题材树、龙虎榜" />;
}

/** 摘要：一句话 + 二十格 + 最近涨停 + 题材 + 最近龙虎榜。走势栏右侧和个股抽屉用 */
export function DossierSummary({ symbol, date, onOpen }: { symbol: string; date?: string; onOpen?: () => void }) {
  const q = useStockDossier(symbol, date);
  if (!hasDossier(symbol)) return <p className="p-3 text-caption text-3">短线档案只有 A 股有。</p>;
  return (
    <div className="space-y-2 p-3 text-caption">
      <Loading q={q}>{(d) => (
        <>
          <p className="text-body leading-relaxed text-1">{d.sentence}</p>
          <DayStrip key={d.symbol + d.date} d={d} />
          {d.themes.length > 0 && (d.theme_date ?? d.date) !== d.date && <p className="text-micro text-3">{d.date.slice(5)} 的题材树里已经没有它的题材，下面是 {d.theme_date?.slice(5)} 那天的位置</p>}
          {d.themes.length > 0 && <ul className="divide-y divide-line">{d.themes.slice(0, 3).map((t) => (
            <li key={t.tag}><Link to={`/shortline/themes?theme=${encodeURIComponent(t.tag)}&date=${d.theme_date ?? d.date}`} className="flex h-8 items-center justify-between gap-2 hover:text-1">
              <span className="min-w-0 truncate text-1">{t.tag}{t.member && <span className="ml-1 text-up">{t.member.label}</span>}</span>
              <span className="shrink-0 text-2">涨停 <span className="num">{t.limit_up}</span> · 第 <span className="num">{t.rank}</span>/<span className="num">{t.of}</span>{t.is_top ? " · 最高板" : ""}</span>
            </Link></li>
          ))}</ul>}
          {d.dragon[0] && <p className="text-2">{d.dragon[0].date.slice(5)} 龙虎榜{d.dragon[0].hot.length ? `：${d.dragon[0].hot.slice(0, 2).map((s) => `${s.name} ${signedMoney(s.net)}`).join("，")}` : `，游资净额 ${signedMoney(d.dragon[0].hot_net)}`}</p>}
          {onOpen && <button type="button" onClick={onOpen} className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">完整档案 →</button>}
        </>
      )}</Loading>
    </div>
  );
}

function Block({ title, meta, children }: { title: string; meta?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="panel min-w-0">
      <h2 className="sp-panel-head">{title}{meta && <span className="ml-auto text-caption font-normal text-3">{meta}</span>}</h2>
      <div className="p-3">{children}</div>
    </section>
  );
}

/** 「短线档案」栏目：逐日涨停明细、题材位置、龙虎榜席位、缺了什么 */
export function DossierTab({ symbol, date }: { symbol: string; date?: string }) {
  const q = useStockDossier(symbol, date);
  if (!hasDossier(symbol)) return <p className="panel p-3 text-body text-3">短线档案只有 A 股有：港股、美股没有涨停池和龙虎榜。</p>;
  return (
    <Loading q={q}>{(d) => {
      const ups = [...d.days].reverse().filter((x) => x.limit_up || x.missing);
      return (
        <div className="sp-stack">
          <section aria-label="一句话" className="panel space-y-2 p-3">
            <p className="text-body leading-relaxed text-1">{d.sentence}</p>
            <DayStrip key={d.symbol + d.date} d={d} />
          </section>

          <Block title="涨停记录" meta={`近 ${d.window.length} 个交易日 · 东财涨停池、同花顺涨停原因`}>
            {!ups.length ? <p className="text-caption text-3">这段时间没有涨停。</p> : (
              <div className="overflow-x-auto"><table className="w-full text-caption">
                <thead className="text-micro text-3"><tr>
                  <th className="py-1 pr-3 text-left font-normal">日期</th><th className="py-1 pr-3 text-left font-normal">板</th>
                  <th className="py-1 pr-3 text-left font-normal">首封 / 末封</th><th className="py-1 pr-3 text-right font-normal">开板</th>
                  <th className="py-1 pr-3 text-right font-normal">封单</th><th className="py-1 text-left font-normal">原因</th>
                </tr></thead>
                <tbody>{ups.map((x) => (
                  <tr key={x.date} className="border-t border-line align-top">
                    <td className="num py-1.5 pr-3 text-2"><Link to={`/shortline?date=${x.date}`} className="hover:text-1">{x.date.slice(5)}</Link></td>
                    {x.missing ? <td colSpan={5} className="py-1.5 text-3">涨停池没取到</td> : <>
                      <td className="py-1.5 pr-3 text-up">{x.label ?? `${x.boards ?? ""}板`}</td>
                      <td className="num py-1.5 pr-3 text-1">{x.first_seal?.slice(0, 5) ?? "—"} / {x.last_seal?.slice(0, 5) ?? "—"}</td>
                      <td className="num py-1.5 pr-3 text-right text-2">{x.broken_times ?? "—"}</td>
                      <td className="num py-1.5 pr-3 text-right text-2">{money(x.seal_fund)}</td>
                      <td className="py-1.5 text-2">{x.reason ?? "—"}</td>
                    </>}
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </Block>

          <Block title="所属题材的位置" meta={`${d.theme_date ?? d.date} 题材事件树`}>
            {(d.theme_date ?? d.date) !== d.date && d.themes.length > 0 && <p className="mb-1 text-caption text-3">{d.date} 的题材树里已经没有它的题材，下面是它最近一次涨停（{d.theme_date}）那天的位置。</p>}
            {!d.themes.length ? <p className="text-caption text-3">{d.last_limit_up ? `它最近涨停的原因在 ${d.date} 的题材树里没有对应题材，它涨停那天的题材树里也没找到。` : `可用日期未见涨停，${d.date} 的题材树里也没有它。`}</p> : (
              <ul className="divide-y divide-line">{d.themes.map((t) => (
                <li key={t.tag}><Link to={`/shortline/themes?theme=${encodeURIComponent(t.tag)}&date=${d.theme_date ?? d.date}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 py-1.5 text-caption hover:text-1">
                  <span className="min-w-0 text-1">{t.tag}{t.member ? <span className="ml-1.5 text-up">它 {t.member.label}</span> : <span className="ml-1.5 text-3">它当天没涨停</span>}{t.is_top && <span className="ml-1.5 text-up">题材最高板</span>}</span>
                  <span className="text-2">涨停 <span className="num">{t.limit_up}</span> · 第 <span className="num">{t.rank}</span>/<span className="num">{t.of}</span> · 最高 <span className="num">{t.highest}</span> 板{t.state ? ` · ${t.state}` : ""}</span>
                </Link></li>
              ))}</ul>
            )}
          </Block>

          <Block title="龙虎榜" meta="东方财富公开披露 · 游资按营业部全称匹配">
            {!d.dragon.length ? <p className="text-caption text-3">近 {d.window.length} 个交易日没上龙虎榜（或那几天的披露没核验到，见下方缺口）。</p> : (
              <ul className="space-y-3">{d.dragon.map((x) => (
                <li key={`${x.date}-${x.span}`} className="text-caption">
                  <p className="flex flex-wrap items-baseline gap-x-3">
                    <Link to={`/shortline?date=${x.date}`} className="num text-1 hover:underline">{x.date}</Link>
                    <span className="text-2">{x.board}{x.span && x.span > 1 ? `（${x.span} 日累计）` : ""}</span>
                    <span className="text-2">合计 <span className={cn("num", tone(x.total_net))}>{signedMoney(x.total_net)}</span></span>
                    <span className="text-2">游资 <span className={cn("num", tone(x.hot_net))}>{signedMoney(x.hot_net)}</span></span>
                    <span className="text-2">机构 <span className={cn("num", tone(x.institution_net))}>{signedMoney(x.institution_net)}</span></span>
                  </p>
                  {x.hot.length > 0 && <ul className="mt-1 divide-y divide-line">{x.hot.map((s) => (
                    <li key={`${s.name}-${s.seat}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-1">
                      <span className="min-w-0"><span className="text-1">{s.name}</span><span className="ml-1.5 text-3">{s.seat}</span></span>
                      <span className={cn("num", tone(s.net))}>{signedMoney(s.net)}</span>
                    </li>
                  ))}</ul>}
                </li>
              ))}</ul>
            )}
          </Block>

          {d.gaps.length > 0 && <section aria-label="缺口" className="text-micro text-3">{d.gaps.map((g) => <p key={g}>{g}</p>)}</section>}
          <p className="text-micro text-3">全部由程序按东财涨停池、同花顺涨停原因、题材事件树、龙虎榜公开披露串起来，只写已经发生的事；涨停原因是源站编辑归因，不是公司确认。</p>
        </div>
      );
    }}</Loading>
  );
}
