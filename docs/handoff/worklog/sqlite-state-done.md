# 状态数据迁 SQLite（2026-12-03）

对应审查 C-backend §3.3（P2-R4 台账锁不是跨进程互斥、P2-R6 后台任务、分层迁移表）、§P2-P2 / §P2-P3（source-health 每次重写、listRuns、events.jsonl 全量读）与 §7.2（`node:sqlite` + 版本化迁移）。分支 `sqlite-state`，基于 `round-2026-12`，已合并 `round-2026-12` 最新（Windows 守护、`withOwnershipLock`、提示词目录化）。

## 1. 新的存储

`<数据目录>/state/app.db`（`orchestrator/src/state_db.ts`）：`node:sqlite`，WAL，`busy_timeout=10000`，`PRAGMA user_version` 驱动的只追加迁移。

| 连接 | 同步级别 | 放什么 |
|---|---|---|
| `stateDb` | `synchronous=FULL` | 用户台账（每次提交都落盘） |
| `stateDbFast` | `synchronous=NORMAL` | 可重建的数据：数据源健康统计、研究列表索引 |

- 库文件先以 0600 建好（-wal / -shm 沿用其权限），`state/` 是符号链接或库文件是链接时拒绝使用。
- 写事务 `writeTx` = `BEGIN IMMEDIATE`（内核级写锁，API 与后台进程互斥），可重入（并进外层事务）。
- 两个进程同时第一次打开时切 WAL / 建表可能直接报 BUSY，打开时退避重试（10 秒内）。
- 库的结构版本比程序认识的新（降级场景之一）：拒绝打开，报 `newer_schema`，不在不认识的结构上写。

## 2. 搬进数据库的 / 留在文件里的

| 数据 | 现在 | 理由 |
|---|---|---|
| 台账（全部种类，含隐私种类） | `ledger_records` / `ledger_receipts` 表 | 两个进程都写（worker 的判据观察、收盘任务写台账），旧锁自认不是真互斥；读改写整段一个事务，出错整段回滚 |
| 数据源健康 `source-health.json` | `source_health` 表 | 每次取数整份重写；两个进程各持一份内存副本、互相覆盖计数 |
| 研究运行列表 | `run_index` 表（**只是缓存**） | 列表每次读最多 500 份清单；运行目录本身仍是文件 |
| 研究 `events.jsonl` | 仍是文件，改为只读尾部（`fsutil.tailLines`） | 研究磁盘契约（宪法 §4）的一部分 |
| 研究运行目录 manifest / evidence / report / raw | **文件，不动** | 研究磁盘契约，validator 与防篡改登记逐文件核对 |
| 其余仍用 `ledger.withLock` 的 JSON（知识库索引、登记簿 chain.jsonl、人物观察 / 资料 / 研读、条件核验追加） | 文件；锁换成内核锁 | `withLock` 现在调用 `process_ownership.withOwnershipLock`（`<target>.lockdb` 上的 SQLite 写锁），持有者被强杀立即释放，没有旧实现「判定失效 → 删锁」的竞态窗口 |
| 收件箱、监测状态、模式工作室、盘中快照状态 | 文件（另一条线已改用 `withOwnershipLock`） | 不在本次范围，避免和并行修改冲突 |
| 后台任务记录 `background-jobs/` | 文件，未迁 | 只在 API 进程里跑、已有所有权锁（单写者），已有保留策略（30 天 / 200 条）；迁它要先做 §3.4 的统一任务队列 |
| 偏好、通知设置、研究控制 | 文件，未迁 | 研究控制已用 SQLite 所有权协议；偏好与通知设置写得少，收益小 |
| 取数快照 `snapshots/`、盘中快照、情绪历史 | 文件，未迁 | 审查建议的「短期 SQLite 表」涉及取数热路径与按日文件的多处读者，风险不低，留待单独做 |

## 3. 台账的迁移与备份

第一次读写某种台账时（`importLegacy`，每次访问先 `lstat` 一次旧文件位置）：

1. 在一个写事务里：读 `ledger/<kind>.json` → 按旧版同样的规则校验（损坏就报 `corrupt`、一行不导、原文件原样留着；是链接就报 `unsafe_path`）→ 写入记录（`body` 是整条记录的 JSON 原文，键序不变，防篡改指纹不变）→ 记一条 `ledger_imports` 流水（`done=0`）→ 提交。
2. 提交后把原文件**挪进** `ledger/数据库迁移备份-<日期>/<kind>.json`，改成只读（0400），流水标 `done=1`。
3. 往同一文件夹的 `README.md` 追加一行，并打一行日志：`[台账] 已把 ledger/trade.json（N 条）迁入 state/app.db;原文件移到 …`。README 写了恢复办法和退回旧版本的办法。

- **幂等**：迁过的种类不再导入。
- **崩溃安全**：提交后、挪文件前断电 ⇒ 下次看到同一份文件（sha256 相同）且流水是 `done=0`，只补挪文件，不重复导入。
- **多进程同时首次打开**：写事务串行，后到的看到文件已挪走就什么都不做（有测试：4 个进程同时打开，只导入一次）。

之后 `ledger/<kind>.json` 又出现（按备份说明复制回来，或降级后又升级）：先把库里这种台账的现状导出到同一备份文件夹（`<kind>-导入前的数据库内容-<时分秒>.json`），再导入：

- 文件带本版导出标记 `exported_from`、或库里这种台账为空、或两边有相同 id ⇒ **整份替换**（与旧版「复制回去覆盖」同义）；
- 两边 id 毫无交集且没有导出标记（典型：降级到旧版本时从空白开始记的）⇒ **追加**，库里原有记录不丢；
- 内容与库里完全相同 ⇒ 只挪文件。

用户依赖的备份照常可用：

- 「从旧版导入」（`旧版导入备份-日期/`）、持仓迁移 / 持仓导入（`持仓迁移备份-…` / `持仓导入备份-…`）的备份改为**从库导出旧版文件格式**，导入前没有记录的种类也导出一份空文件（恢复时复制回去 = 回到空）。README 的恢复步骤改为「复制回 ledger 文件夹，再打开软件会整份替换，替换前的内容另存」。
- 交易流水导出 CSV、偏好备份走页面与接口，接口没变。

## 4. 退回旧版本（降级）

- 旧版本只认 `ledger/<kind>.json`，迁移后那里没有文件 ⇒ **旧版本里台账显示为空**（数据在 `state/app.db` 和备份文件夹里，没丢）。
- 正确做法：退回前在新版本运行 `node orchestrator/src/ledger.ts export [目标文件夹]`（不给目标就是 `ledger/数据库导出-<日期>-<时分秒>/`），退出软件，把导出的 `<kind>.json` 复制进 `ledger/`，再启动旧版本。之后再升级回来，这些文件按上面的规则整份替换导入（id 有交集）。
- 没导出就直接降级、在旧版本里记了新东西：再升级时这些新文件 id 与库里没有交集 ⇒ 追加，两边都保留。旧版本里做的**删除和修改**不会回到库里（旧版本看不到库里的记录）。
- `source-health.json` 迁移后改名 `.migrated`，旧版本会从空的观测窗口重新计，无害。`run_index` 只是缓存，旧版本不用它。

## 5. 测试

新增：

- `test/state_db_migration.test.ts`（11 例，夹具照旧版格式手写）：首次迁移（逐键一致、指纹不变、备份字节一致且只读、README、日志、库文件 0600）、幂等、崩溃恢复、按备份恢复（整份替换 + 快照）、降级后追加、损坏文件、导出与再导入、命令行导出、4 进程并发首次打开、库来自更新版本。
- `test/ledger.test.ts`：3 进程并发写同一种台账一条不丢；持锁进程被 SIGKILL 后锁立即可用、旧版 `.lock` 文件不挡；活着的持有者等满超时报 `locked`；中途出错整段回滚；库外改动按契约复核。
- `test/source_health.test.ts`：旧文件导入；3 进程并发累加不丢计数。
- `test/state_runs.test.ts`：`tailLines`；索引缓存的作废规则。
- `test/helpers/ledger_store.ts`：测试改为从库读、用触发器模拟写盘失败、直接改库模拟库外改动（防篡改核对照样报出改 / 删 / 加）。

跑过（逐个文件串行）：ledger、state_db_migration、state_runs、source_health、audit_chain、holdings、holdings_accounts、holdings_parity、va_import、journal、journal_env、journal_review、shortline_verify、shortline_review、shortline_weekly_review、service_api_mcp、assistant_ledger_privacy、assistant_tools、notify、cross_process_races、worker_split、mode_studio、observation_rules、knowledge_viewer、thermo_history、delete_run、research_cancel、deep_engine、background_jobs、guided_background、guided_tool、mentor_journal / materials / playbook_study / viewpoint / routes / trades、player_analysis_store、sec_contact、startup、core_purity；`npm run typecheck` 通过。没跑全量套件。

## 6. 没验证 / 遗留

- 没有用真实数据目录做过一次端到端启动迁移（按要求不碰主检出的 `.local/`）；迁移路径只由夹具测试覆盖。
- Windows：SQLite 文件锁与 `chmod 0400` 在 Windows 上的表现没实测；挪文件在 Windows 上若被杀毒软件占用会报错，下次访问会重试（流水 `done=0`）。
- 直接拷贝 `.local/` 做备份时，`state/app.db` 要连同 `-wal` / `-shm` 一起拷，最好在软件退出后拷（运行中拷可能得到不一致的快照）。可以考虑以后加一个「导出全部」入口。
- `run_index` 不会主动清理已被手动删掉目录的运行（行很小，按 run id 查，不影响正确性）。
- 迁移后的库外改动（直接改 `app.db`）由防篡改登记照样查出；但库文件整份被换掉时也和以前「整份重写登记簿」一样，只有保存过链头才查得出。
- 审查表里的偏好、通知设置 / 收件箱、后台任务、研究控制、监测状态、取数快照仍是文件，理由见第 2 节。
