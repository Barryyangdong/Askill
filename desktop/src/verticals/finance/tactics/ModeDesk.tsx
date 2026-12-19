import { LeaderBadge } from "./ModeContrast";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, ChevronRight, Copy, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { fmtMoney, fmtNum, fmtPct, toneOf, type ModeRunRecord, type ModeSim, type ModeView, type TacticsView } from "@/lib/tactics";
import { type ModeCell, holdDayText, latestSellText, refVersionText, sellConditionText, sourceText } from "./modeModel";
import { ruleUrl } from "./ModeMap";
import archive from "./exampleHistory.json";
import "./modeDesk.css";

/** 随版本发布的离线历史回放，仅含模式汇总。与本机记录、逐日账本严格分开。 */
export function exampleArchive(mode: ModeView) {
  const key = mode.example?.key;
  if (!key || mode.last_run?.status === "done" || !Object.hasOwn(archive, key)) return null;
  const saved = archive[key as keyof typeof archive];
  return saved.version === mode.version ? saved : null;
}

function CapitalLine({ points, initial }: { points: { date: string; equity: number }[]; initial: number }) {
  const [at, setAt] = useState<number | null>(null);
  const id = useId();
  if (points.length < 2) return <p className="text-caption text-3">至少两个交易日才能画出曲线。</p>;
  const values = points.map(p => p.equity);
  const min = Math.min(initial, ...values), max = Math.max(initial, ...values);
  const x = (i: number) => 4 + 492 * i / (values.length - 1);
  const y = (n: number) => max === min ? 69 : 127 - (n - min) * 116 / (max - min);
  const path = values.map((n,i) => (i ? "L" : "M") + x(i).toFixed(2) + "," + y(n).toFixed(2)).join("");
  const i = Math.min(at ?? values.length - 1, values.length - 1), point = points[i]!;
  return <div className="md-line num">
    <div><h4>资金曲线</h4><span>{point.date}　<b>{fmtMoney(point.equity)} 元</b></span></div>
    <svg viewBox="0 0 500 138" preserveAspectRatio="none" role="slider" aria-label="逐日回测资金" tabIndex={0}
      aria-valuemin={1} aria-valuemax={values.length} aria-valuenow={i+1} aria-valuetext={point.date + " " + fmtMoney(point.equity) + " 元"}
      onPointerMove={e => { const b = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.round(((e.clientX - b.left) / b.width * 500 - 4) / 492 * (values.length - 1)))); }}
      onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
      onKeyDown={e => { if (!isImeComposing(e) && ["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) {
        e.preventDefault();
        setAt(e.key === "Home" ? 0 : e.key === "End" ? values.length-1 : Math.max(0, Math.min(values.length-1,i+(e.key === "ArrowLeft" ? -1 : 1))));
      } }}>
      <defs><linearGradient id={id} x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".24"/><stop offset="1" stopColor="currentColor" stopOpacity=".015"/></linearGradient></defs>
      {[11,69,127].map(pos => <line key={pos} x1="4" x2="496" y1={pos} y2={pos} stroke="hsl(var(--line))" />)}
      <path d={path+"L496,137L4,137Z"} fill={"url(#"+id+")"}/>
      <line x1="4" x2="496" y1={y(initial)} y2={y(initial)} stroke="hsl(var(--text-3))" strokeDasharray="4 4"/>
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
      {at !== null && <line x1={x(i)} x2={x(i)} y1="4" y2="135" stroke="currentColor" strokeOpacity=".6"/>}
      <circle cx={x(i)} cy={y(point.equity)} r="3.5" fill="currentColor"/>
    </svg>
    <div><span>{points[0]!.date}</span><span>虚线为初始资金</span><span>{points.at(-1)!.date}</span></div>
  </div>;
}

export function ModePerformance({ mode, cells, record, error, hide }: {
  mode: ModeView; cells: ModeCell[]; record: ModeRunRecord | null; error?: string; hide?: boolean;
}) {
  const saved = exampleArchive(mode);
  const report = record?.run_id === mode.last_run?.run_id ? record?.report : null;
  const points = report?.curve ?? saved?.curve;
  const initial = report?.capital.initial ?? saved?.initial;
  const list = saved ? [
    { label: "胜率", value: fmtPct(saved.win_rate,1) }, { label: "盈亏比", value: fmtNum(saved.profit_loss_ratio) },
    { label: "笔数", value: String(saved.n) }, { label: "累计收益", value: fmtPct(saved.total_return_pct,2,true), tone: toneOf(saved.total_return_pct) },
    { label: "最大回撤", value: fmtPct(-Math.abs(saved.max_drawdown_pct)), tone: "text-down" },
    { label: "初始资金", value: fmtMoney(saved.initial) }, { label: "期末资金", value: fmtMoney(saved.final) },
  ] as ModeCell[] : cells;
  const matching = record?.mode_version === mode.version && report;
  const split = report?.split ?? saved?.split;
  const covered = report?.stats?.covered_days ?? saved?.covered_days;
  return <div className="md-performance">
    <dl className="md-stats num" aria-label={saved ? "历史示例" : "最近一次回测"}>
      {list.map(c => <div key={c.label}><dt>{c.label}</dt>
        <dd className={c.muted ? "md-muted" : c.tone ?? "text-1"}>{hide && c.label.endsWith("资金") ? "••••" : c.value}</dd></div>)}
    </dl>
    {hide ? <p className="self-center text-center text-caption text-3">隐私模式已隐藏资金曲线</p>
      : points && initial != null ? <CapitalLine points={points} initial={initial}/>
      : <p className="self-center text-center text-caption text-3">{error ? "资金曲线读取失败 · "+error : "正在读取资金曲线…"}</p>}
    <div className="md-contribution">
      <div><h4>战法贡献</h4><span>{matching ? "平仓胜率 / 盈亏（元）" : "按取票顺序"}</span></div>
      {mode.refs.filter(r => r.enabled).map(r => {
        const row = matching ? report.strategies.find(x => x.index === r.index && x.version === r.version && x.id === (r.kind === "preset" ? "preset:"+r.id : r.id)) : null;
        return <div className="md-part" key={r.index}>
          <Link to={ruleUrl(mode,r)}>{r.name} <ArrowUpRight size={13}/></Link>
          <span className="num">{row ? <>{row.n} 笔 · {fmtPct(row.win_rate,1)}　<b className={toneOf(row.pnl)}>{hide ? "••••" : row.pnl == null ? "—" : fmtMoney(row.pnl,0,true)}</b></> : refVersionText(r)}</span>
        </div>;
      })}
      {report && <p>空仓 {fmtPct(report.capital.flat_days_pct,1)} · {report.capital.max_drawdown.recovered_date ? report.capital.max_drawdown.recovered_date+" 收复回撤" : report.capital.max_drawdown.pct ? "最大回撤尚未修复" : "区间无回撤"}</p>}
    </div>
    {split?.split_date && split.in_sample.equity_return_pct != null && split.out_of_sample.equity_return_pct != null &&
      <div className="md-split num">
        <span>分段收益</span>
        <span>前 {100 - Math.round(split.ratio * 100)}% 交易日 <b className={toneOf(split.in_sample.equity_return_pct)}>{fmtPct(split.in_sample.equity_return_pct,2,true)}</b></span>
        <span>后 {Math.round(split.ratio * 100)}% 交易日（{split.split_date} 起） <b className={toneOf(split.out_of_sample.equity_return_pct)}>{fmtPct(split.out_of_sample.equity_return_pct,2,true)}</b></span>
        {covered != null && <span>平仓交易来自 {covered} 个选股日</span>}
      </div>}
  </div>;
}

export function NewModeChooser({ modes, selected, onChoose, onClose }: {
  modes: ModeView[]; selected: ModeView | null; onChoose: (m?: ModeView) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const elem = dialog.current!;
    elem.showModal();
    return () => elem.close();
  }, []);
  const options = modes.filter(m => m.example || m.id === selected?.id);
  return <dialog ref={dialog} className="md-chooser" aria-labelledby="md-start" onCancel={onClose}
    onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div>
      <div className="flex items-center justify-between"><h2 id="md-start" className="text-title font-semibold">新建模式</h2><Button size="sm" variant="ghost" aria-label="关闭" icon={<X/>} onClick={onClose}/></div>
      <p>选一个起点，再调整资金和持股数量。</p>
      {options.map(m => <button type="button" className="md-start-choice" key={m.id} onClick={() => onChoose(m)}>
        <Copy size={18}/><span><strong>复制{m.example ? "" : "当前模式 · "}{m.name}</strong>
        <small>{m.refs.filter(r=>r.enabled).map(r=>r.name).join("、")}</small><small>{m.refs.filter(r=>r.enabled).length} 条战法 · 最多持有 {m.versions.at(-1)?.spec.max_holdings} 只</small></span><ChevronRight size={16}/>
      </button>)}
      <button type="button" className="md-start-choice" onClick={()=>onChoose()}><Plus size={18}/><span><strong>自己选战法</strong><small>从空白开始，选一条就能运行</small></span><ChevronRight size={16}/></button>
      <Link className="md-start-choice" to="/modes/tactics?new=1"><Plus size={18}/><span><strong>自己写选股条件</strong><small>先验证战法，再用它建模式</small></span><ChevronRight size={16}/></Link>
      <p>只复制规则和回测设置。新账户独立记账，保存前可以随时取消。</p>
    </div>
  </dialog>;
}

export function ModeDaily({ sim, historical, mode, hide }: { sim: ModeSim; historical: boolean; mode: ModeView; hide?: boolean }) {
  const p = sim.plan;
  const money = (n: number | null) => hide ? "••••" : fmtMoney(n);
  return <div className="md-day">
    <section className="panel">
      <header><h3>模拟账本</h3><span>{sim.start} 起 · 已记 {sim.days} 个交易日</span></header>
      <dl className="num">
        <div><dt>模拟总资产（元）</dt><dd>{money(sim.equity)}</dd></div>
        <div><dt>累计盈亏</dt><dd className={toneOf(sim.total_pnl_pct)}>{fmtPct(sim.total_pnl_pct,2,true)}</dd></div>
        <div><dt>当日盈亏</dt><dd className={toneOf(sim.day_pnl_pct)}>{fmtPct(sim.day_pnl_pct,2,true)}</dd></div>
        <div><dt>总仓位</dt><dd>{fmtPct(sim.position_pct,1)}</dd></div>
      </dl>
      <div className="md-ledger-line"><span>起始资金 {money(sim.initial_capital)} 元</span><span>买入 {sim.buys_today.length} · 卖出 {sim.sells_today.length} · 未成交 {sim.skipped_today.length}</span></div>
      {sim.holdings.map(h => <div className="md-ledger-line" key={h.code}><b>{h.name}　{h.code}</b><span>{h.strategy_name} · {h.hold_days == null ? "持有天数未知" : holdDayText(h.hold_days)}　<b className={toneOf(h.hold_float_pct)}>{fmtPct(h.hold_float_pct,2,true)}</b></span></div>)}
      {!sim.holdings.length && <p>收盘空仓 · 现金 {money(sim.cash)} 元</p>}
      {sim.skipped_today.map((h,i)=><p key={i}>{h.name} 未成交 · {h.reason}</p>)}
    </section>
    <section className="panel">
      <header><h3>{historical ? "历史计划" : "下一交易日计划"}</h3><span>依据 {p.based_on} 收盘数据 · 模拟</span></header>
      <div className="md-plan-summary"><strong>{p.candidates.length} 只候选</strong><span>空余 {p.free_slots} / {p.max_holdings} 个名额</span><span>{p.open ? p.open_reason : "不开新仓 · "+p.open_reason}</span></div>
      {p.open && p.candidates.length > p.free_slots && <p>{p.free_slots ? "候选多于空位，按顺序尝试。" : "持股名额已满，需先有持仓卖出。"}{p.slots_freed_if_planned_sells_fill > 0 && `计划卖出若成交，可再腾出 ${p.slots_freed_if_planned_sells_fill} 个名额。`}</p>}
      {p.candidates.map(c => <div className="md-ledger-line" key={c.code}><b>{c.order}. {c.name}　{c.code}</b><span>{sourceText(c)} · {c.buy_at} · {money(c.planned_amount)} 元</span>
        <small className="w-full text-3">{c.rank_text}{c.note && " · "+c.note}</small><LeaderBadge info={c.leader_history}/></div>)}
      {p.screening?.map(r => <div className="md-ledger-line" key={r.index}><b>{r.name}</b><span>{r.reason || "初筛 "+r.shortlist+" 只，进入计划 "+r.taken+" 只"}{r.missing > 0 && " · "+r.missing+" 只缺数据"}</span></div>)}
      {!p.candidates.length && !p.screening?.length && <p>该日没有候选，旧账本未留存各条战法的筛选过程。</p>}
      {!hide && p.holdings.length > 0 && <details className="md-exits">
        <summary>持仓卖出条件 · {p.holdings.length} 只</summary>
        {p.holdings.map(h => <div key={h.code}>
          <b>{h.name} · {sourceText(h)}</b>
          {h.sell_conditions.map((c,i) => { const rule = sellConditionText(c); return <p key={i}>{rule.estimated && "估算 · "}{rule.text}</p>; })}
          <p>{h.latest_sell_text || latestSellText(h)}{h.note && " · "+h.note}</p>
        </div>)}
      </details>}
      <p>{mode.name} v{mode.book?.mode_version ?? mode.version} · 候选按规则生成，成交还受仓位和开盘行情限制。</p>
    </section>
  </div>;
}

export function ModeTactics({ mode, view }: { mode: ModeView; view: TacticsView }) {
  const [library, setLibrary] = useState(false);
  const rows = library ? view.presets.map(p=>({ key:p.id, name:p.tactic.name, lines:p.strict_rules_text ?? p.rules_text, target:"preset="+p.id }))
    : mode.refs.map(r=>{
      const p = r.kind === "preset" ? view.presets.find(x=>x.id===r.id) : view.tactics.find(x=>x.id===r.id)?.versions.find(x=>x.version===r.version);
      return { key:String(r.index), name:r.name+" · "+refVersionText(r), lines:p?.strict_rules_text ?? p?.rules_text ?? [], target:r.kind === "preset" ? "preset="+r.id : "tactic="+r.id+"&version="+r.version };
    });
  return <section className="panel md-tactics">
    <header><button type="button" aria-pressed={!library} onClick={()=>setLibrary(false)}>模式内战法 {mode.refs.length}</button>
      <button type="button" aria-pressed={library} onClick={()=>setLibrary(true)}>预设战法 {view.presets.length}</button>
      <Link className="ml-auto" to={ruleUrl(mode)}>{mode.example ? "战法库" : "从战法库添加"}</Link>
      <Link to={ruleUrl(mode,undefined,true)}>＋ 新建战法</Link>
    </header>
    {rows.map(r=><details key={r.key}><summary>{r.name}</summary>
      {r.lines.map((l,i)=><p key={i}>{l}</p>)}
      <Link to={ruleUrl(mode)+"&"+r.target}>查看战法与回测 ↗</Link>
    </details>)}
  </section>;
}
