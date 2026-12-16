/**
 * 垂类注册的**界面视图**:一个名字 → 一个只读的整理函数(读台账、按需取数、整理成一屏)。
 *
 * 和 `/page/<名字>` 的区别:page 查询是一组固定的取数块,参数只有一个主体;
 * 视图可以按台账里的内容扇出取数(比如"台账里每个主体各取一次")。
 * Core 只按名字找到它、把查询串原样交过去、转发取消信号 —— 不知道视图里取了什么。
 *
 * 视图可以另带一个**写动作** `act`(走 `POST /view/<名字>`,请求体原样交过去):
 * 用于这一屏自己的整理动作(比如把旧格式的台账记录转成新格式,先备份)。
 * 🔴 读(run)永远不写盘;要写就走 act —— 写操作与台账写入同一套防护(只认 POST + JSON + Bearer)。
 */
import { withFallbackNotes } from "./fallback_notes.ts";
import { ServiceError, type ServiceContext } from "./service.ts";
import { snapshots } from "./snapshots.ts";

export interface ViewDef {
  id: string;
  label: string;
  maxActionBytes?: number;
  run(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal): Promise<unknown>;
  act?(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  /**
   * 可选:这一屏的内容「变没变」的廉价指纹(读个文件的修改时间之类,不能取数、不能算)。
   * 有它的视图可以经 `GET /view-stream?ids=…` 让页面在内容变了的那一刻收到通知、再来取,不必一直轮询;
   * 返回 null = 此刻推不了(页面照常轮询)。
   */
  stamp?(ctx: ServiceContext): string | null;
  /**
   * 可选:带参数的那一份(订阅名写成 `视图名:参数`,比如某一个代码)的廉价指纹,规矩同 stamp。
   * 没有它的视图照样能按 `视图名:参数` 订阅,只是指纹一直是 null(页面照常轮询)。
   */
  stampFor?(ctx: ServiceContext, arg: string): string | null;
  /**
   * 可选:有页面订阅了 `视图名:参数` 时调一次(比如让后台开始盯着这一份),返回订阅断开时调的收尾。
   * 同一份被几个页面订阅就调几次,各自收尾。
   */
  watch?(ctx: ServiceContext, arg: string): () => void;
  /**
   * 可选:这一屏的指纹跟着一份共用快照(snapshots.ts)。变更通知由快照的变更事件推动、不等下一拍;
   * 没写 stamp 时指纹就是这份快照的指纹。
   */
  snapshot?: { scope(ctx: ServiceContext): string; name: string };
  /**
   * 可选:内容完全由指纹决定时的现成结果。`GET /view/<名字>` 拿它的指纹当 ETag,
   * 请求带的 If-None-Match 一致就回 304、不跑 run;返回 null = 此刻没有现成的,照常 run(不带 ETag)。
   * 🔴 只给不含个人数据的公共内容用。
   */
  prepared?(ctx: ServiceContext, query: Record<string, string>): Promise<{ etag: string; body: unknown } | null>;
}

const views = new Map<string, ViewDef>();

export function viewActionBodyLimit(id: string): number | undefined {
  return views.get(id)?.maxActionBytes;
}

export function registerView(def: ViewDef): void {
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(def.id)) throw new Error(`视图名不合法:${def.id}`);
  const prev = views.get(def.id);
  // 同一个定义重复登记(模块被多处导入)无害;两个不同的定义抢一个名字是写错了
  if (prev && prev !== def) throw new Error(`视图重复注册:${def.id}`);
  views.set(def.id, def);
}

export function listViews(): { id: string; label: string }[] {
  return [...views.values()].map((v) => ({ id: v.id, label: v.label }));
}

export async function runView(ctx: ServiceContext, id: string, query: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  const v = views.get(id);
  if (!v) throw new ServiceError("not_found", `没有这个视图:${id}`);
  // 这一屏用了候补来源的说明挂在结果上(fallback_notes),页面在更新时间那里写明
  return withFallbackNotes(() => v.run(ctx, query, signal));
}

export async function runViewAction(ctx: ServiceContext, id: string, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  const v = views.get(id);
  if (!v) throw new ServiceError("not_found", `没有这个视图:${id}`);
  if (!v.act) throw new ServiceError("bad_request", `视图「${v.label}」没有写动作`);
  return v.act(ctx, body, signal);
}

const STREAM_ARG = /^[0-9A-Za-z._-]{1,24}$/;
/** 订阅名拆成视图名和参数:`视图名` 或 `视图名:参数` */
function streamId(id: string): { view: ViewDef | undefined; arg: string | null } {
  const at = id.indexOf(":");
  if (at < 0) return { view: views.get(id), arg: null };
  const arg = id.slice(at + 1);
  return { view: STREAM_ARG.test(arg) ? views.get(id.slice(0, at)) : undefined, arg };
}

/** 能订阅变更通知的:有 stamp 的视图;`视图名:参数` 只要视图登记过(推不推得了看指纹是不是 null) */
export function viewStreamable(id: string): boolean {
  const { view, arg } = streamId(id);
  return arg === null ? typeof view?.stamp === "function" || view?.snapshot !== undefined : view !== undefined;
}

/** 视图此刻的内容指纹(没有、出错都是 null) */
export function viewStamp(ctx: ServiceContext, id: string): string | null {
  const { view, arg } = streamId(id);
  try {
    if (arg !== null) return view?.stampFor?.(ctx, arg) ?? null;
    if (view?.stamp) return view.stamp(ctx) ?? null;
    if (!view?.snapshot) return null;
    const snap = snapshots(view.snapshot.scope(ctx));
    snap.track(view.snapshot.name);
    return snap.stamp(view.snapshot.name);
  } catch { return null; }
}

/** 指纹跟着快照的视图:订阅快照的变更事件,这一份变了就调 fn;不跟快照的返回 null */
export function viewChanges(ctx: ServiceContext, id: string, fn: () => void): (() => void) | null {
  const { view, arg } = streamId(id);
  if (arg !== null || !view?.snapshot) return null;
  const { name } = view.snapshot;
  const snap = snapshots(view.snapshot.scope(ctx));
  snap.track(name);
  return snap.onChange((n) => { if (n === name) fn(); });
}

/** 视图的现成结果(见 ViewDef.prepared);没有就是 null */
export async function viewPrepared(ctx: ServiceContext, id: string, query: Record<string, string>): Promise<{ etag: string; body: unknown } | null> {
  const v = views.get(id);
  if (!v) throw new ServiceError("not_found", `没有这个视图:${id}`);
  return v.prepared ? v.prepared(ctx, query) : null;
}

/** 有页面订阅这一份:让视图开始盯着(视图没要求就什么都不做)。返回订阅断开时调的收尾 */
export function viewWatch(ctx: ServiceContext, id: string): () => void {
  const { view, arg } = streamId(id);
  if (arg === null || !view?.watch) return () => {};
  try { return view.watch(ctx, arg); } catch { return () => {}; }
}
