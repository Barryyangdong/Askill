# Use Askill from Claude Code / Codex / Cursor

[Back to README](../README_en.md)

Askill provides an MCP interface. Once connected, Claude Code, Codex, Cursor, and other MCP-capable tools can fetch data through Askill (short-term endpoints included), start research runs, and read reports and evidence. Runs started this way are the same ones you see in the web pages. MCP does not read your trade journal or holdings.

Clone and set up first (for Windows, see [Install and start](install_en.md)):

```bash
git clone https://github.com/Barryyangdong/Askill.git Askill
cd Askill
scripts/setup
```

Then run these from the repository folder (in Windows PowerShell, replace `"$(pwd)/orchestrator/src/mcp.ts"` with `"$PWD\orchestrator\src\mcp.ts"`).

Claude Code (add `-s user` to make it available in every folder):

```bash
claude mcp add Askill -- node "$(pwd)/orchestrator/src/mcp.ts"
```

Codex:

```bash
codex mcp add Askill -- node "$(pwd)/orchestrator/src/mcp.ts"
```

Cursor: add the following to `~/.cursor/mcp.json` (or to `.cursor/mcp.json` inside one project) and replace the path with your repository location. If Cursor says it cannot find node, replace `"node"` with the full path printed by `which node`.

```json
{
  "mcpServers": {
    "Askill": {
      "command": "node",
      "args": ["/path/to/Askill/orchestrator/src/mcp.ts"]
    }
  }
}
```

Things you can ask once it is connected:

- "Use vibe-astock to get the short-term sentiment readings and first-board names for October 9, 2026."
- "Use vibe-astock to pull the latest broker reports and consensus estimates for 600519."
- "Use vibe-astock to run a research job on 300308, then list the valuation numbers and their sources."

There are 8 tools: 7 read-only (endpoint list, fetch, run status, report, evidence, run list, knowledge file) and 1 that starts a research run (A-shares only for now). The server sends usage instructions when a client connects, and every error says whether retrying will help and what to do next.

- Research runs use this computer's **backend default AI source**; the choice made on the "Connect AI" page does not count. Set `provider.profile` in `.local/config.json` (for example `cli-claude`), or pass an environment variable when adding the server, such as `claude mcp add Askill -e VRA_PROVIDER=cli-claude -- node …` or `codex mcp add Askill --env VRA_PROVIDER=cli-codex -- node …`. Research uses the selected AI's quota.
- Fetching data and reading reports and evidence need no AI.
