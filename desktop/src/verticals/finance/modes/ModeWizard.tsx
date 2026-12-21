/**
 * 三步定我的模式 /modes/new（?a=<打法> 从首屏带一个打法进来；?id=<模式> 改规矩，带着现值）：
 * 1 做哪种票（1 到 3 个打法，可「再挑一挑」）· 2 什么行情出手（五档各选不做 / 轻仓 / 正常）· 3 仓位和止损 · 最后确认四句规矩和名字。
 * 一屏一步；右侧（手机在下方吸底一行）一直显示按现在的选择、过去 N 年的估算，每改一格即时重算（打法逐笔数据按需取，前端现算，标「估算」）。
 */
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { queryKeys } from "@/lib/query/keys";
import { cn } from "@/lib/utils";
import { catalogQuery, MODES_KEY, modesApi, picksQuery } from "./api";
import { errText, saveErrText } from "./ModesHome";
import {
  CHOICE_LABEL, FEW_DAYS, HOLD_DAYS, HOLDINGS, NAME_MAX, NO_AI, PER_STOCK, REGIME_LABELS, STATEMENT, STOPS,
  estimateHeadline, estimateOf, everyRegimeLoses, fourRules, fromLoad, mergeRegimes, newWizard, pct, regimeTable, savedLine, toggleArchetype, payloadOf, tone, yearsBetween,
  costLine, hasOwnStop, sellLines, type ArchetypeRules, type Estimate, type WizardState,
} from "./model";
import type { EstimateResult } from "./estimate";
import { FourRules } from "./FourRules";
import type { ModeCatalog, RegimeChoice } from "./types";
import "./modes.css";

const DRAFT_KEY = "askill-mode-wizard";
export const STEPS = ["做哪种票", "什么行情出手", "仓位和止损"] as const;
type Step = 1 | 2 | 3 | 4;

function readDraft(): { state: WizardState; step: Step } | null {
  try { const raw = sessionStorage.getItem(DRAFT_KEY); return raw ? JSON.parse(raw) as { state: WizardState; step: Step } : null; } catch { return null; }
}
function writeDraft(v: { state: WizardState; step: Step } | null): void {
  try { if (v) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(v)); else sessionStorage.removeItem(DRAFT_KEY); } catch { /* 存不了就算了：回来重选 */ }
}

export function ModeWizard() {
  const [params] = useSearchParams();
  const editId = params.get("id");
  const navigate = useNavigate();
  const client = useQueryClient();
  const catalog = useQuery(catalogQuery());
  // 改规矩读现值；新建也读一次默认值（打法自己的「最多拿几天」）。没读到时用打法目录的默认
  const load = useQuery({ queryKey: queryKeys.own.any("modes", "wizard", editId), queryFn: () => modesApi.wizardLoad(editId), staleTime: 0, retry: false });
  const [state, setState] = useState<WizardState | null>(null);
  const [step, setStep] = useState<Step>(1);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const hide = usePrivacyMode().on;

  // 起点：改规矩读现值；?resume=1 读这个标签页里留下的草稿；否则按首屏带来的打法给默认值
  useEffect(() => {
    if (state || !catalog.data) return;
    if (editId) { if (load.data) setState(fromLoad(load.data)); return; }
    const draft = params.get("resume") ? readDraft() : null;
    if (draft) { setState(draft.state); setStep(draft.step); return; }
    if (load.isPending) return;
    setState(newWizard(params.get("a") ? [params.get("a")!] : [], catalog.data, load.data ?? catalog.data));
  }, [state, catalog.data, editId, load.data, load.isPending, params]);

  const files = (state?.archetypes ?? []).map((k) => catalog.data?.archetypes.find((a) => a.key === k)).filter((a) => !!a);
  const picks = useQueries({ queries: files.map((a) => picksQuery(a!.picks_file)) });
  const picksByKey: Record<string, unknown[] | undefined> = {};
  files.forEach((a, i) => { picksByKey[a!.key] = picks[i]?.data?.picks; });
  const picksError = picks.find((p) => p.error)?.error;
  const ready = files.length > 0 && picks.every((p) => p.data);
  // 估算很快（几毫秒），每次重画现算
  const est = state && catalog.data && ready ? estimateOf(state, catalog.data, picksByKey) : null;
  const regimeRows = state && catalog.data && ready ? regimeTable(state, catalog.data, picksByKey) : null;

  if (catalog.error) return <div className="modes-page"><Notice tone="error" role="alert">{errText(catalog.error)}</Notice></div>;
  if (editId && load.error) return <div className="modes-page">
    <Notice tone="error" role="alert">{(load.error as { code?: string }).code === "not_wizard" ? "这个模式是用规则编辑器建的，到高级编辑里改。" : `现在的规矩没读到：${errText(load.error)}`}</Notice>
    {editId && <Link className="modes-quiet-link" to={`/modes/advanced?m=${encodeURIComponent(editId)}&pane=rules`}>去高级编辑</Link>}
  </div>;
  if (!catalog.data || !state) return <div className="modes-page"><p role="status" className="text-caption text-3">正在读取打法…</p></div>;
  // 打法自己的天数和卖法：用 wizard_load 的，没读到才用打法目录
  const rules: ArchetypeRules = load.data ?? catalog.data;

  // 分段切换在 transition 里改状态，连点两下时第二下拿到的还是旧状态：一律在最新状态上套用，免得后一下盖掉前一下
  const change: WizardUpdate = (update) => { setState((prev) => prev && update(prev)); setErrors([]); };
  const pick = (key: string) => {
    change((prev) => toggleArchetype(prev, key, catalog.data!, rules));
  };
  const save = async () => {
    const input = payloadOf(state);
    setSaving(true); setErrors([]);
    try {
      const r = await modesApi.wizardSave(input, editId && load.data ? { id: editId, base_version: load.data.base_version } : null);
      if (!r.ok) { setErrors(r.errors.map((e) => e.message)); return; }
      writeDraft(null);
      await client.invalidateQueries({ queryKey: MODES_KEY });
      navigate(`/modes?m=${encodeURIComponent(r.id)}`, { state: { saved: savedLine(r) } });
    } catch (e) { setErrors([saveErrText(e)]); }
    finally { setSaving(false); }
  };
  return <WizardView catalog={catalog.data} rules={rules} state={state} step={step} estimate={est} regimeRows={regimeRows} hide={hide} more={params.get("more") === "1"}
    estimateError={picksError ? errText(picksError) : null} editing={editId ? load.data?.base_version ?? null : null}
    saving={saving} errors={errors} onChange={change} onPick={pick} onStep={setStep} onSave={() => void save()} />;
}

/** 向导改状态：给一个「在最新状态上怎么改」的函数，不给改好的整份 */
export type WizardUpdate = (update: (prev: WizardState) => WizardState) => void;

/** 向导（展示；状态由外面给，测试直接渲染某一步） */
export function WizardView({ catalog, rules = catalog, state, step, estimate, regimeRows = null, hide = false, more = false, estimateError, editing, saving, errors, onChange, onPick, onStep, onSave }: {
  catalog: ModeCatalog; state: WizardState; step: Step; estimate: Estimate | null; estimateError: string | null;
  /** 打法自己的天数和卖法（wizard_load 或打法目录）；不给就用打法目录的 */
  rules?: ArchetypeRules;
  /** 第 2 步每档「过去平均每笔」：按现在的打法和筛选现算；没算出来时退回打法目录的基线 */
  regimeRows?: EstimateResult["by_regime"] | null;
  /** 隐私模式：估算里的金额遮住 */
  hide?: boolean;
  /** 从首屏「加筛选再看」进来：第 1 步展开「再挑一挑」 */
  more?: boolean;
  /** 改规矩时是第几版；新建是 null */
  editing: number | null;
  saving: boolean; errors: string[];
  onChange: WizardUpdate; onPick: (key: string) => void; onStep: (s: Step) => void; onSave: () => void;
}) {
  const canNext = step !== 1 || state.archetypes.length > 0;
  const idle = state.regimes.every((r) => r === "off");
  return <div className="modes-page modes-wizard">
    <header className="modes-head">
      <Link to="/modes" className="modes-back"><ChevronLeft aria-hidden="true" />模式</Link>
      <ol className="modes-steps" aria-label="步骤">
        {STEPS.map((label, i) => <li key={label} aria-current={step === i + 1 ? "step" : undefined} data-done={step > i + 1 || undefined}>
          <span className="num">{i + 1}</span>{label}
        </li>)}
      </ol>
    </header>
    <div className="modes-wiz-grid">
      <div className="modes-wiz-main">
        {step === 1 && <StepKinds catalog={catalog} state={state} more={more} onPick={onPick} onChange={onChange} />}
        {step === 2 && <StepRegimes catalog={catalog} state={state} rows={regimeRows} onChange={onChange} />}
        {step === 3 && <StepSize catalog={catalog} rules={rules} state={state} onChange={onChange} />}
        {step === 4 && <StepConfirm catalog={catalog} rules={rules} state={state} onChange={onChange} editing={editing} />}
        {errors.length > 0 && <div role="alert" className="space-y-1">{errors.map((e) => <Notice key={e} tone="error">{e}</Notice>)}</div>}
        <div className="modes-actions">
          {step > 1 && <Button variant="ghost" onClick={() => onStep((step - 1) as Step)}>上一步</Button>}
          {step < 4 ? <Button variant="primary" disabled={!canNext} onClick={() => onStep((step + 1) as Step)}>{step === 3 ? "看规矩" : "下一步"}</Button>
            : <Button variant="primary" loading={saving} disabled={!state.archetypes.length || !state.name.trim() || idle} onClick={onSave}>
              {editing ? "存成新的一版" : "定下来，开始记"}
            </Button>}
          {step === 4 && idle && <span className="modes-few">五档都选了不做，这套规矩不会出手。回第 2 步至少选一档。</span>}
        </div>
      </div>
      <EstimatePanel estimate={estimate} error={estimateError} empty={!state.archetypes.length} hide={hide} />
    </div>
  </div>;
}

// ---------------------------------------------------------------- 第 1 步

function StepKinds({ catalog, state, more, onPick, onChange }: { catalog: ModeCatalog; state: WizardState; more: boolean; onPick: (k: string) => void; onChange: WizardUpdate }) {
  const full = state.archetypes.length >= 3;
  const narrowed = Object.values(state.filters).some(Boolean);
  return <section aria-label="做哪种票">
    <h1 className="modes-question">做哪种票？</h1>
    <p className="modes-sub">选 1 到 3 个。每个打法对应一套写好的规则，程序收盘后按它选票、第二天开盘买。</p>
    <div className="modes-arch-grid" role="group" aria-label="打法">
      {catalog.archetypes.map((a) => {
        const on = state.archetypes.includes(a.key);
        return <button key={a.key} type="button" role="checkbox" aria-checked={on} disabled={!on && full}
          className="modes-arch" onClick={() => onPick(a.key)}>
          <strong>{a.label}</strong><span>{a.blurb}</span><small>{a.rule}</small>
        </button>;
      })}
    </div>
    <details className="modes-more" open={narrowed || more || undefined}>
      <summary>再挑一挑<span className="text-3">（可不选）</span></summary>
      {catalog.filters.map((g) => <div key={g.key} className="modes-field">
        <span>{g.label}{g.note && <small className="text-3"> · {g.note}</small>}</span>
        <SegmentedToggle label={g.label} value={String(state.filters[g.key as keyof WizardState["filters"]] ?? 0)}
          options={g.options.map((o, i) => ({ key: String(i), label: o.label }))}
          onChange={(v) => onChange((s) => ({ ...s, filters: { ...s.filters, [g.key]: Number(v) } }))} />
      </div>)}
      <p className="modes-note">选了某一组以后，缺这项读数的票不入选。从几十种组合里挑出好看的那个，本身就带挑选偏差，估算照实看。</p>
    </details>
  </section>;
}

// ---------------------------------------------------------------- 第 2 步

function StepRegimes({ catalog, state, rows, onChange }: { catalog: ModeCatalog; state: WizardState; rows: EstimateResult["by_regime"] | null; onChange: WizardUpdate }) {
  const picked = state.archetypes.map((k) => catalog.archetypes.find((a) => a.key === k)).filter((a) => !!a);
  const narrowed = Object.values(state.filters).some(Boolean);
  // 逐笔数据还没到时先用打法目录的基线（没选筛选时两者一样）
  const table = rows ?? (narrowed ? null : REGIME_LABELS.map((_, i) => mergeRegimes(picked.map((a) => a!.baseline.by_regime[i]!).filter(Boolean))));
  const loses = !!table && picked.length > 0 && everyRegimeLoses(table);
  const years = yearsBetween(catalog.panel.first, catalog.panel.last);
  const set = (i: number, c: RegimeChoice) => onChange((s) => ({ ...s, regimesTouched: true, regimes: s.regimes.map((r, j) => j === i ? c : r) }));
  return <section aria-label="什么行情出手">
    <h1 className="modes-question">什么行情出手？</h1>
    {loses && <p className="modes-few">这个做法{narrowed ? "加上现在的筛选，" : ""}过去 {years} 年每一档行情平均每笔都是亏的。可以照样定下来看它以后的实跑，也可以回上一步加筛选。</p>}
    <p className="modes-sub">每天收盘后按情绪指数分五档，看的是选出这只票那天收盘的档位（第二天开盘前就知道）。轻仓 = 每只减半。</p>
    <table className="modes-table modes-regimes" aria-label="五档行情">
      <thead><tr><th scope="col">行情冷热</th><th scope="col">{narrowed ? "过去平均每笔（按你现在的筛选）" : "过去平均每笔"}</th><th scope="col">这一档</th></tr></thead>
      <tbody>{REGIME_LABELS.map((label, i) => {
        const s = table?.[i];
        return <tr key={label}>
          <th scope="row">{label}<small className="text-3"> {catalog.regimes[i]?.rule.replace(/^情绪指数/, "")}</small></th>
          <td className="num">{!s ? <span className="text-3">正在算…</span> : <><span className={tone(s.avg_pct)}>{pct(s.avg_pct)}</span><small className="text-3"> · 出手 {s.days} 天{s.days < FEW_DAYS ? "，样本少" : ""}</small></>}</td>
          <td><SegmentedToggle label={`${label}做不做`} value={state.regimes[i]!} onChange={(c) => set(i, c)}
            options={(["off", "light", "normal"] as const).map((c) => ({ key: c, label: CHOICE_LABEL[c] }))} /></td>
        </tr>;
      })}</tbody>
    </table>
    <p className="modes-note">「过去平均每笔」按每天都做（最多 5 只、每只 2 成、按打法原来的卖法）{narrowed ? "加上你在第 1 步选的筛选" : ""}拆到各档算，已扣成本。</p>
  </section>;
}

// ---------------------------------------------------------------- 第 3 步

function Choice<T extends string | number | null>({ label, value, options, text, onChange }: {
  label: string; value: T; options: readonly T[]; text: (v: T) => string; onChange: (v: T) => void;
}) {
  return <div className="modes-field">
    <span>{label}</span>
    <SegmentedToggle label={label} value={String(value)} options={options.map((o) => ({ key: String(o), label: text(o) }))}
      onChange={(k) => onChange(options.find((o) => String(o) === k) as T)} />
  </div>;
}

function StepSize({ catalog, rules, state, onChange }: { catalog: ModeCatalog; rules: ArchetypeRules; state: WizardState; onChange: WizardUpdate }) {
  const picked = state.archetypes.map((k) => catalog.archetypes.find((a) => a.key === k)).filter((a) => !!a);
  // 打法原来的卖法（去掉第 3 步自己加的止损和天数那两条）
  const own = sellLines({ stop_loss: null, max_hold: state.max_hold }, picked, rules).slice(0, -1);
  const listed = own.length > 0 && own[0] !== "按打法原来的卖法";
  // 设了「亏多少卖」是换掉打法原来的止损（保存时也是换），打法原来没有止损的就是多一条
  const stopNote = !listed ? "设了就按这个幅度止损，打法原来有止损的换成这一条"
    : hasOwnStop(own) ? "设了就换掉打法原来的止损，改成跌到这个幅度就卖" : "设了就多一条：跌到这个幅度就卖";
  return <section aria-label="仓位和止损">
    <h1 className="modes-question">仓位和止损</h1>
    <p className="modes-sub">按模拟本金 20 万算，{costLine(catalog)}。</p>
    <Choice label="最多同时拿几只" value={state.max_holdings} options={HOLDINGS} text={(v) => `${v} 只`} onChange={(v) => onChange((s) => ({ ...s, max_holdings: v }))} />
    <Choice label="每只最多几成" value={state.per_stock} options={PER_STOCK} text={(v) => `${v} 成`} onChange={(v) => onChange((s) => ({ ...s, per_stock: v }))} />
    <Choice label="亏多少卖" value={state.stop_loss} options={STOPS} text={(v) => v === null ? "不设" : `${v}%`} onChange={(v) => onChange((s) => ({ ...s, stop_loss: v }))} />
    <Choice label="最多拿几天" value={state.max_hold} options={[...new Set([...HOLD_DAYS, state.max_hold])].sort((x, y) => x - y)} text={(v) => `${v} 天`} onChange={(v) => onChange((s) => ({ ...s, max_hold: v, holdTouched: true }))} />
    <p className="modes-note">{listed ? `打法原来的卖法：${own.join("；")}。` : ""}「不设」= 只按打法原来的卖法；{stopNote}。拿满天数那天收盘卖。</p>
  </section>;
}

// ---------------------------------------------------------------- 确认

function StepConfirm({ catalog, rules, state, onChange, editing }: { catalog: ModeCatalog; rules: ArchetypeRules; state: WizardState; onChange: WizardUpdate; editing: number | null }) {
  return <section aria-label="确认">
    <h1 className="modes-question">{editing ? `改成第 ${editing + 1} 版的规矩` : "这就是你的规矩"}</h1>
    <FourRules rules={fourRules(state, catalog, rules).map((r) => ({ ...r, detail: [] }))} />
    <label className="modes-field modes-name">
      <span>名字</span>
      <input value={state.name} maxLength={NAME_MAX} onChange={(e) => { const name = e.target.value; onChange((s) => ({ ...s, name, named: true })); }} aria-label="模式名字" />
    </label>
    <p className="modes-note">{editing ? "存成新的一版后，实跑记录从新版那天起另记，旧版的记录保留可看。" : "定下来就开始实跑记录：每个交易日收盘后记下下一个交易日的计划，记下后不改。"}{NO_AI}。{STATEMENT}。</p>
  </section>;
}

// ---------------------------------------------------------------- 估算

export function EstimatePanel({ estimate: e, error, empty, hide = false }: { estimate: Estimate | null; error: string | null; empty: boolean; hide?: boolean }) {
  // 手机上放在步骤内容上方：默认只露两行（一句结论 + 出手天数），点开看全部
  const [open, setOpen] = useState(false);
  const title = e ? `按现在的选择，过去 ${e.years} 年` : "按现在的选择";
  const line = empty ? "先选打法" : error ? "估算没算出来" : !e ? "正在算…" : estimateHeadline(e, hide);
  return <aside className="modes-est" data-open={open || undefined} aria-label="估算">
    <button type="button" className="modes-est-bar" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="modes-est-line">{line}</span>
      {e && <span className="modes-est-days num">估算 · 出手 {e.days_traded} 天 · 成交 {e.trades} 笔</span>}
      <ChevronDown aria-hidden="true" />
    </button>
    <div className="modes-est-body">
      <p className="modes-est-title">{title}<span className="modes-est-tag">粗算，定下来后给正式回测</span></p>
      {empty ? <p className="modes-note">先在第 1 步选打法。</p>
        : error ? <p className="modes-note">{error}</p>
        : !e ? <p className="modes-note" role="status">正在算…</p>
        : <>
          <p className="modes-est-head">{estimateHeadline(e, hide)}</p>
          <dl className="modes-est-list">
            <div><dt>出手天数</dt><dd className="num">{e.days_traded} 天</dd></div>
            <div><dt>成交笔数</dt><dd className="num">{e.trades} 笔</dd></div>
            <div><dt>赚钱的笔数占比</dt><dd className="num">{e.win_rate === null ? "没有卖出" : `${e.win_rate.toFixed(1)}%`}</dd></div>
            <div><dt>最大回撤</dt><dd className="num">{e.max_dd_pct.toFixed(2)}%</dd></div>
            <div><dt>累计</dt><dd className={cn("num", tone(e.total_pct))}>{pct(e.total_pct)}</dd></div>
            <div><dt>同期上证</dt><dd className={cn("num", tone(e.benchmark_pct))}>{pct(e.benchmark_pct)}</dd></div>
          </dl>
          {e.days_traded === 0 ? <p className="modes-few">按这套选择，{e.first} 至 {e.last} 一天都不出手。</p>
            : e.days_traded < FEW_DAYS && <p className="modes-few">出手只有 {e.days_traded} 天，样本太少，这个结果还不能当真</p>}
          <p className="modes-note num">{e.first} 至 {e.last}，模拟本金 20 万，用预先算好的逐笔记录按你的选择筛出来，{costLine(e)}。{STATEMENT}。</p>
        </>}
    </div>
  </aside>;
}
