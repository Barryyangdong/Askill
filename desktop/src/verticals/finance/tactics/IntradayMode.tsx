/** 乌江望月 · 盘中版：模式页「今天」放盘中选股，「战绩」放组合回测，「规矩」放四组打法的开关、仓位倍率、账户参数和「单看这一组」。 */
import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChartNoAxesCombined, Check, Play, RefreshCw, Settings2, WalletCards } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { Switch } from "@/components/ui/Switch";
import { ADD_TYPES, GROUPS, intradayApi, type IntradaySettings, type IntradayState, type IntradayKind } from "@/lib/intradayMode";
import { queryKeys } from "@/lib/query/keys";
import { fmtPct, toneOf, TACTIC_FOOTNOTE, type PanelStatus } from "@/lib/tactics";
import { IntradayReview, minuteLabel, operation } from "./IntradayReview";
import "./intradayMode.css";

const key = queryKeys.own.any("intraday-mode");
const tasks = { run: "组合回测", prepare: "补齐分时并重算", live: "盘中模拟", solo: "单看这一组" };
const explain = [
  ["容量补涨", "成交放大，比较同方向的成交与涨幅排名。"],
  ["底仓试探", "连板分歧或弹性突破，先试仓，再看次日强度。"],
  ["强股回流", "观察前期强股转强，确认人气修复。"],
  ["早盘接力", "从竞价到开盘，比较前排个股的加速与承接。"],
] as const;

type Page = "run" | "live" | "solo";
type Action = IntradayKind | "save" | "cancel";
type Set = (next: Partial<IntradaySettings>) => void;

export function useIntradayState(enabled: boolean) {
  const client = useQueryClient();
  return useQuery({
    queryKey: key, enabled, staleTime: 0,
    queryFn: ({ signal }) => intradayApi.read(client.getQueryData<IntradayState>(key), signal),
    refetchInterval: q => q.state.data?.running ? 2000 : false,
  });
}

export function defaultIntraday(days: string[]): IntradaySettings {
  return {
    start: days.at(-20) ?? days[0] ?? "", end: days.at(-1) ?? "",
    capital: 200000, scales: [1, 1, 1, 1], cap: 55, target: 45, addCap: 65, add: true, review: 950, slots: 3,
  };
}

export function validRange(days: string[], s: IntradaySettings, live = false) {
  const start = days.indexOf(s.start), end = live ? days.length - 1 : days.indexOf(s.end);
  if (!days.length) return "还没读到可用交易日，请先更新行情。";
  if (start < 0 || end < 0) return "日期超出可用范围，请重选交易日。";
  if (end < start) return "开始日期不能晚于结束日期。";
  if (end - start + 1 > 250) return "一次最多模拟 250 个交易日，请缩短区间。";
  if (!s.scales.some(Boolean)) return "至少开启一组打法。";
  if (!(s.capital >= 10000 && s.capital <= 100000000)) return "模拟本金要在 1 万至 1 亿元之间。";
  return null;
}

export function sessionOpen(now: Date) {
  const shanghai = new Date(now.valueOf() + 8 * 3600000);
  const t = shanghai.getUTCHours() * 100 + shanghai.getUTCMinutes();
  return ![0, 6].includes(shanghai.getUTCDay()) && ((925 <= t && t <= 1131) || (1300 <= t && t <= 1501));
}

function equalSettings(a: IntradaySettings, b: IntradaySettings) {
  const defaults = { addTypes: [true, true, true], slippageBps: 10 };
  const x = { ...defaults, ...a }, y = { ...defaults, ...b };
  return (Object.keys(x) as (keyof IntradaySettings)[]).every(k => JSON.stringify(x[k]) === JSON.stringify(y[k]));
}

function Slider({ title, value, min, max, step = 1, onChange, label = value + "%" }: {
  title: string; value: number; min: number; max: number; step?: number; label?: string;
  onChange: (v: number) => void;
}) {
  return <label className="im-slider"><span>{title}</span><strong className="num">{label}</strong>
    <input type="range" min={min} max={max} step={step} value={value}
      aria-label={title} aria-valuetext={label} onChange={e => onChange(Number(e.currentTarget.value))}/>
  </label>;
}

export function IntradayControls({ settings: s, update, hide, days, disabled, live }: {
  settings: IntradaySettings; update: Set; hide: boolean; days: string[]; disabled: boolean; live: boolean;
}) {
  const addTypes = s.addTypes ?? ADD_TYPES.map(() => true);
  const slip = s.slippageBps ?? 10;
  return <fieldset disabled={disabled} className="im-controls">
    <div className="im-pair">
      <strong>模拟本金 · 元</strong>
      <input type={hide ? "password" : "text"} inputMode="numeric" aria-label="模拟本金（元）" value={s.capital || ""}
        onChange={e => { if (/^\d{0,9}$/.test(e.target.value)) update({ capital: Number(e.target.value) }); }}/>
    </div>
    <div className="im-pair">
      <strong>{live ? "模拟起点" : "回测区间"}</strong>
      <div className="td-tabs" role="group" aria-label="近几个交易日">
        {[20, 60, 120, 250].map(n => <button type="button" key={n}
          disabled={days.length < n} aria-pressed={s.start === days.at(-n) && s.end === days.at(-1)}
          onClick={()=>update({ start: days.at(-n), end: days.at(-1) })}>近{n}日</button>)}
      </div>
    </div>
    <div className="im-range">
      <select aria-label="起始交易日" value={s.start} onChange={e=>update({ start: e.target.value, ...(live && {end: days.at(-1)}) })}>
        {!days.includes(s.start) && <option value={s.start} disabled>{s.start || "选择起点"}</option>}
        {days.map(d => <option key={d}>{d}</option>)}
      </select><span>至</span>
      {live ? <span>最新行情</span> : <select aria-label="结束交易日" value={s.end} onChange={e=>update({ end: e.target.value })}>
        {!days.includes(s.end) && <option value={s.end} disabled>{s.end || "选择终点"}</option>}
        {days.map(d => <option key={d}>{d}</option>)}
      </select>}
    </div>
    <details className="im-details">
      <summary><Settings2 size={14}/> 仓位与复核 · 最多 {s.slots} 只 · 首笔 ≤ {s.cap}% · {s.add ? "允许加仓" : "不加仓"}</summary>
      <div className="im-pair"><strong>次日持仓复核</strong>
        <Switch on={s.add} onChange={add=>update({add})}>允许加仓</Switch>
      </div>
      {s.add && <div className="td-tabs im-add-types" role="group" aria-label="允许哪些加仓">
        {ADD_TYPES.map(({key, name}, i) => <button key={key} type="button" aria-pressed={addTypes[i]}
          onClick={() => {
            const next = addTypes.map((v,j) => i === j ? !v : v);
            update(next.some(Boolean) ? {addTypes:next} : {add:false});
          }}>{name}</button>)}
      </div>}
      <div className="im-grid">
        <Slider title="最多持有" value={s.slots} label={s.slots+" 只"} min={1} max={5} onChange={slots=>update({slots})}/>
        <Slider title="首笔上限" value={s.cap} min={30} max={65} onChange={cap=>update({cap})}/>
        {s.add && <>
          {addTypes[0] && <Slider title="晋级目标" value={s.target} min={30} max={65}
            onChange={target=>update({target, addCap:Math.max(target,s.addCap)})}/>}
          <Slider title="增持上限" value={s.addCap} min={Math.max(45,s.target)} max={75}
            onChange={addCap=>update({addCap})}/>
        </>}
        <Slider title="复核时间" min={945} max={955} value={s.review} label={minuteLabel(s.review)} onChange={review=>update({review})}/>
        <Slider title="单边滑点" min={5} max={30} step={5} value={slip} label={(slip/100).toFixed(2)+"%"}
          onChange={slippageBps=>update({slippageBps})}/>
      </div>
      <p>按前日权益分配，组合预算上限 95%。每日最多新开 4 只、增持 1 只，持仓当天退出后不再重开。</p>
    </details>
  </fieldset>;
}

export function IntradayCards({ settings: s, update, state, disabled, canTest, submit, version, reset }: {
  settings: IntradaySettings; update: Set; state: IntradayState; disabled: boolean; canTest: boolean;
  submit: (i: number) => void; version?: string; reset: () => void;
}) {
  const [previous, setPrevious] = useState<number[]>([]);
  const setScale = (index: number, value: number) => {
    if (!value) setPrevious(prev => s.scales.map((x,i) => i === index ? x : prev[i] ?? 1));
    update({ scales: s.scales.map((x,i) => i === index ? value : x) });
  };
  const current = state.last_run && equalSettings(s, state.last_run.settings) ? state.last_run.result : null;
  const single = state.last_solo;
  return <section className="td-bank im-bank" aria-label="四组打法">
    <header className="td-title"><WalletCards size={18}/><h2>四组打法</h2><span>盘中按分钟出手{version && " · " + version}</span>
      <Button size="sm" variant="ghost" onClick={reset} disabled={disabled}>恢复四组</Button>
    </header>
    <div className="td-owner" data-draft="false">
      <div className="td-composition">
        <header><b>乌江望月 · 盘中版</b><span>{s.scales.filter(Boolean).length} 组竞争 {s.slots} 个名额</span></header>
        <div>{GROUPS.map((group,i) => <button type="button" key={group} data-active={!!s.scales[i]}
          aria-pressed={!!s.scales[i]} disabled={disabled} onClick={()=>setScale(i, s.scales[i] ? 0 : previous[i] || 1)}>
          {group}<span>{s.scales[i] ? Math.round(s.scales[i]! * 100) + "%" : "关"}</span>
        </button>)}</div>
      </div>
    </div>
    <p className="im-note">仓位倍率 100% 沿用原规则。「单看这一组」只跑这一组，不改组合设置。</p>
    <div className="im-grid">
      {GROUPS.map((group,i) => {
        const [name, line] = explain[i]!;
        const scale = s.scales[i]!, enabled = !!scale;
        const points = current?.summary.contribution?.[group];
        const solo = single?.solo === i && equalSettings({ ...s, scales: s.scales.map((x,j)=>j === i ? x : 0) }, single.settings) ? single.result : null;
        return <article key={group} className="td-card" data-picked={enabled}>
          <button className="td-pick" type="button" id={"intraday-group-" + i} role="checkbox" aria-checked={enabled} aria-label={(enabled ? "停用" : "启用") + name}
            disabled={disabled} onClick={()=>setScale(i, enabled ? 0 : previous[i] || 1)}>
            <span className="td-card-name"><span className="td-check">{enabled && <Check size={13}/>}</span><strong>{name}</strong></span>
            <span className="td-rule">{line}</span>
          </button>
          <fieldset disabled={disabled || !enabled}>
            <Slider title={group+"仓位倍率"} min={50} max={150} step={5} value={Math.round((scale || previous[i] || 1)*100)}
              label={enabled ? Math.round(scale*100)+"%" : "已关"} onChange={value=>setScale(i, value/100)}/>
          </fieldset>
          {enabled && current && <p className="im-note">组合内 · 入选 {current.signals.filter(v => v.group === group).length} 次
            {" "}· 建仓 {current.trades.filter(v => v.group === group && operation(v)==="建仓").length} 笔
            {points != null && <><br/>组合收益贡献 <b className={toneOf(points)}>{points > 0 ? "+" : ""}{points.toFixed(2)} 个百分点</b></>}
          </p>}
          <footer>
            {solo && <b className={toneOf(solo.summary.ret)}>{fmtPct(solo.summary.ret,2,true)}{solo.summary.missing > 0 && " · 有缺口"}</b>}
            <button type="button" disabled={disabled || !enabled || !canTest} aria-label={"单看这一组 · " + name}
              onClick={()=>submit(i)}><ChartNoAxesCombined size={14}/>单看这一组</button>
          </footer>
        </article>;
      })}
    </div>
  </section>;
}

interface ModeProps {
  state: ReturnType<typeof useIntradayState>; panel: PanelStatus | null;
  active: boolean; hide: boolean; coverage: ReactNode;
  page: Page; select: (p: Page) => void;
  prepareHistory: () => void; preparing: boolean;
  /** 嵌在模式页三个页签里：页头和分页由模式页给，这里不再画；四组打法只在「规矩」（solo）里放 */
  embedded?: boolean;
}

export function IntradayMode({ state, panel, active, hide, coverage, page, select, prepareHistory, preparing, embedded = false }: ModeProps) {
  const client = useQueryClient();
  const status = useQuery({
    queryKey: queryKeys.own.any("intraday-days", panel?.last, panel?.built_at),
    queryFn: ({signal}) => intradayApi.status(signal),
  });
  const [draft, setDraft] = useState<{ settings: IntradaySettings; version: number } | null>(null);
  const [auto, setAuto] = useState(false);
  const [soloChoice, chooseSolo] = useState<number>();
  const data = state.data;
  const days = status.data?.days ?? [];
  const defaults = defaultIntraday(days);
  const settings = draft?.settings ?? data?.settings ?? defaults;
  const version = draft?.version ?? data?.version ?? 0;
  const dirty = !!draft && !equalSettings(settings, data?.settings ?? defaults);
  const update: Set = patch => {
    setAuto(false);
    setDraft({ settings: { ...settings, ...patch }, version });
  };
  const { mutate, isPending, error, reset } = useMutation({
    onMutate: () => client.cancelQueries({ queryKey: key }),
    mutationFn: ({ action, solo }: { action: Action; solo?: number }) => action === "cancel"
      ? intradayApi.cancel(data!.running!.run_id)
      : intradayApi.submit(action, settings, version, solo),
    onSuccess: (next, { action, solo }) => {
      client.setQueryData(key, next);
      if (solo === undefined && action !== "cancel") setDraft(null);
    },
    onError: () => setAuto(false),
  });
  const running = data?.running;
  const live = page === "live";
  const last = (page==="run" ? data?.last_run : live ? data?.last_live : data?.last_solo);
  const problem = validRange(days, settings, live);
  const blocked = !!running || isPending || !data || !status.data || !!status.error || !!state.error;
  const submit = (action: Action, solo?: number) => {
    if (action !== "live") setAuto(false);
    if (action === "solo" || action === "run" || action === "prepare") {
      if (solo !== undefined) chooseSolo(solo);
      select(solo !== undefined ? "solo" : "run");
      document.getElementById("trading-mode")?.scrollIntoView({ block: "start" });
    }
    mutate({ action, solo });
  };
  // 只在当前页、勾选自动更新后运行。上一轮结束再计时，不排队，不用旧配置重试。
  useEffect(() => {
    if (!active || !live || !auto || blocked || problem || dirty) return;
    if (data?.error) { setAuto(false); return; }
    const timer = setInterval(() => {
      if (!document.hidden && sessionOpen(new Date())) mutate({ action: "live" });
    }, 60000);
    return () => clearInterval(timer);
  }, [active, auto, live, blocked, problem, dirty, data?.error, mutate]);
  const failure = error ?? state.error ?? status.error;
  const currentError = data?.error && (!data.errorKind || (data.errorKind === "prepare" ? "run" : data.errorKind) === page)
    ? data.error : null;
  const retry = () => {
    setDraft(null); setAuto(false); reset();
    void state.refetch(); void status.refetch();
  };
  const missing = last?.result.summary.missing;
  const single = page === "solo";
  const preferred = soloChoice ?? data?.last_solo?.solo;
  const group = preferred !== undefined && settings.scales[preferred] ? preferred : settings.scales.findIndex(Boolean);
  const compare = last?.kind === "solo"
    ? { ...settings, scales: settings.scales.map((v,i) => last.solo === i ? v : 0) } : settings;
  const progress = running?.progress;
  const bank = data ? <IntradayCards settings={settings} update={update} state={data} disabled={blocked}
    canTest={!validRange(days, settings)} submit={i=>submit("solo", i)}
    reset={()=>update({scales:[1,1,1,1]})} version={status.data?.version}/> : null;
  return <div className="td-view">
      {embedded ? <p className="text-caption text-3">{version ? "设置第 "+version+" 版" : "默认参数"}{dirty && " · 未保存"}</p> : <>
        <div className="im-heading">
          <strong>乌江望月 · 盘中版</strong><span>{version ? "配置 v"+version : "默认参数"}{dirty && " · 未保存"}</span>
        </div>
        <nav className="td-tabs td-pages" aria-label="分时账户">
          {(["run","live","solo"] as const).map(p => <button key={p} type="button" aria-pressed={page===p}
            onClick={()=>{setAuto(false); select(p);}}>{p==="live" ? "盘中选股" : tasks[p]}</button>)}
        </nav>
      </>}
      {(!embedded || single) && bank}
      {failure && <Notice tone="error" role="alert">{failure.message} <button className="underline" type="button" onClick={retry}>重新加载配置</button></Notice>}
      {currentError && <Notice tone="error" role="alert">{currentError}{last && " 下方保留上次成功结果。"}</Notice>}
      {status.data?.warnings?.map((v, i)=><Notice key={i}>{v}</Notice>)}
      {status.data && !days.length && <div className="im-pair">
        <span>先联网准备近 16 个月的日线与股本，再按回测区间补分时。</span>
        <Button size="sm" loading={preparing} onClick={prepareHistory}>{preparing ? "准备行情中" : "补齐历史行情"}</Button>
      </div>}
      {(!data || !status.data) && !failure && <p role="status">正在读取模拟账户与可用交易日…</p>}
      {data && status.data && days.length > 0 && <div className="im-box panel">
        <IntradayControls settings={settings} update={update} hide={hide} days={days} disabled={blocked} live={live}/>
        {live && <>
          <p className="im-note">按已完成的分钟选股并模拟持仓。开启自动更新后，仅在本页处于前台时刷新。</p>
          <Switch on={auto} disabled={!!problem || blocked && !auto || dirty}
            onChange={on => {setAuto(on); if (on) submit("live");}}>交易时段每分钟刷新</Switch>
        </>}
        {problem && <Notice>{problem}</Notice>}
        <div className="im-actions">
          {running ? <>
            <span role="status">{tasks[running.kind]}中… {progress && progress.day + " · " + progress.done + "/" + progress.total}</span>
            <Button size="sm" onClick={()=>submit("cancel")} disabled={isPending}>取消</Button>
          </> : <>
            {dirty && <Button size="sm" variant="ghost" disabled={blocked} onClick={()=>setDraft(null)}>撤销</Button>}
            <Button size="sm" variant="ghost" disabled={blocked} onClick={()=>update(defaults)}>恢复默认</Button>
            <Button size="sm" disabled={blocked || !!problem || (!dirty && !!version)} onClick={()=>submit("save")}>保存</Button>
            {page !== "solo" && <Button size="sm" variant="primary" icon={live ? <RefreshCw/> : <Play/>}
              loading={isPending} disabled={blocked || !!problem} onClick={()=>submit(page)}>
              {dirty && "保存并"}{live ? "更新选股" : "开始回测"}
            </Button>}
          </>}
        </div>
        {page === "solo" && <p className="im-note">在打法卡上点「单看这一组」，这里保留最近一组的完整结果。</p>}
        {!live && <details className="im-details" open={!!missing || !!currentError}>
          <summary>{missing ? "上次" + tasks[page] + "缺 " + missing + " 份分时" : "历史分钟行情"}</summary>
          <div className="im-pair">
            <span>联网补当前区间，完成后自动回测。</span>
            {single && <select aria-label="补齐哪组分时" value={group} disabled={blocked}
              onChange={e => chooseSolo(Number(e.target.value))}>
              {GROUPS.map((name,i) => <option key={name} value={i} disabled={!settings.scales[i]}>{name}</option>)}
            </select>}
            <Button size="sm" disabled={blocked || !!problem} onClick={()=>submit("prepare", single ? group : undefined)}>
              {single ? "补本组并重算" : "补分时并重算"}
            </Button>
          </div>
        </details>}
      </div>}
      {page === "run" && !last && <div className="im-flow">
        <div><b>盘中竞争</b><span>最多 {settings.slots} 只</span></div>
        <div><b>次日 09:25</b><span>持仓初筛</span></div>
        <div><b>{minuteLabel(settings.review)} 复核</b><span>{settings.add ? "晋级或减仓" : "保留或减仓"}</span></div>
      </div>}
      {last && <IntradayReview key={last.run_id} hide={hide} run={last} stale={!equalSettings(last.settings, compare)}/>}
      {/* 嵌进模式页时，页面底部的出处那一行已经写了「历史统计不代表未来收益……」，这里不再说一遍 */}
      <p className="text-micro text-3">按规矩模拟，不会真实下单。{!embedded && `${TACTIC_FOOTNOTE}。`}</p>
      {coverage}
    </div>;
}
