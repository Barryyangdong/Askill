"""人物资料加工的核心逻辑小测试（内置样本，不读 .local）。

pytest 可跑；没有 pytest 时：.venv/bin/python -I -c "import sys; sys.path.insert(0,'scripts'); import test_mentor_data_pipeline as t; t.run_all()"
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mentor_data_common import exchange_of, security_kind  # noqa: E402
from mentor_data_posts import split_quote  # noqa: E402
from mentor_data_tables import fix_side, parse_closed_trades, parse_datetime, parse_number, parse_pc_rows, parse_rows_by_content, parse_single, parse_stacked  # noqa: E402
import mentor_data_trades  # noqa: E402
from mentor_data_trades import Calendar, date_evidence, exclusion_reason, grade, infer_from_official, infer_from_snapshots, normalize_trade, statusbar_clock  # noqa: E402


def L(text, x, y, w=0.12, h=0.02, conf=1.0):
    return {"text": text, "conf": conf, "box": [x, y, w, h]}


# 同花顺「历史委托」叠行版面：上行 名称/委托价/委托量/方向，下行 时间/均价/成交量/状态
ORDER_PAGE = {"lines": [
    L("历史委托", 0.41, 0.07),
    L("委托时间", 0.04, 0.17, 0.15), L("委托/均价", 0.38, 0.17, 0.15), L("委托/成交", 0.58, 0.17, 0.15), L("状态", 0.87, 0.17, 0.08),
    L("宝色股份", 0.04, 0.23), L("10.790", 0.42, 0.235), L("45700", 0.61, 0.23), L("卖出", 0.87, 0.23, 0.08),
    L("卖 2019071814:34:30", 0.04, 0.26, 0.3), L("0.000", 0.44, 0.26), L("0", 0.70, 0.26, 0.02), L("全部撤单", 0.78, 0.26, 0.17),
    L("宝色股份", 0.04, 0.30), L("10.770", 0.42, 0.30), L("15200", 0.61, 0.30), L("葵出", 0.87, 0.30, 0.08),
    L("卖 20190718 14:35:43", 0.04, 0.33, 0.3), L("10.770", 0.42, 0.33), L("13400", 0.61, 0.33), L("部分撤单", 0.78, 0.33, 0.17),
    L("风神股份", 0.04, 0.37), L("5,990", 0.44, 0.37), L("214100", 0.59, 0.37), L("买入", 0.87, 0.37, 0.08),
    L("买 20190719 09:35:07", 0.04, 0.40, 0.3), L("5.990", 0.44, 0.40), L("214100", 0.59, 0.40), L("全部成交", 0.78, 0.40, 0.17),
    L("首页", 0.07, 0.94), L("行情", 0.27, 0.94),
]}


def test_column_alignment_and_stacked_rows():
    t = parse_stacked(ORDER_PAGE)
    assert t["template"] == "ths_order"
    recs = t["records"]
    assert [r["name"] for r in recs] == ["宝色股份", "宝色股份", "风神股份"]
    assert recs[1]["avg_price"] == "10.770" and recs[1]["filled_qty"] == "13400" and recs[1]["status"] == "部分撤单"
    assert recs[2]["order_qty"] == "214100" and recs[2]["side"] == "买入"


def test_comma_decimal_and_side_glyph_noise():
    assert parse_number("5,990", comma_decimal=True) == 5.99
    assert parse_number("1,234,567.50") == 1234567.5
    assert parse_number("--") is None  # 缺失不是 0
    assert fix_side("葵出") == "sell" and fix_side("买人") == "buy" and fix_side("融券") is None


def test_decimal_price_not_taken_as_time():
    assert parse_datetime("14.35") == (None, None)
    assert parse_datetime("20140912 09:30.20") == ("2014-09-12", "09:30:20")
    assert parse_datetime("卖 2019071814:34:30") == ("2019-07-18", "14:34:30")
    t = parse_stacked(ORDER_PAGE)
    row = normalize_trade(t["records"][1], t, {"sha": "x"}, 1, None)
    assert row["price"] == 10.77 and row["clock"] == "14:35:43" and row["time_semantics"] == "order_time"


def test_cancelled_and_zero_fill_not_trades():
    t = parse_stacked(ORDER_PAGE)
    rows = [normalize_trade(r, t, {"sha": "x"}, i, None) for i, r in enumerate(t["records"])]
    assert exclusion_reason(rows[0]) == "撤单且成交数量0"
    assert exclusion_reason(rows[1]) is None  # 部分撤单，成交了 13400
    assert rows[1]["side"] == "sell"  # 「葵出」按第二个字判为卖出
    assert exclusion_reason(rows[2]) is None
    repo = dict(rows[2], name_on_image="R-001")
    assert exclusion_reason(repo) == "逆回购，不并入股票交割"
    filled_zero = dict(rows[2], qty=0.0, status="filled")
    assert "矛盾" in exclusion_reason(filled_zero)


def _checks(**over):
    base = {"name_code": {"ok": True}, "trading_day": {"ok": True}, "price_in_range": {"ok": True}, "amount_match": {"ok": True}, "date_source": "image"}
    base.update(over)
    return base


def test_grade_levels():
    assert grade(_checks(), [], True) == "A"
    assert grade(_checks(amount_match={"ok": None}), [], False) == "B"  # 原图无金额列
    assert grade(_checks(amount_match={"ok": None}), [], True) == "C"  # 有金额列却没读出
    assert grade(_checks(amount_match={"ok": None}, date_source="post_date"), [], False) == "C"  # 缺两项
    assert grade(_checks(price_in_range={"ok": False}), [], True) == "C"
    assert grade(_checks(price_in_range={"ok": None}), [], True) == "C"  # 取不到行情不能算原图缺列
    assert grade(_checks(), ["qty"], True) == "C"
    # 数量带小数尾巴：取整修正过的最高 B，尾巴大的直接 C
    assert grade(_checks(qty_integer={"ok": True, "fixed_from": 30000.008}), [], True) == "B"
    assert grade(_checks(qty_integer={"ok": False, "raw": 3000.5}), [], True) == "C"


def test_closed_trades_page():
    page = {"lines": [L("长城军工", 0.41, 0.07), L("更多建仓", 0.79, 0.075), L("现价 17.22", 0.36, 0.09), L("｜交易记录", 0.03, 0.40),
                      L("清仓", 0.04, 0.45, 0.06), L("2019-02-28", 0.15, 0.45), L("价格", 0.04, 0.48, 0.06), L("17.826", 0.15, 0.48),
                      L("金额", 0.53, 0.48, 0.06), L("3476069.00", 0.63, 0.48), L("数量 -195000", 0.04, 0.51, 0.2), L("费用", 0.53, 0.51, 0.06),
                      L("4067.19", 0.63, 0.51)]}
    t = parse_closed_trades(page)
    r = t["records"][0]
    assert r["name"] == "长城军工" and r["side"] == "sell" and r["date"] == "2019-02-28"
    assert (r["price"], r["qty"], r["amount"], r["fee"]) == ("17.826", "-195000", "3476069.00", "4067.19")


class FakeCal(Calendar):
    def __init__(self, days):
        self.days = set(days)
        self.known_years = {int(d[:4]) for d in days}
        self.sorted = sorted(days)


def test_position_diff_inference():
    cal = FakeCal(["2019-07-16", "2019-07-17", "2019-07-18"])
    def snap(day, rows, complete=True, posted="T15:30"):
        return {"account": "上海证券-2975", "date": day, "posted": day + posted, "sync_time": None, "image_sha": day, "complete": complete,
                "rows": [{"code": c, "qty": q, "confidence": "high", "name_on_image": c, "name_that_day": None, "contest": None} for c, q in rows]}
    snaps = [snap("2019-07-16", [("300402", 0), ("300165", 456100)]), snap("2019-07-17", [("300402", 633300)]), snap("2019-07-18", [("300402", 541900)], complete=False)]
    out = {(r["date"], r["code"]): r for r in infer_from_snapshots(snaps, cal)}
    assert out[("2019-07-17", "300402")]["side"] == "buy" and out[("2019-07-17", "300402")]["qty"] == 633300
    assert out[("2019-07-17", "300165")]["side"] == "sell" and out[("2019-07-17", "300165")]["qty"] == 456100  # 后一张完整：消失 = 卖光
    assert out[("2019-07-18", "300402")]["qty"] == 91400 and out[("2019-07-18", "300402")]["verify"] == "B"
    assert all(r["price"] is None and r["source"] == "inferred-from-positions" for r in out.values())


def test_sales_read_off_the_official_table_carry_the_name_of_that_day():
    """官方持仓表写的是现在的简称（退市工新），推算出的卖出要按成交那天查简称表。"""
    class Known:
        def resolve(self, name, day):
            return ("600701", "exact", ["600701"]) if name == "退市工新" else (None, "none", [])

        def name_on(self, code, day):
            return {("600701", "2017-02-16"): "工大高新"}.get((code, day))

    held = lambda day, name: {"date": day, "name": name, "category": "持仓", "qty": "--", "amount": "--"}  # noqa: E731
    official = {"37": {"holdings": [held("2017-02-15", "退市工新"), held("2017-02-15", "认不出的"), held("2017-02-16", "别的票")], "income": {}}}
    rows = infer_from_official(official, [], FakeCal(["2017-02-15", "2017-02-16"]), Known(), Known())
    assert {(r["date"], r["code"], r["name_that_day"], r["name_on_image"], r["side"]) for r in rows} == {
        ("2017-02-16", "600701", "工大高新", "退市工新", "sell"), ("2017-02-16", None, None, "认不出的", "sell")}


def test_exchange_by_full_prefix():
    assert exchange_of("600519") == "sh" and exchange_of("688981") == "sh" and exchange_of("000001") == "sz" and exchange_of("301001") == "sz"
    assert exchange_of("510300") is None and exchange_of("900901") is None and exchange_of("920001") == "bj"
    assert security_kind("204001") == "repo" and security_kind(None, "R-001") == "repo" and security_kind("159915") == "fund"


def test_quote_split():
    own, q = split_quote("同花顺自带的[quote]原贴由天海游龙在2019-03-04\xa016:08:05发表请教升大，这两个指标怎么算[/quote]")
    assert own == "同花顺自带的" and q["author"] == "天海游龙" and q["text"].startswith("请教升大") and q["partial"] is False
    own, q = split_quote("我才7分之一仓\n[引用原文已无法访问]")
    assert own == "我才7分之一仓" and q == {"author": None, "text": None, "partial": True}


# ---------- 补丁 1：委托页按日期证据定级 ----------

def test_order_page_three_tiers():
    ok = _checks(amount_match={"ok": None})
    # 日期在图内（历史委托）或有独立日期证据 → A
    assert grade(ok, [], False, order_page=True) == "A"
    assert grade(dict(ok, date_source="post_date", date_evidence="状态栏时钟 14:52"), [], False, order_page=True) == "A"
    # 只能按发帖日推定、价格在区间、名称对得上 → B
    assert grade(dict(ok, date_source="post_date"), [], False, order_page=True) == "B"
    # 其余 C：价格不在区间、名称对不上、取不到行情
    assert grade(dict(ok, date_source="post_date", price_in_range={"ok": False}), [], False, order_page=True) == "C"
    assert grade(dict(ok, date_source="post_date", name_code={"ok": False}), [], False, order_page=True) == "C"
    assert grade(dict(ok, date_source="post_date", price_in_range={"ok": None}), [], False, order_page=True) == "C"
    # 非委托页规则不变
    assert grade(dict(ok, date_source="post_date"), [], False) == "C"
    # 成交量超过委托量（相邻列粘连读错）→ C
    assert grade(dict(ok, qty_le_order={"ok": False}), [], False, order_page=True) == "C"
    assert grade(dict(ok, qty_le_order={"ok": True}), [], False, order_page=True) == "A"


def _evidence_case(posted, statusbar=None, latest=None, bars=None):
    days = ["2017-06-12", "2017-06-13", "2017-06-14", "2017-06-15", "2017-06-16", "2017-06-19", "2017-06-20", "2017-06-21", "2017-06-22"]
    cal = FakeCal(days)
    t = {"_posted": posted, "_statusbar": statusbar, "_page_latest_clock": latest, "date": "2017-06-16", "code": "603505", "price": 18.65}
    checks = {"date_basis": "post_date"}
    default = {d: [17.0, 17.5, 16.8, 17.2] for d in days}
    default["2017-06-16"] = [18.0, 19.0, 18.2, 18.9]
    table = default | (bars or {})
    orig = mentor_data_trades.bars_for
    mentor_data_trades.bars_for = lambda code, day: (table.get(day), "" if day in table else "日线未取（缓存里没有）")
    try:
        return date_evidence(t, checks, cal)
    finally:
        mentor_data_trades.bars_for = orig


def test_order_page_date_evidence():
    # 发帖在交易时段、价格只落在当天区间 → 有证据
    assert "交易时段" in _evidence_case("2017-06-16T10:05")
    # 发帖在收盘后、没有状态栏时钟 → 只能推定
    assert _evidence_case("2017-06-16T20:05") is None
    # 前后 3 日里有一天也覆盖这个价 → 不唯一，无证据
    assert _evidence_case("2017-06-16T10:05", bars={"2017-06-19": [18.5, 18.8, 18.3, 18.6]}) is None
    # 状态栏时钟：晚于页面最晚委托、早于发帖且相差不到 3 小时
    assert "状态栏" in _evidence_case("2017-06-16T16:10", statusbar="14:58", latest="14:50:02")
    assert _evidence_case("2017-06-16T21:10", statusbar="14:58", latest="14:50:02") is None  # 相差超过 3 小时
    assert statusbar_clock({"lines": [L("14:58", 0.05, 0.005), L("当日委托", 0.4, 0.06)]}) == "14:58"
    assert statusbar_clock({"lines": [L("14:58:01", 0.05, 0.30)]}) is None


# ---------- 补丁 2：券商 PC 版式 ----------

def test_pc_rows_without_header():
    def row(y, code, name, side, nums, status, clock):
        xs = [0.37, 0.46, 0.55, 0.62, 0.75]
        return [L(code, 0.02, y, 0.07), L(name, 0.09, y, 0.08), L(side, 0.26, y, 0.08)] + [L(n, x, y, 0.07) for n, x in zip(nums, xs)] + \
               [L(status, 0.86, y, 0.04), L(clock, 0.91, y, 0.09)]
    page = {"lines": row(0.0, "600287", "江苏舜天", "证券买入", ["10.090", "27900", "27900", "281511.00）", "10.090"], "已成", "14-50:43")
            + row(0.15, "600287", "江苏舜天", "证券买入", ["10.090", "133500", "105546", "1064959.14", "10.090"], "部撤", "14:35:54")
            + row(0.30, "600287", "江苏舜天", "证券买入", ["10.090", "133500", "0", ".00", "0.000"], "已撤", "14:18:48")}
    t = parse_pc_rows(page)
    assert t["template"] == "pc_rows_noheader" and len(t["records"]) == 3
    rows = [normalize_trade(r, t, {"sha": "x"}, i, None) for i, r in enumerate(t["records"])]
    assert (rows[0]["price"], rows[0]["qty"], rows[0]["amount"], rows[0]["clock"]) == (10.09, 27900, 281511.0, "14:50:43")
    assert rows[1]["qty"] == 105546 and rows[1]["code_on_image"] == "600287" and rows[1]["time_semantics"] == "unknown_header_cropped"
    assert exclusion_reason(rows[2]) == "撤单且成交数量0"
    # 持仓表（没有方向、状态列）不会被当成这种版式
    assert parse_pc_rows({"lines": [L("600287", 0.02, 0.1), L("江苏舜天", 0.1, 0.1), L("1000", 0.3, 0.1), L("10.09", 0.4, 0.1)] * 2}) is None


def test_pc_merged_header_and_row():
    page = {"lines": [
        L("委托日期 ｜委托时间｜证券代码｜证券名称｜买卖标志｜委托价格「委托数里｜委托编号 ｜ 成交金额｜成交数里｜成交均价｜撒单数里｜状态说明｜撒单标志", 0.009, 0.18, 0.979, 0.36),
        L("20200604 08:58:50| 002187 广百股份 证券买入 12.2500137700 50000129| 1686825.001", 0.014, 0.59, 0.654, 0.36),
        L("137700", 0.666, 0.636, 0.065, 0.318), L("12.25", 0.752, 0.636, 0.046, 0.318), L("0", 0.852, 0.636, 0.014, 0.318),
        L("已成", 0.891, 0.636, 0.037, 0.318), L("正常", 0.963, 0.636, 0.035, 0.318)]}
    t = parse_single(page)
    assert t["kind"] == "deal" and t["labels"]["time"] == "委托时间"
    r = normalize_trade(t["records"][0], t, {"sha": "x"}, 0, None)
    assert (r["date"], r["clock"], r["code_on_image"], r["name_on_image"], r["side"]) == ("2020-06-04", "08:58:50", "002187", "广百股份", "buy")
    assert (r["price"], r["qty"], r["amount"], r["time_semantics"]) == (12.25, 137700, 1686825.001, "order_time")


def test_rows_by_content_without_header():
    def row(y, *cells):
        xs = [0.01, 0.18, 0.29, 0.43, 0.60, 0.72, 0.85]
        return [L(c, x, y, 0.1) for c, x in zip(cells, xs)]
    page = {"lines": row(0.13, "20100625", "002052", "同洲电子", "证券卖出", "12.946", "202600", "2622870.00")
            + row(0.26, "20100629", "600115", "东方航空", "证券买人", "7.462", "100000", "746193.00")
            + row(0.39, "20100630", "000753", "漳州发展", "证券买入", "8.059", "50000", "999999.00")}  # 算式不成立的行不收
    t = parse_rows_by_content(page)
    assert t and len(t["records"]) == 2
    r = normalize_trade(t["records"][1], t, {"sha": "x"}, 1, None)
    assert (r["date"], r["code_on_image"], r["side"], r["price"], r["qty"], r["amount"]) == ("2010-06-29", "600115", "buy", 7.462, 100000, 746193.0)
    assert parse_rows_by_content({"lines": row(0.1, "20100625", "002052", "同洲电子", "证券卖出", "12.946", "202600", "2622870.00")}) is None  # 只有一行不算


def test_rows_by_content_negative_qty_and_flipped_ocr():
    def row(y, *cells):
        xs = [0.01, 0.10, 0.18, 0.27, 0.36, 0.48, 0.56, 0.66]
        return [L(c, x, y, 0.08) for c, x in zip(cells, xs)]
    page = {"lines": row(0.1, "20170424", "09:32:02", "300137", "先河环保", "证券买入", "800", "28.380", "22704.000")
            + row(0.2, "20170425", "09:25:00", "300137", "先河环保", "证券卖出", "-1600", "28.200", "45120.000")}
    t = parse_rows_by_content(page)
    assert t and len(t["records"]) == 2
    r = normalize_trade(t["records"][1], t, {"sha": "x"}, 1, None)
    assert (r["side"], r["qty"], r["price"], r["amount"]) == ("sell", 1600, 28.2, 45120.0)
    from mentor_data_images import flipped_count
    assert flipped_count({"lines": [L("かZかOLIOZ", 0, 0.1, 0.1), L("SZbOLIOZ", 0, 0.2, 0.1), L("9C:Sh:IZ", 0.1, 0.1, 0.1)]}) == 3
    assert flipped_count({"lines": [L("20170424", 0, 0.1, 0.1), L("09:32:02", 0, 0.2, 0.1), L("先河环保", 0.1, 0.1, 0.1)]}) == 0


def test_number_and_clock_noise():
    assert parse_number("281511.00）") == 281511.0 and parse_number("1686825.00|") == 1686825.0
    assert parse_datetime("14-50:43") == (None, "14:50:43")
    assert parse_datetime("2019-07-18 14:35:43") == ("2019-07-18", "14:35:43")


# ---------- 补丁 3：名称历史表 ----------

def test_name_on_does_not_borrow_dates_across_unknown_spans():
    from mentor_data_common import Names
    n = Names.__new__(Names)
    n.dated = {"600022": {"listed": "2004-06-29", "names": [
        {"name": "济南钢铁", "from": "2004-06-29", "to": None}, {"name": "G济钢", "from": None, "to": "2006-10-09"},
        {"name": "济南钢铁", "from": "2006-10-09", "to": None}, {"name": "山东钢铁", "from": None, "to": None}]},
        "000002": {"listed": "1991-01-29", "names": [{"name": "深万科A", "from": "1991-01-29", "to": "2002-03-15"}, {"name": "万科A", "from": "2002-03-15", "to": None}]}}
    n.names_of = {"600022": {"济南钢铁", "G济钢", "山东钢铁"}, "000002": {"深万科A", "万科A"}}
    # 「山东钢铁」起日不明，不能借 G济钢 的止日当起日
    assert n.name_on("600022", "2009-10-09") is None and n.matches("600022", "济南钢铁", "2009-10-09") == "undated"
    assert n.name_on("000002", "2001-05-08") == "深万科A" and n.matches("000002", "万科A", "2001-05-08") == "conflict"
    assert n.matches("000002", "万科A", "2010-05-08") == "dated"


def test_name_table_all_market_codes_by_full_prefix():
    import build_stock_name_history as b
    assert b.A_SHARE.match("301001") and b.A_SHARE.match("605001") and b.A_SHARE.match("920001")
    assert not b.A_SHARE.match("510300") and not b.A_SHARE.match("200002") and not b.A_SHARE.match("900901")


def run_all() -> None:
    names = [n for n in globals() if n.startswith("test_")]
    for n in names:
        globals()[n]()
        print("ok", n)
    print(f"{len(names)} passed")
