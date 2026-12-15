import { useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

/**
 * 轮流挂载：一屏几十块面板时，每帧只挂约 10ms 能挂完的几块，其余先画占位。
 * 一次全挂是一整个几百毫秒的提交、中间点什么都没反应；排开后每帧一小块，界面一直能响应，面板一块块出来。
 * 挂上以后不再卸载。服务端渲染（测试）里直接挂。
 */
const queue: Array<() => void> = [];
let pumping = false;
const BUDGET_MS = 10;

function pump() {
  pumping = true;
  let ran = false;
  const step = () => {
    if (ran) return;
    ran = true;
    // 每块同步提交（flushSync）才量得出花了多久；一帧里挂到约 10ms 就停，下一帧接着挂
    const start = performance.now();
    do { const job = queue.shift(); if (job) flushSync(job); } while (queue.length && performance.now() - start < BUDGET_MS);
    if (queue.length) pump(); else pumping = false;
  };
  // 页面在后台时 requestAnimationFrame 不跑：定时器兜底
  requestAnimationFrame(step);
  setTimeout(step, 100);
}

/** 排进同一条队（一帧挂约 10ms 能挂完的几块）；返回取消函数。懒挂载的块有现成数据时也走这里 */
export function enqueueMount(job: () => void): () => void {
  let alive = true;
  queue.push(() => { if (alive) job(); });
  if (!pumping) pump();
  return () => { alive = false; };
}

export function MountInTurn({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  const [on, setOn] = useState(() => typeof window === "undefined");
  useEffect(() => {
    if (on) return;
    return enqueueMount(() => setOn(true));
  }, [on]);
  return <>{on ? children : fallback}</>;
}
