/**
 * 日期格式器缓存。`new Intl.DateTimeFormat(...)` 每建一个都要在 V8 之外(ICU)申请一块原生内存,
 * 垃圾回收收走包装对象以后,这块内存常常还不回给系统。热路径上逐条建 —— 比如一轮给五千多条记录各算一次时刻 ——
 * 一轮就是几百 MB 的原生内存碎片(2026-12-10 实测:JS 堆 50MB,进程 590MB)。
 * 同样的语言和选项只建一次,之后一直复用(格式器本身不带状态,复用是安全的)。
 */
const cache = new Map<string, Intl.DateTimeFormat>();

export function dateFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, options);
    cache.set(key, f);
  }
  return f;
}
