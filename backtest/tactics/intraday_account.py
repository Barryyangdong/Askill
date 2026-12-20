"""分时虚拟账户。竞价预设退出与盘中决策分开，盘中决策只在下一分钟撮合。
账本顺序为公司行动、旧仓、晋级、首次开仓。可卖股数独立于总持股数。
"""

from collections import defaultdict, Counter
import json
from pathlib import Path
from statistics import mean
from .intraday_strategy import active, rating, GROUPS

FEE_RULES = json.loads(
    (Path(__file__).resolve().parents[2] / "datasources/cn_equity_fees.json").read_text(encoding="utf8")
)
ADD_TYPES = ("晋级", "小加", "净增")


def lots(k, n):
    if k.startswith("688"):
        return int(n) if n >= 200 else 0
    return int(n // 100) * 100


def charges(day, amount, sell):
    side = "sell" if sell else "buy"
    total = round(max(5.0, amount * 0.00025), 2)
    for key in ("stamp_tax", "transfer_fee"):
        rate = next(item[side] for item in reversed(FEE_RULES[key]["schedule"]) if item["since"] <= day)
        total += round(amount * rate, 2)
    return round(total, 2)


class Account:
    def __init__(self, settings):
        self.cfg = settings
        self.cash = self.equity = settings["capital"]
        self.positions: dict[str, dict] = {}
        self.curve: list[dict] = []
        self.signals: list[dict] = []
        self.trades: list[dict] = []
        self.skips: list[dict] = []
        self.decisions: list[dict] = []
        self.previous_add: set[str] = set()
        self.group_cash = {group: 0.0 for group in GROUPS}

    def skip(self, k, why, rule):
        self.skips.append(dict(date=self.session.d, code=k, why=why, rule=rule))

    def explain(self, k, t, action, reason):
        self.decisions.append(
            dict(
                date=self.session.d,
                code=k,
                name=self.session.daily(k).get("name", k),
                at=t,
                action=action,
                reason=reason,
            )
        )

    def fill(self, k, t, why, buy=False, *, amount=0.0, qty=0, signal=None):
        day = self.session
        bar = day.daily(k)
        pos = self.positions
        if not bar or bar["halt"]:
            self.skip(k, "停牌或缺报价", why)
            return False
        if not t:
            at, ref, limit = 925, bar["o"], None
        else:
            u = day.nextbar(k, t)
            if u is None:
                if (930 if t == 925 else t + 1) > day.cutoff:
                    self.skip(k, "等待下一分钟", why)
                else:
                    self.skip(k, "缺少下一分钟成交", why)
                    day.missing.add(k)
                return False
            at, ref, limit = u
        slip = self.cfg["slippageBps"] / 10000
        px = round(ref * (1 + slip if buy else 1 - slip), 6)
        up = bar["up"] or float("inf")
        dn = bar["dn"] or 0.0
        if (
            ref <= 0
            or (buy and (ref >= up - 1e-6 or px > up + 1e-6))
            or (not buy and (ref <= dn + 1e-6 or px < dn - 1e-6))
        ):
            self.skip(k, "涨跌停或滑点越界", why)
            return False
        if buy:
            if k not in pos and len(pos) >= self.cfg["slots"]:
                self.skip(k, "持仓名额已满", why)
                return False
            occupied = sum(h["shares"] * h["mark"] for h in pos.values())
            cap = self.cfg["addCap"] if k in pos else self.cfg["cap"]
            old = pos[k]["shares"] * pos[k]["mark"] if k in pos else 0.0
            budget = min(amount, self.equity * 0.95 - occupied, self.cash, self.equity * cap / 100 - old)
            q = lots(k, max(0.0, budget - 5) / (px * 1.00026))
        else:
            q = min(qty, self.sellable.get(k, 0))
            if q != pos[k]["shares"]:
                q = lots(k, q)
        if limit is not None and q > limit * 0.1:
            q = lots(k, limit * 0.1)
        if q <= 0:
            self.skip(k, "仓位、可卖股数或成交量不足", why)
            return False
        value = q * px
        fee = charges(day.d, value, not buy)
        self.fees += fee
        if buy:
            if self.cash + 0.001 < value + fee:
                raise ValueError("模拟现金不足，已停止")
            self.cash -= value + fee
            if k not in pos:
                pos[k] = dict(
                    since=len(self.curve),
                    shares=0,
                    close=ref,
                    capital=0.0,
                    kind=why,
                    group=signal["group"],
                    can_extend=signal["can_extend"],
                )
            pos[k]["capital"] += value + fee
            pos[k]["shares"] += q
        else:
            self.cash += value - fee
            pos[k]["capital"] -= value - fee
            pos[k]["shares"] -= q
            self.sellable[k] -= q
        self.group_cash[pos[k]["group"]] += (-value if buy else value) - fee
        pos[k]["mark"] = ref
        self.trades.append(
            dict(
                date=day.d,
                code=k,
                name=bar["name"],
                at=at,
                decision=t,
                buy=buy,
                qty=q,
                ref=ref,
                price=px,
                fee=fee,
                why=why,
                group=pos[k]["group"],
                cash=round(self.cash, 2),
                remaining=pos[k]["shares"],
            )
        )
        if not pos[k]["shares"]:
            del pos[k]
        return True

    def carry(self, day):
        self.weights = {}
        self.sellable = {}
        self.fees = 0.0
        self.dividends = 0.0
        for k, h in self.positions.items():
            current = day.daily(k)
            self.weights[k] = h["shares"] * h["close"] / self.equity
            if current and abs((current["xr"] or 1) - 1) > 1e-6:
                event = day.market.side[day.i]["xdiv"].get(k)
                if event and not event[2]:
                    div = h["shares"] * event[0] / 10
                    self.cash += div
                    self.dividends += div
                    self.group_cash[h["group"]] += div
                    h["capital"] -= div
                    h["shares"] += int(h["shares"] * event[1] / 10 + 1e-9)
                else:
                    h["shares"] = int(h["shares"] * current["xr"])
                    self.skip(k, "除权因子近似", "公司行动")
            self.sellable[k] = h["shares"]
            h["mark"] = h["close"]

    def schedule(self, day):
        review = self.cfg["review"]
        checks = defaultdict(list)
        for k, h in list(self.positions.items()):
            age = len(self.curve) - h["since"]
            previous = day.market.quote(day.market.days[day.i - 1], k)
            z = day.daily(k)
            if not z or z["halt"]:
                self.skip(k, "停牌或缺报价", "持仓复核")
                if not z:
                    day.missing.add(k)
                continue
            weight = self.weights[k]
            if weight >= 0.4 and age <= 4:
                checks[review].append((k, "重仓", age))
            elif weight < 0.4 and h["kind"].startswith("观察·") and age <= 3:
                checks[review].append((k, "观察", age))
            elif age < 3 and h["kind"].startswith("底仓") and active(day.grade(k)):
                why = day.opening(k, h["capital"] / h["shares"], "行业")
                if why == "强股等修复":
                    self.explain(k, 925, "待复核", "行业前排，竞价未领先，等待放量站上均价")
                checks[review if why == "强股等修复" else 925].append((k, why or "试仓未过", age))
            else:
                strong = previous and (previous["zt"] or (previous["pc"] and previous["c"] >= 1.04 * previous["pc"]))
                if h["can_extend"] and age < 3 and (strong or (weight >= 0.30 and age >= 2)):
                    qty = lots(k, h["shares"] // 2)
                    if qty:
                        self.fill(k, 0, "减半留仓", qty=qty)
                else:
                    self.fill(k, 0, "次日退出" if age == 1 else "到期或转弱", qty=h["shares"])
        return checks

    def review(self, t, items):
        day = self.session
        compete = []
        for k, kind, age in sorted(items):
            h = self.positions[k]
            avg = h["capital"] / h["shares"]
            w = self.weights[k]
            second = max([v for j, v in self.weights.items() if j != k] + [1e-6])
            v = day.grade(k)
            if kind == "重仓":
                verdict = day.review_heavy(k, avg, k in self.previous_add, w / second, age, t)
                goal = w + 0.1
            elif kind == "观察":
                verdict = day.review_light(k, avg, t)
                goal = min(0.25, w + 0.08)
            else:
                if kind == "强股等修复" and not day.point(k, t):
                    day.missing.add(k)
                    self.skip(k, "缺少复核价格，未操作", kind)
                    continue
                confirmed = kind == "开盘领先" or (kind == "强股等修复" and day.rebound(k, t))
                verdict = "晋级" if confirmed else "清仓"
                goal = max(self.cfg["target"] / 100, w + 0.1)
                if (
                    not confirmed
                    and h["can_extend"]
                    and day.market.quote(day.market.days[day.i - 1], k).get("zt")
                    and v["gap"] >= 0
                ):
                    verdict = "净减"
            rank = v["r"] if v["r"] != 999 else "未知"
            note = f"{kind} · 竞价 {v['gap']:+.1f}% · 昨日行业成交额排名 {rank}"
            if t > 925:
                tick = day.point(k, t)
                if tick:
                    note += f" · 现涨幅 {tick['g']:+.1f}% · 相对均价 {tick['lift']:+.1f}%"
            if verdict == "缺数据":
                self.skip(k, "缺少复核分钟价格，未操作", kind)
                day.missing.add(k)
            elif verdict in ("净减", "清仓"):
                qty = h["shares"] if verdict == "清仓" else lots(k, h["shares"] // 2)
                self.explain(k, t, verdict, note)
                self.fill(k, t, kind + verdict, qty=qty)
            elif verdict == "不变":
                self.explain(k, t, "持有", note)
            else:
                compete.append(
                    (
                        {"重仓": 0, "观察": 1}.get(kind, 2),
                        -rating(v, w),
                        k,
                        verdict,
                        min(goal, self.cfg["addCap"] / 100),
                        note,
                    )
                )
        for _, _, k, action, goal, note in sorted(compete):
            if self.cfg["add"] and not self.cfg["addTypes"][ADD_TYPES.index(action)]:
                self.explain(k, t, "持有", f"已关闭{action}")
                continue
            if not self.cfg["add"] or self.added:
                self.explain(k, t, "持有", "今日增持名额已用" if self.added else "已关闭加仓")
                continue
            h = self.positions[k]
            room = self.equity * goal - h["shares"] * h["mark"]
            if room <= 0:
                self.explain(k, t, "持有", "已达到目标仓位")
                continue
            self.explain(k, t, action + "候选", note + f" · 目标 {goal:.0%}")
            if self.fill(k, t, "确认增持", True, amount=room):
                self.trades[-1]["addKind"] = action
                if action == "晋级":
                    h["can_extend"] = True
                self.added.add(k)

    def process(self, day, orders):
        self.session = day
        self.carry(day)
        block = set(self.positions)
        checks = self.schedule(day)
        day.prefetch(self.positions)
        batches = defaultdict(list)
        for q in orders:
            batches[q["at"]].append(q)
        self.added: set[str] = set()
        opened: set[str] = set()
        for t in sorted(set(checks) | set(batches)):
            if t > day.cutoff:
                break
            for k, h in self.positions.items():
                tick = day.mt(k, t)
                if tick:
                    h["mark"] = tick[0]
            if t in checks:
                self.review(t, checks[t])
            for q in batches[t]:
                k = q["code"]
                self.signals.append(dict(date=day.d, **q))
                if k in block:
                    self.skip(k, "今已持有或退出", q["rule"])
                elif len(opened) >= 4:
                    self.skip(k, "当日开仓名额已满", q["rule"])
                elif self.fill(k, t, q["rule"], True, amount=self.equity * q["budget"], signal=q):
                    opened.add(k)
                    block.add(k)
        self.previous_add = self.added
        mv = 0.0
        for k, h in self.positions.items():
            bar = day.daily(k)
            if bar and bar["c"] > 0:
                h["close"] = bar["c"]
            mv += h["shares"] * h["close"]
        prior = self.equity
        self.equity = self.cash + mv
        if (
            self.cash < -0.01
            or self.equity <= 0
            or len(self.positions) > self.cfg["slots"]
            or any(v < 0 for v in self.sellable.values())
        ):
            raise ValueError("模拟账户对账失败")
        self.curve.append(
            dict(
                date=day.d,
                equity=round(self.equity, 2),
                ret=round(100 * (self.equity / prior - 1), 5),
                position_pct=round(100 * mv / self.equity, 4),
                cash=round(self.cash, 2),
                fees=round(self.fees, 2),
                dividends=round(self.dividends, 2),
                holdings={k: h["shares"] for k, h in self.positions.items()},
                new=sorted(opened),
            )
        )

    def report(self, coverage):
        capital = self.cfg["capital"]
        # 未平仓按最后标记价计入所属战法，分组现金流包括实际扣费及分红。
        pnl = self.group_cash.copy()
        for h in self.positions.values():
            pnl[h["group"]] += h["shares"] * h["close"]
        if abs(sum(pnl.values()) + capital - self.equity) > .02:
            raise ValueError("分组盈亏与组合资产不一致，已停止")
        peak = capital
        dd = 0.0
        for row in self.curve:
            peak = max(peak, row["equity"])
            dd = max(dd, 1 - row["equity"] / peak)
        summary = dict(
            ret=round((self.equity / capital - 1) * 100, 3),
            dd=round(dd * 100, 3),
            final=round(self.equity, 2),
            entries=sum(len(x["new"]) for x in self.curve),
            avg=round(mean(x["position_pct"] for x in self.curve), 2),
            missing=sum(x["missing"] for x in coverage),
            fees=round(sum(x["fees"] for x in self.curve), 2),
            actions=dict(Counter(t["why"] for t in self.trades)),
            contribution={k: round(100 * v / capital, 5) for k, v in pnl.items()},
        )
        return dict(
            summary=summary,
            curve=self.curve,
            signals=self.signals,
            trades=self.trades,
            skips=self.skips,
            decisions=self.decisions,
            coverage=coverage,
        )
