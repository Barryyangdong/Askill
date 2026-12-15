"""交易日缺包、发布校验和、回放时点与临时对照的隔离回归。"""
import pytest

from backtest.tactics import cli, lab, panel, publication
from backtest.tactics.sources import store
from backtest.tests.test_tactics_support import make_days


def test_publication_respects_official_open_days_and_duplicate_failures(tmp_path):
    schedule = {"2026-03-02": True, "2026-03-03": False, "2026-03-04": True}
    store.write_json(store.side_dir(tmp_path) / "calendar.json", {"days": schedule})
    asked = []

    def missing(d):
        asked.append(d)
        raise panel.NoPackage()

    result = panel.build("2026-03-02", "2026-03-04", root=tmp_path, retries=2, pause=0, fetcher=missing)
    assert asked == ["2026-03-02", "2026-03-02"]
    assert result["stopped"]["date"] == "2026-03-02"
    assert result["status"]["no_package"] == []
    days = make_days(3, {"600001": {}})
    for index in (0, 2):
        panel.write_day(days[index], tmp_path)
    panel.rederive(root=tmp_path)
    record = publication.manifest("2026-03-02", "2026-03-04", tmp_path, minimum=1)
    assert record["days"] == 2 and record["rows"] == 2
    assert record["daily_hash"] == record["snapshot"]
    changed = panel.read_day("2026-03-04", tmp_path)
    changed["rows"][0][1] = "改名"
    panel.write_day(changed, tmp_path)
    with pytest.raises(panel.PanelError, match="校验"):
        publication.manifest("2026-03-02", "2026-03-04", tmp_path, minimum=1)
    schedule["2026-03-03"] = True
    store.write_json(store.side_dir(tmp_path) / "calendar.json", {"days": schedule})
    assert panel.status(tmp_path)["missing_sessions"] == ["2026-03-03"]
    with pytest.raises(panel.PanelError, match="不匹配"):
        publication.manifest("2026-03-02", "2026-03-04", tmp_path, minimum=1)


def test_replay_never_reveals_daily_close_before_time(tmp_path):
    day = make_days(1, {"600001": {}})[0]
    panel.write_day(day, tmp_path)
    panel.rederive(root=tmp_path)
    args = {"code": "600001", "date": day["date"]}
    assert not lab.replay({**args, "until": "14:59"}, root=tmp_path)["bars"]
    assert lab.replay(args, root=tmp_path)["bars"][0]["time"] == "15:00"
    with pytest.raises(lab.report.Refused):
        lab.replay({**args, "until": "19:65"}, root=tmp_path)


def test_without_keeps_signed_version():
    tactic = cli.presets()["presets"][0]["tactic"]
    original = len(tactic["stock"]["items"])
    changed, label = lab.without(tactic, "stock.0")
    assert label and len(changed["stock"]["items"]) == original - 1
    assert len(tactic["stock"]["items"]) == original
    with pytest.raises(lab.report.Refused):
        lab.without(tactic, "stock.999")
