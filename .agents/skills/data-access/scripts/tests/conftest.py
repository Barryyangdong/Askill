"""测试共用:节流状态文件放进每个测试自己的临时目录,不碰真实取数共用的那份(系统临时目录)。

否则某个测试伪造的"腾讯入口失败"会写进共享冷却表,真实运行的取数器会跟着冷却两分钟。
"""
import pytest


@pytest.fixture(autouse=True)
def _isolated_throttle_dir(tmp_path_factory, monkeypatch):
    monkeypatch.setenv("VRA_THROTTLE_DIR", str(tmp_path_factory.mktemp("throttle")))
    # 定稿池子按日期存在数据根下(eastmoney.day_pool_dir):每个测试一个空目录,不读写仓库的 .local/
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path_factory.mktemp("data-root")))
