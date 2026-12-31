"""data-access 公共模块:代码归一化 / 市场判定 / 东财限流(跨进程文件锁)/ evidence 构造 / 原子落盘 / 统一输出。

所有取数脚本共享本模块。设计原则(对应 研究宪法 §1 §4 §5):
- 失败出声:任何端点失败都记录到 errors,不伪造值;主源失败走备源并标注;关键字段缺失 = partial,不是 ok。
- 每条证据带齐契约字段:id/symbol/market/field/value/unit/currency/period/as_of/source/endpoint/fetched_at/adjustment/raw_ref。
- 原始响应原样落盘(raw/),文件名唯一(微秒 + pid + 随机)且排他创建(O_EXCL),绝不覆盖;SDK 拼装的中间产物以 extracted_ 前缀标明,不冒充原始响应。
- 原子写入:临时文件 → fsync → 替换。
- 东财请求跨进程串行(文件锁覆盖整个请求生命周期 + 持久化上次请求时间,任一时刻最多一个在途),403 不重试。
退出码:0 = ok(主源成功且关键字段齐)/ 2 = partial(走了备源 / 关键字段缺失 / 僵尸报价)/ 3 = failed(关键数据全部失败或输入非法)。
"""
from __future__ import annotations

import argparse
import contextlib
import errno
import functools
import hashlib
import json
import math
import os
import random
import re
import sys
import tempfile
import time
from datetime import datetime, timezone, timedelta
from typing import Any, Optional

from core.stdio_utf8 import force_utf8_stdio

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
TZ_SH = timezone(timedelta(hours=8))
EM_MIN_INTERVAL = 1.0  # 东财两次请求最小间隔(秒),跨进程生效
# 两把跨进程的锁和各来源的间隔、冷却(shared_throttle.py)放在同一个目录:默认系统临时目录,
# 可用环境变量 VRA_THROTTLE_DIR 换(没有就建);几处一起取数要排同一个队,就指到同一个目录
LOCK_DIR = os.environ.get("VRA_THROTTLE_DIR") or tempfile.gettempdir()
with contextlib.suppress(OSError):   # 建不了:下面开锁文件时会报出路径
    os.makedirs(LOCK_DIR, exist_ok=True)
EM_LOCK_PATH = os.path.join(LOCK_DIR, "vibe-research-agent-eastmoney.lock")
BS_LOCK_PATH = os.path.join(LOCK_DIR, "vibe-research-agent-baostock.lock")

_TICKER_RE = re.compile(r"^(?:(sh|sz|bj)(\d{6})|(\d{6})(?:\.(sh|sz|bj))?)$", re.IGNORECASE)


def now_iso() -> str:
    return datetime.now(TZ_SH).isoformat(timespec="seconds")


def today_str() -> str:
    return datetime.now(TZ_SH).strftime("%Y-%m-%d")


def natural_market(digits: str) -> str:
    """6 位码自然归属(小写 sh/sz/bj)。000xxx 按深市个股(沪市 000 段只有指数,个股接口不服务)。"""
    if digits.startswith("92") or digits[:2] in ("43", "83", "87"):
        return "bj"
    if digits[0] in ("5", "6", "9"):
        return "sh"
    return "sz"


@functools.lru_cache(maxsize=1)
def _bse_switched() -> dict[str, str]:
    """老代码 → 现在的代码。文件随程序发布,读不出来就报错:当作没有对照,老代码会悄悄取回假报价。"""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), *[os.pardir] * 4, "knowledge", "market", "bse-code-map.json")
    with open(path, encoding="utf-8") as f:
        return {old: new for pairs in json.load(f)["switched"].values() for old, new in pairs.items()}


def current_code(code: str) -> str:
    """北交所老代码换成现在的代码(831832、bj831832、831832.BJ 都认),别的原样返回。

    北交所 2025-05-06、2025-10-09 分两批换完代码,老代码随之停用。行情源不报错:腾讯照样回一个停用前的价、时间写着今天,
    日 K 停在几年前。所以问源以前都先过这里。对照表全仓库只有一份,回测(backtest/tactics/bse_codes.py)和
    服务端(orchestrator/src/finance/bse_codes.ts)读的也是它。
    """
    return re.sub(r"(?<!\d)\d{6}(?!\d)", lambda m: _bse_switched().get(m.group(), m.group()), code)


def norm_ticker(code: str, stock_only: bool = True) -> tuple[str, str]:
    """任意写法 → (纯 6 位, 市场 SH|SZ|BJ)。解析失败抛 ValueError,绝不猜;北交所老代码给现在的代码。
    stock_only=True(本 skill 全部脚本默认):拒绝显式指数写法(SH000xxx)与矛盾写法(BJ000xxx、SZ600xxx)。"""
    raw = str(code).strip()
    m = _TICKER_RE.match(raw)
    if not m:
        raise ValueError(f"无法解析股票代码 {code!r};支持 600519 / SH600519 / 600519.SH(前后缀二选一)")
    digits = m.group(2) or m.group(3)
    explicit = (m.group(1) or m.group(4) or "").lower()
    nat = natural_market(digits)
    if explicit:
        if digits.startswith("000"):
            if explicit == "bj":
                raise ValueError(f"{code!r} 市场标识与号段矛盾:000xxx 不属北交所")
            if explicit == "sh" and stock_only:
                raise ValueError(f"{code!r} 指向沪市指数而非个股(沪市无 000xxx 个股),本接口只服务个股;深市个股请传 sz{digits}")
        elif explicit != nat:
            raise ValueError(f"{code!r} 市场标识与号段矛盾:{digits} 属 {nat} 市")
    market = explicit or nat
    return current_code(digits), market.upper()


def tencent_code(digits: str, market: str) -> str:
    return market.lower() + digits


def em_secid(digits: str, market: str) -> str:
    return ("1." if market == "SH" else "0.") + digits


def bs_code(digits: str, market: str) -> str:
    if market == "BJ":
        raise ValueError("baostock 不支持北交所代码")
    return market.lower() + "." + digits


def bs_paging_error(rs) -> Optional[str]:
    """baostock 读完 `while rs.next()` 之后调:没读完整就返回原因,读完整返回 None。

    SDK 每页 2000 行(BAOSTOCK_PER_PAGE_COUNT),翻页失败有两种都不抛异常、next() 只返回 False:
    ① 服务端回错(如别的会话把登录挤掉「用户未登录」):只改 error_code;
    ② 取下一页时网络异常:SDK 的 send_msg 打印后返回 None,error_code 还是 "0",rs.data 停在上一页的满页。
       正常读完时最后一页不满,或者下一页回空、rs.data 变成 [] —— 读完还是满页 ⇒ 下一页没取到。
    """
    if rs.error_code != "0":
        return f"{rs.error_code} {rs.error_msg}"
    try:
        from baostock.common.contants import BAOSTOCK_PER_PAGE_COUNT as page
    except ImportError:
        page = 2000
    data = getattr(rs, "data", None)
    if isinstance(data, list) and data and len(data) == page:
        return "下一页没有回应(网络异常,SDK 没有报错)"
    return None


# ---------------- 东财限流(跨进程) ----------------
_em_sessions: dict = {}
EM_PUSH2_HOSTS = ("push2delay.eastmoney.com", "push2.eastmoney.com")
EM_PUSH2HIS_HOSTS = ("push2his.eastmoney.com", "push2delay.eastmoney.com")


def _em_session(trust_env: bool):
    import requests  # 延迟导入,纯 urllib 脚本不依赖 requests

    if trust_env not in _em_sessions:
        s = requests.Session()
        s.trust_env = trust_env
        s.headers.update({"User-Agent": UA, "Referer": "https://quote.eastmoney.com/"})
        _em_sessions[trust_env] = s
    return _em_sessions[trust_env]


def _lock_em_file(lf) -> None:
    """Block until the one-byte EastMoney lock is held on this platform."""
    # 🔴 拿到锁之前不许往文件里写任何东西。Windows 的字节锁是强制的:别的进程锁着第 0 字节时,
    #    往那里写会直接 PermissionError。原来空文件时先补写一个 "0" 再上锁,两个进程同时起跑
    #    (或别人在锁里刚 truncate、还没写回时间戳)就会撞上,这一路取数报错(CI Windows 偶发)。
    #    Windows 允许锁文件末尾之外的字节,空文件直接锁第 0 字节即可;空内容在读时间戳时按 0 处理。
    lf.seek(0)
    if sys.platform != "win32":
        fcntl.flock(lf, fcntl.LOCK_EX)
    else:
        # msvcrt.locking locks from the current file position. LK_LOCK retries for
        # roughly ten seconds, so repeat only the documented lock-contention errors
        # to preserve the POSIX blocking semantics for requests that take longer.
        while True:
            try:
                msvcrt.locking(lf.fileno(), msvcrt.LK_LOCK, 1)
                return
            except OSError as exc:
                deadlock = getattr(errno, "EDEADLOCK", errno.EDEADLK)
                if exc.errno not in {errno.EACCES, errno.EDEADLK, deadlock}:
                    raise


def _unlock_em_file(lf) -> None:
    lf.seek(0)
    if sys.platform == "win32":
        msvcrt.locking(lf.fileno(), msvcrt.LK_UNLCK, 1)
    else:
        fcntl.flock(lf, fcntl.LOCK_UN)


# 手上这件活是不是有人当场等着的(常驻取数进程一次只做一件,每件开始前由 fetch_endpoint.handle_request 定)
em_urgent = False
# 不急的最多让这么久(秒):当场要的一直不断,也不能把别人饿死
EM_YIELD_MAX = 12.0
# 急件刚走完一次的这么久之内(秒)也让着:一件活要连着请求好几次。两次请求本来就要隔 EM_MIN_INTERVAL,让这一下不多花时间
EM_URGENT_GAP = 0.6


def _em_next_file():
    """「下一个」那把锁的文件。不带缓冲:要反复读别的进程刚写的内容,Windows 上锁也按文件当前位置算。"""
    return open(EM_LOCK_PATH + ".next", "ab+", buffering=0)


def _em_urgent_ahead(nf) -> bool:
    """有没有急件排在前面:「下一个」那把锁有人占着,或者急件刚走完一次。只看一眼,不等。"""
    nf.seek(0)
    try:
        if sys.platform != "win32":
            fcntl.flock(nf, fcntl.LOCK_EX | fcntl.LOCK_NB)
        else:
            msvcrt.locking(nf.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        return True
    try:
        nf.seek(0)
        return 0 <= time.time() - float(nf.read().strip() or 0) < EM_URGENT_GAP
    except ValueError:
        return False
    finally:
        _unlock_em_file(nf)


def _em_note_urgent() -> None:
    """急件走完一次,记下时刻。写不进(正被别人看着)就算了:只是这一次可能被插一回。"""
    try:
        with _em_next_file() as nf:
            nf.truncate(0)
            nf.write(str(time.time()).encode())
    except OSError:
        pass


def _em_take_turn(lf) -> None:
    """排到自己、拿着锁返回。锁不讲先来后到,谁先抢到算谁的:有人当场等着的那几次请求会被后台的插进来好几回。
    所以当场要的先占住「下一个」(另一把锁)再等;不急的抢到了先看一眼,前面有急件就放开、让他先走。"""
    try:
        nf = _em_next_file()
    except OSError:
        return _lock_em_file(lf)
    with nf:
        if em_urgent:
            _lock_em_file(nf)
            try:
                return _lock_em_file(lf)
            finally:
                _unlock_em_file(nf)
        until = time.monotonic() + EM_YIELD_MAX
        while True:
            _lock_em_file(lf)
            if time.monotonic() >= until or not _em_urgent_ahead(nf):
                return
            _unlock_em_file(lf)
            time.sleep(random.uniform(0.1, 0.2))


def _em_serial(fn):
    """跨进程**串行**执行一次东财请求:文件锁覆盖"等间隔 → 发请求 → 收响应 → 写时间戳"全程,
    并行启动的多个脚本在锁上排队,任一时刻最多一个东财请求在途(手册铁律:绝不对东财并发)。"""
    with open(EM_LOCK_PATH, "a+") as lf:
        _em_take_turn(lf)
        try:
            lf.seek(0)
            try:
                last = float(lf.read().strip() or 0)
            except ValueError:
                last = 0.0
            wait = EM_MIN_INTERVAL - (time.time() - last)
            if wait > 0:
                # 最多等一个间隔:上次的时刻写在「将来」,是电脑的钟走快过、后来校准回来了,照着等就是几小时什么都取不到
                time.sleep(min(wait, EM_MIN_INTERVAL) + random.uniform(0.1, 0.5))
            try:
                return fn()
            finally:
                lf.seek(0)
                lf.truncate()
                lf.write(str(time.time()))
                lf.flush()
                if em_urgent:
                    _em_note_urgent()
        finally:
            _unlock_em_file(lf)


BS_RECV_TIMEOUT = 20.0


def bs_harden() -> None:
    """给 baostock 的收包循环补两道闸(只装一次;没装 baostock 时什么也不做)。

    SDK 的 send_msg 是 `while True: recv(8192)`,只认结尾分隔符才退出:服务器把连接断了(另一个会话登录把它挤掉、
    或网络中途断),recv 一直回空字节,循环原地空转、CPU 跑满、永远不返回 —— 进程只能等外面超时杀掉,
    常驻取数进程池被它占着,排在后面的别的端点一起超时。这里换成同样的收包逻辑,另加:
    连接断了(收到空字节)或 BS_RECV_TIMEOUT 秒没收到数据就返回 None,SDK 的调用方照常当「网络接收错误」处理。
    不往标准输出打印(一次一进程的取数器靠标准输出交信封)。
    """
    try:
        import zlib

        import baostock.common.context as context
        import baostock.common.contants as cons
        import baostock.util.socketutil as su
    except Exception:
        return
    if getattr(su, "_vra_hardened", False):
        return

    def send_msg(msg):
        sock = getattr(context, "default_socket", None)
        if sock is None:
            return None
        try:
            sock.settimeout(BS_RECV_TIMEOUT)
            sock.send(bytes(msg + "\n", encoding="utf-8"))
            receive = b""
            while True:
                chunk = sock.recv(8192)
                if not chunk:
                    return None  # 连接被对方断了:不再空转
                receive += chunk
                if receive[-13:] == b"<![CDATA[]]>\n":
                    break
            head_str = bytes.decode(receive[0:cons.MESSAGE_HEADER_LENGTH])
            head_arr = head_str.split(cons.MESSAGE_SPLIT)
            if head_arr[1] in cons.COMPRESSED_MESSAGE_TYPE_TUPLE:
                n = int(head_arr[2])
                return head_str + bytes.decode(zlib.decompress(receive[cons.MESSAGE_HEADER_LENGTH:cons.MESSAGE_HEADER_LENGTH + n]))
            return bytes.decode(receive)
        except Exception:
            return None

    su.send_msg = send_msg
    su._vra_hardened = True


class bs_serial:
    """baostock 会话跨进程**串行**:从登录到登出整段拿着一把文件锁。

    baostock 用同一个匿名账号登录,另一个进程这时再登录会把前一个会话挤掉 —— 前一个的查询回「用户未登录」、
    或翻页时悄悄断掉(见 bs_paging_error)。辩论资料包里技术指标(常驻取数进程)和公司资料(一次一进程)同时取时就撞上过。
    用法:`with bs_serial(): bs.login() … bs.logout()`。锁随进程退出自动释放,超时被杀的进程不会把锁留下。
    """

    def __enter__(self):
        bs_harden()
        self._f = open(BS_LOCK_PATH, "a+")
        try:
            _lock_em_file(self._f)
        except BaseException:
            self._f.close()
            raise
        return self

    def __exit__(self, *exc):
        try:
            _unlock_em_file(self._f)
        finally:
            self._f.close()
        return False


def em_get(url: str, params: Optional[dict] = None, headers: Optional[dict] = None, timeout: int = 15):
    """东财统一入口:跨进程串行(锁覆盖整个请求)+ 会话复用 + UA/Referer;403 不重试。
    先按系统代理设置请求,遇连接类错误再直连重试一次(东财单域经代理常断连);每次重试同样排队。"""
    import requests

    try:
        return _em_serial(lambda: _em_session(True).get(url, params=params, headers=headers, timeout=timeout))
    except (requests.exceptions.ProxyError, requests.exceptions.ConnectionError):
        return _em_serial(lambda: _em_session(False).get(url, params=params, headers=headers, timeout=timeout))


def em_multi_host(hosts: tuple, path: str, params: Optional[dict] = None, timeout: int = 15):
    """按 hosts 顺序请求同一 path,返回 (response, host);全失败抛最后一个异常。"""
    last: Optional[Exception] = None
    for h in hosts:
        try:
            r = em_get(f"https://{h}{path}", params=params, timeout=timeout)
            if r.status_code == 200:
                return r, h
            last = RuntimeError(f"{h} HTTP {r.status_code}")
        except Exception as e:  # noqa: BLE001 — 轮询下一主机
            last = e
    raise last if last else RuntimeError("无可用东财主机")


# ---------------- 落盘 ----------------
def atomic_write(path: str, data: bytes) -> None:
    d = os.path.dirname(path) or "."
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".tmp-", suffix=".part")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def without_non_finite(obj: Any) -> Any:
    """去掉 NaN / 无穷大。它们不是合法 JSON:Python 自己读得回来,编排器(Node)那边整份文件都读不了 ——
    2026-12-21 一份财务数据里的一个 NaN,让一次深度研究的五个阶段各重试三遍,白跑了 43 分钟。
    证据的值不是有限数就是没取到:整条去掉,记进这份信封的 errors;别处的换成 null。"""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, (list, tuple)):
        return [without_non_finite(x) for x in obj]
    if not isinstance(obj, dict):
        return obj
    rows, errors = obj.get("evidence"), obj.get("errors")
    if isinstance(rows, list) and isinstance(errors, list):
        def bad(e: Any) -> bool:
            return isinstance(e, dict) and isinstance(e.get("value"), float) and not math.isfinite(e["value"])
        lost = [e for e in rows if bad(e)]
        if lost:
            notes = [{"source": e.get("source"), "endpoint": e.get("endpoint"),
                      "error": f"{e.get('field')} {e.get('period')} 源站给的不是数,按没取到处理"} for e in lost]
            obj = {**obj, "evidence": [e for e in rows if not bad(e)], "errors": [*errors, *notes]}
    return {k: without_non_finite(v) for k, v in obj.items()}


def dump_json(obj: Any, **options: Any) -> str:
    """json.dumps,保证写出来的是合法 JSON:碰到 NaN / 无穷大先清掉再写(平时不多花一遍检查的时间)。"""
    try:
        return json.dumps(obj, ensure_ascii=False, allow_nan=False, **options)
    except ValueError:
        return json.dumps(without_non_finite(obj), ensure_ascii=False, allow_nan=False, **options)


def atomic_write_json(path: str, obj: Any) -> None:
    atomic_write(path, dump_json(obj, indent=2).encode("utf-8"))


def save_raw(out_dir: Optional[str], source: str, endpoint: str, content: bytes, ext: str = "txt",
             kind: str = "raw") -> dict:
    """落盘到 <out_dir>/raw/<kind>_<source>_<endpoint>_<微秒时间戳>_<pid>_<rand>.<ext>,文件名唯一、绝不覆盖。
    kind="raw" = 传输层原始响应;kind="extracted" = SDK / DataFrame 拼装的中间产物(不冒充原始响应)。
    返回 {raw_ref, sha256, kind}。out_dir 为空则只算 hash。"""
    sha = hashlib.sha256(content).hexdigest()
    if not out_dir:
        return {"raw_ref": None, "sha256": sha, "kind": kind}
    stamp = datetime.now(TZ_SH).strftime("%Y%m%dT%H%M%S%f")
    safe_ep = re.sub(r"[^A-Za-z0-9_.-]+", "_", endpoint)[:60]
    prefix = "" if kind == "raw" else "extracted_"
    os.makedirs(os.path.join(out_dir, "raw"), exist_ok=True)
    for _ in range(5):
        name = f"{prefix}{source}_{safe_ep}_{stamp}_{os.getpid()}_{random.randrange(16**4):04x}.{ext}"
        # 🔴 raw_ref 是交换契约,固定用 `/`(计算库只认 raw/xxx);只有真实磁盘路径才用系统分隔符。
        #    以前用 os.path.join,Windows 上产出 raw\xxx,传给计算库当场被拒(审计 B8)
        rel = f"raw/{name}"
        full = os.path.join(out_dir, "raw", name)
        try:
            fd = os.open(full, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)  # 排他创建:已存在即失败,绝不覆盖
        except FileExistsError:
            continue
        # 不 fsync:排他创建 + 一次写完就够用;返回的 sha256 让读的人核对内容。页面 / 后台每秒要落好几份,
        # 逐份等磁盘确认会把取数进程拖慢(网站版 2026-12-16 盘中每秒约 5 份)。断电丢掉的只是还没刷盘的这几份。
        with os.fdopen(fd, "wb") as f:
            f.write(content)
        return {"raw_ref": rel, "sha256": sha, "kind": kind}
    raise RuntimeError("raw 文件名连续冲突,放弃写入")


# ---------------- evidence ----------------
def evidence(*, script: str, symbol: str, market: str, field: str, value: Any, unit: str, period: str,
             source: str, endpoint: str, raw_ref: Optional[str], currency: str = "CNY",
             as_of: Optional[str] = None, fetched_at: Optional[str] = None,
             adjustment: str = "not_applicable", note: Optional[str] = None,
             record_key: Optional[str] = None) -> dict:
    """构造一条契约证据。id 由 script|source|endpoint|symbol|field|period|record_key 确定性生成:
    同一脚本同输入同 id(便于多次运行比对);不同脚本抓同一事实是两条证据(各自的快照);
    同日多条记录(公告 / 多篇研报)必须传 record_key(如 art_code / infoCode)避免撞 id。"""
    key = "|".join([script, source, endpoint, symbol, field, str(period), record_key or ""])
    eid = "ev-" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:12]
    rec = {
        "id": eid, "symbol": symbol, "market": market, "field": field, "value": value,
        "unit": unit, "currency": currency, "period": period,
        "as_of": as_of or today_str(), "source": source, "endpoint": endpoint,
        "fetched_at": fetched_at or now_iso(), "adjustment": adjustment, "raw_ref": raw_ref,
    }
    if note:
        rec["note"] = note
    if record_key:
        rec["record_key"] = record_key
    return rec


# ---------------- CLI / 输出 ----------------
def base_parser(desc: str) -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=desc)
    p.add_argument("--symbol", required=True, help="股票代码:300308 / SZ300308 / 300308.SZ")
    p.add_argument("--out-dir", default=None, help="运行目录(.local/runs/<run-id>);给定则原始响应落盘到其 raw/")
    p.add_argument("--timeout", type=int, default=15)
    return p


def result_skeleton(script: str, symbol: str, market: str) -> dict:
    return {"script": script, "symbol": symbol, "market": market, "status": "failed",
            "fetched_at": now_iso(), "primary_source": None, "used_sources": [],
            "evidence": [], "extra": {}, "errors": [], "missing": []}


def lib_versions(*names: str) -> dict:
    """记录运行时依赖版本(provenance)。"""
    out = {"python": sys.version.split()[0]}
    for n in names:
        try:
            mod = __import__(n)
            out[n] = getattr(mod, "__version__", "?")
        except Exception:  # noqa: BLE001
            out[n] = "not_installed"
    return out


def finish(result: dict, out_dir: Optional[str] = None) -> None:
    """按 status 设退出码并输出 JSON;若给 out_dir,同时落盘到 <out_dir>/fetch/<script>.json。"""
    status = result.get("status", "failed")
    if out_dir:
        atomic_write_json(os.path.join(out_dir, "fetch", f"{result['script']}.json"), result)
    force_utf8_stdio()
    sys.stdout.write(dump_json(result, indent=2) + "\n")
    sys.exit({"ok": 0, "partial": 2}.get(status, 3))


_HOME_USER_RE = re.compile(r"(/Users/|/home/)([^/\\\"'\s:]+)")
# 真实 Windows 路径是一根反斜杠；repr/JSON 诊断中也可能出现双反斜杠。
_WINDOWS_HOME_USER_RE = re.compile(r"([A-Za-z]:\\{1,2}(?i:Users)\\{1,2})([^/\\\"'\r\n:]+)")
_PRIVATE_IP_RE = re.compile(r"\b(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|127(?:\.\d{1,3}){3})\b")
_USERINFO_RE = re.compile(r"\b([a-z][a-z0-9+.-]*://)[^/@\s:]+:[^/@\s]*@", re.I)
_KEY_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{12,}\b")
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")


def _sec_contact_variants() -> list:
    """环境变量 VRA_SEC_CONTACT 的几种写法(原样、并空白后、repr 转义后),长的先遮;太短的不遮,免得误伤正文。"""
    raw = os.environ.get("VRA_SEC_CONTACT", "").strip()
    if not raw:
        return []
    forms = {raw, " ".join(raw.split()), repr(raw)[1:-1]}
    return sorted((f for f in forms if len(f) >= 6), key=len, reverse=True)


def redact_text(text: str) -> str:
    """
    错误 / 诊断文本的脱敏。

    🔴 全审 r3-P1-5 / P2-6:信封的 errors 与 extra.traceback_tail **原样进产物、并经 MCP / API 回传**。
       实际漏过的东西:`VRA_SEC_CONTACT` 里的**真名与邮箱**(SEC 要求 UA 带联系方式,拒绝时会把它拼进
       错误消息)、第三方 SDK traceback 里的 URL token / 代理地址 / 主目录模块路径。
    ⚠️ 只在**写进信封时**脱敏,不改动实际请求 —— 与 core/retrieval 那次同一条纪律:
       脱敏必须发生在副作用之后、外传之前;拿脱敏后的值去发请求会 403。
    ⚠️ 纵深防御,不是安全边界:自由文本里的敏感信息枚举不干净。
    """
    if not text:
        return text
    out = text
    for v in _sec_contact_variants():
        out = out.replace(v, "[REDACTED_CONTACT]")
    out = _USERINFO_RE.sub(r"\1[REDACTED_USERINFO]@", out)
    out = _KEY_RE.sub("[REDACTED_KEY]", out)
    out = _EMAIL_RE.sub("[REDACTED_EMAIL]", out)
    out = _HOME_USER_RE.sub(r"\1[USER]", out)
    out = _WINDOWS_HOME_USER_RE.sub(r"\1[USER]", out)
    return _PRIVATE_IP_RE.sub("[PRIVATE_IP]", out)


def record_error(result: dict, source: str, endpoint: str, err: Exception) -> None:
    result["errors"].append({"source": source, "endpoint": endpoint,
                             "error": redact_text(f"{type(err).__name__}: {str(err)[:200]}"), "at": now_iso()})


def parse_symbol_or_exit(symbol: str, script: str, out_dir: Optional[str] = None) -> tuple[str, str]:
    """解析代码;失败时按契约输出 failed JSON(给了 out_dir 也落盘)并以退出码 3 结束。"""
    try:
        return norm_ticker(symbol, stock_only=True)
    except ValueError as e:
        res = result_skeleton(script, str(symbol), "")
        record_error(res, "input", "symbol", e)
        finish(res, out_dir)
        raise SystemExit(3)  # finish 已 exit,此行仅作类型安全


def em_report_fy(body: dict) -> int:
    """东财研报列表里「今年 / 明年 / 后年」的每股收益预测,从哪一年算起。
    东财按它此刻的年份(返回里的 currentYear)重新对过位,不是研报发布那年:2026 年去取宁德时代 2025-10 发布的几篇,
    「今年」给的是 2026 年的预测,后年是空的。按发布年份标的话,一跨年,上一年发布的整批都错一年。"""
    year = str(body.get("currentYear") or "")
    return int(year) if year.isdigit() else datetime.now(TZ_SH).year


def to_float(v: Any) -> Optional[float]:
    """转成数;没有、转不了、不是有限数(pandas 的空格子是 NaN)都是 None = 没取到。"""
    try:
        if v is None or v == "" or v == "--" or v == "-":
            return None
        n = float(v)
    except (TypeError, ValueError):
        return None
    return n if math.isfinite(n) else None


class quiet_stdout:
    """临时把 stdout 重定向到 stderr:baostock 等库会往 stdout 打印 login success,会污染 JSON 输出。"""

    def __enter__(self):
        self._saved = sys.stdout
        sys.stdout = sys.stderr
        return self

    def __exit__(self, *exc):
        sys.stdout = self._saved
        return False
