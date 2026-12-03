import { useLocalPreference } from "../hooks/useLocalPreference";
import { FormActions, FormField, FormToolbar } from "@/components/ui/FormToolbar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { JourneyLink as Link } from "@/components/JourneyLink";
import { Check, Filter, Minus, RefreshCw, SearchX, X } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { Tabs } from "@/components/ui/Tabs";
import { useSearchParams } from "react-router-dom";
import { parseModeDraft } from "@/lib/modeDraft";
import { latestRules } from "@/lib/modeStudio";
import { backend, ApiError } from "@/lib/backend";
import {
  METRICS, PAGE_SIZE, STATE_META, UNIVERSES, VERDICT_TABS, candidateQuery, formError, formToModeQuery, modeQueryToForm, parseStoredForm, rowsOfTab,
  type CandidateCheck, type CandidateForm, type CandidateResult, type CheckState, type MetricId, type UniverseId,
} from "@/lib/candidates";
import { shortTime } from "@/lib/chatSources";
import { storageGet, storageSet } from "@/lib/storage";
import { PERSONAL_TRADES_TO_AI } from "@/lib/brand";
import { useAiPage } from "../../../core/ai/pageContext";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { cn } from "@/lib/utils";

import { PRESETS_KEY, parsePresets } from "@/lib/candidatePresets";
import { ContextHelp } from "@/components/ui/ContextHelp";

const BTN = "inline-flex h-7 items-center gap-1.5 rounded border border-line-strong px-2.5 text-caption text-2 hover:bg-layer hover:text-1 disabled:opacity-50";
const INPUT = "num h-8 w-full min-w-0 rounded border border-line-strong bg-3 px-2.5 text-body text-1 outline-none placeholder:text-3 focus:border-accent";
const FORM_KEY = "vr-candidates-form";
const LEDGER_LINK: Record<string, { to: string; label: string }> = { watch: { to: "/my-stocks?tab=watch", label: "自选股" }, position: { to: "/my-stocks?tab=hold", label: "我的持仓" } };

function StateIcon({ state }: { state: CheckState }) {
  const Icon = state === "met" ? Check : state === "unmet" ? X : Minus;
  return <Icon aria-hidden className="h-3 w-3 shrink-0" />;
}

function CheckCell({ c }: { c: CandidateCheck | undefined }) {
  if (!c) return <td className="px-3 py-2 text-caption text-3">—</td>;
  const meta = STATE_META[c.state];
  return <td className="px-3 py-2 align-top">
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-xs border px-1.5 py-0.5 text-micro leading-4", meta.tone)}>
      <StateIcon state={c.state} />{meta.label}
    </span>
    <span className="mt-0.5 block whitespace-nowrap num text-caption text-2">{c.shown}</span>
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
  // 写条件只在这一页：核对完可以「存成模式规则」，模式研究里组合、留存快照；?rule= 进来就是修订那条规则
  const [params] = useSearchParams();
  const ruleId = params.get("rule");
  const [rule, setRule] = useState<{ id: string; name: string; version: number } | null>(null);
  const [ruleName, setRuleName] = useState("");
  const [ruleBusy, setRuleBusy] = useState(false);
  const [plain, setPlain] = useState("");
  useEffect(() => {
    if (!ruleId) { setRule(null); return; }
    let alive = true;
    backend.modeStudio().then((store) => {
      const found = latestRules(store.rules).find((r) => r.id === ruleId);
      if (!alive) return;
      if (!found) { setError("要修订的规则不存在或已变化，下面是本机记住的条件。"); return; }
      setRule({ id: found.id, name: found.name, version: found.version });
      setRuleName(found.name);
      update(modeQueryToForm(found.query));
    }).catch(() => { if (alive) setError("规则没读到，请刷新重试。"); });
    return () => { alive = false; };
  }, [ruleId]);
  const saveRule = async () => {
    const bad = formError(form);
    if (bad || !ruleName.trim()) { setError(bad || "请填写规则名称"); return; }
    setRuleBusy(true); setError(""); setNotice("");
    try {
      const store = await backend.modeAction({ action: "save_rule", id: rule?.id, base_version: rule?.version ?? 0, name: ruleName.trim(), query: formToModeQuery(form) });
      const saved = latestRules(store.rules).find((r) => (rule ? r.id === rule.id : r.name === ruleName.trim()));
      if (saved) setRule({ id: saved.id, name: saved.name, version: saved.version });
      setNotice(`已存成模式规则 v${saved?.version ?? 1}，可以到模式研究里组合、留存观察`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "规则没存上，请重试");
    } finally { setRuleBusy(false); }
  };
  const fromSentence = () => {
    const parsed = parseModeDraft(plain);
    if ("error" in parsed) { setError(parsed.error); return; }
    update(modeQueryToForm(parsed.query));
    setNotice("已按这句话填好下面的条件，核对后再开始");
  };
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
    title: "条件筛选",
    context: candidatesAiContext(data),
    suggestions: ["哪一条条件排除的最多", "缺数据的几只分别缺什么"],
  });

  return <div>
    <PageHeader title="条件筛选"
      description="在自选、持仓或某个指数的成分股里,按你设的条件逐只核对:每一条都写明满足、不满足还是缺数据。只排除、不排名,不打分、不给买卖建议。"
      actions={data ? <button type="button" onClick={() => void run(true)} disabled={loading} className={BTN}><RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />{loading ? "取数中…" : "重新取行情"}</button> : undefined} />

    <Panel className="mb-3" bodyClassName="p-3">
      <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-line pb-3">
        <select aria-label="已保存的筛选方案" value="" className={BTN} onChange={e => {
          const preset = presets.find(p => p.name === e.target.value);
          if (preset) { update(preset.form); setPresetName(preset.name); }
        }}>
          <option value="">载入方案（{presets.length}）</option>
          {presets.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}
        </select>
        <input aria-label="方案名称" placeholder="方案名称" maxLength={40} value={presetName} onChange={e => { setPresetName(e.target.value); setNotice(""); }} className="h-7 min-w-0 rounded border border-line-strong bg-3 px-2 text-caption text-1" />
        <button type="button" className={BTN} disabled={!presetsReady} onClick={() => void savePreset()}>保存为新方案</button>
        {presets.some(p => p.name === presetName.trim()) && <button type="button" className={BTN} onClick={async () => {
          if (confirm(`删除方案“${presetName.trim()}”？`) && await savePresets(presets.filter(p => p.name !== presetName.trim()))) { setPresetName(""); setNotice("已删除方案"); }
        }}>删除方案</button>}
        <span className="text-caption text-3" role="status">{presetsError || notice || "方案保存在本机服务，可跨浏览器使用"}</span>
      </div>
      {rule && <p className="mb-3 text-caption text-2">正在修订模式规则「{rule.name}」v{rule.version}，保存会追加 v{rule.version + 1}，旧版本留在已有组合和快照里。</p>}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input aria-label="一句话写条件" maxLength={500} value={plain} onChange={(e) => setPlain(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) { e.preventDefault(); if (plain.trim()) fromSentence(); } }}
          placeholder="一句话写条件，如：自选，非 ST，成交额 ≥ 1 亿，量比 ≥ 1.5" className="h-8 min-w-0 flex-1 rounded border border-line-strong bg-3 px-2.5 text-body text-1 outline-none placeholder:text-3 focus:border-accent" />
        <button type="button" className={BTN} disabled={!plain.trim()} onClick={fromSentence}>填进条件</button>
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
            <legend className="mb-1.5 text-caption text-3">{m.label}<span className="ml-1 text-3">({m.unit})</span>{m.hint && <span className="ml-1.5 text-micro text-3">{m.hint}</span>}</legend>
            <div className="flex items-center gap-2">
              <input type="text" inputMode="decimal" aria-label={`${m.label}下限`} placeholder="不限" value={form.ranges[m.id].min}
                onChange={(e) => setRange(m.id, "min", e.target.value)} className={INPUT} />
              <span className="shrink-0 text-caption text-3">到</span>
              <input type="text" inputMode="decimal" aria-label={`${m.label}上限`} placeholder="不限" value={form.ranges[m.id].max}
                onChange={(e) => setRange(m.id, "max", e.target.value)} className={INPUT} />
            </div>
          </fieldset>)}
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-body">
          <label className="inline-flex items-center gap-2"><input type="checkbox" checked={form.excludeSt} onChange={(e) => update({ ...form, excludeSt: e.target.checked })} />排除 ST / *ST / 退市整理</label>
          <label className="inline-flex items-center gap-2"><input type="checkbox" checked={form.excludeHalted} onChange={(e) => update({ ...form, excludeHalted: e.target.checked })} />排除当天没有成交的(停牌)</label>
          <span className="ml-auto inline-flex items-center gap-2">
            <input aria-label="规则名称" placeholder="规则名称" maxLength={60} value={ruleName} onChange={(e) => setRuleName(e.target.value)}
              className="h-7 w-32 min-w-0 rounded border border-line-strong bg-3 px-2 text-caption text-1 outline-none placeholder:text-3 focus:border-accent" />
            <button type="button" className={BTN} disabled={ruleBusy || form.universe === "position"} onClick={() => void saveRule()}
              title={form.universe === "position" ? "持仓不进规则：模式规则只用自选或公开指数" : "存进模式研究，在那里组合、留存观察快照"}>
              {ruleBusy ? "保存中…" : rule ? `存为 v${rule.version + 1}` : "存成模式规则"}
            </button>
          </span>
          <button type="submit" disabled={loading}
            className="inline-flex h-8 items-center gap-1.5 rounded bg-accent px-3 text-body font-medium text-white hover:bg-accent/90 disabled:opacity-50">
            <Filter className="h-3.5 w-3.5" strokeWidth={1.75} />{loading ? "核对中…" : "开始核对"}
          </button>
        </div>
        <ContextHelp label="筛选口径">两头都可以只填一头;区间包含边界。没取到的值单独算「缺数据」,既不算满足也不算不满足。</ContextHelp>
      </form>
    </Panel>

    {error && <p role="alert" className="mb-3 text-body alert-error">{error}</p>}
    {loading && !data && <p role="status" className="mb-4 text-body text-3">正在取数…指数成分股要分批取行情,第一次可能要十几秒到半分钟。</p>}

    {data && <div className="space-y-3">
      <Panel bodyClassName="p-3">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Tabs variant="chip" size="sm" label="核对结果分组" value={tab}
            options={VERDICT_TABS.map((t) => ({ key: t.key, label: t.label, badge: data.counts[t.key] }))}
            onChange={(key) => { setTab(key); setShownCount(PAGE_SIZE); }} />
        </div>
        <p className="mb-1 text-caption text-3">
          {data.universe.label} 共 {data.universe.size} 只{data.universe.as_of ? `(成分文件日期 ${data.universe.as_of},${data.universe.source})` : `(${data.universe.source})`}
          {data.universe.size > 0 && <>{" · "}行情:{data.quotes.source}{data.quotes.fetched_at ? `,取于 ${shortTime(data.quotes.fetched_at)}(北京时间)${data.quotes.cached ? ",用的是缓存" : ""}` : ",这次没取到"}</>}
        </p>
        <p className="mb-4 text-caption text-3">按代码排列,不排名。「全部满足」只说明过了你设的这几条,不是选股结论。</p>

        {rows.length === 0
          ? <p className="py-6 text-center text-body text-3">
            {data.universe.size > 0 ? "这一组没有。" : `${data.universe.label}里没有可以核对的 A 股。`}
            {data.universe.size === 0 && LEDGER_LINK[data.universe.id] && <>可以先去 <Link to={LEDGER_LINK[data.universe.id]!.to} className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">{LEDGER_LINK[data.universe.id]!.label}</Link> 加几只。</>}
            {data.gaps.length ? "下面有没取到的,请一并看。" : ""}
          </p>
          : <div className="-mx-2 overflow-x-auto">
            <table className="w-full min-w-max border-collapse text-body">
              <thead>
                <tr className="border-b border-line text-left text-micro text-3">
                  <th scope="col" className="px-3 py-2 font-normal">代码</th>
                  <th scope="col" className="px-3 py-2 font-normal">简称</th>
                  {data.conditions.map((c) => <th key={c.id} scope="col" className="px-3 py-2 font-normal">{c.label}</th>)}
                  <th scope="col" className="px-3 py-2 font-normal"><span className="sr-only">去研究</span></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => <tr key={r.symbol} className="border-b border-line last:border-0">
                  <td className="px-3 py-2 align-top font-mono text-caption">{r.symbol}</td>
                  <td className="whitespace-nowrap px-3 py-2 align-top">{r.name || "—"}</td>
                  {data.conditions.map((c) => <CheckCell key={c.id} c={r.checks.find((x) => x.id === c.id)} />)}
                  <td className="px-3 py-2 align-top"><Link to={`/research?symbol=${encodeURIComponent(r.symbol)}`} className="whitespace-nowrap text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">去研究</Link></td>
                </tr>)}
              </tbody>
            </table>
          </div>}
        {rows.length > shown.length && <div className="mt-3 text-center">
          <button type="button" onClick={() => setShownCount((n) => n + PAGE_SIZE)} className={BTN}>再显示 {Math.min(PAGE_SIZE, rows.length - shown.length)} 只(这一组共 {rows.length} 只)</button>
        </div>}
      </Panel>

      <Panel title="条件核对" bodyClassName="p-3">
        <div className="mb-3 flex flex-wrap gap-2">{data.conditions.map(c => {
          const checks = data.rows.map(row => row.checks.find(check => check.id === c.id));
          return <div key={c.id} className="rounded bg-layer px-3 py-2 text-caption">
            <div className="mb-1 font-medium">{c.label}</div>
            <div className="text-2">满足 {checks.filter(c => c?.state === "met").length} · 不满足 {checks.filter(c => c?.state === "unmet").length} · 缺数据 {checks.filter(c => !c || c.state === "missing").length}</div>
          </div>;
        })}</div>
        <ContextHelp label="数据来源">
        <ul className="space-y-1 text-caption text-3">{data.conditions.map((c) => <li key={c.id}>{c.label}:{c.source}</li>)}</ul></ContextHelp>
      </Panel>

      {data.gaps.length > 0 && <Panel title={<span className="inline-flex items-center gap-1.5"><SearchX className="h-3.5 w-3.5 text-3" strokeWidth={1.75} />没取到的({data.gaps.length})</span>} bodyClassName="p-3">
        <p className="mb-2 text-micro text-3">没取到的不算「不满足」,也不代表真的不符合。</p>
        <ul className="space-y-1 text-caption text-3">{data.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
      </Panel>}
    </div>}
  </div>;
}
