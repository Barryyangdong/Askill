/**
 * 多空辩论的结果页。自上而下：结论（第一屏的主角）→ 关键数字 → 交锋 → 接下来盯什么 → 可信度（默认收起）→ 完整过程（默认收起）。
 *
 * 一个做短线的人打开这页，最想知道「哪边更站得住、凭什么、什么情况下会反过来」：这三件事放在第一屏，字号、留白给足；
 * 过程、复核这些给想深究的人，收在后面，点开才看。
 * 倾向说的是哪方论据更站得住，不是买卖意见 —— 大字就写成「空方论据目前更站得住」。
 */
import "./debate.css";
import "./clashDistribution.css";
import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronRight, CornerDownRight, Plus } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { MetricStrip } from "@/components/ui/MetricStrip";
import { OutcomeLine } from "./DebateFollowup";
import { DebateObservation, linkedConditions } from "./DebateObservation";
import { ledgerQuery } from "@/lib/query/personal";
import { dataDayOf } from "@/lib/debateFollowup";
import { useWatchOutcomes } from "./useWatchOutcomes";
import { ObservationDraftButton } from "@/components/ui/ObservationDraftButton";
import {
  CitationIndex, evidenceCard, CONFIDENCE_LABEL, elapsedText, headlineReason, LEANS, leanOf, leanSentence, stageErrorText, type DebateView, type Side, type VerdictPoint, type VerdictWatch, type ViewStage,
} from "@/lib/debateModel";
import type { Outcome } from "@/lib/debateFollowup";
import { cn } from "@/lib/utils";
import { Cites, DebateText, InlineText } from "./DebateText";

const SIDE_NAME: Record<Side, string> = { pro: "多方", con: "空方" };
const FAVOR_TEXT = { pro: "利多方", con: "利空方", neutral: "中性" } as const;

/**
 * 多 ⟷ 空 力量条的几何：五档等距，第 i 档的中心在 10% + 20%·i。
 * 标记落在当前档位正上方；从正中（分歧）到标记那一段用该方的颜色填：偏多向左填红，偏空向右填绿，分歧只有中点标记。
 * 证据不足、没给倾向：整条灰，不画标记。
 */
export function forceGeometry(lean: DebateView["lean"]): { mark: number | null; fill: { from: number; to: number; side: Side } | null } {
  const l = leanOf(lean);
  if (!l || lean === "insufficient") return { mark: null, fill: null };
  const mark = 10 + 20 * l.pos;
  if (mark === 50) return { mark, fill: null };
  return { mark, fill: mark < 50 ? { from: mark, to: 50, side: "pro" } : { from: 50, to: mark, side: "con" } };
}

export function ForceBar({ lean, confidence }: { lean: DebateView["lean"]; confidence?: DebateView["confidence"] }) {
  const l = leanOf(lean);
  const g = forceGeometry(lean);
  // 把握低时填色变淡：力量条和大字「略占优」是一个语气
  return <div className="dbt-force" data-lean={lean ?? "unknown"} data-confidence={confidence} role="img"
    aria-label={`多空力量条：${l?.label ?? "没有给出倾向"}${confidence ? `，${CONFIDENCE_LABEL[confidence]}` : ""}`}>
    <div className="dbt-force-ends"><span data-side="pro">多</span><span data-side="con">空</span></div>
    <div className="dbt-force-track">
      <span className="dbt-force-mid" aria-hidden />
      {g.fill && <span className="dbt-force-fill" data-side={g.fill.side} style={{ left: `${g.fill.from}%`, width: `${g.fill.to - g.fill.from}%` }} />}
      {g.mark != null && <span className="dbt-force-mark" data-side={g.fill?.side ?? "split"} style={{ left: `${g.mark}%` }} />}
    </div>
    <ol className="dbt-force-ticks">
      {LEANS.filter(x => x.key !== "insufficient").map(x => <li key={x.key} data-on={x.key === lean || undefined}>{x.label}</li>)}
    </ol>
  </div>;
}

function Hero({ view, name, cite, meta, action }: { view: DebateView; name?: string; cite: CitationIndex; meta: ReactNode; action?: ReactNode }) {
  const l = leanOf(view.lean);
  const side = view.lean === "pro" || view.lean === "strong_pro" ? "pro" : view.lean === "con" || view.lean === "strong_con" ? "con" : "none";
  return <section className="dbt-hero" aria-label="辩论结论">
    <header className="dbt-hero-head">
      <div className="min-w-0">
        <span className="dbt-hero-name">{name || view.symbol}</span>
        {name && <span className="dbt-hero-code num">{view.symbol}</span>}
        <span className="dbt-hero-meta">{meta}</span>
      </div>
      {action}
    </header>
    {view.noVerdict ? <div className="dbt-hero-main">
      <div className="min-w-0">
        <h2 className="dbt-hero-verdict">这一场没有出结论</h2>
        <p className="dbt-hero-why">{view.noVerdict}</p>
      </div>
    </div> : <div className="dbt-hero-main">
      <div className="min-w-0">
        <p className="dbt-hero-lean" data-side={side}>{l && <span className="dbt-lean-chip" data-side={side}>{l.label}</span>}{view.confidence && <span className="dbt-hero-conf">{CONFIDENCE_LABEL[view.confidence]}</span>}</p>
        <h2 className="dbt-hero-verdict">{leanSentence(view.lean, view.confidence)}</h2>
        {/* 一句话的开头半句（哪方占优）和大字是一回事，只留逗号后的理由 */}
        {view.headline && headlineReason(view.headline) && <p className="dbt-hero-why"><InlineText text={headlineReason(view.headline)} cite={cite} /></p>}
      </div>
      <ForceBar lean={view.lean} confidence={view.confidence} />
    </div>}
    {(view.holdsIf.length > 0 || view.breaksIf.length > 0) && <div className="dbt-conditions">
      <div><h3>什么情况下成立</h3><ul>{(view.holdsIf.length ? view.holdsIf : ["没有写明"]).map((c, i) => <li key={i}><InlineText text={c} cite={cite} /></li>)}</ul></div>
      <div><h3>什么情况下作废</h3><ul>{(view.breaksIf.length ? view.breaksIf : ["没有写明"]).map((c, i) => <li key={i}><InlineText text={c} cite={cite} /></li>)}</ul></div>
    </div>}
    <p className="dbt-hero-foot"><span>不构成投资建议。倾向是对双方论据强弱的判断，不是买卖意见。</span></p>
  </section>;
}

function KeyNumbers({ view, cite }: { view: DebateView; cite: CitationIndex }) {
  if (!view.numbers.length) return null;
  return <section className="dbt-block" aria-label="关键数字">
    <header className="dbt-block-head"><h3>关键数字</h3><p>双方真正用到的数，每个都和资料核对过</p></header>
    <MetricStrip size={view.numbers.length > 5 ? "sm" : "md"} items={view.numbers.map((n, i) => ({
      key: `${i}`, label: n.label, ...(n.favors === "pro" ? { tone: "up" as const } : n.favors === "con" ? { tone: "down" as const } : {}),
      value: <span className="num">{n.value}<Cites ids={n.ev} cite={cite} /></span>,
      delta: <span className="dbt-favor" data-side={n.favors}>{FAVOR_TEXT[n.favors]}</span>,
    }))} />
  </section>;
}

const STATUS_TEXT = { stands: "立住", revised: "修正后保留", refuted: "被驳倒" } as const;

function Point({ p, cite, side }: { p: VerdictPoint; cite: CitationIndex; side: Side }) {
  const other = side === "pro" ? "空方" : "多方";
  return <li className="dbt-point" data-status={p.status}>
    <div className="dbt-point-head">
      <span className="dbt-status" data-status={p.status}>{p.status === "stands" && <Check aria-hidden strokeWidth={2} />}{STATUS_TEXT[p.status]}</span>
      {p.status === "refuted" ? <del className="dbt-point-title" aria-label={`${p.title}（已被驳倒）`}>{p.title}</del> : <strong className="dbt-point-title">{p.title}</strong>}
    </div>
    {(p.basis || p.ev.length > 0) && <p className="dbt-point-basis"><InlineText text={p.basis} cite={cite} /><Cites ids={p.ev} cite={cite} /></p>}
    {p.rebuttal && <p className="dbt-point-rebuttal"><CornerDownRight aria-hidden strokeWidth={1.75} /><span>{p.status === "refuted" ? `被${other}驳倒：` : "修正："}<InlineText text={p.rebuttal} cite={cite} /></span></p>}
  </li>;
}

function sideSummary(points: VerdictPoint[]) {
  if (!points.length) return "暂无论点";
  const c = (s: VerdictPoint["status"]) => points.filter(p => p.status === s).length;
  const lost = c("refuted");
  return lost ? `${points.length} 条，丢了 ${lost} 条` : c("revised") ? `${points.length} 条，${c("revised")} 条修正后保留` : `${points.length} 条，全部立住`;
}

function Clash({ view, cite }: { view: DebateView; cite: CitationIndex }) {
  const structured = view.pro.length > 0 || view.con.length > 0;
  const [tab, setTab] = useState<Side>(view.pro.length || view.fallbackStance.pro ? "pro" : "con");
  type Outcome = "all" | VerdictPoint["status"];
  const [outcome, setOutcome] = useState<Outcome>("all");
  const [source, setSource] = useState<string>();
  if (!structured && !view.fallbackStance.pro && !view.fallbackStance.con) return null;
  const conCitations = new Set(view.con.flatMap(p => p.ev));
  const shared = [...new Set(view.pro.flatMap(p => p.ev))]
    .filter(id => conCitations.has(id) && Object.hasOwn(cite.meta, id));
  const byOutcome = (side: Side, key: Outcome) => view[side].filter(p => key === "all" || p.status === key);
  const filters = (["all", "stands", "revised", "refuted"] as const).map(key => ({
    key, pro: byOutcome("pro", key).length, con: byOutcome("con", key).length,
  }));
  const activeSource = source && shared.includes(source) ? source : undefined;
  const active = filters.find(f => f.key === outcome && f.pro + f.con > 0)?.key ?? "all";
  const visible = (side: Side) => activeSource ? view[side].filter(p => p.ev.includes(activeSource)) : byOutcome(side, active);
  const column = (side: Side) => {
    const points = visible(side);
    const stance = view.fallbackStance[side];
    return <div className="dbt-side" data-side={side} data-active={tab === side || undefined}>
      <h4 className="dbt-side-head"><span className="dbt-side-dot" data-side={side} />{SIDE_NAME[side]}{structured && <span className="dbt-side-sum">{sideSummary(points)}</span>}</h4>
      {structured
        ? points.length ? <ol className="dbt-points">{points.map((p, i) => <Point key={i} p={p} cite={cite} side={side} />)}</ol> : <p className="dbt-empty">此范围内没有论点</p>
        : stance ? <><p className="dbt-stance-label">{stance.label}</p><DebateText text={stance.text} cite={cite} unsourced={stance.audit?.unsourced} /></> : <p className="dbt-empty">这一方没有完成陈述</p>}
    </div>;
  };
  return <section className="dbt-block" aria-label="交锋">
    <header className="dbt-block-head"><h3>交锋</h3><p>{structured ? "按论点结果对照双方依据" : "这份记录没有逐条的论点清单，下面是双方最后的立场原文"}</p></header>
    {view.agreed.length > 0 && <div className="dbt-agreed"><span className="dbt-agreed-label">双方都认的</span><ul>{view.agreed.map((f, i) => <li key={i}><InlineText text={f.text} cite={cite} /><Cites ids={f.ev} cite={cite} /></li>)}</ul></div>}
    {structured && <div className="dbt-compare">
      <div role="group" aria-label="按论点结果筛选" className="dbt-distribution">
        {filters.map(({key, pro, con}) => {
          const count = pro + con;
          const label = key === "all" ? "全部论点" : STATUS_TEXT[key];
          return <button key={key} type="button" disabled={!count} aria-pressed={!activeSource && key === active}
            aria-label={`${label} · 多方 ${pro} 条 · 空方 ${con} 条`}
            onClick={() => {
              setSource(undefined);
              setOutcome(key);
              if (!pro || !con) setTab(pro ? "pro" : "con");
            }}>
            <strong>{label}</strong>
            <span className="num">{pro}<i aria-hidden="true">{count > 0 && <b style={{width: `${pro * 100 / count}%`}} />}</i>{con}</span>
          </button>;
        })}
      </div>
      {shared.length > 0 && <div className="dbt-shared" role="group" aria-label="同时引用这条证据的论点">
        <span>双方共同引用</span>
        {shared.map(id => <button key={id} type="button" aria-pressed={activeSource === id}
          onClick={() => { setOutcome("all"); setSource(activeSource === id ? undefined : id); }}>
          <span className="num">[{cite.number(id)}]</span> {evidenceCard(cite.meta[id])?.title || "证据"}
        </button>)}
      </div>}
    </div>}
    <div className="dbt-side-tabs seg" role="group" aria-label="看哪一方">
      {(["pro", "con"] as const).map(s => <button key={s} type="button" className="seg-item" aria-pressed={tab === s} onClick={() => setTab(s)}>{SIDE_NAME[s]}{structured && ` · ${visible(s).length}`}</button>)}
    </div>
    <div className="dbt-sides">{column("pro")}{column("con")}</div>
  </section>;
}

/** 这一条加没加过观察条件。只在有场次编号的结果页里用（那里本来就读着台账） */
function Added({ symbol, session, point, children }: { symbol: string; session: string; point: number; children: (added: boolean) => ReactNode }) {
  const ledger = useQuery(ledgerQuery);
  return <>{children(linkedConditions(ledger.data?.records.criterion ?? [], symbol, session, point).length > 0)}</>;
}

function WatchRow({ w, cite, symbol, name, session, point, outcome }: { session?:string; point:number; w: VerdictWatch; cite: CitationIndex; symbol: string; name?: string; outcome?: Outcome }) {
  const [open, setOpen] = useState(false);
  // 加过的再点是存一个新版本（旧的留着），按钮照实写
  const add = (added: boolean) => <Button size="sm" variant="secondary" icon={<Plus strokeWidth={1.75} />} aria-expanded={open} onClick={() => setOpen(v => !v)}>{added ? "再加一版" : "加进观察条件"}</Button>;
  const target = [w.metric, w.threshold].filter(Boolean).join(" ");
  const statement = `${w.what}${target ? `（${target}）` : ""}${w.favors !== "neutral" ? `，达到则支持${SIDE_NAME[w.favors]}` : ""}`;
  return <li className="dbt-watch">
    <div className="dbt-watch-row">
      <span className="dbt-side-dot" data-side={w.favors} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="dbt-watch-what"><InlineText text={w.what} cite={cite} /><Cites ids={w.ev} cite={cite} /></p>
        {w.favors==="neutral" && <span className="text-caption text-3">方向待确认</span>}
        {(target || w.favors !== "neutral") && <p className="dbt-watch-target">{target && <span className="num">{target}</span>}{w.favors !== "neutral" && <span className="dbt-favor" data-side={w.favors}>达到则支持{SIDE_NAME[w.favors]}</span>}</p>}
        {outcome && <OutcomeLine o={outcome} favors={w.favors} />}
      </div>
      {session ? <Added symbol={symbol} session={session} point={point}>{add}</Added> : add(false)}
    </div>
    {session ? <DebateObservation symbol={symbol} session={session} point={point} watch={w} open={open} initial={w.what}/> : open && <ObservationDraftButton hideToggle initialOpen initialSymbol={symbol} question={`${name || symbol} · ${w.what}`.slice(0, 120)} reply={statement} />}
  </li>;
}

/** 「接下来盯什么」标题下的那一句：还没到核对日、正在取读数、核对日还没收盘、已经核对，各说各的 */
export function watchHint(day: string | null, outcomes: readonly Outcome[] | null, loading: boolean): string {
  if (!day) return outcomes?.some(o => o.state === "waiting") ? "下一个交易日收盘后回到这一页，程序会逐条标出到没到" : loading ? "正在拿读数核对…" : "每条都写了看哪个读数、到什么数算数";
  if (!outcomes) return `正在拿 ${day.slice(5)} 的公开读数核对…`;
  if (outcomes.some(o => o.state === "live")) return `${day.slice(5)} 还没收盘：下面是盘中读数，收盘后才说到没到`;
  // 一条都还没判出来、有读数没取到：不说「已核对」
  if (!outcomes.some(o => o.state === "met" || o.state === "unmet") && outcomes.some(o => o.state === "missing")) return `${day.slice(5)} 的读数还没取齐，取到后这里会逐条标出到没到`;
  return `程序已按 ${day.slice(5)} 的公开读数逐条核对，只说条件到没到`;
}

/**
 * 接下来盯什么。数据日之后的第一个交易日有了读数，程序逐条标出到没到（lib/debateFollowup.ts）；还没到那天只在标题下说一句。
 * 有观察点才渲染（要读公开读数，用到查询层）：没有观察点的结果页不依赖查询层。
 */
function Watch({ view, cite, name, savedAt }: { view: DebateView; cite: CitationIndex; name?: string; savedAt?: number }) {
  // 老记录没存数据日：按保存时刻推（lib/debateFollowup.ts 的 dataDayOf）
  const asOf = view.asOf ?? (savedAt ? dataDayOf(undefined, savedAt) : undefined);
  const { outcomes, day, loading } = useWatchOutcomes(view.symbol, asOf, view.watch, { price: view.asOfValue, floatCap: view.asOfFloatCap });
  const hint = watchHint(day, outcomes, loading);
  return <section className="dbt-block" aria-label="接下来盯什么">
    <header className="dbt-block-head"><h3>接下来盯什么</h3><p>{hint}</p></header>
    <ul className="dbt-watch-list">{view.watch.map((w, i) => <WatchRow key={`${view.symbol}:${view.session??w.what}:${i}`} session={view.session} point={i} w={w} cite={cite} symbol={view.symbol} name={name}
      {...(day && outcomes ? { outcome: outcomes[i] } : {})} />)}</ul>
  </section>;
}

/** 可信度：默认一行人话，点开看明细（明细里也不出现接口名） */
export function Credibility({ view, defaultOpen = false }: { view: DebateView; defaultOpen?: boolean }) {
  const c = view.credibility;
  const n = c.numbers;
  const ok = n.bound + n.derived;
  const parts = [
    c.sources ? `用了 ${c.sources.total} 类资料${c.sources.short ? `，其中 ${c.sources.short} 类没取全` : "，都取到了"}` : c.gaps.length ? `有 ${c.gaps.length} 处资料缺口` : "",
    n.total ? `${n.total} 个数字里 ${ok} 个和资料对得上${n.conditions ? `，${n.conditions} 个是它自己设的条件` : ""}${n.loose ? `，${n.loose} 个没找到出处` : ""}` : "",
    n.badMath.length ? `${n.badMath.length} 处算式重算对不上` : "",
    c.citations.dropped ? `${c.citations.dropped} 处引用没核实` : "",
  ].filter(Boolean);
  return <details className="dbt-fold" open={defaultOpen || undefined}>
    <summary><ChevronRight className="dbt-fold-icon" aria-hidden strokeWidth={1.75} /><span className="dbt-fold-title">这场辩论的可信度</span><span className="dbt-fold-sum">{parts.join(" · ") || "没有复核记录"}</span></summary>
    <div className="dbt-fold-body dbt-cred">
      {c.sources && <div><h4>资料</h4><ul className="dbt-sources">{c.sources.list.map((s, i) => <li key={i} data-status={s.status}>{s.name}<span>{s.status === "ok" ? "取到了" : s.status === "partial" ? "只取到一部分" : "没取到"}</span></li>)}</ul></div>}
      {c.gaps.length > 0 && <div><h4>资料缺口</h4><ul className="dbt-lines">{c.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul></div>}
      {n.total > 0 && <div><h4>数字复核</h4>
        <p className="dbt-cred-line">和资料对得上 <b className="num">{n.bound}</b> · 写了算式且重算通过 <b className="num">{n.derived}</b>{n.conditions > 0 && <> · 自己设的条件 <b className="num">{n.conditions}</b></>} · 没找到出处 <b className="num">{n.loose}</b></p>
        {n.unsourced.length > 0 && <ul className="dbt-lines">{n.unsourced.map((u, i) => <li key={i}><span className="dbt-nosrc num">{u.raw}</span> · 出现在「{u.stage}」</li>)}</ul>}
        {n.badMath.length > 0 && <ul className="dbt-lines">{n.badMath.map((b, i) => <li key={i}>「{b.raw}」重算应为 <b className="num">{b.recomputed.toFixed(2)}{b.percent ? "%" : ""}</b> · 「{b.stage}」</li>)}</ul>}
        <p className="dbt-cred-note">没找到出处不等于错，只是资料里没有这个数、也没写算式。正文里这些数字下面有一道虚线。{n.conditions > 0 && "「自己设的条件」是它给观察点定的线（比如「不低于 6 家」），本来就不在资料里。"}</p>
      </div>}
      {(c.citations.repaired > 0 || c.citations.dropped > 0) && <div><h4>证据出处</h4>
        <p className="dbt-cred-line">{[c.citations.repaired > 0 && `有 ${c.citations.repaired} 处出处写串了，程序已改回资料里对应的那一条`,
          c.citations.dropped > 0 && `有 ${c.citations.dropped} 处出处在本场资料里找不到，已去掉，正文原处标着「出处未核实」`].filter(Boolean).join("；")}。</p>
      </div>}
      {c.notes.length > 0 && <div><h4>结论整理</h4><ul className="dbt-lines">{c.notes.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
    </div>
  </details>;
}

const ORDER = ["bull", "bear", "bull_rebut", "bear_rebut", "bull_reply", "bear_reply", "referee"];
const sideOfStage = (id: string): Side | "referee" => (id.startsWith("bull") ? "pro" : id.startsWith("bear") ? "con" : "referee");

/** 完整过程：按时间线排，每段正常正文排版 */
export function Process({ view, cite, defaultOpen = false }: { view: DebateView; cite: CitationIndex; defaultOpen?: boolean }) {
  const stages = [...view.stages].filter(s => s.status !== "pending").sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
  if (!stages.length) return null;
  const summary = `${view.stages.length} 个环节${view.elapsedMs != null ? `，用时 ${elapsedText(view.elapsedMs)}` : ""}`;
  return <details className="dbt-fold" open={defaultOpen || undefined}>
    <summary><ChevronRight className="dbt-fold-icon" aria-hidden strokeWidth={1.75} /><span className="dbt-fold-title">看完整过程</span><span className="dbt-fold-sum">{summary}</span></summary>
    <ol className="dbt-fold-body dbt-timeline">{stages.map(s => <TimelineItem key={s.id} s={s} cite={cite} />)}</ol>
  </details>;
}

function TimelineItem({ s, cite }: { s: ViewStage; cite: CitationIndex }) {
  const took = s.started_at && s.finished_at ? elapsedText(Date.parse(s.finished_at) - Date.parse(s.started_at)) : "";
  return <li className="dbt-tl-item" data-side={sideOfStage(s.id)}>
    <span className="dbt-tl-dot" aria-hidden />
    <div className="dbt-tl-head"><h4>{s.label}</h4><span>{s.status === "done" ? took : s.status === "failed" ? "没完成" : s.status === "cancelled" ? "已中止" : "未确认完成"}</span></div>
    {s.status !== "done" && s.error && <p className="dbt-tl-error">没完成的原因：{stageErrorText(s.error)}</p>}
    {s.text ? <DebateText text={s.text} cite={cite} unsourced={s.audit?.unsourced} /> : s.status === "done" ? null : <p className="dbt-empty">这个环节没有正文。</p>}
  </li>;
}

/** 整个结果页。`action` 放在结论区右上角（「再辩一场」）；`savedAt` 是这份记录的保存时刻（打开往期记录时给，老记录靠它推数据日） */
export function DebateResult({ view, name, action, depthLabel, credibilityOpen = false, processOpen = false, className, savedAt }: {
  view: DebateView; name?: string; action?: ReactNode; depthLabel?: string; credibilityOpen?: boolean; processOpen?: boolean; className?: string; savedAt?: number;
}) {
  // 同一条证据同一个序号：按页面上出现的先后（结论 → 数字 → 交锋 → 观察 → 过程）先登记一遍
  const cite = useMemo(() => {
    const c = new CitationIndex(view.evidence);
    c.scan(view.headline);
    for (const n of view.numbers) n.ev.forEach(id => c.number(id));
    for (const p of [...view.pro, ...view.con]) { c.scan(`${p.basis} ${p.rebuttal ?? ""}`); p.ev.forEach(id => c.number(id)); }
    for (const f of view.agreed) f.ev.forEach(id => c.number(id));
    for (const w of view.watch) w.ev.forEach(id => c.number(id));
    for (const s of view.stages) c.scan(s.text);
    return c;
  }, [view]);
  const meta = [view.asOf && `数据截至 ${view.asOf.slice(5)}`, depthLabel, view.elapsedMs != null && `${view.stages.length} 个环节，用时 ${elapsedText(view.elapsedMs)}`]
    .filter(Boolean).join(" · ");
  const unfinished = view.outcome === "completed_with_errors" || view.outcome === "cancelled" || view.outcome === "failed";
  return <div className={cn("dbt-result", className)}>
    <Hero view={view} name={name} cite={cite} meta={meta} action={action} />
    {unfinished && !view.noVerdict && <p role="status" className="dbt-partial">{view.outcome === "cancelled" ? "这场辩论中途停了" : "有环节没完成"}，下面只整理了已完成的部分。</p>}
    <KeyNumbers view={view} cite={cite} />
    <Clash key={`${view.symbol}-${view.asOf}-${view.headline}`} view={view} cite={cite} />
    {view.watch.length > 0 && <Watch view={view} cite={cite} name={name} savedAt={savedAt} />}
    <div className="dbt-folds">
      <Credibility view={view} defaultOpen={credibilityOpen} />
      <Process view={view} cite={cite} defaultOpen={processOpen} />
    </div>
  </div>;
}
