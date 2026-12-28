/**
 * 昨日风向标：昨日涨停家数最多的几个题材里，昨日最高板和首封最早的票今天的表现（昨日涨幅、近 3 日涨幅、此刻涨幅），
 * 每个题材一行汇总此刻平均涨幅。读数由后端算（watch_board.ts 的 vane 块，报价约 15 秒取一次）；角色只写事实，不写评价。
 */
import { Fragment } from "react";
import { StockLink } from "@/components/StockLink";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { BoardFoot, BoardPending, BoardTip, type WatchBoard } from "./watchBoardBits";
import { ThemeTag } from "./watch/WatchData";
import { partsText, vaneRoleText } from "./watchBoard";

export const VANE_EVERY_SEC = 15;
export const VANE_CALIBER = "题材：昨日涨停池按涨停原因归组（同花顺涨停揭秘，源站编辑归因），和题材页同一套分法，同一条线的几种写法并在一起；取涨停家数最多的几个，原因写了几个题材的票在几个题材里各出现一次。"
  + "每个题材挑两类票：昨日最高板（昨日连板数最高的，至少 2 板才标，最多 2 只）和昨日首封最早（首次封板时间最早的 2 只）；同一只票两样都占就写两个角色。角色是昨日已经发生的事实，不是地位评级。"
  + "昨日涨幅 = 昨收 ÷ 前收 − 1；近 3 日涨幅 = 现价 ÷ 往前第 3 个交易日的收盘价 − 1（含今天），日线没取到或对不上日期时写「—」；此刻涨幅取腾讯实时报价。"
  + "题材行的此刻平均 = 这个题材昨日涨停的票里取到今天报价的那些的简单平均，取到几只写在旁边。已经发生的市场现象，不是买卖建议。";

export function VanePanel({ board }: { board: WatchBoard }) {
  const block = board.view?.vane ?? null;
  const data = block?.data ?? null;
  const tip = <BoardTip label="昨日风向标的口径">{VANE_CALIBER}</BoardTip>;
  if (!data) return <Panel title="昨日风向标" actions={tip} dense><BoardPending board={board} block={block} what="昨日风向标" /></Panel>;
  return (
    <Panel title="昨日风向标" dense actions={tip} className="watch-vane-panel"
      meta={<span className="num">{data.sample_date} 涨停最多的 {data.themes.length} 个题材 · {data.quote_date} 的表现</span>}>
      {!data.themes.length ? <p className="p-3 text-body text-3" role="status">{data.sample_date} 的涨停股没有可归组的涨停原因。</p> : (
        <div className="watch-vane-wrap">
          <table className="watch-vane">
            <thead><tr><th scope="col">个股</th><th scope="col">昨日角色</th><th scope="col" className="r">昨日涨幅</th><th scope="col" className="r">近 3 日</th><th scope="col" className="r">此刻</th></tr></thead>
            <tbody>
              {data.themes.map(t => <Fragment key={t.tag}>
                <tr className="watch-vane-theme">
                  <th scope="rowgroup" colSpan={3}>
                    <ThemeTag tag={t.tag} className="watch-theme-pick text-1" />
                    <span className="num ml-2 font-normal text-3" title={partsText(t)}>昨日涨停 {t.limit_up} 只 · 取到 {t.priced} 只</span>
                  </th>
                  <td className="r" colSpan={2}><span className="mr-1 text-micro font-normal text-3">此刻平均</span><Num value={t.avg_pct} unit="%" signed colorBy="sign" /></td>
                </tr>
                {t.stocks.map(s => <tr key={`${t.tag}:${s.code}`}>
                  <td><StockLink code={s.code} name={s.name} meta={{ boards: s.boards }} className="watch-vane-name" /></td>
                  <td className="watch-vane-role num" title={`昨日 ${s.label} · ${vaneRoleText(s)}`}>{vaneRoleText(s)}</td>
                  <td className="r"><Num value={s.prev_pct} unit="%" signed colorBy="sign" /></td>
                  <td className="r"><Num value={s.d3_pct} unit="%" signed colorBy="sign" /></td>
                  <td className="r"><Num value={s.pct} unit="%" signed colorBy="sign" flash /></td>
                </tr>)}
              </Fragment>)}
            </tbody>
          </table>
        </div>
      )}
      {data.notes.map(n => <p key={n} className="watch-board-foot">{n}</p>)}
      <BoardFoot board={board} block={block} every={VANE_EVERY_SEC} />
    </Panel>
  );
}
