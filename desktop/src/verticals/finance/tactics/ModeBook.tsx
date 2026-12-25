/**
 * 模式的当日账本和次日计划。账本是程序按规则逐日记的虚拟账户（常驻「模拟盘」标记），和真实成交、持仓分开：
 * 不进台账，不登记给 AI。次日计划是「按规则明天会怎么做」的清单，不是买卖建议；推算出来的日期带「约」，价位带「估」。
 */
import { keepDates } from "./keepDates";
import { LeaderBadge } from "./ModeContrast";
import { ChevronRight, RefreshCw } from "lucide-react";

import { cn } from "@/lib/utils";
import { EXCHANGE_TIME_NOTE, fmtMoney, fmtPct, toneOf, type BookStep, type BookStepRow, type KeptStep, type ModeBookDay, type Indicator, type ModeBookSummary, type ModeSim, type SimPlan } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { InfoButton } from "@/components/ui/InfoButton";
import { Select } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { StockLink } from "@/components/StockLink";
import { When } from "./When";
import { PlanGate } from "./ModeGate";
import { dividendText } from "./modeReportModel";
import { indValueText } from "./editorModel";
import { percentage } from "./allocation";
import { MODE_FOOTNOTE, SIM_NOTE, SIM_TAG, holdDayText, latestSellText, sellConditionText, sourceText, stepRiskText } from "./modeModel";

const TH = "px-2 py-1.5 text-right font-normal";
const TD = "px-2 py-1.5 text-right";
const price = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(2));

/** 「模拟盘」标记：账本和次日计划的每个面板头上都有 */
export function SimTag() {
  return <span className="shrink-0 rounded-sm border border-warn/50 px-1 text-micro font-medium text-warn" title={SIM_NOTE}>{SIM_TAG}</span>;
}

/** 模式头上的一行：账本记到哪天、累计盈亏、下一交易日有几只候选。别的页签也看得到，点它去「每日模拟」 */
export function BookStrip({ book, plan, outdated, plain, onOpen }: { book: ModeBookSummary; plan?: SimPlan | null; /** 这本账要按现在的规则、设置或数据重算而还没算出来 */ outdated?: boolean; /** 系统示例：累计只陈述、不标红绿 */ plain?: boolean; onOpen: () => void }) {
  // 读数还是重算前那本的：写明待重算，重算前的次日候选不往外摆。别的没记成也说一声，点进去看原因
  const stale = book.enabled && !book.updating && !!book.as_of && (!!outdated || !!book.redo_due);
  return (
    <button type="button" className="md-strip num" onClick={onOpen} aria-label="查看每日模拟">
      <span>每日模拟</span>
      {book.updating ? <span>正在记账</span> : !book.as_of ? <span>还没记出第一天</span> : <>
        <span>记到 {book.as_of}</span>
        <span>累计 <b className={plain ? undefined : toneOf(book.total_pnl_pct)}>{fmtPct(book.total_pnl_pct, 2, true)}</b></span>
        {book.holdings !== null && <span>持有 {book.holdings} 只</span>}
        {stale ? <span>待重算</span> : plan && <span>{plan.open ? `下一交易日候选 ${plan.candidates.length} 只` : "下一交易日不开新仓"}</span>}
      </>}
      {!book.enabled ? <span>已停用</span> : !book.updating && book.error && !stale && <span>上次没记成</span>}
      <ChevronRight size={14} aria-hidden />
    </button>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="metric-strip-cell">
      <dt className="truncate text-micro text-2">{label}</dt>
      <dd className={cn("num mt-1 truncate text-metric font-semibold", tone ?? "text-1")}>{value}</dd>
      {sub && <dd className="num mt-0.5 text-micro text-3">{sub}</dd>}
    </div>
  );
}

/** 只列能取到完整账本的日期，绝不按自然日推算上一天。 */
export function BookTimeline({ day, selected, onDate }: { day?: ModeBookDay | null; selected: string; onDate: (date: string) => void }) {
  const dates = day?.full_dates ?? day?.dates ?? [];
  const latest = dates.at(-1);
  if (!latest && !selected) return null;
  const current = selected || latest!;
  const position = dates.indexOf(current);
  const start = Math.max(0, Math.min(position - 2, dates.length - 5));
  const visible = dates.slice(start, start + 5);
  return <div className="tc-timeline" data-history={!!selected}>
    <div className="tc-rule-tools">
      <strong>{selected ? "历史回看" : "最新账本"}</strong>
      {dates.length ? <select className="num" aria-label="选择模拟记账日" value={current} onChange={e => onDate(e.target.value)}>
        {position === -1 && <option value={current}>{current}</option>}
        {[...dates].reverse().map(d => <option key={d} value={d}>{d}{d === latest ? "（最新）" : ""}</option>)}
      </select> : <span className="num">{current}</span>}
      {selected && <button type="button" onClick={() => onDate("")}>返回最新</button>}
    </div>
    {visible.length > 0 && <div className="tc-timeline-days num" role="group" aria-label="模拟账本时间轴">
      <button type="button" aria-label="前一记账日" disabled={position < 1} onClick={() => onDate(dates[position - 1]!)}>‹</button>
      {visible.map(date => {
        const row = day?.steps?.find(r => r.date === date);
        return <button type="button" key={date} aria-pressed={current === date} onClick={() => onDate(date)}>
          {date.slice(5)}{row && <small>买 {row.buys} · 卖 {row.sells}</small>}
        </button>;
      })}
      <button type="button" aria-label="后一记账日" disabled={position < 0 || position === dates.length - 1} onClick={() => onDate(dates[position + 1]!)}>›</button>
    </div>}
  </div>;
}

export interface ModeBookProps {
  book: ModeBookSummary | null;
  /** 取到的那一天；null = 还没取到 */
  day: ModeBookDay | null;
  error?: string;
  busy?: boolean;
  onDate: (date: string) => void;
  onRefresh: (full: boolean) => void;
  /** 「出自模式「X」第 v 版」：开仓读数下面写明出处 */
  source?: string;
  /** 记这本账的那个模式版本有没有配「高风险不开新仓」；不知道就是 null */
  gateEnforce?: boolean | null;
  /** 指标目录：排序依据、开仓读数按指标的单位格式化 */
  indicators?: readonly Indicator[];
  /** 账本下面接着列次日计划。我的模式把所选日的计划放在账本前面，这里传 false */
  plan?: boolean;
}

export function ModeBook({ book, day, error, busy, onDate, onRefresh, source = "", gateEnforce = null, indicators = [], plan = true }: ModeBookProps) {
  if (!book) {
    return (
      <Panel title={<span className="inline-flex items-center gap-2">当日账本<SimTag /></span>} meta={SIM_NOTE}>
        <p className="text-body text-2">这个模式还没启用记账。</p>
        <p className="mt-1 text-caption text-3">点「开始每日模拟」，确认起算日和本金。每天收盘后更新模拟持仓、成交和次日计划。</p>
      </Panel>
    );
  }
  const sim = day?.sim ?? null;
  const dates = day?.dates ?? [];
  const latest = dates.at(-1) ?? null;
  const head = (
    <span className="inline-flex items-center gap-2">当日账本<SimTag />{day?.date && day.date !== latest && <span className="num text-warn">回看 {day.date}</span>}</span>
  );
  const actions = (
    <>
      {dates.length > 0 && (
        <Select size="sm" aria-label="看哪一天的账本" className="num" value={day?.date ?? ""} onChange={(e) => onDate(e.target.value)}>
          {[...dates].reverse().map((d) => <option key={d} value={d}>{d}{d === latest ? "（最近）" : ""}</option>)}
        </Select>
      )}
      <Button size="sm" variant="ghost" icon={<RefreshCw />} loading={book.updating} disabled={busy || book.updating || !book.enabled} title={book.enabled ? "按现在的面板接着记到最近交易日" : "记账已停用"} onClick={() => onRefresh(false)}>{book.updating ? "正在记" : "记到最近交易日"}</Button>
    </>
  );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Panel title={head} meta={SIM_NOTE} actions={actions} dense>
        <div className="space-y-1 px-3 pt-2 text-caption text-2 empty:hidden">
          {!book.enabled && <Notice>记账已停用，账本停在 {book.as_of ?? "还没记出第一天"}。重新启用后接着记。</Notice>}
          {book.error && <Notice tone="error">上次没记成：{book.error}</Notice>}
          {book.pending && <Notice>{book.pending}</Notice>}
          {book.reset && <Notice>{book.reset.reason}<When iso={book.reset.at} zone className="num ml-1 text-3" /></Notice>}
          {book.notes.map((n) => <Notice key={n}>{n}</Notice>)}
          {error && <Notice tone="error">账本没读到：{error}</Notice>}
        </div>
        {book.as_of && (
          <p className="num px-3 pt-2 text-micro text-3">
            账本记到 <span className="text-2">{book.as_of}</span>（{EXCHANGE_TIME_NOTE}）
            {book.updated_at && <> · <When iso={book.updated_at} zone /> 更新（这台电脑的时区）</>}
            <span className="num"> · 佣金万 {book.commission_bps} · 滑点 {book.slippage_pct}%</span>
          </p>
        )}
        {!sim ? (
          <p role="status" className="p-3 text-caption text-3">{error ? "" : day?.step ? "这一天只保留了逐日流水，无法还原完整账本。" : book.updating ? "正在从开始记账日往后记，记完这里自己会更新。" : !day ? "正在读取…" : "账本还没记出第一天。"}</p>
        ) : <>
          <dl className="metric-strip mt-2 grid-cols-2 border-t border-line sm:grid-cols-3 xl:grid-cols-6" aria-label="账户">
            <Tile label="总资产" value={fmtMoney(sim.equity)} sub={`现金 ${fmtMoney(sim.cash)} · 市值 ${fmtMoney(sim.market_value)}`} />
            <Tile label="当日盈亏" value={fmtMoney(sim.day_pnl, 0, true)} sub={fmtPct(sim.day_pnl_pct, 2, true)} tone={toneOf(sim.day_pnl)} />
            <Tile label="累计盈亏" value={fmtMoney(sim.total_pnl, 0, true)} sub={`${fmtPct(sim.total_pnl_pct, 2, true)} · 回撤 ${fmtPct(sim.drawdown_pct)}`} tone={toneOf(sim.total_pnl)} />
            <Tile label="总仓位" value={fmtPct(sim.position_pct, 1)} sub={`持有 ${sim.holdings.length} 只`} />
            <Tile label="已记交易日" value={`${sim.days} 天`} sub={`${sim.start} 起 · 初始 ${fmtMoney(sim.initial_capital)}`} />
            <Tile label="当日分红" value={sim.dividends_today === undefined ? "没有数" : fmtMoney(sim.dividends_today.reduce((t, d) => t + (d.cash || 0), 0), 2)}
              sub={sim.dividends_total === undefined ? "旧账本没有单独记分红" : `累计 ${fmtMoney(sim.dividends_total, 2)} · 已记进现金`} />
          </dl>
          {(sim.dividends_today?.length ?? 0) > 0 && (
            <ul className="num space-y-0.5 border-t border-line px-3 py-1.5 text-caption text-2" aria-label="当日分红送转">
              {sim.dividends_today!.map((d, i) => <li key={i}><span className="text-micro text-3">除权</span> {d.name ?? ""}<span className="ml-1 font-mono text-micro text-3">{d.code}</span>：{dividendText(d)}</li>)}
            </ul>
          )}
          {sim.requested_start && sim.requested_start !== sim.start && <p className="border-t border-line px-3 py-1.5 text-caption text-3">要的开始记账日是 <span className="num">{sim.requested_start}</span>，那天不是交易日或本机没有数据，实际从 <span className="num">{sim.start}</span> 起记。</p>}
          <Holdings sim={sim} />
        </>}
      </Panel>
      {sim && (
        <div className="grid min-w-0 gap-2 lg:grid-cols-2">
          <Buys sim={sim} historical={day?.date !== latest} />
          <Sells sim={sim} />
        </div>
      )}
      {day && (day.steps?.length ?? 0) > 0 && <BookSteps rows={day.steps!} step={day.step ?? null} kept={day.kept} selected={day.date} full={day.full_dates ?? dates} onDate={onDate} />}
      {/* 下面的计划清单不显示时(它自己带这句),账本单独写明出处和声明 */}
      {sim && !plan && <p className="px-1 text-micro leading-5 text-3">{source}{SIM_NOTE}。{MODE_FOOTNOTE}。</p>}
      {sim && plan && <ModePlan sim={sim} latest={day?.date === latest} source={source} gateEnforce={gateEnforce} indicators={indicators} />}
    </div>
  );
}

function Holdings({ sim }: { sim: ModeSim }) {
  return (
    <div className="border-t border-line">
      <p className="px-3 pt-2 text-caption text-2">持仓 <span className="num text-3">{sim.as_of} 收盘 · {sim.holdings.length} 只</span></p>
      {!sim.holdings.length ? <p className="px-3 pb-3 pt-1 text-caption text-3">这一天收盘后空仓。</p> : (
        <div className="overflow-x-auto">
          <table className="num w-full min-w-[720px] text-caption">
            <thead><tr className="border-b border-line text-micro text-3">
              <th className="px-3 py-1.5 text-left font-normal">股票</th><th className="px-2 py-1.5 text-left font-normal">战法</th><th className={TH}>买入日</th><th className={TH}>成本</th><th className={TH}>收盘</th><th className={TH}>浮盈</th><th className={TH}>市值</th><th className={cn(TH, "pr-3")}>仓位</th>
            </tr></thead>
            <tbody>
              {sim.holdings.map((h) => (
                <tr key={`${h.code}-${h.buy_date}`} className="border-b border-line last:border-0">
                  <td className="px-3 py-1.5"><StockLink code={h.code} name={h.name} showCode meta={{ date: sim.as_of }} /></td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-left text-2">{sourceText(h)}</td>
                  <td className={cn(TD, "whitespace-nowrap text-2")}>{h.buy_date}{h.hold_days !== null && <span className="ml-1 text-3">{holdDayText(h.hold_days)}</span>}</td>
                  <td className={cn(TD, "text-1")}>{price(h.buy_price)}</td>
                  <td className={cn(TD, "text-1")} title={h.last_price_date && h.last_price_date !== sim.as_of ? `停牌，按 ${h.last_price_date} 的收盘价` : undefined}>{price(h.last_price)}{h.last_price_date && h.last_price_date !== sim.as_of && <span className="ml-1 text-micro text-3">停牌</span>}</td>
                  <td className={cn(TD, "whitespace-nowrap", toneOf(h.float_pnl))}>{fmtMoney(h.float_pnl, 0, true)} <span className="text-micro">{fmtPct(h.hold_float_pct, 2, true)}</span></td>
                  <td className={cn(TD, "text-1")}>{fmtMoney(h.market_value)}</td>
                  <td className={cn(TD, "pr-3 text-2")}>{fmtPct(h.weight_pct, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Buys({ sim, historical }: { sim: ModeSim; historical?: boolean }) {
  return (
    <Panel title={<span className="inline-flex items-center gap-2">今日买入<SimTag /></span>} meta={<span className="num">{sim.as_of} · {sim.buys_today.length} 笔</span>} dense>
      {!sim.buys_today.length ? <p className="p-3 text-caption text-3">这一天没有买入。</p> : (
        <div className="overflow-x-auto"><table className="num w-full min-w-[420px] text-caption">
          <thead><tr className="border-b border-line text-micro text-3"><th className="px-3 py-1.5 text-left font-normal">股票</th><th className="px-2 py-1.5 text-left font-normal">战法</th><th className={TH}>成交价</th><th className={TH}>金额</th><th className={cn(TH, "pr-3")}>仓位</th></tr></thead>
          <tbody>{sim.buys_today.map((b) => (
            <tr key={`${b.code}-${b.strategy}`} className="border-b border-line last:border-0">
              <td className="px-3 py-1.5"><StockLink code={b.code} name={b.name} showCode meta={{ date: sim.as_of }} /></td>
              <td className="whitespace-nowrap px-2 py-1.5 text-left text-2">{b.strategy_name}</td>
              <td className={cn(TD, "whitespace-nowrap text-1")}>{price(b.price)} <span className="text-micro text-3">{b.at}</span></td>
              <td className={cn(TD, "text-1")}>{fmtMoney(b.amount)}</td>
              <td className={cn(TD, "pr-3 text-2")}>{fmtPct(b.position_pct, 1)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {sim.skipped_today.length > 0 && (
        <details className="border-t border-line px-3 py-2 text-caption">
          <summary className="cursor-pointer text-2 hover:text-1">{historical ? "当日" : "今天"}按规则该买而没买的 <span className="num">{sim.skipped_today.length}</span> 只</summary>
          <ul className="mt-1 space-y-0.5">{sim.skipped_today.map((s) => <li key={`${s.code}-${s.strategy}`} className="text-2"><StockLink code={s.code} name={s.name} meta={{ date: s.event_date }} /> <span className="text-3">{s.strategy_name} · {s.reason}</span></li>)}</ul>
        </details>
      )}
    </Panel>
  );
}

function Sells({ sim }: { sim: ModeSim }) {
  return (
    <Panel title={<span className="inline-flex items-center gap-2">今日卖出<SimTag /></span>} meta={<span className="num">{sim.as_of} · {sim.sells_today.length} 笔</span>} dense>
      {!sim.sells_today.length ? <p className="p-3 text-caption text-3">这一天没有卖出。</p> : (
        <div className="overflow-x-auto"><table className="num w-full min-w-[460px] text-caption">
          <thead><tr className="border-b border-line text-micro text-3"><th className="px-3 py-1.5 text-left font-normal">股票</th><th className="px-2 py-1.5 text-left font-normal">原因</th><th className={TH}>成交价</th><th className={TH}>盈亏</th><th className={cn(TH, "pr-3")}>收益</th></tr></thead>
          <tbody>{sim.sells_today.map((s) => (
            <tr key={`${s.code}-${s.buy_date}`} className="border-b border-line align-top last:border-0">
              <td className="px-3 py-1.5"><StockLink code={s.code} name={s.name} showCode meta={{ date: sim.as_of }} /><span className="block text-micro text-3">{s.strategy_name} · {s.buy_date} 买</span></td>
              <td className="px-2 py-1.5 text-left text-2">{s.reason}</td>
              <td className={cn(TD, "whitespace-nowrap text-1")}>{price(s.price)} <span className="text-micro text-3">{s.at}</span></td>
              <td className={cn(TD, toneOf(s.pnl))}>{fmtMoney(s.pnl, 0, true)}</td>
              <td className={cn(TD, "pr-3", toneOf(s.return_pct))}>{fmtPct(s.return_pct, 2, true)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </Panel>
  );
}

/** 次日计划：明天按规则开不开仓、候选、持仓的卖出条件。每块写明出自哪条战法哪个版本 */
export function ModePlan({ sim, latest = true, source = "", gateEnforce = null, indicators = [] }: { sim: Pick<ModeSim, "plan" | "open_gate">; latest?: boolean; source?: string; gateEnforce?: boolean | null; indicators?: readonly Indicator[] }) {
  const plan: SimPlan = sim.plan;
  const next = latest ? "明日" : "次日";
  return (
    <Panel title={<span className="inline-flex items-center gap-2">次日计划<SimTag /></span>} meta={<>按 <span className="num">{plan.based_on}</span> 收盘后的数据，列的是{plan.for}按规则会怎么做{latest ? "" : "（按该日数据回放）"}</>} dense>
      <dl className="metric-strip grid-cols-2 sm:grid-cols-4" aria-label={`${next}开仓`}>
        <div className="metric-strip-cell">
          <dt className="text-micro text-2">{next}开不开仓</dt>
          <dd className="mt-1 text-body font-semibold text-1">{plan.open ? "按规则可以开新仓" : "按规则不开新仓"}</dd>
          <dd className="mt-0.5 text-caption leading-5 text-2">{plan.open_reason}</dd>
        </div>
        <Tile label="仓位上限" value={percentage(plan.cap_tenths)} sub={`约 ${fmtMoney(plan.cap_amount)} 元 · 现在 ${percentage(plan.position_tenths_now ?? NaN)}`} />
        <Tile label="空余名额" value={`${plan.free_slots} 只`} sub={`最多持有 ${plan.max_holdings} 只${plan.slots_freed_if_planned_sells_fill ? ` · 计划卖出成交再空 ${plan.slots_freed_if_planned_sells_fill} 只` : ""}`} />
        <Tile label="候选" value={`${plan.candidates.length} 只`} sub={`持仓计划 ${plan.holdings.length} 只`} />
      </dl>
      {plan.risk_triggered.length > 0 && (
        <div className="space-y-1 border-t border-line px-3 py-2 text-caption text-2">
          {plan.risk_triggered.map((r, i) => <Notice key={i}>{r.rule >= 0 && r.action !== "unverified" && !r.text.includes(`风控 ${r.rule + 1}`) ? `风控 ${r.rule + 1} 触发：${r.text}` : stepRiskText(r)}</Notice>)}
        </div>
      )}
      <PlanGate gate={sim.open_gate} plan={plan.open_gate} source={source} configured={gateEnforce} basedOn={plan.based_on} indicators={indicators} />

      <div className="border-t border-line">
        <p className="px-3 pt-2 text-caption text-2">候选票 <span className="text-3">按这个顺序在{plan.for}尝试买入；金额按{latest ? "今天" : "当日"}收盘的总资产估</span></p>
        {!plan.candidates.length ? <p className="px-3 pb-3 pt-1 text-caption text-3">{plan.open ? `各战法${latest ? "今天" : "当日"}都没有选出候选。` : "不开新仓，没有候选。"}</p> : (
          <div className="overflow-x-auto"><table className="num w-full min-w-[720px] text-caption">
            <thead><tr className="border-b border-line text-micro text-3">
              <th className="px-3 py-1.5 text-left font-normal">顺序</th><th className="px-2 py-1.5 text-left font-normal">股票</th><th className="px-2 py-1.5 text-left font-normal">出自</th><th className="px-2 py-1.5 text-left font-normal">排序依据</th><th className={TH}>买入时点</th><th className={cn(TH, "pr-3")}>计划金额</th>
            </tr></thead>
            <tbody>{plan.candidates.map((c) => (
              <tr key={`${c.code}-${c.strategy}`} className="border-b border-line align-top last:border-0">
                <td className="px-3 py-1.5 text-left text-3">{c.order}</td>
                <td className="px-2 py-1.5 text-left"><StockLink code={c.code} name={c.name} showCode meta={{ date: c.event_date }} />{c.deferred && <span className="ml-1.5 text-micro text-warn">顺延</span>}{c.note && <span className="block text-micro text-3">{c.note}</span>}</td>
                <td className="whitespace-nowrap px-2 py-1.5 text-left text-2">{sourceText(c)}</td>
                <td className="px-2 py-1.5 text-left text-2"><LeaderBadge info={c.leader_history}/>{c.rank_text}{c.rank_value !== null && <span className="num ml-1 text-3">（{indValueText(c.rank_value, indicators.find((i) => i.id === c.rank_by))}）</span>}</td>
                <td className={cn(TD, "whitespace-nowrap text-2")}>{c.buy_at}</td>
                <td className={cn(TD, "whitespace-nowrap pr-3 text-1")}><span className="mr-1 text-micro text-3">估</span>{fmtMoney(c.planned_amount)}
                  {c.capacity != null && <span className="block text-micro text-3">{c.capacity > 0 ? `容量上限 ${fmtMoney(c.capacity)}` : "成交额不足或缺失"}</span>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <div className="border-t border-line">
        <p className="px-3 pt-2 text-caption text-2">持仓计划 <span className="text-3">每只持仓按它那条战法的卖出规则，{next}什么情况下卖</span></p>
        {!plan.holdings.length ? <p className="px-3 pb-3 pt-1 text-caption text-3">没有持仓。</p> : (
          <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-caption">
            <thead><tr className="border-b border-line text-micro text-3">
              <th className="px-3 py-1.5 text-left font-normal">股票</th><th className="px-2 py-1.5 text-left font-normal">出自</th><th className="px-2 py-1.5 text-left font-normal">卖出条件</th><th className={cn(TH, "pr-3")}>最晚卖出日</th>
            </tr></thead>
            <tbody>{plan.holdings.map((h) => (
              <tr key={`${h.code}-${h.buy_date}`} className="border-b border-line align-top last:border-0">
                <td className="px-3 py-1.5"><StockLink code={h.code} name={h.name} showCode /><span className="num block text-micro text-3">{h.buy_date} 买{h.hold_days !== null ? ` · ${holdDayText(h.hold_days)}` : ""}</span></td>
                <td className="whitespace-nowrap px-2 py-1.5 text-2">{sourceText(h)}</td>
                <td className="px-2 py-1.5 text-2">
                  {h.sell_conditions.length ? <ul className="space-y-0.5">{h.sell_conditions.map((c, i) => { const t = sellConditionText(c); return <li key={i}>{t.estimated && <span className="mr-1 text-micro text-3">估</span>}{t.text}</li>; })}</ul> : <span className="text-3">这条战法没有卖点，到期卖</span>}
                  {h.note && <p className="mt-0.5 text-micro text-3">{h.note}</p>}
                </td>
                <td className={cn(TD, "num whitespace-nowrap pr-3 text-1")} title={h.latest_sell_text}>{latestSellText(h)}{h.days_left !== null && <span className="block text-micro text-3">还剩 {h.days_left} 个交易日</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      <div className="border-t border-line px-3 py-2 text-caption leading-5 text-3">
        <p>{plan.note}</p>
        <p>最晚卖出日先按面板里的交易日、再按深交所公布的交易日历推；日历没覆盖到的才按工作日推算，带「约」，遇到节假日会往后顺延；带「估」的金额按 {keepDates(plan.based_on)} 收盘的总资产算、移动止损的触发价按到这天为止的最高价算，{next}会变。</p>
        <p className="mt-1 font-medium text-2">{MODE_FOOTNOTE}。这是按你定的规则列出的清单，不是买卖建议。</p>
      </div>
    </Panel>
  );
}

/** 流水表「记录」一栏的三种写法 */
export const KEPT_TEXT = { same: "当时记下", changed: "重算后不同", none: "事后回放" } as const;
/** 「记录」一栏是什么意思（收在 ⓘ 里） */
export const KEPT_NOTE = "「当时记下」：那一天收盘后记下的流水，当晚数据补齐时会更新一次，过了当天不再改写。以后改规则、行情更正让账本从头重算，这一份原样留着；重算出来的和它不一样，这一栏写「重算后不同」，点那一天能看到当时记下的原样。「事后回放」：开始记账日早于启用那天的那一段，和漏记后补上的日子，是后来算出来的，没有当时的记录。";

/** 有几天的流水是当时记下的、最早是哪天（每日模拟页顶上那一句用） */
export function keptSummary(rows: readonly BookStepRow[] | undefined): { days: number; since: string; total: number } | null {
  const kept = (rows ?? []).filter((r) => r.kept);
  return kept.length ? { days: kept.length, since: kept[0]!.date, total: rows!.length } : null;
}

/** 每日模拟页顶上那一句：这本账有几天的流水是当时记下的 */
export function keptLine(rows: readonly BookStepRow[] | undefined): string {
  const k = keptSummary(rows);
  if (!k) return "";
  return k.days === k.total ? `这 ${k.total} 个交易日的流水都是当时记下的，过了当天不再改写。`
    : `其中 ${k.days} 个交易日的流水是当时记下的（最早 ${k.since}），过了当天不再改写；其余是事后回放。`;
}

/** 一天流水的明细：买入、卖出、分红、风控、没买成。现在账本里的那一天和当时记下的那一份都用它排 */
function StepLines({ step }: { step: BookStep }) {
  const quiet = !step.buys_list.length && !step.sells_list.length && !step.dividends_list.length && !step.risk_triggered.length && !step.skipped_list.length;
  return <>
    {step.buys_list.map((b, i) => <p key={`b${i}`}><span className="mr-1.5 text-3">买入</span>{b.name}<span className="ml-1 font-mono text-micro text-3">{b.code}</span> <span className="num">{price(b.price)} × {b.shares}</span> <span className="text-micro text-3">{b.at} · {b.strategy_name}</span></p>)}
    {step.sells_list.map((x, i) => <p key={`s${i}`}><span className="mr-1.5 text-3">卖出</span>{x.name}<span className="ml-1 font-mono text-micro text-3">{x.code}</span> <span className="num">{price(x.price)} × {x.shares}</span> <span className={cn("num", toneOf(x.pnl))}>{fmtMoney(x.pnl, 0, true)}</span> <span className="text-micro text-3">{x.reason} · {x.at}</span></p>)}
    {step.dividends_list.map((d, i) => <p key={`d${i}`}><span className="mr-1.5 text-3">分红</span>{d.name ?? ""}<span className="ml-1 font-mono text-micro text-3">{d.code}</span> {dividendText(d)}</p>)}
    {step.risk_triggered.map((r, i) => <p key={`r${i}`}><span className="mr-1.5 text-3">风控</span>{stepRiskText(r)}</p>)}
    {step.skipped_list.length > 0 && <p className="text-3">没买成 {step.skipped_list.length} 只：{step.skipped_list.slice(0, 6).map((k) => `${k.name}，${k.reason}`).join("；")}{step.skipped_list.length > 6 ? `；其余 ${step.skipped_list.length - 6} 只略` : ""}</p>}
    {quiet && <p className="text-3">这一天没有买卖、分红和风控。</p>}
  </>;
}

/** 当时记下的和现在的账本为什么不一样：只说程序看得出来的那一层 */
function keptWhy(kept: KeptStep): string {
  if (!kept.same_rules) return `当时按 v${kept.version} 的规则和设置记的；现在的账本是按后来改过的规则或设置，从开始记账日重算出来的。`;
  if (!kept.same_engine) return "规则和设置没变：记账程序更新过，账本按新的口径重算了。";
  return "规则和设置没变：是行情后来更正或补齐（晚到的龙虎榜、分钟线、分红明细）之后重算出来的。";
}

/** 选中那天下面的一段：这一天的流水是当时记下的还是事后回放的；和当时记下的不一样时把当时那一份原样摆出来 */
function KeptDay({ kept, step }: { kept: KeptStep | null | undefined; step: BookStep }) {
  if (!kept) return <p className="text-micro text-3">这一天是事后回放出来的，没有当时的记录。</p>;
  const stamp = <>v{kept.version} · <When iso={kept.recorded_at} zone /> 记下，之后没有改写</>;
  if (kept.same || !kept.step) return <p className="text-micro text-3">这一天的流水是当时记下的（{stamp}），和现在的账本一致。</p>;
  return (
    <div className="mt-1.5 space-y-1 border-t border-line pt-1.5" role="group" aria-label={`${step.date} 当时记下的流水`}>
      <p className="text-micro"><span className="text-warn">和当时记下的不一样</span><span className="ml-2 text-3">当时记下的（{stamp}）</span></p>
      <p className="num text-2">总资产 {fmtMoney(kept.step.equity)}<span className="mx-1.5 text-3">当日盈亏</span><span className={toneOf(kept.step.day_pnl)}>{fmtMoney(kept.step.day_pnl, 0, true)}</span>
        <span className="ml-2 text-micro text-3">现在的账本：总资产 {fmtMoney(step.equity)}，当日盈亏 {fmtMoney(step.day_pnl, 0, true)}</span></p>
      <StepLines step={kept.step} />
      <p className="text-micro text-3">{keptWhy(kept)}</p>
    </div>
  );
}

/**
 * 逐日流水：账本每个交易日一行（资金曲线的一个点，买入、卖出、没买成、分红、风控折成笔数）。
 * 点一行看那一天的完整账本；选中那天的买卖、分红和风控明细写在表下面。
 * 「记录」一栏：这一天的流水是当时记下的（过了当天不再改写）、重算后和当时记下的不一样，还是事后回放出来的。
 */
export function BookSteps({ rows, step, kept, selected, full, onDate }: { rows: BookStepRow[]; step: BookStep | null; kept?: KeptStep | null; selected: string | null; full: readonly string[]; onDate: (date: string) => void }) {
  const list = [...rows].reverse();
  const recorded = keptSummary(rows);
  return (
    <Panel title={<span className="inline-flex items-center gap-2">逐日流水<SimTag /></span>} meta={<span className="num">{rows.length} 个交易日{recorded ? ` · 当时记下 ${recorded.days} 天` : ""} · 点一行看那一天的账本</span>} dense>
      <div className="max-h-80 overflow-auto">
        <table className="num w-full min-w-[880px] text-caption">
          <thead className="sticky top-0 bg-panel"><tr className="border-b border-line text-micro text-3">
            <th className="px-3 py-1.5 text-left font-normal">交易日</th>
            <th className="px-2 py-1.5 text-left font-normal"><span className="inline-flex items-center gap-1">记录<InfoButton label="「记录」一栏是什么意思">{KEPT_NOTE}</InfoButton></span></th>
            <th className={TH}>总资产</th><th className={TH}>当日盈亏</th><th className={TH}>仓位</th><th className={TH}>持有</th>
            <th className={TH}>买入</th><th className={TH}>卖出</th><th className={TH}>没买成</th><th className={TH}>分红</th><th className={TH}>风控</th><th className={cn(TH, "pr-3")}>次日上限</th>
          </tr></thead>
          <tbody>{list.map((r) => {
            const can = full.includes(r.date);
            return (
              <tr key={r.date} aria-selected={r.date === selected} onClick={can ? () => onDate(r.date) : undefined} title={can ? "看这一天的账本" : "这一天只留了流水，完整账本只留最近 250 天"}
                className={cn("border-b border-line last:border-0", can && "cursor-pointer hover:bg-layer", r.date === selected && "bg-selected")}>
                <td className="whitespace-nowrap px-3 py-1.5 text-left text-2">{can ? <button type="button" aria-pressed={r.date === selected} className="hover:text-accent">{r.date}</button> : r.date}</td>
                <td className={cn("whitespace-nowrap px-2 py-1.5 text-left text-micro", r.kept === "changed" ? "text-warn" : r.kept ? "text-2" : "text-3")}>{KEPT_TEXT[r.kept ?? "none"]}</td>
                <td className={cn(TD, "text-1")}>{fmtMoney(r.equity)}</td>
                <td className={cn(TD, "whitespace-nowrap", toneOf(r.day_pnl))}>{fmtMoney(r.day_pnl, 0, true)}{r.day_return_pct !== undefined && <span className="ml-1 text-micro">{fmtPct(r.day_return_pct, 2, true)}</span>}</td>
                <td className={cn(TD, "text-2")}>{fmtPct(r.position_pct, 1)}</td>
                <td className={cn(TD, "text-2")}>{r.holdings}</td>
                <td className={cn(TD, r.buys ? "text-1" : "text-3")}>{r.buys}</td>
                <td className={cn(TD, r.sells ? "text-1" : "text-3")}>{r.sells}</td>
                <td className={cn(TD, r.skipped ? "text-2" : "text-3")}>{r.skipped}</td>
                <td className={cn(TD, r.dividends ? "text-1" : "text-3")}>{r.dividends ? fmtMoney(r.dividends, 2) : "0"}</td>
                <td className={cn(TD, r.risk ? "text-1" : "text-3")}>{r.risk}</td>
                <td className={cn(TD, "whitespace-nowrap pr-3 text-2")}>{r.next_cap === undefined ? "—" : percentage(r.next_cap)}{r.next_no_new && <span className="ml-1 text-micro text-warn">不开新仓</span>}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      {step && (
        <div className="space-y-1 border-t border-line px-3 py-2 text-caption text-2" aria-label={`${step.date} 的流水`}>
          <p className="text-micro text-3"><span className="num">{step.date}</span> 这一天</p>
          <StepLines step={step} />
          <KeptDay kept={kept} step={step} />
        </div>
      )}
    </Panel>
  );
}


/**
 * 当时留存的计划永远按留存时的版本展示（当晚数据补齐时可能换一次，过了当天不再改写）。
 * 次日核对优先拿当时留下的那一对（前一天的计划、这一天的流水），账本后来重算过也不影响；没有这一对，才看现在的账本：规则、原计划都没变才核对。
 */
export function ModePlanReview({ day, onDate, indicators }: {
  day: ModeBookDay; onDate: (d: string) => void; indicators: readonly Indicator[];
}) {
  const { original, prior, date } = day;
  if (!original && !prior) return null;
  const paired = !!prior?.paired && !!day.kept;
  // 当时记下的和现在的账本一样时不另带原件
  const step = (paired && day.kept?.step) || day.step;
  const after = paired ? original?.plan : day.sim?.plan;
  const comparable = prior && step && step.date === date && (paired || (prior.matches && !prior.changed)) &&
    prior.plan.based_on < step.date && day.calendar?.[day.calendar.indexOf(step.date) - 1] === prior.plan.based_on;
  const rows = comparable && prior && step ? prior.plan.candidates.map((c) => {
    const same = (x: { code: string; event_date: string; strategy: number }) =>
      x.code === c.code && x.strategy === c.strategy && x.event_date === c.event_date;
    const buy = step.buys_list.find(same);
    const skip = step.skipped_list.find(same);
    const deferred = after?.candidates.some((x) => same(x) && x.deferred);
    const status = buy ? "已模拟成交" : skip ? "未成交" : deferred ? "顺延" : "待核实";
    const reason = buy ? `${buy.at} · ${fmtMoney(buy.amount, 2)} 元${buy.capacity_limited ? " · 容量缩量" : ""}`
      : skip?.reason || (deferred ? "保留原信号" : "无对应流水");
    return { c, status, reason, filled: !!buy };
  }) : [];
  const next = date && day.calendar?.includes(date) ? day.calendar[day.calendar.indexOf(date) + 1] : null;
  return <Panel title="原计划与次日复核" dense meta={original ? <span className="num" title={original.snapshot ? `行情快照 ${original.snapshot} · 引擎 ${original.engine}` : undefined}>
    留存 v{original.version} · {original.source === "legacy" ? "旧账本 · 日期未记录" :
    <>{original.source === "replay" ? "历史回放" : "截至最新行情"} · <When iso={original.recorded_at} zone /></>}
    {original.snapshot?.startsWith("legacy-") && " · 旧数据标识 · 无法精确复现"}
  </span> : "仅保留流水"}>
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 px-3 py-2 text-caption">
      {prior ? <button type="button" className="num text-accent hover:underline" onClick={() => onDate(prior.plan.based_on)}>
        {prior.plan.based_on} 计划 · v{prior.version}
      </button> : <span className="text-3">未留存上一交易日计划</span>}
      {prior && (comparable ? <span className="num text-2">{paired ? "按当时记下的流水核对" : prior.source === "replay" ? "回放核对" : "流水核对"} · {rows.length} 只候选 → {rows.filter((r) => r.filled).length} 笔模拟成交</span>
        : <span className="text-warn">账本重算过，当时的计划和流水没有都留着，无法核对。</span>)}
      {next && day.dates.includes(next) ? <button type="button" onClick={() => onDate(next)} className="num ml-auto text-accent hover:underline">查看 {next} 复核 →</button>
        : <span className="ml-auto text-3">本日计划待下个交易日核对</span>}
    </div>
    {!!rows.length && <details className="border-t border-line px-3 py-2 text-caption text-2">
      <summary className="cursor-pointer hover:text-1">逐只核对计划金额、成交与落选原因</summary>
      <ul className="mt-1.5">{rows.map(({ c, status, reason, filled }) => <li key={c.order} className="grid grid-cols-2 items-center gap-1 border-t border-line py-2 sm:grid-cols-[1.5fr_1.2fr_1fr_2fr]">
        <div><StockLink code={c.code} name={c.name} meta={{ date: c.event_date }} />
          <span className="block text-micro text-3">{sourceText(c)}</span></div>
        <span className="num">计划 {fmtMoney(c.planned_amount, 2)} 元</span>
        <span className={filled ? "text-accent" : "text-2"}>{status}</span>
        <span className="num text-3">{reason}</span>
      </li>)}</ul>
    </details>}
    {original && (original.changed || !original.matches || !day.sim) && <details className="border-t border-line px-3 py-2 text-caption text-2">
      <summary className="cursor-pointer text-warn">{day.sim ? "下方为重算结果" : "只有当时留存的计划"} · 展开当时留存的原件 v{original.version}</summary>
      <ModePlan sim={{ plan: original.plan }} latest={false} source={`当时留存 · 模式 v${original.version}`} indicators={indicators} />
    </details>}
  </Panel>;
}
