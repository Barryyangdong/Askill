/**
 * 战法清单每一行底下的一行表现读数，挑战法时不用一条条点开。
 * 系统战法用同一区间、同一费用的系统回测，不标红绿；自己的战法用这个版本最近一次回测，区间写在行里，照常标红绿。
 * 隐私模式不显示。
 */
import { InfoButton } from "@/components/ui/InfoButton";
import { LOW_SAMPLE_N, fmtPct, rangeLabel, toneOf, type RunSummary } from "@/lib/tactics";
import { HistorySpark, comparisonPeriod, comparisonSettings, historyCaution, type ComparisonRow, type presetResult } from "./TacticHistory";
import "./tacticReading.css";

type Reading = { fixed?: ReturnType<typeof presetResult>; last: RunSummary | null };

export function TacticReading({ card, hide }: { card: Reading; hide?: boolean }) {
  if (hide) return null;
  const { fixed, last } = card;
  if (fixed) {
    const caution = historyCaution(fixed);
    return <span className="trd num" title={`系统回测 ${comparisonPeriod}`}>
      <HistorySpark result={fixed}/>
      <span>平仓 {fixed.closed} 笔</span>
      {caution && <span className="text-warn">{caution}</span>}
    </span>;
  }
  if (last?.status === "running") return <span className="trd">回测中</span>;
  const s = last?.status === "done" ? last.stats : null;
  if (last && s) {
    const value = s.nav_return_pct ?? null;
    // 累计收益算不出来时（遇到行情缺口、除权算不清）报告里的已平仓笔数是 0 不是空：那时按逐笔样本的笔数写
    const count = value === null ? s.n : s.nav_closed ?? s.n;
    return <span className="trd num">
      {value === null ? <span>每笔平均 <b className={toneOf(s.avg_return)}>{fmtPct(s.avg_return, 2, true)}</b></span>
        : <b className={toneOf(value)}>{fmtPct(value, 2, true)}</b>}
      <span>{rangeLabel(last.settings.range)}</span>
      <span>{value === null ? "样本" : "平仓"} {count} 笔</span>
      {count < LOW_SAMPLE_N && <span className="text-warn">样本少</span>}
    </span>;
  }
  if (last) return <span className="trd text-warn">上次没跑成</span>;
  return <span className="trd">未回测</span>;
}

/**
 * 系统战法那一组读数的来历：哪段区间、几条是照这段行情挑过条件的、没挑过的同期多少。
 * 战法清单、模式里添加战法、新建战法的模板都用这一段。
 */
export function ReadingBasis({ rows }: { rows: readonly ComparisonRow[] }) {
  const shown = rows.filter(r => r.result);
  if (!shown.length) return null;
  const tuned = shown.filter(r => r.preset.experimental).length;
  const plain = shown.filter(r => !r.preset.experimental && !r.preset.archived)
    .map(r => ({ name: r.preset.tactic.name, value: fmtPct(r.result!.return_pct, 2, true) }));
  const { commission_bps, slippage_pct } = comparisonSettings;
  return <div className="trd-basis num">
    <p>系统回测 <span className="whitespace-nowrap">{comparisonPeriod}</span></p>
    {tuned > 0 && <p className="text-2">
      {tuned} 条照这段行情挑过条件，收益偏高{plain[0] && `；没挑过的${plain[0].name}同期 ${plain[0].value}`}。
      <InfoButton label="读数的来历" align="end" described>
        这 {tuned} 条是从一千多组条件里、照这段行情挑出来的，所以多数为正，不代表以后还能这样。
        {plain.length > 0 && `没挑过的原始规则同期：${plain.map(p => `${p.name} ${p.value}`).join("、")}。`}
        读数用同一段日期、同一套费用（佣金万 {commission_bps}、滑点 {slippage_pct}%）。带提醒的排在后面，不按收益高低排。
      </InfoButton>
    </p>}
  </div>;
}
