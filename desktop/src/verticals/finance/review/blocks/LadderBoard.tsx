/**
 * 连板天梯（横向梯队，参考开盘啦）：高位在左，5板 → 4板 → 3板 → 2板 → 首板，每格是股票徽章。
 * 昨天在下一层、今天没接上的（断板）放在它没够到的那一层，灰色加删除线，悬停看去向（跌停 / 炸板 / 没涨停）和涨跌幅。
 * 下面接晋级漏斗。口径和 BoardLadderPanel 同一套（东财连板数，反包从 1 重新数）。
 */
import { CohortButton } from "@/shortline/CohortReview";
import type { Panel as DataPanel } from "@/shortline/api";
import type { BoardLadderResult, LadderFell, LadderLevel, LadderStock } from "@/shortline/types";
import { hhmm, safeArray, signed, yi } from "@/shortline/format";
import { DataState } from "@/components/ui/DataState";
import { MarketBadge } from "@/components/ui/MarketBadge";
import { Panel } from "@/components/ui/Panel";
import { cn } from "@/lib/utils";
import { promotionFunnel, type FunnelStep } from "../funnel";
import { useFold } from "../useFold";
import { useBoardExpanded } from "../panelVariant";
import { InfoTip } from "./InfoTip";
import { useMarketSelection } from "@/components/MarketSelection";
import { StockLink } from "@/components/StockLink";

const CALIBER = "板数 = 东财涨停池的连板数;断板后又涨停(反包)从 1 重新数,标「N天M板」。"
  + "每层表头的「2进3 2/5」= 昨天 2 板的 5 只里今天升到 3 板的有 2 只。"
  + "灰色删除线 = 昨天在下一层、今天没接上的,悬停看去向:跌停 / 炸板(盘中封过又打开)/ 没涨停。"
  + "同一层按首次封板时间从早到晚排;「炸N」= 当天开板 N 次。题材是同花顺涨停揭秘的编辑归因。";
const FIRST_SHOWN = 30;
const FELL_SHOWN = 6;

function stockTitle(s: LadderStock): string {
  const tags = safeArray<string>(s.tags).filter(Boolean);
  return [
    `${s.name} ${s.code} · ${s.label}${s.board && s.board !== "10cm" ? ` · ${s.board}` : ""}`,
    `首封 ${hhmm(s.first_seal)} · 最后封板 ${hhmm(s.last_seal)} · ${s.broken_times === null ? "开板次数缺" : `炸板 ${s.broken_times} 次`}`,
    `封单 ${yi(s.seal_fund)} · 成交额 ${yi(s.amount)}`,
    ...(tags.length ? [`题材 ${tags.join(" · ")}`] : []),
    `涨停原因:${s.reason || "没取到"}`,
  ].join("\n");
}

function StockBadge({ s }: { s: LadderStock }) {
  return (
    <li className="ladder-chip" title={stockTitle(s)}>
      <StockLink code={s.code} name={s.name} className="truncate" meta={{ boards: s.boards, reason: s.reason || null, themes: safeArray<string>(s.tags).filter(Boolean) }} />
      <span className="num shrink-0 text-micro text-3">{hhmm(s.first_seal)}</span>
      {(s.broken_times ?? 0) > 0 && <span className="shrink-0 text-micro text-warn">炸{s.broken_times}</span>}
      {s.rebound && <span className="shrink-0 text-micro text-warn">{s.label}</span>}
    </li>
  );
}

function FellBadge({ f }: { f: LadderFell }) {
  const why = `${f.name} ${f.code} · 昨天 ${f.prev_label} · 今天${f.outcome}${f.ret != null ? ` ${signed(f.ret)}` : ""}`;
  return (
    <li className="ladder-chip ladder-chip-fell" title={why} aria-label={`断板：${why}`}>
      <StockLink code={f.code} name={f.name} className="truncate line-through" />
      <span className="shrink-0 text-micro">{f.outcome === "没涨停" ? signed(f.ret) : f.outcome}</span>
    </li>
  );
}

function LevelColumn({ lv, prevOk, step, first }: { lv: LadderLevel; prevOk: boolean; step?: FunnelStep; first?: boolean }) {
  const [folded, setAll] = useFold("review:ladder-first", false);
  // 沉浸式里放大的面板：首板直接全部列出
  const expanded = useBoardExpanded();
  const all = folded || expanded;
  const stocks = safeArray<LadderStock>(lv.stocks);
  const fell = safeArray<LadderFell>(lv.fell);
  const picked = useMarketSelection();
  const limit = picked ? 14 : FIRST_SHOWN;
  // Keep the order within each tier while bringing linked names into the compact list.
  const priority = ({code}:{code:string}) => picked?.stock?.code === code ? 2 : picked?.related.has(code) ? 1 : 0;
  const linked = picked?.stock || picked?.theme;
  const sorted = linked ? [...stocks].sort((a,b)=>priority(b)-priority(a)) : stocks;
  const sortedFell = linked ? [...fell].sort((a,b)=>priority(b)-priority(a)) : fell;
  const shown = first && !all ? sorted.slice(0, limit) : sorted;
  const promo = lv.boards > 1 && step ? (step.base == null ? (prevOk ? null : "昨天没取到") : `${lv.boards - 1}进${lv.boards} ${step.promoted ?? "—"}/${step.base}`) : null;
  return (
    <section className={cn("ladder-col", first && "ladder-col-first")} aria-label={`${lv.boards === 1 ? "首板" : `${lv.boards}板`} ${stocks.length} 只`}>
      <header className="ladder-col-head">
        <MarketBadge kind="board" n={lv.boards} />
        <span className="num text-body font-semibold text-1">{stocks.length}</span>
        {promo && <span className="num ml-auto truncate text-micro text-3" title="晋级：昨天下一层升上来的 / 昨天下一层的只数">{promo}{step?.rate != null && <span className="ml-1 text-2">{Math.round(step.rate * 100)}%</span>}</span>}
      </header>
      {stocks.length === 0 && fell.length === 0 ? <p className="px-2 py-1.5 text-caption text-3">断层</p> : (
        <ul className={cn("ladder-chips", first && "ladder-chips-first")}>
          {shown.map(s => <StockBadge key={s.code} s={s} />)}
          {sortedFell.slice(0, FELL_SHOWN).map(f => <FellBadge key={`fell-${f.code}`} f={f} />)}
          {fell.length > FELL_SHOWN && <li className="ladder-chip ladder-chip-fell" title={sortedFell.slice(FELL_SHOWN).map(f => `${f.name} ${f.outcome}${f.ret != null ? ` ${signed(f.ret)}` : ""}`).join("\n")}>
            <span className="truncate">另 {fell.length - FELL_SHOWN} 只断板</span>
          </li>}
        </ul>
      )}
      {first && stocks.length > limit && !expanded && (
        <button type="button" onClick={() => setAll(!all)} aria-expanded={all} className="mx-2 mb-2 h-7 rounded px-2 text-caption text-2 hover:bg-layer hover:text-1">
          {all ? "收起" : `展开全部 ${stocks.length} 只`}
        </button>
      )}
    </section>
  );
}

/** 晋级漏斗：首板 → 2板 → 3板 …，条长按只数开方，晋级率标在每一级 */
export function PromotionFunnel({ steps }: { steps: FunnelStep[] }) {
  if (steps.length < 2) return null;
  return (
    <ol className="funnel" aria-label="晋级漏斗">
      {steps.map(s => (
        <li key={s.boards} className="funnel-step">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-caption text-2">{s.label}</span>
            <span className="num text-title font-semibold text-1">{s.count}</span>
          </div>
          <div className="funnel-track"><div className="funnel-bar" style={{ width: `${Math.round(s.width * 100)}%` }} /></div>
          <div className="num mt-1 h-4 text-micro text-3">
            {s.boards === 1 ? "今日首板" : s.rate == null ? `${s.boards - 1}进${s.boards} —` : <>{s.boards - 1}进{s.boards} <span className="text-1">{Math.round(s.rate * 100)}%</span> <span>{s.promoted}/{s.base}</span></>}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function LadderBoard({ p }: { p: DataPanel<BoardLadderResult> }) {
  const r = p.state === "done" ? p.result : null;
  const lad = r?.ladder;
  const levels = safeArray<LadderLevel>(lad?.levels);
  const steps = promotionFunnel(levels, 8);
  const byBoards = new Map(steps.map(s => [s.boards, s]));
  const prevOk = lad?.prev_available !== false;
  // 高位在左；中间断层补一列
  const top = levels.length ? Math.max(...levels.map(l => l.boards)) : 0;
  const cols: LadderLevel[] = [];
  for (let k = top; k >= 1; k--) cols.push(levels.find(l => l.boards === k) ?? { boards: k, stocks: [], fell: [], base: null, promoted: null, rate: null });
  return (
    <Panel id="review-ladder" className="mb-2 scroll-mt-24" dense
      title={<span className="inline-flex items-center gap-1">连板天梯 <InfoTip label="天梯口径">{CALIBER}</InfoTip></span>}
      actions={r?.date && lad?.available && levels.length > 0 && r.settled !== false ? <CohortButton day={r.date} /> : undefined}
      meta={lad?.available ? `涨停 ${lad.total_limit_up ?? "—"} · 连板 ${lad.consec_count ?? "—"} · 最高 ${lad.highest ?? "—"} 板${r?.prev_date ? ` · 对比 ${r.prev_date.slice(5)}` : ""}` : undefined}>
      {p.state === "loading" ? <div className="p-3"><DataState loading skeleton="table" rows={4} /></div>
        : !r ? <div className="p-3"><DataState error={p.why || "原因不明"} errorTitle="连板天梯没取到" /></div>
        : !lad?.available ? <div className="p-3"><DataState status="empty" emptyText={`连板天梯没取到：${lad?.reason || "原因不明"}`} /></div>
        : levels.length === 0 ? <div className="p-3"><DataState status="empty" emptyText="这一天没有涨停股" /></div>
        : <>
          {!prevOk && <p role="status" className="px-3 pt-2 text-caption text-warn">{lad.prev_note || "前一交易日的涨停池没取到"}：只列今天各层的名单，晋级和断板算不了。</p>}
          <div className="ladder-grid" style={{ ["--ladder-cols" as string]: Math.max(1, cols.length - 1) }}>
            {cols.map(lv => <LevelColumn key={lv.boards} lv={lv} prevOk={prevOk} step={byBoards.get(lv.boards)} first={lv.boards === 1} />)}
          </div>
          <div className="border-t border-line px-3 py-3">
            <h4 className="mb-2 text-caption font-medium text-2">晋级漏斗</h4>
            <PromotionFunnel steps={steps} />
          </div>
        </>}
    </Panel>
  );
}
