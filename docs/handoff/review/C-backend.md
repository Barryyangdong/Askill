# C. 后端架构 / 可靠性 / 安全 / 性能 深度审查（Askill · 短线王）

> 范围：`orchestrator/src`（219 个 .ts，49,624 行）、`desktop/remote-access.ts`、`desktop/vite-token.ts`、`desktop/vite.config.ts`、`skills/askill/scripts/remote*.mjs`（手机穿透）、`.agents/skills/data-access/scripts`（Python 取数层，与后端调用强耦合，涉及的部分一并审）。
> 只读审查，未改仓库。行号以审查时的工作树为准。
>
> 说明：任务描述里写的是“src 约 419 个文件”，实测 `find orchestrator/src -name '*.ts' | wc -l` = **219**（另有 `test/` 167 个测试文件，37,539 行）。

---

## 0. 结论摘要

| 等级 | 数量 | 主题 |
|---|---|---|
| P0 | 2 | 开启「持续监测」后每个交易日数万次 Python 子进程 + 原始响应无限落盘（`.local/mcp/default/raw` 无清理）；API 子进程崩溃无自动重启、无进程级兜底 |
| P1 | 9 | LAN 模式零鉴权全权代理；远程口令即 cookie 值、口令在 URL/日志/隧道上可见、无撤销粒度；交易日历每 30 s 两次 baostock TCP 拉取；腾讯多入口冷却在单进程内存里（每次新进程即失效）；东财全局 1 req/s 文件锁无优先级；本机 Agent 并发上限只在进程内；PDF/DOCX 解析在 API 主线程；`service.ts` 上帝模块；收盘取数无跨日补取 |
| P2 | 14 | API token `===` 比较；`/login?token=`；明文凭据（0600）；同步 IO 211 处 + 每次取数 2 次同步重写/fsync；`events.jsonl` 全量读；后台任务文件永不清理；错误类型不统一（普通 `Error` → 500 “internal”）；手写校验 + `as never` 42 处；ajv 与 zod 并存；时区工具 5 份实现；`/tmp` 共享锁；无 HTTP 框架/无 contract；可观测性只有 `console.error` |

整体判断：**安全工程的“微观”质量很高**（`safePath` 逐级禁链接 + realpath、`O_NOFOLLOW`、子进程环境变量白名单、`shell:false`、SSRF 连接期校验、密钥先脱敏后截断、single-flight 取数、`atomicWrite`+fsync、调度器跨进程锁/当天补跑/开市门判定等，注释里大量“复审 r3”“审计 A6”痕迹）。**问题集中在“宏观”层**：进程模型（一次取数 = 一个 Python 进程）、状态存储（几十种自管 JSON 文件 + 两三处 SQLite）、路由与契约（手写 if 链 + 手写校验）、以及几种“对外”模式（LAN / 远程 / 手机隧道）在鉴权模型上各写一套。

---

## 1. 总体架构

### 1.1 现状（量化）

```
wc -l（最大 10 个）：service.ts 2360 · local_agent_runtime.ts 1882 · plugin.ts 1652 · finance/hardtest.ts 1371
                     report_library.ts 1001 · finance/va_import.ts 979 · notify.ts 960 · validator.ts 898
                     number_fidelity.ts 800 · chat.ts 717 · api.ts 682
api.ts 中手写路由判断：grep -cE 'req.method === "(GET|POST|DELETE)"' = 68
另外：插件扩展路由 Plugin.apiRoute（/mentors/*）+ registerView 37 个视图（/view/:id GET/POST）
service.ts：73 个导出函数，41 条 import，横跨 8 个领域分节（注册表/取数/研究运行/台账/登记簿/对话/资料库/导入）
finance/ 下 54 个模块 import "../service.ts"（垂类反向依赖 Core 上帝模块）
注释中“反过来引用/加载顺序/动态导入避循环”字样 15 处，await import() 9 处
```

**路由组织**：`api.ts:204-567` 一个 `http.createServer` 回调里 68 个 `if (req.method === … && url.pathname === …)` 顺序匹配，无框架、无路由表、无 schema。鉴权、CSRF、body 限额、abort 绑定（`withRequestAbort`）都靠每个分支自觉调用，例如：

```ts
// api.ts:222-224  插件路由的 body 上限是按路径字符串特判的
const extensionLimit=req.method==="POST" && url.pathname==="/mentors/import-pack" ? 32*1024*1024 : MAX_BODY;
const extension = currentPlugin().apiRoute?.(ctx, req.method ?? "", parts, (maxBytes = 32_768) => readBody(...));
```

```ts
// api.ts:520-523  “仅本机”限制写在路由链中间，只覆盖 /view/player_sync
if (parts[0]==="view" && parts[1]==="player_sync" && (req.headers["x-askill-remote"] || ...)) {
```

同一个“本机专用”策略在三处各写一遍：`api.ts:194 remoteSetupRequest`、`api.ts:520`、`service.ts:1279/1306 env.VRA_REMOTE`、以及手机网关 `remote-gateway.mjs:35 localOnly()` 的正则。**三处口径并不一致**（见 §2.1 的 LAN 模式问题）。

### [P1-A1] `service.ts` 是上帝模块，垂类反向依赖它

- 证据：`service.ts` 2360 行、73 个导出，从 `safePath` 到 `chatSend`、`reportUpload`、`debateRunStream`、`fetchEndpoint` 全在一个文件；`finance/` 54 个文件 import 它；`service.ts` 与 `alerts.ts` 互相 import（实测循环）。
- 影响：任何改动都要加载整个依赖图（Node 直接跑 TS，启动即解析）；测试只能整体 mock；循环依赖已经迫使 `finance/schedule.ts:309,316,330` 用动态 import/箭头函数绕“未初始化绑定”。
- 改进：按领域拆成 `core/fetch/`、`core/research/`、`core/ledger/`、`core/chat/`、`core/library/`，`service.ts` 只做 re-export 门面（保持外部 API 不变），垂类只依赖窄接口：

```ts
// core/ports.ts —— 垂类只拿到这几个能力，不再 import service.ts
export interface FetchPort { fetch(req: FetchRequest): Promise<FetchResult> }
export interface LedgerPort { list(kind: string): LedgerRecord[]; upsert(...): ... }
export interface ServiceContext { repoRoot: string; dataRoot: string; python: string; fetch: FetchPort; ledger: LedgerPort }
```

### [P2-A2] 无路由框架、无共享 contract

- 证据：68 条手写分支 + 37 个 view + plugin route；请求体用 `as never` / `as {symbol?: string ...}` 强转（`api.ts:299,310,360,381,421,431,453`）；全仓 `as never` 42 处、`as unknown as` 31 处；service/api 里 `typeof` 手工校验 72 处。前端 `desktop/src/.../backend.ts` 与后端无共享类型。
- 影响：每加一个接口要在 api.ts、service.ts、前端各写一份形状；错误码只能靠注释约定（`api.ts:581-586` 那段“别改状态码”的长注释正是 contract 缺位的症状）。
- 改进见 §7.1（Hono + zod 共享 contract）。

---

## 2. 安全

### 2.1 [P1-S1] LAN 模式（`VRA_LAN=1`）= 对局域网零鉴权的全权 API 代理

证据：
```ts
// desktop/vite.config.ts:175        host: lan ? "0.0.0.0" : "127.0.0.1",
// desktop/vite.config.ts:63-64      const token = apiToken(); if (token) proxyReq.setHeader("Authorization", `Bearer ${token}`);
// desktop/vite.config.ts:155-156    只在“带了 Origin 且不同源”或“带了 Sec-Fetch-Site 且非同源”时拒绝
if ((origin !== undefined && origin !== sameOrigin) || (site !== undefined && site !== "same-origin" && site !== "none")) {
```
LAN 模式下**没有** `remoteAccessMiddlewares`（`vite.config.ts:18` 只在 `remote` 时启用），而 Vite 代理会给每个 `/api/*` 自动补 Bearer。

可复现利用条件：用户按 README:290 开启 `VRA_LAN=1`，攻击者与之同一 Wi-Fi（公司、酒店、咖啡馆），知道 IP:5940（mDNS/扫描即可）：
```bash
curl http://192.168.1.23:5940/api/ledger                     # 读全部交易日志/持仓/计划
curl http://192.168.1.23:5940/api/preference-backup          # 导出全部偏好
curl -X POST -H 'content-type: application/json' \
     -d '{"message":"...","llm":{"provider":"cli-claude"}}' http://192.168.1.23:5940/api/chat   # 用受害者的 Claude 订阅
curl -X DELETE http://192.168.1.23:5940/api/runs/<id>        # 删研究
```
不带 Origin/Sec-Fetch-* 的非浏览器请求直接通过 origin guard。额外的口径不一致：`/local-agents/codebuddy/path`（`api.ts:280`）与 `/settings/*`（`service.ts:1306`）只看 `env.VRA_REMOTE`，**不看** `x-askill-remote`，所以 LAN 客户端还能改 WorkBuddy 位置（会立即执行探针；`local_agent_runtime.ts:426-434` 要求文件名为 `codebuddy`，`479-485` 禁止数据根内路径，实际 RCE 难度高，但属于不该开放的面）和改设置页凭据。

README:293 / docs/model-access.md:173 已写明“局域网模式没有登录保护”——这是**被文档接受的风险**，但对一个存交易记录、能驱动订阅 Agent 的工具来说，“同网段即全权”不应是唯一选项。

改进：LAN 模式复用远程模式已有的口令门（代码现成）：
```ts
// vite.config.ts
const gateToken = remote ? process.env.VRA_ACCESS_TOKEN : lan ? ensureAccessToken(repoRoot).token : undefined;
const remoteGate = gateToken ? remoteAccessMiddlewares(gateToken, {...}) : [];
// 并让 remoteSetupRequest 成为唯一口径：service 层的本机专用操作统一读 req 上下文的 isRemote，
// 而不是分别读 env.VRA_REMOTE / x-askill-remote / socket.remoteAddress
```

### 2.2 [P1-S2] 远程访问口令：URL 携带、cookie 值即口令、无撤销粒度

证据：
```ts
// desktop/remote-access.ts:104  cookie 值就是长期口令原文，Max-Age 30 天
"Set-Cookie": `${ACCESS_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure ? "; Secure" : ""}`,
// orchestrator/src/startup.ts:344,361   终端打印 `${base}/?access=${token}`
// skills/askill/scripts/remote.mjs:200-202  隧道就绪后把带口令的链接 log 到 stdout（被 WorkBuddy Agent 读入对话记录）
link.searchParams.set('access', gateway.password); state = { state: 'running', url: link.href }; log(JSON.stringify(state));
// orchestrator/src/startup.ts:111   口令以环境变量传给 UI 子进程（同用户 /proc/<pid>/environ 可读）
```
正面：口令 256 bit（`access_token.ts:52`），比较用 SHA-256 + `timingSafeEqual`（`remote-access.ts:91`），303 后剥离 query，`Referrer-Policy: no-referrer`。暴力破解不可行，所以**没有限速不是问题**。

问题与利用条件：
1. 首次请求 `GET /?access=<口令>` 的完整 URL 会进入：云平台/反向代理访问日志、Cloudflare Quick Tunnel（TLS 在 Cloudflare 终止，URL 对其可见）、聊天软件的链接预览爬虫（微信/Slack 会预取 URL——**预取本身就完成了口令兑换**并拿到 cookie，虽然 cookie 落在爬虫那边，但日志里留下了口令）、Agent 对话记录（`remote.mjs:202`）。任一处泄露 = 30 天全权（含部署者已登录的订阅 Agent）。
2. cookie 值 = 口令原文，任一设备 cookie 泄露同样等价于链接泄露；要踢掉一台设备只能 `--rotate-access` 全体重发。
3. 远程模式所有请求经 Vite 代理以**同一个** Bearer 打到 API，后端无法区分“哪台设备做了什么”。

改进（目标结构）：
```ts
// 1) 链接里放一次性兑换码（TTL 10 分钟、单次使用），而不是长期口令
//    /?code=<random 128bit>  → 服务端查表兑换 → 下发 session cookie
// 2) session cookie = HMAC(serverSecret, sessionId|deviceLabel|issuedAt)，服务端保存 sessions.sqlite，可逐个撤销
// 3) 预取防护：兑换只在 POST /access/redeem（页面 JS 读 location.hash 里的 code 再 POST）里做，
//    把 code 放在 #fragment 里——fragment 不发给服务器、不进代理日志、不被链接预览抓取
const link = `${publicUrl}/#code=${code}`;
```

### 2.3 [P2-S3] 本机 API token 比较与 URL 携带

```ts
// api.ts:210  非常量时间比较
const bearerOk = (req.headers.authorization ?? "") === `Bearer ${opts.token}`;
// api.ts:213-214  token 在 query 里、cookie 值 = token 原文
if (url.searchParams.get("token") !== opts.token) ...
"Set-Cookie": `${API_COOKIE}=${opts.token}; HttpOnly; SameSite=Strict; Path=/`
```
API 只绑回环（`api.ts:655-657` 非回环必须显式 `VRA_API_TOKEN`），时序攻击需本机进程，实际风险低；但 `remote-access.ts` 已有 `timingSafeEqual` 写法，应统一。`/login?token=` 会进浏览器历史。改为 `crypto.timingSafeEqual(sha256(a), sha256(b))`，`/login` 改为一次性 nonce。

### 2.4 SSRF —— 远程模式防得好，手机隧道模式靠 JSON 键名黑名单

- 正面：`net_guard.ts:60-80` 在 socket `lookup` 回调里检查**每一个**解析结果，显式网段表（含 NAT64/6to4/Teredo/IPv4-mapped），能防 DNS rebinding；`direct_transport.ts:151` 在 `VRA_REMOTE=1` 时默认启用；通知 webhook 是主机白名单（`notify.ts:342`）；Playwright 只访问 `tgb.cn` 白名单（`finance/player_sync.ts:18`），且 `player_sync` 视图仅本机。
- [P2-S4] 手机隧道（`skills/askill/scripts/remote-gateway.mjs`）把请求转给**非 VRA_REMOTE** 的本机工作台，后端的 `publicOnly` 不生效，SSRF 防线只剩：
  ```js
  // remote-gateway.mjs:66-67  只要 JSON 任意层出现键名 baseURL 且非空就拒
  JSON.parse(body.toString('utf8') || '{}', (key, value) => { if (key === 'baseURL' && value !== '' && value !== null) customAddress = true; ...
  ```
  当前后端只认 `llm.baseURL` 这一个键（`runtime_provider.ts:125`），所以今天是安全的；但这是“后端字段名 × 网关黑名单”的隐式耦合，后端以后新增任何“地址类”字段（如 provider 覆盖、webhook URL 走 `/api/notify/webhooks/add` 是白名单主机所以无碍）都会绕过。改进：网关给上游加 `x-askill-remote: 1` 已经做了，后端应据此统一启用 `publicOnly`（`publicOnlyByDefault` 改为读请求上下文而非 `env.VRA_REMOTE`），网关黑名单作为第二道。

### 2.5 命令注入 —— 基本无问题

- 全仓 `spawn(` 13 处，均 `shell:false`（默认）+ 数组参数；Windows 上把 `.cmd/.bat` 换成解析 npm ps1 shim 的真实入口（`local_agent_runtime.ts:216-222,534-553,594`），避免 cmd.exe 二次解析——这是很少有项目做对的点。
- 提示词走 stdin（`local_agent_runtime.ts:1345-1362`），system prompt 是固定短文本（`engines/local_agent_stage_agent.ts:75`），不会撞 Windows 32 K 命令行上限。
- Codex `developer_instructions` 经 `tomlString()` 转义（`:1213`）。
- `cloudflared` 只从 PATH 的绝对目录解析，并剔除 `TUNNEL_*` 环境变量（`remote.mjs:136-153`）。

### 2.6 路径穿越 —— 基本无问题

`safePath()`（词法前缀 + 逐级 lstat 禁符号链接 + realpath 仍在 `.local` 内）、`sendFile` 在同一 fd 上 `fstat`（`api.ts:56-76`）、`research_control.ts:25-35` 逐段检查、`thermoSeries` 用注册表白名单而非清洗（`api.ts:505-509`）、偏好键白名单（`local_preferences.ts:8`）、手机网关静态资源严格正则 + realpath（`remote-gateway.mjs:109-132`）。未发现可利用穿越。

### 2.7 [P2-S5] 凭据明文落盘（0600）

- 通知 webhook secret：`notify.ts:239-251` 明文 JSON + `0600` + Windows ACL 收紧；垂类 `savedCredentials`（如数据源联系方式）同理；`api.token`、`access.token` 明文 0600。
- 模型 API key 不落盘（浏览器 localStorage → 每次请求带上；`api.ts:411-412`），远程模式下等于 key 存在一个公网 origin 的 localStorage 里，任何一次 XSS 即可读走。
- 改进：桌面端可选接入系统钥匙串（macOS Keychain `security`、Windows DPAPI、libsecret），抽象成 `SecretStore` 接口，保留文件实现作为回退；远程模式下 key 建议改成服务端会话内存保存 + 页面只持有不透明句柄。

### 2.8 [P2-S6] 东财跨进程锁在共享 `/tmp`

```py
# .agents/skills/data-access/scripts/common.py:36,165
EM_LOCK_PATH = os.path.join(tempfile.gettempdir(), "vibe-research-agent-eastmoney.lock")
with open(EM_LOCK_PATH, "a+") as lf: ... lf.truncate(); lf.write(str(time.time()))
```
Linux 多用户机上（远程模式的云主机常见），另一用户预先创建该文件（权限 600）→ 本产品所有东财请求 `PermissionError` 永久失败（DoS）；若系统关闭了 `fs.protected_symlinks`，预置符号链接可让本进程截断任意可写文件。macOS 的 `gettempdir()` 是按用户隔离的 `$TMPDIR`，不受影响。改进：放到 `<dataRoot>/locks/eastmoney.lock`，`os.open(..., O_NOFOLLOW|O_CREAT, 0o600)`。

### 2.9 日志泄露

正面：`redact()` / `scrubSecrets()` 先脱敏后截断（`direct_transport.ts:118-135`），`publicApiFailure` 只记错误码。已知泄露点：README:§3 自述“日志里有访问口令”（`startup.ts:344-373` 打印完整链接）；`remote.mjs:202` 把带口令链接写 stdout。见 §2.2 改进。

---

## 3. 可靠性

### 3.1 [P0-R1] API 子进程崩溃 = 整个产品停机，且无进程级兜底

证据：
```ts
// startup.ts:257-267  任一子进程退出 → 记录 child_exit → 342/349 抛错 → 启动器退出，页面和 API 一起没了
const apiExit = (code, signal) => exited("本机 API", code, signal);
api.once("exit", apiExit); ui.once("exit", uiExit);
```
全仓 `grep -rn "uncaughtException\|unhandledRejection"` = **0**。Node 22 默认对未处理 rejection 直接退出进程。API 进程里同时跑着：HTTP 服务、`notify` 调度（`notify.ts:787-797` setInterval 60 s）、持续监测两个循环（`finance/shortline/monitor.ts:39-76`）、后台任务（`background_jobs.ts`）、PDF 解析。任何一个 `void promise` 漏了 `.catch`（目前人工审下来 `monitor.ts:76`、`intraday.ts:350` 都有兜底，但 9 处 `await import()` 和 37 个 view 没有统一保证），盘中就整站掉线、监测出现缺口，且**没人重启**。

影响：盘中（尤其 09:25 竞价快照窗口只有 4 分钟，`intraday.ts:63`）掉线即永久丢数据。

改进：
```ts
// startup.ts：API 退出码非 0 时指数退避重启（1s,2s,4s… 上限 30s），连续 5 次失败才放弃并提示
// api.ts main()：
process.on("unhandledRejection", (e) => console.error(JSON.stringify({ level: "error", evt: "unhandled_rejection", err: redact(String(e), 600) })));
process.on("uncaughtException", (e) => { log(e); process.exitCode = 70; server.close(); setTimeout(() => process.exit(70), 3000).unref(); });
// 定时与监测迁到独立 worker 进程（见 §7.3），HTTP 进程崩溃不影响采集
```

### 3.2 定时任务调度 —— 设计扎实，有两个缺口

正面（`notify.ts:705-799`、`finance/schedule.ts`）：每分钟一拍、`Asia/Shanghai` 本地钟（`localClock` 用 `Intl`）、开市门判定（周末不联网、交易日历日期必须等于今天才信，否则 unavailable + 15 分钟重试 + 收件箱说明）、单任务 5 min 超时 + 当天最多 3 次（10 min 间隔）、跨进程 `tick.lock`（`wx`）、跨零点队列中断、手动运行不污染进度、门判定 in-flight 去重。

- [P1-R2] **收盘取数没有跨日补取**：`last_day === day` 判定 + 只在当天到点后跑（`notify.ts:741-744`）。用户 15:00 合盖、次日 09:00 打开 → 昨日 15:35 任务永远不跑。`shortline_close_fetch` 的描述自己写了“东财只留约一个月的数据也能一直攒下去”——攒的是**每天定稿的涨停池/梯队**，漏一天就是历史序列永久空洞。改进：任务声明 `catchUp: { maxDays: 5, needsDateArg: true }`，调度器在开市门之外按交易日历回补 `day-1…day-N` 中未完成的日期（数据源接口本就带 `date` 参数，如 `cn_shortline_ladder args:{date}`）。
- [P2-R3] 只在程序运行时生效（`notify.ts:9` 自述）。建议提供可选的系统级定时（macOS `launchd` plist / Windows 任务计划 / systemd timer）调用 `node orchestrator/src/notify.ts --tick-once`，与常驻调度共享同一把锁。
- 竞价快照：`intraday.ts:34-72` 固定 6 个时点、每点 8 分钟有效窗、09:25 只到 09:29、过窗不补（如实标缺口）——正确；重试依赖每分钟一拍，窗口内最多 4 次。

### 3.3 并发写文件与存储格式

量化：
```
同步 fs 调用：existsSync 140 · readFileSync 82 · lstatSync 56 · mkdirSync 55 · writeFileSync 38 · rmSync 31
            readdirSync 27 · statSync 24 · renameSync 22 · openSync 20 · appendFileSync 8   （合计 ≈ 500）
异步 fs（fs.promises / node:fs/promises）：1 处
atomicWrite/writeJson 调用：92 处；自写 “tmp+rename” 但不 fsync 的：monitor.ts:28、background_jobs.ts:89,98、source_health.ts:21
存储：JSON 文件（ledger/<kind>.json、notify/*.json、snapshots/*、runs/*/manifest.json、background-jobs/*.json、preferences/*.json、monitor.json、source-health.json…）
     + JSONL（events.jsonl、observation-events.jsonl、market-alerts/<day>.jsonl）
     + SQLite（node:sqlite：finance/player_sync.ts:27、finance/player_analysis.ts:20、process_ownership.ts:11）
```

- 正面：`fsutil.ts:212-223 atomicWrite` = 临时文件 + fsync + rename；台账读-改-写全程持锁（`ledger.ts:206-269`）。
- [P2-R4] 台账锁自述“不是跨进程互斥保证”（`ledger.ts:195-205`：“零依赖前提下没有正确解，要真互斥得用 flock”），但**仓库里已经有内核级互斥**：`process_ownership.ts:10-26` 用 `node:sqlite` 的 `BEGIN IMMEDIATE` 做排他。研究子进程（`service.ts:560` detached 的 `run.ts`）与 API 进程都可能写同一数据根，所以“产品形态保证单进程”的前提并不严格成立。改进：`withLock` 直接复用 `tryAcquireOwnership`（或把台账整体迁 SQLite，见 §7.2）。
- [P2-R5] `atomicWrite` 未 fsync 父目录（rename 的持久性在 ext4 `data=ordered` 下通常 OK，在断电场景不保证）；`monitor.ts:28` 用固定名 `monitor.json.tmp`、不 fsync。
- [P2-R6] 后台任务记录永不清理：`background_jobs.ts:51-71` 启动时同步读入 `background-jobs/` 下**全部** `*.json`，全文件无 prune/TTL（`grep prune|MAX_` 无结果）。长期使用启动变慢、内存线性增长。
- 研究控制（`research_control.ts`）“never trust a stored PID”+ ownership SQLite，取消走持久 request/ack——设计正确。`researchStatus` 在控制记录存在但 worker 已死（机器重启）时会一直显示 `running`：`service.ts:584` 只看 `finished_at`。建议 API 启动时对每个未结束的 control 尝试 `tryAcquireOwnership`，能拿到即说明 worker 已死，标 `failed`（“服务重启时研究进程已不存在”）。

**是否迁移 SQLite/DuckDB？** 建议**分层迁移**而非一刀切：

| 数据 | 现状 | 建议 |
|---|---|---|
| 台账、偏好、通知设置/收件箱、后台任务、研究控制、source-health、monitor 状态 | 多个 JSON 全量读写 + 自制锁 | `node:sqlite`（Node 22 内置，仓库已在用，零新依赖），WAL，一个 `app.db` + 版本化迁移 |
| 取数快照 `snapshots/`、盘中快照、情绪历史、全市场行情序列 | JSON/JSONL 按日分文件 | 短期 SQLite 表（`snapshots(key PRIMARY KEY, fetched_at, payload BLOB)`）；做回测/横截面分析时再上 DuckDB 读 Parquet |
| 研究运行目录 `runs/<id>/`（manifest/evidence/raw/events） | 文件 + sha256 账本 | **保留文件**：这是“研究宪法 §4 磁盘契约”与防篡改认证的对象，validator 逐文件校验，不应迁 |

### 3.4 长任务：取消、超时、进度流

- 正面：HTTP 断开 → `withRequestAbort`（`api.ts:175-192`）→ AbortSignal 一路传到子进程（`runFetchProcess` SIGTERM → 2 s → SIGKILL，`service.ts:427-436`）；本机 Agent 独立进程组 `detached`、杀整组（`local_agent_runtime.ts:1671-1676`）；single-flight 取数在最后一个订阅者离开时才 abort（`service.ts:358-377`）；NDJSON 流带 5 s 心跳与 1 MB 背压上限（`api.ts:340-356`）；后台任务事件 JSONL + 断点续读（`background_jobs.ts:104-127`）；研究 turn 超时 30 min（`productConfig.ts:42`）。
- [P2-R7] 进度通道有 4 套：`/debate/stream` NDJSON、`/background-jobs/:id?after=` 轮询、`/chat/progress/:id` 内存轮询（`chat_progress.ts:18-21`，15 分钟过期、进程重启即丢）、`/guided-progress/:name/:session` 内存（`guided_progress.ts:8-16`）。建议统一为 `GET /jobs/:id/events`（SSE，`Last-Event-ID` = seq，后端即 BackgroundJobs 的 JSONL），chat/guided 都改为后台任务。

---

## 4. 外部数据源调用

### 4.1 [P0-D1] 一次取数 = 一个 Python 进程；开启持续监测后的量级

证据：
```ts
// service.ts:340  每次 fetchEndpoint（非缓存命中）都 spawn 一个 python
const p = await runFetchProcess(ctx.python, argv, {...});
// finance/shortline/watch.ts:26,64   连续竞价时 3 s 一轮
export const POLL_MS = 3_000;
// finance/shortline/market_scan.ts:62-63  全市场 ~5,400 只 / 200 一批 = ~27 个进程，每 30 s 一轮（monitor.ts:51）
for(let i=0;i<s.stocks.length;i+=200)batches.push(...); await pool(batches,3,b=>fetchBatch(b));
```
估算（交易时段 4 h，开启「持续监测」）：
- 全市场扫描：27 进程 × 480 轮 ≈ **13,000 次 Python 启动/日**，外加每轮 1 次交易日历（见 4.2）；
- 盯盘：`tx_quotes_batch` 每 3 s 至少 1 次 ≈ **4,800 次/日**；
- 每次 Python 启动要 import `requests`（有的端点还有 pandas/akshare），冷启动 CPU 0.1–1 s。

同时每次响应都被 `save_raw` 落盘：
```py
# sources/_http.py:117-123  http_get 在 capture 上下文中必落盘；tencent.py:77、market_scan.py:33 均走 http_get
r._vra_raw_ref = cap.record(r.content, ...)
# common.py:247-260  文件名带微秒时间戳 + pid + 随机数，O_EXCL 新建，fsync
```
而页面/监测取数的 out_dir 是 `.local/mcp/<session>/`（`service.ts:281`），全仓**没有任何清理逻辑**（`grep -rn "prune\|retention" | grep raw|mcp` 无结果）。单批 200 只行情 ≈ 几十到上百 KB，粗估 **每个交易日 1–2 GB、2 万个小文件**进 `.local/mcp/default/raw/`（建议在真实环境 `du -sh .local/mcp/default/raw; ls | wc -l` 核实）。

影响：数周内磁盘写满 → `atomicWrite` 失败 → **台账写入失败**（用户手写数据）；APFS/NTFS 上单目录数十万文件后 `readdir`/备份/Spotlight 都会明显变慢；CPU 长期被 Python 冷启动占用，笔记本风扇/续航明显受影响。

改进（按收益排序）：
1. **常驻 Python worker**：`fetch_endpoint.py --serve` 读 stdin NDJSON 请求、写 stdout NDJSON 响应，Node 侧维护 2–4 个进程池；保留现有 argv 模式给研究编排（研究需要每个阶段独立账本）。
   ```ts
   // core/fetch/pyworker.ts
   class PyWorkerPool { constructor(n: number) {}  call(req: {endpoint, symbol, args, outDir, captureRaw}): Promise<Envelope> }
   ```
2. **页面/监测取数不落 raw**（或只落最近 N 份）：raw 落盘是研究宪法对“研究运行”的契约，盯盘行情不需要逐笔可审计；给 capture 加 `raw_policy: "none" | "ring:200" | "all"`，`mcp/` session 默认 ring。
3. 至少加一个保留策略：启动时与每日 16:00 清理 `.local/mcp/*/raw` 中 >3 天的文件。

### 4.2 [P1-D2] 交易日历每 30 s 两次 baostock TCP 登录

```ts
// finance/shortline/monitor.ts:47      marketLoop 每轮
const calendar=await fetchTodayCalendar(ctx,clockOf(new Date()).day,fetchEndpoint,controller.signal);
// finance/shortline/market_scan.ts:41  tickMarket 里又取一次
const cal=await fetchTodayCalendar(ctx,day,fetchEndpoint,signal);
// finance/shortline/intraday.ts:446    且强制 fresh；注册表 fetch_trade_calendar cache_max_age_sec = 0，源 = baostock(legacy)
await fetch(ctx, { endpoint: "fetch_trade_calendar", symbol: "300308", consistency: { mode: "fresh" }, signal });
```
`watch.ts:363-369` 自己做了 30 分钟缓存，但 monitor/market_scan 两处没有，结果是交易时段 **240 次/小时** baostock 登录（TCP，`query_trade_dates`）。根因是 `session.ts:12` 把“交易日历”（全年静态）与“session_phase”（按此刻算）放进同一个端点，于是整个端点被标成不可缓存。

影响：baostock 不稳定时，全市场扫描整轮被跳过（`monitor.ts:48` 要求 `is_today_trading_day===true`）；无谓的外部依赖与延迟。

改进：拆成 `trade_calendar(year)`（按年缓存，本地兜底内置节假日表，每年 12 月交易所公告后更新）+ 纯函数 `sessionPhase(now, calendar)`；`fetchTodayCalendar` 加进程内按日 memo。

### 4.3 [P1-D3] 腾讯 K 线多入口冷却放在单进程内存里，实际从不生效

```py
# sources/astock_ported.py:432-433,451
_TENCENT_HOST_COOLDOWN = 120          # 某入口失败后暂停使用的秒数
_tencent_host_down_until = {}
_tencent_host_down_until[host] = time.time() + _TENCENT_HOST_COOLDOWN
```
每次取数是新 Python 进程（§4.1），模块级 dict 随进程消失——**下一次请求又从被限流的第一个入口开始**，等于每次都先撞一次限流（注释里实测单域名约 600 次后空 JSON）。同类问题：`_http.py:107-121` 的 `requests.Session` 复用、`_RateLimiter`（`_http.py:196+`）都是进程内的，对 Node 并发起的多个进程无效（只有东财用了跨进程文件锁）。

改进：常驻 worker（4.1）后自然生效；过渡期把冷却表落到 `<dataRoot>/locks/source-cooldown.json`（带 `fcntl` 锁），或由 Node 侧 `source_health.ts` 维护熔断状态并通过 `--args` 传入 “跳过入口”。

### 4.4 [P1-D4] 东财全局 1 req/s 串行锁，无优先级、无排队上限

```py
# common.py:35  EM_MIN_INTERVAL = 1.0；common.py:162-184 文件锁覆盖“等待→请求→响应”全程，跨进程
```
这是对东财反爬的正确保守策略，但与“每 3 s 一轮盯盘 + 页面一屏 5–6 个东财端点 + 15:35 收盘批量 + 研究编排”叠加时，所有调用者在一把锁上 FIFO（实际是锁竞争的随机顺序）等待，单次等待上限只有外层 180 s 子进程超时（`service.ts:333`）。盯盘的时效性请求可能排在收盘归档批量后面。

改进：把节流移到 Node 侧（单进程，天然可排序）：`TokenBucket('eastmoney', 1/s)` + 两级优先队列（interactive > background），排队深度超阈值时 interactive 请求直接返回上次快照并标 `stale`。

### 4.5 重试、降级、熔断、超时 —— 现状

- 超时：Python 侧 `timeout=15`（`_http.py:117`）；Node 侧子进程 180 s（可调 1 s–600 s，`service.ts:333`）；门判定 90 s、任务 5 min。
- 重试：东财仅“代理连接失败 → 直连再试一次”（`common.py:192-195`）；`em_multi_host` 顺序换主机；其余多数源**无退避重试**（Python 侧 `retry|backoff|sleep` 152 处匹配主要是 `timeout=`）。
- 降级：`cn_market_quotes` → `cn_market_quotes_backup`（`market_scan.ts:66`）；新浪/腾讯/百度多源在映射层；`source_health.ts` 只**记录**成功率与耗时（`/source-health` 给页面看），**不参与决策**（`grep sourceHealth` 只在 api.ts:228 被读）。
- 缓存：快照 + 端点声明的 `cache_max_age_sec` 上限（调用方放宽不了）+ single-flight + 失败不写快照——设计很好。
- 建议：在 Node 侧 `fetchEndpoint` 外层加按“源”（registry 的 `source` 字段）的熔断器：连续 N 次失败 → open 60 s → half-open 放 1 个；open 期间有快照则返回快照并标 `degraded:"circuit_open"`。`source_health.ts` 已有数据，补个状态机即可。

### 4.6 时区

- 正面：调度、快照时点都用 `Intl.DateTimeFormat(timeZone:"Asia/Shanghai")`；日期加减统一用 `T00:00:00Z` 锚定 UTC 午夜，不受宿主时区影响（抽查 `verdicts.ts:125-127`、`journal/view.ts:385-389` 均正确）。
- [P2-D5] “北京时间今天”有 5 份实现：`notify.ts:325 localClock`、`knowledge.ts:65 shDate`、`fixture.ts:118 shanghaiDay`、`finance/mentor_materials.ts:81 chinaDate`（`+8h` 手算）、`finance/journal/rows.ts:40 cnDay`（`+8h` 手算）。`+8h` 写法在中国无夏令时下正确，但口径分散。`ingest.ts:305` 用 UTC 日期命名导入批次（北京时间 00:00–08:00 导入会落到前一天的批次名，仅影响命名）。统一为 `core/time.ts` 的 `cnDay(d)` / `cnClock(d)`。

---

## 5. 性能

### [P1-P1] PDF / DOCX 解析在 API 主线程

```ts
// report_library.ts:146-155  pdfjs 在主事件循环里逐页 getTextContent，无页数上限
task = getDocument({ data: new Uint8Array(buf), useSystemFonts: true, disableFontFace: true });
for (let i = 1; i <= doc.numPages; i += 1) { ... }
// report_library.ts:21  REPORT_MAX_BYTES = 25 MB；api.ts:459 请求体上限 ≈ 35 MB，整包 Buffer.concat + JSON.parse 在主线程
```
一个 25 MB / 上千页的研报 PDF 解析期间（数秒到数十秒），同进程的 HTTP、调度拍、盯盘循环全部卡住；09:25 窗口内上传一份大 PDF 就可能错过竞价快照。DOCX（mammoth/jszip）无解压后大小上限，存在 zip bomb 内存放大。
改进：`node:worker_threads` 跑 `extractReportText`，`resourceLimits: { maxOldGenerationSizeMb: 512 }` + 60 s 超时 + 页数上限（如 2000）；上传改 multipart 流式写临时文件，不走 base64-in-JSON。

### [P2-P2] 每次取数两次同步全量重写 + fsync

```ts
// service.ts:354 → source_health.ts:21  每次取数（含缓存命中）同步重写整个 source-health.json
// service.ts:347 → snapshot.ts:151 atomicWrite（fsync）—— consistency: fresh 的盯盘每 3 s 都写
```
盯盘 3 s 一轮 + 全市场 27 批/30 s，事件循环上每秒数次同步 fsync。改进：source-health 改内存累加、每 30 s 落一次；快照写入改异步 `fs.promises` + 同 key 合并（只保留最新一次待写）。

### [P2-P3] 其他同步 IO 热点

- `researchStatus`：`service.ts:596` 每次轮询把整个 `events.jsonl` 读进内存再取最后 8 行（研究跑 30 分钟后可达数 MB，页面 1–2 s 轮询一次）。改为从文件尾部反向读 64 KB。
- `listRuns`：`service.ts:787-830` 对最多 500 个运行逐个 `readFileSync` manifest + 读 control，同步。迁 SQLite 后一条查询。
- `guided-job` 归档去重：`api.ts:334` 每次完成都 `ledgerList` 整个 kind 再 `includes(tag)`，O(n)。
- 全仓异步 fs 只有 1 处；HTTP 进程里约 500 处同步 fs 调用。单用户场景下大多可接受，但与 3 s 盯盘循环同进程时会放大尾延迟。

### [P2-P4] 本机 Agent 每次调用前做 2 次 CLI 探针

`local_agent_runtime.ts:1559-1562`：Claude 每次调用前 `claude --help`（确认 flag）+ `claude auth status`（确认订阅登录），各 10 s 超时；Codex 同理（`:1579-1583`）。这是安全设计（防止账单从订阅悄悄切到 API key），但可以对 `--help` 结果按 `(bin realpath, mtime, size)` 缓存，只保留登录态检查，每轮对话省 0.3–1 s。

---

## 6. 代码质量

### 6.1 错误处理不一致 [P2-Q1]

```
throw new ServiceError …… 368 处      throw (new) Error( …… 399 处      自定义 *Error 类 …… 21 个
```
`api.ts:570-589` 只把 `ServiceError` 映射成 400/413/404，其余一律 500 `{"error":"internal"}`。而 37 个 view 的校验大量用普通 `Error`：
```ts
// finance/shortline/monitor.ts:32
if(typeof body.enabled!=="boolean") throw Error("请选择开启或暂停监测");   // → 用户看到 500 internal
// local_preferences.ts:8,15   “设置已在其他窗口更新…” 也是普通 Error（api.ts:234 单独 try/catch 兜成 409）
// guided_progress.ts:11,13    'This session is already running' → 500
```
改进：统一 `AppError(code, httpStatus, userMessage)`，各模块错误类（LedgerError、LocalAgentError、CredentialError…已有 21 个）继承它，框架层一处映射。

### 6.2 类型

`tsconfig` 开了 `strict` + `erasableSyntaxOnly`（Node 直跑 TS），`: any` 仅 1 处——好。但边界处 `as never` 42、`as unknown as` 31，基本都在“请求体 → service 入参”这一跳，正是缺 schema 的位置。另有 405 行代码超过 250 字符（`finance/shortline/market_scan.ts`、`monitor.ts` 等整段压在一行，例如 `market_scan.ts:45`），可读性与 diff 质量差，建议加 Prettier/Biome 并在 CI 中检查。

### 6.3 依赖：ajv 与 zod 并存 [P2-Q2]

- ajv：8 个文件（台账 kind schema、阶段产物关闭式 schema、productConfig、registry 等 JSON Schema 文件驱动的校验）。
- zod 4：10 个文件（`mcp.ts`、`run_tools.ts`、`service.ts`、`assistant_bridge.ts`、`ingest_tools.ts`、mentor_* 等，主要服务 MCP 工具入参）。
- 二者职责其实可分：**JSON Schema 文件是对外契约（研究宪法、registry），保留 ajv 合理**；HTTP/MCP 入参统一 zod，并用 `z.toJSONSchema()`（zod 4 内置）导出给 MCP/前端，消除手写 `typeof` 校验。不建议为“去重”而把契约 schema 改成 zod。

### 6.4 日志与可观测性 [P2-Q3]

`console.error/log/warn` 共 76 处，格式自由（`[api] …`、`[notify] …`、`[ledger] …`），无级别、无请求 id、无耗时、无结构化字段；只有 `source-health.json` 有取数成功率。盯盘“覆盖缺口”（`monitor.ts:22,58-61`）是很好的业务可观测性，但系统层（事件循环延迟、子进程数、队列深度、磁盘占用）完全不可见。见 §7.4。

### 6.5 测试

- 规模：`orchestrator/test` 167 文件 / 37,539 行（源码 49,624 行），`node --test --experimental-test-coverage`；CI：`.github/workflows/cross-platform.yml`、`portable.yml`。
- 按“源文件路径/文件名是否被任何测试引用”粗筛，未被直接引用的源文件 33 个，较大的有：`finance/mentor_playbook_study.ts`(148)、`mentor_close_verdict.ts`(126)、`gate_rules.ts`(124，合规 gate 规则！)、`mentor_close_playbook.ts`(105)、`shortline/dragon_review.ts`(99)、`semantic_slots.ts`(95，validator 的语义槽位！)、`stages_global.ts`(86)、**`shortline/monitor.ts`(77)**、`shortline/pages.ts`(68)、`player_screenshot.ts`(65)、`data_root.ts`(44)、**`process_ownership.ts`(27)**。（可能被间接覆盖，建议以 coverage 报告核实。）
- 缺的测试类型：
  1. **LAN 模式未授权访问回归**（`desktop/test/remote_access.test.ts` 覆盖远程口令门；`desktop/test/lan_proxy.test.ts:9` 只断言“跨站浏览器请求不得到达带 token 的代理”，没有“VRA_LAN=1 时不带 Origin 的非浏览器请求被拒”这类用例——因为现在不会被拒）；
  2. 监测循环的长时间运行/资源测试（进程数、raw 文件数、内存）；
  3. API 进程崩溃恢复（启动器重启）；
  4. 收盘取数跨日补取；
  5. 并发写台账（API 进程 + 研究子进程）；
  6. Python 侧 `sources/` 与 Node 侧的契约测试（envelope schema 双端共用）。

---

## 7. 先进化建议（结合本项目代码的收益）

### 7.1 Hono + zod 共享 contract（替代 api.ts 的 68 条 if）

Hono 运行在 Node 原生 http（`@hono/node-server`），无构建步骤，与“Node 直跑 TS”兼容。

```ts
// contract/routes.ts（前后端共享，desktop 直接 import ../orchestrator/contract）
export const FetchReq = z.object({ endpoint: z.string().max(80), symbol: z.string().optional(),
  args: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  refresh: z.boolean().optional() }).strict();
export const LedgerUpsertReq = z.object({ record: z.record(z.string(), z.unknown()) }).strict();

// api/app.ts
const app = new Hono<{ Variables: { ctx: ServiceContext; remote: boolean } }>()
  .use(crossSite())            // 现 crossSiteReject
  .use(auth(opts.token))       // timingSafeEqual + cookie 白名单
  .use(remoteContext())        // 唯一的 isRemote 口径（替代 VRA_REMOTE / x-askill-remote / remoteAddress 三处）
  .post("/fetch", zValidator("json", FetchReq), abortable(async (c, signal) => c.json(await fetchEndpoint(c.var.ctx, { ...c.req.valid("json"), signal }))))
  .post("/ledger/:kind", localWriteGuard, zValidator("json", LedgerUpsertReq), ...)
  .onError(appErrorToResponse); // 统一 AppError → status/code
export type AppType = typeof app;   // desktop: hc<AppType>("/api") 得到全类型客户端
```
本项目收益：删掉 `as never` 42 处里的大部分与 72 处 `typeof`；“本机专用”“body 上限”“abort 绑定”从散落分支变成声明式中间件（直接修掉 §2.1 的口径不一致）；前端 `backend.ts` 获得类型与错误码枚举；`z.toJSONSchema` 同时喂给 MCP（`mcp.ts` 已用 zod）。迁移可渐进：Hono app 先挂在 `createApiServer` 的 404 分支之前，逐条搬路由。

### 7.2 `node:sqlite` + 版本化迁移

仓库已在 `process_ownership.ts`、`player_sync.ts`、`player_analysis.ts` 使用 `node:sqlite`，引入成本为零（无需 better-sqlite3 原生编译，对“免安装包/Windows”尤其重要）。

```ts
// core/db.ts
const db = new DatabaseSync(path.join(dataRoot, "app.db"));
db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON");
const MIGRATIONS = [
  `CREATE TABLE ledger(id TEXT PRIMARY KEY, kind TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
     created_at TEXT, updated_at TEXT);  CREATE INDEX ledger_kind ON ledger(kind, updated_at);`,
  `CREATE TABLE snapshots(key TEXT PRIMARY KEY, endpoint TEXT, fetched_at TEXT, payload TEXT);`,
  `CREATE TABLE jobs(id TEXT PRIMARY KEY, kind TEXT, status TEXT, created_at TEXT, ...); CREATE TABLE job_events(job_id, seq, event, PRIMARY KEY(job_id, seq));`,
  `CREATE TABLE notify_state(...); CREATE TABLE inbox(...); CREATE TABLE source_health(...);`,
];
// user_version 驱动迁移；首次启动从旧 JSON 导入并保留 .bak
```
收益：`ledger.ts:195-205` 自认的“非严格互斥”问题消失（SQLite 写锁）；`listRuns`/`background-jobs` 启动全量加载、`source-health` 每次重写、`events.jsonl` 全量读都变成索引查询；崩溃一致性由 WAL 保证。研究运行目录保持文件（宪法契约）。行情序列做回测时再引入 DuckDB 读 SQLite/Parquet。

### 7.3 任务队列 + 独立采集进程

```
startup.ts (supervisor, 重启退避)
 ├─ api       (Hono, 只做请求/响应，不跑定时)
 ├─ worker    (notify 调度 + 持续监测 + 收盘取数 + 后台任务；崩溃独立重启)
 │    └─ PyWorkerPool (2-4 个常驻 python, NDJSON 协议)  ← §4.1
 └─ ui        (vite preview / dev)
共享：app.db（jobs 表即队列：status=queued/running/done，lease_until 心跳，崩溃后可重领）
```
收益：HTTP 崩溃不中断盯盘与 09:25 快照（§3.1）；Python 冷启动从 ~1.8 万次/日降到个位数（§4.1）；东财节流、腾讯冷却、熔断都在 worker 内单点实现（§4.3–4.5）；chat/guided/debate 统一为队列任务 + SSE 进度（§3.4）。

### 7.4 OpenTelemetry 风格的可观测性（不必引 SDK）

先做结构化日志 + 少量指标，格式与 OTel 语义约定对齐，后续需要时再接 exporter：
```ts
// core/obs.ts
export function span<T>(name: string, attrs: Record<string, string|number>, fn: () => Promise<T>) { /* 记录 start/end/duration/error 到 logs/app.jsonl */ }
span("fetch", { "vra.endpoint": ep.id, "vra.source": ep.source, "vra.cached": 0 }, () => ...);
// 指标：event_loop_lag_ms(perf_hooks.monitorEventLoopDelay)、python_spawn_total、em_queue_depth、
//       raw_dir_bytes、scheduler_job_duration_ms{job}、monitor_coverage_gap_seconds
```
本项目收益：§4.1 的磁盘/进程问题、§5 的主线程阻塞、§4.4 的东财排队都会在 `/health` 或「运行状态」页直接可见；现有 `source-health.json` 与 monitor `gaps` 可并入同一指标面板。

### 7.5 MCP server 暴露数据端点

已有 `mcp.ts`（stdio，8 个工具：`list_endpoints`/`fetch_endpoint`/`start_research`/…），研究线程另有受控 5 工具 MCP（`finance/run_tools_mcp.ts`）。建议：
- 增加**只读**短线资源：`resource://shortline/emotion/{date}`、`resource://shortline/ladder/{date}`、`resource://intraday/{date}/{slot}`、`resource://ledger/{kind}`（只读），让用户自己的 Claude Code/Codex 直接引用盘后定稿数据，而不是每次重新取数；
- MCP 的 `fetch_endpoint` 走同一个 Hono contract 的 zod schema（§7.1），参数形状一处定义；
- 若要给远程/手机场景提供 Streamable HTTP 版 MCP，必须挂在 §2.2 改进后的 session 鉴权之后，且默认只读。

---

## 8. 附：正面设计（建议保留）

- `safePath()` 逐级禁符号链接 + realpath；`sendFile` 同 fd 校验（`api.ts:56-76`）。
- 子进程环境变量白名单（`fetchEnv`/`localSubscriptionEnv`），研究子进程不带任何 AI key；Codex/Claude 内建工具全关 + 事件流出现白名单外条目即杀进程树。
- `net_guard.ts` 连接期 DNS 校验（防 rebinding）+ 显式网段表。
- 取数 single-flight + 失败不写快照 + 端点声明的缓存上限不可被调用方放宽（`service.ts:296-331`）。
- `readBody` 超限“边读边丢”再回 413（`api.ts:108-140`）。
- 调度器：开市门、当天补跑、跨零点中断、门判定 in-flight 去重、跨进程锁（`notify.ts:705-783`）。
- 研究取消：持久 request/ack + SQLite ownership，不信 PID（`research_control.ts`）。
- 手机隧道：cloudflared 绝对路径解析 + 剔除 `TUNNEL_*`、控制 socket HMAC 签名、网关从零构造上游 header、本机专用路径前置拒绝（`remote.mjs`、`remote-gateway.mjs`）。

## 9. 量化命令备查

```bash
find orchestrator/src -name '*.ts' | wc -l                                  # 219
find orchestrator/src -name '*.ts' | xargs wc -l | tail -1                   # 49624
grep -cE 'req.method === "(GET|POST|DELETE)"' orchestrator/src/api.ts        # 68
grep -rhoE "fs\.(readFileSync|writeFileSync|existsSync|...)" --include=*.ts orchestrator/src | sort | uniq -c
grep -rhoE "throw new ServiceError" orchestrator/src | wc -l                  # 368
grep -rhoE "throw (new )?Error\(" orchestrator/src | wc -l                    # 399
grep -rho "as never" orchestrator/src | wc -l                                 # 42
grep -rn "uncaughtException\|unhandledRejection" orchestrator/src | wc -l     # 0
grep -rln 'from "zod"' orchestrator/src | wc -l                               # 10
grep -rln "ajv\|Ajv" orchestrator/src | wc -l                                # 8
grep -rn "node:sqlite" orchestrator/src                                      # 3 个文件
```
