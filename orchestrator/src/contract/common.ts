/**
 * 本机 API 的共享契约(前后端同一份 zod schema)。
 *
 * 用法约定:
 * - 后端路由用这里的 schema 做请求体校验(见 src/http/router.ts 的 jsonBody),响应类型也从这里推出;
 * - 前端只 `import type`(desktop/src/verticals/finance/lib/*.ts),不把 zod 打进页面包;
 * - 这里的文件只许 import `zod` 和同目录文件 —— 前端的 tsc 会用它自己的配置检查这些文件,
 *   不能出现 node: 模块、服务层或任何垂类代码。垂类自己的契约放 src/finance/contract/。
 *
 * 新接口照这个模式加:请求 `XxxRequest`、响应 `Xxx`,同名导出类型 `type Xxx = z.infer<typeof Xxx>`。
 */
import { z } from "zod";

/** 错误响应的统一形状:`error` 是给程序分支用的错误码,`message` 是给人看的说明(可能没有) */
export const ApiErrorBody = z.object({ error: z.string(), message: z.string().optional() }).loose();
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;

/** 只说一声办完了 */
export const OkBody = z.object({ ok: z.literal(true) });
export type OkBody = z.infer<typeof OkBody>;

/** GET /health */
export const Health = z.object({ ok: z.literal(true), version: z.string() });
export type Health = z.infer<typeof Health>;

/** 任意 JSON 对象请求体(暂未细化 schema 的接口;服务层自己校验字段) */
export const AnyJsonObject = z.record(z.string(), z.unknown());
export type AnyJsonObject = z.infer<typeof AnyJsonObject>;
