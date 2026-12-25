// 回测等了多久、跑了多久：模式回测和战法回测两处进度共用同一个计时和同一种写法。
import { useEffect, useState } from "react";

/** 从 from（毫秒时刻）到现在过了几秒，每秒更新；没有起点是 null */
export function useElapsed(from: number | undefined): number | null {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (from === undefined) return;
    tick(Date.now());
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [from]);
  return from === undefined || !Number.isFinite(from) ? null : Math.max(0, Math.floor((now - from) / 1000));
}

/** 00:07、12:05；超过一小时写成「1 小时 02 分」，不写成一长串分钟数 */
export function clock(seconds: number): string {
  const two = (n: number) => String(n).padStart(2, "0");
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)} 小时 ${two(Math.floor(seconds % 3600 / 60))} 分`;
  return `${two(Math.floor(seconds / 60))}:${two(seconds % 60)}`;
}
