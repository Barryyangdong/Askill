import { isImeComposing } from "../../../core/lib/hotkeys";
/**
 * 今日入选：按这条战法的盘后选股层，在最近一个已收盘交易日选一次，列出入选的股票和逐条依据。
 * 程序按规则算（契约第 14 节），不经过模型；点了才算（用到市盈率、市净率、指数成分时要先取一轮行情）。
 * 缺数据的股票单独列出并写明原因，不当成不满足。
 */
import { useEffect, useState, useRef, useImperativeHandle, type Ref } from "react";
import { Link } from "react-router-dom";
import { ListChecks } from "lucide-react";

import { cn } from "@/lib/utils";
import { TACTIC_FOOTNOTE, DEFAULT_RUN_SETTINGS, type TacticAst, type Indicator, type RunSettings, type PanelStatus, type TodayBasisLine, type TodayResult, type TodayTarget } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";

import { labApi } from "@/lib/tacticLab";
import { ConditionStudy } from "./ConditionStudy";
import { ReplayStudy } from "./Replay";
import { Frozen } from "./Validation";
import { historyLag, useExperiment } from "./studio";

export type TodayState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "done"; result: TodayResult }
  | { kind: "refused"; reason: string; remedy: string }
  | { kind: "error"; message: string };

export const todayTargetKey = (t: TodayTarget) => ("preset" in t ? `preset:${t.preset}` : `tactic:${t.tactic_id}:${t.version ?? ""}`);

const okText = (ok: boolean | null, kind: TodayBasisLine["kind"]) =>
  ok === null ? "缺数据" : kind === "exclude" ? (ok ? "不剔除" : "剔除") : ok ? "满足" : "不满足";

const stockLink = "text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current";

function Basis({ lines }: { lines: TodayBasisLine[] }) {
  if (!lines.length) return <p className="text-caption text-3">这条战法的股票池和择股都没写条件，按排序取前几只。</p>;
  return (
    <ul className="space-y-0.5 text-caption leading-5">
      {lines.map((l, i) => (
        <li key={i} className="ts-basis flex gap-2">
          <span className="w-24 shrink-0 text-3">{l.section}{l.kind === "exclude" ? " · 剔除" : ""}</span>
          <span className="min-w-0 flex-1 text-2">{l.condition}</span>
          <span className="num shrink-0 text-1">{l.value}</span>
          <span className={cn("w-12 shrink-0 text-right", l.ok === null ? "text-warn" : "text-3")}>{okText(l.ok, l.kind)}</span>
        </li>
      ))}
    </ul>
  );
}

/** 纯展示：给定状态画出来（测试直接渲染这一块） */
export function TodayPicksView({ state }: { state: TodayState }) {
  if (state.kind === "idle") return <p className="text-caption text-3">点「按收盘筛选」按当前版本筛选。</p>;
  if (state.kind === "loading") return <p className="text-caption text-3">正在选。用到市盈率、市净率或指数成分时要先取一轮行情，可能要几十秒。</p>;
  if (state.kind === "refused") return <Notice>没选成：{state.reason}{state.remedy && <span className="text-3">（{state.remedy}）</span>}</Notice>;
  if (state.kind === "error") return <Notice tone="error">没选成：{state.message}</Notice>;
  return <ScreenResult r={state.result} />;
}

function ScreenResult({ r, replay }: { r: TodayResult; replay?: (code:string)=>void }) {
  const [focus, setFocus] = useState("all");
  const c = r.counts;
  const stages = [
    { key: "stocks", label: "当日有行情" },
    { key: "passed", label: "符合条件" },
    { key: "consecutive", label: r.rank.dedupe === "ranked" ? "昨日前列" : "昨日达标" },
    { key: "rank_cut", label: "排名靠后" },
    { key: "picked", label: "最终入选" },
    { key: "missing", label: "缺数据" },
  ] as const;
  const show = (key: string) => focus === "all" || focus === key || (focus === "passed" && key !== "missing");
  return (
    <div className="space-y-3">
      <div className="tc-rule-tools">
        <span className="num">{r.date} 收盘后 · 面板 {r.panel.first} 至 {r.panel.last}</span>
        <button type="button" aria-pressed={focus === "all"} onClick={() => setFocus("all")}>全部去向</button>
      </div>
      {r.explain && <div className="ts-change">
        <div className="ts-row">
          <strong>单股反查　{r.explain.name} {r.explain.code}</strong>
          {r.explain.rank != null && <span className="num">第 {r.explain.rank} 名</span>}
          {r.explain.rank_shown && <span className="num">{r.explain.rank_shown}</span>}
          {replay && <button className="ts-link" onClick={()=>replay(r.explain!.code)}>回放行情</button>}
        </div>
        <p><b>{r.explain.status}</b>　{r.explain.reason}</p>
        {!!r.explain.basis.length && <Basis lines={r.explain.basis} />}
      </div>}
      {!!r.stages?.length && <div className="ts-funnel" aria-label="逐层筛选">
        {r.stages.map((s,i)=><div key={i}><b>{s.label}</b>
          <span className="num">{s.input} → {s.passed}</span>
          <i><i style={{width:s.input > 0 ? (100*s.passed/s.input)+"%" : 0}}/></i>
          <span className={s.missing>0?"text-warn":"ts-tip"}>缺数 {s.missing}</span></div>)}
      </div>}
      <div className="tc-screen" role="group" aria-label="按筛选去向查看">
        {stages.map(({ key, label }) => {
          const count = c[key];
          const Stat = key === "stocks" || !count ? "div" : "button";
          return <Stat key={key} aria-pressed={Stat === "button" ? focus === key : undefined}
            onClick={Stat === "button" ? () => setFocus(focus === key ? "all" : key) : undefined}
            data-kind={count ? key : undefined}>
            <span>{label}</span><strong className="num">{count ?? "—"}</strong>
          </Stat>;
        })}
      </div>
      {focus === "passed" && <p className="text-caption text-2">符合条件的 {c.passed} 只包含最终入选、按规则去重及排名靠后的股票。</p>}

      {r.timing.items.length > 0 && (
        <div className="text-caption leading-5">
          <p className="text-3">择时（{r.timing.mode === "all" ? "全部满足" : "满足任一"}）：{r.timing.result === null ? "缺数据，无法判定" : r.timing.result ? "满足" : "不满足，这一天不选股"}</p>
          <ul className="mt-0.5 space-y-0.5">
            {r.timing.items.map((t, i) => (
              <li key={i} className="ts-basis flex gap-2">
                <span className="min-w-0 flex-1 text-2">{t.condition}</span>
                <span className="num shrink-0 text-1">{t.value}</span>
                <span className={cn("w-12 shrink-0 text-right", t.ok === null ? "text-warn" : "text-3")}>{t.ok === null ? "缺数据" : t.ok ? "满足" : "不满足"}</span>
                {t.reason && <span className="w-full text-3">{t.reason}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="text-caption text-3">{r.rank.text}；按规则在{r.buy_at}买入。</p>

      {show("picked") && (r.picks.length ? (
        <ol className="divide-y divide-line" aria-label="入选的股票">
          {r.picks.map((p) => (
            <li key={p.code} className="py-2">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="num w-5 text-caption text-3">{p.order}</span>
                <Link className={cn(stockLink, "text-body font-medium")} to={`/workbench?symbol=${p.code}`}>{p.name} <span className="num">{p.code}</span></Link>
                {p.theme && <span className="text-caption text-2">{p.theme}</span>}
                <span className="num text-caption text-3">{p.rank_text} · {p.rank_shown}</span>
                {replay && <button className="ts-link" onClick={()=>replay(p.code)}>回放行情</button>}
                <Link className="ml-auto text-caption text-2 hover:text-1" to={`/observations?symbol=${p.code}`}>建立观察条件</Link>
              </div>
              <div className="mt-1 pl-8"><Basis lines={p.basis} /></div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-caption text-2">{r.timing.result === false ? "择时条件不满足，这一天没有入选的股票。" : r.timing.result === null ? "择时条件缺数据，这一天不判入选。" : c.passed ? "当日达标的股票均未进入最终名单，请核对去重和排序。" : c.missing ? "可判断的股票中没有入选，缺数个股另列。" : "这一天没有符合全部条件的股票。"}</p>
      ))}

      {show("consecutive") && c.consecutive > 0 && (
        <p className="text-caption leading-5 text-3">{r.rank.dedupe === "ranked" ? "前一交易日排名靠前" : "前一交易日已达标"}、这次不再列入：{r.consecutive.map(s => <Link key={s.code} className={cn(stockLink, "mr-2 inline-block")} to={`/workbench?symbol=${s.code}`}>{s.name} {s.code}</Link>)}{c.consecutive > r.consecutive.length && `（列出 ${r.consecutive.length} / ${c.consecutive} 只）`}</p>
      )}
      {show("rank_cut") && c.rank_cut > 0 && (
        <p className="text-caption leading-5 text-3">符合条件但排在前 {r.rank.top} 名之后：{r.rank_cut.map(s => <Link key={s.code} className={cn(stockLink, "mr-2 inline-block")} to={`/workbench?symbol=${s.code}`}>{s.name} {s.code}（{s.rank_shown}）</Link>)}{c.rank_cut > r.rank_cut.length && `（列出 ${r.rank_cut.length} / ${c.rank_cut} 只）`}</p>
      )}

      {show("missing") && c.missing > 0 && (
        <details key={focus} open={focus === "missing"} className="text-caption">
          <summary className="cursor-pointer text-2">缺数据、无法判定的 {c.missing} 只{r.missing.length < c.missing ? `（列出前 ${r.missing.length} 只）` : ""}</summary>
          {r.missing_by_condition.length > 0 && (
            <p className="mt-1 leading-5 text-3">按条件：{r.missing_by_condition.map((m) => `${m.condition} ${m.count} 只`).join("；")}</p>
          )}
          <ul className="mt-1 max-h-72 space-y-1 overflow-auto">
            {r.missing.map((m) => (
              <li key={m.code} className="border-t border-line pt-1 leading-5">
                <Link className={stockLink} to={`/workbench?symbol=${m.code}`}>{m.name} <span className="num">{m.code}</span></Link>
                {m.conditions.map((x, i) => <span key={i} className="block text-3">{x.section} · {x.condition}：{x.reason}</span>)}
              </li>
            ))}
          </ul>
        </details>
      )}

      {r.notes.length > 0 && <ul className="space-y-0.5 text-caption leading-5 text-3">{r.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
      <p className="text-micro leading-5 text-3">{r.note}。{TACTIC_FOOTNOTE}。</p>
    </div>
  );
}


export function TodayPicks({ target, ast, panel, launchRef, indicators = [], settings = DEFAULT_RUN_SETTINGS, onResult, onVariant, allowHistory = false }: {
  launchRef?: Ref<(path?:string,code?:string)=>void>; target: TodayTarget; ast?: TacticAst; panel?: PanelStatus | null; indicators?: readonly Indicator[]; settings?: RunSettings;
  onResult?: (r?: TodayResult)=>void; onVariant?: (ast:TacticAst)=>void; allowHistory?: boolean;
}) {
  const [day,setDay] = useState("");
  const [code,setCode] = useState("");
  const [mode,setMode] = useState("按日筛选");
  const [reviewCode,review] = useState("");
  const [path,pickPath] = useState("");
  const study = useRef<HTMLDivElement>(null);
  const jump = () => {
    study.current?.scrollIntoView({block:"nearest"});
    study.current?.focus({preventScroll:true});
  };
  useImperativeHandle(launchRef,()=>(condition?:string,symbol?:string)=>{
    pickPath(condition ?? "");
    if (symbol) setCode(symbol);
    setMode(condition ? "条件贡献" : "按日筛选");
    jump();
  });
  const entry = mode==="行情回放" ? reviewCode : code;
  const date = day || panel?.last || "";
  const available = panel === undefined || (!!panel?.last && !!panel.first && !panel.empty && panel.ready !== false);
  const options = { date: date || undefined, explain_code: code || undefined, execution: settings.execution };
  const screen = useExperiment([target,options,panel?.built_at,available],signal=>labApi.preview(target,options,signal));
  const result = screen.data?.ok ? screen.data.today : undefined;
  useEffect(()=>onResult?.(result),[onResult,result]);
  const invalid = (entry !== "" && !/^\d{6}$/.test(entry)) || (!!day && !!panel && (day < (panel.first ?? "") || day > (panel.last ?? "")));
  const replay = (symbol:string) => { setMode("行情回放"); review(symbol); study.current?.scrollIntoView({block:"start"}); };
  const meta = result ? `${result.date} 收盘后 · 入选 ${result.counts.picked} 只` :
    day ? date : panel?.last ? `最新可用 · ${panel.last}` : panel === undefined ? "最近一个已收盘交易日" : "暂无可用交易日";
  return <Panel title={!available || day || historyLag(panel?.last)>5 ? "历史筛选" : "今日入选"} className="tc-screen-panel" meta={<span className={historyLag(panel?.last)>5 ? "text-warn" : ""}>{meta}</span>}
    actions={mode === "按日筛选" ? <Button size="sm" icon={<ListChecks />} loading={screen.loading} disabled={!available || invalid || screen.loading} onClick={screen.run}>{result ? "重新筛选" : "按收盘筛选"}</Button> : undefined}>
    <div className="ts-study" role="region" tabIndex={-1} ref={study} aria-label="实验参数与结果">
      <div className="ts-row">
        <div className="ts-tabs" role="group" aria-label="战法实验">
          {["按日筛选","条件贡献","行情回放","冻结验证"].map(m=><button type="button" key={m} aria-pressed={mode===m} onClick={()=>{if(m==="行情回放" && !reviewCode) review(code); setMode(m);}}>{m}</button>)}
        </div>
        {available && mode!=="冻结验证" && <>
          <input type="date" className="ts-control" aria-label="筛选或回放日期" value={date} min={panel?.first ?? undefined} max={panel?.last ?? undefined}
            onChange={e=>setDay(e.target.value)} />
          {day && <button className="ts-link" onClick={()=>setDay("")}>最新</button>}
          {mode!=="条件贡献" && <input type="text" aria-label="股票代码" className="ts-control ts-code" value={entry} inputMode="numeric" maxLength={6}
            placeholder={mode==="按日筛选"?"反查代码 · 选填":"六位股票代码"} onChange={e=>(mode==="行情回放"?review:setCode)(e.target.value.trim())}
            onKeyDown={e=>{if(isImeComposing(e))return; if(e.key==="Enter" && mode==="按日筛选" && !invalid && !screen.loading) screen.run();}}/>}
        </>}
      </div>
      {mode==="冻结验证" ? <Frozen target={target}/> : !available ?
        <p className="ts-tip">历史数据未就绪，可先检查规则和已有记录。</p> : <>
        {invalid && mode!=="条件贡献" && <p className="text-warn">请选择覆盖范围内的交易日，股票代码需为六位数字。</p>}
        {mode==="按日筛选" && <>
          {screen.loading && <TodayPicksView state={{kind:"loading"}}/>}
          {screen.error && <TodayPicksView state={{kind:"error",message:screen.error}}/>}
          {screen.data && !screen.data.ok && <TodayPicksView state={{kind:"refused",...screen.data.refused}}/>}
          {result ? <ScreenResult r={result} replay={replay}/> : !screen.loading && !screen.error && !screen.data &&
            <p className="ts-tip">输入代码查看个股为什么入选或落选。留空可查看完整名单及各环节去向。</p>}
        </>}
        {mode==="条件贡献" && ast && <ConditionStudy key={path} focusPath={path} target={target} ast={ast} date={date} settings={settings} allowHistory={allowHistory} indicators={indicators} baseline={result} onVariant={onVariant}/>}
        {mode==="行情回放" && <ReplayStudy target={target} code={reviewCode} date={date}/>}
      </>}
      <p className="ts-tip">{ast?.name}{"preset" in target ? " · 预设" : " · v"+target.version} · {settings.execution==="explore"?"历史探索":"严格执行"} · {TACTIC_FOOTNOTE}</p>
    </div>
  </Panel>;
}
