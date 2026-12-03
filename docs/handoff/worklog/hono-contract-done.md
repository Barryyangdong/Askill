# 本机 API 换 Hono + 共享 zod 契约（后端审查 §7.1 / §6.3、前端审查「共享契约」）

分支 `hono-contract`（基于 `round-2026-12`）。

## 做了什么

1. **先立特征快照，再动路由**。`orchestrator/test/api_characterization.test.ts` 真起服务，按路由组打 161 条请求（跨站与鉴权、cookie 登录、只读页面、偏好与后台任务、产品与更新、本机 Agent 与 WorkBuddy 接入、设置凭据、取数 / 页面 / 工具、辩论（含 NDJSON 流）、统一任务与对话、资料库上传 / 下载 / 预览 / 删除、研究运行、提醒、视图、台账、登记簿、人物插件路由、请求体超限 / 坏 JSON / 空体，以及 HEAD / OPTIONS / TRACE、请求行是绝对地址、异常 Host、反斜杠与多斜杠路径等边界）。每条记下状态码、响应头名字（含大小写和顺序）与值、脱敏后的响应体，存成 `test/fixtures/api_characterization.json`。快照在改造前的手写 if 链上生成，改造后一字不差。
   - 只打不联网、不起 Python / 本机 Agent 的请求；随机编号、时间、哈希、版本号在比对前统一替换。
   - 有意改接口行为时：`API_CHAR_UPDATE=1 node --test test/api_characterization.test.ts` 重新生成，并在提交说明里写清楚哪条接口、为什么。
2. **路由改用 Hono 声明**（67 条业务路由 + `/login` + 比赛同步的本机守卫 + 插件路由钩子，全部迁完，原 if 链已删）：
   - `src/api.ts` 只做组装（建后台任务、更新器、WorkBuddy 接入对象，挂到 Node http 服务）；启动参数、`VRA_*` 环境变量、重启退出码 75、token 文件都没动。
   - `src/api_app.ts` 是路由表，顺序即优先级：跨站守卫 → `/login` → 鉴权 → `/ui` → 插件路由（`Plugin.apiRoute`，人物接口仍由 `src/finance/` 注册）→ 各组业务路由 → 404。
   - 各组路由在 `src/routes/`（ui、system、local_agents、agent、research、records），守卫与中间件在 `src/http/`。
   - 一条路由写成 `on(app, "POST", "/local-agents/codebuddy/connect", localOnly(), jsonBody({ schema, invalid }), handler)`。可复用中间件：`localOnly()`（本机专用，唯一口径仍是 `request_origin.ts`）、`jsonBody({ schema, limit, invalid })`（按字节限长 + zod 校验）、`abortable()`（浏览器停了就中止模型调用）；全局的 `crossSite()`、`auth()`、`cookieLoginRoute()` 在 `http/guards.ts`。
   - 错误到 HTTP 的映射只有一处（`http/node_adapter.ts` 的 `sendError`）：URIError → 400 bad_path；body_too_large → 413 + Connection: close；resume_not_found → 404；其余 ServiceError → 400；其他 → 500 internal。
3. **共享契约**（前后端同一份 zod schema）：
   - Core：`orchestrator/src/contract/`：`common.ts`（错误体、健康检查）、`update.ts`（新版提示、一键更新）、`local_agents.ts`（本机 Agent 状态、WorkBuddy 接入 handoff / connect / match / path）、`jobs.ts`（后台任务、取消研究）。
   - 垂类：`orchestrator/src/finance/contract/`：`mentors.ts`（人物卡片、列表、新建）、`shortline.ts`（短线视图编号与查询、AI 复盘 / 周报的开工与取消请求、复盘进度 ReviewRun、明日验证保存、盯盘轮询、盘中快照）。
   - 后端：上面几条路由的请求体校验直接用这些 schema，校验失败沿用原来的错误码和文案（例如后台任务参数无效仍回 `{"error":"任务参数无效"}`）。
   - 前端：`lib/update.ts`、`lib/backend.ts`、`lib/distillation.ts`、`shortline/viewTypes.ts` 改为 `import type` 契约推出的类型，请求体用 `satisfies` 对上契约。用的是相对路径（与 `marketSymbol.ts` 引用后端源码同一做法），只引类型，页面包里没有 zod（已用 `vite build` 核对）。前端 tsc 会检查契约文件，所以契约文件只许 import `zod` 和同目录文件。
   - `test/api_contract.test.ts`：编译期核服务层类型（UpdateView、ApplyJob、ConnectJob、LocalAgentStatus、ReviewRun）与契约双向一致；运行期真起服务，用契约 schema 严格解析主要接口的响应；再核页面发出的请求形状能过后端同一个 schema。
4. **新接口照这个模式加**：在 contract 里写 `XxxRequest` / `Xxx` 及同名类型 → 路由里 `jsonBody({ schema: XxxRequest, invalid })` → 前端 `import type { Xxx }`，请求体 `satisfies XxxRequest` → 在 `api_contract.test.ts` 加一条严格解析。其余接口暂用 `jsonBody()`（只限长，字段校验仍在服务层），按这个写法逐条迁。

## 依赖

- 新增直接依赖 `hono ^4.13.23`。它原本就作为 `@modelcontextprotocol/sdk` 的间接依赖在锁文件里（4.13.5），锁文件只多了根依赖一行、版本升到 4.13.23。
- **没有用 `@hono/node-server`**（它同样已是 MCP SDK 的间接依赖，没加成直接依赖）。核对过它的 `getRequestListener`，会改变本服务对外的行为：
  - 按 Host 头拼请求地址，Host 不规范或路径里有反斜杠时直接回空的 400（本服务从不看 Host，快照里「Host 头不规范」「路径带反斜杠」两条都是 200）；
  - 非 GET 请求在响应结束后 500ms 内没读完就强关连接——请求体超限时客户端还在上传就会 EPIPE，看不到 413，正是 `readBody`「边读边丢」要避免的；
  - 默认替换进程的全局 `Request` / `Response`。
  所以写了约 60 行的 `http/node_adapter.ts`：请求地址只取路径和查询串，请求体由路由从 Node 原生请求上读，响应直接写 Node 原生响应（因此响应头名字、顺序、Content-Length 都和以前一样）。

## 行为差异

特征快照与原实现逐字节一致，未发现差异。为了做到一致，有几处刻意保留了原口径：
- 不带参数的路径按原始路径精确匹配（`/health/`、`//health` 仍是 404）；带参数的按去掉空段后的分段匹配（`/ledger//note/` 仍等于 `/ledger/note`），参数取未解码的原段。
- HEAD 不当 GET 处理（Hono 默认会把 HEAD 当 GET 分发，这里不参与路由，仍 404）。
- 有几条路由原来不限尾段（`/runs/:id/:sub/...`、`/knowledge/:m/:s/...`、`/debate/:id/advance/...`、`/background-jobs/:id/cancel/...`），照旧。
- `/update` 的本机专用检查仍在读完请求体之后、只对 apply / apply_status 生效；handoff / connect / match 仍在读请求体之前就拒绝远程。

## 没做 / 未验证

- `z.toJSONSchema()` 给 MCP 去重：MCP 工具入参已经直接用 zod（SDK 原生支持），人物包 schema 已用 `z.toJSONSchema` 生成；没找到低风险、有收益的去重点，没动。
- 只迁了上述几组的契约；其余接口（研究运行、台账、资料库、对话、页面查询等）仍是前端手写类型，路由里用 `jsonBody()` 只限长。
- `Plugin.apiRoute` 仍是「方法 + 路径段」的函数钩子（人物接口内部还是一串分支）；没改成插件直接注册 Hono 路由。
- `service_api_mcp.test.ts` 里「断开 /debate 取数请求会结束子进程」在本机超时失败（等待假取数脚本写 pid 文件超时）；换回改造前的 `api.ts` 同样失败，属环境问题，与本次改动无关。
- 只按要求单独跑了相关测试文件（orchestrator 约 25 个、desktop 约 20 个）和两边的类型检查、`vite build`；全量测试由负责人统一跑。
