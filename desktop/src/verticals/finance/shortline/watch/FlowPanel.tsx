/**
 * 题材资金流向（实时）：左边净流入最多的题材、右边净流出最多的题材，中间是对比条或逐分钟净流入折线；
 * 净额榜 / 成交榜可切；数据源默认「自动」（腾讯 → 东财按候补顺序，哪个能取到用哪个），也可手动只用腾讯 / 东财 / 新浪；
 * 实际用的源、每个源的「净额」口径、候补里各源的情况和今天几点换过源都写在面板上。
 * 读数来自视图 shortline_watch_themes 的 flow 块。点题材名发出联动；联动选中的题材在折线里加粗。不是推荐。
 */
import { useMemo, useState } from "react";
import { EChart } from "@/components/ui/EChart";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { usePalette } from "@/components/ui/chartPalette";
import type { FlowData, FlowRow, FlowSource } from "../watchTypes";
import { BoardTip, LiteMark, ThemesFoot, ThemesPending, useLinkFocus } from "./panelBits";
import { cutSeries } from "./frameViews";
import { useFlowSource, type WatchThemes } from "./themesData";
import { ThemeTag, useWatchData } from "./WatchData";

export const FLOW_EVERY_SEC = 30;
export const FLOW_ROWS = 10;
type Rank = "net" | "amount";
type Mid = "bars" | "line";
const RANKS: { key: Rank; label: string }[] = [{ key: "net", label: "净额榜" }, { key: "amount", label: "成交榜" }];
const MIDS: { key: Mid; label: string }[] = [{ key: "bars", label: "对比" }, { key: "line", label: "折线" }];
const SOURCE_TEXT: Record<FlowSource, string> = { auto: "自动（按候补顺序）", tencent: "腾讯", eastmoney: "东财", sina: "新浪" };
const SOURCE_ORDER: FlowSource[] = ["auto", "tencent", "eastmoney", "sina"];

/** 候补顺序里各源这一轮的情况，一行字；只有一个源且用上了时不写 */
export function triedText(data: Pick<FlowData, "tried" | "switches">): string | null {
  const tried = data.tried ?? [];
  const parts = tried.filter(t => t.state !== "used" || tried.length > 1).map(t =>
    t.state === "used" ? `${t.label} 已用` : t.state === "cooling" ? `${t.label} 冷却中${t.reason ? `（${t.reason}）` : ""}` : t.state === "failed" ? `${t.label} 不可用${t.reason ? `（${t.reason}）` : ""}` : `${t.label} 未用`);
  const sw = (data.switches ?? []).map(x => `${x.at} ${SOURCE_TEXT[x.from]}→${SOURCE_TEXT[x.to]}`);
  const out = [parts.join("，"), sw.length ? `今天换过源：${sw.join("；")}` : ""].filter(Boolean).join("。");
  return out || null;
}

/** 两列的行：净额榜 = 净流入前 N / 净流出前 N；成交榜 = 成交额前列里净流入的 / 净流出的，按成交额排 */
export function flowColumns(data: FlowData, rank: Rank, n = FLOW_ROWS): { left: FlowRow[]; right: FlowRow[] } {
  if (rank === "net") return { left: data.net_in.slice(0, n), right: data.net_out.slice(0, n) };
  const byAmount = [...data.amount].sort((a, b) => (b.amount_yuan ?? 0) - (a.amount_yuan ?? 0));
  return { left: byAmount.filter(r => (r.net_yuan ?? 0) >= 0).slice(0, n), right: byAmount.filter(r => (r.net_yuan ?? 0) < 0).slice(0, n) };
}

function Column({ rows, title, rank, side }: { rows: FlowRow[]; title: string; rank: Rank; side: "in" | "out" }) {
  return (
    <section aria-label={title}>
      <p className="wp-flow-head"><span>{title}</span><span className="wp-sub">{rank === "net" ? "净额" : "成交额 · 净额"}</span></p>
      {!rows.length ? <p className="wp-note">没有{side === "in" ? "净流入" : "净流出"}的题材。</p> : (
        <table className="wp-table">
          <tbody>{rows.map(r => <tr key={r.code}>
            <td className="name" title={`${r.name}${r.pct != null ? ` · 涨跌 ${r.pct.toFixed(2)}%` : ""}`}><ThemeTag tag={r.name} /></td>
            {rank === "amount" && <td className="r w-[64px]"><Num value={r.amount_yuan} scale="auto" digits={0} className="text-2" /></td>}
            <td className="r w-[84px]"><Num value={r.net_yuan} scale="auto" digits={2} signed colorBy="sign" /></td>
          </tr>)}</tbody>
        </table>
      )}
    </section>
  );
}

function Bars({ left, right, rank }: { left: FlowRow[]; right: FlowRow[]; rank: Rank }) {
  const val = (r: FlowRow | undefined) => Math.abs((rank === "net" ? r?.net_yuan : r?.amount_yuan) ?? 0);
  const n = Math.max(left.length, right.length);
  const max = Math.max(1, ...left.map(val), ...right.map(val));
  return (
    <section className="wp-flow-mid" aria-label="流入流出对比">
      <p className="wp-flow-head"><span className="text-up">流入</span><span className="wp-sub">{rank === "net" ? "按净额" : "按成交额"}</span><span className="text-down">流出</span></p>
      <div className="wp-flow-bars" aria-hidden="true">
        {Array.from({ length: n }, (_, i) => <div key={i} className="wp-flow-bar">
          <i style={{ width: `${(val(left[i]) / max) * 100}%` }} title={left[i] ? `${left[i]!.name}` : undefined} />
          <i style={{ width: `${(val(right[i]) / max) * 100}%` }} title={right[i] ? `${right[i]!.name}` : undefined} />
        </div>)}
      </div>
    </section>
  );
}

function Lines({ data, clock, focusCode }: { data: FlowData; clock: string | null; focusCode: string | null }) {
  const p = usePalette();
  const series = data.series;
  const option = useMemo(() => {
    if (!series) return null;
    const names = new Map([...data.net_in, ...data.net_out].map(r => [r.code, r.name]));
    const times = [...new Set(Object.values(series.points).flatMap(pts => cutSeries(pts, clock).map(x => x.time.slice(0, 5))))].sort();
    if (!times.length) return null;
    const inCodes = new Set(data.net_in.map(r => r.code));
    return {
      animation: false,
      grid: { left: 4, right: 8, top: 8, bottom: 4, containLabel: true },
      tooltip: { trigger: "axis", valueFormatter: (v: unknown) => (typeof v === "number" ? `${(v / 1e8).toFixed(2)} 亿` : "—") },
      xAxis: { type: "category", data: times, boundaryGap: false, axisLabel: { interval: (i: number) => i === 0 || i === times.length - 1 } },
      yAxis: { type: "value", axisLabel: { formatter: (v: number) => `${(v / 1e8).toFixed(0)}亿` } },
      series: series.codes.map(code => {
        const pts = new Map(cutSeries(series.points[code] ?? [], clock).map(x => [x.time.slice(0, 5), x.net_yuan]));
        const color = inCodes.has(code) ? p.rise : p.fall;
        const bold = focusCode === code;
        return { name: names.get(code) ?? code, type: "line", showSymbol: false, data: times.map(t => pts.get(t) ?? null),
          lineStyle: { color, width: bold ? 2.5 : 1, opacity: focusCode && !bold ? 0.35 : 0.9 }, itemStyle: { color } };
      }),
    };
  }, [series, data.net_in, data.net_out, clock, p, focusCode]);
  return (
    <section className="wp-flow-mid" aria-label="逐分钟净流入">
      <p className="wp-flow-head"><span>逐分钟主力净流入（累计）</span></p>
      {option ? <EChart option={option} height={220} /> : <p className="wp-note" role="status">{data.series_reason ?? "这个源没有逐分钟序列。"}</p>}
    </section>
  );
}

export function FlowPanel({ themes }: { themes: WatchThemes }) {
  const d = useWatchData();
  const [rank, setRank] = useState<Rank>("net");
  const [mid, setMid] = useState<Mid>("bars");
  const source = useFlowSource(s => s.source);
  const setSource = useFlowSource(s => s.set);
  const focus = useLinkFocus(["theme"]);
  const block = themes.view?.flow;
  const data = block?.data ?? null;
  const basis = data?.basis ?? data?.sources.find(s => s.id === source)?.basis ?? "";
  const tip = <BoardTip label="题材资金流向的口径">
    {`数据源默认自动：先腾讯，腾讯取不到（或在失败冷却的 5 分钟里）换东财（push2 → 东财数据页转发），哪个能取到用哪个；也可手动只用一个。${(data?.sources ?? []).filter(s => s.id !== "auto").map(s => `${s.label}——${s.basis}`).join("；")}。东财是本机按题材名单把成分股的主力净额加起来，和腾讯自己的板块净额口径不同；同一天的逐分钟折线只用一个源，不拼接。新浪是它自己的行业分类，对不上题材名单。盘中约 30 秒刷新一次，逐分钟序列 60 秒一次。资金流是源站按成交方向推算的，不是真实的买卖双方，已经发生的数，不是推荐。`}
  </BoardTip>;
  const sourcePick = (
    <select className="wp-select" aria-label="资金流数据源" value={source} onChange={e => setSource(e.target.value as FlowSource)} disabled={d.mode === "replay"}
      title={d.mode === "replay" ? "回放帧只存了当时实际用的源的读数" : "换数据源（记在本机浏览器）"}>
      {SOURCE_ORDER.map(id => <option key={id} value={id}>{data?.sources.find(s => s.id === id)?.label ?? SOURCE_TEXT[id]}</option>)}
    </select>
  );
  const tools = (
    <div className="wp-tools">
      <SegmentedToggle value={rank} options={RANKS} onChange={setRank} label="榜单" />
      <SegmentedToggle value={mid} options={MIDS} onChange={setMid} label="中间画什么" />
      {sourcePick}
      {basis && <span className="wp-sub min-w-0 truncate" title={basis}>口径：{basis}</span>}
    </div>
  );
  if (!data) return <Panel title="题材资金流向" dense actions={tip}><div className="wp-col">{tools}<ThemesPending themes={themes} block={block} what="题材资金流向" /></div></Panel>;
  const { left, right } = flowColumns(data, rank);
  const tried = triedText(data);
  const via = data.route && data.route !== data.source_label ? `（${data.route}）` : "";
  const amountMissing = rank === "amount" && !data.amount.length;
  return (
    <Panel title="题材资金流向" dense actions={tip} meta={<span className="num" title={tried ?? undefined}>{source === "auto" && d.mode !== "replay" ? "自动 · " : ""}{data.source_label}{via}{data.date ? ` · ${data.date}` : ""} · {data.total} 个题材<LiteMark on={data.lite} /></span>}>
      <div className="wp-col">
        {tools}
        <div className="wp-scroll wp-flow-wrap">
          {amountMissing ? <p className="wp-empty" role="status">{data.lite ? "回放的精简帧没有成交额榜。" : "这个源这一轮没给成交额。"}</p> : (
            <div className="wp-flow">
              <Column rows={left} title={rank === "net" ? "净流入" : "成交额前列 · 净流入"} rank={rank} side="in" />
              {mid === "bars" ? <Bars left={left} right={right} rank={rank} /> : <Lines data={data} clock={d.mode === "replay" ? d.replay?.clock ?? null : null} focusCode={focus.stat?.code ?? null} />}
              <Column rows={right} title={rank === "net" ? "净流出" : "成交额前列 · 净流出"} rank={rank} side="out" />
            </div>
          )}
        </div>
        {(tried || data.coverage) && <p className="wp-note" role="status">{[tried, data.coverage].filter(Boolean).join("。")}</p>}
        <ThemesFoot themes={themes} block={block} every={FLOW_EVERY_SEC} />
      </div>
    </Panel>
  );
}
