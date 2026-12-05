import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ApiError, backend, type LedgerRecord } from "../lib/backend";
import { PageHeader } from "../components/ui/PageHeader";
import { MonitorStatus } from "../components/MonitorStatus";
import { normalizeMarketSymbol } from "../lib/marketSymbol";
import { usePrivacyMode } from "../hooks/usePrivacyMode";
import { maskPrivateText } from "../lib/privacy";
import { PATTERN_PRESETS } from "../lib/modeRoutes";
import { recordSource, recordSourceHref } from "../lib/recordSource";
import { workspaceReturn } from "../lib/workspaceJourney";
import { JourneyLink } from "../components/JourneyLink";
import { beijingDay } from "../lib/homeTasks";
import { storageGet, storageSet } from "../lib/storage";
import { DUE_PRESETS, RULE_TEMPLATES, addWeekdays, ruleText, templateOf } from "../lib/observationForm";
import type { VerdictResult } from "../lib/verdicts";
import { VerdictDue, VerdictReview } from "../components/ui/VerdictPanel";
import { CalendarTargets } from "./CalendarTargets";
import { Plus, RefreshCw } from "lucide-react";
import "../components/myStocks.css";
import { beijingText } from "../../../core/lib/beijingTime.ts";

/**
 * /observations 观察条件：写下在等什么 → 程序在盘中帮你盯（A 股可选）→ 到日子回来判定 → 回看写下的条件兑现了多少。
 * 一条观察条件就是台账里的一条 criterion（判据）。个股页「我的观察」、自选卡片、候选、AI 草稿写的都是同一种记录，
 * 判定只在这一页做（原来在事件日历里）。只记录你自己写的条件，不给买卖建议。
 */

const labels: Record<string, string> = { pending: "观察中", met: "条件命中", broken: "已失效", dropped: "已停止" };
type StatusScope = "pending" | "met" | "broken" | "dropped" | "all";
const STATUS_SCOPES: { key: StatusScope; label: string }[] = [
  { key: "pending", label: "观察中" }, { key: "met", label: "条件命中" }, { key: "broken", label: "已失效" },
  { key: "dropped", label: "已停止" }, { key: "all", label: "全部" },
];
const SCOPE_KEY = "vr-observations-scope";
const CHECK_LABEL: Record<string, string> = { waiting: "还没命中", triggered: "条件命中", unknown: "无法判断", expired: "观察期结束" };
const LINK = "text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current";
const statusOf = (r: LedgerRecord) => String(r.status ?? "pending") || "pending";
const isVerdicts = (v: unknown): v is VerdictResult => !!v && typeof v === "object" && Array.isArray((v as VerdictResult).due) && Array.isArray((v as VerdictResult).calibration) && Array.isArray((v as VerdictResult).judged);
const limitRule = (rule: unknown) => { const m = (rule as { metric?: string } | null | undefined)?.metric; return m === "limit_up" || m === "limit_down"; };

/** 观察中的按复核日排（逾期在前、没写日期的最后），其余按更新时间倒序 */
export function sortPlans(rows: readonly LedgerRecord[]): LedgerRecord[] {
  const due = (r: LedgerRecord) => /^\d{4}-\d{2}-\d{2}$/.test(String(r.due ?? "")) ? String(r.due) : "9999-99-99";
  return [...rows].sort((a, b) => {
    const ap = statusOf(a) === "pending", bp = statusOf(b) === "pending";
    if (ap !== bp) return ap ? -1 : 1;
    if (ap) return due(a).localeCompare(due(b));
    return String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? ""));
  });
}

/** 一条观察条件都没有时的起步页 */
export function ObservationStart({ onCreate }: { onCreate: () => void }) {
  return <section className="ms-start" aria-label="开始写观察条件">
    <h2>写下你在等的条件，到日子回来判定</h2>
    <p>观察条件是写给以后的自己：看到什么才算成立、哪天回来看。程序可以在盘中帮你盯行情，到期提醒你；只记录，不给买卖建议。</p>
    <div className="ms-steps">
      <div className="ms-step"><span>1</span><b>写条件</b><p>股票、在等什么、哪天回来判定；可以关联已有的论点。</p>
        <button type="button" className="ms-btn" data-primary="" onClick={onCreate}><Plus />新建观察条件</button></div>
      <div className="ms-step"><span>2</span><b>让程序帮你盯</b><p>A 股可选涨停、跌停、涨到、跌到、涨幅、成交额，盘中开着盯盘时自动核对，命中就提醒；缺数据写「无法判断」。</p></div>
      <div className="ms-step"><span>3</span><b>到期回来判定</b><p>到了日子这页最上面会列出来，对照写下以来的公告标兑现或没兑现；下面的回看数你写的条件兑现了多少。</p></div>
    </div>
  </section>;
}

function StatementEditor({ record, disabled, onSaved, onConflict }: {
  record: LedgerRecord; disabled: boolean; onSaved: (saved: LedgerRecord) => void; onConflict: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<{ text: string; base: LedgerRecord } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!draft) return <button type="button" disabled={disabled} className={`mr-3 ${LINK}`} onClick={() => {
    setDraft({ text: String(record.statement ?? ""), base: record }); setError("");
  }}>编辑正文</button>;
  const stale = record.updated_at !== draft.base.updated_at;
  const submit = async () => {
    if (!draft.text.trim() || disabled || saving || stale) return;
    setSaving(true); setError("");
    try {
      onSaved(await backend.ledgerSave("criterion", { ...draft.base, statement: draft.text.trim() }));
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "正文未保存");
      if (e instanceof ApiError && e.code === "version_conflict") await onConflict();
    } finally { setSaving(false); }
  };
  return <div className="mt-2 grid gap-2">
    <label className="grid gap-1 text-caption text-3">编辑观察正文<textarea className="block w-full rounded border border-line-strong bg-3 p-2 text-body text-1 outline-none focus:border-accent" maxLength={1000} value={draft.text}
      onChange={(e) => setDraft({ ...draft, text: e.target.value })} /></label>
    {stale && <p role="status">服务端记录已更新。请对照上方最新正文，再继续修改。
      <button type="button" className={`ml-2 ${LINK}`} onClick={() => { setDraft({ ...draft, base: record }); setError(""); }}>已核对最新记录</button></p>}
    {error && <p role="alert">{error}</p>}
    <div className="flex gap-2"><button type="button" className="ms-btn" data-primary="" disabled={disabled || saving || stale || !draft.text.trim()} onClick={() => void submit()}>保存正文</button>
      <button type="button" className="ms-btn" disabled={saving} onClick={() => setDraft(null)}>取消编辑</button></div>
  </div>;
}

export function Observations() {
  const [params] = useSearchParams();
  return <ObservationPlan key={["id", "symbol", "thesis"].map((key) => params.get(key) ?? "").join(":")} />;
}

function ObservationPlan() {
  const [params] = useSearchParams();
  const { on: hide } = usePrivacyMode();
  const today = beijingDay();
  // 表单
  const [symbol, setSymbol] = useState(params.get("symbol") ?? "");
  const [statement, setStatement] = useState("");
  const [template, setTemplate] = useState("text");
  const [threshold, setThreshold] = useState("");
  const [due, setDue] = useState("");
  const [thesisId, setThesisId] = useState(params.get("thesis") ?? "");
  // 带着股票 / 论点（或 ⌘K 的「新建观察条件」new=1）来的是来新建的：表单直接打开；否则先看列表，点「新建观察条件」再打开
  const [formOpen, setFormOpen] = useState(() => ["symbol", "thesis"].some((k) => !!params.get(k)) || params.get("new") === "1");
  // 数据
  const [records, setRecords] = useState<LedgerRecord[]>([]);
  const [theses, setTheses] = useState<LedgerRecord[]>([]);
  const [checks, setChecks] = useState<Record<string, { status: string; reason?: string; checked_at: string }>>({});
  const [verdicts, setVerdicts] = useState<VerdictResult | null>(null);
  const [vErr, setVErr] = useState("");
  const [vLoading, setVLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [recordsReady, setRecordsReady] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saved, setSaved] = useState("");
  const [savedId, setSavedId] = useState("");
  const [loading, setLoading] = useState(true);
  const [sourceSupported, setSourceSupported] = useState(false);
  const [scope, setScopeState] = useState<StatusScope>(() => { const v = storageGet(SCOPE_KEY); return STATUS_SCOPES.some((s) => s.key === v) ? v as StatusScope : "pending"; });
  const setScope = (v: StatusScope) => { setScopeState(v); storageSet(SCOPE_KEY, v); };

  const returnTo = workspaceReturn(params.get("returnTo"));
  const requestedSymbol = params.get("symbol") ?? "";
  const requestedId = params.get("id");
  const wantDue = params.get("due") === "1";
  const savedQuery = new URLSearchParams({ id: savedId });
  if (returnTo) savedQuery.set("returnTo", returnTo);
  const symbolInput = useRef<HTMLInputElement>(null);
  const statementInput = useRef<HTMLTextAreaElement>(null);
  const thesisInput = useRef<HTMLSelectElement>(null);
  const thresholdInput = useRef<HTMLInputElement>(null);
  const writing = useRef(false);
  const readSeq = useRef(0);
  const vSeq = useRef(0);
  const tpl = templateOf(template);

  const replaceRow = (record: LedgerRecord) => {
    ++readSeq.current;
    setLoading(false);
    setRecords((previous) => previous.map((item) => item.id === record.id ? record : item));
  };
  const loadVerdicts = useCallback(async (refresh: boolean) => {
    const my = ++vSeq.current; setVLoading(true);
    try {
      const r: unknown = await backend.verdicts({ refresh });
      if (my !== vSeq.current) return;
      if (isVerdicts(r)) { setVerdicts(r); setVErr(""); } else setVErr("返回的格式不对");
    } catch (e) {
      if (my === vSeq.current) setVErr(e instanceof Error ? e.message : String(e));
    } finally { if (my === vSeq.current) setVLoading(false); }
  }, []);
  const load = async () => {
    const seq = ++readSeq.current;
    setLoading(true);
    try {
      const [ledger, checks] = await Promise.all([backend.ledger(), backend.observationChecks()]);
      if (seq !== readSeq.current) return;
      setRecords(ledger.records.criterion ?? []);
      setTheses(ledger.records.thesis ?? []);
      setChecks(checks);
      setSourceSupported(!!ledger.kinds.criterion?.properties?.workspace_source);
      setRecordsReady(true);
      setLoadError("");
    } catch {
      if (seq === readSeq.current) setLoadError("观察记录读取失败，请重试。已有记录可能不是最新。");
    } finally {
      if (seq === readSeq.current) setLoading(false);
    }
  };
  useEffect(() => { void load(); void loadVerdicts(false); return () => { ++readSeq.current; ++vSeq.current; }; }, []);
  // 判过 / 改回待判后两边都重取
  const afterVerdict = () => { void loadVerdicts(false); void load(); };

  useEffect(() => {
    if (recordsReady && requestedId) {
      const element = document.getElementById(`observation-${requestedId}`);
      element?.scrollIntoView({ block: "center" });
      element?.focus();
    }
  }, [recordsReady, requestedId]);
  useEffect(() => {
    if (wantDue && verdicts) document.getElementById("observation-due")?.scrollIntoView({ block: "start" });
  }, [wantDue, verdicts]);

  // 地址指定了范围（某只股票 / 某一条）时按它，状态筛选只管没指定时的全部列表
  const inRange = (r: LedgerRecord) => !requestedSymbol || r.symbol === normalizeMarketSymbol(requestedSymbol);
  const ranged = records.filter((r) => !requestedId && inRange(r));
  const counts = Object.fromEntries(STATUS_SCOPES.map((s) => [s.key, s.key === "all" ? ranged.length : ranged.filter((r) => statusOf(r) === s.key).length])) as Record<StatusScope, number>;
  const visible = sortPlans(records.filter((r) => {
    if (r.id === savedId) return true;
    if (requestedId) return r.id === requestedId;
    return inRange(r) && (scope === "all" || statusOf(r) === scope);
  }));
  const empty = recordsReady && !loadError && records.length === 0 && !requestedId;

  const submit = async () => {
    if (writing.current || busy || hide || loading || !recordsReady || loadError) return;
    setSaved(""); setSavedId(""); setError("");
    const code = normalizeMarketSymbol(symbol);
    if (!code) { setError("股票代码无效，请核对后再保存。"); symbolInput.current?.focus(); return; }
    if (!statement.trim()) { setError("请填写观察内容。"); statementInput.current?.focus(); return; }
    const automatic = tpl.metric !== null;
    if (automatic && !/^\d{6}$/.test(code)) { setError("让程序帮你盯只支持 A 股代码；别的市场选「只写文字」。"); symbolInput.current?.focus(); return; }
    if (automatic && tpl.unit && (!threshold.trim() || !Number.isFinite(Number(threshold)))) { setError(`请填${tpl.label}多少（${tpl.unit}）。`); thresholdInput.current?.focus(); return; }
    if (thesisId && !theses.some((t) => t.id === thesisId && t.symbol === code)) { setError("关联论点与股票不匹配，请重新选择。"); thesisInput.current?.focus(); return; }
    writing.current = true; setBusy(true);
    try {
      const origin = recordSource(returnTo);
      const rule = automatic ? { metric: tpl.metric, operator: tpl.operator, value: tpl.unit ? Number(threshold) : 0 } : null;
      const record = await backend.ledgerSave("criterion", {
        symbol: code, thesis_id: thesisId, type: "decision_point", statement: statement.trim(), due, status: "pending",
        ...(sourceSupported && origin ? { workspace_source: origin } : {}), ...(rule ? { rule } : {}),
      });
      setRecords((previous) => [record, ...previous.filter((r) => r.id !== record.id)]);
      setSavedId(record.id); setStatement(""); setThreshold("");
      setSaved(returnTo && (!sourceSupported || !origin) ? "观察条件已保存；来源未保存" : "观察条件已保存");
      void loadVerdicts(false);
    } catch (e) { setError(e instanceof Error ? e.message : "保存失败"); } finally { writing.current = false; setBusy(false); }
  };

  const control = "rounded border border-border bg-background px-3 py-2 text-xs";
  return <div>
    <PageHeader title="观察条件" description="写下你在等的条件：程序在盘中帮你盯，到日子提醒你回来判定，再回看写下的条件兑现了多少。只记录你自己写的，不给买卖建议。"
      actions={<>
        <button type="button" className="ms-btn" data-primary="" aria-expanded={formOpen} aria-controls="observation-form" onClick={() => setFormOpen((v) => !v)}><Plus />{formOpen ? "收起新建" : "新建观察条件"}</button>
        <button type="button" className="ms-btn" disabled={loading || busy} onClick={() => { void load(); void loadVerdicts(true); }}><RefreshCw />刷新</button>
      </>} />
    <MonitorStatus />
    {returnTo && <p className="mb-3 text-xs"><Link className={LINK} to={returnTo}>← 返回来源</Link>{!sourceSupported && recordsReady && <span className="ml-2 text-muted-foreground">当前服务不支持保存来源。</span>}</p>}
    <CalendarTargets hide={hide} revision={verdicts?.generated_at ?? ""} />

    {/* 到期待你判定：从事件日历挪过来，判定只在这一页做 */}
    <section id="observation-due" aria-label="到期待你判定" className="mb-4 scroll-mt-16">
      <VerdictDue hide={hide} data={verdicts} error={vErr} loading={vLoading} onRetry={() => void loadVerdicts(true)} onChanged={afterVerdict} />
    </section>

    {requestedId && recordsReady && !loadError && !visible.length && <p role="status">原条件已删除或无法定位；未选择同股其他条件。</p>}
    <form id="observation-form" hidden={!formOpen} className="panel mb-4 grid gap-3 p-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="grid gap-1 text-xs">股票代码<input ref={symbolInput} required className={control} value={symbol} onChange={(e) => { setSymbol(e.target.value); setThesisId(""); }} /></label>
      <label className="grid gap-1 text-xs">关联论点<select ref={thesisInput} className={control} value={thesisId} onChange={(e) => setThesisId(e.target.value)}><option value="">不关联，单独一条</option>{theses.filter((t) => t.symbol === normalizeMarketSymbol(symbol)).map((t) => <option key={t.id} value={t.id}>{hide ? maskPrivateText(String(t.title)) : String(t.title)}</option>)}</select></label>
      <fieldset className="m-0 grid gap-1.5 border-0 p-0 text-xs sm:col-span-2">
        <legend className="mb-1">程序帮你盯什么（A 股，盘中开着盯盘时核对）</legend>
        <div className="ms-chips" role="group" aria-label="快捷条件">{RULE_TEMPLATES.map((t) => <button key={t.key} type="button" className="ms-chip" aria-pressed={template === t.key} onClick={() => setTemplate(t.key)}>{t.label}</button>)}</div>
        {tpl.unit && <label className="flex items-center gap-2">{tpl.label}<input ref={thresholdInput} aria-label="条件阈值" type={hide ? "password" : "text"} inputMode="decimal" className={`${control} w-32`} value={threshold} onChange={(e) => setThreshold(e.target.value)} />{tpl.unit}</label>}
        {tpl.metric && !tpl.unit && <span className="text-muted-foreground">盘中价格碰到当天{tpl.metric === "limit_up" ? "涨停价" : "跌停价"}就算命中，提醒你回来看；不用填数。</span>}
      </fieldset>
      <label className="grid gap-1 text-xs sm:col-span-2">观察什么<textarea ref={statementInput} required maxLength={1000} placeholder={tpl.hint} className={control} value={hide ? "••••" : statement} readOnly={hide} onChange={(e) => setStatement(e.target.value)} /></label>
      <div className="grid gap-1 text-xs sm:col-span-2">
        <label className="grid gap-1">复核日期<input type="date" className={`${control} w-44`} value={due} onChange={(e) => setDue(e.target.value)} /></label>
        <div className="flex flex-wrap items-center gap-1.5">{DUE_PRESETS.map((p) => <button key={p.label} type="button" className="ms-chip" aria-pressed={due === addWeekdays(today, p.days)} onClick={() => setDue(addWeekdays(today, p.days))}>{p.label}</button>)}
          <span className="text-muted-foreground">按工作日算，碰上节假日自己改</span></div>
      </div>
      <div className="sm:col-span-2"><button disabled={busy || hide || loading || !recordsReady || !!loadError} className="inline-flex h-8 items-center rounded bg-accent px-3 text-body font-medium text-white hover:bg-accent/90 disabled:opacity-40">{busy ? "保存中…" : "确认建立观察条件"}</button>{hide && <span className="ml-3 text-caption text-3">隐私模式下不能新建，关掉隐私模式（按 .）再写。</span>}</div>
    </form>
    {saved && <p role="status" className="mb-3 text-xs text-1">{saved} <Link className="ml-2 underline" to={`/observations?${savedQuery}`}>查看刚保存的条件 →</Link></p>}
    {loadError && <p role="alert" className="mb-3 text-sm text-warning">{loadError} <button type="button" className="underline" disabled={loading || busy} onClick={() => void load()}>重新读取</button></p>}
    {error && <p role="alert" className="mb-3 text-sm text-warning">{error}</p>}

    {empty && !formOpen ? <ObservationStart onCreate={() => setFormOpen(true)} /> : <>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        {!requestedId ? <div className="ms-chips" role="group" aria-label="按状态看">{STATUS_SCOPES.map((s) => <button key={s.key} type="button" className="ms-chip" aria-pressed={scope === s.key} onClick={() => setScope(s.key)}>{s.label}<b>{recordsReady ? counts[s.key] : "—"}</b></button>)}</div>
          : <span>{recordsReady ? `共 ${visible.length} 条` : "观察记录尚未读取"}</span>}
        <Link className={LINK} to="/journal/plans">实际执行有没有按计划 →</Link></div>
      {loading && <p role="status" className="my-6 text-sm text-muted-foreground">正在读取观察条件…</p>}
      {!loading && recordsReady && !loadError && !visible.length && !requestedId && <p className="my-6 text-sm text-muted-foreground">这个状态下没有观察条件。{scope !== "all" && <button type="button" className={`ml-1 ${LINK}`} onClick={() => setScope("all")}>看全部</button>}</p>}
      {visible.length > 0 && <div className="panel divide-y divide-line">{visible.map((r) => <PlanCard key={r.id} r={r} today={today} hide={hide} check={checks[r.id]}
        disabled={busy || loading || !!loadError} onSaved={replaceRow} onConflict={load}
        onStop={async () => {
          if (writing.current) return;
          writing.current = true; setBusy(true); setError("");
          try { replaceRow(await backend.stopObservation(r.id)); void loadVerdicts(false); }
          catch (e) { setError(e instanceof Error ? e.message : "停止观察未保存，请重试。"); await load(); }
          finally { writing.current = false; setBusy(false); }
        }} />)}</div>}
    </>}

    {/* 回看放最后：数写下的条件兑现了多少，最近判过的可以改回待判 */}
    {verdicts && <section aria-label="回看" className="mt-5"><VerdictReview hide={hide} data={verdicts} error={vErr} loading={vLoading} onChanged={afterVerdict} /></section>}
  </div>;
}

function PlanCard({ r, today, hide, check, disabled, onSaved, onConflict, onStop }: {
  r: LedgerRecord; today: string; hide: boolean; check?: { status: string; reason?: string; checked_at: string };
  disabled: boolean; onSaved: (rec: LedgerRecord) => void; onConflict: () => Promise<void>; onStop: () => Promise<void>;
}) {
  const pending = statusOf(r) === "pending";
  const overdue = pending && /^\d{4}-\d{2}-\d{2}$/.test(String(r.due ?? "")) && String(r.due) < today;
  const rule = ruleText(r.rule);
  const pattern = r.pattern_source as Record<string, unknown> | undefined;
  const sourceHref = recordSourceHref(r.workspace_source);
  return <article id={`observation-${r.id}`} tabIndex={-1} className="px-3 py-3 text-xs outline-none focus-visible:bg-layer">
    <div className="flex flex-wrap justify-between gap-2">
      <JourneyLink className={`font-mono ${LINK}`} to={`/research?symbol=${encodeURIComponent(String(r.symbol ?? ""))}`}>{String(r.symbol ?? "未指定股票")}</JourneyLink>
      <span className={overdue ? "text-warn" : "text-3"}>{labels[String(r.status)] ?? "待复核"}{r.due ? ` · ${r.due}` : ""}{overdue ? " · 已过复核日，到上面判定" : ""}</span>
    </div>
    {sourceHref && <Link className={LINK} to={sourceHref}>返回记录来源</Link>}
    <p className="my-2 text-sm">{hide ? maskPrivateText(String(r.statement)) : String(r.statement)}</p>
    {/* 隐私模式遮自己写的价位；涨停 / 跌停没有自己写的数，照常显示 */}
    {rule && <p className="text-2">程序在盯：{hide && !limitRule(r.rule) ? "••••" : rule}</p>}
    {!!pattern && <p className="my-2 text-muted-foreground">来源：{String(pattern.name)} · v{String(pattern.version)} · 样本日 {String(pattern.sample_date)} {PATTERN_PRESETS[String(pattern.pattern)] && <Link className={LINK} to={`/modes/tactics?preset=${encodeURIComponent(PATTERN_PRESETS[String(pattern.pattern)]!)}`}>在战法库看这条</Link>}</p>}
    {check && <p className="text-muted-foreground">最近核对：{CHECK_LABEL[check.status] ?? check.status}{check.reason ? ` · ${check.reason}` : ""} · {beijingText(check.checked_at)}</p>}
    {!!r.verdict_note && <details className="mt-2"><summary>判定依据</summary><p className="mt-2 break-words">{hide ? maskPrivateText(String(r.verdict_note)) : String(r.verdict_note)}</p></details>}
    {!hide && <StatementEditor record={r} disabled={disabled} onSaved={onSaved} onConflict={onConflict} />}
    {pending && <button type="button" className="mt-2 text-muted-foreground" disabled={disabled} onClick={() => void onStop()}>停止观察</button>}
  </article>;
}
