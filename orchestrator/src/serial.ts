/**
 * 同一进程里按键排队执行的异步段:同一个键的 `fn` 一个接一个跑,前一个结束(成功或失败)才开始下一个。
 * 用在「读了再写、中间有 await」又不能被同进程另一个请求插进来的地方;跨进程互斥仍靠存储自己的事务。
 */
const tails = new Map<string, Promise<unknown>>();

export async function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  const run = prev.then(() => fn());
  const tail = run.then(() => undefined, () => undefined);
  tails.set(key, tail);
  try {
    return await run;
  } finally {
    if (tails.get(key) === tail) tails.delete(key);
  }
}
