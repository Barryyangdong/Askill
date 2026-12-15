/**
 * 「先回旧、后台补」在金融这边的规矩:过期的公共快照什么时候还能先顶上(Core 的 snapshot.ts setStaleServePolicy)。
 *
 * 只认**同一个北京时间时段**里取的那份:一天按 09:15 竞价、09:30 开盘、11:30 午休、13:00 下午、15:00 收盘、
 * 16:00 复盘定稿切成几段,跨过任何一个边界的不顶 —— 竞价时的数不能冒充盘中,盘中的数不能冒充收盘后,
 * 16:00 前取的不能冒充定稿(复盘数据仓 16:00 以后才存当天,顶上去的旧数要是盘中版本就会被当成定稿存下来)。
 * 换了日子也不顶。另外再封个顶:最多旧到有效期的 20 倍、至少放宽到 30 分钟(盘中 5 秒有效期的报价不至于顶上一个小时前的)。
 *
 * 顶上去的那份带着它取到的时刻、标了 stale,页面会在几秒后再取一次;后台同时在补新的。
 */
import { setStaleServePolicy } from "../snapshot.ts";

const BOUNDARIES = [9 * 60 + 15, 9 * 60 + 30, 11 * 60 + 30, 13 * 60, 15 * 60, 16 * 60];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** 北京时间的「日 × 时段」编号:同一天里每过一个边界加一 */
export function marketWindow(ms: number): number {
  const local = ms + 8 * HOUR;
  const minutes = Math.floor((((local % DAY) + DAY) % DAY) / 60_000);
  return Math.floor(local / DAY) * 10 + BOUNDARIES.filter((b) => minutes >= b).length;
}

export function staleWithinWindow(fetchedAtMs: number, nowMs: number, maxAgeMs: number): boolean {
  if (nowMs - fetchedAtMs > Math.max(maxAgeMs * 20, 30 * 60_000)) return false;
  return marketWindow(fetchedAtMs) === marketWindow(nowMs);
}

setStaleServePolicy(staleWithinWindow);
