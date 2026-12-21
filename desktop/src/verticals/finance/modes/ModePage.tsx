/**
 * 模式页 /modes?m=<id>：内置模式、我的模式、盘中版同一个骨架。页头 + 「今天 / 战绩 / 规矩」三个页签，默认今天。
 * 数字全部由程序按规矩算出、不经过 AI；每处计划、符合规矩的票、卖法的底部都写出处和「历史统计不代表未来收益，不构成投资建议」。
 * AI 页面上下文只登记内置模式的规矩（公开内容）；我的模式的金额、持仓、逐笔一概不登记。
 * 旧链接指向已下线的内置模式（后端回 mode_retired）：不出错页，跳回 /modes，首屏顶上带后端那句原话。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, TriangleAlert } from "lucide-react";
import { useAiPage } from "../../../core/ai/pageContext";
import { PageTabs } from "@/components/ui/PageTabs";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { EChart } from "@/components/ui/EChart";
import { usePalette } from "@/components/ui/chartPalette";
import { StockLink } from "@/components/StockLink";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { openStock } from "@/lib/stockDrawer";
import { cn } from "@/lib/utils";
import { catalogQuery, MODES_KEY, modeRecordQuery, modeRulesQuery, modesApi, modeTodayQuery, showcaseTradesQuery } from "./api";
import { errText, saveErrText } from "./ModesHome";
import { buyDays, historyNotes, shortBuyReason, indexSeries, md, pct, price, savedLine, sourceLine, tone, tradesByRegime, yuan, FEW_DAYS, STATEMENT, REGIME_LABELS } from "./model";
import { IntradayRecord, IntradayRules, IntradayToday } from "./ModeIntraday";
import { FourRules } from "./FourRules";
import type { CatalogShowcase, ModeCatalog, RecordView, RulesView, TodayCandidate, TodayHolding, TodayView, TradeRow, TradeTuple } from "./types";
import "./modes.css";

export const INTRADAY = "intraday";
type Tab = "today" | "record" | "rules";
const TABS: { key: Tab; label: string }[] = [{ key: "today", label: "今天" }, { key: "record", label: "战绩" }, { key: "rules", label: "规矩" }];
/** 实跑记录不到这么多个交易日不画线 */
const MIN_CURVE_DAYS = 20;
/** 刚定下来时最多等这么久的计划 */
const COMPUTE_WAIT_MS = 60_000;

export function ModePage({ id }: { id: string }) {
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab");
  const tab: Tab = raw === "record" || raw === "rules" ? raw : "today";
  const intraday = id === INTRADAY;
  const rules = useQuery(modeRulesQuery(id));
  const kind = rules.data?.kind ?? (intraday ? "intraday" : null);
  const name = rules.data?.provenance.name ?? "";
  const saved = (useLocation().state as { saved?: string } | null)?.saved;
  const navigate = useNavigate();
  const retired = isRetired(rules.error) ? errText(rules.error) : null;
  useEffect(() => {
    if (retired) navigate("/modes", { replace: true, state: { retired } });
  }, [retired, navigate]);
  // 只登记内置模式的规矩（公开内容）；我的模式一概不登记
  const publicRules = kind === "showcase" && rules.data ? rules.data : null;
  useAiPage(publicRules ? {
    key: `mode-rules:${id}`, title: `内置模式 · ${publicRules.provenance.name}`,
    context: `内置模式「${publicRules.provenance.name}」第 ${publicRules.provenance.version} 版的规矩（程序按规矩算，不经过 AI；${STATEMENT}）：\n`
      + publicRules.rules.map((r) => `${r.title}：${r.text}`).join("\n"),
    suggestions: ["这套规矩适合什么样的行情", "它的卖法是什么意思"],
  } : null);
  const change = (next: Tab) => setParams((prev) => {
    const q = new URLSearchParams(prev);
    if (next === "today") q.delete("tab"); else q.set("tab", next);
    if (next !== "today") q.delete("date");
    return q;
  }, { replace: true });
  if (retired) return null;
  return <div className="modes-page">
    <header className="modes-head">
      <Link to="/modes" className="modes-back"><ChevronLeft aria-hidden="true" />模式</Link>
      <h1 className="modes-title">{name || (rules.isPending ? "…" : "模式")}</h1>
      <p className="modes-sub">{kindLine(kind, rules.data?.provenance.version)}</p>
    </header>
    {rules.error && <Notice tone="error" role="alert">这个模式没读到：{errText(rules.error)}</Notice>}
    {saved && <p role="status" className="modes-saved">{saved}</p>}
    <PageTabs label="模式页签" value={tab} options={TABS} onChange={change} className="modes-tabs" />
    {tab === "today" && (intraday ? <IntradayToday /> : <TodayTab id={id} rules={rules.data ?? null} />)}
    {tab === "record" && (intraday ? <IntradayRecord /> : <RecordTab id={id} />)}
    {tab === "rules" && (intraday ? <IntradayRules rules={rules.data ?? null} /> : <RulesTab id={id} rules={rules.data ?? null} />)}
  </div>;
}

/** 后端说这个模式已经下线（旧链接）：页面跳回首屏，不当成出错 */
export const isRetired = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === "mode_retired";

/** 内置模式目前都在观察中（六条门槛没有全过的）；将来目录里有过关的再按目录标 */
export function kindLine(kind: RulesView["kind"] | null, version: number | undefined): string {
  if (kind === "intraday") return "内置模式 · 盘中按分钟出手 · 观察中";
  if (!kind || !version) return "";
  return kind === "showcase" ? `内置模式 · 第 ${version} 版 · 观察中` : `我的模式 · 第 ${version} 版`;
}

// ---------------------------------------------------------------- 今天

function TodayTab({ id, rules }: { id: string; rules: RulesView | null }) {
  const [params, setParams] = useSearchParams();
  const date = params.get("date");
  // 刚定下来时后端还在算：2 秒问一次，最多 60 秒
  const since = useRef<number | null>(null);
  const [gaveUp, setGaveUp] = useState(false);
  const q = useQuery({
    ...modeTodayQuery(id, date),
    refetchInterval: (query: { state: { data?: TodayView } }) => {
      if (query.state.data?.plan_status !== "computing") { since.current = null; return false; }
      since.current ??= Date.now();
      if (Date.now() - since.current > COMPUTE_WAIT_MS) { setGaveUp(true); return false; }
      return 2000;
    },
  });
  const record = useQuery(modeRecordQuery(id, 1));
  const v = q.data;
  const pickDay = (day: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (day) next.set("date", day); else next.delete("date");
    return next;
  }, { replace: true });
  const hide = usePrivacyMode().on;
  if (isRetired(q.error)) return null;
  if (q.error) return <Notice tone="error" role="alert">今天的计划没读到：{errText(q.error)}</Notice>;
  if (!v) return <p role="status" className="text-caption text-3">正在读取…</p>;
  return <TodayPanel view={v} onDay={pickDay} hide={hide} reconcile={v.kind === "mine"} rules={rules} gaveUp={gaveUp}
    side={<RecordAside id={id} record={record.data ?? null} error={record.error ? errText(record.error) : null} />} />;
}

/** 「今天」页签（展示，不取数；测试直接给数据） */
export function TodayPanel({ view: v, onDay, hide, reconcile, side, rules, gaveUp = false }: {
  view: TodayView; onDay: (day: string | null) => void; hide: boolean;
  /** 看自己的模式才有「对照我的真实买入：守规矩了吗」 */
  reconcile: boolean; side?: ReactNode;
  /** 还没有任何计划时，空状态下面直接摆这套规矩 */
  rules?: RulesView | null;
  /** 刚定下来、等了 60 秒还没算出来 */
  gaveUp?: boolean;
}) {
  // 按后端的 plan_status 分支：computing 正在算第一份；none 还没有计划；其余（ready / preview）照常画计划
  if (v.plan_status === "computing") return <div className="modes-today">
    {gaveUp ? <p className="modes-sub">还没算出来，稍后刷新页面再看。</p> : <>
      <p className="modes-sub" role="status">正在按你的规矩算最近一个收盘日的计划…</p>
      <div className="modes-progress" aria-hidden="true"><span /></div>
    </>}
    {rules && rules.rules.length > 0 && <FourRules rules={rules.rules} />}
  </div>;
  if (v.plan_status === "none" || !v.day) return <div className="modes-today">
    <p className="modes-hero">还没有记下的计划</p>
    <p className="modes-sub">{v.empty_reason ?? "第一份计划会在下一个交易日收盘后（约 17:45）记下，记下后不改。"}</p>
    {rules && rules.rules.length > 0 && <FourRules rules={rules.rules} />}
    <p className="modes-source">{sourceLine(v.provenance.name, v.provenance.version)}</p>
  </div>;
  const preview = v.plan_status === "preview" || v.preview;
  const idx = v.days.indexOf(v.day);
  const older = idx >= 0 ? v.days[idx + 1] ?? null : null;
  const newer = idx > 0 ? v.days[idx - 1] ?? null : null;
  const r = v.reason.regime;
  // 读数一句；这一档自己定的是什么由 reason.text 说（「行情中性这一档你定的是不做」），这里不再重复「在 / 不在出手范围」
  const regimeLine = r.band === null ? `行情冷热算不出来：${r.note ?? "没取到情绪指数"}`
    : `${md(r.day)} 收盘行情${r.label ?? REGIME_LABELS[r.band]}（情绪指数 ${r.index ?? "—"}）${v.reason.text ? "" : `，${r.in_range ? "在" : "不在"}这套规矩的出手范围`}`;
  const caps = [v.reason.max_holdings !== null ? `最多拿 ${v.reason.max_holdings} 只` : "", v.reason.per_stock !== null ? `每只最多 ${v.reason.per_stock} 成` : ""].filter(Boolean).join("，");
  // 结论是休息时列出来的票只是「符合选票条件」，这天不出手：不写买法和金额，次要色，默认露 3 只
  const resting = v.action !== "trade";
  // 仓位档位开着却一只票都没有：逐条写每条打法为什么没出票，「这天仓位上限 x 成」那句就不写了（这天不买）
  const whyNone = v.candidates.length === 0 ? v.why_none ?? [] : [];
  return <div className="modes-today">
    {preview && <p className="modes-preview-line">{v.preview_note ?? "这是预演，不计入实跑记录"}</p>}
    <div className="modes-today-grid">
      <div className="modes-today-main">
        <nav className="modes-daynav" aria-label="换一天">
          <button type="button" disabled={!older} onClick={() => onDay(older)} aria-label="前一天"><ChevronLeft aria-hidden="true" /></button>
          <span className="num">{preview ? `按 ${md(v.day)} 收盘算` : `${md(v.day)} 收盘后记下`}{v.replayed ? " · 这天没有当天的记录，按规矩重算" : ""}</span>
          <button type="button" disabled={!newer} onClick={() => onDay(newer === v.days[0] ? null : newer)} aria-label="后一天"><ChevronRight aria-hidden="true" /></button>
        </nav>
        {v.next_note && <p className="modes-note">{v.next_note}</p>}
        <p className={cn("modes-hero", v.action === "trade" && "is-trade")}>{v.headline}</p>
        <p className="modes-sub">{regimeLine}</p>
        {(v.reason.text || caps) && !whyNone.length && <p className="modes-sub">{[v.reason.text, caps].filter(Boolean).join("。")}</p>}

        {v.candidates.length === 0 ? <section className="modes-section" aria-label="符合规矩的票">
          {whyNone.length ? <ul className="modes-why" aria-label="每条打法这天为什么没出票">{whyNone.map((t) => <li key={t}>{t}</li>)}</ul>
            : <p className="modes-empty">{resting ? "这天没有符合选票条件的票" : v.empty_reason ?? "没有符合规矩的票"}</p>}
        </section> : <Candidates list={v.candidates} resting={resting} hide={hide} past={v.past} />}
        {v.holdings.length > 0 && <section className="modes-section" aria-label="模拟账户手里的票">
          <div className="modes-h3-row">
            <h3 className="modes-h3">模拟账户手里的 {v.holdings.length} 只</h3>
            <span className="modes-h3-note">程序按规矩记的虚拟账户，不是你的真实持仓</span>
          </div>
          <ol className="modes-rows">{v.holdings.map((h) => <HoldingRow key={h.code} h={h} hide={hide} />)}</ol>
        </section>}
        {reconcile && <Link to="/journal/plans" className="modes-quiet-link">对照我的真实买入：守规矩了吗</Link>}
        <p className="modes-source">{sourceLine(v.provenance.name, v.provenance.version)}</p>
      </div>
      {side && <aside className="modes-today-side" aria-label="实跑记录小结">{side}</aside>}
    </div>
  </div>;
}

const masked = (hide: boolean, text: string): string => hide ? "••••" : text;

function After({ events }: { events: NonNullable<TodayCandidate["after"]> }) {
  return <ul className="modes-after" aria-label="之后发生了什么">
    {events.map((e, i) => <li key={i}><span className="num text-3">{md(e.day)}</span> {e.text}{e.return_pct !== null && <b className={cn("num", tone(e.return_pct))}> {pct(e.return_pct)}</b>}</li>)}
  </ul>;
}

/** 默认露几只；其余「再看 N 只」展开 */
const REST_SHOWN = 3;

function Candidates({ list, resting, hide, past }: { list: TodayCandidate[]; resting: boolean; hide: boolean; past: boolean }) {
  const [all, setAll] = useState(false);
  const shown = resting && !all ? list.slice(0, REST_SHOWN) : list;
  return <section className={cn("modes-section", resting && "modes-resting")} aria-label="符合规矩的票">
    <h3 className="modes-h3">{resting ? `符合选票条件、但这天不出手的 ${list.length} 只` : `符合规矩的 ${list.length} 只`}</h3>
    <ol className="modes-rows">{shown.map((c) => <CandidateRow key={c.code} c={c} hide={hide} past={past} resting={resting} />)}</ol>
    {shown.length < list.length && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>再看 {list.length - shown.length} 只</Button>}
  </section>;
}

/** 读数一项：连板那项只写「首板」「2 连板」，不再带「连板」二字 */
const factLabel = (f: { label: string; text: string }) => f.label === "连板" ? "" : f.label;

function CandidateRow({ c, hide, past, resting = false }: { c: TodayCandidate; hide: boolean; past: boolean; resting?: boolean }) {
  return <li className="modes-row">
    <div className="modes-row-head">
      <StockLink code={c.code} name={c.name} showCode />
      {!resting && <span className="modes-row-buy">{c.buy_text}</span>}
      {!resting && c.planned_amount !== null && c.planned_amount > 0 && <span className="num text-2">计划 {masked(hide, yuan(c.planned_amount))}</span>}
    </div>
    {c.facts.length > 0 && <p className="modes-facts">{c.facts.map((f) => <span key={f.label}>{factLabel(f) && <><span className="text-3">{factLabel(f)}</span> </>}<span className="num">{f.text}</span></span>)}</p>}
    {c.reasons.length > 0 && <p className="modes-reasons">{c.reasons.join(" · ")}</p>}
    {c.checks.length > 0 && <details className="modes-checks"><summary>逐条看</summary>
      <ul>{c.checks.map((k, i) => <li key={i}><span>{k.text}</span><span className="num text-1">{k.reading}</span></li>)}</ul>
    </details>}
    {past && c.after && c.after.length > 0 && <After events={c.after} />}
  </li>;
}

/** 卖法一条：隐私模式下把句子里的价位遮住 */
const sellText = (s: TodayHolding["sell"][number], hide: boolean): string =>
  hide && s.price !== null ? s.text.replace(s.price.toFixed(2), "••••") : s.text;

function HoldingRow({ h, hide }: { h: TodayHolding; hide: boolean }) {
  const due = h.sell.filter((s) => s.due), rest = h.sell.filter((s) => !s.due);
  return <li className="modes-row">
    <div className="modes-row-head">
      <StockLink code={h.code} name={h.name} showCode />
      <span className="modes-row-buy">{h.state}</span>
      {h.float_pct !== null && <span className={cn("num", tone(h.float_pct))}>{pct(h.float_pct)}{h.float_pnl !== null && ` · ${masked(hide, yuan(h.float_pnl))}`}</span>}
    </div>
    {h.sell.length > 0 && <p className="modes-reasons">
      {due.map((s, i) => <span key={`d${i}`} className="text-1">{sellText(s, hide)}{(i < due.length - 1 || rest.length > 0) && " · "}</span>)}
      {rest.map((s) => sellText(s, hide)).join(" · ")}
    </p>}
    {h.after && h.after.length > 0 && <After events={h.after} />}
  </li>;
}

function RecordAside({ id, record, error }: { id: string; record: RecordView | null; error: string | null }) {
  if (error) return <p className="modes-note">实跑记录没读到：{error}</p>;
  if (!record) return <p className="modes-note">正在读取实跑记录…</p>;
  const s = record.summary;
  return <div className="modes-aside">
    <h3 className="modes-h3">实跑记录</h3>
    {s.status === "recording" && s.start ? <>
      <p className="num">{s.start} 起 · {s.trading_days} 个交易日</p>
      <p className="num">累计 <b className={tone(s.return_pct)}>{pct(s.return_pct)}</b>{record.benchmark.return_pct !== null && <span className="text-3"> · 同期上证 {pct(record.benchmark.return_pct)}</span>}</p>
      {s.trading_days < MIN_CURVE_DAYS && <p className="modes-note">刚开始记，还说明不了什么</p>}
    </> : <p className="modes-note">{s.note ?? "还没开始记"}</p>}
    <Link to={`/modes?m=${encodeURIComponent(id)}&tab=record#trades`} className="modes-quiet-link">看每一笔</Link>
  </div>;
}

// ---------------------------------------------------------------- 战绩

function RecordTab({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  // 内置模式以前各版的实跑记录：用旧版编号只读看
  const [version, setVersion] = useState<string | null>(null);
  const q = useQuery({
    ...modeRecordQuery(version ?? id, page),
    // 刚存下的模式：历史回测在后台跑，跑完就接上
    refetchInterval: (query: { state: { data?: RecordView } }) => {
      const d = query.state.data;
      return d && !d.history && d.history_note?.includes("正在跑") ? 5000 : false;
    },
  });
  const catalog = useQuery(catalogQuery());
  const hide = usePrivacyMode().on;
  if (isRetired(q.error)) return null;
  if (q.error) return <Notice tone="error" role="alert">战绩没读到：{errText(q.error)}</Notice>;
  if (!q.data) return <p role="status" className="text-caption text-3">正在读取…</p>;
  return <RecordPanel view={q.data} catalog={catalog.data ?? null} hide={hide} onPage={setPage}
    onVersion={(vid) => { setPage(1); setVersion(vid === id ? null : vid); }} />;
}

/** 内置模式的历史回测对应打法目录里的哪一条（按逐笔文件对，和后端取的是同一条） */
export function showcaseOf(view: Pick<RecordView, "kind" | "history">, catalog: ModeCatalog | null): CatalogShowcase | null {
  const file = view.kind === "showcase" ? view.history?.trades_file : null;
  return file && catalog ? catalog.showcase.find((s) => s.trades_file === file) ?? null : null;
}

/** 「战绩」页签（展示，不取数）：实跑记录在上、历史回测在下；还没开始记时实跑记录缩成一行排到历史回测后面。最后是每一笔 */
export function RecordPanel({ view: v, catalog, hide, onPage, onVersion }: {
  view: RecordView; catalog: ModeCatalog | null; hide: boolean; onPage: (page: number) => void; onVersion?: (id: string) => void;
}) {
  const s = v.summary;
  const recording = s.status === "recording" && !!s.start;
  const showcase = showcaseOf(v, catalog);
  const current = v.versions.find((x) => x.current);
  const viewing = v.versions.find((x) => x.id === v.provenance.mode_id) ?? current;
  const switcher = v.versions.length > 1 && viewing && onVersion
    ? <SegmentedToggle label="看哪一版的实跑记录" value={viewing.id} onChange={onVersion}
      options={v.versions.map((x) => ({ key: x.id, label: `第 ${x.version} 版${x.current ? "（现在）" : ""}` }))} />
    : null;
  const run = recording ? <RunRecord view={v} switcher={switcher} onPage={onPage} />
    : <section className="modes-section" aria-label="实跑记录">
      <div className="modes-h3-row"><p className="modes-sub">实跑记录：{s.note ?? "还没开始记"}</p>{switcher}</div>
    </section>;
  return <div className="modes-record">
    {viewing && !viewing.current && <p className="modes-note">第 {viewing.version} 版已经换下来了，这里只读，不再往后记。</p>}
    {recording && run}
    <History view={v} catalog={catalog} showcase={showcase} />
    {!recording && run}
    <Trades view={v} hide={hide} />
    <p className="modes-source">{sourceLine(v.provenance.name, v.provenance.version)}</p>
  </div>;
}

function RunRecord({ view: v, switcher, onPage }: { view: RecordView; switcher: ReactNode; onPage: (page: number) => void }) {
  const s = v.summary;
  const enough = s.trading_days >= MIN_CURVE_DAYS && v.curve.length >= MIN_CURVE_DAYS;
  const tradeDays = new Set(v.trades.map((t) => t.buy_date)).size;
  return <section className="modes-section" aria-label="实跑记录">
    <div className="modes-h3-row"><h3 className="modes-h3">实跑记录</h3>{switcher}</div>
    <p className="modes-big num"><span className={tone(s.return_pct)}>{pct(s.return_pct)}</span><span className="modes-big-sub">累计{v.benchmark.return_pct !== null ? ` · 同期上证 ${pct(v.benchmark.return_pct)}` : v.benchmark.note ? ` · 同期上证：${v.benchmark.note}` : ""}</span></p>
    <p className="modes-sub num">从 {s.start ? md(s.start) : "—"} 开始记 · {s.trading_days} 个交易日 · 出手 {tradeDays} 天{enough ? ` · 最大回撤 ${fmtDd(s.max_drawdown_pct)}` : ""}</p>
    {enough ? <CurveChart points={v.curve.map((p) => ({ day: p.day, mode: p.return_pct, index: p.index_pct }))} label="实跑记录" />
      : <p className="modes-empty">刚开始记，还说明不了什么（{s.trading_days} 个交易日，满 {MIN_CURVE_DAYS} 个才画线）</p>}
    <p className="modes-note">每个交易日收盘后记下下一个交易日的计划，记下后不改；行情数据事后更正会单独记一条说明{s.corrections ? `（已记 ${s.corrections} 条更正）` : ""}。</p>
    {!v.chain.ok && <Notice tone="error">记录前后对不上：从第 {v.chain.broken_at ?? "?"} 条起和上一条接不上，这部分不能当真。</Notice>}
    {v.entries.length > 0 && <details className="modes-entries"><summary>记录原文 {v.entries_total} 条</summary>
      <ol>{v.entries.map((e) => <li key={e.seq}><span className="num text-3">#{e.seq} · {e.day}</span> {e.text}</li>)}</ol>
      {v.pages > 1 && <div className="modes-pager">
        <Button size="sm" variant="ghost" disabled={v.page <= 1} onClick={() => onPage(v.page - 1)}>更新的</Button>
        <span className="num text-3">{v.page} / {v.pages}</span>
        <Button size="sm" variant="ghost" disabled={v.page >= v.pages} onClick={() => onPage(v.page + 1)}>更早的</Button>
      </div>}
    </details>}
  </section>;
}

function History({ view: v, catalog, showcase }: { view: RecordView; catalog: ModeCatalog | null; showcase: CatalogShowcase | null }) {
  const h = v.history;
  const points = useMemo(() => {
    if (!h) return [];
    const index = catalog ? indexSeries(h.curve.map((p) => p.day), catalog) : h.curve.map(() => null);
    return h.curve.map((p, i) => ({ day: p.day, mode: p.return_pct, index: index[i] ?? null }));
  }, [h, catalog]);
  const regimes = useMemo(() => !h ? null : showcase ? { rows: showcase.by_regime, outside: 0 }
    : catalog && h.trade_rows.length ? tradesByRegime(h.trade_rows, catalog) : null, [h, showcase, catalog]);
  if (!h) return <section className="modes-section" aria-label="历史回测">
    <h3 className="modes-h3">历史回测</h3>
    <p className="modes-empty">{v.history_note ?? "还没有历史回测"}</p>
  </section>;
  const days = showcase ? showcase.stats.days : buyDays(h.trade_rows);
  const notes = showcase ? showcase.notes : historyNotes(h, days);
  const yearDays = (year: string): number => showcase ? showcase.by_year.find((y) => y.year === year)?.days ?? 0 : buyDays(h.trade_rows.filter((t) => t[0].startsWith(year)));
  return <section className="modes-section" aria-label="历史回测">
    <h3 className="modes-h3">历史回测</h3>
    {showcase && <Gates showcase={showcase} />}
    <p className="modes-big num"><span className={tone(h.return_pct)}>{pct(h.return_pct)}</span><span className="modes-big-sub">累计 · 同期上证 {pct(h.index_pct)}</span></p>
    <p className="modes-sub num">{h.range.start} 至 {h.range.end} · 最大回撤 {fmtDd(h.max_drawdown_pct)} · 出手 {days} 天 · 成交 {h.trades} 笔 · 赚钱的笔数占比 {h.win_rate === null ? "—" : `${h.win_rate.toFixed(1)}%`}</p>
    <p className="modes-note">模拟本金 20 万，每笔已扣成本。{h.source === "run" && (h.range_note ? `正式回测。${h.range_note}。` : "正式回测，和定模式时右侧的估算是同一段时间；估算只用每天前 20 只、撮合做了简化，两者会有出入。")}</p>
    {notes.length > 0 && <ul className="modes-honest" aria-label="要知道的事">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    {v.history_note && <p className="modes-note">{v.history_note}</p>}
    {points.length >= MIN_CURVE_DAYS && <CurveChart points={points} label="历史回测" />}
    {h.by_year.length > 0 && <div className="modes-table-wrap"><table className="modes-table" aria-label="按年分段">
      <thead><tr><th scope="col">年份</th><th scope="col">累计</th><th scope="col">最大回撤</th><th scope="col">出手天数</th><th scope="col">成交笔数</th><th scope="col">赚钱的笔数占比</th><th scope="col">同期上证</th></tr></thead>
      <tbody>{h.by_year.map((y) => {
        const d = yearDays(y.year);
        return <tr key={y.year}>
          <th scope="row" className="num">{y.year}</th>
          <td className={cn("num", tone(y.return_pct))}>{pct(y.return_pct)}</td>
          <td className="num">{fmtDd(y.max_drawdown_pct)}</td>
          <td className="num">{d} 天{d < FEW_DAYS && <> · <span className="modes-few-tag">样本少</span></>}</td>
          <td className="num">{y.trades} 笔</td>
          <td className="num">{y.win_rate === null ? "—" : `${y.win_rate.toFixed(1)}%`}</td>
          <td className={cn("num", tone(y.index_pct))}>{pct(y.index_pct)}</td>
        </tr>;
      })}</tbody>
    </table></div>}
    {regimes && <table className="modes-table" aria-label="按行情冷热分档">
      <thead><tr><th scope="col">行情冷热</th><th scope="col">出手天数</th><th scope="col">赚钱的笔数占比</th><th scope="col">平均每笔</th></tr></thead>
      <tbody>{regimes.rows.map((r, i) => <tr key={i}>
        <th scope="row">{REGIME_LABELS[i]}</th>
        <td className="num">{r.days} 天{r.days > 0 && r.days < FEW_DAYS && <> · <span className="modes-few-tag">样本少</span></>}</td>
        <td className="num">{r.win_rate === null ? "没有成交" : `${r.win_rate.toFixed(1)}%`}</td>
        <td className={cn("num", tone(r.avg_pct))}>{pct(r.avg_pct)}</td>
      </tr>)}</tbody>
    </table>}
    {regimes && <p className="modes-note">行情冷热看的是买入前一个交易日（选出这只票那天）收盘的档位{regimes.outside ? `；有 ${regimes.outside} 笔买在打法数据覆盖的日子以外，没有归档` : ""}。</p>}
  </section>;
}

/** 内置模式的六条门槛逐条、定规矩时没用过 / 用过的两段对比、固定说明（都从打法目录读） */
function Gates({ showcase: c }: { showcase: CatalogShowcase }) {
  if (!c.gates?.length) return null;
  const seg = (label: string, x: CatalogShowcase["split"]["unseen"]) => x
    ? `${label} ${x.first.slice(0, 4)}–${x.last.slice(0, 4)}：${pct(x.return_pct)}（同期上证 ${pct(x.index_pct)}）` : null;
  const split = [seg("定规矩时没用过的", c.split?.unseen ?? null), seg("用过的", c.split?.seen ?? null)].filter(Boolean);
  return <div className="modes-gate-block" aria-label="六条门槛">
    <p className="modes-sub">{c.gates.length === 6 ? "六" : c.gates.length}条门槛{c.status === "passed" ? "都过了" : `过了 ${c.gates.filter((g) => g.pass).length} 条，观察中`}</p>
    <ul className="modes-gates">{c.gates.map((g) => <li key={g.key} className={g.pass ? "is-pass" : "is-miss"}>
      {g.pass ? <Check aria-label="过了" /> : <TriangleAlert aria-label="没过" />}
      <span>{g.label}：{g.detail}</span>
    </li>)}</ul>
    {split.length > 0 && <p className="modes-sub num">{split.join("；")}</p>}
    {c.disclosure && <p className="modes-note">{c.disclosure}</p>}
  </div>;
}

const fmtDd = (v: number | null | undefined): string => v === null || v === undefined ? "—" : `${v.toFixed(2)}%`;

export interface CurvePoint { day: string; mode: number; index: number | null }
export function curveOption(points: readonly CurvePoint[], label: string, p: ReturnType<typeof usePalette>) {
  return {
    animation: false,
    grid: { left: 8, right: 52, top: 16, bottom: 24 },
    tooltip: { trigger: "axis", valueFormatter: (x: number | null) => x === null || x === undefined ? "—" : `${x > 0 ? "+" : ""}${Number(x).toFixed(2)}%` },
    xAxis: { type: "category", data: points.map((x) => x.day), boundaryGap: false, axisTick: { show: false }, axisLabel: { fontSize: 11 } },
    yAxis: { type: "value", position: "right", scale: true, splitNumber: 4, axisLabel: { formatter: "{value}%", fontSize: 11 } },
    series: [
      { type: "line", name: label, data: points.map((x) => Math.round(x.mode * 100) / 100), showSymbol: false, lineStyle: { width: 1.5, color: p.primary }, itemStyle: { color: p.primary } },
      { type: "line", name: "同期上证", data: points.map((x) => x.index === null ? null : Math.round(x.index * 100) / 100), showSymbol: false, lineStyle: { width: 1, color: p.benchmark }, itemStyle: { color: p.benchmark } },
    ],
  };
}

function CurveChart({ points, label }: { points: CurvePoint[]; label: string }) {
  const p = usePalette();
  const option = useMemo(() => curveOption(points, label, p), [points, label, p]);
  return <figure className="modes-chart" aria-label={`${label}和同期上证`}>
    <figcaption className="modes-legend"><span className="modes-swatch is-mode" />{label}<span className="modes-swatch is-index" />同期上证</figcaption>
    <EChart option={option} height={220} />
  </figure>;
}

// ---------------------------------------------------------------- 每一笔

interface Row { buy: string; code: string; name: string; buyPrice: number | null; sell: string | null; sellPrice: number | null; ret: number | null; why: string; whySold: string | null }
const fromRun = (t: TradeRow): Row => ({ buy: t.buy_date, code: t.code, name: t.name, buyPrice: t.buy_price, sell: t.sell_date, sellPrice: t.sell_price, ret: t.return_pct, why: t.why_bought, whySold: t.why_sold });
const fromTuple = (t: TradeTuple): Row => ({ buy: t[0], code: t[1], name: t[2], buyPrice: t[3], sell: t[4], sellPrice: t[5], ret: t[6], why: shortBuyReason(t[7]), whySold: t[8] });
const PAGE = 50;

function Trades({ view: v, hide }: { view: RecordView; hide: boolean }) {
  const h = v.history;
  const file = h?.trades_file ?? null;
  const hasRun = v.summary.status === "recording" || v.trades.length > 0;
  const hasHistory = !!h && (!!file || h.trade_rows.length > 0);
  const [picked, setSource] = useState<"run" | "history" | null>(null);
  // 默认：实跑记录里有成交就先看实跑的，没有就看历史回测的
  const source = picked ?? (v.trades.length > 0 || !hasHistory ? "run" : "history");
  const [shown, setShown] = useState(PAGE);
  const history = useQuery({ ...showcaseTradesQuery(file ?? ""), enabled: source === "history" && !!file });
  const rows = useMemo(() => {
    const list = source === "run" ? v.trades.map(fromRun)
      : file ? (history.data?.trades ?? []).map(fromTuple) : (h?.trade_rows ?? []).map(fromTuple);
    return [...list].sort((a, b) => b.buy.localeCompare(a.buy));
  }, [source, v.trades, h, file, history.data]);
  if (!hasRun && !hasHistory) return null;
  const loading = source === "history" && !!file && history.isPending;
  return <section className="modes-section" id="trades" aria-label="每一笔">
    <div className="modes-h3-row">
      <h3 className="modes-h3">每一笔</h3>
      {hasRun && hasHistory && <SegmentedToggle label="哪一份记录" value={source} onChange={(x) => { setSource(x); setShown(PAGE); }}
        options={[{ key: "run", label: "实跑记录" }, { key: "history", label: "历史回测" }]} />}
    </div>
    {loading && <p role="status" className="text-caption text-3">正在取历史回测的逐笔…</p>}
    {source === "history" && history.error && <p className="modes-empty">逐笔没取到：{errText(history.error)}</p>}
    {rows.length === 0 ? !loading && !history.error && <p className="modes-empty">{source === "run" ? "实跑记录里还没有成交" : "没有成交"}</p>
      : <div className="modes-table-wrap"><table className="modes-table modes-trades" aria-label={source === "run" ? "实跑记录的每一笔" : "历史回测的每一笔"}>
        <thead><tr><th scope="col">买入日</th><th scope="col">股票</th><th scope="col">买价</th><th scope="col">卖出日</th><th scope="col">卖价</th><th scope="col">盈亏</th><th scope="col">当时因为什么买</th><th scope="col">因为什么卖</th></tr></thead>
        <tbody>{rows.slice(0, shown).map((t, i) => <tr key={`${t.buy}-${t.code}-${i}`} onClick={() => openStock(t.code, { name: t.name, date: t.sell ?? t.buy })}>
          <td className="num">{t.buy}</td>
          <td><StockLink code={t.code} name={t.name} meta={{ date: t.sell ?? t.buy }} /></td>
          <td className="num">{masked(hide, price(t.buyPrice))}</td>
          <td className="num">{t.sell ?? "还拿着"}</td>
          <td className="num">{t.sell ? masked(hide, price(t.sellPrice)) : "—"}</td>
          <td className={cn("num", tone(t.ret))}>{pct(t.ret)}</td>
          <td className="modes-why">{t.why}</td>
          <td className="modes-why">{t.whySold ?? "—"}</td>
        </tr>)}</tbody>
      </table></div>}
    {rows.length > shown && <Button size="sm" variant="ghost" onClick={() => setShown(shown + PAGE)}>再看 {Math.min(PAGE, rows.length - shown)} 笔（共 {rows.length} 笔）</Button>}
  </section>;
}

// ---------------------------------------------------------------- 规矩

function RulesTab({ id, rules }: { id: string; rules: RulesView | null }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!rules) return <p role="status" className="text-caption text-3">正在读取…</p>;
  const adopt = async () => {
    setBusy(true); setError("");
    try {
      const r = await modesApi.adopt(id);
      if (!r.ok) { setError(r.errors.map((e) => e.message).join("；")); return; }
      await client.invalidateQueries({ queryKey: MODES_KEY });
      navigate(`/modes?m=${encodeURIComponent(r.id)}`, { state: { saved: savedLine(r) } });
    } catch (e) { setError(saveErrText(e)); }
    finally { setBusy(false); }
  };
  const edit = () => navigate(`/modes/new?id=${encodeURIComponent(id)}`);
  return <RulesPanel rules={rules} error={error} busy={busy} onAdopt={adopt} onEdit={edit}
    advanced={rules.kind === "mine" ? `/modes/advanced?m=${encodeURIComponent(id)}&pane=rules` : null} />;
}

/** 「规矩」页签（展示，不取数） */
export function RulesPanel({ rules, error, busy, onAdopt, onEdit, advanced }: {
  rules: RulesView; error?: string; busy?: boolean; onAdopt: () => void; onEdit: () => void; advanced: string | null;
}) {
  return <div className="modes-rules">
    <FourRules rules={rules.rules} />
    {error && <Notice tone="error" role="alert">{error}</Notice>}
    <div className="modes-actions">
      {rules.kind === "showcase" && <Button variant="primary" loading={busy} onClick={onAdopt}>定成我的模式</Button>}
      {rules.kind === "mine" && <Button variant="primary" onClick={onEdit}>改规矩</Button>}
      {advanced && <Link to={advanced} className="modes-quiet-link">高级编辑</Link>}
    </div>
    {rules.kind === "mine" && <p className="modes-note">改规矩会存成新的一版，实跑记录从新版那天起另记，旧版的记录保留可看。</p>}
    <p className="modes-source">{sourceLine(rules.provenance.name, rules.provenance.version)}</p>
  </div>;
}

