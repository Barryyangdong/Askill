/**
 * 守规矩了吗 · 逐笔核对：每笔买入一行 = 日期、股票、在规矩内 / 规矩外 / 没法判（原因一句话）、依据。
 *
 * 挂了我的模式的买入由程序按那个模式前一个交易日收盘后记下的计划自动判定（后端 journal/mode_check.ts），
 * 依据写哪个模式第几版、哪天的计划、哪一条；没挂模式的显示自己标的。
 * 以前手动写过的执行复核（只读）只在关联到这一笔时作为这一行的小字。
 * 🔴 成交、金额、对账结果只给这一页看：不登记 AI 页面上下文；隐私模式遮金额。
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { StockLink } from "@/components/StockLink";
import { hideIf } from "@/lib/privacy";
import { money, type JournalRow, type ModeCheck } from "@/lib/journal";
import { backend } from "../lib/backend";
import { queryKeys } from "../lib/query/keys";
import { cn } from "@/lib/utils";
import { executionLabels } from "./discipline";

const SHOWN = 30;
const md = (d: string) => d.slice(5);

/** 结论一格：在规矩内 / 规矩外 / 没法判 / 自己标的 / 没标 */
export function verdictOf(r: JournalRow): { text: string; tone: string; why: string | null } {
  const c = r.mode_check;
  if (c) {
    if (c.verdict === "in") return { text: "在规矩内", tone: "text-1", why: null };
    if (c.verdict === "out") return { text: "规矩外", tone: "text-warning", why: c.reason };
    return { text: "没法判", tone: "text-3", why: c.reason };
  }
  if (r.as_planned === true) return { text: "按规矩", tone: "text-2", why: "自己标的" };
  if (r.as_planned === false) return { text: "规矩外", tone: "text-warning", why: "自己标的" };
  return { text: "没标", tone: "text-3", why: null };
}

/** 依据一格：哪个模式第几版、哪天的计划、核对到哪一条（金额隐私模式遮） */
export function basisOf(c: ModeCheck, hide: boolean): string[] {
  if (!c.mode_name) return [c.reason];
  const head = `${c.mode_name} 第 ${c.version} 版${c.plan_day ? ` · ${md(c.plan_day)} 收盘后${c.replayed ? "按规矩重算" : "记下"}的计划` : ""}`;
  const lines = [head, ...c.checks.map((x) => x.text)];
  if (c.amount !== null && c.limit !== null) lines.push(`买入 ${hideIf(hide, money(c.amount))} 元，每只上限 ${hideIf(hide, money(c.limit))} 元`);
  return lines;
}

type Reviews = Awaited<ReturnType<typeof backend.planReview>>;
/** 以前的手动执行复核：关联到这一笔的哪几笔成交，取最新那条 */
function oldReviewOf(r: JournalRow, data: Reviews | undefined): string | null {
  if (!data || !r.episode) return null;
  const ids = new Set(r.episode.trade_ids);
  const hit = data.reviews.find((x) => Array.isArray(x.trade_ids) && (x.trade_ids as unknown[]).some((id) => ids.has(String(id))));
  return hit ? `以前的复核：${executionLabels[String(hit.outcome)] ?? "证据不足"}（${String(hit.created_at).slice(5, 10)}）` : null;
}

/** 依据里这一句后面跟「去填账户规模」 */
const NO_EQUITY = /^没填账户规模/;

export function PlanReview({ rows, hide, onSettings }: { rows: readonly JournalRow[]; hide: boolean;
  /** 打开「费率与账户」（填账户规模）；没给就不出这个入口 */
  onSettings?: () => void }) {
  // 以前写过的复核只读取来做小字；读不到不影响核对本身
  const old = useQuery({ queryKey: queryKeys.own.any("plan-review"), queryFn: () => backend.planReview(), staleTime: 60_000, retry: false });
  const buys = useMemo(() => rows.filter((r) => r.kind === "episode"), [rows]);
  const [all, setAll] = useState(false);
  const shown = all ? buys : buys.slice(0, SHOWN);
  const linked = buys.some((r) => r.mode_check);
  return (
    <section aria-label="逐笔核对" className="space-y-2">
      <h2 className="text-title font-semibold text-1">逐笔核对</h2>
      {!buys.length ? <p className="text-caption text-3">还没有买入记录。</p> : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-caption">
              <thead>
                <tr className="border-b border-line text-left text-micro text-3">
                  <th className="px-2 py-1.5 font-normal">日期</th>
                  <th className="px-2 py-1.5 font-normal">股票</th>
                  <th className="px-2 py-1.5 font-normal">结论</th>
                  <th className="px-2 py-1.5 font-normal">依据</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const v = verdictOf(r);
                  const note = oldReviewOf(r, old.data);
                  const basis = r.mode_check ? basisOf(r.mode_check, hide) : ["没挂模式"];
                  return (
                    <tr key={r.key} className="border-b border-border/40 align-top last:border-0">
                      <td className="num whitespace-nowrap px-2 py-2 text-2">{r.date}</td>
                      <td className="whitespace-nowrap px-2 py-2"><StockLink code={r.symbol} name={r.name || null} showCode={!!r.name && r.name !== r.symbol} /></td>
                      <td className="whitespace-nowrap px-2 py-2">
                        <span className={cn("font-medium", v.tone)}>{v.text}</span>
                        {v.why && <span className="block text-micro text-3">{v.why}</span>}
                      </td>
                      <td className="px-2 py-2 text-2">
                        {basis.map((b, i) => <span key={i} className={cn("block", i > 0 && "text-micro text-3")}>{b}
                          {onSettings && NO_EQUITY.test(b) && <button type="button" className="link ml-1.5" onClick={onSettings}>去填账户规模</button>}</span>)}
                        {note && <span className="block text-micro text-3">{note}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {buys.length > SHOWN && <button type="button" className="link text-caption" onClick={() => setAll((x) => !x)}>{all ? "收起" : `显示全部 ${buys.length} 笔`}</button>}
          <p className="text-micro text-3">
            {linked
              ? "挂了模式的按那个模式买入前一个交易日收盘后记下的计划核对，由程序算出，不经过 AI。历史统计不代表未来收益，不构成投资建议。"
              : <><Link className="link" to="/modes">把你的做法定成模式</Link>，买入挂上模式后，这里自动告诉你每笔在不在规矩内。</>}
            {" "}成交与核对结果仅存本机，不进入 AI。
          </p>
        </>
      )}
    </section>
  );
}
