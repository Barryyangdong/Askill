import { privateDisplay } from "@/lib/privacy";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ClipboardCheck, History } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { backend, ApiError } from "@/lib/backend";
import { TYPE_LABEL, judgedRecord, reopenedRecord, verdictLabel, type Verdict, type VerdictItem, type VerdictResult } from "@/lib/verdicts";
import { shortTime } from "@/lib/chatSources";
import { cn } from "@/lib/utils";
import { beijingText } from "../../../../core/lib/beijingTime.ts";

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));
const BTN = "h-7 rounded border border-line-strong px-2.5 text-caption text-1 hover:bg-layer disabled:opacity-50";

function who(symbol: string | null, name: string) {
  if (!symbol) return null;
  return <span className="mr-1.5 font-medium">{name || symbol}{name && <span className="ml-1 font-mono text-xs text-muted-foreground">{symbol}</span>}</span>;
}

/** 公告的取数时间(北京时间):不点「重新取数」时用的是两小时内的快照,要让人看得见是几点的 */
const fetchedText = (it: VerdictItem) => (it.facts_fetched_at ? `${shortTime(it.facts_fetched_at)} 取` : "");

function DueRow({ it, today, onSaved, hide }: { hide: boolean; it: VerdictItem; today: string; onSaved: () => void }) {
  const [choice, setChoice] = useState<Verdict | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const labels = TYPE_LABEL[it.type];

  const save = async () => {
    if (!choice) return;
    setBusy(true); setErr("");
    try {
      await backend.ledgerSave("criterion", judgedRecord(it.record, choice, note, today));
      onSaved();
    } catch (e) { setErr(`没存上:${errText(e)}`); } finally { setBusy(false); }
  };

  return <li id={`criterion-${it.id}`} tabIndex={-1} className="border-t border-line py-3 first:border-t-0">
    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
      <span className="rounded-xs border border-line-strong px-1.5 py-0.5 text-micro leading-4 text-1">{labels.label}</span>
      {who(it.symbol, it.name)}
      <span className="text-xs text-muted-foreground">到期 {it.due}{it.overdue_days > 0 ? ` · 过了 ${it.overdue_days} 天` : " · 今天到期"}</span>
      {it.thesis && <span className="text-xs text-muted-foreground">· 论点：{it.thesis}</span>}
    </p>
    <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed">{privateDisplay(hide, it.statement)}</p>

    {/* 一条公告都没有时不做折叠:「0 条」和「没有来源 / 没取到」要直接看得见,别藏在点开之后 */}
    {it.facts.length === 0
      ? <p className="mt-2 text-xs text-muted-foreground">{it.facts_source ? `${it.since} 以来：` : ""}{it.facts_note}{it.facts_source && <span className="text-3"> · {[it.facts_source, fetchedText(it)].filter(Boolean).join(" · ")}</span>}</p>
      : <details className="mt-2 text-xs" open={it.facts.length <= 5}>
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{it.since} 以来的公司公告 {it.facts_total} 条</summary>
        <ul className="mt-1.5 space-y-1 border-l border-border/60 pl-3">
          {it.facts.map((f, i) => <li key={`${f.date}-${i}`}><span className="mr-2 font-mono text-muted-foreground">{f.date}</span>{f.title}</li>)}
        </ul>
        <p className="mt-1.5 text-micro text-2">{[it.facts_total > it.facts.length ? `只列最近 ${it.facts.length} 条` : "", it.facts_note, it.facts_source, fetchedText(it)].filter(Boolean).join(" · ")}</p>
      </details>}

    {!choice
      ? <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="标记这条判据">
        <button type="button" className={cn(BTN, "text-foreground")} onClick={() => setChoice("met")}>{labels.met}</button>
        <button type="button" className={cn(BTN, "text-foreground")} onClick={() => setChoice("broken")}>{labels.broken}</button>
        <button type="button" className={cn(BTN, "text-muted-foreground")} onClick={() => setChoice("dropped")}>不再跟踪</button>
      </div>
      : <div className="mt-3 space-y-2">
        <label className="block text-xs text-muted-foreground">
          标记为「{verdictLabel(it.type, choice)}」，写一句依据（可不填）
          {hide ? <input type="password" autoComplete="off" value={note} onChange={e => setNote(e.target.value)} maxLength={1000}
            className="mt-1 w-full rounded border border-line-strong bg-3 px-2.5 py-1.5 text-body" /> :
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2}
            className="mt-1 w-full rounded border border-line-strong bg-3 px-2.5 py-1.5 text-body text-1 outline-none" />}
        </label>
        <div className="flex gap-2">
          <button type="button" disabled={busy} onClick={() => void save()} className={cn(BTN, "border-line-strong bg-selected text-1")}>{busy ? "保存中…" : "确认"}</button>
          <button type="button" disabled={busy} onClick={() => { setChoice(null); setErr(""); }} className={cn(BTN, "text-muted-foreground")}>取消</button>
        </div>
      </div>}
    {err && <p role="alert" className="mt-2 text-xs text-destructive err-icon">{err}</p>}
  </li>;
}

type PanelProps = { hide?: boolean; data: VerdictResult | null; error: string; onChanged: () => void; loading?: boolean; onRetry?: () => void };

/** 快照时间按北京时间写成 MM-DD HH:mm；解析不了就原样显示 */
function snapStamp(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return beijingText(d, "md-time");
}

/** 到期待你判定的条件：列出写下以来的公告，自己标兑现 / 没兑现 / 不再跟踪。数据由页面取,标记后调 onChanged 让页面重取 */
export function VerdictDue({ data, error, onChanged, loading = false, onRetry, hide = false }: PanelProps) {
  if (!data) return <GlassCard className="flex items-center gap-3 text-caption"><p role={error?"alert":"status"} className={error?"text-error":"text-3"}>{error?`到期的条件没取到：${error}`:"正在读取到期的条件…"}</p>{onRetry&&<button disabled={loading} onClick={onRetry} className="ml-auto h-7 rounded border border-line-strong px-2.5 text-1 hover:bg-layer disabled:opacity-50">重试</button>}</GlassCard>;
  return <>
    <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-3">
      <p role="status" className="num" title={data.generated_at}>判据快照 {snapStamp(data.generated_at)}{loading?' · 正在核验，暂不可写':error?' · 未更新，暂不可写':''}</p>
      {!data.due.length&&<p>没有到期待判的条件。</p>}
      {onRetry&&<button disabled={loading} onClick={onRetry} className="ml-auto text-2 underline decoration-line-strong underline-offset-2 hover:text-1 disabled:opacity-50">重新读取</button>}
    </div>
    {error&&<p role="alert" className="alert-error mb-2">刷新失败：{error}</p>}
    <fieldset disabled={!!error||loading} className="m-0 min-w-0 border-0 p-0">
    {data.due.length > 0 && <GlassCard className="border-l-2 border-l-accent">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold"><ClipboardCheck className="h-4 w-4 text-3" />到期待你判定（{data.due.length}）</h2>
      <p className="mb-3 text-micro leading-5 text-muted-foreground">到了你写的日子。下面列出写下以来的公司公告，对照后自己标记；只记兑现与否，不算涨跌。</p>
      <ul className="space-y-3">{data.due.map((it) => <DueRow hide={hide} key={it.id} it={it} today={data.today} onSaved={onChanged} />)}</ul>
      {data.gaps.length > 0 && <p className="mt-3 text-micro text-muted-foreground">{data.gaps.join(";")}</p>}
    </GlassCard>}
    </fieldset>
  </>;
}

/** 回看：你写的条件兑现了多少（只数兑现与否，不算涨跌和胜率）+ 最近判过的，可以改回待判 */
export function VerdictReview({ data, error, onChanged, loading = false, hide = false }: PanelProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState("");
  if (!data) return null;
  const reopen = async (id: string, record: VerdictResult["judged"][number]["record"]) => {
    setBusyId(id); setErr("");
    try { await backend.ledgerSave("criterion", reopenedRecord(record)); onChanged(); }
    catch (e) { setErr(`没改成:${errText(e)}`); } finally { setBusyId(null); }
  };
  const total = data.calibration.reduce((n, r) => n + r.met + r.broken + r.dropped + r.due_unjudged + r.upcoming + r.no_due, 0);
  return <fieldset disabled={!!error||loading} className="m-0 min-w-0 border-0 p-0">
    <GlassCard>
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold"><History className="h-4 w-4 text-muted-foreground" />回看：写下的条件兑现了多少</h2>
      <p className="mb-3 text-micro leading-5 text-muted-foreground">只数你写的条件有没有兑现，不算涨跌、不算胜率。</p>
      {total === 0
        ? <p className="text-sm text-muted-foreground">还没有条件。在 <Link to="/workbench?tab=chart" className="text-1 underline underline-offset-2">个股</Link> 页选一只股票，「走势」栏目右侧的「我的观察」里写一条带到期日的裁决点，或在本页新建一条，到期时这里和「提醒」会告诉你。</p>
        : <div className="grid gap-3 sm:grid-cols-2">{data.calibration.map((r) => {
          const cells: [string, number][] = [[r.met_label, r.met], [r.broken_label, r.broken], ["不再跟踪", r.dropped], ["到期没判", r.due_unjudged], ["还没到期", r.upcoming], ["没写到期日", r.no_due]];
          return <div key={r.type} className="border-t border-line py-3 first:border-t-0">
            <p className="mb-2 text-xs font-medium">{r.label}</p>
            <dl className="grid grid-cols-3 gap-2 text-center">{cells.map(([k, v]) => <div key={k} className="flex flex-col-reverse rounded-lg bg-muted/30 px-1 py-1.5">
              <dt className="text-micro text-muted-foreground">{k}</dt><dd className="text-base font-semibold tabular-nums">{v}</dd>
            </div>)}</dl>
          </div>;
        })}</div>}

      {data.judged.length > 0 && <div className="mt-4">
        <p className="mb-2 text-xs text-muted-foreground">最近判过的</p>
        <ul className="space-y-2">{data.judged.map((j) => <li key={j.id} className="flex flex-col gap-1 border-b border-border/30 pb-2 text-sm last:border-0 sm:flex-row sm:items-baseline sm:gap-3">
          <span className="shrink-0 font-mono text-xs text-muted-foreground">{j.judged_at || "日期没记"}</span>
          <span className="min-w-0 flex-1">
            <span className="mr-1.5 rounded-xs border border-line-strong px-1 text-micro text-2">{TYPE_LABEL[j.type].label}·{verdictLabel(j.type, j.status)}</span>
            {who(j.symbol, j.name)}<span>{privateDisplay(hide, j.statement)}</span>
            {j.verdict_note && <span className="mt-0.5 block text-xs text-muted-foreground">依据：{privateDisplay(hide, j.verdict_note)}</span>}
          </span>
          <button type="button" disabled={busyId === j.id} onClick={() => void reopen(j.id, j.record)} className={cn(BTN, "shrink-0 self-start text-muted-foreground")}>改回待判</button>
        </li>)}</ul>
      </div>}
      {err && <p role="alert" className="mt-2 text-xs text-destructive err-icon">{err}</p>}
    </GlassCard>
  </fieldset>;
}

/** 到期待判 + 回看，上下摆在一起 */
export function VerdictPanel(props: PanelProps) {
  return <div className="space-y-3"><VerdictDue {...props} />{props.data && <VerdictReview {...props} />}</div>;
}
