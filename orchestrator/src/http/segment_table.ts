/**
 * 声明式的「按方法 + 路径段」路由表:插件挂在某个前缀下的接口用它声明(见 Plugin.apiMounts)。
 *
 * 和 Hono 路由的区别:这里不碰 HTTP,只拿方法、去掉前缀后的路径段和读请求体的函数,返回值由调用方写成响应 ——
 * 所以同一张表既能挂到本机 API 上,也能在单测里直接调用。
 *
 * 路径写法(相对前缀,段之间用 `/`):
 * - `""`:没有更多段;`"a/:id"`:字面段 + 参数段(参数取**未解码**的原段);
 * - `":date?"`:最后一段可有可无;`"*"`:剩下任意多段(含零段),只能写在最后。
 * 方法写 `"*"` 表示任意方法(包括 HEAD、PUT 这类不参与本机 API 路由的方法)。
 * 按声明顺序匹配,第一条命中的处理;处理函数返回 `PASS` 表示不接,继续往下找。
 */
export const PASS: unique symbol = Symbol("segment-table-pass");
export const NO_ROUTE: unique symbol = Symbol("segment-table-no-route");

export interface SegmentRequest {
  method: string;
  /** 去掉前缀后的路径段(未解码) */
  parts: string[];
  /** 路径里 `:name` 对应的段 */
  params: Record<string, string>;
  /** 读 JSON 请求体;maxBytes 缺省由挂载方决定 */
  body: (maxBytes?: number) => Promise<Record<string, unknown>>;
}

export interface SegmentRoute<C> {
  method: "*" | string | readonly string[];
  path: string;
  handle: (req: SegmentRequest, ctx: C) => unknown;
}

interface Compiled<C> { methods: readonly string[] | null; segs: string[]; rest: boolean; optionalLast: boolean; handle: SegmentRoute<C>["handle"] }

function compile<C>(r: SegmentRoute<C>): Compiled<C> {
  const segs = r.path === "" ? [] : r.path.split("/");
  const rest = segs[segs.length - 1] === "*";
  if (rest) segs.pop();
  if (segs.includes("*")) throw new Error(`路由 ${r.path}:* 只能写在最后`);
  const last = segs[segs.length - 1];
  const optionalLast = !!last && last.startsWith(":") && last.endsWith("?");
  if (optionalLast) segs[segs.length - 1] = last.slice(0, -1);
  if (segs.slice(0, -1).some((s) => s.endsWith("?"))) throw new Error(`路由 ${r.path}:只有最后一段可以是可选参数`);
  const methods = r.method === "*" ? null : typeof r.method === "string" ? [r.method] : r.method;
  return { methods, segs, rest, optionalLast, handle: r.handle };
}

function match<C>(r: Compiled<C>, method: string, parts: string[]): Record<string, string> | null {
  if (r.methods && !r.methods.includes(method)) return null;
  const min = r.optionalLast ? r.segs.length - 1 : r.segs.length;
  if (parts.length < min || (!r.rest && parts.length > r.segs.length)) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < r.segs.length; i++) {
    const seg = r.segs[i]!, part = parts[i];
    if (part === undefined) continue; // 只可能是可选的最后一段
    if (seg.startsWith(":")) params[seg.slice(1)] = part;
    else if (seg !== part) return null;
  }
  return params;
}

/** 把一张路由表编译成分发函数:没有任何一条接(全都不匹配或都返回 PASS)时返回 NO_ROUTE */
export function segmentTable<C>(routes: readonly SegmentRoute<C>[]): (req: Omit<SegmentRequest, "params">, ctx: C) => Promise<unknown> {
  const compiled = routes.map(compile);
  return async (req, ctx) => {
    for (const r of compiled) {
      const params = match(r, req.method, req.parts);
      if (!params) continue;
      const out = await r.handle({ ...req, params }, ctx);
      if (out !== PASS) return out;
    }
    return NO_ROUTE;
  };
}
