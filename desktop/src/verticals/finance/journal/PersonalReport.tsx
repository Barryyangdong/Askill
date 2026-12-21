import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Download, ScanSearch } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { hideIf } from "@/lib/privacy";
import { money, moneySigned, pctSigned, ratePct, tone, type JournalRow } from "@/lib/journal";
import { INPUT, Panel, SMALL_SAMPLE, Tile, Tiles } from "./bits";
import { MarketReviewExcerpt, MarketReviewBody, readMarketReviewExcerpt, type Excerpt } from "./MarketReviewExcerpt";
import { signalIndex } from "./signalIndex";
import { caveat, caseMetrics, contrast, findings, method, reportText, reviewPair } from "./profileReport";
import { breakdown, dimensions, tradeProfile, type Dimension, type EntryView, type PatternItem, type Profile, type TradingSignals } from "./tradeProfile";
import type { Load } from "./useJournal";
import "./personalReport.css";
import { stockLabel } from "../lib/stockNames";

const classification = "每轮只归入一个入场类型。先看买入首日是否有涨停价成交，再看前日是首板、连板还是炸板，其余按首日买入均价相对前收的位置归类。没有可靠证据时列为「资料不足」。";
const entryBasis = "前收指交易所当日参考前收。入场位置按首日买入股数加权，成交顺序和多笔成交不能证明追涨、低吸或主动加仓。";
const formatNet = (n: number | null, hide: boolean) => hideIf(hide, moneySigned(n));
const compareHint = "按当时可观察的行情复核。只比对前一交易日收盘候选，重合不代表次日盘中买点已触发。名单使用战法库当前预设回放，不能证明当时已有这套规则或你实际使用了它。";

function Evidence({ item, hide }: { item: PatternItem; hide: boolean }) {
  const { row: r, market: m, signal } = item;
  const previous = m?.prev_date ?? signal?.previous;
  return (
    <div className="space-y-2 px-3 pb-3 text-caption leading-relaxed text-2">
      <p>入场前一交易日 {previous ?? "缺档"} · {item.mood}
        {m?.prev_emotion_index != null && " " + m.prev_emotion_index + " 分"} · {item.board}
        {m?.prev_lb != null && m.prev_lb > 1 && "（" + m.prev_lb + " 板）"}</p>
      {m?.prev_date && <p>前日市场 · 涨停 {m.prev_zt_count ?? "—"} 家 · 最高 {m.prev_max_lb ?? "—"} 板 · 炸板率 {m.prev_zb_rate == null ? "—" : m.prev_zb_rate + "%"} · 上涨占比 {m.prev_up_ratio == null ? "—" : m.prev_up_ratio + "%"}</p>}
      <p>个股前日涨跌 {pctSigned(m?.prev_pct)} · 入场前 5 个交易日 {pctSigned(m?.prev_5d_pct)}。
        首日 {item.initial} 笔买入，均价相对前收 {pctSigned(item.relative)}，相对开盘 {pctSigned(item.fromOpen)}。</p>
      <p>{item.price} · {item.behavior} · {item.exit} · {r.episode!.last_sell} 清仓。
        {r.playbook ? "本人标注为「" + r.playbook + "」。" : "未手动标注打法。"}
        {r.as_planned != null && (r.as_planned ? "本人标为按规矩。" : "本人标为规矩外。")}
        {!hide && r.episode!.fees != null && "费用 " + money(r.episode!.fees) + " 元" + (r.episode!.fees_are_estimated ? "（含估算）" : "") + "。"}
      </p>
      {m?.gap && <p className="text-3">{m.gap}。</p>}
      <div className="border-l-2 border-line-strong pl-3">
        {item.conflict ? "交易日历不一致，本轮未对照战法。" : !signal ? "这一天没有可核对的候选档案。"
          : !signal.hits.length ? "未与可核验的预设候选重合。" : <>
            <div>{signal.previous} 收盘后的预设候选</div>
            {signal.hits.map(h => <div key={h.id}>{h.name} · 排名 {h.rank} <span className="text-micro text-3">规则 {h.hash.slice(0, 8)}</span></div>)}
          </>}
      </div>
      {previous && <MarketReviewExcerpt date={previous} />}
    </div>
  );
}

const PAGE_SIZE = 8;
function Examples({ list, hide }: { list: PatternItem[]; hide: boolean }) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(list.length / PAGE_SIZE);
  const index = Math.min(page, pages - 1);
  if (!list.length) return null;
  return (
    <div className="space-y-1">
      {list.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE).map(i => (
        <details key={i.row.key} className="profile-example rounded-lg border border-line">
          <summary className="grid cursor-pointer grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 px-3 py-2">
            <span className="min-w-0">
              <strong className="block truncate text-body font-medium text-1">{stockLabel(i.row.name, i.row.symbol)}
                <span className="ml-2 text-caption font-normal text-3">{i.row.date}</span></strong>
              <span className="text-caption text-2">{i.pattern} · {i.mood}</span>
            </span>
            <span className={"num text-right text-body " + tone(i.row.pnl_pct)}>{pctSigned(i.row.pnl_pct)}
              <span className="block text-caption text-2">{formatNet(i.row.realized_pnl, hide)}</span></span>
            <ChevronRight size={15} className="text-3" aria-hidden />
          </summary>
          <Evidence item={i} hide={hide} />
        </details>
      ))}
      {pages > 1 && <div className="flex items-center justify-between gap-2 pt-2 text-caption text-2">
        <Button size="sm" disabled={!index} onClick={() => setPage(index - 1)}>上一页</Button>
        {index + 1} / {pages}
        <Button size="sm" disabled={index + 1 >= pages} onClick={() => setPage(index + 1)}>下一页</Button>
      </div>}
    </div>
  );
}

/** 仅在点击后读取至多两个既有档案。只携带公开市场日期，不创建 AI 任务。 */
function usePairReviews(pair: PatternItem[]) {
  const dates = [...new Set(pair.map(i => i.market!.prev_date!))].join(",");
  const [requested, setRequested] = useState("");
  const [loaded, setLoaded] = useState<{ dates: string; results: Map<string, Excerpt> }>();
  const open = !!dates && requested === dates;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const read = async (date: string): Promise<[string, Excerpt]> => {
      try { return [date, await readMarketReviewExcerpt(date, controller.signal)]; }
      catch { return [date, { state: "failed" }]; }
    };
    void Promise.all(dates.split(",").map(read)).then(entries => {
      if (!controller.signal.aborted) setLoaded({ dates, results: new Map(entries) });
    });
    return () => controller.abort();
  }, [dates, open]);
  return { open, results: open && loaded?.dates === dates ? loaded.results : undefined,
    toggle: () => { setLoaded(undefined); setRequested(open ? "" : dates); } };
}

function PairComparison({ pair, reviews }: { pair: PatternItem[]; reviews: ReturnType<typeof usePairReviews> }) {
  if (!pair.length) return null;
  return (
    <Panel title={"同一类型的两次入场 · " + pair[0]!.pattern}
      hint="选取有前日行情、同时出现过盈利和亏损的最大样本组。只取最近一轮盈利和最近一轮亏损，不能从两个例子推断原因。"
      actions={<Button size="sm" aria-expanded={reviews.open} onClick={reviews.toggle}>{reviews.open ? "收起 AI 市场复盘" : "对照 AI 市场复盘"}</Button>}>
      <div className="grid gap-3 md:grid-cols-2">
        {pair.map((i, idx) => {
          const date = i.market!.prev_date!;
          const metrics = caseMetrics(i);
          return <section className="min-w-0 rounded-lg border border-line p-3 text-caption leading-relaxed text-2" key={i.row.key}>
            <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
              <span>{idx === 0 ? "最近盈利" : "最近亏损"}</span>
              <strong className="text-body font-medium text-1">{stockLabel(i.row.name, i.row.symbol)}</strong>
              <span>{i.row.date} 入场</span>
              <b className={"num ml-auto text-body " + tone(i.row.pnl_pct)}>{pctSigned(i.row.pnl_pct)}</b>
            </div>
            <p>{metrics.slice(0, 3).join(" · ")}</p>
            <p>{metrics.slice(3).join(" · ")}</p>
            {reviews.open && <div role="status" className="mt-2 break-words border-t border-line pt-2">
              <MarketReviewBody date={date} result={reviews.results?.get(date) ?? null} />
            </div>}
          </section>;
        })}
      </div>
      <p className="mt-3 text-body leading-relaxed text-1">{contrast(pair)}</p>
      <p className="mt-1 text-caption leading-relaxed text-2">只对照已有的前日 AI 市场复盘，不向 AI 发送交易。
        {reviews.results && [...reviews.results.values()].some(v => v.state === "ready") && "展开时下载报告会附上核验通过的市场摘要及依据。"}</p>
    </Panel>
  );
}

function exportReport(profile: Profile, index: TradingSignals | null, excerpts?: Map<string, Excerpt>) {
  // 仅在用户点击下载时即时生成。固定文件名，不写浏览器持久存储或公共区。
  const url = URL.createObjectURL(new Blob(["\uFEFF", reportText(profile, index, excerpts)], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "个人交易分析报告.txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Exclusions({ profile: p }: { profile: Profile }) {
  const excluded = Object.entries(p.review.excluded).filter(([, n]) => n > 0).map(([k, n]) => k + " " + n + " 轮");
  return excluded.length ? <p className="mt-2 text-caption text-3">另有{excluded.join("、")}，未计入统计。</p> : null;
}

export function ProfileBody({ profile: p, index, hide, pending, middle }: {
  profile: Profile; index: TradingSignals | null; hide: boolean; pending: boolean;
  /** 结论之后、逐组明细之前插进来的整本记录统计（分析页把原「盈亏分析」放这里） */
  middle?: ReactNode;
}) {
  const [dimension, setDimension] = useState<Dimension>("pattern");
  const [group, setGroup] = useState<string | null>(null);
  const detail = useRef<HTMLDivElement>(null);
  const proof = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => breakdown(p.items, dimension), [p.items, dimension]);
  const selected = groups.find(g => g.label === group);
  const facts = useMemo(() => findings(p, hide), [p, hide]);
  const pair = useMemo(() => pending ? [] : reviewPair(p), [p, pending]);
  const reviews = usePairReviews(pair);
  if (!p.count) return (
    <>
      <Panel title="这个时段没有完整清仓的交易">
        <p className="text-body text-2">选择其他时段，或补齐从买入到卖出的实际成交流水。仅有持仓、期初成本或补记收益时，无法还原入场类型。</p>
        <Exclusions profile={p} />
      </Panel>
      {middle}
    </>
  );
  function focus(area: HTMLDivElement | null) {
    requestAnimationFrame(() => {
      area?.scrollIntoView({ block: "nearest" });
      area?.focus({ preventScroll: true });
    });
  }
  return (
    <>
      <Panel title="个人交易分析报告" hint={method}
        actions={!hide && <Button size="sm" icon={<Download />} disabled={pending || (reviews.open && !reviews.results)} onClick={() => exportReport(p, index, reviews.results)}>下载报告</Button>}>
        <p className="mb-3 text-caption text-2">入场区间 {p.range.start} 至 {p.range.end}{p.untagged > 0 && " · 已纳入 " + p.untagged + " 轮未标打法的交易"}</p>
        <Tiles>
          <Tile k="完整清仓" v={p.count + " 轮"} sub={p.review.wins + " 胜 · " + p.review.losses + " 负 · " + p.review.flat + " 平"} />
          <Tile k="净盈亏（元）" v={formatNet(p.net, hide)} cls={hide ? "" : tone(p.net)}
            sub={hide || p.allFees === null ? "已扣费用" : "费用 " + money(p.allFees) + " 元"} />
          <Tile k="胜率" v={ratePct(p.rate)} sub={p.rate == null ? "没有胜负样本" : "持平不计"} />
          <Tile k="平均每轮" v={pctSigned(p.avg)} cls={tone(p.avg)} sub="每轮等权" />
        </Tiles>
        <div className="profile-coverage mt-4 grid gap-3 border-t border-line pt-3 sm:grid-cols-3">
          {([["入场类型已识别", p.recognized, "pattern"], ["有前日情绪", p.withMood, "mood"], ["有战法名单对照", p.covered, "tactic"]] as const).map(([label, n, dim]) => (
            <button key={label} onClick={() => { setDimension(dim); setGroup(null); focus(detail.current); }}
              className="text-left text-caption text-2 hover:text-accent">
              <span className="flex items-center justify-between gap-2">{label}<b className="num font-medium">{pending ? "核对中" : n + " / " + p.count}</b></span>
              <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-layer"><span className="block h-full bg-accent" style={{ width: (pending ? 0 : 100 * n / p.count) + "%" }} /></span>
            </button>
          ))}
        </div>
        <Exclusions profile={p} />
        <p className="mt-2 text-caption text-3">
          {p.review.estimated > 0 && p.review.estimated + " 轮含估算费用。"}
          {!hide && p.risingLoss > 0 && p.risingLoss + " 轮从毛利为正变为扣费后亏损。"}
          {p.count < SMALL_SAMPLE && "完整交易不足 10 轮，样本少。"}
          {hide && "隐私模式下不提供报告下载。"}
        </p>
      </Panel>
      {pending ? <p role="status" className="panel p-4 text-caption text-2">正在核对交易日历、前日情绪与战法候选…</p>
        : <div className="grid gap-3 md:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]">
          {facts.map((f, i) => <article key={f.heading} className="panel flex min-w-0 flex-col gap-2 p-4">
            <h3 className="flex items-baseline gap-2 text-body font-semibold"><span className="num text-accent">0{i + 1}</span>{f.heading}</h3>
            <p className="text-body leading-relaxed text-1">{f.body}</p>
            <p className="grow text-caption leading-relaxed text-2">{f.question}</p>
            <Button className="self-start" variant="link" size="sm" onClick={() => { setDimension(f.dimension); setGroup(f.group ?? null); focus(detail.current); }}>
              核对{dimensions[f.dimension]}<ChevronRight /></Button>
          </article>)}
        </div>}
      {middle}
      <PairComparison pair={pair} reviews={reviews} />
      <div ref={detail} tabIndex={-1} className="grid min-w-0 gap-3 outline-none lg:grid-cols-[1.15fr_1fr]">
        <Panel title="拆开看每种交易" hint={<><p>{classification}</p><p>{entryBasis}</p><p>{compareHint}</p></>}>
          <div role="group" aria-label="报告分组" className="jr-chips mb-3">
            {Object.entries(dimensions).map(([key, name]) => (
              <button key={key} className="jr-chip" aria-pressed={dimension === key}
                onClick={() => { setDimension(key as Dimension); setGroup(null); }}>{name}</button>
            ))}
          </div>
          {dimension === "tactic" && <p className="mb-3 text-caption leading-relaxed text-2">{index
            ? "按 " + index.count + " 套预设比对 " + index.start + " 至 " + index.end + " 的入场。共 " + p.matched + " 轮与候选重合，去重统计。" + compareHint
            : "暂无可核对的预设档案。"}{p.conflict && "部分交易日历冲突，已排除。"}</p>}
          {dimension === "pattern" && <p className="mb-3 text-caption leading-relaxed text-2">{classification}</p>}
          <div className="profile-groups">
            <table className="num w-full text-right text-caption">
              <thead><tr className="text-3"><th className="text-left">分组</th><th>轮数</th><th>胜率</th><th>平均</th><th>净额（元）</th></tr></thead>
              <tbody>{groups.map(g => <tr key={g.label} data-active={g === selected}>
                <th scope="row" className="text-left font-normal">
                  <button className="w-full py-2 text-left font-medium text-accent" aria-pressed={selected === g} onClick={() => {
                    setGroup(selected === g ? null : g.label); focus(proof.current);
                  }}>{g.label}{g.count < SMALL_SAMPLE && <span className="text-micro text-3"> *</span>}</button>
                </th>
                <td>{g.count}</td><td>{ratePct(g.rate)}</td><td className={tone(g.avg)}>{pctSigned(g.avg)}</td>
                <td className={hide ? "" : tone(g.net)}>{formatNet(g.net, hide)}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <p className="mt-3 text-caption text-3">点组名核对交易。* 不足 10 轮，仅描述历史样本。{dimension === "tactic" && "同一轮可以与多套候选重合，各组不能相加。"}</p>
        </Panel>
        <div ref={proof} tabIndex={-1} className="min-w-0 outline-none">
          <Panel title={selected ? selected.label + " · " + selected.count + " 轮" : "核对交易 · " + p.count + " 轮"}
            actions={selected && <Button size="sm" onClick={() => setGroup(null)}>显示全部</Button>}>
            <p className="mb-3 text-caption text-2">展开看识别依据，已有的 AI 市场复盘可供对照。金额单位为元。</p>
            <Examples list={selected?.items ?? p.items} hide={hide} key={dimension + "/" + (selected?.label ?? "")} />
          </Panel>
        </div>
      </div>
      <p className="text-caption leading-relaxed text-3">{method}{entryBasis}{caveat}</p>
    </>
  );
}

export function PersonalReport({ rows, entry, hide, batch, onImport, middle }: {
  rows: JournalRow[]; entry: Load<EntryView>; hide: boolean; batch?: string[]; onImport: () => void; middle?: ReactNode;
}) {
  const [period, setPeriod] = useState(batch ? "batch" : "year");
  const [index, setIndex] = useState<TradingSignals | null>();
  useEffect(() => {
    let live = true;
    void Promise.all([import("./presetSignals.json"), import("../tactics/tacticHistory.json")]).then(([a, b]) => {
      if (live) setIndex(signalIndex(a.default, b.default));
    }).catch(() => { if (live) setIndex(null); });
    return () => { live = false; };
  }, []);
  const ctx = entry.state === "done" && entry.data.available ? entry.data.rows : undefined;
  const p = useMemo(() => tradeProfile(rows, ctx ?? [], index ?? null, period, batch), [rows, ctx, index, period, batch]);
  const pending = index === undefined || entry.state === "loading";
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-caption text-2">
        <ScanSearch size={16} className="text-accent" aria-hidden />
        <label>分析范围 <select className={INPUT} value={period} onChange={e => setPeriod(e.target.value)}>
          {batch && <option value="batch">本次导入</option>}
          <option value="year">最近一次入场往前一年</option><option value="all">全部记录</option>
          {p.range.years.map(y => <option key={y} value={y}>{y} 年入场</option>)}
        </select></label>
        <span>自动识别，不改本人标注。私人交易不发给 AI。</span>
        {!rows.length && <Button onClick={onImport}>导入成交单</Button>}
      </div>
      {rows.length > 0 && index === null && <p role="status" className="text-caption text-2">战法候选档案缺失或版本不一致，保留成交和行情统计。</p>}
      {entry.state === "failed" && <p role="status" className="text-caption text-2">前序行情暂时读取失败，可刷新重试。先按成交节奏和现有候选复盘。</p>}
      {entry.state === "done" && !entry.data.available && rows.length > 0 && <p role="status" className="text-caption text-3">{entry.data.reason}</p>}
      <ProfileBody key={period} middle={middle} profile={p} index={index ?? null} hide={hide} pending={pending} />
      {entry.state === "done" && entry.data.available && <p className="text-caption text-3">{entry.data.note}</p>}
    </div>
  );
}
