/**
 * 交易记录 · 分析（原「个人报告」+「盈亏分析」合成一页，2026-12-21）。先结论后明细：
 * 个人交易分析报告的总数和几条发现 → 亏得最多的几种情况、回撤、曲线、各种分组 → 逐组拆开、逐笔核对。
 * 🔴 只统计自己的历史行为，不预测、不给下一笔建议；个人 AI 深度报告仍是逐次授权（TradeAnalysis），入口不变。
 */
import type { AttributionView, EnvView, ExcursionView, JournalView } from "@/lib/journal";
import { LossSections } from "./LossTab";
import { PersonalReport } from "./PersonalReport";
import type { EntryView } from "./tradeProfile";
import type { Load } from "./useJournal";

type Ready = Extract<JournalView, { available: true }>;

export function AnalysisTab({ v, entry, env, excursion, attribution, hide, batch, onImport }: {
  v: Ready; entry: Load<EntryView>; env: Load<EnvView>; excursion: Load<ExcursionView>; attribution: Load<AttributionView>;
  hide: boolean; batch?: string[]; onImport: () => void;
}) {
  const whole = v.rows.length ? <LossSections v={v} env={env} excursion={excursion} attribution={attribution} hide={hide} /> : null;
  return <PersonalReport rows={v.rows} entry={entry} hide={hide} batch={batch} onImport={onImport} middle={whole} />;
}
