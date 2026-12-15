/**
 * 回放条：播放 / 暂停、回到开头、1× / 2× / 4×、时间轴（09:25–15:00，午休跳过）、当前回放时刻、退出。
 * 时钟和帧的选取在 replay.ts；这里只管画和按节拍推进。时间轴是原生滑块，方向键可以一分钟一分钟地走。
 * 交易日条选了以前的日子时（原来的「盯盘回看」）回放条一直在，「退出」换成「回到今天」。
 */
import { useEffect, useRef } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, SkipBack, X } from "lucide-react";
import { tradingDayActions } from "@/lib/tradingDay";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import type { WatchReplayInfo } from "./WatchData";
import { REPLAY_LENGTH, REPLAY_CLOSE, REPLAY_SPEEDS, clockOf, frameIndexAt, minuteToPos, posToMinute, REPLAY_LUNCH_START } from "./replay";
import { useReplayStore } from "./stores";

const TICK_MS = 250;
const SPEED_OPTIONS = REPLAY_SPEEDS.map(s => ({ key: String(s), label: `${s}×` }));
const LABELS = ["09:25", "10:30", "11:30", "14:00", "15:00"];
const pct = (pos: number) => `${(pos / REPLAY_LENGTH) * 100}%`;

/** 播放时按节拍推进回放时钟（页面在后台时浏览器会放慢定时器，按实际过去的时间算） */
export function useReplayTicker() {
  const playing = useReplayStore(s => s.on && s.playing);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      useReplayStore.getState().dispatch({ type: "tick", ms: Math.min(2000, now - last) });
      last = now;
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [playing]);
}

export function ReplayBarView({ replay, playing, speed, pos, compact, onToggle, onRestart, onSpeed, onSeek, onExit }: {
  replay: WatchReplayInfo; playing: boolean; speed: number; pos: number; compact?: boolean;
  onToggle: () => void; onRestart: () => void; onSpeed: (speed: number) => void; onSeek: (pos: number) => void; onExit: () => void;
}) {
  const limit = minuteToPos(replay.source?.visibleUntil ?? REPLAY_CLOSE);
  pos = Math.min(pos, limit);
  const minute = posToMinute(pos);
  const marks = replay.source?.marks ?? [];
  const previous = marks[frameIndexAt(marks, minute - 1)];
  const next = marks.find(t => t > minute);
  const unsupported = replay.source && replay.source.kind === "snapshots";
  return (
    <div className="watch-replay" role="group" aria-label="回放" data-compact={compact ? "true" : undefined} data-capture-skip>
      <span className="watch-replay-tag">回放</span>
      <button type="button" className="watch-replay-btn" onClick={onToggle} aria-label={playing ? "暂停" : "播放"} title={playing ? "暂停" : pos >= REPLAY_LENGTH ? "从头播放" : "播放"}>
        {playing ? <Pause className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" /> : <Play className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />}
      </button>
      <button type="button" className="watch-replay-btn" onClick={onRestart} aria-label="回到开头" title="回到 09:25">
        <SkipBack className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
      </button>
      <SegmentedToggle value={String(speed)} options={SPEED_OPTIONS} onChange={k => onSpeed(Number(k))} label="回放速度" />
      <span className="watch-replay-clock num" role="status" aria-label={`回放时刻 ${replay.date ?? ""} ${clockOf(minute)}`}>
        {replay.date && <span className="text-3">{replay.date.slice(5)} </span>}{clockOf(minute)}
      </span>
      {marks[0] != null && minute < marks[0] && <button type="button" className="watch-replay-btn am-first"
        onClick={() => onSeek(minuteToPos(marks[0]!))}>首个时点 {clockOf(marks[0])}</button>}
      {marks.length > 0 && <div className="replay-step">
        <button type="button" aria-label="上个快照" title={previous == null ? "已是首个快照" : clockOf(previous)}
          disabled={previous == null} onClick={() => previous != null && onSeek(minuteToPos(previous))}><ChevronLeft size={16} /></button>
        <button type="button" aria-label="下个快照" title={next == null ? "已是最后一个快照" : clockOf(next)}
          disabled={next == null} onClick={() => next != null && onSeek(minuteToPos(next))}><ChevronRight size={16} /></button>
      </div>}
      <div className="watch-replay-axis">
        <div className="watch-replay-track" aria-hidden="true">
          <i className="watch-replay-fill" style={{ width: pct(pos) }} />
          <i className="watch-replay-lunch" style={{ left: pct(minuteToPos(REPLAY_LUNCH_START)) }} title="午休（11:30–13:00）跳过" />
          {marks.map(m => <i key={m} className="watch-replay-mark" style={{ left: pct(minuteToPos(m)) }} />)}
        </div>
        <input type="range" min={0} max={REPLAY_LENGTH} step={1} value={Math.floor(pos)} onChange={e => onSeek(Math.min(limit, Number(e.target.value)))}
          aria-label="回放时间轴" aria-valuetext={clockOf(minute)} />
        {!compact && <div className="watch-replay-labels num" aria-hidden="true">{LABELS.map(l => {
          const [h, mm] = l.split(":").map(Number);
          return <span key={l} style={{ left: pct(minuteToPos(h! * 60 + mm!)) }}>{l}</span>;
        })}</div>}
      </div>
      <span className="watch-replay-source" title={unsupported ? "回放用的是当天存下的时点快照：指标带、情绪路径、验证读数、竞价强弱能回放；行情池、异动、题材、排名这些没有逐分钟记录，格子里会写明。" : undefined}>
        {replay.source ? replay.source.label : "正在取回放数据"}
      </span>
      <button type="button" className="watch-replay-exit" onClick={onExit}>
        <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />{replay.pinned ? "回到今天" : "退出回放"}
      </button>
    </div>
  );
}

export function ReplayBar({ replay, compact }: { replay: WatchReplayInfo; compact?: boolean }) {
  const { playing, speed, pos, dispatch } = useReplayStore();
  useReplayTicker();
  const limit = minuteToPos(replay.source?.visibleUntil ?? REPLAY_CLOSE);
  useEffect(() => {
    if (pos <= limit) return;
    dispatch({ type: "pause" });
    dispatch({ type: "seek", pos: limit });
  }, [dispatch, limit, pos]);
  // 历史分钟缺少开盘样本时，从首个可用时点开始。手动回到开头、切回普通模式都尊重现有位置。
  const entered = useRef<string | null>(null);
  const first = replay.source?.kind === "minutes" ? replay.source.marks[0] : undefined;
  useEffect(() => {
    if (!replay.pinned || !replay.date || first == null || entered.current === replay.date) return;
    entered.current = replay.date;
    if (pos === 0 && !playing && first > posToMinute(0)) dispatch({ type: "seek", pos: minuteToPos(first) });
  }, [replay.pinned, replay.date, first, pos, playing, dispatch]);
  const exit = () => { dispatch({ type: "exit" }); if (replay.pinned) tradingDayActions.goLatest(); };
  return <ReplayBarView replay={replay} playing={playing} speed={speed} pos={pos} compact={compact}
    onToggle={() => dispatch({ type: "toggle" })} onRestart={() => dispatch({ type: "restart" })}
    onSpeed={s => dispatch({ type: "speed", speed: s })} onSeek={p => dispatch({ type: "seek", pos: p })} onExit={exit} />;
}
