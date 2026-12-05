/**
 * 今日入选：按这条战法的盘后选股层，在最近一个已收盘交易日选一次，列出入选的股票和逐条依据。
 * 程序按规则算（契约第 14 节），不经过模型；点了才算（用到市盈率、市净率、指数成分时要先取一轮行情）。
 * 缺数据的股票单独列出并写明原因，不当成不满足。
 */
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ListChecks } from "lucide-react";

import { cn } from "@/lib/utils";
import { TACTIC_FOOTNOTE, tacticsApi, type TodayBasisLine, type TodayResult, type TodayTarget } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";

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
        <li key={i} className="flex gap-2">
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
  if (state.kind === "idle") return <p className="text-caption text-3">点「选一次」，按这条战法的股票池、择时、择题材、择股和排序，在最近一个已收盘交易日选一次。</p>;
  if (state.kind === "loading") return <p className="text-caption text-3">正在选。用到市盈率、市净率或指数成分时要先取一轮行情，可能要几十秒。</p>;
  if (state.kind === "refused") return <Notice>没选成：{state.reason}{state.remedy && <span className="text-3">（{state.remedy}）</span>}</Notice>;
  if (state.kind === "error") return <Notice tone="error">没选成：{state.message}</Notice>;
  const r = state.result;
  const c = r.counts;
  return (
    <div className="space-y-3">
      <p className="num text-caption text-2">
        {r.date} 收盘后 · 面板 {r.panel.first} 至 {r.panel.last} · 当天有行情 {c.stocks} 只 · 符合条件 {c.passed} 只
        {c.consecutive > 0 && ` · 前一交易日已入选 ${c.consecutive} 只`}{c.rank_cut > 0 && ` · 排在前 ${r.rank.top} 名之后 ${c.rank_cut} 只`}
        {c.missing > 0 && ` · 缺数据无法判定 ${c.missing} 只`}
      </p>

      {r.timing.items.length > 0 && (
        <div className="text-caption leading-5">
          <p className="text-3">择时（{r.timing.mode === "all" ? "全部满足" : "满足任一"}）：{r.timing.result === null ? "缺数据，无法判定" : r.timing.result ? "满足" : "不满足，这一天不选股"}</p>
          <ul className="mt-0.5 space-y-0.5">
            {r.timing.items.map((t, i) => (
              <li key={i} className="flex gap-2">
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

      {r.picks.length ? (
        <ol className="divide-y divide-line" aria-label="入选的股票">
          {r.picks.map((p) => (
            <li key={p.code} className="py-2">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="num w-5 text-caption text-3">{p.order}</span>
                <Link className={cn(stockLink, "text-body font-medium")} to={`/workbench?symbol=${p.code}`}>{p.name} <span className="num">{p.code}</span></Link>
                {p.theme && <span className="text-caption text-2">{p.theme}</span>}
                <span className="num text-caption text-3">{p.rank_text} · {p.rank_shown}</span>
                <Link className="ml-auto text-caption text-2 hover:text-1" to={`/observations?symbol=${p.code}`}>建立观察条件</Link>
              </div>
              <div className="mt-1 pl-8"><Basis lines={p.basis} /></div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-caption text-2">{r.timing.result === false ? "择时条件不满足，这一天没有入选的股票。" : r.timing.result === null ? "择时条件缺数据，这一天不判入选。" : "这一天没有符合全部条件的股票。"}</p>
      )}

      {r.consecutive.length > 0 && (
        <p className="text-caption leading-5 text-3">前一交易日已入选、这次不再列入：{r.consecutive.map((s) => `${s.name} ${s.code}`).join("、")}{c.consecutive > r.consecutive.length && ` 等 ${c.consecutive} 只`}</p>
      )}
      {r.rank_cut.length > 0 && (
        <p className="text-caption leading-5 text-3">符合条件但排在前 {r.rank.top} 名之后：{r.rank_cut.map((s) => `${s.name} ${s.code}（${s.rank_shown}）`).join("、")}{c.rank_cut > r.rank_cut.length && ` 等 ${c.rank_cut} 只`}</p>
      )}

      {c.missing > 0 && (
        <details className="text-caption">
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

export function TodayPicks({ target }: { target: TodayTarget }) {
  const key = todayTargetKey(target);
  const [state, setState] = useState<{ key: string; state: TodayState }>({ key, state: { kind: "idle" } });
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => () => ctl.current?.abort(), [key]);
  const shown: TodayState = state.key === key ? state.state : { kind: "idle" };

  const pick = () => {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setState({ key, state: { kind: "loading" } });
    tacticsApi.today(target, c.signal)
      .then((r) => {
        if (c.signal.aborted) return;
        setState({ key, state: r.ok ? { kind: "done", result: r.today } : { kind: "refused", reason: r.refused.reason, remedy: r.refused.remedy } });
      })
      .catch((e) => { if (!c.signal.aborted) setState({ key, state: { kind: "error", message: e instanceof Error ? e.message : "原因不明" } }); });
  };

  const loading = shown.kind === "loading";
  return (
    <Panel
      title="今日入选"
      meta={shown.kind === "done" ? <span className="num">{shown.result.date} 收盘后 · 入选 {shown.result.counts.picked} 只</span> : "最近一个已收盘交易日"}
      actions={<Button size="sm" icon={<ListChecks />} loading={loading} disabled={loading} onClick={pick}>{shown.kind === "done" ? "重新选" : "选一次"}</Button>}
    >
      <TodayPicksView state={shown} />
    </Panel>
  );
}
