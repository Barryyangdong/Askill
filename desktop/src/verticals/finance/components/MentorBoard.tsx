// 圆桌条：所有有档案的人物在同一个交易日各自怎么定性，点一格换人。右侧「全部看一遍」依次让每位看所选交易日的盘。
import { Link } from 'react-router-dom';
import { Square } from 'lucide-react';
import { mentorTimeStamp } from './MentorResearchTime';
import "./mentorMatrix.css";
import { useEffect, useState, useRef, type ReactNode } from 'react';
import type { Board, BoardSeat } from '@/lib/mentorHall';
import { AttitudeTag, ElapsedSince, SimulatedTag } from './mentorParts';
import { PageHeader } from '@/components/ui/PageHeader';
import { ToolbarGroup } from '@/components/ui/Toolbar';

export interface RoundProgress {
  done: number; total: number; name: string; failed: string[];
  /** 正在写的这位从什么时候开始（毫秒时间戳）；给了才显示已用时间 */
  since?: number;
}

function Seat({seat, blind, current, onSelect}: {blind?:boolean; seat: BoardSeat; current: boolean; onSelect: (id: string) => void}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // 窄屏的横向目录要能定位记住的选中项，不滚动整个页面。
    const item = button.current;
    const strip = item?.closest("ul");
    if (!current || !item || !strip || strip.scrollWidth <= strip.clientWidth) return;
    const delta = item.getBoundingClientRect().left - strip.getBoundingClientRect().left;
    if (delta < 0 || delta + item.clientWidth > strip.clientWidth)
      strip.scrollLeft += delta - (strip.clientWidth - item.clientWidth) / 2;
  }, [current]);
  if(blind)return <li><button type="button" className="mh-seat" aria-pressed={current} ref={button} onClick={()=>onSelect(seat.id)}>
    <span className="mh-seat-name">{seat.name}</span>
  </button></li>;
  const watching = seat.watch?.length ?? 0;
  return <li>
    <button type="button" className="mh-seat" aria-pressed={current} data-attitude={seat.attitude} ref={button} onClick={() => onSelect(seat.id)}
      title={seat.stageName ? `${seat.name}：${seat.stageName}。${seat.core ?? ''}` : `${seat.name}：这个交易日还没看盘`}>
      <span className="mh-seat-name">{seat.name}</span>
      {(seat.stageName || seat.lastDate) && <span className="mh-seat-stage">
        {seat.stageName || <>上次看盘 <span className="num">{seat.lastDate?.slice(5)}</span></>}
      </span>}
      {seat.attitude !== '未看盘' && <span className="mh-seat-foot"><AttitudeTag attitude={seat.attitude}/>{seat.stageName && <span className="mh-seat-watch">盯 <span className="num">{watching}</span> 只</span>}</span>}
    </button>
  </li>;
}


function RoundViews({ seats, currentId, onSelect }: {
  seats: BoardSeat[]; currentId?: string; onSelect: (id: string) => void;
}) {
  const [stock, setStock] = useState("");
  const [slot, setSlot] = useState("");
  const [expanded, setExpanded] = useState<boolean>();
  const slots = Array.from(new Set(seats.map(s => s.slot || "时点未标注")));
  const active = slots.includes(slot) ? slot : seats.find(s => s.id === currentId)?.slot ?? slots[0];
  const group = seats.filter(s => (s.slot || "时点未标注") === active);
  const counts = new Map<string, number>();
  for (const seat of group) for (const name of new Set(seat.watch)) counts.set(name, (counts.get(name) ?? 0) + 1);
  const options = Array.from(counts).sort((a, b) => b[1] - a[1]);
  const filter = counts.has(stock) ? stock : "";
  const matches = group.filter(s => !filter || s.watch?.includes(filter));
  return <details className="mx-round" open={expanded ?? seats.length > 1} onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>同日观点对照<small>{seats.length} 位 · {slots.length > 1 ? slots.length + " 个时点" : active}</small></summary>
    <div className="mx-tools">
      <SimulatedTag/>
      {slots.length > 1 && slots.map(time => <button type="button" key={time} aria-pressed={active === time}
        onClick={() => { setSlot(time); setStock(""); }}>{time}</button>)}
      {options.length ? <select aria-label="按观察股筛选观点" value={filter} onChange={e => setStock(e.target.value)}>
        <option value="">全部观察股 · {options.length} 只</option>
        {options.map(([name, n]) => <option key={name} value={name}>{name} · {n} 位</option>)}
      </select> : <span>该时点暂无观察股</span>}
      <span role="status">{matches.length} 位{filter && "观察 " + filter}</span>
      {filter && <button type="button" onClick={() => setStock("")}>清除筛选</button>}
    </div>
    <div className="mx-views">
      {matches.map(s => <article key={s.id} className="mx-stance" data-current={s.id === currentId || undefined}>
        <header>
          <button type="button" title={"查看" + s.name + "的手记"} onClick={() => onSelect(s.id)}>{s.name} ↗</button>
          <AttitudeTag attitude={s.attitude}/>
          {s.stageName && <small className="mx-stage">{s.stageName}</small>}
        </header>
        {s.core && <p>{s.core}</p>}
        <p>
          {s.ready != null && s.near != null && <>条件齐 {s.ready} · 差一步 {s.near}　</>}
          {s.generatedAt && <time dateTime={s.generatedAt} title="北京时间">{mentorTimeStamp(s.generatedAt)} 生成</time>}
        </p>
        {!!s.watch?.length && <div className="mx-stocks">{[...new Set(s.watch)].map(name =>
          <button key={name} type="button" aria-pressed={filter === name} onClick={() => setStock(name === filter ? "" : name)}>{name}</button>)}</div>}
      </article>)}
    </div>
  </details>;
}

/** 只按 props 渲染。board 还没到时画占位格，不挡住下面的内容 */
export function MentorBoardView({board, blind, loading, error, currentId, compare = true, aiReady, round, others, children, onSelect, onRound, onStop}: {
  blind?:boolean; board?: Board; compare?: boolean; loading?: boolean; error?: string; currentId?: string; aiReady: boolean;
  /** 「全部看一遍」的进度；没在跑时不传 */
  round?: RoundProgress | null;
  /** 没有档案的人物和添加人物的入口 */
  others?: ReactNode;
  children?: ReactNode;
  onSelect: (id: string) => void; onRound: () => void; onStop: () => void;
}) {
  const seats = board?.mentors ?? [];
  const written = blind?[]:seats.filter(s => s.attitude !== '未看盘' && (!s.date || s.date === board?.date));
  const slots = new Set(written.map(s => s.slot));
  const stances = new Set(written.map(s => s.attitude));
  // 页头：标题「游资」+ 圆桌看的是哪一天、几位看了盘；右边一条工具栏（其他人物、全部看一遍 / 进度与停下）
  const status = <span className="mh-board-meta">
    <span className="mh-board-label">{blind?"盲练 · 观点已隐藏":"圆桌"}</span>
    {!blind&&board?.date ? <span className="num mh-board-date" title="圆桌上各人看的是这个交易日">{board.date}</span> : null}
    {written.length > 1 && <span className="mh-board-split">{slots.size > 1 ? `${written.length} 位看了盘 · ${slots.size} 个时点` : stances.size > 1 ? `${written.length} 位看了盘，态度分成 ${stances.size} 派` : `${written.length} 位看了盘，态度一致`}</span>}
  </span>;
  const actions = <>
    {round
      ? <ToolbarGroup className="mh-round">
        <span role="status" className="mh-round-text"><span className="num">{round.done}/{round.total}</span> {round.name ? <>{round.name}正在看盘{round.since !== undefined && <>，已用 <ElapsedSince since={round.since}/></>}</> : '收尾'}</span>
        <button type="button" className="icon-btn" data-keep-label="" data-labelled="" onClick={onStop} title="不再开始下一位；正在写的这位会写完"><span className="icon-btn-glyph" aria-hidden="true"><Square/></span>停下</button>
      </ToolbarGroup>
      : !blind && !aiReady && <ToolbarGroup className="mh-round">
        <span className="mh-setup"><Link className="link" to="/settings">接入 AI</Link> 后可用</span>
      </ToolbarGroup>}
    <ToolbarGroup>
      {others}
      {!round && !blind && <button type="button" className="icon-btn" data-keep-label="" data-labelled="" disabled={!aiReady || !seats.length} onClick={onRound}
        title="依次让每一位看所选交易日的盘，一位写完再到下一位">全部看一遍</button>}
    </ToolbarGroup>
  </>;
  return <MentorBoardLayout {...{ seats, currentId, blind, loading, error, onSelect, status, actions }}>
    {compare && written.length > 0 && <RoundViews key={board?.date} seats={written} currentId={currentId} onSelect={onSelect}/>}
    {children}
  </MentorBoardLayout>;
}

/** 只负责名单与详情的排版。 */
function MentorBoardLayout({ seats, currentId, blind, loading, error, onSelect, status, actions, children }: {
  seats: BoardSeat[]; currentId?: string; blind?: boolean; loading?: boolean; error?: string;
  onSelect: (id: string) => void; status: ReactNode; actions: ReactNode; children: ReactNode;
}) {
  return <section className="mh-board" aria-label="圆桌">
    <PageHeader title="游资" status={status} actions={actions} actionsLabel="圆桌工具"/>
    <div className="mh-layout">
    {seats.length ? <ul className="mh-seats" aria-label="游资名单">{seats.map(seat => <Seat key={seat.id} blind={blind} seat={seat} current={seat.id === currentId} onSelect={onSelect}/>)}</ul>
      : <p className="mh-seats-none">{loading ? '正在请各位入座…' : error ? '圆桌没读到：' + error : '还没有蒸馏出档案的人物。'}</p>}
    <div className="mh-detail">
      {children}
    </div>
    </div>
  </section>;
}
