/**
 * 涨跌分布与量能：全市场 11 档涨跌家数柱图 + 上涨 / 平 / 下跌比例条 + 两市成交额（此刻、昨日同刻估算、推算全天、昨日全天）。
 * 读数由后端算（watch_board.ts 的 breadth 块，交易时段约 30 秒取一次）；这里只管画。柱子是图形标记，只在柱顶写家数，不铺底色。
 */
import { Panel } from "@/components/ui/Panel";
import { BoardFoot, BoardPending, BoardTip, type WatchBoard } from "./watchBoardBits";
import { breadthBars, breadthShares, volumeCells } from "./watchBoard";

export const BREADTH_EVERY_SEC = 30;
export const BREADTH_CALIBER = "涨跌分布：东方财富全市场涨跌家数（沪深北，不含 ST），按涨跌幅并成 11 档；涨停、跌停两档是源站按各板块涨跌停价判的家数，不是按 10% 一刀切；东方财富一时没给的，按全市场报价照同一个范围自己数，并写明时刻。"
  + "量能：此刻成交额是东方财富给的沪、深两所成交额之和（北交所另列，不计入）；昨日全天取上证指数与深证综指的成交额之和，和它同一口径。"
  + "昨日同刻是估算：用昨日上证指数分时里到这一刻为止的成交额占全天的比例，乘昨日两市全天成交额；没有两市合计的分时。"
  + "推算全天 = 此刻成交额 ÷ 这个比例，假定今天的成交节奏和昨天一样，开盘头几分钟和尾盘偏差大；比例不到 5% 或昨日分时没取到时不推算，写明原因。"
  + "收盘后不推算，直接拿全天比昨日全天。客观读数，不是买卖建议。";

const toneClass = (tone: "up" | "down" | undefined, none: string) => (tone === "up" ? "text-up" : tone === "down" ? "text-down" : none);

export function BreadthPanel({ board }: { board: WatchBoard }) {
  const block = board.view?.breadth ?? null;
  const data = block?.data ?? null;
  const tip = <BoardTip label="涨跌分布与量能的口径">{BREADTH_CALIBER}</BoardTip>;
  if (!data) return <Panel title="涨跌分布与量能" actions={tip} dense><BoardPending board={board} block={block} what="涨跌分布" /></Panel>;
  const { dist } = data;
  const shares = dist ? breadthShares(dist) : null;
  return (
    <Panel title="涨跌分布与量能" dense actions={tip} className="watch-breadth-panel"
      meta={<span className="num">{data.date}{dist && <> · 分档统计 {dist.up + dist.flat + dist.down} 家</>}</span>}>
      <div className="watch-breadth-wrap"><div className="watch-breadth">
        <div className="watch-breadth-dist">
          {!dist ? <p className="p-3 text-body text-3" role="status">{data.dist_reason ?? "涨跌分布这次没取到。"}</p> : <>
            <ol className="watch-breadth-bars" aria-label="涨跌分布（家数）">
              {breadthBars(dist).map(b => <li key={b.key} data-side={b.side} data-limit={b.limit ? "true" : undefined} title={`${b.label} ${b.count} 家`}>
                <span className="watch-breadth-count num">{b.count}</span>
                <span className="watch-breadth-track" aria-hidden="true"><i style={{ height: `${b.height * 100}%` }} /></span>
                <span className="watch-breadth-label"><span data-full="true">{b.label}</span><span data-short="true" aria-hidden="true">{b.short}</span></span>
              </li>)}
            </ol>
            {shares && <div className="watch-breadth-share">
              <div className="watch-breadth-share-bar" role="img" aria-label={`上涨 ${dist.up} 家，平 ${dist.flat} 家，下跌 ${dist.down} 家`}>
                <i data-side="up" style={{ width: `${shares.up}%` }} /><i data-side="flat" style={{ width: `${shares.flat}%` }} /><i data-side="down" style={{ width: `${shares.down}%` }} />
              </div>
              <p className="num flex justify-between gap-2 text-caption">
                <span className="text-up">上涨 {dist.up}（{shares.up}%）</span>
                <span className="text-3">平 {dist.flat}</span>
                <span className="text-down">下跌 {dist.down}（{shares.down}%）</span>
              </p>
            </div>}
          </>}
        </div>
        <div className="metric-strip watch-breadth-volume" role="group" aria-label="两市成交额">
          {volumeCells(data.volume).map(c => <div key={c.key} className="metric-strip-cell">
            <p className="truncate text-micro text-2">{c.label}</p>
            <p className={`num mt-1 truncate text-metric font-semibold leading-tight ${c.key === "change" ? toneClass(c.tone, "text-1") : "text-1"}`}>{c.value}</p>
            <p className={`num mt-0.5 truncate text-caption ${c.key === "change" ? "text-3" : toneClass(c.tone, "text-3")}`} title={c.sub}>{c.sub}</p>
          </div>)}
        </div>
      </div></div>
      {data.notes.map(n => <p key={n} className="watch-board-foot">{n}</p>)}
      <BoardFoot board={board} block={block} every={BREADTH_EVERY_SEC} />
    </Panel>
  );
}
