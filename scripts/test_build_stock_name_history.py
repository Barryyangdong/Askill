"""build_stock_name_history 的小样本测试：不联网，只测把原始记录排成起止日期的逻辑。"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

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


GONGXIN = ["工大高新", "S工大新", "工大高新", "*ST工新", "工大高新", "*ST工新", "工大高新", "*ST工新", "退市工新"]


def test_lifting_the_warning_is_not_the_step_into_delisting():
    """换成退市简称那一步，只认写明退市整理期的公告：原来摘帽公告配到了这里，表里写成 2010 年就叫退市工新。"""
    lifted = {"date": "2010-06-30", "title": "*ST工新关于撤销退市风险警示及其他特别处理和变更股票简称的公告"}
    entered = {"date": "2021-03-06", "title": "*ST工新关于公司股票进入退市整理期交易及证券简称变更的公告"}
    assert 7 not in b.sse_boundaries(GONGXIN, [lifted])
    assert b.sse_boundaries(GONGXIN, [lifted, entered])[7] == ("2021-03-06", True)


def test_dates_read_from_the_notices_replace_the_title_match():
    guessed = {0: ("2006-05-08", True), 5: ("2010-06-30", True), 6: ("2010-06-30", True)}
    boundary = b.checked_boundaries("600701", GONGXIN, guessed)
    assert boundary[0] == ("2006-05-08", True) and 1 not in boundary                      # 没核对过的那几步照旧
    assert [boundary[i] for i in range(2, 8)] == [(day, False) for _, day in b.CHECKED["600701"]]
    names = mrs.Names({"codes": {"600701": {"listed": "1996-05-28", "delisted": "2021-05-06",
                                            "names": b.undated_spans("1996-05-28", "2021-05-06", GONGXIN, boundary)}}})
    assert [names.name_on("600701", day) for day in ("2017-02-13", "2017-02-14", "2021-03-12", "2021-03-15")] == [
        ("*ST工新", "exact"), ("工大高新", "exact"), ("*ST工新", "exact"), ("退市工新", "exact")]
    assert b.checked_boundaries("600519", ["贵州茅台"], {}) == {}
    with pytest.raises(ValueError, match="600701 的简称顺序变了"):
        b.checked_boundaries("600701", [*GONGXIN, "工新5"], guessed)


def test_the_committed_table_has_the_checked_dates():
    table = json.loads(b.OUT.read_text(encoding="utf-8"))["codes"]
    for code, rows in b.CHECKED.items():
        spans = table[code]["names"][-len(rows):]
        assert [(s["name"], s["from"]) for s in spans] == rows and not any(s.get("approx") for s in spans)
