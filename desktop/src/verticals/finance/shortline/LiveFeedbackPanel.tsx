/**
 * 盯盘「昨日涨停 · 分板位反馈」：复盘「昨日强势股分板位反馈」那张格子的实时版，从 09:15 集合竞价起每 3 秒跟着报价变。
 * 计算在 liveFeedback.ts；格子画法和复盘同一个（FeedbackGrid），列名按时段换。看板、全屏看板用 LiveFeedbackPanel，
 * 今日速览用 LiveFeedbackBody 的精简版（只有格子，明细去盯盘看）。股票名点开全站个股抽屉。
 */
import { useMemo } from "react";
import { DataState } from "@/components/ui/DataState";
import { Panel } from "@/components/ui/Panel";
import { FeedbackGrid } from "./ReviewBreakdowns";
import { BoardTip } from "./watchBoardBits";
import { FEEDBACK_LABELS, FEEDBACK_STAGE_TEXT, liveFeedback, type LiveFeedback } from "./liveFeedback";
import type { WatchView } from "./watchTypes";

export const LIVE_FEEDBACK_TITLE = "昨日涨停 · 分板位反馈";

export const LIVE_FEEDBACK_CALIBER = "昨日涨停股按昨日板位分行（首板、2板…），看此刻各落在哪一档，和复盘里「昨日强势股分板位反馈」同一套分档。"
  + "集合竞价按竞价价位分：涨停 / 高开 / 平低开 / 低开超 5% / 跌停，最后一列是高开率（含竞价涨停）；09:20 前还能撤单，价位会变。"
  + "盘中按此刻价位分，晋级率 = 此刻在涨停价的只数 ÷ 有报价的只数，收盘前会变。"
  + "收盘后按收盘价；17:00 涨停池定稿后，复盘那张按涨停池成员算晋级，以那张为准。"
  + "涨停、跌停按当天的涨跌停价判，收盘后按涨停、炸板、跌停名单核对，和复盘同一口径。板位旁边是昨日涨停的只数；还没有当天报价的票不进格子，单独写出只数。"
  + "不含昨日炸板的票。已经发生的市场现象，不是买卖建议。";

/** 格子上面那一行小字：按什么价分的、会不会变 */
export function feedbackNote(f: LiveFeedback, clock: string | null | undefined): string {
  if (f.frozen) return `休市 · ${f.date} 收盘价`;
  if (f.stage === "auction") return (clock ?? "") < "09:20" ? "按竞价价位 · 09:20 前还能撤单，价位会变" : "按竞价价位";
  if (f.stage === "live") return "按此刻价位 · 收盘前会变";
  return "按收盘价 · 晋级以 17:00 定稿后的复盘为准";
}

/** 只有正文（今日速览的卡片、看板格子都包着它） */
export function LiveFeedbackBody({ f, clock, compact = false }: { f: LiveFeedback; clock?: string | null; compact?: boolean }) {
  if (f.stage === "pre") {
    return <div className="text-caption">
      <p className="text-2">09:15 集合竞价开始后，按竞价价位分档。</p>
      <ul className="num mt-2 flex flex-wrap gap-x-4 gap-y-1 text-2" aria-label="昨日涨停板位分布">
        {f.tiers.map(t => <li key={t}>{t} <span className="font-medium text-1">{f.totals[t]}</span> 只</li>)}
      </ul>
    </div>;
  }
  const labels = FEEDBACK_LABELS[f.stage];
  return <div className={compact ? "" : "flex h-full min-h-0 flex-col"}>
    <p className="num mb-1.5 text-caption text-3" role="status">{feedbackNote(f, clock)}
      {f.missing > 0 && <span className="text-warn"> · {f.missing} 只还没有{f.stage === "auction" ? "竞价" : "当天"}报价，没进格子</span>}
      {f.inferred > 0 && <span> · 涨跌停 {f.inferred} 只按幅度推算</span>}
    </p>
    {f.priced === 0
      ? <p className="py-1 text-caption text-3">{f.stage === "auction" ? "竞价报价还没到。" : "还没有当天报价。"}</p>
      : <div className={compact ? "" : "min-h-0 flex-1"}>
        <FeedbackGrid key={f.date + f.stage} tiers={f.tiers} matrix={f.matrix} details={compact ? [] : f.details}
          labels={labels.cols} rateLabel={labels.rate} totals={f.totals} fill={!compact} />
      </div>}
  </div>;
}

/** 看板、全屏看板里的面板 */
export function LiveFeedbackPanel({ v }: { v: WatchView | null }) {
  const f = useMemo(() => liveFeedback(v), [v]);
  const tip = <BoardTip label={LIVE_FEEDBACK_TITLE + "的口径"}>{LIVE_FEEDBACK_CALIBER}</BoardTip>;
  if (!v || (v.preparing && !v.ladder)) return <Panel title={LIVE_FEEDBACK_TITLE}><DataState loading rows={4} skeleton="table" /></Panel>;
  if (!v.ladder) return <Panel title={LIVE_FEEDBACK_TITLE} actions={tip}><DataState status="empty" emptyText="昨日梯队这次没取到。" /></Panel>;
  if (!f) return <Panel title={LIVE_FEEDBACK_TITLE} actions={tip}><DataState status="empty" emptyText="梯队和行情不是同一个交易日的，暂不显示。" /></Panel>;
  if (!f.total) return <Panel title={LIVE_FEEDBACK_TITLE} actions={tip}><DataState status="empty" emptyText="上一交易日没有涨停股。" /></Panel>;
  return (
    <Panel title={LIVE_FEEDBACK_TITLE} actions={tip} className="live-feedback-panel" bodyClassName="live-feedback-body"
      meta={<span className="num">{f.sample_date} 涨停 {f.total} 只 · {f.frozen ? "休市" : FEEDBACK_STAGE_TEXT[f.stage]}</span>}>
      <LiveFeedbackBody f={f} clock={v.clock} />
    </Panel>
  );
}
