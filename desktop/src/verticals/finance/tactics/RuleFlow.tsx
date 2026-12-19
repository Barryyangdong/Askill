import { isImeComposing } from "../../../core/lib/hotkeys";
import { ReportLink } from "./runDesk";
import { outlineConditions } from "./studio";
import { useState, type ReactNode } from "react";
import { listedPresets } from "@/lib/tactics";
import type { TodayResult, TacticStats, Condition, RuleLine, TacticAst, TacticsView, TacticVersion } from "@/lib/tactics";
import { Panel } from "@/components/ui/Panel";

export function splitRuleText(line: string): RuleLine {
  const m = /^【(.+?)】(.*)$/s.exec(line);
  return m ? { section: m[1]!, text: m[2]! } : { section: "", text: line };
}

export function versionRules(version: TacticVersion): RuleLine[] {
  return version.rules?.length ? version.rules : version.rules_text.map(splitRuleText);
}

const steps = [
  { name: "股票池", sections: ["选股范围", "股票池"], icon: <><path d="m8 11 27-8 28 8-28 8z" fill="currentColor" fillOpacity=".18"/><path d="m8 20 27 8 28-8m-55 9 27 8 28-8"/></> },
  { name: "形态条件", sections: ["择时", "择题材", "择股"], icon: <><path d="M10 20v17m14-26v21M38 5v18M52 3v15"/><path fill="currentColor" d="M7 25h6v6H7zm14-8h6v11h-6zM35 8h6v10h-6zm14-3h6v9h-6z"/><path strokeDasharray="2 3" d="M4 5h61"/></> },
  { name: "排序保留", sections: ["每天取前几只"], icon: <><path d="M6 6h50v5H6zM6 17h36v5H6zM6 28h23v5H6z" fill="currentColor" fillOpacity=".26"/><path d="M59 18v16m-6-6 6 6 6-6"/></> },
  { name: "模拟成交", sections: ["盘中买点", "回测成交"], icon: <><path d="M4 28h15l13-12 12 6L63 5m-11 0h11v11M5 36h58"/><circle cx="32" cy="16" r="3" fill="currentColor"/></> },
  { name: "退出规则", sections: ["卖点", "最长持有"], icon: <><circle cx="25" cy="21" r="16" strokeDasharray="86 14"/><path d="M25 10v11l8 4m8-4h23m-8-8 8 8-8 8"/></> },
];

/** 不依赖预设 ID。只缩写实际存在的条件，未展开的项保留数量，全文仍用服务端的解释。 */
function shapeLabel(a: TacticAst) {
  const groups = a.scope === "theme" ? [a.timing, a.theme, a.stock] : [a.timing, a.stock];
  if (!groups.every(g => g?.items)) return null;
  const count = groups.reduce((n, g) => n + g.items.length, 0);
  if (!count) return "不限";
  if (a.stock.mode !== "all" || a.scope === "theme") return `${count} 条条件`;
  const items = a.stock.items;
  const find = (ind: string, offset = 0) => items.find(c => c.ind === ind && (c.offset ?? 0) === offset);
  const flag = (ind: string, value = true, offset = 0) => {
    const c = find(ind, offset);
    return c?.op === "is" && c.value === value;
  };
  const exactBoard = (c?: Condition) => c?.op === "between" && Array.isArray(c.value) && c.value[0] === c.value[1] ? Number(c.value[0]) : null;
  const label = (value: string, covered: number) => value + (count > covered ? ` +${count - covered} 项` : "");
  const lb = find("lb"), board = exactBoard(lb), pct = find("pct"), ret = find("ret_n");
  if (flag("mkt_top_lb")) return label("全市场最高板", 1);
  if (flag("touch_dt") && flag("zt")) return label("触跌停 · 收涨停", 2);
  if (flag("zb") && pct?.op === ">=") return label(`炸板 · 涨幅≥${pct.value}%`, 2);
  if (board && board > 0) {
    const name = board === 1 ? "首板" : board === 2 ? "二板" : `${board} 连板`;
    return label(name + (flag("yz", false) ? " · 非一字" : ""), 1 + Number(flag("zt")) + Number(flag("yz", false)));
  }
  if (lb?.op === ">=" && Number(lb.value) > 0) {
    return label(`≥${lb.value} 连板` + (flag("yz", false) ? " · 非一字" : ""), 1 + Number(flag("yz", false)));
  }
  const prev = find("lb", -1), before = find("lb", -2), open = find("open_pct");
  if (prev?.op === ">=" && prev.value === 2 && flag("zt", false) && pct?.op === "<" && pct.value === 0) return label("连板后收跌", 3);
  if (before?.op === ">=" && before.value === 2 && flag("zt", false, -1) && flag("zt")) return label("断板后涨停", 3);
  if (open?.op === ">=" && pct?.op === ">=" && Number(open.value) > 0 && Number(pct.value) > 0) return label(`高开≥${open.value}% · 涨≥${pct.value}%`, 2);
  if (ret?.op === "<=" && ret.param && Number(ret.value) < 0) return label(`${ret.param} 日跌≥${Math.abs(Number(ret.value))}%`, 1);
  if (flag("zt") && flag("zt", false, -1)) return label(flag("yz", false) ? "首板 · 非一字" : "首板", 2 + Number(flag("yz", false)));
  if (flag("zt")) return label("收盘涨停", 1);
  const ratio = find("vol_ratio"), ma = find("ma_dist_n");
  if (ratio?.op === "<" && ratio.value === 1 && ma?.op === ">" && ma.value === 0 && ma.param) {
    return label(`缩量 · 高于${ma.param}日线`, 2);
  }
  if (pct?.op === "<" && pct.value === 0 && flag("dt", false)) return label("收跌 · 未跌停", 2);
  return `${count} 条条件`;
}

function rankLabel(a: TacticAst, rules: RuleLine[]) {
  const r = a.rank;
  if (!r?.top) return null;
  if (r.limit_tiers) return `涨停分档 · 前 ${r.top} 只`;
  const name = rules.find(line => line.section === "每天取前几只")?.text.match(/按「([^」]+)」/)?.[1]
    ?? ({ amount: "成交额", lb: "连板数" } as Record<string, string>)[r.by];
  if (!name || name.length > 8) return `${r.dir === "asc" ? "升序" : "降序"} · 前 ${r.top} 只`;
  return `${name}${r.dir === "asc" ? "最低" : "前"} ${r.top}`;
}

export function ruleSummaries(a: TacticAst, rules: RuleLine[]) {
  return [
    a.scope ? (a.scope === "theme" ? "题材内择股" : "独立个股") + (a.pool_exclude?.length ? ` · 剔除 ${a.pool_exclude.length} 项` : "") : null,
    shapeLabel(a),
    rankLabel(a, rules),
    a.buy_groups?.length ? `盘中 · ${a.buy_groups.length} 组` : a.fill?.at ? `次日${{ open: "开盘", close: "收盘", intraday: "盘中" }[a.fill.at]}` : null,
    a.default_hold ? `默认 ${a.default_hold} 日` : null,
  ];
}

type RuleSet = { key: string; title: string; rules: RuleLine[] };

function choices(view: TacticsView, current: string): RuleSet[] {
  return [
    ...view.tactics.flatMap(t => [...t.versions].reverse().map(v => ({
      key: `mine:${t.id}:${v.version}`, title: `${v.name} v${v.version}`, rules: versionRules(v),
    }))),
    ...listedPresets(view.presets).map(p => ({ key: `preset:${p.id}`, title: `${p.tactic.name} · 预设`, rules: p.rules_text.map(splitRuleText) })),
  ].filter(x => x.key !== current && x.rules.length);
}

// 对照服务端给出的完整文字。保留同一段的多条买点，旧版本未知的段名也要列全。
export function RuleCompare({ current, options }: { current: RuleSet; options: RuleSet[] }) {
  const [other, setOther] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const b = options.find(x => x.key === other) ?? options[0];
  if (!b) return <p className="text-caption text-3">暂无其他可对比的战法或版本。</p>;
  const names = new Set([...current.rules, ...b.rules].map(x => x.section));
  const rows = [...new Set([...steps.flatMap(s => s.sections), ...names])].filter(section => names.has(section)).map(section => {
    const texts = (set: RuleSet) => set.rules.filter(r => r.section === section).map(r => r.text);
    const left = texts(current), right = texts(b);
    return { section, left, right, changed: left.length !== right.length || left.some((x, i) => x !== right[i]) };
  });
  const count = rows.filter(r => r.changed).length;
  return <>
    <div className="tc-rule-tools">
      <select aria-label="对比战法" value={b.key} onChange={e => setOther(e.target.value)}>
        {options.map(x => <option key={x.key} value={x.key}>{x.title}</option>)}
      </select>
      <span className="num" role="status">{count ? `${count} 项文字差异` : "规则文字一致"}</span>
      <button type="button" aria-pressed={changedOnly} onClick={() => setChangedOnly(v => !v)}>仅看差异</button>
    </div>
    <table className="tc-compare">
      <thead><tr><th>条件</th><th>{current.title}</th><th>{b.title}</th></tr></thead>
      <tbody>{rows.filter(r => !changedOnly || r.changed).map(r => <tr key={r.section} data-changed={r.changed}>
        <th scope="row">{r.section || "规则"}{r.changed && <small>有差异</small>}</th>
        {[r.left, r.right].map((texts, i) => <td key={i}>{texts.length ? texts.map((x, j) => <p key={j}>{x}</p>) : "无此项"}</td>)}
      </tr>)}</tbody>
    </table>
  </>;
}

function Lines({ rules, concise }: { rules: RuleLine[]; concise?: boolean }) {
  return <dl className="tc-rule-lines">{rules.map((r, i) =>
    <div key={i}><dt>{r.section || "规则"}</dt><dd>{concise
      ? r.text.replace(/(上上?个交易日)（T[−-][12]）/g, "$1的").replace(/下个交易日（T\+1）/g, "下个交易日")
      : r.text}</dd></div>)}</dl>;
}

export function RuleFlow({ current, executionRules, ast, view, meta, screen, history, onStudy, reportId }: { onStudy?: (path?:string,code?:string)=>void; reportId?:string|null; screen?: TodayResult; history?: TacticStats | null; current: RuleSet; executionRules?: RuleLine[]; ast: TacticAst; view: TacticsView; meta: ReactNode }) {
  const [mode, setMode] = useState("规则流程");
  const [step, setStep] = useState(1);
  const rules = executionRules ?? current.rules;
  const labels = ruleSummaries(ast, rules);
  const data = [screen && "行情 "+screen.counts.stocks+" 只", screen && "达标 "+screen.counts.passed+" 只",
    screen && "入选 "+screen.counts.picked+" 只", history?.covered_days != null && "历史覆盖 "+history.covered_days+" 日",
    history && "历史统计 "+history.n+" 笔"];
  const items = outlineConditions(ast).filter(p=>step===0 ? p.path.startsWith("pool_exclude.") : step===1 && !p.path.startsWith("pool_exclude."));
  const stages = screen?.stages?.filter(s=>step===0 ? s.label==="股票池" : step===1 ?
    ["择时","择股","择题材"].includes(s.label) : step===2 && ["去重","排序有效","入选"].includes(s.label));
  const selected = rules.filter(r => steps[step]!.sections.includes(r.section));
  return <Panel className="tc-rules" title="规则" meta={meta}
    actions={<div className="tc-rule-tools" role="group" aria-label="规则视图">
      {["规则流程", "对比战法", "完整规则"].map(label => <button key={label} type="button" aria-pressed={mode === label} onClick={() => setMode(label)}>{label}</button>)}
    </div>}>
    {!rules.length ? <p className="text-caption text-3">这条规则没通过校验，没有文字版。</p> : <>
      {mode === "对比战法" && <>
        <p className="ts-tip">两侧对比原始规则。实际成交时点以回测报告为准。</p>
        <RuleCompare current={current} options={choices(view, current.key)} />
      </>}
      {mode === "规则流程" && <>
        {screen && <p className="ts-tip">前三步 · {screen.date} 收盘筛选　后两步 · 当前版本最近完成的回测（如有）</p>}
        <div className="tc-flow" role="group" aria-label="选择规则环节" onKeyDown={e => {
          if (isImeComposing(e)) return;
          if (e.key==="Escape") { setStep(1); e.currentTarget.querySelectorAll("button")[1]?.focus(); return; }
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
          const index = (buttons.indexOf(e.target as HTMLButtonElement) + (e.key === "ArrowRight" ? 1 : -1) + steps.length) % steps.length;
          buttons[index]?.focus();
          setStep(index);
        }}>
          {steps.map((s, i) => <button type="button" key={s.name} aria-pressed={step === i} onClick={() => setStep(i)}>
            <span className="num">0{i + 1}</span>
            <svg viewBox="0 0 75 42" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden>{s.icon}</svg>
            <strong>{s.name}</strong><small className="num">{labels[i] ?? "查看规则"}</small>{data[i] && <small className="num ts-count">{data[i]}</small>}
          </button>)}
        </div>
        <div aria-live="polite">{selected.length ? <Lines rules={selected} concise/> : <p className="text-caption text-3">本版未提供这一环节的文字，请查看完整规则。</p>}</div>
        {onStudy && step<3 && <div className="ts-rule-study">
          {!!stages?.length && <div className="ts-row num">{stages.map(s=><span key={s.label}>{s.label} {s.input} → {s.passed} · 缺数 {s.missing}</span>)}</div>}
          {step===2 && screen && <div className="ts-row">
            {[screen.picks.at(-1),screen.rank_cut[0]].map((p,i)=>p && <button key={p.code} className="ts-link" onClick={()=>onStudy(undefined,p.code)}>
              {i===0?"末位入选":"首位落选"} · {p.name}　{p.rank_shown}
            </button>)}
          </div>}
          <div className="ts-row"><button className="ts-link" onClick={()=>onStudy()}>按日反查</button>
            {items.length>0 && <span className="ts-tip">对照移除</span>}
            {items.map(p=><button key={p.path} className="ts-rule-link" onClick={()=>onStudy(p.path)}>
              {p.label}　{view.indicators?.find(i=>i.id===p.id)?.label ?? p.id}
            </button>)}
          </div>
        </div>}
        {step>=3 && reportId && <ReportLink className="ts-link" id={reportId} samples>逐笔复核成交与退出</ReportLink>}
      </>}
      {mode === "完整规则" && <Lines rules={rules}/>}
    </>}
    <p className="mt-2 text-caption leading-5 text-3">{mode === "规则流程"
      ? "收盘选股 → 下个交易日试买 → 买入次日起可卖"
      : "T 为选股当天，T−1、T−2 分别是上个、上上个交易日，T+1 是下个交易日。"}</p>
    {history && <p className="text-caption leading-5 text-3">累计收益含未平仓盈亏，单笔均值只算平仓交易。</p>}
  </Panel>;
}
