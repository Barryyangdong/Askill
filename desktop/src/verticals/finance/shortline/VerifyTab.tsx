/**
 * 情绪复盘 · 明日验证:复盘那晚自己写下「明天哪个读数会往哪走」,下一个交易日收盘后自动对账。
 * 移植自 Vibe AStock v2.0.0 的「我自己的验证条件」;另加两样 VA 没有的:
 *   - 基准发生率:这个方向历史上本来多常见,判对一次值多少;
 *   - 「事后」:下一场开盘竞价(09:15)以后才写或改的条件照样对账,但不计入命中率。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ClipboardCheck, History, Lock, PenLine, Plus, X } from "lucide-react";
import { backend } from "@/lib/backend";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { useAiPage } from "../../../core/ai/pageContext";
import { cleanReason } from "./api";
import { Section } from "./FactsPanels";
import { rate, reading, safeArray } from "./format";
import { useShortlineView } from "./useView";
import type { Check, Direction, ItemResult, PlanItem, ReadingKind, Summary, TrackDay, VerifyMetric, VerifyResult } from "./viewTypes";
import { GapsAndSource, ViewSlot } from "./ViewBits";
import type { ViewTabProps } from "./WeeklyTab";

export const MAX_ITEMS = 8;
export const REASON_MAX = 200;

/** 噪声阈值:比率与涨跌幅都按「个百分点」说,别写成「超过 0.05」 */
export function epsText(eps: number, kind: ReadingKind, unit: string): string {
  if (kind === "rate") return `${Math.round(eps * 100)} 个百分点`;
  if (kind === "pct") return `${eps} 个百分点`;
  return `${eps}${unit}`;
}

/** 多大的变动才算升降:家数 / 板数阈值不到 1 时,差 1 就算 */
export function moveRule(eps: number, kind: ReadingKind, unit: string): string {
  if (kind === "count" && eps < 1) return `差 1${unit}就算升降`;
  return `变动超过 ${epsText(eps, kind, unit)} 才算升降`;
}

const DIR_TONE: Record<Direction, string> = { up: "bg-up/15 text-up", down: "bg-down/15 text-down", flat: "bg-layer text-2" };
/** 输入框：28px、4px 圆角、选中底色 */
const FIELD = "h-7 rounded border border-line-strong bg-selected px-2 text-caption text-1";

function Verdict({ v }: { v: boolean | null }) {
  if (v === null) return <span className="rounded-xs bg-layer px-1.5 py-0.5 text-micro font-medium text-3">判不了</span>;
  return v
    ? <span className="rounded-xs bg-selected px-1.5 py-0.5 text-micro font-medium text-1">成立</span>
    : <span className="rounded-xs bg-layer px-1.5 py-0.5 text-micro font-medium text-2">不成立</span>;
}

/** 汇总一句:分母只算判得了的;超额只在有基准的那批上算 */
export function summaryText(s: Summary): string {
  if (!s.total) return "";
  const parts = [`${s.total} 条里判得了 ${s.decided} 条,成立 ${s.hit} 条${s.rate != null ? `(命中率 ${rate(s.rate)})` : ""}`];
  if (s.undecidable) parts.push(`${s.undecidable} 条读数没取到、判不了`);
  if (s.baseline_covered && s.expected_rate != null) {
    parts.push(`有历史基准的 ${s.baseline_covered} 条:照历史常态随口猜能对 ${rate(s.expected_rate)}${s.edge != null ? `,实际${s.edge >= 0 ? "多" : "少"}对 ${Math.round(Math.abs(s.edge) * 100)} 个百分点` : ""}`);
  }
  return parts.join(";");
}

function Baseline({ x }: { x: Pick<ItemResult, "baseline" | "baseline_samples" | "baseline_reason" | "baseline_note"> }) {
  if (x.baseline == null) return x.baseline_reason ? <p className="text-micro text-3">基准发生率算不出:{x.baseline_reason}</p> : null;
  return (
    <p className="text-micro text-muted-foreground">
      这个方向历史上出现过 {rate(x.baseline)}({x.baseline_samples} 对可比日){x.baseline_note && <span className="text-warn"> · {x.baseline_note}</span>}
    </p>
  );
}

export function CheckView({ c }: { c: Check }) {
  if (!c.available) return <Section icon={ClipboardCheck} title="上一晚写的条件,对上了吗" available={false} reason={c.reason}>{null}</Section>;
  const results = safeArray<ItemResult>(c.results);
  return (
    <Section icon={ClipboardCheck} title={`${c.set_date} 晚写的条件 → ${c.date} 对账`}
      hint="读数按这两天收盘的值比;变动没超过噪声阈值算「持平」。">
      {c.provisional && <p role="status" className="mb-2 text-caption text-warn">{c.date} 还没收盘(或东财还没定稿):结果是暂定的,不计入累计战绩。</p>}
      {results.length === 0 ? <p className="text-body text-3">{c.set_date} 那晚没写条件。</p> : (
        <div className="divide-y divide-line">
          {results.map((x) => (
            <div key={x.id} className="py-2 first:pt-0">
              <div className="flex flex-wrap items-center gap-1.5 text-body font-semibold text-1">
                {x.label}
                <span className={cn("rounded-xs px-1.5 py-0.5 text-micro font-medium", DIR_TONE[x.direction])}>写的:{x.direction_label}</span>
                <span className="text-caption font-normal text-2">实际:{x.actual_label ?? "读数没取到"}</span>
                <Verdict v={x.verified} />
                {x.late && <span className="rounded-xs border border-warn/60 px-1.5 py-0.5 text-micro font-medium text-warn" title="下一场开盘竞价(09:15)以后才写或改的">事后,不计入</span>}
              </div>
              <p className="num mt-0.5 text-micro text-2">
                {c.set_date} {reading(x.prev_value, x.kind, x.unit)} → {c.date} {reading(x.cur_value, x.kind, x.unit)} · {moveRule(x.eps, x.kind, x.unit)}
              </p>
              {x.reason && <p className="text-micro text-3">理由:{x.reason}</p>}
              <Baseline x={x} />
            </div>
          ))}
          <p className="pt-2 text-caption text-2">{summaryText(c.summary)}</p>
        </div>
      )}
    </Section>
  );
}

type Draft = { metric: string; direction: Direction; reason: string };
const toDraft = (items: PlanItem[]): Draft[] => items.map((x) => ({ metric: x.metric, direction: x.direction, reason: x.reason ?? "" }));
const sameDrafts = (a: Draft[], b: Draft[]) => JSON.stringify(a) === JSON.stringify(b);

/** 下一场已经开盘竞价:这晚的条件只读,不给编辑框和保存 */
function LockedPlan({ r, hint }: { r: VerifyResult; hint: string }) {
  const saved = safeArray<PlanItem>(r.plan?.items);
  return (
    <Section icon={Lock} title={`${r.date} 晚写给下一个交易日的条件`} hint={hint}>
      <p role="status" className="mb-2 text-caption text-2">{r.plan.next ?? "下一个交易日"} 已开盘竞价,这晚的条件锁了,不能再写或改。</p>
      {saved.length === 0 ? <p className="text-body text-3">这晚没写条件。</p> : (
        <ul className="divide-y divide-line">
          {saved.map((x) => (
            <li key={x.id} className="py-1.5">
              <div className="flex flex-wrap items-center gap-1.5 text-body text-1">
                {x.label}
                <span className={cn("rounded-xs px-1.5 py-0.5 text-micro font-medium", DIR_TONE[x.direction])}>明天{x.direction_label}</span>
                {x.base_value != null && <span className="num text-micro text-3">今天 {reading(x.base_value, x.kind, x.unit)}</span>}
              </div>
              {x.reason && <p className="text-micro text-3">理由:{x.reason}</p>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function PlanEditor({ r, onSaved }: { r: VerifyResult; onSaved: () => void }) {
  const metrics = safeArray<VerifyMetric>(r.metrics);
  const directions = safeArray<{ key: Direction; label: string }>(r.directions);
  const saved = safeArray<PlanItem>(r.plan?.items);
  const savedDrafts = toDraft(saved);
  const [items, setItems] = useState<Draft[]>(savedDrafts);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // 换日期 / 重读后以后端为准
  useEffect(() => { setItems(toDraft(saved)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [r]);

  const used = new Set(items.map((x) => x.metric));
  const free = metrics.filter((m) => !used.has(m.key));
  const dirty = !sameDrafts(items, savedDrafts);
  const byKey = new Map(metrics.map((m) => [m.key, m]));
  const savedBy = new Map(saved.map((x) => [x.metric, x]));
  const put = (i: number, patch: Partial<Draft>) => setItems(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  async function save() {
    setSaving(true); setMsg(null);
    try {
      await backend.shortlineVerifySave(r.date, items.map((x) => ({ ...x, reason: x.reason.trim() })));
      setMsg({ ok: true, text: items.length ? "已保存,下一个交易日收盘后自动对账" : "已清空这晚的条件" });
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: `没保存上:${cleanReason(e instanceof Error ? e.message : String(e))}` });
    } finally { setSaving(false); }
  }

  const hint = `自己写下的,明天才会想回来看对没对。一个读数一条,最多 ${MAX_ITEMS} 条;下一个交易日 09:15 开盘竞价以后就不能再写或改 —— 看过盘再写的判断不算数。`;
  if (r.plan?.locked) return <LockedPlan r={r} hint={hint} />;
  return (
    <Section icon={PenLine} title={`${r.date} 晚写给下一个交易日的条件`} hint={hint}>
      <div className="space-y-2">
        {items.length === 0 && <p className="text-body text-3">这晚还没写条件。</p>}
        {items.map((it, i) => {
          const m = byKey.get(it.metric);
          const s = savedBy.get(it.metric);
          return (
            <div key={i} className="rounded bg-layer px-3 py-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <select aria-label={`第 ${i + 1} 条的读数`} value={it.metric} onChange={(e) => put(i, { metric: e.target.value })}
                  className={FIELD}>
                  {metrics.filter((x) => x.key === it.metric || !used.has(x.key)).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                </select>
                <select aria-label={`第 ${i + 1} 条的方向`} value={it.direction} onChange={(e) => put(i, { direction: e.target.value as Direction })}
                  className={FIELD}>
                  {directions.map((d) => <option key={d.key} value={d.key}>明天{d.label}</option>)}
                </select>
                <input aria-label={`第 ${i + 1} 条的理由`} value={it.reason} maxLength={REASON_MAX} placeholder="为什么(可选)"
                  onChange={(e) => put(i, { reason: e.target.value })}
                  className={cn(FIELD, "min-w-[12rem] flex-1")} />
                <button type="button" aria-label={`删掉第 ${i + 1} 条`} onClick={() => setItems(items.filter((_, j) => j !== i))}
                  className="rounded p-1 text-3 hover:text-1"><X className="h-3.5 w-3.5" /></button>
              </div>
              {m && (
                <p className="mt-1 text-micro text-3">
                  {m.hint}
                  {s && s.base_value != null && <> · 今天 <b className="num font-medium text-1">{reading(s.base_value, m.kind, m.unit)}</b></>}
                  {` · ${moveRule(m.eps, m.kind, m.unit)}`}
                </p>
              )}
              {s && s.direction === it.direction && <Baseline x={s} />}
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" icon={<Plus />} disabled={items.length >= MAX_ITEMS || !free.length}
          onClick={() => setItems([...items, { metric: free[0]!.key, direction: directions[0]?.key ?? "up", reason: "" }])}>
          加一条
        </Button>
        <Button size="sm" variant="primary" onClick={save} disabled={saving || !dirty}>
          {saving ? "保存中…" : "保存"}
        </Button>
        {dirty && !saving && <span className="text-micro text-warn">有改动还没保存</span>}
        {msg && <span role="status" className={cn("text-caption", msg.ok ? "text-2" : "err-icon text-error")}>{msg.text}</span>}
      </div>
    </Section>
  );
}

export function TrackView({ t }: { t: VerifyResult["track"] }) {
  const days = safeArray<TrackDay>(t.days);
  return (
    <Section icon={History} title="累计战绩" hint={`${t.from} ~ ${t.to} 之间写过并已对账的条件。事后写的、对账那天还没收盘的,不计入。`}>
      {t.summary.total === 0 && !t.excluded_late && !t.excluded_provisional
        ? <p className="text-body text-3">这段时间还没有对过账的条件。</p>
        : (
          <>
            <p className="text-body text-1">{summaryText(t.summary) || "没有计入的条件"}</p>
            {(t.excluded_late > 0 || t.excluded_provisional > 0) && (
              <p className="mt-1 text-micro text-3">
                没计入:{t.excluded_late > 0 && `事后写的 ${t.excluded_late} 条`}{t.excluded_late > 0 && t.excluded_provisional > 0 && "、"}{t.excluded_provisional > 0 && `对账日还没收盘的 ${t.excluded_provisional} 条`}
              </p>
            )}
            {days.length > 0 && (
              <ul className="num mt-2 space-y-0.5 text-caption text-2">
                {[...days].reverse().map((d) => (
                  <li key={d.set_date}>{d.set_date} → {d.date}:{d.total} 条,判得了 {d.decided},成立 <b className="font-medium text-1">{d.hit}</b>{d.excluded ? `,不计入 ${d.excluded}` : ""}</li>
                ))}
              </ul>
            )}
          </>
        )}
    </Section>
  );
}

export const VERIFY_SUGGESTIONS = ["结合这一天的情绪读数,明天哪几个读数值得写成验证条件", "上一晚的条件哪些对了、哪些错了,错在哪", "我写的条件是不是太容易成立了(看基准发生率)"];

export function verifySummary(r: VerifyResult): string {
  const out = [`明日验证:复盘日 ${r.date}。条件写在复盘那晚,下一个交易日收盘后对账;变动没超过噪声阈值算持平。`];
  const c = r.check;
  if (!c.available) out.push(`上一晚的对账:没算出来(${c.reason})`);
  else {
    const rs = safeArray<ItemResult>(c.results);
    out.push(rs.length ? `${c.set_date} 晚写的条件在 ${c.date} 对账${c.provisional ? "(还没收盘,暂定)" : ""}:` : `${c.set_date} 那晚没写条件。`);
    for (const x of rs) {
      out.push(`- ${x.label} 写的${x.direction_label},实际${x.actual_label ?? "读数没取到"}(${reading(x.prev_value, x.kind, x.unit)}→${reading(x.cur_value, x.kind, x.unit)}):${x.verified == null ? "判不了" : x.verified ? "成立" : "不成立"}${x.late ? ",事后写的不计入" : ""}${x.baseline != null ? `;这个方向历史上出现过 ${rate(x.baseline)}` : ""}${x.reason ? `;理由:${x.reason}` : ""}`);
    }
    if (rs.length) out.push(summaryText(c.summary));
  }
  const plan = safeArray<PlanItem>(r.plan?.items);
  if (r.plan?.locked) out.push(`${r.plan.next ?? "下一个交易日"} 已开盘竞价,${r.date} 晚的条件锁了,不能再写或改。`);
  out.push(plan.length ? `${r.date} 晚写给下一个交易日的条件:` + plan.map((x) => `${x.label}${x.direction_label}(今天 ${reading(x.base_value, x.kind, x.unit)})${x.reason ? `,理由:${x.reason}` : ""}`).join(";") : `${r.date} 晚还没写条件。`);
  const t = r.track;
  out.push(`累计战绩(${t.from} ~ ${t.to}):${summaryText(t.summary) || "还没有计入的条件"}`);
  out.push(`可选读数:${safeArray<VerifyMetric>(r.metrics).map((m) => `${m.label}(${m.hint})`).join(";")}`);
  if (r.gaps.length) out.push(`缺口:${r.gaps.join(";")}`);
  return out.join("\n");
}

export function VerifyView({ r, onSaved, planRef }: { r: VerifyResult; onSaved: () => void; planRef?: (el: HTMLDivElement | null) => void }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-2">
        <CheckView c={r.check} />
        <div ref={planRef} role="region" aria-label="次日验证条件" tabIndex={-1} className="min-w-0 scroll-mt-4"><PlanEditor r={r} onSaved={onSaved} /></div>
      </div>
      <TrackView t={r.track} />
      <GapsAndSource gaps={safeArray<string>(r.gaps)} source={r.source} />
    </div>
  );
}

/**
 * 打开时把「这晚的条件」滚到眼前;focus 时再把焦点放进第一个输入(盘面「写下次日验证条件」带过来的)。
 * 日报页里嵌的明日验证和单独的次日验证分页共用。
 */
export function usePlanJump(jump: boolean, focus: boolean) {
  const done = useRef(false);
  return useCallback((el: HTMLDivElement | null) => {
    if (!el || !jump || done.current) return;
    done.current = true;
    el.scrollIntoView?.({ block: "start" });
    if (focus) (el.querySelector<HTMLElement>("select, button:not(:disabled)") ?? el).focus({ preventScroll: true });
  }, [jump, focus]);
}

export function VerifyTab({ day, refreshNonce, onBusy, focusPlan = false }: ViewTabProps & { focusPlan?: boolean }) {
  const focusEditor = usePlanJump(focusPlan, focusPlan);
  const [st, reload] = useShortlineView<VerifyResult>("shortline_verify", day, undefined, refreshNonce, onBusy);
  const r = st.state === "done" ? st.data : null;
  useAiPage(r ? {
    key: `shortline:verify:${day}`,
    title: `明日验证 ${day}`,
    context: verifySummary(r),
    suggestions: VERIFY_SUGGESTIONS,
  } : null);
  return (
    <ViewSlot st={st} label="明日验证">{(d) => <VerifyView r={d} onSaved={reload} planRef={focusEditor} />}</ViewSlot>
  );
}
