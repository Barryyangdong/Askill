import { clockOf, minuteOf, minuteToPos, posToMinute } from "./replay.ts";

export interface TraceFrame { time: string; at: string; stocks: [string, string][] }
export interface Trace { date: string; from: string; time: string; rows: TraceFrame[]; delayed?: boolean }
export const timePos = (time: string) => minuteToPos(minuteOf(time) ?? 0);
export const tradingClock = (pos: number) => clockOf(posToMinute(pos));
export const categories = ["有变化", "新进", "离开", "中途变化", "均在列"];

/** “在列”只表示留存的天梯里出现。缺帧不参与集合运算，也不前向填充。 */
export function traceDiff(trace: Trace, through: string = trace.time) {
  const frames = trace.rows.filter(f => f.time >= trace.from && f.time <= through && f.time <= trace.time)
    .sort((a,b) => a.at.localeCompare(b.at))
    .map(f => ({ ...f, names: new Map(f.stocks) }));
  const first = frames[0], last = frames.at(-1);
  const byTime = new Map(frames.map(f => [f.time, f]));
  const times = Array.from({ length: Math.max(0, timePos(through) - timePos(trace.from) + 1) }, (_, i) => tradingClock(timePos(trace.from) + i));
  const gaps = times.filter(t => !byTime.has(t));
  const roster = [...new Map(frames.flatMap(f => f.stocks))].map(([code,name]) => {
    const steps = frames.flatMap((f,i) => {
      const present = f.names.has(code);
      const prev = frames[i-1];
      return prev && prev.names.has(code) === present ? [] : [{ present, at: f.at, time: f.time, before: prev?.time }];
    });
    const a = first?.names.has(code), b = last?.names.has(code);
    const status = !a && b ? 1 : a && !b ? 2 : steps.length > 1 ? 3 : 4;
    return { code, name, steps, status };
  }).sort((x,y) => x.status - y.status);
  return { first, last, frames, times, byTime, gaps, roster };
}
