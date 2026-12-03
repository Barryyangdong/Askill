# 本机 API 与后台进程拆分（2026-12-03）

对应审查 C-backend §3.1（P0-R1：API 崩溃 = 整个产品停机、盯盘与 09:25 快照中断）与 §7.3（独立采集进程）。分支 `worker-split`，基于 `round-2026-12`。

## 1. 现在的进程形态

```
startup.ts（启动器，macOS / Linux）
 ├─ api     orchestrator/src/api.ts     只处理 HTTP，不起任何定时器或后台循环      ← ChildSupervisor
 ├─ worker  orchestrator/src/worker.ts  定时任务调度 + 已注册的后台服务，不监听端口  ← ChildSupervisor
 └─ ui      vite（dev / preview）
```

- 启动器给 API 和 worker 同一份 `apiEnv`（远程模式下同样拿不到访问口令），并带上 `VRA_BACKGROUND_PROCESS=separate`。
- 两个守护器各自按 1s、2s、4s…（上限 30s）退避重启，互不牵连：
  - API 崩溃：只重启 API，worker 里的调度和监测不停；
  - worker 崩溃：只重启 worker，页面照常可用，监测页如实显示「后台进程未在运行（正在自动重启）」，恢复后照旧记一段覆盖缺口，不补造异动；
  - worker 连续 5 次失败放弃：只打一行说明（定时任务和持续监测暂停、页面仍可用），不关页面；
  - API 放弃、正常收工、退出码 75（更新完成）：与以前相同，由关停监视器处理，75 仍整套重启；
  - Ctrl+C / SIGTERM / SIGHUP：先让两个守护器停止重启，再结束页面、API、worker 三棵进程组。
- worker 收到 SIGTERM / SIGINT：停调度、停后台服务、关常驻取数进程池，以 143 退出（单独被杀时守护器会拉起，整套关停时守护器已先停）。未捕获异常同 API 一样走 `installProcessGuards`。
- 没有 `VRA_BACKGROUND_PROCESS=separate` 时仍是单进程（API 进程里跑调度和后台服务），这是 Windows `scripts\start.ps1`、直接运行 `api.ts`、测试里 `createApiServer` 的形态，行为与以前一致。

## 2. 搬到 worker 的内容

| 内容 | 位置 | 说明 |
|---|---|---|
| 定时任务调度（每分钟一拍） | `notify.ts startScheduler` | 盘前提醒、收盘取数、收盘摘要、自选变化、判据到期 |
| 每拍钩子 | `finance/schedule.ts beat` | 盘中快照（含 09:25）、最近 5 个交易日收盘补取与情绪历史预热 |
| 持续监测两个循环 | `finance/shortline/monitor.ts` | 盯盘轮询 + 异动判断、判据观察、模式观察、全市场覆盖采集 |
| 原始响应保留清理 | `raw_retention.ts` | 双进程形态下只在 worker 注册 |
| 常驻取数进程池 | `service.ts` | 两个进程各有一个池，各自关停时关掉 |

没有搬：`BackgroundJobs`（对话、辩论、引导等由页面请求发起、进度在请求进程里读）仍在 API 进程。它们要搬得先做审查 §3.4 的统一任务队列。

## 3. API 怎么拿到 worker 的状态

不开新端口、不加 IPC，全部经数据目录的文件，「对方还活着吗」用 SQLite 内核锁判断（`process_ownership.ts`，持有者进程退出或被强杀时内核立即释放，不靠 PID、不靠超时）。

| 页面看到的 | 以前（进程内存） | 现在 |
|---|---|---|
| 定时任务是否在运行 | `schedulerTimer !== null` | 调度器持有 `notify/scheduler.owner`，API 用 `ownershipHeld` 探测 |
| 某个任务正在运行 | 进程内 `running` 集合 | 运行时持有 `notify/running-<id>.owner`；另一进程在跑同一任务时手动运行返回 `notify_busy`，页面不会误标「中断」 |
| 收件箱 / 任务状态读改写 | 进程内排队 | 进程内排队 + `ledger.withLock` 文件锁（两个进程都会写收件箱） |
| 持续监测开关 | 进程内状态 | API 写 `monitor-control.json`，循环每轮读 |
| 持续监测运行状态 | 进程内状态 | 循环写 `monitor.json`，API 读；循环所在进程持有 `monitor-loop.owner`，不在时如实说明 |
| 盯盘实时结果 | 页面请求自己轮询，与监测循环共用进程内状态 | 循环每轮写 `shortline/watch-live.json`（0600），API 在结果新鲜、同一天、台账未变时直接返回；否则自己取数但**不判异动**，异动从当天归档读 |
| 全市场覆盖、形态实验用的报价 | 进程内状态 | API 按 `market-scan.json` 的修改时间重新读；异动从当天归档读；循环在别的进程时手动刷新不重复判异动 |

单进程形态下这些文件照写，读的时候直接用内存。

监测循环同一数据目录只跑一份：拿不到 `monitor-loop.owner` 时每 5 秒重试（更新后整套重启，旧 worker 还没退干净时新 worker 先等着）。

节流：数据源串行锁、最小间隔、入口冷却本来就在进程外的共享文件里（`common.py` / `shared_throttle.py`），两个进程池之间同样成立；池大小仍各自受 `VRA_PYWORKER_SIZE` 限制。

## 4. 崩溃隔离的实测（本机，非默认端口 5970/8790，工作树内临时数据目录）

`node orchestrator/src/startup.ts --prebuilt --no-open --port 5970 --api-port 8790`（页面用占位 dist，不碰主检出的 vite 缓存），开启持续监测后：

1. `kill -9` API：守护器 1 秒后拉起新 API（新 pid）；worker pid 不变，`monitor.json` 的 `last_at` 持续前进、`started_at` 不变、没有新缺口；新 API 立即读到监测状态。
2. `kill -9` worker：API pid 不变；1 秒内页面显示「后台进程未在运行（正在自动重启）」；新 worker 起来后监测继续，`interruptions` 加 1，缺口记为「服务重启，期间未覆盖」（约 4 秒）；定时任务状态显示在运行。
3. 页面关闭监测：worker 下一轮读到开关并停下，`monitor.json.enabled=false`。
4. 对启动器发 SIGINT：页面、API、worker 全部退出，启动器退出码 0，没有残留的 `fetch_endpoint.py --serve`。
5. 盯盘请求在监测开着时约 50 ms 返回（直接用 worker 那一轮结果）。

## 5. 测试

- 新增 `orchestrator/test/worker_split.test.ts`（12 例）：假子进程测守护器接线（worker 崩溃不动 API、API 崩溃不动 worker、75 整套重启、worker 放弃不关页面、关停两个都停）；worker 按拍跑定时任务、停后不再有拍、`VRA_SCHEDULER=off`；双进程形态下 `createApiServer` 不启动任何后台服务；用真子进程持锁测跨进程所有权、任务互斥、监测与盯盘的文件交接（含不重复判异动及单进程对照）。
- 跑过（逐个文件串行）：worker_split、startup、supervisor、update_apply、schedule、notify、shortline_watch、core_purity、process_guards、market_patterns、schedule_watch_job、api_shutdown、pyworker、mode_studio、observation_rules、knowledge_viewer、askill_observation_flow；`npm run typecheck` 通过。没有跑全量套件。

## 6. 没验证 / 遗留

- Windows：第二轮已改为经后端守护进程运行（见第 7 节），第三轮接住更新后重启（见第 8 节），真 Windows 仍未实测。
- 远程模式、LAN 模式、免安装包（macOS 的 `start-portable.sh` 走 `scripts/start --prebuilt`）走同一启动器，代码路径已覆盖，但只实测了本机 `--prebuilt` 模式。
- 更新后整套重启（退出码 75）只由单元测试覆盖，没有端到端实测。
- 模式工作室、条件核验、盘中快照状态的跨进程读改写竞态：第二轮已修（见第 7 节）。
- `ledger.withLock` 自述的「回收死锁时有窗口」仍在（只在持有者崩溃后回收时出现）；现在确实有两个常驻进程写台账（worker 的判据观察会写 criterion），根治仍是审查 §7.2 的 SQLite 迁移。
- `watch-live.json` 含自选 / 持仓的价格与涨跌（不含股数、成本），权限 0600，只在本机数据目录。
- 两个进程池同时存在时，Python 常驻进程最多 2×3 个（以前 3 个）；对外并发仍受共享节流文件约束。

## 7. 第二轮（分支 `worker-split-2`）

### 7.1 Windows 也拆成两个受守护的进程

- 新增 `orchestrator/src/backend_supervisor.ts`：复用 `startup.ts` 的 `superviseBackend`，拉起 `api.ts` 与 `worker.ts`（都带 `VRA_BACKGROUND_PROCESS=separate`、`windowsHide`），各自按退避重启。API 放弃重启或正常收工时，它带同样的退出码结束并关掉后台进程；Ctrl+C / 关闭信号先停重启再结束两个子进程；后台进程放弃只打一行说明。
- `scripts/start.ps1` 只改了一行：原来直接起 `api.ts` 的 `Start-Process` 换成起 `backend_supervisor.ts`（端口、`--host 127.0.0.1` 不变）。端口选择与回退、页面进程、就绪检查、进程树记录与清理（`$apiTree` 会收进它的子孙）、`CODEBUDDY_BIN` 等环境变量都照旧。`start.cmd`、免安装包的 `start-portable.ps1` 都经 `start.ps1`，不用改。
- （第三轮已改：守护进程接住更新后的重启，见第 8 节。）
- 验证：`test/backend_supervisor.test.ts`（参数、子进程环境、崩溃隔离、API 放弃时收尾、关停、ps1 接线）。macOS 上直接运行守护进程实测：强杀 API、强杀后台进程都各自 1 秒后重启，另一方 pid 不变；SIGINT 后全部退出。**真 Windows 未验证**（Ctrl+C 在控制台进程组里的传递、`taskkill /T` 清理新增的一层进程，都需要在 Windows 上跑一次）。

### 7.2 跨进程读改写竞态

新增 `process_ownership.withOwnershipLock(file, fn)`：基于 SQLite 内核锁的同步互斥，持有者进程一退出（含被强杀）就释放，没有按年龄回收的窗口；不可重入。没有改台账锁（另有分支在迁 SQLite），notify 的收件箱锁也从 `ledger.withLock` 换成了它，不再依赖台账锁。

| 地方 | 以前 | 现在 |
|---|---|---|
| `mode-studio.json` | 开头读一次、await 之后写回；两个进程各写各的会丢 | 每次读改写都在 `mode-studio.json.owner` 锁内，读锁内最新内容 |
| 模式「观察」 | 进程内 `running` 集合，跨进程看不到 | `mode-studio-observe.owner` 标记；手动观察遇忙返回 `mode_busy`；后台定时观察遇忙这一轮让出，不记尝试、不记失败 |
| 条件核验 `observation-notices.json` / `observation-checks.json` | 进程内 `active` 集合 | 整轮持 `observation-eval.owner`，别处在评估就跳过；临时文件名带 pid |
| 盘中快照取数 | 进程内去重 | 同一天同一时点跨进程持 `shortline/intraday/.locks/<日>-<时点>.capture.owner`，另一进程在存时手动补存直接说明在忙、不取数，定时那一拍跳过 |
| 盘中快照 `status.json` | 无锁读改写 | 锁内读改写；快照文件已存在时，晚到的失败 / 跳过不再盖掉「已存」 |

验证：`test/cross_process_races.test.ts`（6 例，真子进程）：两个进程同时各存 150 条规则 / 各写 150 次状态都不丢（临时去掉锁跑过，会丢：规则只剩 116 条、状态测试失败）；持锁时手动观察说明在忙、后台观察让出；条件核验在别处评估时跳过（对照：锁释放后真去取数）；快照手动补存在别处存时不取数；强杀持有者后锁立即可用。

## 8. 第三轮（分支 `worker-split-3`）：Windows 一键更新后自动重启

- `backend_supervisor.ts`：API 以 75 退出（一键更新装好新代码后的约定）时，不结束守护进程，而是先结束旧的后台进程并等它退出（最多 10 秒），再用新进程拉起 API 与后台进程，新一代读到新代码；之后的崩溃隔离、退避重启照旧；重启途中收到关停就不再拉起。
- 子进程环境带 `VRA_LAUNCHER_RESTART=backend`（macOS / Linux 启动器仍是 `1`，表示整套重启）。`update_apply.launcherRestart()` 解析它：`1` → 整套，`backend` → 只能换后端。
- 页面服务器（`start.ps1` 起的 vite 或 `--prebuilt` 的静态服务）不在守护范围、不重启。vite 开发模式下页面源码改动会热更新；但 `desktop/package.json` / `desktop/package-lock.json` 变了时需要重新装依赖并重启 vite，在 PowerShell 启动器里做风险太大，所以这种情况仍报「手动」，横幅写明「页面用到的依赖有变化：请关掉启动窗口，再重新运行启动命令。」其余情况（含只有后端依赖变了，新进程直接用新装的依赖）报「自动」，页面照常轮询到新版本后刷新。
- 局限：守护进程自身（`backend_supervisor.ts`）仍是旧代码，下次手动启动才换；它的逻辑很薄，一般无影响。`--prebuilt` 模式下页面静态文件是否随更新重建，沿用 `update_apply` 原有逻辑，本轮未改。
- 验证：`test/backend_supervisor.test.ts`（75 退出 → 先杀旧后台进程、等退出、起第二代，不走退避；新一代崩溃仍只重启自己；再更新一次得第三代；关停结束最新一代；重启途中关停不再拉起）、`test/update_apply.test.ts`（Windows + backend：自动；只后端依赖变：自动；页面依赖变：手动并带原因；Windows 无声明：手动；POSIX 整套：页面依赖变也自动；`launcherRestart` 解析）。**真 Windows 未验证**，也没有端到端跑过一次真实更新。
