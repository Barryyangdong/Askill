import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, ChartNoAxesCombined, ChevronRight, CirclePlus, Layers, ListFilter, PieChart, Wallet } from "lucide-react";
import { fmtMoney, type TacticAst, type ModeRunSettings, type ModeSpec, type ModeView, type ModeRefInfo, type TacticsView } from "@/lib/tactics";
import { allocation, percentage } from "./allocation";
import { refVersionText } from "./modeModel";
import { ruleSummaries, splitRuleText } from "./RuleFlow";
import "./modeMap.css";

export function ruleUrl(mode: ModeView, ref?: ModeRefInfo, create = false) {
  const q = new URLSearchParams({ m: mode.id });
  if (create) q.set("new", "1");
  if (ref?.kind === "preset") q.set("preset", ref.id);
  if (ref?.kind === "tactic") {
    q.set("tactic", ref.id);
    if (ref.version != null) q.set("version", String(ref.version));
  }
  if (!ref && !create) q.set("lib", "preset");
  return "/modes/advanced?" + q.toString();
}

function ticketBudget(spec: ModeSpec, index: number, ast: TacticAst) {
  const strategy = spec.strategies[index];
  if (!strategy || !ast.default_hold || !ast.rank?.top) return null;
  const count = Math.min(ast.rank.top, spec.pick_cap, strategy.pick_cap === "auto" ? Infinity : strategy.pick_cap, spec.max_holdings);
  if (!(count > 0)) return null;
  const single = 10 / ast.default_hold / count;
  const lot = strategy.lot === "equal" ? spec.default_tier / spec.max_holdings : strategy.lot;
  const mode = Math.min(lot, spec.default_tier, spec.max_per_stock);
  return {single, mode, count};
}

function Budget({ spec, capital, hide }: { spec: ModeSpec; capital: number; hide?: boolean }) {
  const budget = allocation({
    default_tier: String(spec.default_tier), max_holdings: String(spec.max_holdings), max_per_stock: String(spec.max_per_stock),
  }, spec.strategies.filter(s=>s.enabled).map(s=>({lotEqual:s.lot==="equal",lot:String(s.lot)})));
  if (!budget) return <small>请检查仓位设置</small>;
  const multi = budget.mixed || spec.tiers.length > 0;
  return <>
    <strong>回测 {hide ? "••••" : fmtMoney(capital)} 元 <small>最多 {spec.max_holdings} 只</small></strong>
    <span className="mm-bar" aria-hidden>{(multi ? [budget.weight] : budget.parts).map((part,i) =>
      <i key={i} style={{width: part*10 + "%"}} />)}</span>
    <small>{multi ? "默认总仓上限 " + percentage(budget.weight) : <>每只计划 {percentage(budget.each)}{!hide && <> · 约 {fmtMoney(capital*budget.each/10)} 元</>}</>}</small>
  </>;
}

type Pane = "history" | "daily" | "rules";

export function ModeMap({ mode, settings, view, hide, page, change, adjust }: {
  mode: ModeView; settings: ModeRunSettings; view: TacticsView; hide?: boolean;
  page: Pane; change: (p: Pane) => void; adjust: () => void;
}) {
  const [chosen, setChosen] = useState<number | null>(null);
  const enabled = mode.refs.filter(r => r.enabled);
  const r = enabled.find(x=>x.index===chosen);
  const spec = mode.versions.at(-1)?.spec;
  const preset = r?.kind === "preset" ? view.presets.find(t=>t.id===r.id) : null;
  const mine = r?.kind === "tactic" ? view.tactics.find(t=>t.id===r.id)?.versions.find(v=>v.version===r.version) : null;
  const rule = preset ?? mine;
  const book = mode.book;
  const slots = book?.enabled && book.mode_version===mode.version && book.holdings!=null && spec ? spec.max_holdings - book.holdings : null;
  const path = rule && ruleSummaries(rule.tactic,(rule.strict_rules_text ?? rule.rules_text).map(splitRuleText));
  const example = rule && spec && r && ticketBudget(spec,r.index,rule.tactic);
  const tabs = [
    ["history","历史回测",ChartNoAxesCombined],
    ["daily","每日模拟",Wallet],
    ["rules","交易规则",Layers],
  ] as const;
  return <>
    <div className="mm-flow" aria-label="交易模式的组成">
      <div className="mm-branch">
        <span className="mm-label"><ListFilter/>战法 <small>选股与买卖{enabled.length>1 && " · 共用资金和名额"}</small></span>
        <div className="mm-chips">
          {enabled.map((item,i)=><button type="button" key={item.index} aria-expanded={item===r} aria-controls={item===r?"mm-rule":undefined}
            onClick={()=>setChosen(r===item ? null : item.index)}>
            <i>{i+1}</i>{item.name}<ChevronRight/>
          </button>)}
          {!enabled.length && <small>没有启用的战法</small>}
          {!mode.example && <Link to={ruleUrl(mode)} title="选战法加入这个模式" aria-label="添加战法"><CirclePlus/></Link>}
        </div>
      </div>
      <ArrowRight className="mm-arrow" aria-hidden />
      <button type="button" className="mm-money" onClick={adjust}>
        <span className="mm-label"><PieChart/>资金分配 <small>{mode.example ? "复制并调整" : "调整仓位"} <ChevronRight/></small></span>
        {spec && <Budget spec={spec} capital={settings.capital} hide={hide}/>}
      </button>
      <ArrowRight className="mm-arrow" aria-hidden />
      <button type="button" className="mm-account" onClick={()=>change("daily")}>
        <span className="mm-label"><Wallet/>模拟账户 <ChevronRight/></span>
        <strong><i data-on={!!book?.enabled}/>{book?.enabled ? book.updating ? "更新中" : "每日记账中" : book ? "已暂停" : "尚未启动"}</strong>
        <small>{book?.as_of ? <>{book.as_of}{slots!=null && <span className="mm-slots"> · 余 {Math.max(0,slots)} 个名额</span>}</> : mode.example ? "查看示例账本" : "查看如何开始"}</small>
      </button>
    </div>
    {r && <div id="mm-rule" className="mm-rule">
      <div className="mm-explain">
        <b>{r.name} · {refVersionText(r)}</b>
        {path ? <ol aria-label="选股到卖出">
          {["股票池","筛选","排序","买入","最长持有"].map((title,i)=>
            <li key={title}>{i>0 && <ChevronRight aria-hidden/>}<span>{title}<strong>{path[i] ?? "详见规则"}</strong></span></li>)}
        </ol> : <span>当前版本不可用</span>}
      </div>
      {example && <div className="mm-compare">
        <b>单只预算示例 · 空仓时 {example.count} 笔委托</b>
        {([["单测战法",example.single],["模式首笔",example.mode]] as const).map(([title,amount])=>
          <div key={title}>{title}<span><i style={{width:percentage(amount)}}/></span><strong>{percentage(amount)}</strong></div>)}
        <small>按默认仓位估算，实际成交受可用资金和名额限制。</small>
      </div>}
      {rule && <Link to={ruleUrl(mode,r)}>查看战法与曲线 <ChevronRight size={14}/></Link>}
    </div>}
    <div className="mm-tabs" role="group" aria-label="查看模式">
      {tabs.map(([key,title,Icon])=><button key={key} type="button" onClick={()=>change(key)} aria-pressed={page===key}><Icon/>{title}</button>)}
    </div>
  </>;
}
