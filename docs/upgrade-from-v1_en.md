# Upgrading from v1.x

[Back to README](../README_en.md)

The old v1.x was a Python app (data in `~/.duanxian-agents`, page on port 8910); the new version is a different program and cannot be upgraded in place:

- Clone this repository again and install it as described in [Install and start](install_en.md). You do not need to delete the old folder or data directory; the new version does not touch them.
- The page address moves from `http://127.0.0.1:8910` to `http://127.0.0.1:5940` (the local API is on 8770).
- Old data: at the bottom of the "接入 AI" (Connect AI) page, use "从旧版导入" (Import from the old version), preview first, then import. It brings in trades, journal settings (fee rates, rules, account size), playbook cards (with all versions), AI reviews, next-day check conditions, intraday snapshots, and company deep dives; before importing, the ledger files involved are backed up to `ledger/旧版导入备份-<date>/` in the data folder, and the old files are only read. What is not imported (hit-rate evaluations, limit-up pool archives, caches, backtest results, rejected reviews) is listed in the preview with counts and reasons. If you had set `ASTOCK_DATA_HOME` for the old version, the import looks there by default.
- The import first rehearses against the new rules: trades that could not be computed, existing labels that would be replaced, and fills identical to ones already recorded (possible duplicates) are listed in the preview first; anything that breaks the new rules (unreadable files, symbolic links, files over 30 MB, selling more than held, bad symbols or prices, B-shares, and so on) is skipped with a reason. You can import again; anything already imported is skipped by its source.
- Connect AI again: Claude Code, Codex, and WorkBuddy subscriptions use the official CLIs already signed in on your computer; the old product-specific Codex login is no longer used.
- The old ways of starting (`scripts/manage.py`, `启动 Vibe AStock.command / .cmd`) and `VIBE_ALLOW_HOSTS` are no longer used; see [Remote and LAN access](remote-access_en.md).
