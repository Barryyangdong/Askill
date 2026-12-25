/**
 * 个股抽屉页头的价。只画，不取数：数由抽屉给。
 * - 没带日子、或带的就是最近一个交易日（复盘当天点开）：报价，下面一行换手、成交额、流通值、市盈。
 * - 带的是更早的日子（翻到往日的复盘、题材页的历史样本）：那天的收盘价和涨跌幅，写明是哪天的收盘。
 *   出自抽屉里那张日 K 的同一份（前复权），不拿今天的报价顶替过去的图。
 * 右边是涨停 / 跌停 / 连板徽标。
 */
import type { Quote } from "@/lib/api";
import type { DayReading } from "@/lib/stockPage";
import { Delta } from "./ui/Delta";
import { MarketBadge } from "./ui/MarketBadge";
import { Num } from "./ui/Num";

export interface StockDrawerPriceProps {
  /** 用报价（true）还是那天的收盘（false） */
  live: boolean;
  quote: Quote | null;
  quoteLoading?: boolean;
  quoteError?: string | null;
  /** 往日打开时带的那一天 */
  day?: string;
  /** 那天（或之前最近一根）的收盘读数；没有日线 = null */
  past: DayReading | null;
  pastLoading?: boolean;
  /** 这只有没有那份日线（A 股才有）；没有的只写看的是哪天 */
  hasDaily?: boolean;
  /** 那天在不在涨停池（档案里的） */
  pastLimitUp?: boolean;
  boards: number | null;
  boardsTitle?: string;
}

export function StockDrawerPrice({ live, quote: q, quoteLoading, quoteError, day, past, pastLoading, pastLimitUp, hasDaily = true, boards, boardsTitle }: StockDrawerPriceProps) {
  // 没有涨跌幅限制的新股，源站把涨跌停价给成 -1：不标涨停、跌停
  const limitUp = live ? q?.price != null && q.limit_up != null && q.limit_up > 0 && q.price >= q.limit_up : !!pastLimitUp;
  const limitDown = live && q?.price != null && q.limit_down != null && q.limit_down > 0 && q.price <= q.limit_down;
  const waiting = live ? !!quoteLoading && !q : !!pastLoading && !past;
  return <>
    <div className="flex items-end gap-3">
      {waiting ? <span className="skeleton inline-block h-9 w-32" aria-label="读取中" /> : live ? q && <>
        <Num value={q.price} digits={2} colorBy="sign" base={q.last_close ?? undefined} flash className="text-hero font-semibold leading-none" />
        <div className="flex flex-col gap-0.5 pb-0.5 text-body">
          <Delta value={q.change_pct} unit="%" />
          {q.price != null && q.last_close != null && <Delta value={q.price - q.last_close} arrow={false} className="text-caption" />}
        </div>
      </> : past && <>
        <Num value={past.close} digits={2} colorBy={past.prev == null ? "none" : "sign"} base={past.prev ?? undefined} className="text-hero font-semibold leading-none" />
        {past.pct != null && past.prev != null && <div className="flex flex-col gap-0.5 pb-0.5 text-body">
          <Delta value={past.pct} unit="%" />
          <Delta value={past.close - past.prev} arrow={false} className="text-caption" />
        </div>}
      </>}
      <div className="ml-auto flex items-center gap-1 pb-1">
        {limitUp && <MarketBadge kind="limitUp" />}
        {limitDown && <MarketBadge kind="limitDown" />}
        {boards != null && boards > 0 && <MarketBadge kind="board" n={boards} title={boardsTitle} />}
      </div>
    </div>
    {!live && !waiting && <p className="mt-1 text-caption text-2">
      {past ? <><span className="num">{past.date}</span> 收盘 · 前复权{past.date !== day && <span className="ml-1.5 text-3">日线里没有 <span className="num">{day?.slice(5)}</span> 这一天</span>}</>
        : <><span className="num">{day}</span>{hasDaily ? " · 这天的收盘价没取到，下面的图和档案是这天的" : " · 下面的图画到这一天"}</>}
    </p>}
    {live && !waiting && !q && <p className="mt-1 text-caption text-3">现价没取到{quoteError ? `：${quoteError}` : "，行情源这次没有返回这只"}</p>}
    {live && q && <dl className="mt-3 grid grid-cols-4 gap-x-3 border-t border-line/70 pt-2 text-caption">
      {([["换手", q.turnover_pct, "%"], ["成交额", q.amount_yuan, ""], ["流通值", q.float_mcap_yi == null ? null : q.float_mcap_yi * 1e8, ""], ["市盈", q.pe_ttm, ""]] as const).map(([label, v, unit]) => (
        <div key={label} className="min-w-0">
          <dt className="text-micro tracking-wider text-3">{label}</dt>
          <dd><Num value={v} unit={unit} scale={unit ? "none" : "auto"} className="text-2" /></dd>
        </div>
      ))}
    </dl>}
  </>;
}
