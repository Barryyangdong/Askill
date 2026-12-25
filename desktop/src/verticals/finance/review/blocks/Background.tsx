import { useEffect, useMemo } from "react";
import type { PageResult } from "@/lib/backend";
import type { GlobalIndex } from "@/lib/api";
import { aboveMa, blockOf, yiText, type Margin, type Trend, type Valuation } from "@/lib/marketReview";
import { DataState } from "@/components/ui/DataState";
import { ReviewPlot, wash } from "@/components/ReviewPlot";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { usePalette } from "@/components/ui/chartPalette";
import { cn } from "@/lib/utils";
import { BlockHead, Pending, Stat, fmt, pctColor, pctText, signedYi } from "./common";
import { beijingText, beijingToday } from "../../../../core/lib/beijingTime.ts";

/** 指数站上均线的个数「3/4」 */
export function aboveCount(idx: Trend["indices"], key: "ma20" | "ma60" | "ma250"): string {
  const known = idx.map((i) => aboveMa(i.close, i[key])).filter((x): x is boolean => x !== null);
  return known.length ? `${known.filter(Boolean).length}/${known.length}` : "—";
}

/** 市场背景：指数中长期位置、成交额趋势、两融、股债收益率 */
export type BackgroundPart = "trend" | "amount" | "margin" | "valuation";

/** only：只画其中一块（看板格里四块各占一格）；不给 = 信息流里的整组 */
export function BackgroundCharts({ page, trend: T, margin: M, valuation: V, done, indicatorsDone, only }: {
  page: PageResult | null; trend: Trend | null; margin: Margin | null; valuation: Valuation | null; done: boolean; indicatorsDone: boolean;
  only?: BackgroundPart;
}) {
  const show = (part: BackgroundPart) => !only || only === part;
  const palette = usePalette();
  const idx = T?.indices ?? [];
  const reviewDay = page?.context.review_date ?? null;
  /** 数据日早于复盘日时写成 MM-DD；同一天为空串 */
  const behind = (date: string | null | undefined) => (reviewDay && date && date < reviewDay ? date.slice(5) : "");
  const amountLag = behind(T?.amountDate), marginLag = behind(M?.date), valuationLag = behind(V?.date ?? V?.y10Date);
  const amountOption = useMemo(() => T && T.amounts.length ? {
    grid: { left: 4, right: 4, top: 15, bottom: 3, containLabel:true },
    tooltip: { trigger: "axis", valueFormatter: (v: unknown) => `${fmt(Number(v), 0)} 亿` },
    xAxis: { type: "category", data: T.amounts.map((a) => a.date.slice(5)) },
    yAxis: { type: "value", position: "right", splitNumber: 3, axisLabel: { fontSize:11, formatter: (v: number) => `${fmt(v, 0)}` } },
    series: [{
      // 盘中没收完的那根用琥珀色,和收完的日子区分开
      type: "bar", name: "两市成交额", barMaxWidth: 14, itemStyle: { color: wash(palette.primary,.94), borderRadius:[2,2,0,0] },
      data: T.amounts.map((a, i) => (T.partial && i === T.amounts.length - 1 ? { value: Math.round(a.total / 1e8), itemStyle: { color: palette.benchmark } } : Math.round(a.total / 1e8))),
      markLine: {
        symbol: "none", lineStyle: { type: "dashed" },
        data: [
          ...(T.ma20 ? [{ yAxis: Math.round(T.ma20 / 1e8), name: "20 日均", lineStyle: { color: palette.benchmark }, label: { show:false } }] : []),
          ...(T.ma60 ? [{ yAxis: Math.round(T.ma60 / 1e8), name: "60 日均", lineStyle: { color: palette.axis }, label: { show:false } }] : []),
        ],
      },
    }],
  } : null, [T, palette]);
  const marginOption = useMemo(() => M && M.series.length ? {
    grid: { left: 4, right: 4, top: 15, bottom: 3, containLabel:true },
    tooltip: { trigger: "axis", valueFormatter: (v: unknown) => `${fmt(Number(v), 0)} 亿` },
    xAxis: { type: "category", data: M.series.map((x) => x.date.slice(5)) },
    yAxis: { type: "value", scale: true, position: "right", splitNumber: 3, axisLabel: { fontSize:11, formatter: (v: number) => `${fmt(v, 0)}` } },
    series: [{ type: "line", name: "两融余额", showSymbol: false, data: M.series.map((x) => (x.balance === null ? null : Math.round(x.balance / 1e8))), lineStyle: { color: palette.primary, width: 1.7 }, areaStyle: { color:wash(palette.primary), origin:"start" }, itemStyle: { color: palette.primary } }],
  } : null, [M, palette]);

  const amountPanel = show("amount") && (
      <Panel>
        <BlockHead title="沪深两市成交额趋势（亿元）" page={page} id="trend" date={T?.amountDate ?? null}
          extra={T?.partial && <span className="text-caption text-warn">盘中累计 · 琥珀柱</span>} />
        {!amountOption || !T ? <Pending page={page} id="trend" done={done} skeleton="chart" /> : <><ReviewPlot option={amountOption} label="两市成交额" height={122} dates={T.amounts.map(d=>d.date)}
          read={i=><span>成交 <b>{yiText(T.amounts[i]!.total)}</b>{T.partial && i===T.amounts.length-1 && " · 盘中"}</span>} />
          <div className="metric-strip rv-macro">
            <Stat k={T.partial ? "盘中累计" : amountLag ? `${amountLag} 成交` : "最新成交"} v={yiText(T.lastAmount)} />
            <Stat k={amountLag ? `20 日均（截至 ${amountLag}）` : "20 日均"} v={<span className="text-warn">{yiText(T.ma20)}</span>} />
            <Stat k={amountLag ? `60 日均（截至 ${amountLag}）` : "60 日均"} v={yiText(T.ma60)} />
          </div>
        </>}
      </Panel>
  );
  const marginPanel = show("margin") && (
      <Panel>
        <BlockHead title="两融余额（亿元）" page={page} id="margin" date={M?.date ?? null}
          note={marginLag ? `两融 T+1 公布，这里是 ${marginLag} 的` : undefined} />
        {!marginOption || !M ? <Pending page={page} id="margin" done={indicatorsDone} skeleton="chart" /> : <>
          <ReviewPlot option={marginOption} label="两融余额" height={122} dates={M.series.map(d=>d.date)}
            read={i=><span>余额 <b>{yiText(M.series[i]!.balance)}</b></span>} />
          <div className="metric-strip rv-macro">
            <Stat k="比 5 个交易日前" v={<span className={pctColor(M.chg5)}>{signedYi(M.chg5)}</span>} />
            <Stat k="比 20 个交易日前" v={<span className={pctColor(M.chg20)}>{signedYi(M.chg20)}</span>} />
            <Stat k="近 5 日融资净买入" v={<span className={pctColor(M.netBuy5)}>{signedYi(M.netBuy5)}</span>} sub={`融资余额占流通市值 ${M.floatPct == null ? "—" : `${M.floatPct.toFixed(2)}%`}`} />
          </div>
        </>}
      </Panel>
  );
  return <>
    {show("trend") && <Panel className="mb-2">
      <BlockHead title="主要指数的中长期位置" page={page} id="trend" date={T?.date ?? null} />
      {!T || idx.length === 0 ? <Pending page={page} id="trend" done={done} skeleton="table" /> : (
        <div className="overflow-x-auto">
          <table className="data-table rv-index w-full text-body">
            <thead>
              <tr className="border-b border-line text-left text-caption text-3">
                {["指数", "收盘", "当日", "5 日", "20 日", "60 日", "250 日", "年初至今", "离一年高点", "20 / 60 / 250 日线"].map((h) => <th key={h} className="whitespace-nowrap px-2 py-1.5 font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {idx.map((i) => (
                <tr key={i.code} className="border-b border-line">
                  <td className="whitespace-nowrap px-2 py-1.5 text-1">{i.name}</td>
                  <td className="px-2 py-1.5 num">{fmt(i.close)}</td>
                  {[i.chg, i.r5, i.r20, i.r60, i.r250, i.ytd].map((v, k) => <td key={k} style={v ? { backgroundColor: "hsl(var(--"+(v>0?"up":"down")+") / "+(.04+Math.min(.24,Math.abs(v)/100))+")" } : undefined} className={cn("whitespace-nowrap px-2 py-1.5 num", pctColor(v))}>{pctText(v)}</td>)}
                  <td className={cn("whitespace-nowrap px-2 py-1.5 num", pctColor(i.offHigh))} title={i.high250Date ? `一年最高收盘 ${fmt(i.high250)}(${i.high250Date})` : undefined}>{pctText(i.offHigh)}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-caption">
                    {([["20", i.ma20], ["60", i.ma60], ["250", i.ma250]] as const).map(([n, ma]) => {
                      const a = aboveMa(i.close, ma);
                      return <span key={n} title={ma == null ? `${n} 日均线没算出来（日线不够）` : `${n} 日均线 ${fmt(ma)}`} className={cn("mr-1.5", a === null ? "text-3" : a ? "text-up" : "text-down")}>{a === null ? "—" : a ? "上" : "下"}</span>;
                    })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-micro text-3">主要指数站上均线 · 20 日 {aboveCount(idx, "ma20")} · 60 日 {aboveCount(idx, "ma60")} · 250 日 {aboveCount(idx, "ma250")}。N 日涨跌 = 最新收盘 ÷ N 个交易日前收盘 − 1；离一年高点 = 最新收盘 ÷ 250 日最高收盘 − 1。{T.missing.length > 0 && <span className="text-warn"> 缺：{T.missing.join("；")}</span>}</p>
        </div>
      )}
    </Panel>}

    {only ? <>{amountPanel}{marginPanel}</> : <div className="mb-2 grid gap-2 lg:grid-cols-2">{amountPanel}{marginPanel}</div>}

    {show("valuation") && <Panel className="mb-2">
      <BlockHead title="沪深300 估值与国债收益率" page={page} id="valuation" date={V?.date ?? V?.y10Date ?? null}
        note={valuationLag ? `估值和国债各按自己的日子公布，这里是 ${valuationLag} 的` : undefined} />
      {!V ? <Pending page={page} id={blockOf(page, "valuation") ? "valuation" : "bond"} done={indicatorsDone} skeleton="metric" /> : <>
        <div className="metric-strip rv-macro">
          <Stat k="市盈率" v={V.pe != null ? `${V.pe} 倍` : "—"} sub={`计算用股本口径 ${V.peCalc ?? "—"} 倍`} />
          <Stat k="股息率" v={V.dy != null ? `${V.dy}%` : "—"} sub={`计算用股本口径 ${V.dyCalc ?? "—"}%`} />
          <Stat k="10 年国债收益率" v={V.y10 != null ? `${V.y10}%` : "—"} sub={V.y10Date ?? undefined} />
          <Stat k="差值（百分点）" v={V.dySpread != null ? `${V.dySpread > 0 ? "+" : ""}${V.dySpread}` : "—"} sub={V.date && V.y10Date && V.date !== V.y10Date ? "两项数据日期不同，差值待更新" : `股息率 − 国债 · 盈利收益率 − 国债 ${V.eySpread == null ? "—" : `${V.eySpread > 0 ? "+" : ""}${V.eySpread}`}`} />
        </div>
        <details className="rv-support"><summary>估值与利差口径</summary><p className="mt-2 text-micro text-3">盈利收益率 = 1 ÷ 市盈率 = {V.ey ?? "—"}%。市盈率、股息率是中证官网指标文件（总股本口径），国债是中债国债收益率曲线。只是两组收益率的差，不是估值高低的判断。</p></details>
      </>}
    </Panel>}
  </>;
}

/**
 * 全球市场快照。来源只有此刻的报价、不能按日期取：看最近那个复盘日时才取（滚到这一块再发请求），写明取于几点；
 * 更早的日子没有存过，如实说，不拿今天的数顶。
 */
export function GlobalSnapshot({ latest, indices, error, done, onDemand }: {
  latest: boolean; indices: GlobalIndex[]; error: string | null; done: boolean; onDemand?: () => void;
}) {
  useEffect(() => { if (latest) onDemand?.(); }, [latest, onDemand]);
  const at = indices.map(g => g.fetched_at).filter((x): x is string => Boolean(x)).sort().at(-1);
  const meta = at ? `腾讯行情 · 取于 ${beijingText(at, beijingText(at, "date") === beijingToday() ? "time" : "md-time")}` : "腾讯行情";
  if (!latest) return <Panel title="全球市场快照" className="mb-2"><p className="text-caption text-3">海外指数只有最近一天的，这一天没有存。</p></Panel>;
  return <Panel title="全球市场快照" meta={meta} className="mb-2" dense>
    {indices.length === 0
      ? <div className="p-3">{error ? <DataState error={error} errorTitle="全球指数没取到" /> : done ? <DataState status="empty" emptyText="全球指数未取得可用数据，不代表市场没有变化。" /> : <DataState loading skeleton="metric" />}</div>
      : <div className="metric-strip">
        {indices.map((g) => (
          <div key={g.key} className="metric-strip-cell" title={`取数时间：${g.fetched_at ?? "未知"}；价格证据：${g.evidence_id ?? "未取得"}`}>
            <p className="truncate text-micro text-2">{g.name} <span className="text-3">{g.region}</span></p>
            <p className="mt-1"><Num value={g.price} className="text-metric font-semibold text-1" /></p>
            <p className="text-caption">{g.change_pct == null ? <span className="text-3">—</span> : <Num value={g.change_pct} unit="%" signed colorBy="sign" />}</p>
            <p className="mt-0.5 num text-micro text-3">{g.fetched_at ? beijingText(g.fetched_at, "time-sec") : "取数时间未知"}</p>
            {g.note && <p role="status" className="mt-0.5 text-micro text-3">{g.note}</p>}
          </div>
        ))}
      </div>}
  </Panel>;
}
