import { formatNum } from "@/components/ui/numFormat";
import type { ReplayFrame } from "../watchTypes";
import { clockOf, frameIndexAt } from "./replay";
import type { WatchReplayInfo } from "./WatchData";

/** 回放时点和实采时点分开标注。只取原始行情帧的全市场字段。 */
export function ReplaySnapshot({ replay, frame }: { replay: WatchReplayInfo; frame: ReplayFrame | null }) {
  if (replay.source?.kind !== "minutes") return null;
  const sample = replay.source.marks[frameIndexAt(replay.source.marks, replay.minute)];
  if (sample == null) return <div className="replay-snapshot-note">当前时刻之前暂无分钟读数</div>;
  const b = frame?.breadth;
  if (!b) return <div className="replay-snapshot-note">{clockOf(sample)} · {frame ? "涨跌家数暂缺" : "未取得分钟读数"}</div>;
  const scan = b.up + b.flat + b.down;
  const rows = [
    ["上涨", b.up, "text-up"], ["下跌", b.down, "text-down"], ["平盘", b.flat, "text-1"],
    ["涨停", b.limit_up, "text-up"], ["跌停", b.limit_down, "text-down"],
  ] as const;
  return <dl className="replay-snapshot" aria-label="回放行情">
    <div title="涨跌家数按当前快照报价样本统计，与东财分档覆盖范围不同"><dt>{frame.rebuilt ? "收盘后补出" : <><span className="wd-universe">扫描 {scan} · </span>快照</>}</dt><dd className="text-accent">{frame.t}</dd></div>
    {rows.map(([label, value, color]) => <div key={label}><dt>{label}</dt><dd className={color}>{formatNum(value, { digits: 0 })}</dd></div>)}
    <div><dt>成交额</dt><dd>{formatNum(b.amount_yuan, { scale: "yi" })}</dd></div>
  </dl>;
}
