import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ApiError, backend, type LedgerRecord } from "../lib/backend";
import { useQueryClient } from "@tanstack/react-query";
import { ledgerQuery, readLedger } from "../lib/query/personal";
import type { LedgerOverview } from "../../../../../orchestrator/src/contract/ledger.ts";
import { PageHeader } from "../components/ui/PageHeader";
import { Button } from "../components/ui/Button";
import { IconButton } from "../components/ui/IconButton";
import { InfoButton } from "../components/ui/InfoButton";
import { ToolbarGroup } from "../components/ui/Toolbar";
import { fieldClass } from "../components/ui/Field";
import { Skeleton } from "../components/ui/DataState";
import { MonitorStatus } from "../components/MonitorStatus";
import { ChannelChip } from "../components/notify/Channels";
import { marketOfSymbol, normalizeMarketSymbol } from "../lib/marketSymbol";
import { usePrivacyMode } from "../hooks/usePrivacyMode";
import { maskPrivateText } from "../lib/privacy";
import { PATTERN_PRESETS } from "../lib/modeRoutes";
import { recordSource, recordSourceHref } from "../lib/recordSource";
import { JourneyLink } from "../components/JourneyLink";
import { beijingDay } from "../lib/homeTasks";
import { storageGet, storageSet } from "../lib/storage";
import { readDraft } from "../lib/useDraft";
import { OBS_MODES, type ObsMode, RULE_TEMPLATES, templateOf } from "../lib/observationForm";
import {
  changeObservation, observationSlot, readObservationDraft, writeObservationDraft,
  readObservationEdit, writeObservationEdit, type ObservationDraft,
} from "../lib/observationDraft";
import { DUE_PRESETS, observationDueDay } from "../lib/observationCalendar";
import type { VerdictResult } from "../lib/verdicts";
import { useStaleRetry } from "../lib/useStaleRetry";
import { useStockNames } from "../lib/useStockNames";
import { VerdictDue, VerdictReview } from "../components/ui/VerdictPanel";
import { ObservationTrail, type ObservationCheck } from "./ObservationTrail";
import { CalendarTargets } from "./CalendarTargets";
import { TradingEmpty } from "../components/TradingEmpty";
import { Plus, Radar, RefreshCw } from "lucide-react";
import "../components/myStocks.css";
import { favorLabel } from "../components/debate/DebateObservation";
import { verdictLabel } from "../lib/verdicts";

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
const LINK = "text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current";
const statusOf = (r: LedgerRecord) => String(r.status ?? "pending") || "pending";
const isVerdicts = (v: unknown): v is VerdictResult => !!v && typeof v === "object" && Array.isArray((v as VerdictResult).due) && Array.isArray((v as VerdictResult).calibration) && Array.isArray((v as VerdictResult).judged);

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
  return <TradingEmpty icon={Radar} title="还没有观察条件" note="开启盯盘后，自动核对 A 股行情条件，到期提醒复核。">
    <Button variant="primary" icon={<Plus />} onClick={onCreate}>新建观察条件</Button>
  </TradingEmpty>;
}

function StatementEditor({ record, disabled, onSaved, onConflict }: {
  record: LedgerRecord; disabled: boolean; onSaved: (saved: LedgerRecord) => void; onConflict: () => Promise<void>;
}) {
  // 没保存的修改按记录编号留草稿：刷新后回来直接接着改；保存成功或取消就删
  const [draft, setDraftState] = useState(() => readObservationEdit(record.id));
  const setDraft = (next: typeof draft) => {
    setDraftState(next);
    writeObservationEdit(record.id, next && next.text !== String(record.statement ?? "") ? next : null);
  };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!draft) return <button type="button" disabled={disabled} className={`mr-3 ${LINK}`} onClick={() => {
    setDraft({ text: String(record.statement ?? ""), updatedAt: record.updated_at }); setError("");
  }}>编辑正文</button>;
  const stale = record.updated_at !== draft.updatedAt;
  const submit = async () => {
    if (!draft.text.trim() || disabled || saving || stale) return;
    setSaving(true); setError("");
    try {
      onSaved(await backend.ledgerSave("criterion", { ...record, statement: draft.text.trim() }));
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
      <button type="button" className={`ml-2 ${LINK}`} onClick={() => { setDraft({ ...draft, updatedAt: record.updated_at }); setError(""); }}>已核对最新记录</button></p>}
    {error && <p role="alert">{error}</p>}
    <div className="flex gap-2"><button type="button" className="ms-btn" data-primary="" disabled={disabled || saving || stale || !draft.text.trim()} onClick={() => void submit()}>保存正文</button>
      <button type="button" className="ms-btn" disabled={saving} onClick={() => setDraft(null)}>取消编辑</button></div>
  </div>;
}

export function Observations() {
  const [params] = useSearchParams();
  return <ObservationPlan key={observationSlot(params).key} />;
}

function ObservationPlan() {
  const [params] = useSearchParams();
  const { on: hide } = usePrivacyMode();
  const today = beijingDay();
  // 草稿按入口分开。当前目标、原来源和正文留在本标签页。
  const slot = observationSlot(params);
  const [restored] = useState(() => readObservationDraft(slot));
  const [form, setForm] = useState(restored ?? slot.empty);
  const { symbol, statement, mode, template, threshold, due, thesisId, needsReview } = form;
  const [showRestored, setShowRestored] = useState(!!restored);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [formOpen, setFormOpen] = useState(() => !!restored || !!symbol || !!thesisId || params.get("new") === "1");
  const market = marketOfSymbol(symbol);
  const presets = useMemo(() => DUE_PRESETS.map(p => ({ ...p, date: observationDueDay(today, market, p.days) })), [today, market]);
  // 数据：外壳刚读过的台账（查询层，只在内存）先摆出来，再和判定结果一起重读
  const client = useQueryClient();
  const [cachedLedger] = useState(() => client.getQueryData<LedgerOverview>(ledgerQuery.queryKey));
  const [records, setRecords] = useState<LedgerRecord[]>(() => cachedLedger?.records.criterion ?? []);
  const [theses, setTheses] = useState<LedgerRecord[]>(() => cachedLedger?.records.thesis ?? []);
  const [checks, setChecks] = useState<Record<string, ObservationCheck>>({});
  const [verdicts, setVerdicts] = useState<VerdictResult | null>(null);
  const [vErr, setVErr] = useState("");
  const [vLoading, setVLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [recordsReady, setRecordsReady] = useState(() => !!cachedLedger);
  const [loadError, setLoadError] = useState("");
  const [saved, setSaved] = useState("");
  const [savedId, setSavedId] = useState("");
  const [loading, setLoading] = useState(true);
  const [sourceSupported, setSourceSupported] = useState(() => !!cachedLedger?.kinds.criterion?.properties?.workspace_source);
  const [scope, setScopeState] = useState<StatusScope>(() => { const v = storageGet(SCOPE_KEY); return STATUS_SCOPES.some((s) => s.key === v) ? v as StatusScope : "pending"; });
  const setScope = (v: StatusScope) => { setScopeState(v); storageSet(SCOPE_KEY, v); };

  const returnTo = form.source;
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
  const update = (patch: Partial<ObservationDraft>) => {
    if (writing.current) return;
    const next = changeObservation(form, patch);
    writeObservationDraft(slot, next);
    setForm(next);
    setConfirmDiscard(false);
    setError("");
  };
  const clearForm = () => {
    writeObservationDraft(slot, null);
    setForm(slot.empty);
    setShowRestored(false);
    setConfirmDiscard(false);
    setError("");
  };

  const replaceRow = (record: LedgerRecord) => {
    ++readSeq.current;
    setLoading(false);
    setRecords((previous) => previous.map((item) => item.id === record.id ? record : item));
  };
  // quiet：公告还在后台取，悄悄再读一次；不锁住正在写的判定
  const loadVerdicts = useCallback(async (refresh: boolean, quiet = false) => {
    const my = ++vSeq.current; if (!quiet) setVLoading(true);
    try {
      const r: unknown = await backend.verdicts({ refresh });
      if (my !== vSeq.current) return;
      if (isVerdicts(r)) { setVerdicts(r); setVErr(""); } else setVErr("返回的格式不对");
    } catch (e) {
      if (my === vSeq.current) setVErr(e instanceof Error ? e.message : String(e));
    } finally { if (my === vSeq.current) setVLoading(false); }
  }, []);
  useStaleRetry(verdicts, () => { if (!vLoading) void loadVerdicts(false, true); });
  const load = async () => {
    const seq = ++readSeq.current;
    setLoading(true);
    try {
      const [ledger, checks] = await Promise.all([readLedger(client, { fresh: true }), backend.observationChecks()]);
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
  const nameOf = useStockNames(visible.map((r) => String(r.symbol ?? "")));
  const empty = recordsReady && !loadError && records.length === 0 && !requestedId;

  const submit = async () => {
    if (writing.current || busy || hide || needsReview || loading || !recordsReady || loadError) return;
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
      const rule = automatic ? { mode, metric: tpl.metric, operator: tpl.operator, value: tpl.unit ? Number(threshold) : 0 } : null;
      // 等待保存时仍可离开页面。旧请求返回不能删除此后在同一入口写的新草稿。
      const sentDraft = readDraft(slot.key);
      const record = await backend.ledgerSave("criterion", {
        symbol: code, thesis_id: thesisId, type: "decision_point", statement: statement.trim(), due, status: "pending",
        ...(sourceSupported && origin ? { workspace_source: origin } : {}), ...(rule ? { rule } : {}),
      });
      setRecords((previous) => [record, ...previous.filter((r) => r.id !== record.id)]);
      setSavedId(record.id);
      if (readDraft(slot.key) === sentDraft) clearForm();
      setSaved(returnTo && (!sourceSupported || !origin) ? "观察条件已保存；来源未保存" : "观察条件已保存");
      void loadVerdicts(false);
    } catch (e) { setError(e instanceof Error ? e.message : "保存失败"); } finally { writing.current = false; setBusy(false); }
  };

  const control = fieldClass("md", { className: "h-auto min-h-8 py-1.5" });
  return <div>
    <PageHeader title="观察条件" description="仅记录自定条件，不给买卖建议。"
      info={<InfoButton label="观察条件的说明"><p>写下你在等的条件：程序在盘中帮你盯（A 股可选涨停、跌停、涨到、跌到、涨幅、成交额），到日子提醒你回来判定，再回看写下的条件兑现了多少。</p><p>复核日从北京时间今天起，按股票所在市场已公告的交易日计算。也可手动指定日期。</p></InfoButton>}
      actionsLabel="观察条件工具"
      actions={<>
        <ToolbarGroup><IconButton label="刷新" icon={<RefreshCw />} busy={loading || vLoading} disabled={loading || busy} onClick={() => { void load(); void loadVerdicts(true); }} /></ToolbarGroup>
        {(!empty || formOpen) && <ToolbarGroup><IconButton primary label={formOpen ? "收起新建" : "新建观察条件"} icon={<Plus />} aria-expanded={formOpen} aria-controls="observation-form" onClick={() => setFormOpen((v) => !v)}>{formOpen ? "收起新建" : "新建观察条件"}</IconButton></ToolbarGroup>}
      </>} />
    <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 [&>section]:mb-0"><MonitorStatus /><ChannelChip /></div>
    {returnTo && <p className="mb-3 text-xs"><Link className={LINK} to={returnTo}>← 返回来源</Link>{!sourceSupported && recordsReady && <span className="ml-2 text-muted-foreground">当前服务不支持保存来源。</span>}</p>}
    <CalendarTargets hide={hide} revision={verdicts?.generated_at ?? ""} />

    {/* 到期待你判定：从事件日历挪过来，判定只在这一页做 */}
    <section id="observation-due" aria-label="到期待你判定" className="mb-4 scroll-mt-16">
      <VerdictDue hide={hide} data={verdicts} error={vErr} loading={vLoading} onRetry={() => void loadVerdicts(true)} onChanged={afterVerdict} />
    </section>

    {requestedId && recordsReady && !loadError && !visible.length && <p role="status">原条件已删除或无法定位；未选择同股其他条件。</p>}
    <form id="observation-form" hidden={!formOpen} className={`panel mb-4 gap-3 p-4 sm:grid-cols-2 ${formOpen ? "grid" : "hidden"}`} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      {showRestored && <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-layer px-3 py-2 text-xs sm:col-span-2">
        <span role="status" className="text-accent">已恢复草稿</span>
        {!hide && <div className="order-last flex min-w-0 basis-full flex-wrap gap-x-3 gap-y-1 text-2 sm:order-none sm:basis-auto">
          <span className="break-all font-mono">{symbol || "待填股票"}</span>
          <span className="break-all">{tpl.label.replace("了提醒我", "")}{tpl.unit && threshold && ` ${threshold}${tpl.unit}`}</span>
          {tpl.metric && <span>{OBS_MODES[mode]}</span>}
          <span className="whitespace-nowrap">{due || "未设复核日"}</span>
        </div>}
        {!hide && (confirmDiscard ? <>
          <button className="link text-warn" type="button" disabled={busy} onClick={clearForm}>确认放弃草稿</button>
          <button className={LINK} type="button" onClick={() => setConfirmDiscard(false)}>继续填写</button>
        </> : <button className={`ml-auto ${LINK}`} type="button" disabled={busy} onClick={() => setConfirmDiscard(true)}>放弃草稿</button>)}
      </div>}
      <label className="grid gap-1 text-xs">股票代码<input ref={symbolInput} required className={control} value={symbol} onChange={(e) => update({ symbol: e.target.value })} /></label>
      <label className="grid gap-1 text-xs">关联论点<select ref={thesisInput} className={control} value={thesisId} onChange={(e) => update({ thesisId: e.target.value })}><option value="">不关联，单独一条</option>{theses.filter((t) => t.symbol === normalizeMarketSymbol(symbol)).map((t) => <option key={t.id} value={t.id}>{hide ? maskPrivateText(String(t.title)) : String(t.title)}</option>)}</select></label>
      <fieldset className="m-0 grid gap-1.5 border-0 p-0 text-xs sm:col-span-2">
        <legend className="mb-1">提醒条件 · A 股盘中开启盯盘后核对</legend>
        <div className="ms-chips" role="group" aria-label="快捷条件">{RULE_TEMPLATES.map((t) => <button key={t.key} type="button" className="ms-chip" aria-pressed={template === t.key} onClick={() => update({ template: t.key })}>{t.label}</button>)}</div>
        {tpl.unit && <label className="flex items-center gap-2">{tpl.label}<input ref={thresholdInput} aria-label="条件阈值" type={hide ? "password" : "text"} inputMode="decimal" className={`${control} w-32`} value={threshold} onChange={(e) => update({ threshold: e.target.value })} />{tpl.unit}</label>}
        {tpl.metric && <>
          <div className="ms-chips" role="group" aria-label="触达后的核验方式">{(Object.keys(OBS_MODES) as ObsMode[]).map(m=><button type="button" key={m} className="ms-chip" aria-pressed={mode===m} onClick={() => update({ mode: m })}>{OBS_MODES[m]}</button>)}</div>
          <p className="text-3">{mode==="once"?"首个满足条件的行情快照即完成判定。":mode==="close"?"首次触达后，按当日收盘快照再次判定。缺少收盘读数时留待人工复核。":"首次触达后保留读数，复核日改为当天，由你判定。"}</p>
        </>}
        {tpl.metric && !tpl.unit && <span className="text-muted-foreground">盘中价格碰到当天{tpl.metric === "limit_up" ? "涨停价" : "跌停价"}算触达，无需填数。</span>}
        {tpl.metric && <details className="rounded-lg bg-layer px-3 py-2 text-2">
          <summary className="cursor-pointer">
            <span className="font-medium text-1">如何收到提醒</span>
            <span className="ml-2">命中后在「提醒」里查看</span>
          </summary>
          <p className="mt-2">保存后，在下方条件卡片的「最近核对」查看进度。已判定的条件可在「全部」中查看。</p>
          <p className="mt-1">请保持本机程序运行，在本页上方的「后台监测」点「开启」。命中消息可在<Link className={LINK} to="/inbox">提醒</Link>里查看；接上微信或飞书、企业微信、钉钉的群以后同时发过去，也在本页上方设置。</p>
        </details>}
      </fieldset>
      <label className="grid gap-1 text-xs sm:col-span-2">观察什么<textarea ref={statementInput} required maxLength={1000} placeholder={tpl.hint} className={control} value={hide ? "••••" : statement} readOnly={hide} onChange={(e) => update({ statement: e.target.value })} /></label>
      <div className="grid gap-1 text-xs sm:col-span-2">
        <label className="grid gap-1">复核日期<input type="date" className={`${control} w-44`} value={due} onChange={(e) => update({ due: e.target.value })} /></label>
        <div className="flex flex-wrap items-center gap-1.5">{presets.map(({ label, date }) =>
          <button key={label} type="button" className="ms-chip disabled:opacity-50" disabled={!date} aria-pressed={due === date} title={date || undefined} onClick={() => date && update({ due: date })}>{label}</button>)}</div>
        {presets.some(p => !p.date) && <p className="text-3">{market ? "部分日期超出已核实的交易日历，请手选复核日。" : "填入股票代码后可选对应市场的交易日，也可手选日期。"}</p>}
      </div>
      {needsReview && <div className="rounded-lg border border-line-strong p-3 text-xs sm:col-span-2">
        <p role="alert" className="text-warn">草稿信息不完整，请重新核对股票和条件。请检查核验方式、阈值和复核日。</p>
        <button type="button" className={`mt-2 ${LINK}`} disabled={hide} onClick={() => update({ needsReview: false })}>我已核对股票和条件</button>
      </div>}
      <div className="sm:col-span-2"><Button type="submit" variant="primary" disabled={busy || hide || needsReview || loading || !recordsReady || !!loadError}>{busy ? "保存中…" : "确认建立观察条件"}</Button>{hide && <span className="ml-3 text-caption text-3">隐私模式下不能新建，关掉隐私模式（按 .）再写。</span>}</div>
    </form>
    {saved && <p role="status" className="mb-3 text-xs text-1">{saved} <Link className="ml-2 underline" to={`/observations?${savedQuery}`}>查看刚保存的条件 →</Link></p>}
    {loadError && <p role="alert" className="mb-3 text-sm text-warning">{loadError} <button type="button" className="link" disabled={loading || busy} onClick={() => void load()}>重新读取</button></p>}
    {error && <p role="alert" className="mb-3 text-sm text-warning">{error}</p>}

    {empty && !formOpen ? <ObservationStart onCreate={() => setFormOpen(true)} /> : <>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        {!requestedId ? <div className="ms-chips" role="group" aria-label="按状态看">{STATUS_SCOPES.map((s) => <button key={s.key} type="button" className="ms-chip" aria-pressed={scope === s.key} onClick={() => setScope(s.key)}>{s.label}<b>{recordsReady ? counts[s.key] : "—"}</b></button>)}</div>
          : <span>{recordsReady ? `共 ${visible.length} 条` : "观察记录尚未读取"}</span>}
        <Link className="link text-caption" to="/journal/plans">查看执行复核</Link></div>
      {loading && <div role="status" className="panel my-2 p-4"><span className="sr-only">正在读取观察条件…</span><Skeleton shape="table" rows={4} /></div>}
      {!loading && recordsReady && !loadError && !empty && !visible.length && !requestedId && <p className="my-6 text-sm text-muted-foreground">这个状态下没有观察条件。{scope !== "all" && <button type="button" className={`ml-1 ${LINK}`} onClick={() => setScope("all")}>看全部</button>}</p>}
      {visible.length > 0 && <div className="panel divide-y divide-line">{visible.map((r) => <PlanCard key={r.id} r={r} name={nameOf(String(r.symbol ?? ""))} today={today} hide={hide} check={checks[r.id]}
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

export function PlanCard({ r, name, today, hide, check, disabled, onSaved, onConflict, onStop }: {
  r: LedgerRecord; /** 股票名：记录里只有代码，按浏览器里那份名单换；还没取到就只写代码 */ name?: string; today: string; hide: boolean; check?: ObservationCheck;
  disabled: boolean; onSaved: (rec: LedgerRecord) => void; onConflict: () => Promise<void>; onStop: () => Promise<void>;
}) {
  const pending = statusOf(r) === "pending";
  const overdue = pending && /^\d{4}-\d{2}-\d{2}$/.test(String(r.due ?? "")) && String(r.due) < today;
  const pattern = r.pattern_source as Record<string, unknown> | undefined;
  const sourceHref = recordSourceHref(r.workspace_source);
  const debate = r.debate_source as {point:number;metric:string;threshold:string;favors:string;previous_id?:string;ev:string[]}|undefined;
  return <article id={`observation-${r.id}`} tabIndex={-1} className="break-words px-4 py-4 text-xs outline-none focus-visible:bg-layer">
    <div className="flex flex-wrap justify-between gap-2">
      <JourneyLink className={LINK} to={`/research?symbol=${encodeURIComponent(String(r.symbol ?? ""))}`}>{name && <span className="mr-1.5">{name}</span>}<span className="font-mono">{String(r.symbol ?? "未指定股票")}</span></JourneyLink>
      <span className={overdue ? "text-warn" : "text-3"}>{r.type === "falsifier" && !pending ? verdictLabel(r.type, r.status) : labels[statusOf(r)] ?? "待复核"}{overdue ? " · 逾期未判定" : ""}</span>
    </div>
    {sourceHref && <Link className={LINK} to={sourceHref}>返回记录来源</Link>}
    <p className="my-2 text-sm">{hide ? maskPrivateText(String(r.statement)) : String(r.statement)}</p>
    {debate && <div className="mb-2 flex flex-wrap gap-3 text-caption text-2">
      <span>分歧 {debate.point+1} · {favorLabel(debate.favors)}</span>
      {!hide && <span>{debate.metric} {debate.threshold} · {debate.ev.length} 条引用</span>}
      {debate.previous_id && <Link className={LINK} to={`/observations?id=${encodeURIComponent(debate.previous_id)}`}>上一版</Link>}
      <Link className={LINK} to={`/debate?symbol=${encodeURIComponent(String(r.symbol))}`}>返回复辩 →</Link>
    </div>}
    <ObservationTrail record={r} check={check} hide={hide} today={today} />
    {!!pattern && <p className="my-2 text-muted-foreground">来源：{String(pattern.name)} · v{String(pattern.version)} · 样本日 {String(pattern.sample_date)} {PATTERN_PRESETS[String(pattern.pattern)] && <Link className={LINK} to={`/modes?preset=${encodeURIComponent(PATTERN_PRESETS[String(pattern.pattern)]!)}`}>查看战法详情</Link>}</p>}
    {!!r.verdict_note && <details className="mt-2"><summary>判定依据</summary><p className="mt-2 break-words">{hide ? maskPrivateText(String(r.verdict_note)) : String(r.verdict_note)}</p></details>}
    {!hide && <StatementEditor record={r} disabled={disabled} onSaved={onSaved} onConflict={onConflict} />}
    {pending && <Button variant="ghost" size="sm" className="-ml-2 mt-1" disabled={disabled} onClick={() => void onStop()}>停止观察</Button>}
  </article>;
}
