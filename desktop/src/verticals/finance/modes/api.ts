/**
 * 模式页的取数：四个读取视图（首屏、今天、战绩、规矩）和「定我的模式」的三个动作；打法目录是前端静态资源，按需取。
 * 全部走本机接口 /view/…；内置模式和我的模式都看得到每一天，没有锁定的日子。
 * 我的模式的数据（模拟账户的金额、逐笔）放在 `own` 前缀下：不进 AI 上下文，写入后按前缀失效。
 */
import { callBackend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import type { HomeView, ModeCatalog, RecordView, RulesView, SaveResult, TodayView, TradeTuple, WizardInput, WizardLoad } from "./types";
import type { Pick } from "./estimate";

const view = (id: string, query?: Record<string, string | undefined>): string => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v) q.set(k, v);
  return "/view/" + id + (q.size ? "?" + q : "");
};
const post = <T>(body: Record<string, unknown>) => callBackend<T>("/view/my_modes", { method: "POST", body: JSON.stringify(body) });

export const modesApi = {
  home: (signal?: AbortSignal) => callBackend<HomeView>(view("modes_home"), { signal }),
  today: (id: string, date: string | null, signal?: AbortSignal) => callBackend<TodayView>(view("mode_today", { id, date: date ?? undefined }), { signal }),
  record: (id: string, page: number, signal?: AbortSignal) => callBackend<RecordView>(view("mode_record", { id, page: page > 1 ? String(page) : undefined }), { signal }),
  rules: (id: string, signal?: AbortSignal) => callBackend<RulesView>(view("mode_rules", { id }), { signal }),
  wizardLoad: (id: string | null) => post<WizardLoad>({ action: "wizard_load", ...(id ? { id } : {}) }),
  wizardSave: (input: WizardInput, edit: { id: string; base_version: number } | null) => post<SaveResult>({ action: "wizard_save", ...input, ...(edit ?? {}) }),
  adopt: (id: string) => post<SaveResult>({ action: "adopt", id }),
};

const MIN = 60_000;
/** 全部模式查询的前缀：存了、改了模式以后整组失效 */
export const MODES_KEY = queryKeys.own.any("modes");
export const modesHomeQuery = () => ({
  queryKey: queryKeys.own.any("modes", "home"),
  queryFn: ({ signal }: { signal: AbortSignal }) => modesApi.home(signal),
  staleTime: MIN,
});
export const modeTodayQuery = (id: string, date: string | null) => ({
  queryKey: queryKeys.own.any("modes", "today", id, date),
  queryFn: ({ signal }: { signal: AbortSignal }) => modesApi.today(id, date, signal),
  staleTime: MIN,
});
export const modeRecordQuery = (id: string, page: number) => ({
  queryKey: queryKeys.own.any("modes", "record", id, page),
  queryFn: ({ signal }: { signal: AbortSignal }) => modesApi.record(id, page, signal),
  staleTime: MIN,
});
export const modeRulesQuery = (id: string) => ({
  queryKey: queryKeys.own.any("modes", "rules", id),
  queryFn: ({ signal }: { signal: AbortSignal }) => modesApi.rules(id, signal),
  staleTime: 5 * MIN,
});

// ---------------------------------------------------------------- 打法目录（静态文件，不打进首屏包）

// 只拿到地址（构建时带内容指纹的静态文件），用到哪个取哪个
const FILES = import.meta.glob<string>("../tactics/catalog/*.json", { query: "?url", import: "default", eager: true });
const urlOf = (name: string): string | null => FILES[`../tactics/catalog/${name}`] ?? null;

export interface PicksFile { schema: number; key: string; snapshot_id: string; picks: Pick[] }
export interface TradesFile { schema: number; id: string; snapshot_id: string; trades: TradeTuple[] }

async function getJson<T>(name: string, reload: boolean): Promise<T> {
  const url = urlOf(name);
  if (!url) throw new Error("打法数据还没准备好，过几天再来看");
  const res = await fetch(url, reload ? { cache: "reload" } : undefined);
  if (!res.ok) throw new Error("打法数据没取到，刷新页面再试");
  return await res.json() as T;
}

let main: Promise<ModeCatalog> | null = null;
const side = new Map<string, Promise<unknown>>();
export function loadCatalog(reload = false): Promise<ModeCatalog> {
  if (!main || reload) {
    side.clear();
    main = getJson<ModeCatalog>("modeCatalog.json", reload);
    main.catch(() => { main = null; });
  }
  return main;
}

/** 按需取一个分文件；和主文件不是同一份快照时整套重取一次，还对不上就报错（不拿两份数据拼着算） */
async function loadSide<T extends { snapshot_id: string }>(name: string): Promise<T> {
  for (const reload of [false, true]) {
    const catalog = await loadCatalog(reload);
    let file = side.get(name) as Promise<T> | undefined;
    if (!file) { file = getJson<T>(name, reload); side.set(name, file); file.catch(() => side.delete(name)); }
    if ((await file).snapshot_id === catalog.panel.snapshot_id) return file;
    side.delete(name);
  }
  throw new Error("打法数据前后对不上，刷新页面再试");
}
export const loadPicks = (file: string) => loadSide<PicksFile>(file);
export const loadTrades = (file: string) => loadSide<TradesFile>(file);

export const catalogQuery = () => ({ queryKey: queryKeys.kb.any("mode-catalog"), queryFn: () => loadCatalog(), staleTime: Infinity });
export const picksQuery = (file: string) => ({ queryKey: queryKeys.kb.any("mode-picks", file), queryFn: () => loadPicks(file), staleTime: Infinity });
export const showcaseTradesQuery = (file: string) => ({ queryKey: queryKeys.kb.any("mode-trades", file), queryFn: () => loadTrades(file), staleTime: Infinity });
