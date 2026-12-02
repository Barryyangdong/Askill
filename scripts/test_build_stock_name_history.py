"""build_stock_name_history 的小样本测试：不联网，只测把原始记录排成起止日期的逻辑。"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_stock_name_history as b  # noqa: E402
import mentor_resolve_stocks as mrs  # noqa: E402


def test_chain_drops_first_day_prefix_and_appends_current_name():
    row = {"FORMERNAME": "N欣泰→欣泰电气→*欣泰→欣泰电气", "SECURITY_NAME_ABBR": "欣泰退"}
    assert b.chain_of(row) == ["欣泰电气", "*欣泰", "欣泰电气", "欣泰退"]
    assert b.chain_of({"FORMERNAME": None, "SECURITY_NAME_ABBR": "浦发银行"}) == ["浦发银行"]
    assert b.half("深发展Ａ") == "深发展A"


def test_szse_changes_become_dated_spans_including_delisting():
    changes = [{"date": "2012-08-02", "before": "深发展A", "after": "平安银行"}]
    spans = b.spans_from_changes("1991-04-03", None, changes, ["深发展A", "平安银行"])
    assert spans == [{"name": "深发展A", "from": "1991-04-03", "to": "2012-08-02"}, {"name": "平安银行", "from": "2012-08-02", "to": None}]
    gone = b.spans_from_changes("1994-01-03", "2017-07-07", [{"date": "2015-05-01", "before": "新都酒店", "after": "*ST新都"},
                                                              {"date": "2017-06-01", "before": "*ST新都", "after": "新都退"}], [])
    assert gone[-1] == {"name": "新都退", "from": "2017-06-01", "to": "2017-07-07"}
    names = mrs.Names({"codes": {"000033": {"listed": "1994-01-03", "delisted": "2017-07-07", "names": gone}}})
    assert names.name_on("000033", "2014-03-03") == ("新都酒店", "exact")
    assert names.name_on("000033", "2016-03-03") == ("*ST新都", "exact")
    assert "已退市" in names.listed("000033", "2018-01-02")


def test_sse_chain_uses_reform_end_and_bulletin_dates():
    chain = ["五洲明珠", "G五洲", "五洲明珠", "梅花集团", "梅花生物"]
    bulletins = [{"date": "2011-03-08", "title": "五洲明珠关于变更公司证券简称的公告"}, {"date": "2010-12-01", "title": "五洲明珠关于拟变更公司名称的提示性公告"}]
    boundary = b.sse_boundaries(chain, bulletins)
    assert boundary[1] == ("2006-10-09", False)
    assert boundary[2] == ("2011-03-08", True)  # 标题以旧简称开头；「拟变更」的提示公告不算
    spans = b.undated_spans("1995-02-17", None, chain, boundary)
    assert spans[2] == {"name": "五洲明珠", "from": "2006-10-09", "to": "2011-03-08", "approx": True}
    assert spans[4] == {"name": "梅花生物", "from": None, "to": None}
    names = mrs.Names({"codes": {"600873": {"listed": "1995-02-17", "delisted": None, "names": spans}}})
    assert names.name_on("600873", "2010-01-08") == ("五洲明珠", "exact")
    assert names.name_on("600873", "2015-01-08")[1] == "unknown"  # 梅花集团何时改成梅花生物没有日期
