import { useMarketSelection } from "./MarketSelection";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DataState, Freshness } from "@/components/ui/DataState";
import { fallbackNotesOf } from "../lib/fallbackNotes";
import { CircleAlert } from "lucide-react";
import { ContextHelp } from "@/components/ui/ContextHelp";
import { GlassCard } from "@/components/ui/GlassCard";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { SortTh } from "@/components/ui/SortTh";
import { backend, withSignal } from "@/lib/backend";
import { nextSort, sortRows, type SortState, type SortValue } from "@/lib/tableSort";
import { cn } from "@/lib/utils";
import { cachedQuery, readReply } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { ReviewBadge } from "./ReviewBadge";
import { signClass } from "@/components/ui/numFormat";
import { StockLink } from "@/components/StockLink";
import { sectorName } from "@/shortline/sectorName";

type Stage = "all" | "first" | "chain";
type PoolRow = {
  code: string; name: string; board: string; sector: string; topic: string;
  stage: Exclude<Stage, "all"> | null; close: number | null; pct: number | null;
  total_cap: number | null; turnover: number | null; year_seal_rate: number | null;
  breaks: number; first_seal: string;
  /** 这一行缺哪一列、为什么缺 */
  lacks?: { total_cap?: string; year_seal_rate?: string };
};
type Pool = { date: string; rows: PoolRow[]; gaps: string[] };

/** 收盘炸板池：有缺口 5 分钟，齐全的本机归档 1 天 */
export const brokenPoolQuery = cachedQuery<Pool, string>({
  key: day => queryKeys.market.panel("broken-pool-v2", day),
  id: day => day,
  persist: {
    namespace: "review-broken-pool-v2", limit: 8, archive: true, project: value => value,
    valid: value => !!value?.date && Array.isArray(value.rows) && Array.isArray(value.gaps),
  },
  fetch: async (day, { signal, refresh }) => {
    const reply = await withSignal(signal, () => backend.fetch("cn_review_broken_pool", { args: { day }, refresh }));
    return readReply(reply, ({ envelope }) => {
      const result = envelope.extra as Pool | undefined;
      if (result?.date !== day || !Array.isArray(result.rows) || !Array.isArray(result.gaps))
        throw new Error("暂无该复盘日的收盘炸板池。");
      return result;
    });
  },
  ttl: result => result.gaps.length ? 5 * 60_000 : 24 * 3_600_000,
});

/** 本机有没有这一天的炸板池可以直接摆（信息流按它决定要不要等滚到附近才挂） */
export const hasBrokenPool = (day: string) => brokenPoolQuery.has(day);
const stages: { key: Stage; label: string }[] = [
  { key: "all", label: "全部" }, { key: "first", label: "首板" }, { key: "chain", label: "连板" },
];
const limits = [20, 50, 100].map(limit => ({ key: String(limit), label: String(limit) }));
const boardLabels: Record<string, string> = { "10cm": "主板", "20cm": "创业板 / 科创板", "20cm(ST)": "创业板 / 科创板 ST" };
const category = (row: PoolRow) => row.topic || sectorName(row.sector);
const columns = [
  { key: "pct", label: "涨跌幅", format: (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(2)}%` },
  { key: "close", label: "收盘价", format: (n: number) => n.toFixed(2) },
  { key: "total_cap", label: "总市值", format: (n: number) => `${(n / 1e8).toFixed(2)} 亿` },
  { key: "turnover", label: "换手率", format: (n: number) => `${n.toFixed(2)}%` },
  { key: "year_seal_rate", label: "近一年封板率", format: (n: number) => `${(n * 100).toFixed(2)}%` },
] as const;
const LIMIT_PCT: Record<string, number> = { "10cm": 10, "20cm": 20, "20cm(ST)": 20, 北交所: 30 };
/** 收盘价正好是涨停价、却在炸板池里：最后一刻没封住。由涨跌幅反推昨收，按这只票的制度算涨停价，逐分比 */
export function closedAtLimit({ close, pct, board }: Pick<PoolRow, "close" | "pct" | "board">): boolean {
  const limit = LIMIT_PCT[board];
  if (close === null || pct === null || !limit || pct <= -100) return false;
  const prevCents = Math.round(close / (1 + pct / 100) * 100);
  return Math.floor(prevCents * (100 + limit) / 100 + 0.5 + 1e-6) === Math.round(close * 100);
}
const selectClass = "max-w-44 rounded-md border border-border/70 bg-background px-2 py-1 text-xs text-muted-foreground";

export function ReviewBrokenPool({ day }: { day: string }) {
  const selection = useMarketSelection();
  const query = useQuery(brokenPoolQuery.options(day));
  const data = query.data;
  const error = query.isError ? "暂未取得该复盘日的收盘炸板池。" : "";
  const loading = query.isFetching;
  const [stage, setStage] = useState<Stage>("all");
  const [limit, setLimit] = useState("20");
  const [board, setBoard] = useState("");
  const [topic, setTopic] = useState("");
  const [sort, setSort] = useState<SortState | null>({ key: "pct", dir: "desc" });

  const pool = data?.date === day ? data : undefined;
  const rows = pool?.rows ?? [];
  // 选中的是一条题材线：名单里写的是单个原因标签，按这条线并了哪些标签来认
  const linked = selection?.theme && rows.some(row => selection.topics.has(row.topic)) ? selection.theme : null;
  const [follow, setFollow] = useState(false);
  const ofLine = Boolean(linked && follow);
  const boards = [...new Set(rows.map(row => row.board).filter(Boolean))];
  const topics = [...new Set(rows.map(category).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const filtered = rows.filter(row => (stage === "all" || row.stage === stage) &&
    (!boards.includes(board) || row.board === board) && (ofLine ? selection!.topics.has(row.topic) : !topics.includes(topic) || category(row) === topic));
  const ordered = sortRows(filtered, sort, (row, key): SortValue =>
    columns.some(col => col.key === key) ? row[key as typeof columns[number]["key"]] : undefined);
  return <GlassCard className="min-w-0">
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><CircleAlert className="h-4 w-4 text-warning" />炸板池</h3>
      <ReviewBadge>{day}</ReviewBadge>
      <Freshness at={query.dataUpdatedAt} fetching={query.isFetching && query.data !== undefined} error={query.isError ? "重取失败" : ""} onRetry={() => void query.refetch()} notes={fallbackNotesOf(query.data)} />
      {pool && <ReviewBadge tone="gold">{rows.length} 只</ReviewBadge>}
      <ContextHelp>名单、涨跌幅、收盘价、换手率和收盘总市值取东财收盘炸板池，不含 ST。标「收盘未封住」的，收盘价就是涨停价，但最后没有封单。首板和连板按此前一交易日是否已收盘涨停划分。显示同花顺同日提供的近一年封板率，有题材时使用题材，其余显示东财行业。</ContextHelp>
    </div>
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <SegmentedToggle value={stage} options={stages} onChange={setStage} label="炸板板位" />
      <SegmentedToggle value={limit} options={limits} onChange={setLimit} label="显示条数" />
      <select aria-label="炸板市场" className={selectClass} value={boards.includes(board) ? board : ""} onChange={event => setBoard(event.target.value)}>
        <option value="">全部市场</option>{boards.map(key => <option key={key} value={key}>{boardLabels[key] ?? key}</option>)}
      </select>
      <select aria-label="炸板题材或行业" className={selectClass} value={!ofLine && topics.includes(topic) ? topic : ""} onChange={event => { setTopic(event.target.value); setFollow(false); }}>
        <option value="">全部题材或行业</option>{topics.map(key => <option key={key} value={key}>{key}</option>)}
      </select>
      {linked && <button type="button" className="rounded bg-selected px-2 py-1 text-xs text-accent"
        aria-pressed={ofLine} onClick={() => { setTopic(""); setFollow(!ofLine); }}>
        {linked} · {rows.filter(row => selection!.topics.has(row.topic)).length}
      </button>}
      {pool && <span className="ml-auto text-xs text-muted-foreground">显示 {Math.min(filtered.length, Number(limit))} / {filtered.length} 只</span>}
    </div>
    {!ordered.length ? (pool
      ? <DataState status="empty" emptyText={stage !== "all" && rows.some(row => row.stage === null) ? "前一交易日资料不足，暂时无法划分板位。"
        : rows.length ? "当前筛选下没有记录。" : "该交易日没有炸板记录。"} />
      : loading ? <DataState loading skeleton="table" rows={4} source="收盘炸板池" /> : <DataState error={error || "原因不明"} errorTitle="炸板池没取到" />) :
      <div className="overflow-x-auto">
        <table aria-label="收盘炸板明细" className="w-full min-w-[40rem] whitespace-nowrap text-left text-xs">
          <thead className="border-y border-border/60 bg-muted/25 text-muted-foreground">
            <tr>
              <th scope="col" className="p-2">序</th><th scope="col" className="p-2">题材 / 行业</th><th scope="col" className="p-2">股票</th>
              {columns.map(col => <SortTh key={col.key} label={col.label} k={col.key} sort={sort}
                onSort={(key, dir) => setSort(state => nextSort(state, key, dir))} right className="p-2" />)}
            </tr>
          </thead>
          <tbody>{ordered.slice(0, Number(limit)).map((row, index) => <tr key={row.code} className="border-b border-border/45 last:border-0 hover:bg-muted/20">
            <td className="p-2 tabular-nums text-muted-foreground">{index + 1}</td>
            <td className="p-2">{category(row) ? <span title={row.topic ? "同花顺题材" : "东方财富行业"}><ReviewBadge>{category(row)}</ReviewBadge></span> : "—"}</td>
            <td className="p-2" title={`首封 ${row.first_seal.replace(/^(\d\d)(\d\d)(\d\d)$/, "$1:$2:$3") || "—"} · 开板 ${row.breaks} 次`}>
              <StockLink code={row.code} name={row.name} /><span className="ml-1 font-mono text-muted-foreground">{row.code}</span>
              {closedAtLimit(row) && <span className="ml-1 text-micro text-warn">收盘未封住</span>}
            </td>
            {columns.map(col => {
              const value = row[col.key];
              const why = value === null && (col.key === "total_cap" || col.key === "year_seal_rate") ? row.lacks?.[col.key] : undefined;
              return <td key={col.key} title={why} className={cn("rv-scale p-2 text-right tabular-nums", col.key === "pct" && value !== null &&
                signClass(value))}>
                  {col.key === "year_seal_rate" && value != null && value>0 && <i aria-hidden style={{width:Math.min(100,value*100)+"%"}}/>}
                  {value === null ? "—" : col.format(value)}</td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>}
    {!!pool?.gaps.length && <p className="mt-2 text-micro text-muted-foreground">{pool.gaps.join(" ")}</p>}
  </GlassCard>;
}
