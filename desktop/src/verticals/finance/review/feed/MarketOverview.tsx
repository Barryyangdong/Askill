import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Sparkles, Activity, ListTree, ChartBar, Crosshair } from "lucide-react";
import { useRef, useState, useId } from "react";
import { useAiDraft } from "../../../../core/ai/pageContext";
import { useMarketSelection } from "@/components/MarketSelection";
import { StockLink } from "@/components/StockLink";
import { rhythmQuery } from "@/components/ReviewSentimentRhythm";
import { useTradingDay } from "@/lib/tradingDay";
import { hhmm } from "@/shortline/format";
import type { TodayPanels } from "@/shortline/TodayTab";
import type { LadderLevel, ThemeNode } from "@/shortline/types";
import { cyclePoints } from "../../atlas/review";
import { InfoTip } from "../blocks/InfoTip";
import { useLimitSeries, type LimitPoint } from "../useReviewExtras";
import { MarketSignals, TopicMap } from "./MarketSignals";
import "./marketOverview.css";
import "./marketSignals.css";

interface Observation {
  date: string;
  score: number | null;
  up: number | null;
  down: number | null;
}

type Scores = ReadonlyArray<Pick<Observation, "date" | "score">>;
/** 按交易日对齐，少一日的序列不能把下一天的柱子挪到当天。 */
export function alignSeries(day: string, scores: Scores, limits: readonly LimitPoint[]): Observation[] {
  const values = new Map<string, Observation>();
  const at = (date: string): Observation => values.get(date) ?? { date, score: null, up: null, down: null };
  for (const { date, score } of scores) if (date <= day) values.set(date, { ...at(date), score });
  for (const { date, up, down } of limits) if (date <= day) values.set(date, { ...at(date), up, down });
  return [...values.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-15);
}

export function HistoryPlot({ rows, relative, select }: {
  rows: Observation[]; relative: boolean; select: (date: string) => void;
}) {
  const gradient = useId();
  const [hover, setHover] = useState<string>();
  const current = rows.find(r => r.date === hover) ?? rows.at(-1);
  if (!current) return null;
  const top = Math.max(...rows.map(r => Math.max(r.up ?? 0, r.down ?? 0)));
  const interval = top > 200 ? 25 : top > 40 ? 5 : 1;
  const ceiling = Math.max(1, Math.ceil(top / (4 * interval))) * 4 * interval;
  const scores = rows.flatMap(r => r.score == null ? [] : [r.score]);
  const max = relative ? Math.max(...scores, 1) : 100;
  const min = relative ? Math.min(...scores, 0) : 0;
  const y = (n: number) => 100 - (n - min) / (max - min) * 100;
  const x = (i: number) => (i + .5) / rows.length * 100;
  const width = Math.min(1.6, 26 / rows.length);
  const path = rows.map(({ score }, i) => score == null ? "" : (rows[i - 1]?.score == null ? "M" : "L") + x(i) + " " + y(score)).join(" ");
  const describe = (r: Observation) => [r.date, (relative ? "相对分 " : "情绪分 ") + (r.score ?? "缺测"), "涨停 " + (r.up ?? "缺测"), "跌停 " + (r.down ?? "缺测")].join(" · ");
  return <>
    <div className="mo-legend">
      <span>{current.date.slice(5)}</span>
      <span className="text-accent">{relative ? "相对分" : "情绪分"} {current.score ?? "—"}</span>
      <span className="text-up">涨停 {current.up ?? "—"}</span><span className="text-down">跌停 {current.down ?? "—"}</span>
    </div>
    <div className="mo-chart" onPointerLeave={() => setHover(undefined)}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="100" gradientUnits="userSpaceOnUse">
          <stop stopColor="hsl(var(--accent))" stopOpacity=".22"/><stop offset="100%" stopColor="hsl(var(--accent))" stopOpacity="0"/>
        </linearGradient></defs>
        {rows.map((r,i)=>{const prev=rows[i-1]?.score;
          return r.score!=null && prev!=null && <path key={r.date} fill={"url(#"+gradient+")"}
            d={`M${x(i-1)} 100V${y(prev)}L${x(i)} ${y(r.score)}V100Z`}/>})}
        {[0, 25, 50, 75, 100].map(n => <path key={n} d={'M0 ' + n + 'H100'} stroke="currentColor" vectorEffect="non-scaling-stroke" />)}
        {rows.map((r, i) => <g key={r.date}>
          {[r.up, r.down].map((n, j) => n == null ? null :
            <rect key={j} x={x(i) + (j ? .15 : -width - .15)} y={100 - n / ceiling * 100} width={width} height={n / ceiling * 100}
              fill={j ? "hsl(var(--down))" : "hsl(var(--up))"} opacity=".8" />)}
        </g>)}
        <path fill="none" d={path} stroke="hsl(var(--accent))" strokeWidth="1.8" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {[0, 1, 2, 3, 4].map(i => <div className="mo-scale" key={i} style={{ bottom: i * 25 + "%" }}>
        <span>{Number((min + (max - min) * i / 4).toFixed(3))}</span><span>{ceiling * i / 4}</span>
      </div>)}
      {rows.map((r, i) => <button key={r.date} type="button" aria-label={describe(r) + " · 打开当日复盘"}
        className="mo-point" data-at={r === current || undefined} style={{ left: (i / rows.length * 100) + "%", width: 100 / rows.length + "%" }}
        onPointerEnter={() => setHover(r.date)} onFocus={() => setHover(r.date)} onBlur={() => setHover(undefined)}
        onClick={() => select(r.date)}>
        {r.score != null && <i style={{ top: y(r.score) + "%" }} />}
      </button>)}
      <div className="mo-days">{rows.filter((_, i) => i === 0 || i === rows.length - 1 || (rows.length >= 5 && i === Math.floor(rows.length / 2))).map(r => <span key={r.date}>{r.date.slice(5)}</span>)}</div>
    </div>
  </>;
}

function Trend({ day, cycle }: { day: string; cycle: TodayPanels["cycle"] }) {
  const td = useTradingDay();
  const [useCycle, setUseCycle] = useState(false);
  const { data, isPending, refetch } = useQuery(rhythmQuery.options(day));
  const limits = useLimitSeries(day);
  const phase = cycle.state === "done" && cycle.result?.date === day ? cycle.result.cycle : undefined;
  const points = cyclePoints(phase, day);
  const available = points.some(p => p.y != null);
  const relative = useCycle && available;
  const series = relative ? points.map(p => ({ date: p.day, score: p.y })) : data?.series ?? [];
  const rows = alignSeries(day, series, limits.value ?? []);
  const loading = isPending || !limits.done;
  return <section className="mo-panel mo-trend">
    <div className="mo-head">
      <h3><Activity size={15} />{relative ? "情绪相对分" : "情绪与涨跌停"}<InfoTip label="图表口径">左轴为{relative ? "涨停池情绪相对分" : "市场情绪分"}，右轴为涨停与跌停家数。缺测保留空位。选中日期打开当日复盘。</InfoTip></h3>
      {available && <button type="button" className="mo-tool" onClick={() => setUseCycle(!useCycle)}>{relative ? "市场情绪" : "情绪相对分"}</button>}
    </div>
    {relative && phase?.trend && <small>{phase.trend}</small>}
    {rows.length ? <HistoryPlot rows={rows} relative={relative} select={td.setDate} />
      : loading ? <div className="skeleton h-40" aria-label="正在取历史读数" /> : null}
    {!loading && (!rows.length || rows.some(r => r.score == null || r.up == null || r.down == null)) &&
      <small>部分交易日读数缺失　<button type="button" onClick={() => { void refetch(); limits.retry(); }}>重试</button></small>}
  </section>;
}

export function LevelSummary({ levels, selected, day }: { levels: readonly LadderLevel[]; selected?: ThemeNode; day: string }) {
  const codes = new Set(selected?.members.map(m => m.code));
  const [all, setAll] = useState<number | null>(null);
  return <div className="mo-levels">{levels.map(level => {
    const members = [...level.stocks].sort((a,b) => Number(codes.has(b.code)) - Number(codes.has(a.code)));
    const expanded = all === level.boards;
    const preview = expanded ? members : members.slice(0, 3);
    return <div className="mo-level" key={level.boards}>
      <span className="mo-tier">{level.boards === 1 ? "首" : level.boards}板</span><strong>{members.length}</strong>
      <div>{preview.map(s => <StockLink key={s.code} code={s.code} name={s.name} className={codes.has(s.code) ? "mo-hit" : ""}
        meta={{ date: day, boards: s.boards, reason: s.reason, themes: s.tags }} />)}
        {members.length > 3 && <button type="button" aria-expanded={expanded} aria-label={(expanded ? "收起" : "展开") + level.boards + " 板个股"}
          onClick={() => setAll(expanded ? null : level.boards)}>{expanded ? "收起" : "+" + (members.length - 3)}</button>}
      </div>
    </div>;
  })}</div>;
}

export function TopicExplorer({ day, panels, onThemes, showLadderLink = true }: { day: string; showLadderLink?: boolean; panels: TodayPanels; onThemes: (tag?: string) => void }) {
  const [tag, setTag] = useState<string>();
  const selection = useMarketSelection();
  const detail = useRef<HTMLElement>(null);
  const draft = useAiDraft();
  const { themes, ladder } = panels;
  const tree = themes.state === "done" && themes.result?.date === day ? themes.result.tree : undefined;
  const board = ladder.state === "done" && ladder.result?.date === day ? ladder.result.ladder : undefined;
  const rows = (tree?.available ? tree.themes ?? [] : []).filter(t => t.limit_up > 0).sort((a,b) => b.limit_up - a.limit_up).slice(0, 10);
  const levels = (board?.available ? board.levels ?? [] : []).filter(l => l.stocks.length).sort((a,b) => b.boards - a.boards);
  const selected = (tree?.available ? tree.themes?.find(t => t.tag === (selection ? selection.theme : tag)) : undefined) ?? rows[0];
  const select = (name: string) => {
    if (selection) selection.chooseTheme(name);
    else setTag(name);
    requestAnimationFrame(() => {
      const el = detail.current;
      if (el && el.clientWidth === el.parentElement?.clientWidth) el.scrollIntoView({ block: "nearest" });
    });
  };
  const last = new Map(levels.flatMap(l => l.stocks.map(s => [s.code, s.last_seal] as const)));
  const explain = (t: ThemeNode) => draft?.([
    day + " " + t.tag + " · 公开题材归因，非公司确认。涨停 " + t.limit_up + " 家。",
    ...t.members.slice(0, 20).map(m => [m.name, m.code, m.boards + "板", "首封 " + hhmm(m.first_seal), "开板 " + (m.broken_times ?? "未知") + " 次"].join(" ")),
    "请比较该题材的首板和连板构成及首封时间（个股最多列 20 家）。只使用截至该日的可核实资料，标出缺口，不预测或荐股。",
  ].join("\n"));
  return <div className="mo-grid">
    <Trend day={day} cycle={panels.cycle} />
    <TopicMap rows={rows} selected={selected} select={select} empty={themes.state==="loading"?"正在读取…":tree?.reason||"当日暂无涨停题材"} />
    <section className="mo-panel mo-ladder">
      <div className="mo-head"><h3><ListTree size={15}/>连板梯队</h3>{showLadderLink && <a href="#review-ladder" className="mo-tool">完整天梯 <ArrowUpRight size={14} /></a>}</div>
      {levels.length ? <LevelSummary levels={levels} selected={selected} day={day} />
        : <small>{ladder.state === "loading" ? "正在取天梯…" : board?.reason || (board?.available && board.total_limit_up === 0 ? "当日无涨停股" : "天梯读数暂缺")}</small>}
    </section>
    {selected ? <>
      <section className="mo-panel mo-strength">
        <div className="mo-head"><h3><ChartBar size={15}/>题材强度<InfoTip label="题材口径">{tree?.source_note || "按涨停原因归组。同一只股票可能归入多个题材。"}</InfoTip></h3>
          <button type="button" className="mo-tool" onClick={() => onThemes()}>全部题材 <ArrowUpRight size={14} /></button></div>
        <div className="mo-table">
          <div className="mo-row mo-labels"><span>题材</span><span>涨停</span><span>连板</span><span>最高</span><span>昨日延续</span></div>
          {rows.map(t => <button type="button" key={t.tag} className="mo-row" aria-pressed={t === selected} onClick={() => select(t.tag)}>
            <span title={t.tag}>{t.tag}</span>
            <span className="mo-bar"><i><i style={{width: 100 * t.limit_up / rows[0]!.limit_up + "%"}} /></i>{t.limit_up}</span>
            <span>{t.consec_boards ?? "—"}</span><span>{t.highest} 板</span>
            <span>{t.continuation_rate == null ? "—" : Math.round(t.continuation_rate * 100) + "%"}</span>
          </button>)}
        </div>
      </section>
      <section className="mo-panel mo-detail" ref={detail} aria-label="所选题材">
        <div className="mo-head">
          <button type="button" className="mo-topic" onClick={() => onThemes(selected.tag)}><Crosshair size={15}/>{selected.tag} <ArrowUpRight size={15} /></button>
          {draft && <button type="button" className="mo-tool" onClick={() => explain(selected)}><Sparkles size={14} />解读题材</button>}
        </div>
        <div className="mo-members" key={selected.tag}>
          <div className="mo-row mo-labels"><span>涨停股</span><span>连板</span><span>首封</span><span>开板</span><span>末封</span></div>
          {selected.members.map(m => <div className="mo-row" key={m.code}>
            <StockLink code={m.code} name={m.name} meta={{ date: day, boards: m.boards, themes: [selected.tag] }} />
            <span className="text-up">{m.boards} 板</span><span>{hhmm(m.first_seal)}</span><span>{m.broken_times ?? "—"}</span><span>{hhmm(last.get(m.code))}</span>
          </div>)}
        </div>
        <small>平台归因 · 非公司确认 · 个股可属多个题材</small>
      </section>
    </> : <div className="mo-panel mo-no-themes"><small>{themes.state === "loading" ? "正在取题材…" : tree?.reason || "暂无可展示的涨停题材"}</small>
      <button type="button" className="mo-tool" onClick={() => onThemes()}>查看题材 <ArrowUpRight size={14} /></button></div>}
    <MarketSignals panels={panels} day={day} selected={selected} levels={levels} />
  </div>;
}
