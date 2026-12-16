<p align="center"><a href="README.md">简体中文</a> | <b>English</b></p>

<p align="center"><img src="assets/askill/avatar.png" width="96" height="96" alt="Askill logo: the letter K with a candlestick as its stem"></p>

# Askill · 短线王

**Turn every day's market review into homework you can check the next day.**

Askill is a local workspace for short-term review and tracking in China's A-share market, and it can plug in several Agent brains. During the session it tracks auction strength, price spikes, and how sentiment moves through the day. After the close it lays out the board ladder, promotion rates, theme rotation, and money flows on one screen. Write your read as a condition, and it is checked automatically at the next close. Every number is computed by the program from public data; AI only interprets it, and each figure it writes has to survive a check.

![Askill immersive review board: today's verdict, board ladder, theme strength, promotion funnel, and how yesterday's limit-up stocks did, on one screen](assets/askill/market-immersive.webp)

[Install](#install) · [Screenshots](#screenshots) · [Import the WorkBuddy skill](#workbuddy-skill) · [Documentation](#documentation)

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <a href="CHANGELOG.md"><img alt="Source version v2.10.0" src="https://img.shields.io/badge/source-v2.10.0-F35D2B"></a>
  <img alt="China A-shares, short-term" src="https://img.shields.io/badge/market-China%20A--shares-c92a2a">
  <img alt="206 data endpoints" src="https://img.shields.io/badge/data-206%20endpoints-2f9e44">
  <img alt="AI: Claude Code, Codex, WorkBuddy, or a model API" src="https://img.shields.io/badge/AI-Claude%20Code%20%7C%20Codex%20%7C%20WorkBuddy%20%7C%20API-black">
</p>

The product UI is in Chinese.

## Screenshots

The workspace after the close on November 30, 2026, using that day's public market data, with no AI connected.

### Market review: one verdict, one metric strip, six chapters

![Askill market review: verdict, metric strip with percentiles, SSE intraday chart, limit-up and limit-down counts, major indices](assets/askill/market-review.webp)

### Themes: rotation matrix beside theme detail

![Askill theme page: 5-day rotation matrix, readings, price comparison, and members for one theme](assets/askill/themes.webp)

### Theme board: switch themes without leaving the big screen

![Askill immersive theme board: theme landscape, rotation matrix, price comparison, theme strength, and members](assets/askill/theme-immersive.webp)

### Light "Paper" theme and phone

<p>
  <img src="assets/askill/market-paper.webp" alt="Askill market review in the light theme" width="560">
  <img src="assets/askill/market-mobile.webp" alt="Askill market review on a phone" width="220">
</p>

## Install

Pick one of three ways. All of them run on your own computer, and the page is at http://127.0.0.1:5940.

<a id="workbuddy-skill"></a>

### With the WorkBuddy skill

1. Download the [WorkBuddy skill upload package](https://raw.githubusercontent.com/Barryyangdong/Askill/main/assets/askill/Askill-WorkBuddy-Skill.zip). In WorkBuddy, choose **Skills → Add skill → Upload skill** and select the downloaded ZIP. The local delivery file is named `Askill-Skill-2.5.0.zip`; the upload limit is 3 MB.
2. This skill can verify and reuse an installed 2.5.0 workbench, or verify this repository's matching source. After starting the workbench it first updates to the latest release on GitHub, and keeps using the current version if the update fails. The traders' trades, holdings, and post excerpts from around each trade day are public in the repository, with links to the original posts; full post archives, original images, and OCR stay local. To consult those originals, place the matching full bundle `Askill-2.5.0.zip` in a local folder WorkBuddy can read.
3. In a workspace, send: "启动短线王，接入 WorkBuddy，并在工作台验证一次对话。" (Start Askill, connect WorkBuddy, and verify one chat in the workbench.) If you have the full bundle, include its local path in the message. If sign-in is needed, authorize it yourself on the official page and keep the workbench tab open; the verification result returns to that tab.

To check it from your phone while away, send "给我短线王的手机访问链接" (give me Askill's phone access link) and open the full link it returns in your phone's browser. The computer has to stay on and online. When you are done, send "关闭手机穿透" (turn off phone access). See the [phone access guide](skills/askill/references/mobile-access.md) (Chinese) and the [skill instructions](skills/askill/SKILL.md); for maintainer packaging, see [docs/release/workbuddy_en.md](docs/release/workbuddy_en.md).

### From source

You need Node.js ≥ 22.18 (24 LTS recommended), Python ≥ 3.11 (3.12 recommended), and Git. It runs on Windows 11, macOS, and Linux; Windows runs natively and does not require WSL.

Windows (PowerShell or Command Prompt):

```bat
git clone https://github.com/Barryyangdong/Askill.git Askill
cd Askill
scripts\setup-windows.cmd
scripts\start.cmd
```

macOS / Linux:

```bash
git clone https://github.com/Barryyangdong/Askill.git Askill
cd Askill
scripts/setup
scripts/start
```

- Setup creates `.venv`, installs dependencies, initializes the private data directory, and runs diagnostics. Start launches the local API and the UI together; Ctrl+C stops both.
- If a default port is taken, a free one is picked and announced in the terminal; use the address it prints. For ports, Node's TypeScript support, and other details, see [Install and start](docs/install_en.md).

### Portable package

When a release is tagged, CI builds a portable package for Windows x64 and for macOS 14 or later (Apple silicon and Intel), with its own Node and Python, and attaches it to the GitHub Release of the same name. Unzip it and double-click the start file. See [Install and start · Portable package](docs/install_en.md).

There is no native Mac client; `desktop/` is the browser front end. To open it from a cloud computer or over a LAN, see [Remote and LAN access](docs/remote-access_en.md); to upgrade from v1.x, see [Upgrading from v1.x](docs/upgrade-from-v1_en.md).

## What it does

- **Market review**: a rule-based verdict, a metric strip with percentiles over the last 20 trading days, then six chapters covering sentiment, limit-up relay, themes and flows, and risk and checks. Press Shift+F for the immersive board, built for a second monitor after the close.
- **Theme rotation**: how many limit-up stocks each theme had on each of the last 5 or 10 trading days, separating the main line, runners-up, newcomers, returners, and fading themes; open a theme for its readings, price comparison, members, and news.
- **Watch and audit**: the watch page is a board of 21 panels you can drag, resize, and save as layouts; clicking a theme name switches every linked panel to it. Missed the session? Replay it from 09:25 at 1×, 2×, or 4×. Each panel shows which market data source it is using right now. Also holdings and watchlist, yesterday's ladder, intraday spikes, auction strength, and sentiment at 6 fixed times. Conditions written after the close lock at 09:15 on the next trading day and are checked at that close, building a record over the last 60 trading days.
- **AI reviews you can check**: sentiment, flows, themes, exchange trading disclosures, and leading stocks. The program sorts every number into three tiers, and evidence IDs open the original row. No stock picks, no price forecasts, no timing signals.
- **Trade journal**: each trade is matched to the sentiment tier and board position on its entry day; win rates by setup and by whether you followed the plan; rule checks. Local only.
- **Trading modes**: write your buy and sell rules in layers as a tactic, picking conditions from a 144-item indicator catalog in six layers (market, theme, stock after the close, stock intraday, holding, account). Optional intraday buy groups fill on 1-minute bars during the session; exits include board break, stop-loss and take-profit, falling below the intraday VWAP, theme fade, and custom conditions. The program backtests the rules and reports win rate, profit/loss ratio, where each sample went, and every trade. Combine several tactics with position tiers, slot limits, risk controls (checked after the close or at a set intraday time), and an opening gate into a mode, backtest its equity curve and maximum drawdown, and, once booking is on, get a simulated book entry after each close plus the list of what the rules would do on the next trading day. 12 preset tactics ship with example parameters. The rules are yours; every number is computed by the program and never passes through a model. Daily bars start at 2022-01-04 at the earliest; intraday indicators cover only Shanghai and Shenzhen stocks that touched limit-up that day or in the two days before, and sealed-order amounts exist only for days this machine kept a limit-up pool snapshot of.
- **Research and data**: six-stage company research for A-shares, Hong Kong, and US stocks, bull/bear debate, event studies, and backtests described in plain language; 206 data endpoints in 35 layers, 15 of them for short-term work; scheduled reminders pushed to system notifications or Feishu, WeCom, or DingTalk groups.

Full descriptions are in the [feature overview](docs/features/README_en.md): [Watch, review, and reminders](docs/features/shortline_en.md), [Trade journal](docs/features/journal_en.md), [Research tools](docs/features/research_en.md), [Data and markets](docs/features/data_en.md). The repository ships distilled methods and public cases for 15 traders; see [methods and public sources](docs/mentor-method-sources.md) (Chinese).

## Supported AI

| AI | What you need |
|---|---|
| Claude Code subscription | Claude Code installed locally and signed in with a claude.ai subscription |
| Codex subscription | OpenAI's official Codex CLI (0.160.0 or later) installed locally and signed in with a ChatGPT account via `codex login` |
| WorkBuddy / CodeBuddy | A locally installed, signed-in WorkBuddy desktop app, or Tencent's official CLI `@tencent-ai/codebuddy-code` |
| Model API | Any service compatible with Chat Completions and tool calling; enter the API base URL, model name, and key |

- Choose one under **Connect AI** in the app and click **Test and save**. It sends one real chat first and takes effect only if that succeeds; a failure does not overwrite the working configuration. The source you choose is the one used, with no silent fallback to another.
- Subscriptions use the CLI you are already signed in to; the product does not read or copy login files. The product does not include any subscription or credits.
- Every brain gets the same controlled tools, checks, and compliance rules. Without AI you can still use watch, sentiment readings, next-day checks, limit-up samples, and the trade journal.

For connection steps and tool permissions, see [Connecting an AI](docs/ai-access_en.md) and the [model access guide](docs/model-access.md) (Chinese). To call Askill over MCP from Claude Code, Codex, or Cursor, see [docs/mcp_en.md](docs/mcp_en.md).

## Security and privacy

- The trade journal, holdings, and watchlist stay on your machine. Your own trades, holdings, cost, and P&L **are never sent to AI**. The exceptions are your own choice: "recognize from screenshot or spreadsheet" for the watchlist and holdings sends the selected file to the current AI, and whatever you write in a chat yourself also goes to the selected model.
- Original report files stay on your machine; the model receives only the passages the server retrieves, and citations are checked by machine.
- Keys for the backend's default provider come only from environment variables and are never written to product configuration or the repository.
- An API key entered in the browser is stored only in that browser's localStorage and sent through the local backend to the selected model provider only when used.
- Research stages have no network access and can use only five controlled tools; the local API binds to `127.0.0.1` by default. Remote and LAN access require an access token, and remote access uses https only.
- When the AI reads public web pages, requests may go through the third-party Jina Reader, which receives the target URL. A daily check for new GitHub releases sends only the version number; set `VRA_UPDATE_CHECK=0` to stay fully offline.

The full list (raw data retention, privacy mode, tamper check, SEC contact, and more) is in [Security and privacy](docs/security-privacy_en.md).

## Current limits

Intraday snapshots need the service to be running at each scheduled time. Missing quote data, undisclosed holdings in standings, and history that cannot be reconstructed are marked as missing. Remote access mode supports macOS and Linux.

## Disclaimer

This tool organizes data, supports research, and reviews history. It produces research data, analytical frameworks, conditions to verify, and decision points; it does not provide investment decisions, buy or sell advice, or position instructions. AI interpretation does not pick stocks, set price targets, or give timing.
In "Trading modes", tactics, position sizes, slot limits, and risk controls are rules you configure yourself; backtest statistics, the simulated book, and the next-day plan are all computed by the program from those rules. The simulated book is a virtual account, not real holdings; the next-day plan is a list of what the rules would do, not investment advice.
Sentiment tiers and cycles are analytical frameworks, not objective facts; limit-up samples are statistics on market behavior, not strategy backtests. Public data, program calculations, personal records, and AI interpretation can all be wrong;
a citation does not make an inference correct, and past results do not indicate future performance. Investing carries risk. Verify everything yourself, take responsibility for your decisions, and follow each data source's terms of use.

## License and attribution

Apache-2.0; see [LICENSE](LICENSE). Askill is built on [Vibe AStock](https://github.com/simonlin1212/vibe-astock) v2.1.6 by Simon Lin; see the [changelog](CHANGELOG.md) for upstream history. Since v2.0.0 the foundation comes from [Vibe Research](https://github.com/simonlin1212/Vibe-Research) (MIT) by the same author; the original license notice is in [NOTICE](NOTICE).

**Upstream author:** Simon Lin · X [@linsizhen](https://x.com/linsizhen) · Email: [simonlin0423@gmail.com](mailto:simonlin0423@gmail.com)

## Documentation

| Topic | Read |
|---|---|
| Features | [Feature overview](docs/features/README_en.md) |
| Install details, portable package | [docs/install_en.md](docs/install_en.md) |
| Connecting an AI | [docs/ai-access_en.md](docs/ai-access_en.md), [docs/model-access.md](docs/model-access.md) (Chinese) |
| Remote and LAN access | [docs/remote-access_en.md](docs/remote-access_en.md) |
| Upgrading from v1.x | [docs/upgrade-from-v1_en.md](docs/upgrade-from-v1_en.md) |
| MCP | [docs/mcp_en.md](docs/mcp_en.md) |
| Security and privacy | [docs/security-privacy_en.md](docs/security-privacy_en.md) |
| Development, architecture, command-line research | [docs/development_en.md](docs/development_en.md), [AGENTS.md](AGENTS.md) (Chinese) |
| Data endpoint catalog | [datasources/CATALOG.md](datasources/CATALOG.md) |
| Changelog | [CHANGELOG.md](CHANGELOG.md) |
