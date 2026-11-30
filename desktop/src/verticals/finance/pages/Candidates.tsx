import { useLocalPreference } from "../hooks/useLocalPreference";
import { FormActions, FormField, FormToolbar } from "@/components/ui/FormToolbar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { JourneyLink as Link } from "@/components/JourneyLink";
import { Check, Filter, Minus, RefreshCw, SearchX, X } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { GlassCard } from "@/components/ui/GlassCard";
import { backend, ApiError } from "@/lib/backend";
import {
  METRICS, PAGE_SIZE, STATE_META, UNIVERSES, VERDICT_TABS, candidateQuery, formError, parseStoredForm, rowsOfTab,
  type CandidateCheck, type CandidateForm, type CandidateResult, type CheckState, type MetricId, type UniverseId,
} from "@/lib/candidates";
import { shortTime } from "@/lib/chatSources";
import { storageGet, storageSet } from "@/lib/storage";
import { PERSONAL_TRADES_TO_AI } from "@/lib/brand";
import { useAiPage } from "../../../core/ai/pageContext";
import { cn } from "@/lib/utils";

import { PRESETS_KEY, parsePresets } from "@/lib/candidatePresets";
import { ContextHelp } from "@/components/ui/ContextHelp";

const BTN = "inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50";
const INPUT = "num h-8 w-full min-w-0 rounded border border-line-strong bg-3 px-2.5 text-body text-1 outline-none placeholder:text-3 focus:border-accent";
const FORM_KEY = "vr-candidates-form";
const LEDGER_LINK: Record<string, { to: string; label: string }> = { watch: { to: "/my-stocks?tab=watch", label: "自选股" }, position: { to: "/my-stocks?tab=hold", label: "我的持仓" } };

function StateIcon({ state }: { state: CheckState }) {
  const Icon = state === "met" ? Check : state === "unmet" ? X : Minus;
  return <Icon aria-hidden className="h-3 w-3 shrink-0" />;
}

function CheckCell({ c }: { c: CandidateCheck | undefined }) {
  if (!c) return <td className="px-3 py-2 text-xs text-muted-foreground">—</td>;
  const meta = STATE_META[c.state];
  return <td className="px-3 py-2 align-top">
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-micro leading-4", meta.tone)}>
      <StateIcon state={c.state} />{meta.label}
    </span>
    <span className="mt-0.5 block whitespace-nowrap text-xs tabular-nums text-muted-foreground">{c.shown}</span>
  </td>;
}

/** 候选池登记给 AI 的上下文(单独拿出来便于测试:范围是「我的持仓」时不列逐只结果) */
export function candidatesAiContext(data: CandidateResult | null): string {
  return data
    ? `候选池(只排除、不排名;按代码排列):范围 ${data.universe.label} 共 ${data.universe.size} 只`
      + `${data.universe.as_of ? `,成分文件日期 ${data.universe.as_of}` : ""}(${data.universe.source});行情来自${data.quotes.source}${data.quotes.fetched_at ? `,取于 ${data.quotes.fetched_at}` : ""}。\n`
      + `条件:${data.conditions.map((c) => c.label).join(";")}\n`
      + `全部满足 ${data.counts.met} 只,有缺数据 ${data.counts.missing} 只,有不满足 ${data.counts.unmet} 只。\n`
      // Vibe AStock:范围是「我的持仓」时不列代码(缺口里也会写代码)—— 名单本身就是持仓(见 brand.ts PERSONAL_TRADES_TO_AI)
      + (data.universe.id === "position" && !PERSONAL_TRADES_TO_AI ? "范围是用户自己的持仓,按产品规则逐只结果和缺口不发给 AI,请用户在页面上查看。" : (["met", "missing"] as const).map((k) => {
        const list = rowsOfTab(data.rows, k).slice(0, 80);
        return list.length ? `${k === "met" ? "全部满足" : "有缺数据"}${list.length < data.counts[k] ? `(前 ${list.length} 只)` : ""}:\n`
          + list.map((r) => `${r.symbol} ${r.name}:${r.checks.map((c) => `${c.id}=${c.shown}(${STATE_META[c.state].label})`).join(",")}`).join("\n") : "";
      }).filter(Boolean).join("\n")
      + (data.gaps.length ? `\n没取到:${data.gaps.join(";")}` : ""))
    : "候选池:还没有核对结果。";
}

export function Candidates() {
  const [form, setForm] = useState<CandidateForm>(() => parseStoredForm(storageGet(FORM_KEY)));
  const [data, setData] = useState<CandidateResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<CheckState>("met");
  const [shownCount, setShownCount] = useState(PAGE_SIZE);
  const seq = useRef(0);
  const {value:presets,save:savePresets,ready:presetsReady,error:presetsError}=useLocalPreference("candidate-presets",()=>parsePresets(storageGet(PRESETS_KEY)),value=>parsePresets(JSON.stringify(value)));
  const [presetName, setPresetName] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => () => { ++seq.current; }, []);
  const savePreset = async () => {
    setNotice("");
    const name = presetName.trim();
    const bad = formError(form);
    if (!name || bad) { setError(bad || "请填写方案名称"); return; }
    if (presets.some(p => p.name === name)) { setError("已有同名方案，请使用新名称"); return; }
    if (presets.length >= 20) { setError("最多保存 20 个方案，请先删除不用的方案"); return; }
    if (await savePresets([...presets, { name, form }])) setNotice("已保存到本机");
  };

  const update = (next: CandidateForm) => { ++seq.current; setLoading(false); setData(null); setError(""); setNotice(""); setForm(next); storageSet(FORM_KEY, JSON.stringify(next)); };
  const setRange = (id: MetricId, side: "min" | "max", v: string) => update({ ...form, ranges: { ...form.ranges, [id]: { ...form.ranges[id], [side]: v } } });

  const run = useCallback(async (refresh: boolean) => {
    const bad = formError(form);
    if (bad) { setError(bad); return; }
    const my = ++seq.current;
    setLoading(true);
    setError("");
    try {
      const r = await backend.candidates(candidateQuery(form, refresh));
      if (my !== seq.current) return;
      setData(r);
      setShownCount(PAGE_SIZE);
      // 默认停在「全部满足」;那组是空的就停在第一个有内容的组
      setTab(VERDICT_TABS.find((t) => r.counts[t.key] > 0)?.key ?? "met");
    } catch (e) {
      if (my === seq.current) setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [form]);

  const rows = useMemo(() => (data ? rowsOfTab(data.rows, tab) : []), [data, tab]);
  const shown = rows.slice(0, shownCount);

  useAiPage({
    key: "candidates",
    title: "候选池",
    context: candidatesAiContext(data),
    suggestions: ["哪一条条件排除的最多", "缺数据的几只分别缺什么"],
  });

  return <div>
    <PageHeader title="候选池"
      subtitle="逐项核对 · 不排名" description="在自选、持仓或某个指数的成分股里,按你设的条件逐只核对:每一条都写明满足、不满足还是缺数据。只排除、不排名,不打分、不给买卖建议。"
      actions={data ? <button type="button" onClick={() => void run(true)} disabled={loading} className={BTN}><RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />{loading ? "取数中…" : "重新取行情"}</button> : undefined} />

    <GlassCard className="mb-5">
      <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-border pb-4">
        <select aria-label="已保存的筛选方案" value="" className={BTN} onChange={e => {
          const preset = presets.find(p => p.name === e.target.value);
          if (preset) { update(preset.form); setPresetName(preset.name); }
        }}>
          <option value="">载入方案（{presets.length}）</option>
          {presets.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}
        </select>
        <input aria-label="方案名称" placeholder="方案名称" maxLength={40} value={presetName} onChange={e => { setPresetName(e.target.value); setNotice(""); }} className="min-w-0 rounded border border-border bg-background px-2 py-1.5 text-xs" />
        <button type="button" className={BTN} disabled={!presetsReady} onClick={() => void savePreset()}>保存为新方案</button>
        {presets.some(p => p.name === presetName.trim()) && <button type="button" className={BTN} onClick={async () => {
          if (confirm(`删除方案“${presetName.trim()}”？`) && await savePresets(presets.filter(p => p.name !== presetName.trim()))) { setPresetName(""); setNotice("已删除方案"); }
        }}>删除方案</button>}
        <span className="text-xs text-muted-foreground" role="status">{presetsError || notice || "方案保存在本机服务，可跨浏览器使用"}</span>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (!loading) void run(false); }} className="space-y-4">
        <FormToolbar>
          <FormField label="范围">
            <select aria-label="候选范围" value={form.universe} onChange={(e) => update({ ...form, universe: e.target.value as UniverseId })}
              className="h-8 rounded border border-line-strong bg-3 px-2.5 text-body text-1 outline-none placeholder:text-3 focus:border-accent">
              {UNIVERSES.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
            </select>
          </FormField>
          <FormActions><ContextHelp label="范围口径">指数成分取自中证 / 国证指数官网的成分文件;自选和持仓只核对 A 股。</ContextHelp></FormActions>
        </FormToolbar>

        <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
          {METRICS.map((m) => <fieldset key={m.id} className="min-w-0">
            <legend className="mb-1.5 text-xs text-muted-foreground">{m.label}<span className="ml-1 text-3">({m.unit})</span>{m.hint && <span className="ml-1.5 text-micro text-3">{m.hint}</span>}</legend>
            <div className="flex items-center gap-2">
              <input type="text" inputMode="decimal" aria-label={`${m.label}下限`} placeholder="不限" value={form.ranges[m.id].min}
                onChange={(e) => setRange(m.id, "min", e.target.value)} className={INPUT} />
              <span className="shrink-0 text-xs text-muted-foreground">到</span>
              <input type="text" inputMode="decimal" aria-label={`${m.label}上限`} placeholder="不限" value={form.ranges[m.id].max}
                onChange={(e) => setRange(m.id, "max", e.target.value)} className={INPUT} />
            </div>
          </fieldset>)}
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <label className="inline-flex items-center gap-2"><input type="checkbox" checked={form.excludeSt} onChange={(e) => update({ ...form, excludeSt: e.target.checked })} />排除 ST / *ST / 退市整理</label>
          <label className="inline-flex items-center gap-2"><input type="checkbox" checked={form.excludeHalted} onChange={(e) => update({ ...form, excludeHalted: e.target.checked })} />排除当天没有成交的(停牌)</label>
          <button type="submit" disabled={loading}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-selected px-4 py-2 text-sm font-medium text-1 ring-1 ring-primary/30 hover:bg-layer disabled:opacity-50">
            <Filter className="h-4 w-4" />{loading ? "核对中…" : "开始核对"}
          </button>
        </div>
        <ContextHelp label="筛选口径">两头都可以只填一头;区间包含边界。没取到的值单独算「缺数据」,既不算满足也不算不满足。</ContextHelp>
      </form>
    </GlassCard>

    {error && <p role="alert" className="mb-4 text-xs alert-error">{error}</p>}
    {loading && !data && <p role="status" className="mb-4 text-sm text-muted-foreground">正在取数…指数成分股要分批取行情,第一次可能要十几秒到半分钟。</p>}

    {data && <div className="space-y-5">
      <GlassCard>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {VERDICT_TABS.map((t) => <button key={t.key} type="button" aria-pressed={tab === t.key} onClick={() => { setTab(t.key); setShownCount(PAGE_SIZE); }}
            className={cn("rounded border px-3 py-1 text-xs", tab === t.key ? "border-line-strong bg-selected text-1" : "border-border/60 text-muted-foreground hover:text-foreground")}>
            {t.label} {data.counts[t.key]}
          </button>)}
        </div>
        <p className="mb-1 text-xs text-muted-foreground">
          {data.universe.label} 共 {data.universe.size} 只{data.universe.as_of ? `(成分文件日期 ${data.universe.as_of},${data.universe.source})` : `(${data.universe.source})`}
          {data.universe.size > 0 && <>{" · "}行情:{data.quotes.source}{data.quotes.fetched_at ? `,取于 ${shortTime(data.quotes.fetched_at)}(北京时间)${data.quotes.cached ? ",用的是缓存" : ""}` : ",这次没取到"}</>}
        </p>
        <p className="mb-4 text-xs text-muted-foreground">按代码排列,不排名。「全部满足」只说明过了你设的这几条,不是选股结论。</p>

        {rows.length === 0
          ? <p className="py-6 text-center text-sm text-muted-foreground">
            {data.universe.size > 0 ? "这一组没有。" : `${data.universe.label}里没有可以核对的 A 股。`}
            {data.universe.size === 0 && LEDGER_LINK[data.universe.id] && <>可以先去 <Link to={LEDGER_LINK[data.universe.id]!.to} className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">{LEDGER_LINK[data.universe.id]!.label}</Link> 加几只。</>}
            {data.gaps.length ? "下面有没取到的,请一并看。" : ""}
          </p>
          : <div className="-mx-2 overflow-x-auto">
            <table className="w-full min-w-max border-collapse text-sm">
              <thead>
                <tr className="border-b border-border/60 text-left text-xs text-muted-foreground">
                  <th scope="col" className="px-3 py-2 font-normal">代码</th>
                  <th scope="col" className="px-3 py-2 font-normal">简称</th>
                  {data.conditions.map((c) => <th key={c.id} scope="col" className="px-3 py-2 font-normal">{c.label}</th>)}
                  <th scope="col" className="px-3 py-2 font-normal"><span className="sr-only">去研究</span></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => <tr key={r.symbol} className="border-b border-border/30 last:border-0">
                  <td className="px-3 py-2 align-top font-mono text-xs">{r.symbol}</td>
                  <td className="whitespace-nowrap px-3 py-2 align-top">{r.name || "—"}</td>
                  {data.conditions.map((c) => <CheckCell key={c.id} c={r.checks.find((x) => x.id === c.id)} />)}
                  <td className="px-3 py-2 align-top"><Link to={`/research?symbol=${encodeURIComponent(r.symbol)}`} className="whitespace-nowrap text-xs text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">去研究</Link></td>
                </tr>)}
              </tbody>
            </table>
          </div>}
        {rows.length > shown.length && <div className="mt-3 text-center">
          <button type="button" onClick={() => setShownCount((n) => n + PAGE_SIZE)} className={BTN}>再显示 {Math.min(PAGE_SIZE, rows.length - shown.length)} 只(这一组共 {rows.length} 只)</button>
        </div>}
      </GlassCard>

      <GlassCard>
        <h2 className="mb-2 text-sm font-semibold">条件核对</h2>
        <div className="mb-3 flex flex-wrap gap-2">{data.conditions.map(c => {
          const checks = data.rows.map(row => row.checks.find(check => check.id === c.id));
          return <div key={c.id} className="rounded border border-border px-3 py-2 text-xs">
            <div className="mb-1 font-medium">{c.label}</div>
            <div className="text-muted-foreground">满足 {checks.filter(c => c?.state === "met").length} · 不满足 {checks.filter(c => c?.state === "unmet").length} · 缺数据 {checks.filter(c => !c || c.state === "missing").length}</div>
          </div>;
        })}</div>
        <ContextHelp label="数据来源">
        <ul className="space-y-1 text-xs text-muted-foreground">{data.conditions.map((c) => <li key={c.id}>{c.label}:{c.source}</li>)}</ul></ContextHelp>
      </GlassCard>

      {data.gaps.length > 0 && <GlassCard>
        <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold"><SearchX className="h-4 w-4 text-muted-foreground" />没取到的({data.gaps.length})</h2>
        <p className="mb-2 text-micro text-muted-foreground">没取到的不算「不满足」,也不代表真的不符合。</p>
        <ul className="space-y-1 text-xs text-muted-foreground">{data.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
      </GlassCard>}
    </div>}
  </div>;
}
