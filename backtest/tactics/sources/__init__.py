"""战法面板的旁路数据：股本与分红送转、龙虎榜、分钟线（逐笔合成）、题材成分股、交易日历。

都落在 `<数据根>/tactics/side/` 下（已被 git 忽略），由 `python -m backtest.tactics.sources.backfill` 联网回补；
面板派生（panel.derive_day）和回测只读本机文件，不联网。
"""
