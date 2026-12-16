# Data and markets

[Back to README](../../README_en.md) · [Feature overview](README_en.md)

The data registry has **205 endpoints across 35 layers**, 15 of them built for short-term work (`cn_shortline_*`): the four sentiment readings, the sentiment cycle, daily readings, daily readings estimated from the TDX end-of-day package for days past Eastmoney's retention, six fact tables, the board ladder, the theme tree, theme rotation over the last 5 days, first-board names, how yesterday's limit-up names did today, limit-up structure, intraday sentiment, yesterday's ladder, the top ten by turnover, and large caps. Closed days are cached for good; a day that has not closed is marked "partial" and not cached. The 7 SEC endpoints need an SEC contact filled in on the Connect AI page (or the `VRA_SEC_CONTACT` environment variable); without it they say what's missing. Other coverage includes quotes, candles, tick trades, financial statements, consensus, filings, reports, fund flows, positioning, Southbound flows, A/H premiums, company profiles, options, indices, futures and commodities, corporate events, convertible bonds, SEC / FINRA / CBOE, news, macro data, industry thermometers, hiring, restrictions, and data calendars. A-share data is synced to [a-stock-data](https://github.com/simonlin1212/a-stock-data) v3.10.1; US and Hong Kong data to [global-stock-data](https://github.com/simonlin1212/global-stock-data) v2.0.3.

| | A-shares | US | Hong Kong |
|---|---|---|---|
| Watch, sentiment review, board position and sentiment in the trade journal | ✓ | — | — |
| Data endpoints (coverage differs by market; see the catalog) | ✓ | ✓ | ✓ |
| Watchlist, portfolio, document library, AI chat | ✓ | ✓ | ✓ |
| Six-stage company research | ✓ | ✓ | ✓ |

- The short-term features cover A-shares only: limit-up, failed-seal, streak, and ladder readings come from A-share sources such as Eastmoney's limit-up pools, Tonghuashun, and iWencai. The trade journal also covers A-share stocks only (fees, stamp duty, and T+1 follow the rules for A-share stocks); ETFs, convertible bonds, and Hong Kong and US trades are still recorded and valued under Watchlist and holdings, do not enter the journal, and are only counted on the page.
- Eastmoney's limit-up, failed-seal, and limit-down pools only go back about a month; the short-term close fetch saves each trading day's final readings on your computer at 15:35, and once saved they stay available. Days missed while the app was not running cannot be recovered after about a month; a reading that could not be fetched says why instead of showing 0.
- See "Stock page" in [Research tools](research_en.md) for how Hong Kong and US research differs.
- A registered endpoint is not a guarantee of third-party uptime; third-party public data may be delayed, incomplete, or wrong.

See [datasources/CATALOG.md](../../datasources/CATALOG.md) for the endpoint catalog.
