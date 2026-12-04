# 开发与测试

[返回 README](../README.md) · 验证分层与真实联调见 [development-validation.md](development-validation.md)

## 工作方式

```text
本地浏览器工作台
首页 · 盯盘 · 情绪复盘 · 交易日志 · 每日复盘 · 产业资讯 · 产业研究 · 个股深挖 · 回测 · 研报库
        │
        ▼
投研层
203 个数据端点 · 短线读数与对账 · 六阶段研究流程 · calc · validator · 报告归档
        │
        ▼
本地 Agent 运行时（Local Agent Runtime）与模型供应商（Model Provider）
按用户所选来源路由（不是串联运行，也不互相回落）
├─ Claude 订阅 → 本机 Claude Code CLI
├─ Codex 订阅 → 本机 Codex CLI（用户自己的 ChatGPT 登录）
├─ WorkBuddy / CodeBuddy → 本机 CodeBuddy Code CLI
└─ 模型 API → Chat Completions（由产品在本机跑工具循环）
```

三级约束，不只依赖提示词：

<table>
<thead>
<tr><th nowrap>层</th><th>组成</th><th>作用</th></tr>
</thead>
<tbody>
<tr><td nowrap>提示层</td><td><code>methodology/constitution.md</code>（研究宪法）+ <code>.agents/skills/</code> + <code>calc/SPEC.md</code></td><td>定义金融研究纪律、研究流程与计算函数契约，所有 AI 来源一视同仁</td></tr>
<tr><td nowrap>执行层</td><td>受控工具白名单 + 收工检查</td><td>研究阶段只开放 5 个受控工具，订阅 CLI 关闭全部内建工具；产物缺失或校验不过就退回去接着修</td></tr>
<tr><td nowrap>编排层</td><td>orchestrator + validator + calc + gate</td><td>强制阶段、证据引用、确定性计算和合规边界；AI 复盘和周报里的每个数字、证据编号由程序逐个核对</td></tr>
</tbody>
</table>

v2.0.0 起不再内置 Codex Harness：三家订阅直接调用使用者本机的官方 CLI，模型 API 直接走 Chat Completions，执行层与编排层由产品自己实现。

## 项目结构

| 路径 | 作用 |
|---|---|
| `desktop/` | React + Vite 本地浏览器 UI |
| `orchestrator/` | Agent 编排、validator、API、MCP、对话、资料库与报告归档 |
| `orchestrator/src/finance/shortline/` | 短线读数、盯盘、AI 复盘与周报、明日验证、涨停样本、结构变化、从旧版导入 |
| `orchestrator/src/finance/journal/` | 交易日志：按轮次切分、情绪环境与板位、风险与纪律、复查、模式卡 |
| `backtest/` | 确定性回测引擎与工具入口 |
| `calc/` | 确定性计算库 |
| `datasources/` | 数据端点注册表、目录和健康巡检 |
| `.agents/skills/` | 金融研究流程与取数工具 |
| `providers/` | 模型供应商模板，不包含密钥 |
| `methodology/` | 研究宪法（`constitution.md`），研究线程的最高纪律 |
| `AGENTS.md` | 部署、接口与维护说明 |
| `scripts/` | 安装、启动、初始化与体检 |
| `.local/` | 用户私有数据、配置、报告、交易记录、访问口令和运行产物；已 gitignore |

和 Vibe Research 共用的部分照它的结构放，方便以后合并它的修复；产品名、仓库地址和端口集中写在 `orchestrator/src/brand.ts` 和 `desktop/src/verticals/finance/lib/brand.ts`。

## 命令行运行一次研究

Windows PowerShell：

```powershell
node orchestrator/src/run.ts `
  --symbol 300308 `
  --market SZ `
  --provider cli-claude `
  --python "$PWD\.venv\Scripts\python.exe"
```

macOS / Linux：

```bash
node orchestrator/src/run.ts \
  --symbol 300308 \
  --market SZ \
  --provider cli-claude \
  --python "$(pwd)/.venv/bin/python" < /dev/null
```

`--provider` 指定这次研究用的 AI：`cli-claude` / `cli-codex` / `cli-codebuddy` 用本机已登录的订阅，`deepseek` 等模板 id 用模型 API
（key 从模板声明的环境变量读，如 `DEEPSEEK_API_KEY`）。不传就用后台默认（`.local/config.json` 的 `provider.profile` 或环境变量
`VRA_PROVIDER`），都没有会直接报错，不会替你选。

所有平台、所有 AI 来源都只走受控工具：研究线程没有 Shell、没有网络、没有写目录权限，只能通过受控工具读取净化后的运行文件、
调用确定性计算并写当前阶段产物。

完整研究耗时取决于取数范围、模型响应与校验重试，可能需要数十分钟或更久，不承诺固定时长。进度会持续显示，结果写入 `.local/runs/<run-id>/`。
退出码：`0` complete、`2` incomplete/stale、`3` failed。

港股、美股把 `--symbol` / `--market` 换成 `--symbol 00700 --market HK` 或 `--symbol AAPL --market US`；港美股必须传 `--market`。

## 研究运行产物

- `report.md`：最终研究报告。
- `evidence.json`：本轮使用的证据，每条保留来源、资料期和原文引用。
- `calculations.json`：派生数字的输入、函数和计算 DAG。
- `conflicts.json`：跨来源冲突，不静默取舍。
- `manifest.json`：所用 AI 来源与执行保障等级、模型、版本、阶段、状态、资料召回和运行清单。
- `viewer.html`：在浏览器里查看证据与报告。

## 回归检查

```bash
npm run typecheck --prefix orchestrator
npm test --prefix orchestrator

npm run typecheck --prefix desktop
npm test --prefix desktop
npm run build --prefix desktop

.venv/bin/python -m pytest calc/tests -q
.venv/bin/python -m pytest backtest/tests -q
.venv/bin/python -m pytest .agents/skills/data-access/scripts/tests -q
```
