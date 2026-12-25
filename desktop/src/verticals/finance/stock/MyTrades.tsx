/**
 * 我在这只上的交易：交易日志里这只的每一段持有（买到清仓算一段）。
 * 🔴 只在页面本机显示：不登记进页面上下文、不进 AI、K 线上不画买卖点；隐私模式下金额遮成 ••••。
 */
import { Link } from "react-router-dom";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { formatNum } from "@/components/ui/numFormat";
import { useJournal } from "@/journal/useJournal";
import { holdText } from "@/lib/journal";
import { stockTrades } from "@/lib/stockPage";
import { cn } from "@/lib/utils";

export function MyTrades({ symbol }: { symbol: string }) {
  const { on: hide } = usePrivacyMode();
  const { st } = useJournal();
  const rows = st.state === "done" && st.data.available ? stockTrades(st.data.rows, symbol) : [];
  return (
    <section data-panel="trades" aria-label="我的交易" className="panel min-w-0">
      <h2 className="sp-panel-head">我的交易<span className="text-caption font-normal text-3">仅本机</span><Link className="sp-head-link" to="/journal">交易日志 →</Link></h2>
      <div className="p-3 text-caption">
        {st.state === "loading" ? <p role="status" className="text-3">正在读取交易日志…</p>
          : st.state === "failed" ? <p role="alert" className="text-warn">交易日志没读到：{st.why}</p>
          : !st.data.available ? <p className="text-3">{st.data.reason}</p>
          : !rows.length ? <p className="text-3">交易日志里没有这只的成交。</p>
          : <ul className="divide-y divide-line">{rows.slice(0, 6).map((r) => (
              <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-1.5">
                <span className="min-w-0 text-2"><span className="num">{r.from.slice(2)}</span> → {r.closed && r.to ? <span className="num">{r.to.slice(2)}</span> : "持有中"}
                  {r.hold_days != null && <span className="ml-1 text-3">{holdText(r.hold_days)}</span>}
                  {r.playbook && <span className="ml-1 text-3">· {r.playbook}</span>}
                  {r.as_planned === false && <span className="ml-1 text-warn">· 没按计划</span>}</span>
                <span className="text-right">
                  <span className={cn("num", r.pct == null ? "text-3" : r.pct > 0 ? "text-up" : r.pct < 0 ? "text-down" : "text-2")}>{r.pct == null ? "—" : formatNum(r.pct, { signed: true, unit: "%" })}</span>
                  {r.closed && <span className="ml-2 num text-3">{hide ? "••••" : formatNum(r.pnl, { signed: true, scale: "auto", digits: 2 })}</span>}
                </span>
              </li>
            ))}</ul>}
      </div>
    </section>
  );
}
