/**
 * 按字节封顶的 LRU 缓存 + 不卡事件循环的 gzip 读取,给盯盘回放(watch_replay.ts)和分钟池(replay_minute_pool.ts)用。
 *
 * 为什么:回放一天的帧文件解开有十几 MB,原来用 gunzipSync + readFileSync 同步读,解压那几百毫秒里
 * 整个 API 进程收不下别的请求;缓存只按条数封顶(3 天、10 天),几个大文件就能占掉上百 MB。
 * 现在解压交给 libuv 线程池(zlib.gunzip 异步版),缓存按估算的字节数封顶,超了从最久没用的那份丢。
 * 文件按修改时间认:改过(盯盘每分钟追加一帧)就重读。
 */
import fs from "node:fs";
import { promisify } from "node:util";
import zlib from "node:zlib";

const gunzip = promisify(zlib.gunzip);

export class ByteLru<V> {
  readonly #map = new Map<string, { stamp: number; bytes: number; value: V }>();
  #bytes = 0;
  readonly maxBytes: number;
  readonly maxEntries: number;
  constructor(maxBytes: number, maxEntries: number) { this.maxBytes = maxBytes; this.maxEntries = maxEntries; }

  get(key: string, stamp: number): V | undefined {
    const hit = this.#map.get(key);
    if (!hit) return undefined;
    if (hit.stamp !== stamp) { this.delete(key); return undefined; }
    // 用过的挪到最后(最近用过)
    this.#map.delete(key);
    this.#map.set(key, hit);
    return hit.value;
  }

  /** 放一份。单份超过上限也留着(否则每次请求都要重读),只是把别的都挤掉 */
  set(key: string, stamp: number, value: V, bytes: number): void {
    this.delete(key);
    this.#map.set(key, { stamp, bytes, value });
    this.#bytes += bytes;
    for (const [k] of this.#map) {
      if (this.#map.size <= 1 || (this.#bytes <= this.maxBytes && this.#map.size <= this.maxEntries)) break;
      this.delete(k);
    }
  }

  /** 原地改一份(追加一帧之后):换上新的修改时间和字节数,不重读文件 */
  update(key: string, stamp: number, bytes: number): void {
    const hit = this.#map.get(key);
    if (!hit) return;
    this.#bytes += bytes - hit.bytes;
    hit.stamp = stamp;
    hit.bytes = bytes;
  }

  peek(key: string): { stamp: number; value: V } | undefined {
    const hit = this.#map.get(key);
    return hit ? { stamp: hit.stamp, value: hit.value } : undefined;
  }

  delete(key: string): void {
    const hit = this.#map.get(key);
    if (!hit) return;
    this.#bytes -= hit.bytes;
    this.#map.delete(key);
  }

  clear(): void { this.#map.clear(); this.#bytes = 0; }
  get bytes(): number { return this.#bytes; }
  get size(): number { return this.#map.size; }
}

/** 读一个文件的文本:.gz 结尾的在线程池里解压,不占主线程 */
export async function readTextAsync(file: string): Promise<string> {
  const buf = await fs.promises.readFile(file);
  return (file.endsWith(".gz") ? await gunzip(buf) : buf).toString("utf8");
}

/** 让出一下事件循环(长循环里每处理一批调一次,别的请求能插进来) */
export const yieldLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * 同一个键同时只读一份:几个请求同时要同一天的帧,只解压一次,大家等同一个结果。
 */
export class Inflight<V> {
  readonly #map = new Map<string, Promise<V>>();
  run(key: string, fn: () => Promise<V>): Promise<V> {
    const hit = this.#map.get(key);
    if (hit) return hit;
    const p = fn().finally(() => { if (this.#map.get(key) === p) this.#map.delete(key); });
    this.#map.set(key, p);
    return p;
  }
  clear(): void { this.#map.clear(); }
}
