# 后端稳定性 / 性能 / 安全修复（fix/backend）

工作树：`/home/claude/wt/backend`，分支 `fix/backend`，基于 `45f793e`。共 12 个提交，没有 push。
依据：`/home/claude/review/C-backend.md`，以及 `E-ai-eng.md` 的 A2、A5 两节。

## 一、测试结果（前后对比）

| 套件 | 修复前（基线） | 修复后 |
|---|---|---|
| orchestrator `npm test` | 1695 个：1645 通过 / **12 失败** / 38 跳过 | 1740 个：1691 通过 / **10 失败** / 39 跳过 |
| desktop `npm test` | 644 个：642 通过 / 2 失败 | 648 个：644 通过 / 4 失败（见下方说明） |
| orchestrator `npm run typecheck`、desktop `tsc --noEmit` | 通过 | 通过 |
| pytest `test_trade_calendar_recovery.py` | 通过 | 通过（新增断言） |

- orchestrator 剩下的 10 个失败，与基线中的环境失败一一对应：236/243、533/541、972/973→981/982、1548、1552、1575、1576、1579、1639。原因是缺 `.venv/bin/python`，以及以 root 身份运行导致权限和符号链接相关的预期不成立。**没有新增失败。**
- 基线里的两个真失败已修复：#911（对话闸门透传）、#981（`is_private` 规则）。
- 新增的 1 个跳过：worker 内存超限测试。原因是本环境 `NODE_OPTIONS=--max-old-space-size=8192`，这个进程级参数会让 worker 的堆上限失效。去掉 `NODE_OPTIONS` 单独跑，这条测试通过。
- desktop 剩下的 4 个失败：
  - 163、232 是基线里就有的失败。
  - 247（lan_proxy）、329（observation_plan_browser）在全量跑时报 `Port 5173 is already in use`。全量跑期间另有代理在其他工作树跑 vite，我判断是端口冲突。这两个文件单独重跑都通过。
- 日志：`/home/claude/work/baseline-orchestrator.log`、`after-orchestrator.log`、`baseline-desktop.log`、`after-desktop.log`。
- 注意：`npm test` 不加 `setsid` 跑时，整个 npm 会被 SIGTERM 中途杀掉，原因可能是某个测试杀了进程组。用 `setsid` 跑就能正常结束。

## 二、修了什么（按任务编号）

1. **P0 API 崩溃自动重启**（`97bf454`）
   - 新增 `src/supervisor.ts`（ChildSupervisor）：非 0 退出、被信号杀死、起不来，都按 1s/2s/4s…（上限 30s）重启。连续 5 次失败才放弃，并给出明确提示后关闭页面。稳定运行 60s 后，连续失败计数清零。退出码 0 仍然视为正常收工。
   - 启动等待期间，API 崩溃也交给守护器处理。
   - 新增 `src/process_guards.ts`：
     - unhandledRejection：脱敏记日志，不退出；
     - uncaughtException：记日志 → `server.close` 停止接新请求、停后台服务 → 以 70 退出（3s 内关不完就强退），交给守护器重启。
2. **P0 原始响应保留策略**（`e265600`）
   - 新增 `src/raw_retention.ts`，只处理 `<数据根>/mcp/*/raw/`：
     - 仍被取数快照引用的文件一律保留（页面读缓存时要解析它们，比如 K 线）；
     - 其余文件超过 7 天就删；
     - 总量超过 2 GB 时从最旧的删起。
   - 不跟随符号链接，不碰 `runs/*/raw`，全程异步 IO。
   - API 启动 30s 后清理一次，之后每天一次。
   - 配置：`VRA_RAW_RETENTION_DAYS`、`VRA_RAW_MAX_MB`、`VRA_RAW_RETENTION=off`。README 已写明。
3. **P0 降低高频取数的进程启动次数**（`1157ee4`）
   - 新增 `finance/shortline/calendar_cache.ts`：今天的交易日历事实按 dataRoot+日期缓存在进程内，`session_phase` 按北京时间在本地算，规则与 py 端一致。
   - `fetchTodayCalendar` 命中缓存时不再启动 Python。盯盘和全市场扫描原来每 30s 各起一次进程，现在每天约 1 次。
   - 只缓存“真今天”的成功结果。取数器的 `extra` 里新增 `trading_dates`。
   - 常驻 Python worker 这一轮没做，原因和设计见第三节。
4. **P1 收盘取数跨日补取**（`a08cd4e`）
   - 新增 `finance/shortline/close_backfill.ts`。判断依据是快照：最近 5 个交易日里，6 个收盘端点的快照都存在，且取数时间在当天 15:00 之后。缺哪个补哪个。
   - 触发时机：
     - 调度每一拍顺带检查：启动后第一拍就查，30 分钟最多一次，交易时段不做；
     - 当天收盘取数完成后再触发一次。
   - 在后台执行，不阻塞调度拍；同一时刻只跑一份；总时长上限 15 分钟。
   - 超过约 28 天东财保留期的日子只记缺口。同一天补 3 次仍不全，也记缺口，不再重试。
   - 状态存在 `<数据根>/shortline/close-backfill.json`。
5. **P1 LAN 鉴权与“仅本机”统一**（`7654fd8`、`08932cd`）
   - 后端：新增 `src/request_origin.ts`（`isRemoteRequest` / `envForRequest`），替换 api.ts 里不一致的写法：handoff、match、player_sync、`codebuddy/path`、`settings/*`。后两处以前只看 `VRA_REMOTE`，局域网客户端可以改。
   - 页面服务器：新增 `desktop/access-mode.ts`，把暴露方式和“是否本机客户端”统一到一处，替换 vite.config.ts 里三处 lan/remote 判断。
   - LAN 模式装上远程模式的口令门和来源校验：
     - 非回环设备需要用终端打印的局域网链接兑换会话；
     - 本机回环直接放行；
     - 口令缺失时，局域网和远程模式都直接报错。
6. **P1 远程会话 cookie**（`a40a182`）
   - 新增 `src/access_sessions.ts`：cookie 改为 `v1.<sid>.<签发时刻>.<HMAC>`，签名密钥是 HMAC(服务端密钥, SHA-256(口令))，30 天服务端过期。cookie 里不再有口令原文。
   - 撤销全部会话：`node orchestrator/src/access_sessions.ts revoke`。效果是换掉 `<数据根>/access-sessions.key`，页面服务器 2 秒内生效，不用重启。换口令（`--rotate-access`）也会让所有会话失效。
   - 旧版本发出的“口令即 cookie”会被认一次，并当场换成会话 cookie。
   - 一次性兑换码方案这一轮没做，原因和设计见第三节。
7. **P2 常量时间比较**（`30f01ce`）：`tokenEquals`（先 SHA-256 再 `timingSafeEqual`）用于 Bearer、`/login?token=`、API cookie 三处。
8. **P1 PDF/DOCX 放进 worker_threads**（`8fed9f9`）
   - 提取代码移到 `src/report_extract.ts`，worker 入口是 `src/report_extract_worker.ts`。
   - 上限：超时 60s（`report_parse_timeout`）、堆 512MB（超限报 `report_parse_failed`）、PDF 最多 2000 页（超出部分截断并标 `truncated`）。
   - worker 中途崩溃时报错，主线程不受影响。worker 起不来时，退回当前线程提取。
9. **P1 研究阶段 429/5xx 退避重试**（`35e7c3a`）
   - `DirectTransportError.retryAfterMs` 会解析 `Retry-After`。
   - `engines/transport_retry.ts` 只重试 429/5xx，最多 3 次。有 `Retry-After` 就按它等（要求超过 120s 就不等），否则 1s·2^i 加抖动，上限 30s。等待中可以取消。
   - 工具循环和收尾那一轮都包上了重试，每次重试写一条 `direct.request_retry` 事件。仍失败就按原逻辑报错。
10. **P2 后台任务记录清理**（`e13afe3`）
    - 启动时和每个任务结束时清理：已结束且超过 30 天、或者超出 200 条的最旧记录，连同 `.events.jsonl` 一起删。运行中的任务不动。
    - 配置：`VRA_JOB_RETENTION_DAYS`、`VRA_JOB_RETENTION_MAX`。
11. **两个真失败测试**（`41467ce`）
    - #981 是误报：`resolve-workspace.py:86` 用的是 `PureWindowsPath(p).is_reserved()`，这是判断 Windows 保留文件名的方法，不是 ipaddress 的属性。规则正则改成只匹配不带括号的属性访问，并把这个写法加进 good 样例。
    - #911：`light_chat.ts` 实际上早就透传了 `numberGate`，是源码正则太死板。已放宽断言，并新增行为测试，确认 `lightChatTurn` 会把开关交给 `chatSend`。

## 三、没修 / 只做了一半，以及后续设计

### 常驻 Python worker（任务 3 的后半，这一轮没做）
没做的原因：现在每次取数是一个独立进程，`fetchEnv` 只把**该端点声明的那一个** `auth_env` 注入进去，这是安全边界。常驻 worker 会让多个端点共用同一进程的环境和模块状态。另外，各取数脚本的入口是 argparse `main()` 加 `sys.exit` 加模块级状态（比如 requests Session、冷却表），要逐个审过才能安全复用。

下一轮的设计：
- `fetch_endpoint.py --serve`：stdin/stdout NDJSON，每行一个请求 `{id, endpoint, symbol, args, out_dir}`，响应 `{id, envelope, exit_code, stderr_tail}`。在 worker 里用 `contextlib.redirect_stdout`，并捕获 `SystemExit` 来复用现有 `main()`。
- 只让**不需要 auth_env 的端点**走 worker；需要凭据的端点、legacy 脚本、研究编排，仍然走逐次 spawn。
- Node 侧 `PyWorkerPool(2)`：请求级超时到了就杀 worker 重建；worker 异常、协议错误、单请求超时时，退回 `runFetchProcess`，single-flight 和快照逻辑不变。
- 好处之一：腾讯多入口冷却、`_RateLimiter` 等进程内状态在 worker 里会自然生效（对应审查 §4.3）。
- 测试：协议往返、worker 崩溃后回退、超时杀进程、环境不串（有 auth_env 的端点绝不进 worker）。

### 链接 #fragment 一次性兑换码（任务 6 的后半，这一轮没做）
没做的原因：会改变“同一条链接 30 天内可以在新浏览器上重复使用”的产品约定。会受影响的有：startup 打印的链接、`skills/askill/scripts/remote.mjs`、README、AGENTS 的部署流程和对应测试。改动面超出这一轮“低风险”的范围。

设计：
- `--remote` 启动时生成短期兑换码（128 bit，TTL 可配，默认 24h，单次使用）。存放在 `<数据根>/access-codes.json`，只存 SHA-256。
- 链接改为 `https://host/#code=<码>`。fragment 不会发给服务器，也不进代理日志或链接预览。
- 口令门对没有会话的页面请求，返回一个内联脚本的小页面：读 `location.hash`，`POST /__askill/redeem {code}`，成功后由服务端下发会话 cookie，再 `location.replace('/')`。
- 兑换接口要求 POST、同源、JSON，失败返回 401，并加简单限速。
- 保留 `?access=<口令>` 作为部署者自用的长期入口。
- `remote.mjs` 也改成 fragment。

### 其他
- 局域网模式下 Windows 的 `start.ps1` 没改。口令由 vite 配置在加载时生成并打印，行为与 POSIX 一致，但没在 Windows 上实测。
- `startup.ts` 的健康探针仍用 `Cookie: <口令>`（走旧 cookie 兼容路径）。下一轮可以改成先 `?access=` 兑换。
- 审查里其他 P1/P2（东财 Node 侧优先队列、熔断、source-health 合并写、SQLite 迁移、拆 service.ts 等）按约定这一轮不做。

## 四、可配置项汇总（新增）
- `VRA_RAW_RETENTION_DAYS`（7）、`VRA_RAW_MAX_MB`（2048）、`VRA_RAW_RETENTION=off`
- `VRA_JOB_RETENTION_DAYS`（30）、`VRA_JOB_RETENTION_MAX`（200）
- `node orchestrator/src/access_sessions.ts revoke`：撤销全部远程 / 局域网会话
