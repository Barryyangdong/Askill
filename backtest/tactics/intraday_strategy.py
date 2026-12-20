"""分时战法。每日依赖注入市场截面，日内观察只使用截至该分钟的成交。
历史金额列为元，逐笔合成的 a 为价格 × 手数，统一换算为亿元后比较。
"""

from collections import Counter, defaultdict
from bisect import bisect_right
from functools import cached_property
import math
import numpy as np

TIMES = (925, 931, 945, 1030, 1045, 1110, 1315, 1345, 1415)
GROUPS = ("容量", "试仓", "回流", "接力")


def val(x, t=0.0):
    return np.nan_to_num(x, nan=t, posinf=t, neginf=t)


def top(mask, score, n):
    ix = np.flatnonzero(mask & np.isfinite(score))
    return [int(j) for j in ix[np.argsort(-score[ix], kind="stable")[:n]]]


def tm(x):
    return x // 100 * 60 + x % 100 - (90 if x >= 1300 else 0)


def peers(v, method):
    industry = v["r"] <= 5 and (v["g"] <= 2 or v["p"] == v["m"] == 1)
    theme = v["ar"] <= 5 and (v["ag"] <= 2 or v["ap"] == v["am"] == 1)
    if method == "题材":
        return theme
    return industry


def trial_winners(candidates):
    """强股要求同行业或题材领先，弹性允许独立走强。两类各取最先出现的一席。"""
    result = []
    legs = set()
    codes = set()
    for q in candidates:
        leg = q["leg"]
        if leg not in ("强股", "弹性") or leg in legs or q["code"] in codes:
            continue
        if leg == "强股" and not (q["ind"] or q["themed"]):
            continue
        result.append(q)
        legs.add(leg)
        codes.add(q["code"])
    return result


def grouped(r):
    if r in ("容量补涨", "放量替补"):
        return "容量"
    if r.startswith("底仓"):
        return "试仓"
    if r in ("人气回升", "辨识度回流", "观察·回访", "观察·旧强调整", "前排回调", "观察·高位分歧"):
        return "回流"
    if r in ("竞价接力", "观察·动量加速", "开盘加速", "炸板转强", "前板分歧", "低量换手"):
        return "接力"
    raise ValueError(r)


def decorate(q, peers, src):
    k = q["code"]
    t = q["at"]
    v = q["rule"]
    r = dict(q, **peers.get(k, {}))
    age = tm(t) - tm(q["first"]) if q.get("first") else 0
    low = v in ("放量替补", "容量补涨") and q["amt"] < 30
    stale = v == "辨识度回流" and age > 30
    hot = q.get("nzt", 0) >= 2 or q.get("r5", 0) > 20
    lead = r.get("vol_rank", 99) <= 3
    opener = r.get("peer_high", 0) >= 3 and r.get("gap_rank", 99) <= 5 and r.get("peer_gap", -100) >= 0.5
    crowd = q.get("linked", 0) >= 1
    wide = q.get("industry_count", 0) >= 2 and q.get("industry_count", 0) >= max(q.get("industry_n", 0), 30) * 0.01
    rivals = [
        b for b in src if b["at"] == t and b["code"] != k and b["industry"] and b["industry"] == q.get("industry")
    ]
    rankamt = 1 + sum(b["amt"] > q.get("amt", 0) for b in rivals)
    high = rankamt == 1 and (lead or q.get("amt", 0) >= 50)
    if v in ["竞价接力", "炸板转强", "开盘加速"]:
        role = "开盘领涨" if opener or (v == "竞价接力" and q["auction"] >= 2) else "孤立急拉"
    elif v == "辨识度回流":
        role = "开板再起" if lead and crowd and not stale else "开板滞留"
    elif high and (opener or crowd or wide):
        role = "容量主力"
    elif (opener or crowd) and rankamt <= 2 and q["acc"] >= 2:
        role = "加速接替"
    else:
        role = "普通跟随"
    r.update(
        role=role,
        age=age,
        low=low,
        stale=stale,
        hot=hot,
        lead=lead,
        opener=opener,
        crowd=crowd,
        wide=wide,
        rankamt=rankamt,
        rivals=len(rivals),
    )
    return r


def size(z):
    if z["hot"] or z["role"] in ("孤立急拉", "开板滞留", "普通跟随"):
        return 0.05
    prior = z.get("prev", 0) >= 20
    if z["at"] >= 945 and prior and z.get("amt", 0) >= 30 and z["role"] == "容量主力":
        return 0.30
    return 0.15


def votes(q):
    v = q["rule"]
    t = q["at"]
    role = q["role"]
    act = q.get("acc", 0)
    if v in ("竞价接力", "炸板转强", "开盘加速") and role == "开盘领涨":
        return "前排"
    if v == "辨识度回流":
        if role == "开板再起":
            return "再起"
    if v not in ("容量补涨", "放量替补"):
        return ""
    if t < 1030 or q["g"] < 5 or q["amt"] < 20:
        return ""
    if role == "容量主力" and q["opener"] and not q["low"] and not q["hot"] and act > 0:
        return "核心"
    if role == "加速接替":
        return "次强"
    if role == "容量主力" and q["crowd"] and q["lead"] and act >= 2 and not q["hot"]:
        return "反超"
    return ""


def compete_roles(orig, extra):

    buckets: dict[tuple, dict] = defaultdict(dict)
    seen = set()
    spent = set()
    answer = []
    for q in orig + extra:
        leg = votes(q)
        k = q["code"]
        if not leg:
            continue
        if leg == "核心" and q["at"] < 1045:
            continue
        if leg != "反超" and q not in orig:
            continue
        buckets[q["at"], leg].setdefault(k, q)
    for (t, leg), pool in sorted(buckets.items(), key=lambda z: (z[0],)):
        if leg in spent:
            continue
        items = [p for k, p in pool.items() if k not in seen]
        if not items:
            continue
        best = max(
            items,
            key=lambda x: (
                math.log1p(x["amt"])
                + 0.20 * min(x.get("g", 0), 10)
                + 0.25 * min(x.get("acc", 0), 5)
                + 0.5 * x["crowd"]
                + 0.5 * x["lead"]
                - x["hot"]
            ),
        )
        seen.add(best["code"])
        spent.add(leg)
        answer.append(dict(best, leg=leg, alternatives=len(items)))
    return answer


def anchor(q):
    leg = q["leg"]
    v = q["amt"]
    strong = q["order"] <= 3 and q["friends"] >= 1
    if leg == "核心" and q["budget"] >= 0.45:
        return "容量与加速"
    if (
        leg == "前排"
        and q["rule"] == "炸板转强"
        and (q["auction"] >= 0.8)
        and (q["gap"] >= 5)
        and q.get("opener")
        and (q["prior_count"] >= 3)
    ):
        return "昨炸板今高开"
    if (
        leg == "近期触板"
        and q.get("ratio", 0) >= 50
        and (q.get("linked", 0) >= 2)
        and (v >= 10)
        and (q["back"] <= 1)
        and strong
    ):
        return "高标靠近涨停"
    if (
        leg == "反超"
        and strong
        and (q["edge"] >= 0.5)
        and (q["order"] == 1)
        and (v >= 50)
        and (q.get("rivals", 0) >= 1)
        and (q.get("acc", 0) >= 2)
    ):
        return "单一方向领先"
    return ""


def lead_order(rows):
    """同一分支只用当时可见的竞争者，早时点已分配的席位不被事后改写。"""
    seen = set()
    anchor_taken = False
    supplemental = False
    for q in sorted(
        rows,
        key=lambda r: (r["at"], not r["primary_role"], -(r["heat"] + 0.2 * r["g"] + math.log1p(r["amt"])), r["code"]),
    ):
        if q["code"] in seen:
            continue
        b = q["budget"]
        flag = ""
        if q["primary_role"]:
            flag = anchor(q)
            if flag and not anchor_taken:
                b = 0.55
                anchor_taken = True
            elif flag or (anchor_taken and b >= 0.30):
                b = 0.15
        else:
            if supplemental:
                continue
            if q["leg"] == "前板分歧":
                if q["prior_count"] < 6 or not 5 <= q["gap"] <= 9:
                    continue
            elif q["order"] != 1 or q["friends"] < 2:
                continue
            elif q["leg"] == "低量换手":
                if not (q["g"] >= 7 and q["gap"] >= 4 and q["lift"] > 0 and q["lastlb"] == 1):
                    continue
            elif q["leg"] == "前排回调":
                if not (q["g"] >= q["gap"] and q["lift"] > 0):
                    continue
            elif q["leg"] != "人气回升" or q["lift"] < 1:
                continue
            supplemental = True
            b = 0.08
        seen.add(q["code"])
        yield dict(q, budget=b, conviction=flag)


def initial(rows):
    """不引入研报或消息评分，行业共振与涨停时刻只计已发生的部分。"""
    slots = defaultdict(list)
    for r in rows:
        k = r["rule"]
        t = r["at"]
        amount = r["amt"]
        g = r["g"]
        same = r["industry_count"] >= 2 and r["industry_count"] >= max(30, r["industry_n"]) * 0.01
        network = same or r["linked"] >= 1
        strong = r["linked"] >= 2 or (same and r["industry_count"] >= 4)
        active = r["breadth"] >= 35
        early = (r["premium"] or 0) > 0
        if k == "容量补涨":
            if not (
                network
                and (active or strong or amount >= 30)
                and amount >= 10
                and ((t == 945 and strong) or (t in (1045, 1315) and g >= 5))
            ):
                continue
            value = 0.30 * min(g, 10) + 0.25 * min(r["acc"], 5) + 0.2 * min(r["lift"], 4) - 0.5 * r["back"]
        elif k == "辨识度回流":
            if not (t in (1045, 1315) and (r["linked"] or r["nzt"] >= 3) and r["lift"] >= 0):
                continue
            value = 0.5 * r["nzt"] + 0.18 * min(r["rise"], 16) + 0.65 * (r["first"] <= 945)
        elif k in ("炸板转强", "竞价接力", "开盘加速"):
            if k == "炸板转强" and not (early or active):
                continue
            if k == "竞价接力" and not (active and early and r["nzt"] >= 2 and r["auction"] >= 1):
                continue
            if k == "开盘加速" and not (g >= 8 and r["prev"] >= 10 and (early or active)):
                continue
            value = 0.25 * g + 0.6 * (k == "炸板转强") + 0.5 * math.log1p(20 * r["auction"] / max(r["prev"], 1))
        else:
            continue
        strength = 0.35 * min(r["linked"], 3) + 0.4 * same + 0.2 * max(-2, min(r["sector_alpha"], 2))
        value += math.log1p(min(amount, 100)) + 0.3 * min(2, r["lhb"]) + strength
        slots[t, "竞价" if t <= 931 else k].append(dict(r, score=round(value, 5)))
    # 入围时间相同才比较成交额，单独保留一次放量替补。
    for t in (1045, 1110, 1345):
        opportunities = [
            r
            for r in rows
            if r["at"] == t
            and r["rule"] == "容量补涨"
            and r["amt"] >= 20
            and r["acc"] >= 2
            and r["g"] >= 5
            and (r["linked"] >= 1 or r["industry_count"] >= max(2, r["industry_n"] * 0.01))
        ]
        if opportunities:
            slots[t, "放量替补"].append(dict(max(opportunities, key=lambda z: z["amt"]), rule="放量替补", score=0))
            break
    accepted = []
    seen = set()
    spent = set()
    for (_, slot), items in sorted(slots.items()):
        if slot in spent:
            continue
        winner = next((r for r in sorted(items, key=lambda z: (-z["score"], z["code"])) if r["code"] not in seen), None)
        if winner:
            accepted.append(winner)
            seen.add(winner["code"])
            spent.add(slot)
    return accepted


class MarketDay:
    def __init__(self, market, d, cutoff=1500):
        self.quotes: dict[str, dict] = {}
        self.market = market
        self.d = d
        self.i = market.day_at[d]
        if self.i < 65:
            raise ValueError("缺少 65 个历史交易日")
        self.a = market.a
        self.cutoff = cutoff
        self.bars = {}
        self.checked = set()
        self.missing = set()
        self.grades = {}
        self.bse = market.bse

    def daily(self, k):
        if k not in self.quotes:
            self.quotes[k] = self.market.quote(self.d, k)
        return self.quotes[k]

    def tape(self, k):
        return self.bars.get(k)

    def prefetch(self, codes):
        pending = {k for k in codes if "退" not in self.daily(k).get("name", "")} - self.checked
        if not pending:
            return
        self.checked.update(pending)
        rows = self.market.minutes(self.d, pending)
        for k in pending:
            b = rows.get(k)
            if b and b.get("auc") and abs(self.daily(k)["o"] - b["auc"][0]) < 0.006:
                self.bars[k] = b
            elif not self.daily(k).get("halt"):
                self.missing.add(k)

    @cached_property
    def themes(self):
        hist: dict = {}
        prior: Counter = Counter()
        old: Counter = Counter()
        for offset in range(1, 46):
            day = self.market.days[self.i - offset]
            for k, ls in self.market.themes(day).items():
                if k not in self.market.code_at:
                    continue
                hist.setdefault(k, (day, ls))
                if offset <= 3:
                    prior[ls[0]] += 1
                elif offset <= 9:
                    old[ls[0]] += 1
        return hist, prior, old

    @cached_property
    def industry(self):
        return self.market.industry(self.d)

    @cached_property
    def features(self):
        i = self.i
        p = i - 1
        valid = (
            self.market.present[p]
            & (self.a["st"][p] == 0)
            & (self.a["board"][p] != self.bse)
            & (self.a["halt"][p] == 0)
            & (self.a["pc"][p] > 0)
            & (self.a["amt"][p] > 0)
        )
        amt = val(self.a["amt"][p]) / 1e8
        prev = val(self.a["c"][p])
        ld = self.a["ld"][p]
        with np.errstate(invalid="ignore", divide="ignore"):
            rr = val(self.a["c"][i - 21 : i] / self.a["pc"][i - 21 : i], 1)
            ret5 = 100 * (np.prod(rr[-5:], axis=0) - 1)
            ret20 = 100 * (np.prod(rr[-20:], axis=0) - 1)
            daily = (rr[-1] - 1) * 100
            av5 = val(self.a["amt"][p - 5 : p]).mean(axis=0) / 1e8
            cp = val((prev - self.a["l"][p]) / (self.a["h"][p] - self.a["l"][p]), 0.5)
            high = np.min(np.cumprod(rr[::-1], axis=0)[:19], axis=0) >= 0.99999
            vol = val((self.a["h"][i - 10 : i] - self.a["l"][i - 10 : i]) / self.a["pc"][i - 10 : i]).mean(axis=0) * 100
            gap = val((self.a["o"][i] / self.a["pc"][i] - 1) * 100, -999)
            gap[~self.market.present[i] | (self.a["o"][i] <= 0)] = -999
        prev2 = (self.a["touch"][p - 1 : i] > 0).any(axis=0)
        touch5 = (self.a["touch"][i - 5 : i] > 0).any(axis=0)
        zt = self.a["zt"][p] > 0
        zb = self.a["zb"][p] > 0
        lb = np.maximum(0, self.a["lb"][p])
        touch20 = (self.a["touch"][i - 20 : i] > 0).sum(axis=0)
        recent_lhb = self.a["lhb"][i - 5 : i]
        if np.any((recent_lhb < 0) & self.market.present[i - 5 : i]):
            self.market.warnings.append("部分交易日的前五日龙虎榜资料不全，上榜次数只计已确认的记录，相关排名和筛选可能受影响")
        lhb = (recent_lhb > 0).sum(axis=0)
        # Attention proxies, frozen before the execution simulation. Cap size benefit above ~ 50 yi.
        score = (
            np.log1p(np.minimum(amt, 50))
            + 0.7 * np.log1p(np.minimum(av5, 50))
            + 0.55 * np.minimum(lhb, 2)
            + 0.55 * np.log1p(touch20)
            + 0.10 * np.minimum(vol, 12)
            + 0.45 * high
        )
        active = valid & (gap > -99) & (ld > 20) & (amt >= 1)
        recent = valid & prev2
        other = active & (~recent)
        ipo = valid & (ld >= 1) & (ld <= 20) & (gap > -99)
        # Positions outside the supplied two-session minute pool are requested regardless of subsequent outcomes.
        lists = {
            "前排": top(other & (gap >= 1) & (gap <= 8), score + 0.24 * np.minimum(gap, 5) + 0.8 * (daily < 0), 4),
            "修复": top(other & (gap >= -5) & (gap < 1) & (daily <= -2), score + 0.15 * np.minimum(10, -daily), 3),
            "次新": top(ipo & (amt >= 5), np.log1p(amt) + 0.4 * (ld <= 5) + 0.4 * (cp > 0.6), 2),
            "延续": top(other & touch5 & (gap >= -3) & (gap < 5), score + 0.1 * gap, 2),
        }
        watch = {self.market.codes[int(j)]: "前两日触板" for j in np.flatnonzero(recent)}
        for name, js in lists.items():
            for j in js:
                watch.setdefault(self.market.codes[j], name)
        return dict(
            valid=valid,
            amt=amt,
            ld=ld,
            ret5=ret5,
            ret20=ret20,
            daily=daily,
            cp=cp,
            high=high,
            vol=vol,
            gap=gap,
            prev2=prev2,
            touch5=touch5,
            zt=zt,
            zb=zb,
            lb=lb,
            touch20=touch20,
            lhb=lhb,
            score=score,
            watch=watch,
        )

    def liquid(self):
        f = self.features
        i = self.i
        return (
            f["valid"]
            & ((f["amt"] >= 10) | f["zt"])
            & (f["gap"] > -99)
            & (self.a["board"][i] != self.bse)
            & (self.a["st"][i] == 0)
            & (self.a["halt"][i] == 0)
        )

    def baskets(self):
        f = self.features
        ok = self.liquid()
        score = f["score"]
        amt = f["amt"]
        gap = f["gap"]
        lb = f["lb"]
        special = {self.market.codes[j]: "高振幅" for j in top(f["valid"] & (amt >= 10) & (f["ld"] >= 10), f["vol"], 5)}
        watch = f["watch"].copy()
        # Auction shortlist by historic turnover, board momentum, repeated attention and gap.
        groups = {
            "成交龙头": top(
                ok & (amt >= 10) & (gap >= 1.5) & (gap < 9.95), np.log1p(amt) + 0.28 * gap + 0.15 * f["lhb"], 4
            ),
            "回流": top(
                ok & (amt >= 10) & (gap >= -6) & (gap < 1.5),
                score + 0.7 * np.clip(f["lhb"], 0, 3) + 0.6 * f["touch5"] + 0.06 * abs(f["daily"]),
                3,
            ),
            "连板": top(ok & f["zt"] & (lb >= 2), lb + 0.15 * score, 3),
            "突破": top(ok & f["high"] & (gap > 0), np.log1p(amt) + 0.18 * gap, 2),
        }
        for source, values in groups.items():
            for j in values:
                watch.setdefault(self.market.codes[j], source)
        watch.update(special)
        return watch

    def enrich(self, original):
        f = self.features
        g = f["gap"]
        amt = f["amt"]
        m = self.liquid() & ~f["prev2"] & (f["ld"] >= 10)
        # Expand from high-volume leaders to positive-gap leaders, active pullbacks, and repeatedly listed names.
        ll = dict(original)
        for key, ids in [
            ("容量高开", top(m & (g >= 1.5) & (g < 9.95), np.log1p(amt) + 0.25 * g, 8)),
            (
                "多次上榜",
                top(
                    m & (f["lhb"] >= 2) & (g >= -1.5) & (g <= 4),
                    f["touch20"] * 0.25 + f["lhb"] + np.log1p(amt) * 0.2,
                    4,
                ),
            ),
            ("低位回流", top(m & (f["daily"] < -2) & (g > 1.5) & (g < 6), np.log1p(amt) + g * 0.25, 2)),
        ]:
            for j in ids:
                ll.setdefault(self.market.codes[j], key)
        return ll

    @cached_property
    def relative(self):
        q = slice(self.i - 65, self.i - 5)
        with np.errstate(invalid="ignore", divide="ignore"):
            returns = self.a["c"][q] / self.a["pc"][q] - 1
            returns[(self.a["halt"][q] != 0) | (self.a["st"][q] != 0) | ~self.market.present[q]] = np.nan
            res = returns - np.nanmean(returns, axis=1)[:, None]
            z = res - res.mean(axis=0)
            z /= np.linalg.norm(z, axis=0)
        return z

    def meta(self, watch):
        """历史联动强度与行业触板时刻。累计触板只统计严格早于观察时点的记录。"""
        f = self.features
        i = self.i
        dt, ind = self.industry
        valid = f["valid"]
        r = self.relative
        js = [self.market.code_at[k] for k in watch]
        sel = np.array([j for j in js if np.isfinite(r[0, j])], dtype=int)
        cols = np.flatnonzero(np.isfinite(r[0]) & valid)
        near = {}
        if len(sel) and len(cols) >= 20:
            mat = r[:, sel].T @ r[:, cols]
            mat[sel[:, None] == cols[None, :]] = -2
            ix = np.argpartition(-mat, 19, axis=1)[:, :20]
            for j, ng in zip(sel, cols[ix]):
                near[j] = ng
        # Precompute historic sector statistics and actual first limit timestamps for cumulative counts.
        by = {}
        rr = np.nanmean(f["daily"][valid])
        for tag in np.unique(ind[js]):
            g = np.flatnonzero((ind == tag) & valid)
            if not tag or len(g) < 10:
                continue
            times = sorted(int(t) for t in self.a["mfs"][i, g] if 925 <= t <= 1500)
            by[tag] = (len(g), float(f["daily"][g].sum()), times)
        return dt, ind, near, by, rr

    def build(self, watch, cut=1415):
        f = self.features
        i = self.i
        p = i - 1
        dt, ind, near, by, rr = self.meta(watch)
        ctx = self.market.side[p]["market"]
        results = []
        for k, source in watch.items():
            j = self.market.code_at[k]
            if (
                not self.market.present[i, j]
                or self.a["st"][i, j]
                or self.a["halt"][i, j]
                or self.a["board"][i, j] == self.bse
                or "退" in self.daily(k)["name"]
            ):
                continue
            b = self.tape(k)
            if not b or not b["auc"] or abs(b["auc"][0] - self.a["o"][i, j]) > 0.006:
                continue
            op, v = b["auc"]
            pc = float(self.a["pc"][i, j])
            up = self.daily(k)["up"] or 1e8
            if pc <= 0:
                continue
            gap = (op / pc - 1) * 100
            prev = float(f["amt"][j])
            au = op * v / 1e6
            industry = str(ind[j])
            n, sm, times = by.get(industry, (0, 0, []))
            own = self.a["mfs"][i, j]
            own_valid = bool(f["valid"][j] and n)
            yesterday_alpha = (sm - f["daily"][j]) / (n - 1) - rr if own_valid else 0.0
            peers = near.get(j, [])
            ptime = sorted(int(t) for t in self.a["mfs"][i, peers] if 925 <= t <= 1500)
            lhb = int(f["lhb"][j])
            hot = int(f["touch20"][j])
            nzt = int((self.a["zt"][i - 10 : i, j] > 0).sum())
            m = 0
            low = op
            hi = op
            price = op
            turn = op * v
            hands = v
            hit = 925 if op >= up - 1e-5 else None
            last = g0 = gap
            for t in TIMES:
                if t > cut:
                    break
                while m < len(b["t"]) and b["t"][m] <= t:
                    low = min(low, b["l"][m])
                    hi = max(hi, b["h"][m])
                    price = b["c"][m]
                    turn += b["a"][m]
                    hands += b["v"][m]
                    if hit is None and hi >= up - 1e-5:
                        hit = b["t"][m]
                    m += 1
                if t != 925 and (not m or b["t"][m - 1] != t):
                    continue
                if not hands:
                    continue
                amt = turn / 1e6
                vw = turn / hands
                lift = 100 * (price / vw - 1)
                gain = 100 * (price / pc - 1)
                rise = 100 * (price / low - 1)
                back = (hi - price) / pc * 100
                delta = gain - last
                last = gain
                if t == 945:
                    g0 = gain
                event = None
                if price >= up - 1e-5:
                    continue
                if t == 925:
                    if f["zb"][j] and f["high"][j] and f["cp"][j] >= 0.6 and 5 <= gap <= 9 and au >= 0.5:
                        event = "炸板转强"
                    elif f["zt"][j] and 3 <= gap <= 8 and au >= 0.5 and au >= prev * 0.05:
                        event = "竞价接力"
                elif t == 931:
                    if hit is None and gap >= 2 and gain >= 7 and amt >= 4 and lift > 0 and back <= 0.5:
                        event = "开盘加速"
                elif (
                    t == 945
                    and source == "高振幅"
                    and low <= pc * 0.95
                    and rise >= 2
                    and price <= pc
                    and amt >= 5
                    and lift >= -6
                ):
                    event = "急跌修复"
                elif (
                    amt >= 5
                    and hit is None
                    and 4 <= gain <= 15
                    and lift > 0
                    and back <= 1.3
                    and (t == 945 or delta >= 0.75 or gain >= g0 + 2)
                ):
                    event = "容量补涨"
                elif (
                    t >= 1030
                    and hit
                    and gain >= 6
                    and back <= 4
                    and amt >= 5
                    and rise >= 5
                    and (nzt >= 2 or lhb >= 2 or hot >= 4)
                ):
                    event = "辨识度回流"
                if not event:
                    continue
                nt = bisect_right(ptime, t - 1)
                nb = bisect_right(times, t - 1) - int(own_valid and 925 <= own < t)
                results.append(
                    dict(
                        code=k,
                        at=t,
                        rule=event,
                        origin=source,
                        price=price,
                        industry=industry,
                        ref_date=dt,
                        amt=round(amt, 4),
                        gap=round(gap, 3),
                        auction=round(au, 4),
                        prev=round(prev, 4),
                        g=round(gain, 4),
                        acc=round(delta, 4),
                        lift=round(lift, 4),
                        rise=round(rise, 4),
                        back=round(back, 4),
                        first=hit,
                        nzt=nzt,
                        lhb=lhb,
                        hot=hot,
                        prior=round(float(f["daily"][j]), 3),
                        r5=round(float(f["ret5"][j]), 3),
                        ld=int(self.a["ld"][i, j]),
                        sector_alpha=round(float(yesterday_alpha), 3),
                        linked=nt,
                        industry_count=nb,
                        industry_n=n,
                        board=self.daily(k)["board"],
                        breadth=float(ctx["up_ratio"]),
                        premium=ctx["zt_premium"],
                    )
                )
        return results

    def extension(self):
        f = self.features
        i = self.i
        amp = f["amt"]
        gap = f["gap"]
        lhb = f["lhb"]
        u = (
            f["valid"]
            & (gap >= -3)
            & (gap < 9.9)
            & (f["ld"] >= 15)
            & (amp >= 10)
            & ~f["prev2"]
            & (self.a["halt"][i] == 0)
            & (self.a["st"][i] == 0)
        )
        hist = (self.a["touch"][i - 12 : i - 2] > 0).sum(0)
        base = np.log1p(amp) + 0.25 * lhb + 0.2 * np.minimum(hist, 3) - 0.08 * abs(f["ret5"]) + 0.13 * gap
        # recent former leaders and high-turnover rebounds; no public positions
        return list(
            dict.fromkeys(
                [
                    self.market.codes[j]
                    for j in top(u & (hist > 0) & (gap >= 0), base, 4)
                    + top(u & (f["ret5"] < 0) & (gap >= 1.5), base, 2)
                ]
            )
        )

    def recovery(self, ctx):
        ranking = self.view(ctx, 945)
        f = self.features
        a0 = f["amt"]
        g = f["gap"]
        w: list[str] = []
        for key in list(ranking)[:3]:
            js = ctx["members"][key]
            valid = [
                j
                for j in js
                if 1.0 <= g[j] <= 5
                and a0[j] >= 20
                and -18 <= f["ret5"][j] <= 0
                and f["ld"][j] >= 20
                and not f["prev2"][j]
                and ctx["tags"][self.market.codes[j]][1][0] == key
            ]
            score = lambda j: np.log1p(a0[j]) + 0.2 * g[j] + 0.3 * min(f["lhb"][j], 2)
            w.extend(self.market.codes[j] for j in sorted(valid, key=score, reverse=True)[:2])
        return w

    def initgroups(self):
        i = self.i
        f = self.features
        hm, pr, old = self.themes
        members = defaultdict(list)
        for k, (day, ls) in hm.items():
            j = self.market.code_at[k]
            if f["valid"][j] and self.a["halt"][i, j] == 0 and self.a["st"][i, j] == 0 and f["gap"][j] > -99:
                for v in ls[:2]:
                    members[v].append(j)
        return dict(tags=hm, prior=pr, older=old, members=members)

    def view(self, ctx, t):
        i = self.i
        f = self.features
        out = {}
        for tag, js in ctx["members"].items():
            if len(js) < 6:
                continue
            n = len(js)
            g = f["gap"][js]
            mfs = self.a["mfs"][i, js]
            touch = int(((mfs >= 925) & (mfs < t)).sum())
            start = int((g >= 2).sum())
            median = float(np.median(g))
            cnt = int(ctx["prior"][tag])
            base = int(ctx["older"][tag])
            heat = min(2.0, math.log1p(cnt) / 1.6) + min(1.0, (cnt + 0.5) / (base * 0.5 + 1) / 2)
            auction = min(2.0, start * 10 / (n + 15)) + 0.4 * min(1, max(-1, median))
            tape = min(3.5, 25 * touch / (n + 15)) + 0.45 * min(3, touch)
            score = round(heat + auction + tape, 5)
            out[tag] = dict(
                name=tag,
                n=n,
                prior=cnt,
                old=base,
                opening=start,
                median=round(median, 3),
                touch=touch,
                score=score,
                pulse=round(auction + tape, 4),
            )
        seq = sorted(out, key=lambda v: (-out[v]["score"], v))
        for r, key in enumerate(seq):
            out[key]["rank"] = r + 1
        return {key: out[key] for key in seq}

    def observe(self, ctx, ranks, k, t):
        before, ls = ctx["tags"].get(k, ("", []))
        pool = ranks[t]
        tag = next(iter(ls), "")
        best = min(ls[:2], key=lambda x: pool.get(x, {}).get("rank", 999), default="")
        r = pool.get(best, {})
        selft = int(self.a["mfs"][self.i, self.market.code_at[k]])
        companions = max(0, r.get("touch", 0) - int(925 <= selft < t))
        return dict(
            asof=before,
            primary=tag,
            theme=best,
            order=r.get("rank", 99),
            heat=r.get("score", 0),
            prior_count=r.get("prior", 0),
            friends=companions,
            opengroup=r.get("opening", 0),
            edge=round(list(pool.values())[0]["score"] - list(pool.values())[1]["score"], 4) if len(pool) > 1 else 0,
        )

    def newrow(self, k, t, leg, ranks, ctx, f):
        p = self.point(k, t)
        if not p or p["locked"]:
            return
        z = self.observe(ctx, ranks, k, t)
        j = self.market.code_at[k]
        return dict(
            **z,
            **p,
            leg=leg,
            code=k,
            rule=leg,
            at=t,
            target=True,
            prev=round(float(f["amt"][j]), 3),
            r5=round(float(f["ret5"][j]), 3),
            lastlb=int(f["lb"][j]),
            budget=0.10,
            primary_role=False,
        )

    def candidates(self, base, orig, wide, rec, ctx, ranks):
        f = self.features
        day = []
        i = self.i
        for q in base:
            row = self.observe(ctx, ranks, q["code"], q["at"])
            day.append(dict(q, **row, primary_role=True, lastlb=int(f["lb"][self.market.code_at[q["code"]]])))
        for k in orig:
            j = self.market.code_at[k]
            if not f["valid"][j] or self.a["st"][i, j] or self.a["halt"][i, j]:
                continue
            # A failed breakout yesterday, credible demand in the auction.
            if f["zb"][j] and f["amt"][j] >= 20 and 3 <= f["gap"][j] < 9.8:
                q = self.newrow(k, 925, "前板分歧", ranks, ctx, f)
                if q and q["auction"] >= 0.8 and q["prior_count"] >= 3:
                    day.append(q)
            # Early squeeze following a heavily locked close, or releases after repeated one-price boards.
            if f["zt"][j] and f["gap"][j] >= 3 and f["amt"][j] <= 10:
                q = self.newrow(k, 931, "低量换手", ranks, ctx, f)
                if (
                    q
                    and q["g"] >= 5
                    and q["amt"] >= 1.5
                    and q["amt"] >= q["prev"] * 0.5
                    and q["lift"] > 0
                    and q["prior_count"] >= 2
                ):
                    day.append(q)
        for k in dict.fromkeys(rec + wide):
            j = self.market.code_at[k]
            q = self.newrow(k, 945, "前排回调", ranks, ctx, f)
            if not q or q["amt"] < 5 or q["hit"]:
                continue
            if k in rec and q["g"] >= 1 and q["order"] <= 5 and q["friends"] >= 1:
                day.append(q)
            elif q["g"] >= 4 and q["lift"] > 0 and q["order"] <= 3 and q["friends"] >= 1 and f["lhb"][j] >= 1:
                day.append(dict(q, rule="人气回升", leg="人气回升"))
        return day

    def mt(self, k, t):
        if t > self.cutoff:
            return None
        b = self.tape(k)
        if not b:
            return None
        i = bisect_right(b["t"], t)
        if t == 925 and b["auc"]:
            return (b["auc"][0], b["auc"][0])
        if not i or b["t"][i - 1] != t:
            return None
        amt = sum(b["a"][:i])
        vol = sum(b["v"][:i])
        if b["auc"]:
            amt += b["auc"][0] * b["auc"][1]
            vol += b["auc"][1]
        return (b["c"][i - 1], amt / vol if vol else 0)

    def nextbar(self, k, t):
        if (930 if t == 925 else t + 1) > self.cutoff:
            return None
        b = self.tape(k)
        if not b:
            return None
        ix = bisect_right(b["t"], t)
        if (
            ix >= len(b["t"])
            or b["t"][ix] > self.cutoff
            or b["t"][ix] != (930 if t == 925 else t + 1)
            or b["t"][ix] > 1455
        ):
            return None
        return (b["t"][ix], b["o"][ix], b["v"][ix] * 100)

    def amount(self, k, t):
        b = self.tape(k)
        if not b:
            return None
        return (sum(b["a"][: bisect_right(b["t"], t)]) + (b["auc"][0] * b["auc"][1] if b["auc"] else 0)) / 1000000.0

    def point(self, k, t):
        if t > self.cutoff:
            return None
        b = self.tape(k)
        bar = self.daily(k)
        if not b or not b["auc"] or (not bar) or (not bar["pc"]) or (abs(bar["o"] - b["auc"][0]) > 0.006):
            return None
        z = self.mt(k, t)
        if not z:
            return None
        p, v = z
        pc = bar["pc"]
        gap = 100 * (b["auc"][0] / pc - 1)
        it = bisect_right(b["t"], t)
        peak = max([bar["o"]] + b["h"][:it])
        up = bar["up"] or 1000000.0
        return dict(
            amt=round(self.amount(k, t), 4),
            g=round(100 * (p / pc - 1), 3),
            gap=round(gap, 3),
            lift=round(100 * (p / v - 1), 3) if v else 0,
            locked=p >= up - 1e-05,
            hit=peak >= up - 1e-05,
            auction=round(self.amount(k, 925), 4),
            back=round(100 * (peak - p) / pc, 3),
        )

    @cached_property
    def frame(self):
        f = self.features
        i = self.i
        dt, ind = self.industry
        if dt >= self.d:
            raise ValueError("行业截面晚于允许时点")
        ok = f["valid"] & (self.a["halt"][i] == 0) & (self.a["st"][i] == 0) & (f["gap"] > -99)
        groups = defaultdict(list)
        for k, (b, tags0) in self.themes[0].items():
            if b >= self.d:
                raise ValueError("题材信息晚于允许时点")
            j = self.market.code_at[k]
            if ok[j]:
                for h in tags0[:2]:
                    groups[h].append(j)
        return (f, i, ind, ok, groups)

    def grade(self, k):
        if k not in self.grades:
            self.grades[k] = self._grade(k)
        return self.grades[k]

    def _grade(self, k):
        f, i, ind, ok, groups = self.frame
        j = self.market.code_at[k]

        def ranks(js):
            if len(js) < 3 or j not in js:
                return [999] * 4
            return [int(1 + (f[z][js] > f[z][j]).sum()) for z in ["amt", "gap", "ret5", "ret20"]]

        r, g, p, m = ranks(np.flatnonzero(ok & (ind == ind[j])) if ind[j] else [])
        ht = self.themes[0].get(k, ["", []])[1][:2]
        ls = [(*ranks(groups[t]), t) for t in ht if len(groups[t]) >= 6]
        a0, b0, c0, d0, tag = min(ls, key=lambda x: (min(x[1], x[2]), x[0])) if ls else (999, 999, 999, 999, "")
        return dict(
            r=r,
            g=g,
            p=p,
            m=m,
            ar=a0,
            ag=b0,
            ap=c0,
            am=d0,
            theme=tag,
            industry=str(ind[j]),
            r5=round(float(f["ret5"][j]), 4),
            r20=round(float(f["ret20"][j]), 4),
            lb=int(f["lb"][j]),
            gap=round(float(f["gap"][j]), 4),
            amt=round(float(f["amt"][j]), 4),
            n5=int(sum(self.a["zt"][i - 5 : i, j] > 0)),
            n10=int(sum(self.a["zt"][i - 10 : i, j] > 0)),
        )

    def trials(self, pool):
        rows = []
        for leg, ks in pool.items():
            for k in ks:
                v = self.grade(k)
                t = {"强股": 1030, "首板": 925, "弹性": 1045}[leg]
                u = self.point(k, t)
                if not u or u["locked"]:
                    continue
                g = u["g"]
                vol = u["amt"]
                ldt = peers(v, "行业")
                lt = peers(v, "题材")
                if leg == "首板":
                    if not (u["auction"] >= 0.1 and u["auction"] >= v["amt"] * 0.05 and (u["gap"] >= 3)):
                        continue
                    strength = u["auction"] / v["amt"] + (0.5 if v["amt"] <= 5 else 0) + min(6, u["gap"]) * 0.1
                if leg == "强股":
                    if not (vol >= 3 and -9 <= g <= 2 and (v["lb"] >= 2) and (v["gap"] >= -1)):
                        continue
                    strength = min(5, v["lb"]) + max(0, u["gap"] - g) * 0.1 + min(100, v["r20"]) * 0.02
                if leg == "弹性":
                    if not (g >= 10 and vol >= 2 and (u["lift"] > 0) and (u["back"] <= 4)):
                        continue
                    strength = g * 0.3 + u["lift"] * 0.2
                rows.append(
                    dict(
                        code=k,
                        at=t,
                        leg=leg,
                        rule="底仓·" + leg,
                        budget=0.08,
                        target=True,
                        score=round(strength + ldt * 1.25 + lt * 0.75, 4),
                        ind=ldt,
                        themed=lt,
                        trigger=self.grade(k),
                        **u,
                    )
                )
        return sorted(rows, key=lambda p: (p["at"], -p["score"], p["code"]))

    def pool(self):
        i = self.i
        f = self.features
        g = f["gap"]
        u = (
            f["valid"]
            & (self.a["halt"][i] == 0)
            & (self.a["st"][i] == 0)
            & (f["ld"] >= 20)
            & (g >= -6)
            & (g <= 10)
            & (f["amt"] >= 1)
        )
        tw = np.array([c.startswith(("30", "68")) for c in self.market.codes])
        n5 = (self.a["zt"][i - 5 : i] > 0).sum(0)
        n10 = (self.a["zt"][i - 10 : i] > 0).sum(0)
        rate = f["ret5"]
        m = f["ret20"]
        amt = f["amt"]
        early = u & (g >= 2) & (g <= 7) & (f["lb"] == 1) & (amt <= 12) & (rate >= 5) & (rate <= 22)
        hot = u & ((f["lb"] >= 3) | (n5 >= 2) & (rate >= 30) | (n10 >= 3) & (m >= 70)) & (g >= -5) & (amt >= 3)
        accel = u & tw & (f["touch20"] == 0) & (rate >= 15) & (m >= 20) & (amt >= 3) & (g <= 5) & ~f["zt"] & (g >= -3)
        ls = {
            "首板": list(np.flatnonzero(early)),
            "强股": list(np.flatnonzero(hot)),
            "弹性": top(accel, rate + 0.12 * m, 6),
        }
        return {t: [self.market.codes[int(j)] for j in js] for t, js in ls.items()}

    def observations(self, universe):
        out = []
        for branch, ks in universe.items():
            t = {"动量加速": 931, "旧强调整": 1030, "回访": 945, "高位分歧": 945}[branch]
            for k in ks:
                v = self.grade(k)
                z = self.point(k, t)
                if not z or z["locked"]:
                    continue
                g = z["g"]
                op = z["gap"]
                vol = z["amt"]
                lift = z["lift"]
                if branch == "高位分歧":
                    if not (v["p"] <= 3 and v["m"] <= 3 and (v["r"] <= 5) and (g >= -3) and (op >= -2) and (vol >= 1)):
                        continue
                elif branch == "动量加速":
                    if not (g >= 6 and g >= op + 3 and (vol >= 1) and (lift > 0) and (min(v["p"], v["ap"]) <= 3)):
                        continue
                elif branch == "旧强调整":
                    if not (v["m"] <= 3 and v["r"] <= 5 and (g >= 3) and (g >= op + 1) and (vol >= 2) and (lift > 0)):
                        continue
                elif branch == "回访":
                    if not (g >= op + 1.5 and vol >= 2 and lift > 0 and g >= -2):
                        continue
                strength = (
                    math.log1p(vol)
                    + 0.2 * min(10, g - op)
                    + 0.5 * (v["p"] <= 3)
                    + 0.5 * (v["m"] <= 3)
                    + 0.5 * (v["r"] <= 5)
                    + 0.3 * (v["ap"] <= 3)
                )
                out.append(
                    dict(
                        code=k,
                        at=t,
                        rule="观察·" + branch,
                        leg=branch,
                        trigger=v,
                        budget=0.05,
                        target=True,
                        score=round(strength, 5),
                        **z,
                    )
                )
        return sorted(out, key=lambda r: (r["at"], -r["score"], r["leg"], r["code"]))

    def observation_pool(self, memory):
        f = self.features
        i = self.i
        g = f["gap"]
        v = f["amt"]
        p = f["ret5"]
        m = f["ret20"]
        ok = f["valid"] & (self.a["halt"][i] == 0) & (self.a["st"][i] == 0) & (g >= -6) & (g < 9) & (f["ld"] >= 15)
        hist = f["touch20"]
        # rank prior high turnover, dormant prior runners, secondary breakouts and active first boards
        active0 = ok & (v >= 5) & (g < 4) & (hist >= 2) & (m >= 30) & (p < 5)
        hot = ok & f["zt"] & (f["lb"] >= 3) & (v >= 3) & (g <= 4)
        faster = ok & (p >= 15) & (v >= 5) & (g >= 1) & (g <= 5) & (hist > 0) & (~f["zt"])
        model = [
            self.market.code_at[k]
            for k in sorted(memory)
            if ok[self.market.code_at[k]]
            and -5 <= g[self.market.code_at[k]] <= -1.5
            and m[self.market.code_at[k]] >= 15
            and v[self.market.code_at[k]] >= 5
        ]
        sc = 0.035 * m + np.log1p(v) + 0.23 * hist
        obs0 = {
            "旧强调整": top(active0, m + 0.3 * p, 2),
            "高位分歧": top(hot, sc + 0.8 * f["lb"], 5),
            "动量加速": top(faster, p + 0.2 * m + np.log1p(v), 3),
            "回访": sorted(model, key=lambda j: -sc[j])[:2],
        }
        return {n: [self.market.codes[int(j)] for j in ls] for n, ls in obs0.items()}

    def recent(self, k, t):
        b = self.tape(k)
        limit = self.daily(k)["up"]
        times = [j for j, u in zip(b["t"], b["h"]) if j <= t and u >= limit - 0.00001]
        if b["auc"] and b["auc"][0] >= limit - 0.00001:
            times.insert(0, 925)
        if not times or times[-1] > t:
            raise ValueError("触板时间与分钟成交不符")
        return tm(t) - tm(times[-1]), len(times), round(100 * len(times) / (tm(t) - tm(times[0]) + 1), 3)

    def opening(self, k, cost, method):
        v = self.grade(k)
        z = self.daily(k)
        if not z or z["halt"] or (not z["o"]) or (not active(v)) or (not peers(v, method)):
            return ""
        if not 0 < cost < z["o"]:
            return ""
        if 2 <= v["gap"] < 9:
            return "开盘领先"
        if -1 <= v["gap"] < 2 and (v["r5"] >= 30 or v["r20"] >= 65):
            return "强股等修复"
        return ""

    def rebound(self, k, t):
        u = self.point(k, t)
        return bool(u and (not u["locked"]) and (u["lift"] > 0) and (u["g"] >= max(0, u["gap"])) and (u["amt"] >= 1))

    def review_light(self, k, avg, t):
        v = self.grade(k)
        z = self.point(k, t)
        if not z:
            return "缺数据"
        if z["locked"]:
            return "不变"
        if v["gap"] >= 2 and z["g"] >= 2 and (v["g"] <= 5 or v["m"] <= 3 or v["lb"] >= 2):
            return "小加"
        if z["g"] > 0 and z["lift"] > 0 and (z["g"] >= v["gap"] + 1) and (v["r"] <= 10 or v["p"] <= 5):
            return "小加"
        if z["g"] >= -2 and (z["lift"] > 0 or v["m"] <= 3 or v["p"] <= 3):
            return "不变"
        return "清仓"

    def review_heavy(self, k, avg, added, concentration, age, t):
        v = self.grade(k)
        z = self.point(k, t)
        if not z:
            return "缺数据"
        if not added and (concentration < 2 or z["lift"] <= 0):
            return "清仓"
        if z["locked"]:
            return "不变"
        if (
            avg
            and avg > 0
            and (self.daily(k)["o"] > avg)
            and (0 < v["gap"] < 9)
            and (v["g"] <= 2)
            and (v["r"] <= 3)
            and (z["g"] >= 4)
            and (z["lift"] >= 1)
            and (age <= 2)
        ):
            return "净增"
        return "净减"

    def opening_peers(self, watch):
        """用前 65 至前 6 个交易日相对市场的收益相关性找 20 只可比股。"""
        f = self.features
        amt, gap = f["amt"], f["gap"]
        values = self.relative
        js = [self.market.code_at[k] for k in watch]
        cols = np.flatnonzero(np.isfinite(values[0]) & f["valid"] & (gap > -99))
        tgt = np.array(js, dtype=int)[np.isfinite(values[0, js])]
        if len(cols) < 21 or not len(tgt):
            return {}
        matrix = values[:, tgt].T @ values[:, cols]
        matrix[tgt[:, None] == cols[None, :]] = -2
        near = cols[np.argpartition(-matrix, 19, axis=1)[:, :20]]
        return {
            self.market.codes[j]: dict(
                peer_gap=round(float(np.median(gap[ng])), 3),
                peer_high=int(np.sum(gap[ng] >= 2)),
                vol_rank=1 + int(np.sum(amt[ng] > amt[j])),
                gap_rank=1 + int(np.sum(gap[ng] > gap[j])),
            )
            for j, ng in zip(tgt, near)
        }

    def compete(self, watch, enabled):
        rows = self.build(watch, self.cutoff)
        peers = self.opening_peers({r["code"] for r in rows})
        enabled_rows = [q for q in rows if q["rule"] != "急跌修复" and grouped(q["rule"]) in enabled]
        baseline = [decorate(q, peers, rows) for q in initial(enabled_rows)]
        extra = [
            decorate(q, peers, rows)
            for q in enabled_rows
            if q["rule"] == "容量补涨" and q["at"] >= 945 and q["g"] >= 5 and q["amt"] >= 20
        ]
        leaders = compete_roles(baseline, extra)
        for q in leaders:
            q["budget"] = 0.45 if q["leg"] == "核心" and q["lead"] and q["amt"] >= 50 else size(q)
        additions = defaultdict(list)
        for q in baseline:
            if q["rule"] == "辨识度回流" and q["lead"] and q["crowd"]:
                gap, _, ratio = self.recent(q["code"], q["at"])
                if gap <= 5:
                    additions[q["at"], "近期触板"].append(dict(q, ratio=ratio, leg="近期触板", budget=0.05))
        for q in rows:
            if (
                q["at"] == 945
                and q["rule"] == "容量补涨"
                and q["prior"] >= 9.5
                and q["g"] >= 7
                and q["acc"] >= 2
                and q["amt"] >= 5
            ):
                additions[945, "早盘延续"].append(dict(decorate(q, peers, rows), leg="早盘延续", budget=0.1))
        for (t, leg), items in sorted(additions.items()):
            available = [
                q
                for q in items
                if not any(z["at"] <= t and (z["code"] == q["code"] or z["leg"] == leg) for z in leaders)
            ]
            if available:
                leaders.append(max(available, key=lambda q: q["amt"]))
        return leaders

    def select(self, memory, scales, cap):
        f = self.features
        watch = self.enrich(self.baskets())
        watch = {
            k: v
            for k, v in watch.items()
            if self.daily(k)
            and not self.daily(k)["halt"]
            and not self.daily(k)["st"]
            and self.daily(k)["o"] > 0
            and (f["zt"][self.market.code_at[k]] or f["amt"][self.market.code_at[k]] >= 10)
        }
        seed = self.pool()
        obs = self.observation_pool(memory)
        wide = self.extension() if self.cutoff >= 945 else []
        codes = set(watch) | set(wide)
        for group in [*seed.values(), *obs.values()]:
            codes.update(group)
        self.prefetch(codes)
        ctx = self.initgroups()
        rec = self.recovery(ctx) if self.cutoff >= 945 else []
        self.prefetch(rec)
        ranks = {t: self.view(ctx, t) for t in TIMES if t <= self.cutoff}
        enabled = {group for group, x in zip(GROUPS, scales) if x}
        rows = self.candidates(self.compete(watch, enabled), watch, wide, rec, ctx, ranks)
        rows = [r for r in rows if grouped(r["rule"]) in enabled]
        primary = list(lead_order(rows))
        trials = self.trials(seed)
        bottom = trial_winners(trials)
        extra = [q for q in self.observations(obs) if grouped(q["rule"]) in enabled][:1]
        # 回访只记过去 20 个交易日通过初选的代码，不使用真实账户。
        seen = {q["code"] for q in primary + bottom}
        for q in trials:
            v = q["trigger"]
            if q["leg"] == "首板" and v["g"] == 1 and max(v["p"], v["m"]) <= 3:
                seen.add(q["code"])
                break
        signals = []
        for q in sorted(primary + bottom + extra, key=lambda q: q["at"]):
            v = self.grade(q["code"])
            r = q["rule"]
            w = q["budget"]
            if r.startswith("底仓"):
                w = 0.08
            if r.startswith("观察"):
                w = 0.06
            if r == "放量替补":
                w = min(0.12, w)
            if r in ("辨识度回流", "观察·旧强调整", "观察·回访", "底仓·弹性"):
                w = max(0.14, w)
            if v["r"] <= 5 and min(v["p"], v["m"]) <= 3 and r in ("容量补涨", "底仓·弹性", "辨识度回流"):
                w = max(0.23, w)
            if v["r5"] >= 25 and q["at"] <= 945:
                w *= 0.5
            group = grouped(r)
            multiple = scales[GROUPS.index(group)]
            if not multiple:
                continue
            proof = q.get("conviction") or q.get("role") or q["leg"]
            signals.append(
                dict(
                    code=q["code"],
                    name=self.daily(q["code"])["name"],
                    at=q["at"],
                    rule=r,
                    group=group,
                    budget=round(min(w * multiple, cap), 6),
                    can_extend=w >= 0.30,
                    conviction=proof,
                    industry=v["industry"],
                    rank=v["r"],
                    theme=v["theme"],
                    gap=v["gap"],
                    pct=q["g"],
                    vsVwap=q["lift"],
                )
            )
        return signals, seen


def active(v):
    return v["n5"] > 0 or v["r5"] >= 15 or v["r20"] >= 50


def rating(v, weight):
    return (
        min(3, v["lb"]) * 1.5
        + min(5, v["gap"]) * 0.45
        + min(60, v["r5"]) * 0.04
        + min(0.3, weight) * 3
        + 0.5 * (v["ap"] <= 3 or v["ag"] <= 3)
    )
