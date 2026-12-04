/**
 * 盯盘 · 盘中面板共用的小件：ⓘ 口径、脚注（什么时候取的、多久刷新）、还没有数据时写原因。
 * 四个面板（BreadthPanel / ThemeLimitsPanel / RanksPanel / VanePanel）都收同一份 `WatchBoard`（一条轮询，见 useWatchBoard.ts）。
 */
import type { ReactNode } from "react";
import { DataState } from "@/components/ui/DataState";
import { InfoTip } from "../review/blocks/InfoTip";
import type { WatchBoard } from "./useWatchBoard";
import { boardFoot } from "./watchBoard";
import type { BoardBlock } from "./watchTypes";

export type { WatchBoard };
export const NO_BOARD: WatchBoard = { view: null, error: null };

export function BoardTip({ label, children }: { label: string; children: ReactNode }) {
  return <span className="live-ladder-tip"><InfoTip label={label}>{children}</InfoTip></span>;
}

/** 脚注：这份读数什么时候取的、多久刷新；最近一次没取到时用提醒色 */
export function BoardFoot({ board, block, every }: { board: WatchBoard; block: BoardBlock<unknown> | null; every: number }) {
  const text = boardFoot(board.view, block, every);
  return text ? <p className="watch-board-foot" data-stale={block?.stale ? "true" : undefined} role="status">{text}</p> : null;
}

/** 这一块还没有数据：整份视图没取到 → 错误；还在取 → 骨架；取了没有 → 写原因 */
export function BoardPending({ board, block, what }: { board: WatchBoard; block: BoardBlock<unknown> | null; what: string }) {
  if (!board.view) return board.error
    ? <div className="p-3"><DataState error={board.error} errorTitle={`${what}没取到`} /></div>
    : <div className="p-3"><DataState loading rows={3} source={what} /></div>;
  if (block?.reason) return <p className="p-3 text-body text-3" role="status">{block.reason}</p>;
  return board.view.updating
    ? <div className="p-3"><DataState loading rows={3} source={what} /></div>
    : <p className="p-3 text-body text-3" role="status">{what}这次没取到。</p>;
}
