import { Fragment, useMemo, useState } from "react";
import { groupLabels, migrationLabels, type Analysis, type Stock } from "../lib/playerAnalysis";
import { StockName } from "./PlayerAnalysisTable";
import { Panel } from "./ui/Panel";
import { InfoButton } from "./ui/InfoButton";
import "./playerShifts.css";

const movement = ["new", "stayed", "out"] as const;
const changes = ["added", "kept", "exited"] as const;
const labels = { added: "新增", kept: "延续", exited: "退出" };
const sides = ["top", "bottom"] as const;
type Side = typeof sides[number];
type Change = typeof changes[number];

function summarize(a: Analysis) {
  const migration = movement.map(key => ({ key, rows: a.players.filter(p => p.migration === key) }));
  const comparable = new Set(a.players.filter(p => p.holdingsComparable).map(p => p.id));
  const groups = sides.map(group => {
    // 同一组各股票的可比人数相同。若全场均空仓，没有股票行，仍能从连续披露人数区分空仓和缺报。
    const n = a.previousDate ? a.stocks[0]?.[group].comparable
      ?? a.groups[group].ids.filter(id => comparable.has(id)).length : 0;
    const cells = changes.map(change => ({
      group, change, stocks: n > 0 ? a.stocks.filter(s => s[group].comparable && s[group][change].length) : [],
    }));
    return { group, n, cells };
  });
  return { migration, groups };
}

function Symbols({ group, change, stocks, onStock }: {
  group: Side; change: Change; stocks: Stock[]; onStock: (symbol: string, group: Side) => void;
}) {
  const [limit, setLimit] = useState(16);
  const ranked = useMemo(() => [...stocks].sort((a,b) => b[group][change].length - a[group][change].length ||
    a.symbol.localeCompare(b.symbol)), [stocks, group, change]);
  return <div className="ps-symbols" aria-label={groupLabels[group] + labels[change] + "持仓"}>
    {ranked.slice(0,limit).map(s => <button type="button" key={s.symbol} onClick={() => onStock(s.symbol, group)}>
      <StockName symbol={s.symbol}/><b className="num">{s[group][change].length} 人</b>
    </button>)}
    {ranked.length > limit && <button type="button" onClick={() => setLimit(limit + 32)}>再看 {Math.min(ranked.length - limit, 32)} 只</button>}
  </div>;
}

export function PlayerShifts({ analysis: a, onStock, onRank }: {
  analysis: Analysis;
  onStock: (symbol: string, group: Side) => void;
  onRank: (scope: typeof movement[number]) => void;
}) {
  const [focus, setFocus] = useState<{group: Side; change: Change}>();
  const { migration, groups } = useMemo(() => summarize(a), [a]);
  const peak = Math.max(...migration.map(m => m.rows.length));
  const cells = groups.flatMap(g => g.cells);
  const maxStocks = Math.max(1, ...cells.map(c => c.stocks.length));
  const selected = cells.find(c => c.group === focus?.group && c.change === focus.change);
  const dates = a.previousDate ? a.previousDate.slice(5) + " → " + a.date.slice(5) : "未取得前一交易日";
  return <div className="pa-grid ps-pair" data-cols="2">
    <Panel title="领先组换位" meta={dates}
      info={<InfoButton label="换位说明">两日分别按榜单截取领先组。跌出仅表示不在本日领先组，可能包含缺榜选手。点一行查看完整名单。</InfoButton>}>
      {a.previousDate && peak > 0 ? <div className="ps-move">{migration.map(({key, rows}) =>
        <button key={key} data-kind={key} type="button" disabled={!rows.length} onClick={() => onRank(key)}>
          <span>{migrationLabels[key]}</span>
          <span className="ps-band"><i style={{width: 100 * rows.length / peak + "%"}}/></span>
          <b className="num">{rows.length} 人</b>
          <small>{rows.slice(0,3).map(p => p.name).join("、")}{rows.length > 3 ? "…" : ""}</small>
          {rows.length > 0 && <span aria-hidden="true">↗</span>}
        </button>)}</div> : <p className="ps-hint">两日领先组名单不全，暂时无法判断新晋、留榜和跌出。</p>}
    </Panel>
    <Panel title="两日持仓变化" meta={a.rankDate ? a.rankDate.slice(5) + " 榜分组" : "分组日缺失"}
      info={<InfoButton label="持仓变化说明">只统计连续两日完整披露持仓或确认空仓的选手。按股票去重，不同选手可能让同一只股票出现在多列。点数字看股票，再点股票看选手。</InfoButton>}>
      {groups.some(g => g.n > 0) ? <>
        <div className="ps-hold">
          <span>可比人数</span>{changes.map(k => <span key={k}>{labels[k]}（只）</span>)}
          {groups.map(({ group, cells, n }) => <Fragment key={group}>
            <span>{groupLabels[group]}<small>{n ? n + " 人" : "无样本"}</small></span>
            {cells.map(({change, stocks}) => {
              const active = selected?.group === group && selected.change === change;
              return <button type="button" key={change} disabled={!stocks.length} aria-pressed={active}
                aria-label={groupLabels[group] + labels[change] + (n ? stocks.length + " 只" : "无可比样本")}
                onClick={() => setFocus(active ? undefined : { group, change })}>
                <b className="num">{n ? stocks.length : "—"}</b>
                <i aria-hidden="true" style={{width: stocks.length / maxStocks * 100 + "%"}}/>
              </button>;
            })}
          </Fragment>)}
        </div>
        {selected?.stocks.length ? <Symbols key={selected.group+selected.change} {...selected} onStock={onStock}/> :
          <p className="ps-hint">点数字查股票与持有人。同股可跨列。</p>}
      </> : <p className="ps-hint">{a.groupReason || "两组均无连续两日完整持仓，无法比较新增、延续与退出。"}</p>}
    </Panel>
  </div>;
}
