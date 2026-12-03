# 常驻取数进程池（后端审查 §4.1 / §4.3 / §7.3）

## 做了什么

1. **常驻 Python 取数进程**：`fetch_endpoint.py --serve` 从 stdin 逐行读 JSON 请求，往 stdout 逐行写应答，信封与 argv 模式完全相同（同一个 `run_request`，同样原子写 `fetch/<端点>.json`，退出码写在应答里）。
   - 握手行 `{"ready":true,"protocol":1}`；stdin 关闭即退出（编排器被杀时不留孤儿）。
   - 处理请求时把 stdout/stderr 改到内存缓冲，源函数里的 print 不会混进协议行，尾部随应答带回（已脱敏）。
   - 源代码里的 `sys.exit`、异常、坏请求都变成应答，进程不退。
   - 每个请求可带 `env`（与进程启动时不同的那几项，`null` = 本次取消），用完恢复：效果等同 argv 模式每次的新环境，鉴权变量仍只给声明了它的端点。
   - 注册表按修改时间缓存，改了注册表不用重启。
2. **Node 侧进程池** `orchestrator/src/pyworker.ts`（Core，无行业词）：默认 3 个进程（`VRA_PYWORKER_SIZE` 1–4），每个进程同时只处理一个请求；排队上限 64；每个请求有超时、支持 AbortSignal（执行中被取消/超时只能杀掉那个进程，之后按需重启）；崩溃/起不来按 1 s 起的指数退避（上限 60 s）；处理满 500 个请求或空闲 5 分钟自动退役；stderr 按行进日志（脱敏、截断、每分钟限 30 行）；空闲时不阻止本进程退出，本进程退出时同步杀掉子进程；API 服务停止时 `closeFetchPools()`。
3. **接入点只有一处**：`service.ts` 的 `fetchEndpointCore` 改调 `runPagedFetch`，调用方（页面 `/fetch`、盯盘、全市场扫描、MCP、doctor、辩论取数）都不用改。legacy 脚本、`VRA_PYWORKER=off`、池起不来（`unavailable`）或进程崩溃/协议错时，这一次退回原来的一次一进程。研究编排走 `registry.fetchArgv`，不受影响。
4. **节流跨进程**（`shared_throttle.py`）：
   - 东财：原有的跨进程文件锁不变，仍是全局串行。
   - 官方源（SEC/FINRA/CBOE/Nasdaq 等）的 `_RateLimiter`：改成"每主机一个状态文件 + 文件锁，等待在锁内"，池内各进程之间、与研究子进程之间都守得住最小间隔（以前每个新进程从 0 计时，等于不限）。
   - 腾讯 K 线入口冷却 `_tencent_host_down_until`、新浪研报最小间隔 `_sina_report_last`：在上游生成文件 `astock_ported.py` 里，不手改；取数器导入端点模块后由 `shared_throttle.install()` 换成共享版本（行为与 dict / `[x]` 相同，读写落在状态文件）。§4.3 说的"冷却从不生效"由此修复，argv 模式也受益。
   - 状态文件放系统临时目录（与东财锁同处，macOS 按用户隔离），`O_NOFOLLOW` + 0600；读写失败退回进程内状态（=旧行为，不会更差）。测试用 `VRA_THROTTLE_DIR` 隔离（`tests/conftest.py`）。
   - 对外并发：池让同时在途的取数 ≤ 池大小（以前调用方并发多少就起多少进程），不会增加对任何源的并发。
   - 选这个方案而不是"在 Node 里按源节流"：研究编排仍是独立进程，只有进程外的共享状态才能同时管住池和研究。
5. **原始响应环形保留**：按天 7 天 / 总量 2 GB 的清理已存在（`e265600`），这次只补 §4.1 第 2 条缺的部分——`default` 会话（轮询与页面都在这）每新写约 keep/5 个原始文件，就把未被快照引用的文件压到最近 `VRA_RAW_RING` 个（默认 1000，0 关闭）。没有在 Python 里做 `raw_policy`：快照引用的原始文件页面还要解析，只有 Node 侧知道哪些被引用。快照引用表按修改时间/大小/inode 缓存，不必每次重读全部快照。

## 实测（本机，离线：代理指向 127.0.0.1:9，请求立即失败，只测进程与导入开销）

| 端点 | 一次一进程（中位） | 常驻池（中位） | 20 次合计 |
|------|------------------|----------------|-----------|
| `tx_quotes_batch`（轻模块） | 69 ms | 2 ms | 1388 → 97 ms |
| `cctv_news`（导入 astock_ported） | 198 ms | 2 ms | 4020 → 215 ms |

池首次调用含进程启动（60–180 ms），之后每次只剩协议往返。真实网络耗时不变。

## 测试

- `orchestrator/test/pyworker.test.ts`：假进程（Node 写的）覆盖复用、并发上限、超时/取消（排队中与执行中）、崩溃退避、起不来/握手超时、排队上限、环境差异下发、退役、协议错/超大应答、脱敏日志、关闭、空闲不阻止退出且父退子退。
- `orchestrator/test/fetch_pool.test.ts`：`fetchEndpoint` 连续 4 次由同一常驻进程处理；常驻进程启动后改/删环境变量即时生效；legacy、`VRA_PYWORKER=off`、不支持 `--serve` 时退回 argv；`default` 会话环形保留。
- `orchestrator/test/raw_retention.test.ts`：新增 `pruneRawRing`。
- `.agents/skills/data-access/scripts/tests/test_fetch_serve.py`：握手、同进程多请求、与 argv 模式信封一致、print/`sys.exit`/异常/坏行、请求级环境与恢复、注册表热更新、`interval_wait` 跨进程、`SharedDeadlines` 跨进程、目录不可用退回内存、不跟随符号链接、`install()` 幂等、上游属性名仍存在。

## 未验证 / 后续

- 真实行情下持续监测一整天的效果（进程数、CPU、`mcp/default/raw` 文件数）未实测；全市场扫描原来 3 路并发起进程，现在受池大小限制（默认 3），预计单轮耗时不变或更短，需在交易时段确认。
- 新浪研报间隔的"检查—等待—请求"在上游代码里没有锁，两个进程恰好同时检查仍可能并发一次（以前也有，现在窗口更小）。
- 东财锁仍在共享 `/tmp`（§2.8），本次没动；新的节流状态文件已加 `O_NOFOLLOW`。
- 常驻进程不会感知 Python 源码改动（注册表会）；开发时改了 `sources/` 需重启服务或等进程退役。
- §4.2（交易日历每 30 s 两次 baostock 登录）未处理，legacy 端点仍是一次一进程。
