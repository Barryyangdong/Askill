// 圆桌条：所有有档案的人物在同一个交易日各自怎么定性，点一格换人。右侧「全部看一遍」依次让每位看所选交易日的盘。
import { Link } from 'react-router-dom';
import { Square } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Board, BoardSeat } from '@/lib/mentorHall';
import { AttitudeTag, ElapsedSince } from './mentorParts';

export interface RoundProgress {
  done: number; total: number; name: string; failed: string[];
  /** 正在写的这位从什么时候开始（毫秒时间戳）；给了才显示已用时间 */
  since?: number;
}

function Seat({seat, current, onSelect}: {seat: BoardSeat; current: boolean; onSelect: (id: string) => void}) {
  const watching = seat.watch?.length ?? 0;
  return <li>
    <button type="button" className="mh-seat" aria-pressed={current} data-attitude={seat.attitude} onClick={() => onSelect(seat.id)}
      title={seat.stageName ? `${seat.name}：${seat.stageName}。${seat.core ?? ''}` : `${seat.name}：这个交易日还没看盘`}>
      <span className="mh-seat-name">{seat.name}</span>
      <span className="mh-seat-stage">{seat.stageName || (seat.lastDate ? <>上次看盘 <span className="num">{seat.lastDate.slice(5)}</span></> : '还没看过盘')}</span>
      <span className="mh-seat-foot"><AttitudeTag attitude={seat.attitude}/>{seat.stageName && <span className="mh-seat-watch">盯 <span className="num">{watching}</span> 只</span>}</span>
    </button>
  </li>;
}

/** 只按 props 渲染。board 还没到时画占位格，不挡住下面的内容 */
export function MentorBoardView({board, loading, error, currentId, aiReady, round, others, onSelect, onRound, onStop}: {
  board?: Board; loading?: boolean; error?: string; currentId?: string; aiReady: boolean;
  /** 「全部看一遍」的进度；没在跑时不传 */
  round?: RoundProgress | null;
  /** 没有档案的人物和添加人物的入口 */
  others?: ReactNode;
  onSelect: (id: string) => void; onRound: () => void; onStop: () => void;
}) {
  const seats = board?.mentors ?? [];
  const written = seats.filter(s => s.attitude !== '未看盘');
  const stances = new Set(written.map(s => s.attitude));
  return <section className="mh-board" aria-label="圆桌">
    <div className="mh-board-meta">
      <h2>圆桌</h2>
      {board?.date ? <span className="num mh-board-date" title="圆桌上各人看的是这个交易日">{board.date}</span> : null}
      {written.length > 1 && <span className="mh-board-split">{stances.size > 1 ? `${written.length} 位看了盘，态度分成 ${stances.size} 派` : `${written.length} 位看了盘，态度一致`}</span>}
    </div>
    {seats.length ? <ul className="mh-seats">{seats.map(seat => <Seat key={seat.id} seat={seat} current={seat.id === currentId} onSelect={onSelect}/>)}</ul>
      : <p className="mh-seats-none">{loading ? '正在请各位入座…' : error ? '圆桌没读到：' + error : '还没有蒸馏出档案的人物。'}</p>}
    <div className="mh-board-side">
      {others}
      {round
        ? <span className="mh-round" role="status">
          <span><span className="num">{round.done}/{round.total}</span> {round.name ? <>{round.name}正在看盘{round.since !== undefined && <>，已用 <ElapsedSince since={round.since}/></>}</> : '收尾'}</span>
          <button type="button" className="mentor-button" onClick={onStop} title="不再开始下一位；正在写的这位会写完"><Square size={11} aria-hidden="true"/>停下</button>
        </span>
        : <span className="mh-round">
          {!aiReady && <span className="mh-setup"><Link className="link" to="/settings">接入 AI</Link> 后可用</span>}
          <button type="button" className="mentor-button" disabled={!aiReady || !seats.length} onClick={onRound}
            title="依次让每一位看所选交易日的盘，一位写完再到下一位">全部看一遍</button>
        </span>}
    </div>
  </section>;
}
