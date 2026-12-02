"""mentor_resolve_stocks 的小样本测试：更名股票按日期取当年简称、退市股、同名不同代码判存疑。"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mentor_resolve_stocks as mrs  # noqa: E402

TABLE = {"codes": {
    # 深市：每段都有日期
    "000001": {"listed": "1991-04-03", "delisted": None, "names": [
        {"name": "深发展A", "from": "1991-04-03", "to": "2012-08-02"}, {"name": "平安银行", "from": "2012-08-02", "to": None}]},
    # 沪市：中间一次更名只有公告日
    "600873": {"listed": "1995-02-17", "delisted": None, "names": [
        {"name": "五洲明珠", "from": "2006-10-09", "to": "2011-03-08", "approx": True},
        {"name": "梅花集团", "from": "2011-03-08", "to": None, "approx": True}, {"name": "梅花生物", "from": None, "to": None}]},
    "600001": {"listed": "1998-01-22", "delisted": "2009-12-29", "names": [{"name": "邯郸钢铁", "from": "1998-01-22", "to": "2009-12-29"}]},
    # 同一个简称先后属于两个代码，且有一段重叠
    "000100": {"listed": "2000-01-01", "delisted": None, "names": [{"name": "同名股份", "from": "2000-01-01", "to": None}]},
    "600100": {"listed": "2001-01-01", "delisted": None, "names": [{"name": "同名股份", "from": "2001-01-01", "to": None}]},
    "600348": {"listed": "2003-08-21", "delisted": None, "names": [{"name": "国阳新能", "from": None, "to": None}, {"name": "阳泉煤业", "from": None, "to": None}, {"name": "华阳股份", "from": None, "to": None}]},
}}
NAMES = mrs.Names(TABLE)


def case(stock: str, date: str, evidence: str = "") -> dict:
    return mrs.resolve_case(stock, date, NAMES, evidence)


def test_renamed_stock_gets_the_name_of_that_day():
    assert NAMES.name_on("000001", "2010-05-05") == ("深发展A", "exact")
    assert NAMES.name_on("000001", "2015-05-05") == ("平安银行", "exact")
    fixed = case("平安银行 000001", "2010-05-05")
    assert fixed["status"] == mrs.FIXED and fixed["stock"] == "深发展A（000001）"
    same = case("平安银行（000001）", "2015-05-05")
    assert same["status"] == mrs.SAME and same["stock"] == "平安银行（000001）"


def test_code_only_and_name_only_are_completed():
    assert case("000001（原帖只写代码）", "2010-05-05")["stock"] == "深发展A（000001）（原帖只写代码）"
    done = case("深发展A", "2010-05-05")
    assert done["status"] == mrs.FIXED and done["stock"] == "深发展A（000001）"
    # 档案写了今天的名字、没写代码：按日期改回当年的
    assert case("平安银行", "2010-05-05")["stock"] == "深发展A（000001）"


def test_delisted_or_not_yet_listed_is_doubt():
    assert case("邯郸钢铁 600001", "2009-06-01")["status"] == mrs.SAME
    late = case("邯郸钢铁 600001", "2010-06-01")
    assert late["status"] == mrs.DOUBT and late["stock"] == "邯郸钢铁 600001" and "已退市" in late["notes"][0]
    assert case("000001", "1990-01-01")["status"] == mrs.DOUBT


def test_same_name_two_codes_is_doubt_unless_post_names_the_code():
    assert case("同名股份", "2000-06-01")["stock"] == "同名股份（000100）"  # 当时只有一只
    twin = case("同名股份", "2005-06-01")
    assert twin["status"] == mrs.DOUBT and twin["stock"] == "同名股份"
    backed = case("同名股份", "2005-06-01", evidence="今天打板 600100，封得很死")
    assert backed["status"] == mrs.FIXED and backed["stock"] == "同名股份（600100）"


def test_near_announcement_date_or_undated_needs_the_post():
    assert case("600873", "2010-01-08")["stock"] == "五洲明珠（600873）"
    assert case("600873", "2011-03-10")["status"] == mrs.DOUBT  # 离公告日太近
    assert case("华阳股份 600348", "2010-11-01")["status"] == mrs.DOUBT
    by_post = case("华阳股份 600348", "2010-11-01", evidence="国阳新能今天拉板")
    assert by_post["status"] == mrs.FIXED and by_post["stock"] == "国阳新能（600348）"


def test_name_and_code_of_different_stocks():
    clash = case("邯郸钢铁 000001", "2009-06-01")
    assert clash["status"] == mrs.DOUBT and clash["stock"] == "邯郸钢铁 000001"
    by_code = case("邯郸钢铁 000001", "2009-06-01", evidence="0001 这个位置可以看")
    assert by_code["status"] == mrs.FIXED and by_code["stock"] == "深发展A（000001）"


def test_multi_stock_text_and_no_stock():
    multi = case("000001 平安银行、600001 邯郸钢铁（银行钢铁）", "2009-06-01")
    assert multi["stock"] == "深发展A（000001）、邯郸钢铁（600001）（银行钢铁）"
    assert case("未操作", "2015-09-02")["status"] == mrs.SAME
    again = case(multi["stock"], "2009-06-01")
    assert again["status"] == mrs.SAME and again["stock"] == multi["stock"]  # 重复运行不再改
