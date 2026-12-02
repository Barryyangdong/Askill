"""从腾讯行情取 A 股不复权日线（开高低收），只取需要的代码与年份，按「代码-年」缓存。

  python -I scripts/fetch_daily_bars_tencent.py --wanted .local/mentor-data/<人物>/bars-wanted.json
  python -I scripts/fetch_daily_bars_tencent.py --code 000001 --year 2016

- 接口 web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=<sz000001>,day,<起>,<止>,320,  末尾复权参数留空即不复权
  （已用平安银行 2016-01-04 开 12.00 / 收 11.30 核对过是不复权价；前复权同日为 5.79）。
- 严格串行，每次请求间隔 ≥1 秒；缓存命中不发请求。取不到的写明原因进缓存（empty / http / error），下次不重试，
  需要重试时加 --retry-failed。
- 不连接 baostock。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mentor_data_common import KLINE_CACHE, exchange_of, read_json, write_json  # noqa: E402

URL = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={sym},day,{start},{end},320,"
# 备用：腾讯行情按年的日线文件（同为不复权，已用平安银行 2016-01-04 开 12.00 / 收 11.30 核对），主接口被频率防护拦下时改用
FLASH_URL = "https://data.gtimg.cn/flashdata/hushen/daily/{yy}/{sym}.js"
_use_flash = [False]
INDEX = {"sh000001"}  # 上证指数，用来定交易日历
MIN_GAP = 1.1
_last = [0.0]


class Blocked(RuntimeError):
    pass


def symbol(code: str) -> str | None:
    if code in INDEX:
        return code
    ex = exchange_of(code)
    return f"{ex}{code}" if ex else None


def cache_path(sym: str, year: int) -> Path:
    return KLINE_CACHE / f"{sym}-{year}.json"


def _get_text(url: str) -> str:
    wait = MIN_GAP - (time.time() - _last[0])
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Referer": "https://gu.qq.com/"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.read().decode("utf-8", "replace")
    finally:
        _last[0] = time.time()


def parse_flash(text: str) -> dict[str, list[float]]:
    """「100104 10.58 10.52 10.58 10.45 13210」：日期、开、收、高、低、量 → {YYYY-MM-DD: [开, 高, 低, 收]}。"""
    bars = {}
    for m in re.finditer(r"(\d{6}) ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)", text):
        d, o, c, h, lo = m.groups()
        bars[f"20{d[:2]}-{d[2:4]}-{d[4:6]}"] = [float(o), float(h), float(lo), float(c)]
    return bars


def fetch_flash(sym: str, year: int) -> dict:
    try:
        text = _get_text(FLASH_URL.format(yy=f"{year % 100:02d}", sym=sym))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return {"status": "empty", "bars": {}, "reason": "接口没有该年日线文件（可能未上市、已退市或全年停牌）", "source": "tencent-flashdata-unadjusted"}
        if e.code in (403, 429, 501, 503):
            raise Blocked(f"HTTP {e.code}（备用接口），已停止") from e
        return {"status": "error", "reason": f"HTTPError: {e}", "bars": {}}
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        return {"status": "error", "reason": f"{type(e).__name__}: {e}", "bars": {}}
    bars = {d: v for d, v in parse_flash(text).items() if d.startswith(str(year))}
    out = {"status": "ok" if bars else "empty", "bars": bars, "source": "tencent-flashdata-unadjusted", "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%S")}
    if not bars:
        out["reason"] = "接口没有返回该年日线（可能未上市、已退市或全年停牌）"
    return out


def _get(url: str) -> dict:
    wait = MIN_GAP - (time.time() - _last[0])
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Referer": "https://gu.qq.com/"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read().decode("utf-8"))
    finally:
        _last[0] = time.time()


def fetch_year(code: str, year: int, retry_failed: bool = False) -> dict:
    """返回 {status, reason?, bars: {日期: [开, 高, 低, 收]}}。"""
    sym = symbol(code)
    if not sym:
        return {"status": "unsupported", "reason": "不是 A 股股票号段", "bars": {}}
    p = cache_path(sym, year)
    if p.exists():
        hit = read_json(p)
        if hit.get("status") == "ok" or not retry_failed:
            return hit
    KLINE_CACHE.mkdir(parents=True, exist_ok=True)
    if _use_flash[0]:
        out = fetch_flash(sym, year)
        write_json(p, out)
        return out
    url = URL.format(sym=sym, start=f"{year}-01-01", end=f"{year}-12-31")
    try:
        body = _get(url)
        node = (body.get("data") or {}).get(sym) or {}
        rows = node.get("day") or []
        # 返回列：日期、开、收、高、低、量
        bars = {r[0]: [float(r[1]), float(r[3]), float(r[4]), float(r[2])] for r in rows if len(r) >= 5}
        out = {"status": "ok" if bars else "empty", "bars": bars, "source": "tencent-fqkline-unadjusted", "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%S")}
        if not bars:
            out["reason"] = "接口没有返回该年日线（可能未上市、已退市或全年停牌）"
        if len(rows) >= 320:
            out["warning"] = "返回条数达上限 320，可能截断"
    except urllib.error.HTTPError as e:
        if e.code in (403, 429, 501, 503):
            # 被访问频率防护拦下（腾讯 WAF 返回 501 跳转页）：不写缓存，整批停下，过一阵再跑
            raise Blocked(f"HTTP {e.code}，疑似触发访问频率防护，已停止；{code}-{year} 未取") from e
        out = {"status": "error", "reason": f"{type(e).__name__}: {e}", "bars": {}}
    except (urllib.error.URLError, TimeoutError, ValueError, OSError) as e:
        out = {"status": "error", "reason": f"{type(e).__name__}: {e}", "bars": {}}
    write_json(p, out)
    return out


def bars_for(code: str, day: str) -> tuple[list[float] | None, str]:
    """只读缓存：某代码某日的 [开, 高, 低, 收]，以及取不到时的原因。"""
    sym = symbol(code)
    if not sym:
        return None, "不是 A 股股票号段"
    p = cache_path(sym, int(day[:4]))
    if not p.exists():
        return None, "日线未取（缓存里没有）"
    hit = read_json(p)
    if hit.get("status") != "ok":
        return None, hit.get("reason") or hit.get("status")
    bar = hit["bars"].get(day)
    return (bar, "") if bar else (None, "该日无日线（停牌或非交易日）")


def trading_days(year: int) -> set[str] | None:
    p = cache_path("sh000001", year)
    if not p.exists():
        return None
    hit = read_json(p)
    return set(hit["bars"]) if hit.get("status") == "ok" else None


def main() -> None:
    global MIN_GAP
    ap = argparse.ArgumentParser()
    ap.add_argument("--wanted", help="JSON：{代码: [年份,...]}")
    ap.add_argument("--code")
    ap.add_argument("--year", type=int)
    ap.add_argument("--retry-failed", action="store_true")
    ap.add_argument("--flash", action="store_true", help="直接用备用接口")
    ap.add_argument("--gap", type=float, default=MIN_GAP, help="请求间隔秒数（不少于 1.1）")
    a = ap.parse_args()
    MIN_GAP = max(1.1, a.gap)
    _use_flash[0] = a.flash
    wanted: dict[str, list[int]] = read_json(Path(a.wanted)) if a.wanted else {}
    if a.code and a.year:
        wanted.setdefault(a.code, []).append(a.year)
    todo = [(c, y) for c, ys in sorted(wanted.items()) for y in sorted(set(ys))]
    net = sum(1 for c, y in todo if symbol(c) and not cache_path(symbol(c), y).exists())
    print(f"需要 {len(todo)} 个代码-年，其中未缓存 {net} 个（约 {net * MIN_GAP:.0f} 秒）", flush=True)
    stats: dict[str, int] = {}
    for i, (c, y) in enumerate(todo, 1):
        try:
            r = fetch_year(c, y, a.retry_failed)
        except Blocked as e:
            if _use_flash[0]:
                print(e, stats, flush=True)
                raise SystemExit(2)
            print(f"{e}；改用备用接口（腾讯按年日线文件）", flush=True)
            _use_flash[0] = True
            r = fetch_year(c, y, a.retry_failed)
        stats[r["status"]] = stats.get(r["status"], 0) + 1
        if i % 50 == 0:
            print(f"{i}/{len(todo)} {stats}", flush=True)
    print("完成", stats)


if __name__ == "__main__":
    main()
