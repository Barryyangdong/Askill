import re
from datetime import datetime

from common import TZ_SH
from sources.dragon_seats import GROUPS, INVESTOR_ROWS, SEATS, SEATS_VERSION, catalog, classify
from sources.review_dragon import LABELS_VERSION, combine_dragon, dragon_gaps, dragon_waiting


def disclosure(trade_id, reason, buy=100, sell=40):
    return {
        "SECUCODE": "600001.SH", "TRADE_ID": trade_id, "SECURITY_NAME_ABBR": "样本",
        "EXPLANATION": reason, "BILLBOARD_DEAL_AMT": buy + sell,
        "BILLBOARD_BUY_AMT": buy, "BILLBOARD_SELL_AMT": sell, "BILLBOARD_NET_AMT": buy - sell,
    }


def seat(name, code, trade_id, buy, sell, net):
    return {
        "SECUCODE": "600001.SH", "TRADE_ID": trade_id, "OPERATEDEPT_NAME": name,
        "OPERATEDEPT_CODE": code, "BUY": buy, "SELL": sell, "NET": net,
    }


def test_single_day_wins_and_buy_sell_seat_union_keeps_distinct_institutions():
    one = disclosure(100, "日涨幅偏离值达到7%的前5只证券", 152, 139)
    many = disclosure(200, "连续三个交易日内，涨幅偏离值累计达到20%的证券", 1000, 900)
    first = seat("机构专用", "0", "100", 60, 30, 30)
    second = seat("机构专用", "0", "100", 40, 100, -60)
    hot = seat("中国银河证券股份有限公司大连黄河路证券营业部", "10030463", "100", 41, None, 41)
    buy = [first, second, hot, seat("普通营业部", "2", "100", 5, 2, 3), seat("其他营业部", "3", "100", 2, 1, 1)]
    sell = [first, second, hot, seat("普通营业部", "4", "100", 3, 4, -1), seat("其他营业部", "5", "100", 1, 2, -1)]
    rows = combine_dragon([one, many], buy, sell)
    assert len(rows) == 1
    row = rows[0]
    assert row["span"] == 1 and row["total"]["turnover"] == 291
    assert row["seat_complete"] is True and row["seat_state"] == "ok", "七家的买入额、卖出额加起来和汇总一致"
    assert [x["net"] for x in row["institution"]["seats"]] == [30, -60]
    assert row["institution"]["net"] == -30
    assert row["hot"]["net"] == 41 and row["hot"]["seats"][0]["sell"] == 0
    assert row["hot"]["seats"][0] == {"name": "陈小群", "seat": "中国银河证券股份有限公司大连黄河路证券营业部", "code": "10030463",
                                      "side": "both", "buy": 41, "sell": 0, "net": 41}
    # 没有标签的营业部一家不丢：买榜两家、卖榜两家（同名不同编号是不同的营业部）
    assert [(x["seat"], x["code"], x["side"], x["net"]) for x in row["other"]["seats"]] == [
        ("普通营业部", "2", "buy", 3), ("其他营业部", "3", "buy", 1), ("普通营业部", "4", "sell", -1), ("其他营业部", "5", "sell", -1)]
    assert row["other"]["net"] == 2 and row["quant"]["seats"] == [] and row["quant"]["net"] == 0
    assert set(GROUPS) <= set(row), "每一行都带齐六组"


def test_incomplete_seats_are_unknown_and_three_day_disclosure_is_marked():
    row = combine_dragon([disclosure(10, "连续3个交易日累计涨幅")], [], [])[0]
    assert row["span"] == 3
    assert row["hot"]["net"] is None and row["institution"]["net"] is None
    assert row["seat_complete"] is False and row["seat_state"] == "none"


def test_a_summary_rounded_to_hundreds_still_reconciles():
    """2024-01-25 至 02-21 的科创板：源站的汇总是各家先按百元取整再相加的，五家齐全也差几十到二百来元（下面是 2024-02-07 孚能科技的原数），
    原来按差 1 元以内判，这一段 101 只次都成了「对不上」。真少一家的照样认得出来。"""
    amounts = {"buy": [20087430.41, 13385287.22, 11531649.79, 10481296.83, 9414479.82],
               "sell": [12128475.7, 7758297.59, 6166138.93, 5561119.48, 4487797.62]}
    names = ["中信证券股份有限公司总部(非营业场所)", "甲营业部", "乙营业部", "丙营业部", "丁营业部"]
    buy = [seat(name, str(i), "7", amount, None, amount) for i, (name, amount) in enumerate(zip(names, amounts["buy"]))]
    sell = [seat(name + "二部", str(10 + i), "7", None, amount, -amount) for i, (name, amount) in enumerate(zip(names, amounts["sell"]))]
    one = disclosure(7, "有价格涨跌幅限制的日收盘价格涨幅达到15%的前五只证券", 64900100, 36101800)
    row = combine_dragon([one], buy, sell)[0]
    assert row["seat_state"] == "ok" and row["other"]["buy"] == 64900144.07
    assert combine_dragon([one], buy, sell[:-1])[0]["seat_state"] == "incomplete", "少一家"
    # 汇总不是整百的（平常都是这样）仍然只容 1 元
    assert combine_dragon([dict(one, BILLBOARD_BUY_AMT=64900110)], buy, sell)[0]["seat_state"] == "incomplete"


def test_fewer_than_five_seats_are_complete_when_the_money_adds_up():
    """🔴 2026-11-30 603398 买方只披露了三家、12-16 688130 卖方只有两家：原来按「买卖各满五家」判，这两只算不齐，
    连带那两天全市场的游资、机构合计整天为空。交易所本来就只披露这几家，钱和汇总对得上就是齐的。"""
    one = disclosure(7, "日涨幅偏离值达到7%的前5只证券", 60, 25)
    buy = [seat("机构专用", "0", "7", 30, 0, 30), seat("甲营业部", "11", "7", 20, 5, 15), seat("乙营业部", "12", "7", 10, 0, 10)]
    sell = [seat("丙营业部", "13", "7", 0, 20, -20), seat("甲营业部", "11", "7", 20, 5, 15)]
    row = combine_dragon([one], buy, sell)[0]
    assert row["seat_complete"] is True and row["seat_state"] == "ok"
    assert row["institution"]["net"] == 30 and row["hot"]["net"] == 0 and row["other"]["net"] == 5
    assert [x["side"] for x in row["other"]["seats"]] == ["both", "buy", "sell"]


def test_shanghai_lists_give_one_side_each_so_the_same_branch_is_merged_and_the_other_side_is_missing():
    """🔴 上交所买方榜只给买入额、卖方榜只给卖出额。2026-12-24 百花医药：国泰海通总部买 6,699 万、卖 1,547 万，原来列成两家
    （一家 +6,699 万、一家 −1,547 万）；只在一边上榜的，另一边没有公布，不是 0。"""
    one = disclosure(7, "有价格涨跌幅限制的日换手率达到20%的前五只证券", 130, 95)
    hq, plain = "国泰海通证券股份有限公司总部", "东方证券股份有限公司成都万象南路证券营业部"
    buy = [seat(hq, "10004865", "7", 67, None, 67), seat("沪股通专用", "10434470", "7", 30, None, 30),
           seat("机构专用", "0", "7", 20, None, 20), seat(plain, "10918120", "7", 13, None, 13)]
    sell = [seat("沪股通专用", "10434470", "7", None, 45, -45), seat("机构专用", "0", "7", None, 35, -35), seat(hq, "10004865", "7", None, 15, -15)]
    row = combine_dragon([one], buy, sell)[0]
    assert row["seat_complete"] is True and row["seat_state"] == "ok", "并完照样和汇总对得上"
    assert row["quant"]["seats"] == [{"name": "量化", "seat": hq, "code": "10004865", "side": "both", "buy": 67, "sell": 15, "net": 52}]
    assert [(x["buy"], x["sell"], x["net"], x["side"]) for x in row["northbound"]["seats"]] == [(30, 45, -15, "both")]
    assert [(x["buy"], x["sell"], x["net"], x["side"]) for x in row["institution"]["seats"]] == [(20, None, 20, "buy"), (None, 35, -35, "sell")], "机构专用分不清是不是同一家，不并"
    assert [(x["buy"], x["sell"], x["net"]) for x in row["other"]["seats"]] == [(13, None, 13)], "没公布的那一边是缺，不是 0"
    assert row["other"] | {"seats": []} == {"buy": 13, "sell": 0, "net": 13, "turnover": 13, "seats": []}, "合计照常算"
    assert row["institution"]["net"] == -15 and row["quant"]["net"] == 52
    # 深交所两张榜给的是同一组买卖额：只在一边上榜的，另一边的 0 就是真的 0
    sz = lambda rows: [dict(row, SECUCODE="000001.SZ") for row in rows]
    deep = combine_dragon(sz([disclosure(8, "日涨幅偏离值达到7%的前5只证券", 13, 0)]), sz([seat(plain, "10918120", "8", 13, 0, 13)]), [])[0]
    assert [(x["buy"], x["sell"], x["side"]) for x in deep["other"]["seats"]] == [(13, 0, "buy")]


def test_seats_that_do_not_add_up_to_the_summary_are_incomplete():
    """明细还没补齐（或源站明细有毛病）：钱对不上，各类合计一律不算，但已经有的席位照样列出来。"""
    one = disclosure(7, "日涨幅偏离值达到7%的前5只证券", 100, 40)
    buy = [seat("机构专用", "0", "7", 30, 0, 30)]
    row = combine_dragon([one], buy, [])[0]
    assert row["seat_complete"] is False and row["seat_state"] == "incomplete"
    assert row["institution"]["net"] is None and row["institution"]["seats"][0]["net"] == 30
    assert all(row[group]["net"] is None for group in GROUPS)
    # 差在 1 元以内算对得上（东财的汇总是各席位四舍五入后的和）
    close = combine_dragon([disclosure(8, "日涨幅偏离值达到7%的前5只证券", 30.5, 0)], [seat("机构专用", "0", "8", 30, 0, 30)], [])[0]
    assert close["seat_complete"] is True
    # 汇总自己没有买卖额、席位缺净额：都对不了账
    assert combine_dragon([dict(one, BILLBOARD_BUY_AMT=None)], buy, [])[0]["seat_state"] == "incomplete"
    assert combine_dragon([disclosure(9, "日涨幅偏离值达到7%的前5只证券", 30, 0)], [seat("机构专用", "0", "9", 30, None, None)], [])[0]["seat_complete"] is False


def test_investor_category_disclosure_has_no_branch_seats():
    """严重异常波动等多日榜不披露营业部，给的是自然人、机构、沪深股通各自的合计：这些不是席位，
    原来被当成「席位齐、游资 0、机构 0」。"""
    one = disclosure(5, "连续10个交易日内4次出现同向异常波动的证券", 500, 480)
    rows = [seat("自然人", "10000128629", "5", 300, 290, 10), seat("机构投资者", "10000128629", "5", 150, 160, -10),
            seat("深股通投资者", "10000128629", "5", 50, 30, 20)]
    row = combine_dragon([one], rows, rows)[0]
    assert row["seat_state"] == "by_investor" and row["seat_complete"] is False
    assert all(row[group]["seats"] == [] and row[group]["net"] is None for group in GROUPS)
    # 这种榜本来就没有营业部，出全之前也不算「席位还没公布全」
    assert dragon_gaps("2026-12-15", [dict(row, board="SH"), {"board": "SZ", "seat_complete": True, "seat_state": "ok"}],
                       datetime(2026, 12, 15, 17, 0, tzinfo=TZ_SH)) == []
    assert INVESTOR_ROWS >= {"自然人", "中小投资者", "其他自然人", "机构", "机构投资者", "沪股通", "深股通投资者"}


def test_seats_are_told_apart_by_code_first_then_by_name():
    """🔴 营业部改名后东财的编号不变：只按全称认的话，改名那天起就认不出来（2026-12 核对时溧阳路、绍兴都是这样）。"""
    # 编号对得上：名字变成什么都认得
    assert classify("10045025", "中信证券股份有限公司上海某某路证券营业部") == ("hot", "上海溧阳路")
    # 现用名、曾用名都认得（编号缺或换了也行）
    assert classify("", "中信证券股份有限公司上海虹口区溧阳路证券营业部") == ("hot", "上海溧阳路")
    assert classify(None, "中信证券股份有限公司上海溧阳路证券营业部") == ("hot", "上海溧阳路")
    assert classify("x", "中国银河证券股份有限公司绍兴证券营业部") == ("hot", "赵老哥"), "改名前那几天的榜照样认得"
    assert classify("x", "国盛证券股份有限公司宁波桑田路营业部") == ("hot", "宁波桑田路"), "东财偶尔少写「证券」两个字"
    assert classify(10023543, "中国银河证券股份有限公司绍兴鲁迅中路证券营业部") == ("hot", "赵老哥"), "编号是数字也认"
    # 同一个营业部的两种写法只算一家
    assert classify("x", "国泰海通证券股份有限公司上海长宁区江苏路证券营业部") == classify("x", "国泰海通证券股份有限公司长宁区江苏路证券营业部") == ("hot", "章盟主")
    # 量化单列，不算游资
    assert classify("10028451", "华泰证券股份有限公司总部") == ("quant", "量化")
    assert classify("x", "华鑫证券有限责任公司上海分公司") == classify("10004865", "国泰海通证券股份有限公司总部") == ("quant", "量化")
    # 一位游资可以有几个营业部
    assert classify("10025054", "") == classify("10026937", "") == ("hot", "作手新一")
    # 东方财富证券在西藏的营业部按规则归拉萨天团：表里没列的也算（拉萨金融城南环路 31 天上榜 736 次，原来不在表里）
    for name in ("拉萨团结路第二证券营业部", "拉萨东环路第一证券营业部", "拉萨金融城南环路证券营业部", "山南香曲东路证券营业部", "昌都两江大道证券营业部"):
        assert classify("x", "东方财富证券股份有限公司" + name) == ("retail", "拉萨天团")
    assert classify("x", "东方财富证券股份有限公司上海徐汇宛平南路证券营业部")[0] == "other", "东方财富在别处的营业部不算"
    assert classify("x", "国盛证券股份有限公司拉萨北京中路证券营业部")[0] == "other", "别家券商在拉萨的营业部不算"
    # 交易所披露的席位名
    assert classify("0", "机构专用") == ("institution", "机构专用")
    assert classify("10634757", "深股通专用") == ("northbound", "深股通专用") and classify("10434470", "沪股通专用") == ("northbound", "沪股通专用")
    # 没有报道支持、说法不一的都不认：原表里的「小鳄鱼」「苏南帮」「余哥」媒体指的是别的营业部；外资券商营业部有叫外资、有算量化
    for code, name in (("10023739", "东方证券股份有限公司上海浦东新区源深路证券营业部"), ("10477736", "东莞证券股份有限公司四川分公司"),
                       ("10948136", "申港证券股份有限公司浙江分公司"), ("10079909", "华泰证券股份有限公司北京雍和宫证券营业部"),
                       ("10000399618", "高盛(中国)证券有限责任公司上海浦东新区世纪大道证券营业部")):
        assert classify(code, name) == ("other", name)
    # 认不出的营业部照原名留着，不猜（差一个字也不认）
    assert classify("999", "中国银河证券股份有限公司大连黄河路第二证券营业部") == ("other", "中国银河证券股份有限公司大连黄河路第二证券营业部")


def test_seat_table_is_consistent():
    codes = [item.code for item in SEATS]
    names = [name for item in SEATS for name in item.names]
    assert len(codes) == len(set(codes)) and len(names) == len(set(names)), "一个营业部只能有一个标签"
    assert all(item.code.isdigit() and item.names and item.kind in ("hot", "quant") and item.label for item in SEATS)
    assert all(re.search(r"20\d\d-\d\d-\d\d", item.basis) for item in SEATS), "每一条都写明哪家媒体哪天这样称呼它"
    assert not any(name.startswith("东方财富证券股份有限公司拉萨") for name in names), "拉萨各营业部按规则认，不进表"
    assert not any(item.label == "T王" for item in SEATS), "「T王」原来挂在五个拉萨营业部上，不是一位游资"
    assert all((item.kind == "quant") == item.label.startswith("量化") for item in SEATS)
    listed = catalog()
    assert {item["kind"] for item in listed} == {"hot", "quant", "retail", "institution", "northbound"}
    assert all(item["rule"] and item["seats"] == [] for item in listed if item["kind"] in ("retail", "institution", "northbound"))
    assert all(item["seats"] and len(item["basis"]) == len(item["seats"]) and all(item["basis"]) for item in listed if item["kind"] in ("hot", "quant")), "页面上每个营业部都带依据"
    assert [item["label"] for item in listed if item["kind"] == "quant"] == ["量化"], "量化席位合成一项"
    assert sum(len(item["seats"]) for item in listed) == len(SEATS), "表里每个营业部都列给用户看"
    chen = next(item for item in listed if item["label"] == "上海溧阳路")
    assert chen["seats"] == ["中信证券股份有限公司上海虹口区溧阳路证券营业部"], "列的是现用名"
    assert LABELS_VERSION == SEATS_VERSION == 4


def test_duplicate_identical_rows_keep_their_count_and_side():
    """两家「机构专用」买卖额一模一样时是两家；买榜两行、卖榜只截到一行 → 一家两边都有、一家只在买榜。"""
    one = disclosure(3, "日涨幅偏离值达到7%的前5只证券", 20, 10)
    twin = seat("机构专用", "0", "3", 10, 5, 5)
    row = combine_dragon([one], [twin, twin], [twin])[0]
    assert [x["side"] for x in row["institution"]["seats"]] == ["both", "buy"]
    assert row["seat_complete"] is True and row["institution"]["net"] == 10


def test_only_exchange_specific_a_share_segments_are_included():
    codes = ["600001.SH", "301001.SZ", "920001.BJ", "830001.BJ", "699001.SH", "900901.SH", "300001.SH", "890001.BJ"]
    disclosures = [dict(disclosure(10, "日涨幅偏离值"), SECUCODE=code) for code in codes]
    rows = combine_dragon(disclosures, [], [])
    assert {row["symbol"] for row in rows} == {"600001", "301001", "920001", "830001"}


def board_rows(*codes, seat_complete=True):
    return [{"symbol": code.split(".")[0], "board": code.split(".")[1], "seat_complete": seat_complete} for code in codes]


def test_half_board_names_the_exchange_that_has_not_published():
    """🔴 深交所先出、上交所晚：只有深市（和北交所）的半张榜不能当全天定稿；北交所上榜少，没有不算缺。"""
    late = datetime(2026, 12, 15, 20, 0, tzinfo=TZ_SH)
    assert dragon_gaps("2026-12-15", board_rows("000001.SZ", "920001.BJ"), late) == ["上交所龙虎榜还没公布"]
    assert dragon_gaps("2026-12-15", board_rows("600001.SH"), late) == ["深交所龙虎榜还没公布"]
    assert dragon_gaps("2026-12-15", board_rows("600001.SH", "000001.SZ"), late) == []


def test_unreconciled_seats_are_a_gap_only_before_the_board_settles():
    """席位明细比上榜汇总晚（2026-12-09 买方席位 16:56 只有 210 条、17:01 才补齐）：出全之前对不上账的多半是还没补齐，算缺口；
    18:30 以后还对不上的不再当缺口 —— 否则这一天和含它的 15 日趋势永远进不了复盘数据仓（那几只各类合计不算，页面写明）。"""
    rows = board_rows("600001.SH", "000001.SZ", seat_complete=False)
    assert dragon_gaps("2026-12-15", rows, datetime(2026, 12, 15, 17, 0, tzinfo=TZ_SH)) == ["部分股票的买卖席位明细还没公布全"]
    assert dragon_gaps("2026-12-15", rows, datetime(2026, 12, 15, 18, 30, tzinfo=TZ_SH)) == []
    assert dragon_gaps("2026-11-30", rows, datetime(2026, 12, 1, 9, 0, tzinfo=TZ_SH)) == []


def test_review_dragon_reports_missing_shanghai_board(monkeypatch):
    from sources import review_dragon as mod
    sz = dict(disclosure(10, "日涨幅偏离值达到7%的前5只证券", 5, 5), SECUCODE="000001.SZ")
    seats = [dict(seat(f"营业部{i}", str(i), "10", 1, 1, 0), SECUCODE="000001.SZ") for i in range(5)]
    monkeypatch.setattr(mod, "_report", lambda kind, day: [sz] if kind == "total" else seats)
    got = mod.review_dragon("2026-12-09")
    assert [row["board"] for row in got["rows"]] == ["SZ"]
    assert got["gaps"] == ["上交所龙虎榜还没公布"]
    mapped = mod.review_dragon_map(got, {"script": "t", "symbol": "", "market": "CN", "source": "s", "endpoint": "cn_review_dragon"})
    assert mapped["status"] == "partial" and mapped["missing"][0]["reason"] == "上交所龙虎榜还没公布"
    assert mapped["extra"]["seat_labels_version"] == 4 and mapped["extra"]["seat_catalog"] == catalog(), "页面列的对照表跟着数据走"
    assert got["rows"][0]["seat_complete"] is True and len(mapped["extra"]["rows"][0]["other"]["seats"]) == 5


# ---------- 当天 18:30 出全之前缺的是还没公布：信封标 not_yet_published，来源健康不算故障 ----------
CTX = {"script": "t", "symbol": "", "market": "CN", "source": "eastmoney", "endpoint": "cn_review_dragon"}


def at(monkeypatch, mod, day, hm):
    """把 review_dragon 里的「现在」定在某天的某个时刻"""
    moment = datetime.fromisoformat(f"{day}T{hm}:00").replace(tzinfo=TZ_SH)

    class At(datetime):
        @classmethod
        def now(cls, tz=None):
            return moment
    monkeypatch.setattr(mod, "datetime", At)


def test_half_board_before_settle_is_not_yet_published_after_settle_a_real_gap(monkeypatch):
    """🔴 收盘后深交所先出、上交所晚（12-16 15:00–16:00 只有半张榜，来源健康连着记了 40 次「取不全」，后台一直报取数连续失败）。
    当天 18:30 之前缺的那一边只是还没到点：照样是半张榜（partial、不进仓），只是标 not_yet_published、不算源站故障；
    过了 18:30 还缺、往日缺，或者席位表没取到（源站的错），都照算故障。"""
    from sources import review_dragon as mod
    sz = dict(disclosure(10, "日涨幅偏离值达到7%的前5只证券", 5, 5), SECUCODE="000001.SZ")
    seats = [dict(seat(f"营业部{i}", str(i), "10", 1, 1, 0), SECUCODE="000001.SZ") for i in range(5)]
    monkeypatch.setattr(mod, "_report", lambda kind, day: [sz] if kind == "total" else seats)
    at(monkeypatch, mod, "2026-12-15", "16:10")
    got = mod.review_dragon("2026-12-15")
    assert "上交所龙虎榜还没公布" in got["gaps"] and got.get("not_yet") is True
    mapped = mod.review_dragon_map(got, CTX)
    assert mapped["status"] == "partial" and mapped["extra"]["not_yet_published"] is True
    assert dragon_waiting("2026-12-15", datetime(2026, 12, 15, 18, 29, tzinfo=TZ_SH))
    assert not dragon_waiting("2026-12-15", datetime(2026, 12, 15, 18, 30, tzinfo=TZ_SH))

    at(monkeypatch, mod, "2026-12-15", "18:40")
    got = mod.review_dragon("2026-12-15")
    assert got["gaps"] == ["上交所龙虎榜还没公布"] and "not_yet" not in got
    assert "not_yet_published" not in mod.review_dragon_map(got, CTX)["extra"], "过了 18:30 还缺一边就是真缺"
    at(monkeypatch, mod, "2026-12-16", "16:10")
    assert "not_yet" not in mod.review_dragon("2026-12-15"), "往日缺就是真缺"

    def no_sell_seats(kind, day):
        if kind == "sell":
            raise RuntimeError("卖方席位表 502")
        return [sz] if kind == "total" else seats
    monkeypatch.setattr(mod, "_report", no_sell_seats)
    at(monkeypatch, mod, "2026-12-15", "16:10")
    got = mod.review_dragon("2026-12-15")
    assert "卖出席位表暂未取得" in got["gaps"] and "not_yet" not in got, "席位表没取到是源站的错，任何时候都算"


def test_seat_table_failing_once_is_retried_and_half_seats_are_never_used(monkeypatch):
    """🔴 2026-12-25 重取 12-24：买方席位表那次没取到，只拿卖方表去分类，59 只里只剩 6 只「有认得出的游资席位」（实际 15 只），
    合力榜写「没有」。单张表失败先再取一次；还缺就两张都不用，这一天只给总榜，编排器过一会儿重取。"""
    from sources import review_dragon as mod
    sz = dict(disclosure(10, "日涨幅偏离值达到7%的前5只证券", 5, 5), SECUCODE="000001.SZ")
    seats = [dict(seat(f"营业部{i}", str(i), "10", 1, 1, 0), SECUCODE="000001.SZ") for i in range(5)]
    fails = {"buy": 1, "sell": 0}
    calls = []

    def report(kind, day):
        calls.append(kind)
        if fails.get(kind, 0) > 0:
            fails[kind] -= 1
            raise RuntimeError("超时")
        return [sz] if kind == "total" else seats
    monkeypatch.setattr(mod, "_report", report)
    got = mod.review_dragon("2026-12-09")
    assert calls == ["total", "buy", "buy", "sell"] and "seats_missing" not in got
    assert got["rows"][0]["seat_state"] == "ok" and len(got["rows"][0]["other"]["seats"]) == 5

    fails.update(buy=0, sell=9)
    calls.clear()
    got = mod.review_dragon("2026-12-09")
    assert calls == ["total", "buy", "sell", "sell"] and got["seats_missing"] is True and got["gaps"][0] == "卖出席位表暂未取得"
    row = got["rows"][0]
    assert row["seat_state"] == "none" and row["seat_complete"] is False and all(not row[group]["seats"] and row[group]["net"] is None for group in GROUPS)
    mapped = mod.review_dragon_map(got, CTX)
    assert mapped["status"] == "partial" and mapped["extra"]["seats_missing"] is True
    assert "seats_missing" not in mod.review_dragon_map({**got, "seats_missing": False}, CTX)["extra"]
