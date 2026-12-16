/**
 * 盯盘看板的存取适配层：模版、封盘都以服务端为准，本机浏览器只留一份缓存。
 *
 * - 模版：视图 shortline_watch_layouts。GET 读全部；POST {action:"save"|"copy_builtin"|"delete"|"set_default"|"reset"} 改，
 *   每次都返回改完的整份清单。改已有模版要带 version，对不上（别处改过）服务端拒绝，错误码 conflict。
 * - 封盘：视图 shortline_watch_lock。GET 读配置、此刻的判定和记录；POST {action:"config"|"lock"|"unlock"} 改。封不封只听服务端的 state。
 * - 本机缓存（localStorage）：页面一打开先用缓存画出来，服务端的回来后盖上去；服务端取不到时照缓存显示并写明。
 *   切服务端之前存在本机的模版和封盘配置，第一次连上服务端时迁上去（迁完记一个标记，不重复迁）。
 *
 * 带状态的那一层在 stores.ts：它只认这里的 LayoutsRemote / LockRemote 两个接口，测试时换成假的。
 */
import type { LayoutsView, LockConfig, LockView } from "../watchTypes.ts";

export type StoreKind = "local" | "server";
export const WATCH_STORE_KIND: Record<"templates" | "lockdown", StoreKind> = { templates: "server", lockdown: "server" };
export const LOCAL_KEYS = {
  /** 模版的本机缓存（切服务端之前这里就是模版本身） */
  templates: "Askill-watch-templates",
  /** 本机模版迁到服务端了没有 */
  templatesMigrated: "Askill-watch-templates-migrated",
  /** 内置默认模版的联动选中（内置模版只读，选中只记在本机） */
  builtinLinks: "Askill-watch-builtin-links",
  /** 切服务端之前的封盘配置（只在迁移时读） */
  lockdown: "Askill-watch-lockdown",
  lockdownMigrated: "Askill-watch-lockdown-migrated",
  /** 上一次从服务端取到的封盘读数 */
  lockCache: "Askill-watch-lock-cache",
} as const;
export const SERVER_PATHS = { templates: "/view/shortline_watch_layouts", lockdown: "/view/shortline_watch_lock" } as const;

export interface KeyValue { getItem(key: string): string | null; setItem(key: string, value: string): void }
export type Call = (path: string, init?: { method?: string; body?: string }) => Promise<unknown>;

export const browserStorage = (): KeyValue | null => {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
};

export function readJson(storage: KeyValue | null, key: string): unknown {
  try {
    const raw = storage?.getItem(key);
    return raw ? JSON.parse(raw) as unknown : null;
  } catch { return null; }
}
export function writeJson(storage: KeyValue | null, key: string, doc: unknown): void {
  try { storage?.setItem(key, JSON.stringify(doc)); } catch { /* 存不了：这次打开期间照常用，关掉页面后不记得 */ }
}
export const readFlag = (storage: KeyValue | null, key: string): boolean => { try { return storage?.getItem(key) === "1"; } catch { return false; } };
export const writeFlag = (storage: KeyValue | null, key: string): void => { try { storage?.setItem(key, "1"); } catch { /* 同上 */ } };

/** 一份本机 JSON 文档（缓存用） */
export interface LocalDoc { peek(): unknown; save(doc: unknown): void }
export function localDocStore(key: string, storage: KeyValue | null = browserStorage()): LocalDoc {
  return { peek: () => readJson(storage, key), save: doc => writeJson(storage, key, doc) };
}

// ---------------------------------------------------------------- 服务端

export type LayoutsAction =
  | { action: "save"; id?: string; name: string; doc: unknown; version?: number }
  | { action: "copy_builtin"; name?: string }
  | { action: "rename"; id: string; name: string; version: number }
  | { action: "delete"; id: string; version?: number }
  | { action: "set_default"; id: string }
  | { action: "reset" };
export interface LayoutsRemote {
  list(): Promise<LayoutsView>;
  act(body: LayoutsAction): Promise<LayoutsView>;
}
export type LockAction =
  | { action: "config"; config: LockConfig }
  | { action: "lock"; minutes: number; reason?: string }
  | { action: "lock"; until: "close"; reason?: string }
  | { action: "unlock"; confirm: string; reason: string };
export interface LockRemote {
  read(): Promise<LockView>;
  act(body: LockAction): Promise<LockView>;
}

const post = (call: Call, path: string, body: unknown) => call(path, { method: "POST", body: JSON.stringify(body) });
export const layoutsRemote = (call: Call): LayoutsRemote => ({
  list: () => call(SERVER_PATHS.templates) as Promise<LayoutsView>,
  act: body => post(call, SERVER_PATHS.templates, body) as Promise<LayoutsView>,
});
export const lockRemote = (call: Call): LockRemote => ({
  read: () => call(SERVER_PATHS.lockdown) as Promise<LockView>,
  act: body => post(call, SERVER_PATHS.lockdown, body) as Promise<LockView>,
});

/** 服务端说「别处改过」（版本对不上） */
export const isConflict = (e: unknown): boolean => Boolean(e && typeof e === "object" && (e as { code?: unknown }).code === "conflict");
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e)) || "原因不明";
