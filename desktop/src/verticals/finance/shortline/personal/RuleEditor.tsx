/**
 * 新建 / 调整一条规则，分三步，一屏一件事：选题材 → 定名单 → 设条件。
 * 题材按此刻涨停家数排（今天哪个题材热一眼看得到），自选落在哪些题材里单独列在上面；
 * 设条件时把此刻的读数摆在旁边，不用盲填，还能看到「按这两个数现在满足没有」。
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Minus, Plus, X } from "lucide-react";
import { SymbolSearch } from "@/components/SymbolSearch";
import { callBackend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { isJournalSymbol, normalizeMarketSymbol } from "@/lib/marketSymbol";
import { loadWatch, watchNameOf } from "@/lib/watchlist";
import { beijingText } from "../../../../core/lib/beijingTime";
import { BARS, BAR_TEXT, barOf, byPct, defaultMinUp, endpoint, pctOf, pctText, type Action, type Bar, type Catalog, type Draft, type Members, type Names, type PickedStock, type Probe, type View } from "./model";

type Step = 0 | 1 | 2;
const STEPS = ["选题材", "定名单", "设条件"] as const;
type Theme = Catalog["themes"][number];
/** 不搜索时先列涨停最多的这么多个题材，其余靠搜 */
const THEME_ROWS = 40;

const probe = (codes: string[], theme: string | undefined, bar: Bar, signal: AbortSignal) =>
  callBackend<Probe>(endpoint, { method: "POST", body: JSON.stringify({ action: "probe", codes, ...(theme ? { theme } : {}), ...(bar === "up" ? {} : { bar }) }), signal });
const NOW = "此刻";
/** 读数是什么时候的：一分半以内说「此刻」，再早写明时间（后面带一个空格，直接接中文） */
const asOf = (iso: string | null | undefined) => !iso ? "" : Date.now() - Date.parse(iso) <= 90_000 ? NOW : beijingText(iso, "md-time") + " ";

function ThemeStep({ themes, state, retry, theme, pick, overlap, basis, asof }: {
  themes: Theme[]; state: "loading" | "error" | "ready"; retry: () => void; theme: string; pick: (code: string) => void;
  overlap: Probe["overlap"]; basis: string; asof: string;
}) {
  const [filter, setFilter] = useState("");
  const key = filter.trim().toLowerCase();
  const rows = useMemo(() => {
    const list = key ? themes.filter(t => (t.name + t.code).toLowerCase().includes(key)) : themes;
    const top = [...list].sort((a, b) => (b.sealed ?? -1) - (a.sealed ?? -1) || b.members - a.members).slice(0, key ? 60 : THEME_ROWS);
    const chosen = !key && theme ? themes.find(t => t.code === theme) : undefined;
    return chosen && !top.includes(chosen) ? [chosen, ...top] : top;
  }, [themes, key, theme]);
  if (state === "loading") return <p role="status">正在读取题材…</p>;
  if (state === "error") return <button type="button" className="pw-button" onClick={retry}>题材没读到，再试一次</button>;
  if (!themes.length) return <p className="pw-warn">题材名单还没准备好，稍后再来新建。</p>;
  return <>
    {overlap.length > 0 && <div className="pw-stack" style={{ gap: 7 }}>
      <p>{basis}落在这些题材里</p>
      <div className="pw-suggest" role="group" aria-label="按名单推荐的题材">
        {overlap.map(t => <button type="button" key={t.code} aria-pressed={t.code === theme} onClick={() => pick(t.code)}>
          {t.name}<span>{t.hit} 只在内 · 涨停 {t.sealed ?? "—"} 家</span></button>)}
      </div>
    </div>}
    <input className="pw-input" aria-label="搜索题材" placeholder={`搜题材或行业，共 ${themes.length} 个`} value={filter} onChange={e => setFilter(e.target.value)} />
    <div className="pw-themes" role="group" aria-label="题材">
      {rows.length ? rows.map(t => <button type="button" key={t.code} aria-pressed={t.code === theme} onClick={() => pick(t.code)}>
        <b>{t.name}</b><span>成分 {t.members} 只</span><span data-hot={(t.sealed ?? 0) > 0}>{t.sealed === null ? "涨停 —" : `涨停 ${t.sealed} 家`}</span>
      </button>) : <p style={{ padding: 12 }}>没有叫这个名字的题材</p>}
    </div>
    <p>{key ? "" : `先列涨停最多的 ${Math.min(THEME_ROWS, themes.length)} 个，别的用上面的搜索。`}{!asof ? "" : asof === NOW ? "涨停家数是此刻的读数。" : `涨停家数是 ${asof}的读数。`}</p>
  </>;
}

function ListStep({ theme, themeName, mine, nameOf, chosen, limit, change }: {
  theme: string; themeName: string; mine: PickedStock[]; nameOf: (code: string, own?: string) => string; chosen: PickedStock[]; limit: number; change: (items: PickedStock[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"watch" | "members" | "paste">(() => mine.length ? "watch" : "members");
  const [filter, setFilter] = useState("");
  const [paste, setPaste] = useState("");
  const roster = useQuery({
    queryKey: queryKeys.market.view("personal_watch_members", theme),
    enabled: !!theme && tab === "members", staleTime: 60_000, retry: false,
    queryFn: ({ signal }) => callBackend<Members>(endpoint + "?theme=" + encodeURIComponent(theme), { signal }),
  });
  const pool = tab === "watch" ? mine : roster.data?.stocks ?? [];
  const results = pool.filter(s => s.code.includes(filter.trim()) || nameOf(s.code, s.name).includes(filter.trim()));
  const has = (code: string) => chosen.some(s => s.code === code);
  const remove = (code: string) => { change(chosen.filter(s => s.code !== code)); setError(""); };
  function add(items: PickedStock[]) {
    const m = new Map(chosen.map(s => [s.code, s]));
    if (!items.length || items.some(s => !isJournalSymbol(s.code))) { setError("只支持 A 股股票代码，请核对一下。"); return; }
    for (const s of items) if (!m.has(s.code)) m.set(s.code, s);
    if (m.size > limit) { setError(`加起来 ${m.size} 只，超过上限 ${limit} 只。`); return; }
    if (items.length === 1 && m.size === chosen.length) { setError("这只已经在名单里了。"); return; }
    change([...m.values()]); setQuery(""); setPaste(""); setError("");
  }
  const addRaw = (raw: string) => add(raw.trim().split(/[\s，,、;；]+/).map(s => {
    const code = normalizeMarketSymbol(s) ?? "";
    return { code, name: code };
  }));
  const label = (s: PickedStock) => { const name = nameOf(s.code, s.name); return name === s.code ? null : name; };
  return <>
    <div className="pw-search">
      <SymbolSearch ariaLabel="搜索股票" markets={["CN"]} value={query} onChange={setQuery}
        onPick={s => add([{ code: s.symbol, name: s.name }])} onEnter={() => addRaw(query)} />
      <button type="button" className="pw-button" disabled={!query.trim()} onClick={() => addRaw(query)}><Plus size={14} />添加</button>
    </div>
    <div className="pw-source" role="group" aria-label="从哪里挑">
      {([["watch", "我的自选"], ["members", themeName + "的成分股"], ["paste", "粘贴代码"]] as const).map(([k, label]) =>
        <button key={k} type="button" aria-pressed={tab === k} onClick={() => { setTab(k); setFilter(""); setError(""); }}>{label}</button>)}
    </div>
    {tab === "paste" ? <div className="pw-stack" style={{ gap: 8 }}>
      <textarea aria-label="粘贴股票代码" value={paste} rows={3} placeholder="多个代码用空格、逗号或换行隔开" onChange={e => setPaste(e.target.value)} />
      <div><button type="button" className="pw-button" onClick={() => addRaw(paste)} disabled={!paste.trim()}>加入名单</button></div>
    </div> : tab === "members" && roster.isError ? <div><button type="button" className="pw-button" onClick={() => void roster.refetch()}>成分股没读到，再试一次</button></div>
      : tab === "members" && roster.isPending ? <p role="status">正在读取成分股…</p>
      : !pool.length ? <p>{tab === "watch" ? "你还没有自选股。可以搜索、从成分股里挑，或者粘贴代码。" : "这个题材没有成分股。"}</p> : <>
        <div className="pw-line">
          <input className="pw-input" style={{ flex: 1, minWidth: 120 }} aria-label="筛选可选的股票" placeholder="筛选名称或代码" value={filter} onChange={e => setFilter(e.target.value)} />
          {results.length > 0 && results.length <= limit && results.some(s => !has(s.code)) && <button type="button" className="pw-link" onClick={() => add(results)}>全部加入（{results.length} 只）</button>}
        </div>
        <div className="pw-pool">{results.length ? results.map(s => <button type="button" key={s.code} aria-pressed={has(s.code)}
          onClick={() => has(s.code) ? remove(s.code) : add([s])}>{has(s.code) && <Check size={13} />}{label(s)} <span>{s.code}</span></button>) : "没有符合的股票"}</div>
      </>}
    {error && <p className="text-warn" role="alert">{error}</p>}
    <div className="pw-stack" style={{ gap: 7 }}>
      <div className="pw-line"><h3>已选</h3><span>{chosen.length} / {limit} 只</span></div>
      {chosen.length > 0 ? <div className="pw-tokens" aria-label="已选股票">{chosen.map(s => <button key={s.code} type="button"
        aria-label={"移除 " + (label(s) ?? "") + " " + s.code} onClick={() => remove(s.code)}>{label(s)} <span>{s.code}</span> <X size={13} /></button>)}</div>
        : <p>还没选。名单里的票不一定要属于这个题材。</p>}
    </div>
    <p>保存后名单就固定了：以后你增删自选、题材成分变动，都不会改到这条规则。</p>
  </>;
}

function Stepper({ id, label, value, min, max, change }: { id: string; label: string; value: number; min: number; max: number; change: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const commit = (raw: string) => { const n = Number(raw); if (/^\d+$/.test(raw) && n >= min && n <= max) change(n); };
  return <div className="pw-stepper">
    <button type="button" aria-label={label + "减一"} disabled={value <= min} onClick={() => change(value - 1)}><Minus size={14} /></button>
    <input id={id} type="number" inputMode="numeric" aria-label={label} min={min} max={max} value={text}
      onChange={e => { setText(e.target.value); commit(e.target.value); }} onBlur={() => setText(String(value))} />
    <button type="button" aria-label={label + "加一"} disabled={value >= max} onClick={() => change(value + 1)}><Plus size={14} /></button>
  </div>;
}

function RuleStep({ theme, stocks, sealed, up, bar, setSealed, setUp, setBar, name, setName, reading, origin }: {
  theme: Theme; stocks: PickedStock[]; sealed: number; up: number; bar: Bar; setSealed: (n: number) => void; setUp: (n: number) => void; setBar: (b: Bar) => void;
  name: string; setName: (s: string) => void; reading: Probe | undefined; origin?: string;
}) {
  const s = reading?.snapshot;
  const when = asOf(s?.scanned_at);
  const known = !!s && s.sealed !== null && s.up !== null;
  const okA = known && s.sealed! >= sealed, okB = known && s.up! >= up;
  const short = known ? [!okA && `涨停还差 ${sealed - s.sealed!} 家`, !okB && `名单还差 ${up - s.up!} 只`].filter(Boolean).join("，") : "";
  const partial = !!s && s.theme_total !== null && s.theme_valid < s.theme_total;
  return <>
    <div>
      <div className="pw-cond">
        <label htmlFor="pw-min-sealed">{theme.name}里涨停达到几家</label>
        <Stepper id="pw-min-sealed" label="题材涨停家数" value={sealed} min={1} max={theme.members} change={setSealed} />
        <span className="pw-sub">{!s ? "正在读取现在的读数…" : s.sealed === null ? "这个题材现在没有读数。" : `${when}涨停 ${s.sealed}${partial ? "+" : ""} 家，成分共 ${theme.members} 只。`}</span>
      </div>
      <div className="pw-cond">
        <label htmlFor="pw-min-up">名单 {stocks.length} 只里几只{BAR_TEXT[bar]}</label>
        <Stepper id="pw-min-up" label="名单只数" value={up} min={1} max={stocks.length} change={setUp} />
        <div className="pw-source pw-sub" role="group" aria-label="名单里的票怎样算跟上">
          {BARS.map(b => <button key={b} type="button" aria-pressed={b === bar} onClick={() => setBar(b)}>{BAR_TEXT[b]}</button>)}
        </div>
        <span className="pw-sub">{!s ? "" : s.up === null ? "名单现在没有读数。" : `${when}有 ${s.up} 只${BAR_TEXT[bar]}。名单里：${byPct(s.stocks).slice(0, 6).map(x => `${x.name} ${pctText(pctOf(x))}`).join("、")}${s.stocks.length > 6 ? " 等" : ""}`}</span>
      </div>
    </div>
    {s && <div className="pw-now" data-v={okA && okB ? "met" : undefined} role="status">
      {!known ? "现在读数不全，保存后到交易时段再核对。"
        : okA && okB ? (when === NOW ? "按这两个数，此刻已经满足：保存后第一轮核对就会提醒你。" : `按这两个数，${when}时是满足的。下个交易时段两个数同时达到时提醒你。`)
        : `按这两个数，${when}${when === NOW ? "" : "时"}还没满足：${short}。`}
    </div>}
    <label className="pw-field">给这条规则起个名字
      <input className="pw-input" value={name} maxLength={40} placeholder={theme.name} onChange={e => setName(e.target.value)} />
    </label>
    {origin && <p>名单来自{origin}。</p>}
  </>;
}

export function RuleEditor({ view, draft, busy, cancel, submit, error }: {
  view: View; draft: Draft; busy: boolean; cancel: () => void; submit: (a: Action) => void; error: string;
}) {
  const { from, replace } = draft;
  const catalog = useQuery({ queryKey: queryKeys.market.view("personal_watch_catalog", "live"), staleTime: 30_000, retry: false,
    queryFn: ({ signal }) => callBackend<Catalog>(endpoint + "?catalog=1", { signal }) });
  const themes = catalog.data?.themes ?? [];
  const [step, setStep] = useState<Step>(from ? 2 : 0);
  const [theme, setTheme] = useState(from?.theme ?? "");
  const [stocks, setStocks] = useState(draft.stocks);
  const [sealed, setSealed] = useState<number | null>(from?.min_sealed ?? null);
  const [up, setUp] = useState<number | null>(from?.min_up ?? null);
  const [bar, setBar] = useState<Bar>(barOf(from));
  const [name, setName] = useState((from ? from.name + (replace ? "" : " · 副本") : draft.name ?? "").slice(0, 40));
  // 复盘带过来的名单：名字正好是个题材名就先选上
  useEffect(() => {
    if (theme || !draft.name || !themes.length) return;
    const hit = themes.find(t => t.name === draft.name);
    if (hit) setTheme(hit.code);
  }, [theme, draft.name, themes]);
  const selected = themes.find(t => t.code === theme);
  // 自选是开页面后才从台账读进来的：每次都现读，不记死。台账里只有代码，名称另查一次
  const watch = loadWatch().filter(isJournalSymbol);
  const lookup = [...new Set([...watch, ...stocks.filter(s => s.name === s.code).map(s => s.code)])].filter(c => !watchNameOf(c)).sort().slice(0, 500);
  const names = useQuery<Names>({ queryKey: queryKeys.own.any("personal-watch-names", lookup.join(",")), enabled: lookup.length > 0, staleTime: 5 * 60_000, retry: false,
    placeholderData: prev => prev, queryFn: ({ signal }) => callBackend<Names>(endpoint, { method: "POST", body: JSON.stringify({ action: "names", codes: lookup }), signal }) });
  const nameOf = (code: string, own?: string) => own && own !== code ? own : watchNameOf(code) ?? names.data?.names[code] ?? code;
  const mine = watch.map(code => ({ code, name: nameOf(code) }));
  const basis = stocks.length ? stocks.map(s => s.code) : watch.slice(0, view.max_codes);
  const overlap = useQuery({ queryKey: queryKeys.own.any("personal-watch-probe", basis.join(","), ""), enabled: step === 0 && basis.length > 0 && basis.length <= view.max_codes,
    staleTime: 20_000, retry: false, queryFn: ({ signal }) => probe(basis, undefined, "up", signal) });
  const codes = stocks.map(s => s.code);
  const reading = useQuery({ queryKey: queryKeys.own.any("personal-watch-probe", codes.join(","), theme, bar), enabled: step === 2 && !!selected && codes.length > 0 && codes.length <= view.max_codes,
    staleTime: 20_000, retry: false, refetchInterval: 30_000, queryFn: ({ signal }) => probe(codes, theme, bar, signal) });
  const sealedN = Math.min(sealed ?? 3, Math.max(1, selected?.members ?? 1));
  const upN = Math.min(up ?? defaultMinUp(bar, stocks.length), Math.max(1, stocks.length));
  const title = name.trim() || (selected?.name ?? "");
  const problems = [
    !selected ? "先选一个题材" : "",
    !stocks.length ? "名单里至少放一只股票" : stocks.length > view.max_codes ? `名单最多 ${view.max_codes} 只` : "",
    title.length > 40 ? "名字短一点，40 个字以内" : "",
  ] as const;
  const blocked = problems.slice(0, step + 1).find(Boolean) ?? "";
  const go = (to: Step) => { if (to <= step || !problems.slice(0, to).some(Boolean)) setStep(to); };
  const heading = replace ? "调整规则" : from ? "复制规则" : "新建规则";
  return <form className="pw-box" onSubmit={e => {
    e.preventDefault();
    if (busy || blocked) return;
    if (step < 2) { setStep((step + 1) as Step); return; }
    submit({ action: "save", ...(replace && from ? { id: from.id } : {}), name: title, theme, codes, min_sealed: sealedN, min_up: upN, ...(bar === "up" ? {} : { bar }) });
  }}>
    <div className="pw-line pw-head">
      <h2>{heading}</h2>
      <div className="pw-steps" role="group" aria-label="步骤">
        {STEPS.map((label, i) => <button type="button" key={label} aria-current={i === step ? "step" : undefined} disabled={busy} onClick={() => go(i as Step)}><i>{i + 1}</i>{label}</button>)}
      </div>
      <button type="button" className="pw-link" disabled={busy} onClick={cancel}>取消</button>
    </div>
    <fieldset disabled={busy} className="pw-step">
      {step === 0 ? <>
        <h3>盯哪个题材？</h3>
        <ThemeStep themes={themes} state={catalog.isPending ? "loading" : catalog.isError ? "error" : "ready"} retry={() => void catalog.refetch()} theme={theme} pick={setTheme}
          overlap={overlap.data?.overlap ?? []} basis={stocks.length ? "名单里的票" : "你的自选"} asof={asOf(catalog.data?.as_of)} />
      </> : step === 1 ? <>
        <h3>盯哪些票？</h3>
        <ListStep theme={theme} themeName={selected?.name ?? "题材"} mine={mine} nameOf={nameOf} chosen={stocks} limit={view.max_codes} change={setStocks} />
      </> : selected ? <>
        <h3>两个数同时达到就提醒</h3>
        <RuleStep theme={selected} stocks={stocks} sealed={sealedN} up={upN} bar={bar} setSealed={setSealed} setUp={setUp} setBar={setBar}
          name={name} setName={setName} reading={reading.data} origin={draft.origin} />
      </> : <p role="status">正在读取题材…</p>}
    </fieldset>
    <div className="pw-foot">
      <div style={{ minWidth: 0, flex: "1 1 240px" }}>
        <strong>{blocked || (step === 2 ? `${selected?.name}涨停达到 ${sealedN} 家，同时名单里至少 ${upN} / ${stocks.length} 只${BAR_TEXT[bar]}时提醒` : step === 0 ? `已选：${selected?.name}` : `已选 ${stocks.length} 只`)}</strong>
        {step === 2 && <p>{replace ? "保存后按新的条件盯，之前的记录还在。" : "保存后每个交易日都盯，直到你停掉。"}每天最多提醒三次：首次满足、之后不再满足、收盘结果。</p>}
        {error && <p role="alert" className="text-warn">{error}</p>}
      </div>
      <div className="pw-line">
        {step > 0 && <button type="button" className="pw-button" disabled={busy} onClick={() => setStep((step - 1) as Step)}>上一步</button>}
        <button type="submit" className="pw-button pw-primary" disabled={!!blocked || busy || (step === 2 && !selected)}>{step < 2 ? "下一步" : busy ? "保存中…" : replace ? "保存" : "开始盯盘"}</button>
      </div>
    </div>
  </form>;
}
