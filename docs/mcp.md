# 在 Claude Code / Codex / Cursor 里调用短线王

[返回 README](../README.md)

短线王 提供 MCP 接口。接上以后，在 Claude Code、Codex、Cursor 等支持 MCP 的工具里可以直接用 短线王 取数（包括短线端点）、发起研究、读报告和证据；研究结果和页面里看到的是同一份。MCP 不读交易日志和持仓。

先克隆并安装（Windows 见[安装与启动](install.md)）：

```bash
git clone https://github.com/Barryyangdong/Askill.git Askill
cd Askill
scripts/setup
```

然后在仓库目录里运行（Windows PowerShell 把 `"$(pwd)/orchestrator/src/mcp.ts"` 换成 `"$PWD\orchestrator\src\mcp.ts"`）。

Claude Code（想在所有目录都能用，加 `-s user`）：

```bash
claude mcp add Askill -- node "$(pwd)/orchestrator/src/mcp.ts"
```

Codex：

```bash
codex mcp add Askill -- node "$(pwd)/orchestrator/src/mcp.ts"
```

Cursor：在 `~/.cursor/mcp.json`（只给某个项目用就放项目里的 `.cursor/mcp.json`）加入下面这段，路径换成你的仓库位置。Cursor 提示找不到 node 时，把 `"node"` 换成终端里 `which node` 输出的完整路径。

```json
{
  "mcpServers": {
    "Askill": {
      "command": "node",
      "args": ["/你的路径/Askill/orchestrator/src/mcp.ts"]
    }
  }
}
```

接好后可以这样问：

- 「用 Askill 取 2026-10-09 的短线情绪读数和首板名单」
- 「用 Askill 查 600519 最近的券商研报和机构一致预期」
- 「用 Askill 给 300308 跑一次研究，跑完把估值部分的数字和出处列给我」

共 8 个工具：7 个只读（端点列表、取数、研究状态、报告、证据、研究列表、知识档案），1 个发起研究（目前只支持 A 股）。连接时会附上使用说明；出错时会写明能不能重试、下一步怎么做。

- 发起研究用这台电脑的**后台默认 AI 来源**，页面「接入 AI」里的选择不算：在 `.local/config.json` 写 `provider.profile`（如 `cli-claude`），或者添加时带上环境变量，例如 `claude mcp add Askill -e VRA_PROVIDER=cli-claude -- node …`、`codex mcp add Askill --env VRA_PROVIDER=cli-codex -- node …`。研究会消耗所选 AI 的额度。
- 只取数、读报告和证据不需要 AI。
