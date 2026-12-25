/**
 * 会话类文档(对话上文、引导式任务的进度)同时留着的份数有上限:新开一个之前,清掉空闲超时的,满了就淘汰最旧的空闲那份。
 * 正被占着(正在回答)的一律不动。一次列出、一次问齐谁占着、一次删掉,不按会话数逐个往返。
 */
import { coordination } from "./coordination.ts";
import { userStore } from "./user_store.ts";

export interface SlotPolicy {
  kind: string;
  /** 这次要用的编号:不算进去,也不会被清 */
  self: string;
  idleMs: number;
  max: number;
  /** 一个编号对应的占位名 */
  busyName: (id: string) => string;
}

/** 腾出能放下 `self` 的位置;全都占着腾不出来返回 false(这时已超时的照样清掉了) */
export async function makeSessionRoom(dataRoot: string, p: SlotPolicy): Promise<boolean> {
  const docs = userStore(dataRoot).docs;
  const now = Date.now();
  const others = (await docs.list(p.kind)).filter((d) => d.id !== p.self);
  const stale = (d: { updatedAt: number }) => now - d.updatedAt > p.idleMs;
  if (others.length < p.max && !others.some(stale)) return true;
  const held = await coordination(dataRoot).heldAmong(others.map((d) => p.busyName(d.id)));
  const free = (d: { id: string }) => !held.has(p.busyName(d.id));
  const doomed = others.filter((d) => stale(d) && free(d));
  const kept = others.filter((d) => !doomed.includes(d));
  const over = kept.length - p.max + 1;
  const evicted = over > 0 ? kept.filter(free).sort((a, b) => a.updatedAt - b.updatedAt).slice(0, over) : [];
  await docs.removeMany(p.kind, [...doomed, ...evicted].map((d) => d.id));
  return kept.length - evicted.length < p.max;
}
