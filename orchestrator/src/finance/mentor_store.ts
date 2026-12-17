/**
 * 人物学习的用户数据，都经统一的用户数据接口（`user_store.ts`）存取。
 *
 * 文档（编号按人物分层，磁盘路径与以前一致）：
 * - 人物包 `mentor-profiles/<id>.json`、学习记录 `mentor-study/<id>.json`、钉住的观察 `mentor-viewpoints/observations.json`
 * - 资料索引 `mentor-materials/<人物>/index.json`、手记 `mentor-journal/<人物>/<日期>.json`、看票 `mentor-stock/<人物>/<代码>.json`、聊天 `mentor-chat/<人物>/talk.json`、
 *   观点 `mentor-viewpoints/<人物>/<日期>.json`、深入研判 `mentor-synthesis/<人物>/<日期>/<依据>.json`、
 *   规则草稿 `mentor-playbooks/<人物>/revisions.json`
 *
 * 文件：资料原文 `mentor-materials/<人物>/<id>.json`（与资料索引同目录，只按编号直接取，不列举）。
 */
import type { ServiceContext } from "../service.ts";
import { declareDocKind,userStore,UserStoreError } from "../user_store.ts";

type Ctx = Pick<ServiceContext, "dataRoot">;

/** 人物包：导入的整包最大 32 MB，存成缩进格式会更大 */
declareDocKind("mentor-profile", { dir: "mentor-profiles", maxBytes: 96 * 1024 * 1024 });
declareDocKind("mentor-study", { dir: "mentor-study" });
/** 编号固定为 observations */
declareDocKind("mentor-view-watch", { dir: "mentor-viewpoints" });
/** 编号 `<人物>/index`；同目录下的资料原文走 files */
declareDocKind("mentor-material-index", { dir: "mentor-materials", maxBytes: 32 * 1024 * 1024 });
/** 编号 `<人物>/<日期>` */
declareDocKind("mentor-journal", { dir: "mentor-journal", maxBytes: 16 * 1024 * 1024 });
/** 看票：编号 `<人物>/<代码>`，每看一次追加一版 */
declareDocKind("mentor-stock", { dir: "mentor-stock", maxBytes: 8 * 1024 * 1024 });
/** 聊两句：编号 `<人物>/talk` */
declareDocKind("mentor-chat", { dir: "mentor-chat" });
/** 编号 `<人物>/<日期>` */
declareDocKind("mentor-viewpoint", { dir: "mentor-viewpoints", maxBytes: 16 * 1024 * 1024 });
/** 编号 `<人物>/<日期>/<依据>` */
declareDocKind("mentor-synthesis", { dir: "mentor-synthesis", maxBytes: 16 * 1024 * 1024 });
/** 编号 `<人物>/revisions` */
declareDocKind("mentor-playbook", { dir: "mentor-playbooks", maxBytes: 16 * 1024 * 1024 });

/** 与以前写盘的格式一致：两格缩进，末尾换行 */
export const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** 读一份 JSON 文档；没有是 null，内容坏了抛出 */
export async function readJsonDoc<T>(ctx: Ctx, kind: string, id: string): Promise<T | null> {
  const doc = await userStore(ctx.dataRoot).docs.get(kind, id);
  return doc === null ? null : (JSON.parse(doc.body) as T);
}
/** 读一份 JSON 文档；没有、读不出都是 null */
export async function readJsonDocIfOk<T>(ctx: Ctx, kind: string, id: string): Promise<T | null> {
  try { return await readJsonDoc<T>(ctx, kind, id); } catch { return null; }
}
const parse = <T>(body: string | null, lenient: boolean): T | null => {
  if (body === null) return null;
  if (!lenient) return JSON.parse(body) as T;
  try { return JSON.parse(body) as T; } catch { return null; }
};

/**
 * 原子的读 → 改 → 写一份 JSON 文档。`fn` 同步，拿到现有内容（没有是 null；读不出时抛出，`lenient` 时当成 null），
 * 返回 `value`（要写的新内容；不给 = 不改）和要带出去的 `result`。`fn` 抛错就不写。
 */
export function updateJsonDoc<T, R>(ctx: Ctx, kind: string, id: string, fn: (cur: T | null) => { value?: T; result: R }, opts: { lenient?: boolean } = {}): Promise<R> {
  return userStore(ctx.dataRoot).docs.update(kind, id, (cur) => {
    const { value, result } = fn(parse<T>(cur, opts.lenient === true));
    return { result, ...(value !== undefined ? { body: jsonText(value) } : {}) };
  });
}

/**
 * 改写前要先做异步准备的读 → 改 → 写：按读到的版本算出新内容，版本对得上才写；
 * 其间被别处改过就按新内容重算（最多几次，仍对不上抛 conflict）。`fn` 可能被调用多次，副作用要可重复。
 */
export async function reviseJsonDoc<T, R>(ctx: Ctx, kind: string, id: string, fn: (cur: T | null) => Promise<{ value?: T; result: R }>, opts: { lenient?: boolean } = {}): Promise<R> {
  const docs = userStore(ctx.dataRoot).docs;
  for (let attempt = 0; ; attempt++) {
    const doc = await docs.get(kind, id);
    const { value, result } = await fn(parse<T>(doc?.body ?? null, opts.lenient === true));
    if (value === undefined) return result;
    try {
      await docs.put(kind, id, jsonText(value), { ifVersion: doc?.version ?? 0 });
      return result;
    } catch (e) {
      if (!(e instanceof UserStoreError && e.code === "conflict") || attempt >= 4) throw e;
    }
  }
}
