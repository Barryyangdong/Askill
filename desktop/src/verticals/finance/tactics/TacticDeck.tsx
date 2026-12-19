import { useMemo, useState, type ReactNode } from "react";
import { Check, ChevronRight, Layers3, Plus, Search, ChartNoAxesCombined, WalletCards } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { fmtMoney, type ModeStrategyRow, fmtPct, toneOf, LOW_SAMPLE_N, type TacticsView, type StrategyRef, type TacticAst, type RunSummary } from "@/lib/tactics";
import { MODE_MAX_STRATEGIES, refKey } from "./modeModel";
import { comparisonPeriod, comparisonRows, HistorySpark, type presetResult } from "./TacticHistory";
import { ruleSummaries, splitRuleText } from "./RuleFlow";
import type { DeckAction } from "./DeckActions";
import "./tradingDesk.css";

type DeckFilter = "all" | "selected" | "mine" | "preset";
export type DeckSearch = { filter: DeckFilter; text: string };
export const defaultSearch: DeckSearch = { filter: "all", text: "" };

type Card = {
  ref: StrategyRef; ast: TacticAst; kind: string; valid: boolean;
  fixed?: ReturnType<typeof presetResult>; last: RunSummary | null;
  rules: string[];
};

export function cardsFor(view: TacticsView, refs: StrategyRef[]): Card[] {
  const chosen = new Map(refs.map((ref,i)=>[refKey(ref),i]));
  const items: Card[] = [];
  for (const t of view.tactics) {
    for (const v of t.versions) {
      const ref = {kind:"tactic", id:t.id, version:v.version} as const;
      if (v.version !== t.version && !chosen.has(refKey(ref))) continue;
      items.push({ ref, ast:v.tactic, valid:t.enabled, kind:(v.version === t.version ? "我的" : "旧版")+" v"+v.version,
        rules:v.strict_rules_text ?? v.rules_text, last:t.last_run?.owner.version === v.version ? t.last_run : null });
    }
  }
  for (const {preset:p,result} of comparisonRows(view.presets)) {
    items.push({ ref:{kind:"preset",id:p.id}, ast:p.tactic, kind:p.experimental ? "实验" : "预设",
      valid:p.valid, fixed:result, rules:p.strict_rules_text ?? p.rules_text, last:p.last_run });
  }
  return items;
}

interface DeckProps {
  view:TacticsView; refs:StrategyRef[]; search:DeckSearch;
  onSearch:(s:DeckSearch)=>void; onToggle:(ref:StrategyRef)=>void; open:(a:DeckAction)=>void;
  contributions?:ModeStrategyRow[]; locked?:boolean; hide:boolean; copy?:boolean; busy?:boolean; children?:ReactNode;
}

export function TacticDeck({ view, refs, contributions, search, onSearch, onToggle, open, locked, hide, copy, busy, children }: DeckProps) {
  const selected = new Set(refs.map(refKey));
  // 保持卡片位置，避免勾选一张后下一张跳到鼠标下方。
  const [pinned] = useState(()=>new Map(refs.map((ref,i)=>[refKey(ref),i])));
  const all = useMemo(()=>cardsFor(view,refs).sort((a,b)=>
    (pinned.get(refKey(a.ref)) ?? MODE_MAX_STRATEGIES) - (pinned.get(refKey(b.ref)) ?? MODE_MAX_STRATEGIES)),[view,refs,pinned]);
  const {filter,text}=search;
  const shown = all.filter(c=>(filter==="all" || (filter==="selected" ? selected.has(refKey(c.ref)) :
    c.ref.kind===(filter==="mine"?"tactic":"preset"))) && c.ast.name.toLowerCase().includes(text.trim().toLowerCase()));
  const choose = (filter:DeckFilter)=>onSearch({filter,text:""});
  return <section className="td-bank" id="trading-deck" aria-label="战法卡片">
    <header className="td-title"><WalletCards size={18}/><h2>战法</h2><span>选股与买卖</span>
      <Button size="sm" variant="secondary" icon={<Plus/>} onClick={()=>open({kind:"new"})}>新建战法</Button></header>
    <div className="td-toolbar">
      <div className="td-tabs" role="group" aria-label="筛选战法">
        {(["all","selected","mine","preset"] as const).map(k=><button type="button" key={k} aria-pressed={filter===k}
          onClick={()=>choose(k)}>{{all:"全部",selected:"已选 "+refs.length,mine:"我的",preset:"预设"}[k]}</button>)}
      </div>
      <label className="td-search"><Search size={14}/><input type="search" placeholder="搜索战法" aria-label="搜索战法"
        value={text} onChange={e=>onSearch({filter,text:e.target.value})}/></label>
    </div>
    <div className="td-context">
      {copy ? "勾选即创建副本草稿" : "勾选加入模式"}
      {filter!=="mine" && <span>单战法预设 · {comparisonPeriod}</span>}
    </div>
    <div className="td-grid" key={filter+":"+text}>
      {shown.map(card=>{
        const {ast,ref,fixed,last}=card;
        const key=refKey(ref), picked=selected.has(key);
        const stats=last?.status==="done" ? last.stats : null;
        const win=fixed?.win_rate ?? (fixed ? null : stats?.nav_return_pct != null ? stats.nav_win_rate : stats?.win_rate);
        const count=fixed?.closed ?? (stats?.nav_return_pct != null ? stats.nav_closed : stats?.n);
        const draw=fixed?.max_drawdown_pct ?? (fixed ? null : stats?.nav_drawdown_pct);
        const shape=ruleSummaries(ast,(card.rules ?? []).map(splitRuleText));
        const doing=view.running?.some(r=>r.owner.kind===ref.kind && r.owner.id===ref.id && (ref.kind==="preset" || r.owner.version===ref.version));
        const limit=!picked && refs.length>=MODE_MAX_STRATEGIES;
        const name=ast.name;
        const slot=refs.findIndex(r=>refKey(r)===key);
        const row=contributions?.find(c=>c.index===slot && c.id===(ref.kind==="preset" ? "preset:"+ref.id : ref.id)
          && c.version===(ref.kind==="tactic"?ref.version:null));
        const reason=locked?"个人模式已满":limit?"战法数量已达上限":!card.valid && !picked?"当前战法不可用":undefined;
        return <article className="td-card" data-picked={picked} key={key}>
          <button className="td-pick" type="button" disabled={!!reason || busy} role="checkbox" aria-checked={picked}
            aria-label={(picked?"移出模式 · ":"加入模式 · ")+name+(ref.kind==="tactic"?" v"+ref.version:"")} title={reason ?? name} onClick={()=>onToggle(ref)}>
            <span className="td-card-name"><span className="td-check">{picked && <Check size={14} strokeWidth={3}/>}</span>
              <strong>{name}</strong><small>{!card.valid?"不可用":card.kind}</small></span>
            <span className="td-rule">{shape[1]} · {shape[3]} · 最长 {ast.default_hold} 日</span>
            {fixed && !hide ? <HistorySpark result={fixed}/> :
              <span className="td-return">{fixed ? "预设收益" : stats ? (last?.settings.execution==="explore"?"探索":"最近回测") : doing ? "回测中" : "尚未回测"}
              {(fixed || stats) && <b className={toneOf(fixed?.return_pct ?? stats?.nav_return_pct)}>{fmtPct(fixed?.return_pct ?? stats?.nav_return_pct,2,true)}</b>}</span>}
            <span className="td-facts num"><span>胜率 {fmtPct(win,1)}</span><span>回撤 {draw==null?"—":fmtPct(-Math.abs(draw),1)}</span>
              <span>{count==null?"—":count} 笔</span></span>
            {(fixed?.partial || (count!=null && count<LOW_SAMPLE_N)) && <small className="text-warn">{fixed?.partial?"数据有缺口":"样本较少"}</small>}
            {row && <span className="td-share num">
              <span>组合内 · 买入 {row.bought} 笔</span>
              <b className={hide ? "" : toneOf(row.pnl)}>{hide?"••••":row.pnl==null?"盈亏待算":fmtMoney(row.pnl,0,true)+" 元"}</b>
            </span>}
          </button>
          <footer><button type="button" onClick={()=>open({kind:"inspect",ref})} aria-label={"查看战法 · "+name}>详情<ChevronRight size={13}/></button>
            <button type="button" onClick={()=>open({kind:"edit",ref})} aria-label={(ref.kind==="preset"?"复制战法 · ":"编辑战法 · ")+name}>{ref.kind==="preset"?"复制":"编辑"}</button>
            <button type="button" disabled={!card.valid} onClick={()=>open({kind:"run",ref})} aria-label={"回测战法 · "+name}><ChartNoAxesCombined size={14}/>{doing?"回测中":"回测"}</button></footer>
        </article>;
      })}
      {!shown.length && <div className="td-empty"><Layers3 size={22}/>
        {text?"没有匹配的战法":filter==="selected"?"尚未选择战法":filter==="mine"?"还没有自建战法":"暂无可用战法"}
        <button type="button" onClick={()=>choose("all")}>查看全部</button></div>}
    </div>
    {children}
  </section>;
}

export function TradingDesk({ children, bank, count }: {children:ReactNode; bank:ReactNode; count:number}) {
  return <div className="td-root"><div className="td-workspace">
    <div className="td-left md-desk" id="trading-mode">{children}</div>
    {bank}
    <nav className="td-jump" aria-label="切换工作区">
      <button type="button" onClick={()=>document.getElementById("trading-mode")?.scrollIntoView({block:"start"})}><Layers3 size={15}/>模式 · 已选 {count}</button>
      <button type="button" onClick={()=>document.getElementById("trading-deck")?.scrollIntoView({block:"start"})}><WalletCards size={15}/>选战法</button>
    </nav>
  </div></div>;
}
