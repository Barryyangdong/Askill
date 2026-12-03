/**
 * 盯盘看板的存取适配层：模版、封盘各是一份 JSON 文档，读写都走 DocStore。
 * 现在都存本机浏览器（localStorage）。后端接口就绪后切到服务端的做法：
 *   1. 把下面 WATCH_STORE_KIND 里对应那一项从 "local" 改成 "server"；
 *   2. 核对 SERVER_PATHS 里的地址和后端文档（docs/handoff/worklog/benchmark-batch3-backend-done.md）一致；
 *      约定：GET 返回 { doc: <文档或 null> }（也认直接返回文档），PUT 的请求体是 { doc }。
 * 切过去以后本机那份留作缓存：页面先用本机的画出来，服务端的回来后盖上去；服务端没存过时把本机的传上去。
 * 调用方（stores.ts）不用改。
 */
export type StoreKind = "local" | "server";
export interface DocStore {
  kind: StoreKind;
  /** 立刻能拿到的那一份（本机缓存）；没有返回 null */
  peek(): unknown;
  /** 权威的那一份：本机 = 同 peek；服务端 = 去取，取不到抛错 */
  load(): Promise<unknown>;
  save(doc: unknown): Promise<void>;
}

export const WATCH_STORE_KIND: Record<"templates" | "lockdown", StoreKind> = { templates: "local", lockdown: "local" };
export const LOCAL_KEYS = { templates: "Askill-watch-templates", lockdown: "Askill-watch-lockdown" } as const;
export const SERVER_PATHS = { templates: "/view/shortline_watch_templates", lockdown: "/view/shortline_watch_lockdown" } as const;

export interface KeyValue { getItem(key: string): string | null; setItem(key: string, value: string): void }
type Call = (path: string, init?: { method?: string; body?: string }) => Promise<unknown>;

const browserStorage = (): KeyValue | null => {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
};

function readJson(storage: KeyValue | null, key: string): unknown {
  try {
    const raw = storage?.getItem(key);
    return raw ? JSON.parse(raw) as unknown : null;
  } catch { return null; }
}
function writeJson(storage: KeyValue | null, key: string, doc: unknown): void {
  try { storage?.setItem(key, JSON.stringify(doc)); } catch { /* 存不了：这次打开期间照常用，关掉页面后不记得 */ }
}

export function localDocStore(key: string, storage: KeyValue | null = browserStorage()): DocStore {
  return {
    kind: "local",
    peek: () => readJson(storage, key),
    load: async () => readJson(storage, key),
    save: async doc => writeJson(storage, key, doc),
  };
}

/** 服务端的那一份；本机留一份缓存（peek 用），存的时候两边都写 */
export function serverDocStore(path: string, cacheKey: string, call: Call, storage: KeyValue | null = browserStorage()): DocStore {
  return {
    kind: "server",
    peek: () => readJson(storage, cacheKey),
    load: async () => {
      const got = await call(path);
      const doc = got && typeof got === "object" && "doc" in got ? (got as { doc: unknown }).doc : got;
      if (doc != null) writeJson(storage, cacheKey, doc);
      return doc ?? null;
    },
    save: async doc => {
      writeJson(storage, cacheKey, doc);
      await call(path, { method: "PUT", body: JSON.stringify({ doc }) });
    },
  };
}

export function watchDocStore(which: "templates" | "lockdown", call: Call, storage: KeyValue | null = browserStorage()): DocStore {
  return WATCH_STORE_KIND[which] === "server"
    ? serverDocStore(SERVER_PATHS[which], LOCAL_KEYS[which], call, storage)
    : localDocStore(LOCAL_KEYS[which], storage);
}
