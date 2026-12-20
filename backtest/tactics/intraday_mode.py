"""交易模式专用进程。只读行情和模拟参数，不接入个人台账或下单。"""

from __future__ import annotations
from collections import deque
from datetime import datetime
import json, math, sys
from . import columnar, panel
from .sources import store
from .intraday_account import Account
from .intraday_feed import CHINA, live_market, FeedUnavailable
from .intraday_market import Market
from .intraday_strategy import MarketDay

VERSION = "1.0"
DEFAULTS = dict(
    slots=3, capital=200000, review=950, cap=55, target=45, addCap=65, add=True, scales=[1.0, 1.0, 1.0, 1.0],
    addTypes=[True, True, True], slippageBps=10,
)


def settings(req):
    cfg = {k: req.get(k, v) for k, v in DEFAULTS.items()}

    def valid(x, low, high):
        return type(x) in (int, float) and math.isfinite(x) and low <= x <= high

    for k, low, high in [
        ("capital", 1e4, 1e8),
        ("review", 945, 955),
        ("slots", 1, 5),
        ("cap", 30, 65),
        ("target", 30, 65),
        ("addCap", 45, 75),
    ]:
        if not valid(cfg[k], low, high) or (k in ("review", "slots") and type(cfg[k]) is not int):
            raise ValueError("分时参数超出范围")
    if cfg["target"] > cfg["addCap"] or type(cfg["add"]) is not bool:
        raise ValueError("请检查加仓设置")
    kinds = cfg["addTypes"]
    if (not isinstance(kinds, list) or len(kinds) != 3 or not any(kinds)
            or any(type(flag) is not bool for flag in kinds)):
        raise ValueError("请检查三类加仓开关，全部停用请关闭允许加仓")
    if type(cfg["slippageBps"]) is not int or cfg["slippageBps"] not in range(5, 31, 5):
        raise ValueError("单边滑点应为 5 到 30 个基点，每档 5 个基点")
    scales = cfg["scales"]
    if (
        not isinstance(scales, list)
        or len(scales) != 4
        or not any(scales)
        or any(not (valid(x, 0, 0) or valid(x, 0.5, 1.5)) for x in scales)
    ):
        raise ValueError("请检查四组战法资金倍率")
    return cfg


def compute(req, *, now=None, feed=live_market):
    action = req.get("action")
    if action not in ("status", "backtest", "prepare", "live"):
        raise ValueError("未知分时操作")
    at = now or datetime.now(CHINA)
    today = at.date().isoformat()
    days = [x for x in panel.ready_days() if x < today or (x == today and at.hour >= 15 and action != "live")]
    available = days[65:]
    if action == "status":
        return dict(
            version=VERSION, days=available, warnings=[] if available else ["需要先补齐至少 66 个交易日的历史行情"]
        )
    cfg = settings(req)
    is_live = action == "live"
    prepare = action == "prepare"
    if not available:
        raise ValueError("需要先补齐至少 66 个交易日的历史行情")
    start = req.get("start", available[-min(120, len(available))])
    end = today if is_live else req.get("end", days[-1])
    if (
        start not in available
        and not (is_live and start == today)
        or not is_live
        and end not in available
        or start > end
    ):
        raise ValueError("请选择有历史行情的起止交易日，并预留 65 日计算历史")
    seq = [d for d in available if start <= d <= end]
    if len(seq) > 250:
        raise ValueError("单次回测最多 250 个交易日")
    s = columnar.ready(days, minute_days=seq)
    market = Market(s, prepare)
    live = None
    if is_live:
        prior = s.day_at[days[-1]]
        codes = [k for j, k in enumerate(s.codes) if s.present[prior, j]]
        live = feed(
            today,
            codes,
            previous_day=days[-1],
            previous_close={k: s.getters["c"](prior, s.code_at[k]) for k in codes},
            now=now,
        )
        seq.append(today)
    if prepare or is_live:
        from .intraday_prepare import prepare_context

        prepare_context(s, seq, market.warnings, latest_only=is_live)
        market.snapshots = store.list_days("intraday/industry")
    account = Account(cfg)
    memory: deque[set[str]] = deque(maxlen=20)
    coverage = []
    for n, d in enumerate(seq):
        current = is_live and d == today
        # 昨天的成交龙头可能不在常规触板分钟池中。滚动模拟时一并补齐，避免隔日丢仓。
        market.preparing = prepare or (is_live and d == days[-1])
        if current:
            market.attach(live)
        day = MarketDay(market, d, live.cutoff if current and live else 1500)
        if any(side.get("gap_before") for side in market.side[day.i - 64 : day.i + 1]):
            raise ValueError("历史面板交易日不连续，请补齐行情")
        orders, seen = day.select(set().union(*memory), cfg["scales"], cfg["cap"] / 100)
        memory.append(seen)
        account.process(day, orders)
        coverage.append(
            dict(
                date=d,
                checked=len(day.checked),
                missing=len(day.missing),
                signals=len(orders),
                industryAsOf=day.industry[0],
                missingCodes=sorted(day.missing),
                universe=int(day.features["valid"].sum()),
            )
        )
        if prepare:
            print(json.dumps(dict(day=d, done=n + 1, total=len(seq))), file=sys.stderr, flush=True)
    data = account.report(coverage)
    if data["summary"]["missing"]:
        market.warnings.append(
            f"有 {data['summary']['missing']} 个股票日缺少竞价或分钟成交，相关操作跳过，结果仅供核对"
        )
    if market.coverage_gaps:
        market.warnings.append(f"有 {len(market.coverage_gaps)} 个历史日缺少涨停原因，题材排名覆盖不全")
    if any(not row["industryAsOf"] for row in coverage) or market.coverage_gaps or data["summary"]["missing"]:
        market.warnings.append("可在「历史分钟行情」中补齐数据并重算，缺失的证券不会用日线推算分钟成交")
    if not any(x["checked"] > x["missing"] for x in coverage):
        raise ValueError("没有可用的历史分钟线，请先补齐行情")
    if live:
        status = live.status()
        market.warnings.extend(status["warnings"])
        n = status["minutes"] + status["missing_minutes"]
        if (day.checked and len(day.missing) > len(day.checked) * 0.05) or status["missing_minutes"] > n * 0.05:
            raise FeedUnavailable("当日竞价或分钟缺失超过 5%，本次未更新，请稍后重试")
        data.update(asOf=status["as_of"], source=status["source"], feed=status)
    else:
        data.update(asOf=end, source="本地行情面板、历史逐笔合成分钟线")
    return dict(data, version=VERSION, days=available, warnings=list(dict.fromkeys(market.warnings)))


def main():
    try:
        req = json.load(sys.stdin)
        if not isinstance(req, dict):
            raise ValueError("分时请求格式不正确")
        data = compute(req)
        print(json.dumps(dict(ok=True, result=data), ensure_ascii=False, allow_nan=False, default=lambda v: v.item()))
    except (ValueError, FeedUnavailable, panel.PanelError) as exc:
        print(json.dumps(dict(ok=False, error=str(exc)), ensure_ascii=False))
    except Exception as exc:
        print(type(exc).__name__, file=sys.stderr)
        print(json.dumps(dict(ok=False, error="分时计算失败，请检查行情完整性"), ensure_ascii=False))


if __name__ == "__main__":
    main()
