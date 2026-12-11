/**
 * 视图变更通知的每进程一路:本进程所有 `GET /view-stream` 连接登记到同一个 hub。
 *
 * - 被订阅着的视图名去重,每拍每个视图名只算一次指纹,变了再分发给订阅它的连接;
 * - 能由外部事件推动的视图(`changes` 给了订阅),事件一到马上重算那一个、立刻分发,不等下一拍;
 * - 保活注释也由 hub 统一定时写,连接自己不留定时器;没有任何连接时 hub 不留定时器、不留事件订阅。
 */
import type { ServiceContext } from "./service.ts";
import { viewChanges, viewStamp } from "./views.ts";

export interface HubSource {
  /** 视图此刻的指纹(廉价、同步);推不了是 null */
  stamp(id: string): string | null;
  /** 可选:订阅这一份的变更事件,一到就调 poke;返回退订。不支持就返回 null */
  changes?(id: string, poke: () => void): (() => void) | null;
}

export interface HubClient {
  send(id: string, stamp: string | null): void;
  ping(): void;
}

export interface HubMember {
  /** 加入时各视图的指纹 */
  initial: Record<string, string | null>;
  leave(): void;
}

export interface ViewStreamHub {
  join(ids: readonly string[], client: HubClient): HubMember;
  /** 某一份可能变了:马上重算并分发 */
  poke(id: string): void;
  /** 没有连接、没有定时器(测试用) */
  hubIdle(): boolean;
}

export const HUB_CHECK_MS = 1_000;
export const HUB_PING_MS = 25_000;

interface Entry { stamp: string | null; clients: Set<HubClient>; off: (() => void) | null }

export function createViewStreamHub(src: HubSource, opts: { checkMs?: number; pingMs?: number } = {}): ViewStreamHub {
  const entries = new Map<string, Entry>();
  let check: ReturnType<typeof setInterval> | null = null;
  let ping: ReturnType<typeof setInterval> | null = null;
  const safe = (fn: () => void) => { try { fn(); } catch { /* 一条连接出错不影响别的 */ } };
  const stampOf = (id: string): string | null => { try { return src.stamp(id); } catch { return null; } };

  const refresh = (id: string) => {
    const e = entries.get(id);
    if (!e) return;
    const s = stampOf(id);
    if (s === e.stamp) return;
    e.stamp = s;
    for (const c of [...e.clients]) safe(() => c.send(id, s));
  };
  const tick = () => { for (const id of [...entries.keys()]) refresh(id); };
  const pingAll = () => {
    const all = new Set<HubClient>();
    for (const e of entries.values()) for (const c of e.clients) all.add(c);
    for (const c of all) safe(() => c.ping());
  };
  const arm = () => {
    if (!check) { check = setInterval(tick, opts.checkMs ?? HUB_CHECK_MS); check.unref?.(); }
    if (!ping) { ping = setInterval(pingAll, opts.pingMs ?? HUB_PING_MS); ping.unref?.(); }
  };
  const disarm = () => {
    if (entries.size) return;
    if (check) { clearInterval(check); check = null; }
    if (ping) { clearInterval(ping); ping = null; }
  };

  return {
    join(ids, client) {
      const initial: Record<string, string | null> = {};
      for (const id of new Set(ids)) {
        let e = entries.get(id);
        if (e) refresh(id);
        else {
          e = { stamp: stampOf(id), clients: new Set(), off: null };
          entries.set(id, e);
          try { e.off = src.changes?.(id, () => refresh(id)) ?? null; } catch { e.off = null; }
        }
        initial[id] = e.stamp;
      }
      // 先算好指纹再登记:加入这一刻不给自己发
      for (const id of Object.keys(initial)) entries.get(id)!.clients.add(client);
      arm();
      let left = false;
      return {
        initial,
        leave() {
          if (left) return;
          left = true;
          for (const id of Object.keys(initial)) {
            const e = entries.get(id);
            if (!e) continue;
            e.clients.delete(client);
            if (!e.clients.size) { entries.delete(id); safe(() => e.off?.()); }
          }
          disarm();
        },
      };
    },
    poke: refresh,
    hubIdle: () => entries.size === 0 && check === null && ping === null,
  };
}

const hubs = new WeakMap<ServiceContext, ViewStreamHub>();
/** 本进程这个服务上下文的 hub(同一个上下文同一个) */
export function viewStreamHub(ctx: ServiceContext): ViewStreamHub {
  let hub = hubs.get(ctx);
  if (!hub) {
    hub = createViewStreamHub({ stamp: (id) => viewStamp(ctx, id), changes: (id, poke) => viewChanges(ctx, id, poke) });
    hubs.set(ctx, hub);
  }
  return hub;
}
