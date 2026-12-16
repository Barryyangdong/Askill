/**
 * 界面查询(BFF):GET /page/:query、POST /page/:query。页面按**名字**要一屏数据,不点名物理端点。
 *
 * 业务上下文(`context`)与信封内容由垂类定义,Core 只给通用形状;垂类自己的细化放在它自己的契约里。
 */
import { z } from "zod";

/** GET /page/:query 的查询串 */
export const PageQueryParams = z.object({
  symbol: z.string().optional(),
  /** "1" = 不用缓存 */
  refresh: z.string().optional(),
  /** 垂类认的看数模式(如盘中看进行时) */
  mode: z.string().optional(),
});
export type PageQueryParams = z.infer<typeof PageQueryParams>;

/** POST /page/:query 的请求体:用户在界面上拨过某个块参数时用(能拨哪些键由垂类的白名单说了算) */
export const PageQueryRequest = z.object({
  symbol: z.string().optional(),
  refresh: z.boolean().optional(),
  /** 块 id → 这一块的参数 */
  blockArgs: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  mode: z.string().optional(),
  /** 看哪一天(YYYY-MM-DD);不给 = 垂类按此刻解析的默认那天。能不能看、看哪些天由垂类的上下文解析决定 */
  day: z.string().optional(),
});
export type PageQueryRequest = z.infer<typeof PageQueryRequest>;

/** 一屏里的一块。status 与 note 要跟数字一起渲染 */
export interface PageBlockResult {
  id: string; title: string; note?: string;
  business_date?: string;
  /** 默认收起(界面的事;数据照常取回) */
  collapsed?: boolean;
  /**
   * 🔴 **跟着信封走,不是"调用没抛异常"就算 ok**。
   *    取数器可以正常退出却在信封里写 `status:"failed"`(如上游改了签名、参数不被接受),
   *    此前这里一律记成 ok ⇒ 一个证据 0 条、带 traceback 的块在界面上显示成正常,
   *    而调用方按 status 做的"缺口保护"永远不会触发 —— **看着在保护,其实一条都匹配不上**。
   *  missing = 取数调用本身失败(抛异常);failed / partial = 取数器跑了但自报没取全。
   */
  status: "ok" | "partial" | "failed" | "missing";
  /** 取不到时说清是什么问题(界面要显示,不能只留空白) */
  error?: string;
  fetched_at?: string; cached?: boolean;
  /**
   * 这一块允许用户改的参数键 + 当前生效值。
   * 🔴 界面**照它渲染选择器**,不自己写死一份可选项 —— 写死的那份迟早与后端对不上,
   *    而对不上的表现是"选了没反应"或"选项里没有真实存在的那个"。
   */
  user_args?: readonly string[];
  applied_args?: Record<string, unknown>;
  envelope?: Record<string, unknown>;
  /**
   * 主源没取到、这一块的数据来自垂类声明的**备用端点**。界面必须显示 `note`(备源的口径),
   * 不能当成主源的数。不带端点 id —— 界面不该认识端点名。
   */
  via_fallback?: { note: string; primary_status: "failed" | "missing"; primary_error?: string };
  /** 备用端点也没取到时的原因(此时 status / error 仍是主源的) */
  fallback_error?: string;
}

export interface PageResult {
  query: string; title: string; intent: string;
  /** 业务日期上下文(这一页在看哪一天、为什么)。不需要解析的页面为 null */
  context: Record<string, unknown> | null;
  blocks: PageBlockResult[];
  /** 整屏最旧的取数时刻。**整页的新鲜度不能好过它最差的那一块** */
  oldest_fetched_at: string | null;
  /**
   * 各块的取数时刻是否跨了不同的天。
   * 🔴 只在每块标"X 分钟前"不够:一屏并排的几块可能差好几天,而用户会把它们当成同一时刻的快照
   *    (Codex 架构评审 arch-r1 §F-1)。
   */
  mixed_ages: boolean;
  /** true = 这一屏用了过期的上一份快照先顶上,本机服务正在后台补新的(页面过几秒再取) */
  stale?: boolean;
  /** 垂类整屏存取的标记:这一份是那一期定稿后存下的,以后不会再变(页面可以长期缓存)。没有 = 不保证 */
  archive_final?: boolean;
  /**
   * 这一屏有块的数据用了候补来源(取数层在信封 extra.fallback_notes 里写明:哪份数据、主来源怎么了、改用了谁)。
   * 页面在「更新时间」那一处写一句;没用候补 = 没有这个字段。和块上的 via_fallback(页面层换了备用端点)是两回事。
   */
  fallback_notes?: string[];
}
