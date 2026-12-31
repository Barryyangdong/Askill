/**
 * 综合排名：涨幅榜、跌幅榜、涨速榜、成交额榜各前 20，可按板块（主板 / 创业板 / 科创板 / 北交所）过滤。
 * 数据来自全市场扫描（腾讯报价，约 30 秒一轮），榜由后端排好（watch_board.ts 的 ranks 块）；这里只管画。点个股打开全站个股抽屉。
 */
import { useState } from "react";
import { StockLink } from "@/components/StockLink";
import { Panel } from "@/components/ui/Panel";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { BoardFoot, BoardPending, BoardTip, type WatchBoard } from "./watchBoardBits";
import { RANK_BOARD_TEXT, RANK_KINDS, clockText, rankValue, type RankKind } from "./watchBoard";
import type { RankBoard, RankRow } from "./watchTypes";

export const RANKS_EVERY_SEC = 30;
const BOARD_OPTIONS = (Object.keys(RANK_BOARD_TEXT) as RankBoard[]).map(key => ({ key, label: RANK_BOARD_TEXT[key] }));

export const RANKS_CALIBER = "全市场扫描：腾讯实时报价，沪深北全部 A 股约 30 秒扫一轮，各榜取前 20。只收报价时间是今天、有现价和涨跌幅的票。"
  + "板块按代码号段分：创业板 300 / 301 / 302，科创板 688 / 689，北交所 920 及 43 / 83 / 87 / 88 开头，主板是 60 和 000–003 开头；号段认不出的只进「全部」。"
  + "涨速 = 现价比约 3 分钟前那一轮扫描的价格涨了多少；刚打开页面、扫描还没攒够轮次时没有涨速榜，收盘后不算。"
  + "新股上市头几天不设涨跌幅，会排在涨幅榜最前。榜单是已经发生的行情排序，不是推荐。";

function sub(kind: RankKind, row: RankRow): string {
  const pct = `${row.pct > 0 ? "+" : ""}${row.pct.toFixed(2)}%`;
  return kind === "amount" || kind === "speed" ? pct : row.price.toFixed(2);
}

export function RanksPanel({ board, initialBoard = "all" }: { board: WatchBoard; initialBoard?: RankBoard }) {
  const [which, setWhich] = useState<RankBoard>(initialBoard);
  const block = board.view?.ranks ?? null;
  const data = block?.data ?? null;
  const tip = <BoardTip label="综合排名的口径">{RANKS_CALIBER}</BoardTip>;
  if (!data) return <Panel title="综合排名" actions={tip} dense><BoardPending board={board} block={block} what="综合排名" /></Panel>;
  const lists = data.boards[which];
  const partial = data.expected != null && data.sample < data.expected;
  const at = clockText(data.scanned_at), noTrade = !!at && at < "09:25";
  return (
    <Panel title="综合排名" dense className="watch-ranks-panel"
      actions={<span className="watch-board-actions"><SegmentedToggle value={which} options={BOARD_OPTIONS} onChange={setWhich} label="板块" />{tip}</span>}
      meta={<span className="num">{data.date} · {RANK_BOARD_TEXT[which]} {data.counts[which]} 只 · {clockText(data.scanned_at)} 扫描
        {partial && <span className="text-warn"> · 只扫到 {data.sample}/{data.expected}</span>}</span>}>
      <div className="watch-ranks" role="group" aria-label={`综合排名 · ${RANK_BOARD_TEXT[which]}`}>
        {RANK_KINDS.map(k => {
          const rows = lists[k.key];
          return <section key={k.key} className="watch-rank-list" aria-label={k.title}>
            <header><span className="text-caption font-semibold text-1">{k.title}</span><span className="text-micro text-3">{k.key === "amount" || k.key === "speed" ? `${k.unit} · 涨跌幅` : `${k.unit} · 现价`}</span></header>
            {rows == null ? <p className="px-3 py-2 text-caption text-3" role="status">{data.speed_reason ?? "涨速这一轮没算出来。"}</p>
              : !rows.length ? <p className="px-3 py-2 text-caption text-3" role="status">{k.key === "amount" && noTrade ? "09:25 集合竞价撮合后才有成交额。" : `${RANK_BOARD_TEXT[which]}这一轮没有可排的票。`}</p>
              : <ol>{rows.map((row, i) => {
                  const v = rankValue(k.key, row);
                  return <li key={row.code}>
                    <span className="watch-rank-no num">{i + 1}</span>
                    <StockLink code={row.code} name={row.name} className="watch-rank-name" />
                    <span className={`watch-rank-value num ${v.tone === "up" ? "text-up" : v.tone === "down" ? "text-down" : "text-1"}`}>{v.text}</span>
                    <span className={`watch-rank-sub num ${k.key === "amount" || k.key === "speed" ? (row.pct > 0 ? "text-up" : row.pct < 0 ? "text-down" : "text-3") : "text-3"}`}>{sub(k.key, row)}</span>
                  </li>;
                })}</ol>}
          </section>;
        })}
      </div>
      {data.speed_window_sec != null && lists.speed && <p className="watch-board-foot">涨速是和 <span className="num">{data.speed_window_sec}</span> 秒前那一轮扫描比。</p>}
      <BoardFoot board={board} block={block} every={RANKS_EVERY_SEC} />
    </Panel>
  );
}
