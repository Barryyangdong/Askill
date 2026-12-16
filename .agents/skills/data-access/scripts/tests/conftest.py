"""测试共用:节流状态文件放进每个测试自己的临时目录,不碰真实取数共用的那份(系统临时目录)。

否则某个测试伪造的"腾讯入口失败"会写进共享冷却表,真实运行的取数器会跟着冷却两分钟。
"""
import pytest


def pytest_configure(config):
    config.addinivalue_line("markers", "real_pool_check: 不替换池子定稿前的同花顺核对(用例自己造同花顺)")


@pytest.fixture(autouse=True)
def _isolated_throttle_dir(tmp_path_factory, monkeypatch):
    monkeypatch.setenv("VRA_THROTTLE_DIR", str(tmp_path_factory.mktemp("throttle")))
    # 定稿池子按日期存在数据根下(eastmoney.day_pool_dir):每个测试一个空目录,不读写仓库的 .local/
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path_factory.mktemp("data-root")))


@pytest.fixture(autouse=True)
def _no_ths_check(request, monkeypatch):
    """涨停 / 炸板 / 跌停池定稿前要和同花顺核对(limit_pools._check,会联网):测试里默认当「核对一致」,
    并清掉池子层的进程内缓存和冷却;专门测核对 / 候补的用例打 @pytest.mark.real_pool_check 自己造同花顺。"""
    from sources import limit_pools as LP
    for c in (LP._CACHE, LP._THS_LISTS, LP._DOWN):
        c.clear()
    if "real_pool_check" not in request.keywords:
        monkeypatch.setattr(LP, "_check", lambda pool: ("ok", {"by": "test"}, []))

        def _no_ths(*a, **k):
            raise RuntimeError("测试里不联网:同花顺")

        monkeypatch.setattr(LP, "ths_rows", _no_ths)
        # 测试的日子多半是几个月前的:不按日期把东财当成「过了保留期」,照样去问(被替换的)东财
        monkeypatch.setattr(LP, "EM_SURELY_GONE_DAYS", 10 ** 6)
        monkeypatch.setattr(LP, "RETENTION_GUARD_DAYS", 10 ** 6)
    yield
    for c in (LP._CACHE, LP._THS_LISTS, LP._DOWN):
        c.clear()
