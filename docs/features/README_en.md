# Feature overview

[Back to README](../../README_en.md)

Pages: [Watch, review, and reminders](shortline_en.md) · [Trade journal](journal_en.md) · [Research tools](research_en.md) · [Data and markets](data_en.md)

## Why Askill

- **Read the whole day on one screen.** The market review opens with a rule-based verdict (broad rally or split market, limit-up count, highest board, first-to-second-board rate), then a metric strip that places each reading against the last 20 trading days. Below it, six chapters run from market overview to sentiment, limit-up relay, themes and flows, risk, and background, each opening with a one-line reading. Press F for the immersive board: seven full-screen scenes built for a second monitor after the close.
- **Themes with a history.** The rotation matrix lays out how many limit-up stocks each theme had on each of the last 5 or 10 trading days, separating the main line, runners-up, newcomers, returners, and fading themes. Open a theme to see its readings, price comparison, members, limit-up reasons, news, and your own expectations, chapter by chapter.
- **Reads you can audit.** After the close, write a condition such as "the first-to-second-board rate rises tomorrow". It locks at 09:15 on the next trading day and is checked at that close, building a record over the last 60 trading days, so you can tell repeated calls from single impressions.
- **AI figures, checked one by one.** The AI review covers sentiment, flows, themes, exchange trading disclosures, and leading stocks. The program sorts each number into three tiers: matches the data pack, shows a formula that recomputes, or gives no source. Evidence IDs open the original row. No stock picks, no price forecasts, no timing signals.
- **Swap the brain, keep the data local.** Use the WorkBuddy, Claude Code, or Codex you are already signed in to, or any compatible model API. Every brain gets the same controlled tools, checks, and compliance rules. Trades, holdings, cost, and P&L stay on your machine and **are never sent to AI**.
- **Keyboard-first, like a trading terminal.** ⌘K jumps to a stock by code, name, or pinyin initials; `[` `]` switch trading days; J / K move through lists; `.` hides amounts; ⌘J opens an AI side panel that does not cover the page. Dark "Ink" and light "Paper" themes, and it works on a phone.

The product UI is in Chinese.

## What else it does

- **Watch**: holdings and watchlist, yesterday's limit-up ladder, large caps and turnover leaders, intraday spikes and board seals/breaks; auction strength and sentiment snapshots at six fixed times.
- **Traders**: the repository ships profiles of 23 traders: how they talk, the order in which they check a stock, their setups, and public cases. The lobby shows each one's stance today and where they disagree on the same stock; inside a trader's room you can have them read the market, look at a stock, or chat. The stock page and drawer can ask them about that stock too. Everything is AI simulation, not the trader's own words. [Methods and public sources](../mentor-method-sources.md)
- **Player Analysis**: compare competition standings and disclosed holdings by trading day, see what the leading and trailing groups hold, and who added or exited.
- **Company research**: six-stage research for A-shares, Hong Kong, and US stocks (profile → financials → expectations → valuation → risk → report), with sourced raw data and derived figures that keep their formulas; plus bull/bear debate, event studies, and backtests described in plain language.
- **Modes**. Pick the trading style closest to yours and set four rules in three steps: when to trade, what to buy, how to sell and how much to stake. After each close the program records the next trading day's plan under those rules (never edited afterwards) and shows a simulated account's run record and a historical backtest. You can also follow a few built-in modes. The rule editor and tactic library live under Advanced. Simulations never place orders; past statistics do not predict future returns and are not investment advice. For conversational testing, open Research → AI backtest. [Modes](research_en.md#trading-modes)
- **Trade records and "Did I follow my rules"** (under Mine): each trade is matched to the sentiment tier and board position on its entry day; win rates by setup and by whether you stayed within your rules; a weekly summary, your bottom lines and a trade-by-trade check. Local only, never sent to AI.
- **Scheduled reminders**: pre-market brief, closing summary, watchlist changes, and due criteria, pushed to system notifications or Feishu, WeCom, or DingTalk groups.
- **Data layer**: 204 data endpoints in 35 layers, 15 of them for short-term work. Runs on Windows, macOS, and Linux, or on a cloud computer opened through a link with an access token.

## Primary sections

The sidebar has **7 primary sections**; settings, tasks and reminders are global controls.

<table>
<tr><th nowrap>Section</th><th nowrap>Related features</th></tr>
<tr><td nowrap>Today</td><td>Watch, personal watch, market news, event calendar; related: watch replay, today at a glance</td></tr>
<tr><td nowrap>Review</td><td>Market overview, themes, AI interpretation (with next-day checks), history and statistics</td></tr>
<tr><td nowrap>Modes</td><td>Modes (my modes, built-in modes, daily plans, run records); related: Advanced (tactic library, rule editor)</td></tr>
<tr><td nowrap>Stocks</td><td>Stock page (quotes, research, bull/bear debate)</td></tr>
<tr><td nowrap>Research</td><td>Industry chains (with industry signals), AI backtest, library (reports and research notes)</td></tr>
<tr><td nowrap>Traders</td><td>Hot-money traders, competition players</td></tr>
<tr><td nowrap>My</td><td>My stocks, reminders, trade records, rule check (did I follow my rules)</td></tr>
</table>
