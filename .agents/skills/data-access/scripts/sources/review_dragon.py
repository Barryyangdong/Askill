"""市场龙虎榜日披露与席位明细，金额统一为元。

东财数据中心是主用；东财没取到（出错或当天还没有）时用深交所、上交所的交易公开信息顶上（sources/exchange.py）：
2026-12-09 至 12-15 五个交易日逐只核对过，沪深上榜股票、每只的上榜条数和成交额与东财一致（东财多出的只有可转债）。
交易所名单只有上榜名单、原因和个股成交额，席位明细、买卖额、涨跌幅写缺，不拿别家补；不含北交所。

每只股票的席位按对照表（sources/dragon_seats.py）分成游资、量化、拉萨天团、机构、北向和没有标签的营业部六组，
买卖前五全部保留；席位明细齐不齐按金额和汇总对账（_reconciled），不按家数。"""
import math
import re
from collections import Counter, defaultdict
from datetime import date, datetime, time

from requests import RequestException

from common import TZ_SH
from sources import exchange
from sources._http import DataNotAvailable, em_json, last_raw_ref, note_source
from sources.dragon_seats import GROUPS, INVESTOR_ROWS, SEATS_VERSION, catalog, classify
from sources.eastmoney import DATACENTER_URL
from sources.mappers import ev, out
from sources.shortline import review_day
from sources.shortline_watch import is_a_share

_REPORTS = {
    "total": "RPT_DAILYBILLBOARD_DETAILSNEW",
    "buy": "RPT_BILLBOARD_DAILYDETAILSBUY",
    "sell": "RPT_BILLBOARD_DAILYDETAILSSELL",
}
_PAGE_SIZE = 500
# 当天的榜几点算出全：和注册表 cn_review_dragon 的 cache_settles_at、复盘数据仓的 DRAGON_HM（review_archive.ts）同一时刻。
# 深交所先出、北交所其次、上交所最晚，席位明细比上榜汇总还晚（2026-12-09 实测 16:56 上交所才进来、买方席位 17:01 才补齐；
# 2026-12-14 17:31 上交所还差两只 *ST 的十日偏离榜）。
_SETTLE = time(18, 30)
_EXCHANGES = (("SH", "上交所"), ("SZ", "深交所"))
# 行的格式版本：编排器见到旧版本的快照会重取。跟着席位对照表走（dragon_seats.py 的 SEATS_VERSION）。
LABELS_VERSION = SEATS_VERSION


def _report(kind: str, day: str) -> list[dict]:
    records = []
    pages, expected = 1, 0
    for number in range(1, 11):
        payload = em_json(DATACENTER_URL, params={
            "reportName": _REPORTS[kind], "columns": "ALL", "source": "WEB", "client": "WEB",
            "filter": f"(TRADE_DATE='{day}')", "pageSize": _PAGE_SIZE, "pageNumber": number,
            "sortColumns": {"total": "TRADE_ID", "buy": "TRADE_ID,BUY", "sell": "TRADE_ID,SELL"}[kind],
            "sortTypes": "1" if kind == "total" else "1,-1",
        }, timeout=12)
        if payload.get("code") == 9201 and number == 1:
            return []
        result = payload.get("result")
        if not payload.get("success") or not isinstance(result, dict) or not isinstance(result.get("data"), list):
            raise RuntimeError(f"东财龙虎榜{kind}报表暂不可用")
        if number == 1:
            pages, expected = int(result["pages"]), int(result["count"])
        if pages > 10 or expected != int(result["count"]):
            raise RuntimeError(f"东财龙虎榜{kind}报表分页不完整")
        ref = last_raw_ref()
        for row in result["data"]:
            if str(row.get("TRADE_DATE", ""))[:10] != day:
                raise RuntimeError(f"东财龙虎榜{kind}报表返回其他交易日")
            records.append({**row, "_raw": ref})
        if number >= pages:
            break
    if len(records) != expected:
        raise RuntimeError(f"东财龙虎榜{kind}报表条数不完整")
    return records


def _seat_tables(day: str) -> tuple[list[dict], list[dict], str]:
    """买入、卖出两张席位表和没取到的说明。东财偶尔单张表超时，失败的那张再取一次；还缺就两张都不给：
    只有一边的席位对不上账，还会把「没有游资」「没有机构」说错（2026-12-25 实测：缺买方表时 59 只里只剩 6 只认得出游资，实际 15 只）。"""
    tables = []
    for kind, label in (("buy", "买入"), ("sell", "卖出")):
        for last in (False, True):
            try:
                tables.append(_report(kind, day))
                break
            except (RequestException, RuntimeError, ValueError):
                if last:
                    return [], [], f"{label}席位表暂未取得"
    return tables[0], tables[1], ""


def _num(value):
    return value if type(value) in (int, float) and math.isfinite(value) else None


def _span(reason: str) -> int | None:
    """单日榜 1、三日榜 3、其余多日榜 None。东财和上交所写「连续三个交易日」，深交所三日榜写「异常期间……累计」
    （十日、三十日榜写「严重异常期间」）。"""
    if re.search(r"连续.{0,3}[三3](?:个)?交易日", reason) or reason.startswith("异常期间"):
        return 3
    return None if any(word in reason for word in ("累计", "异常波动期间", "连续")) else 1


def _seat_identity(row: dict) -> tuple:
    return tuple(row.get(field) for field in ("OPERATEDEPT_CODE", "OPERATEDEPT_NAME", "BUY", "SELL", "NET"))


def _amounts(buy, sell, net) -> dict:
    return {"buy": buy, "sell": sell, "net": net, "turnover": round(buy + sell, 2) if buy is not None and sell is not None else None}


def _group(seats: list[dict], complete: bool) -> dict:
    def sum_field(key):
        if not complete or any(seat[key] is None for seat in seats):
            return None
        return round(sum(seat[key] for seat in seats), 2)
    return {**_amounts(*(sum_field(key) for key in ("buy", "sell", "net"))), "seats": seats}


def _empty_groups() -> dict:
    return {group: _group([], False) for group in GROUPS}


def _reconciled(disclosure: dict, seats: list[dict]) -> bool:
    """席位明细齐不齐，看钱对不对得上：并集去重后的买入额、卖出额分别加起来，要等于汇总表这条披露的买入额、卖出额
    （相差不超过 1 元）。不看家数：交易所本来就可能只披露三四家（那一侧只有这几家成交），明细没补齐时则一定对不上。
    2026-11-12 至 12-24 共 31 个交易日 2485 条营业部披露逐条核过，全部对得上，其中 4 条不满五家。
    汇总是整百元的，每家再多容 50 元：2024-01-25 至 02-21 科创板的汇总是各家先按百元取整再相加的，席位一家不缺也差几十到二百来元；
    真缺一家席位差的是几千元以上。"""
    for key, field in (("BUY", "buy"), ("SELL", "sell")):
        target = _num(disclosure.get(f"BILLBOARD_{key}_AMT"))
        if target is None or any(seat[field] is None for seat in seats):
            return False
        if abs(sum(seat[field] for seat in seats) - target) > (50 * len(seats) if target and target % 100 == 0 else 1):
            return False
    return bool(seats)


def _merge_shanghai(seats: list[dict]) -> list[dict]:
    """上交所的买方榜只给买入额、卖方榜只给卖出额：同一家营业部两边都上榜时源站给成两条，这里并成一条，买入、卖出、净额都有
    （2026-11-12 至 12-24 有 1920 次，沪股通专用、国泰海通总部最多）。「机构专用」没有编号，分不清是不是同一家，不并。
    深交所、北交所两张榜给的是同一组买卖额，按整条去重时已经合上。"""
    def one_sided(seat: dict, side: str, missing: str) -> bool:
        return seat["side"] == side and seat["kind"] != "institution" and seat["net"] is not None and not seat[missing]

    sold = {(seat["code"], seat["seat"]): seat for seat in seats if one_sided(seat, "sell", "buy")}
    for seat in seats:
        other = sold.pop((seat["code"], seat["seat"]), None) if one_sided(seat, "buy", "sell") else None
        if other:
            seat.update(side="both", sell=other["sell"], net=round(seat["buy"] - other["sell"], 2))
            other["side"] = "merged"
    return [seat for seat in seats if seat["side"] != "merged"]


def _hide_undisclosed(seats: list[dict]) -> None:
    """只在一边上榜的沪市席位，另一边的金额交易所没有公布（不是 0）：合计算完之后写成缺。"""
    for seat in seats:
        if seat["side"] in ("buy", "sell") and seat["net"] is not None:
            seat["sell" if seat["side"] == "buy" else "buy"] = None


def combine_dragon(total: list[dict], buys: list[dict], sells: list[dict]) -> list[dict]:
    """每只股票选一个披露事件，买卖榜重合的席位以多重集并集去重（沪市按营业部并成一条），再按席位对照表分到各类。

    每行的席位情况 seat_state：
    - ok：营业部明细和汇总对得上，各类合计可用（seat_complete 为真）；
    - incomplete：有明细但和汇总对不上（当天还没补齐，或源站的明细有毛病），各类合计不算；
    - by_investor：这条披露按投资者类别给合计（自然人、机构、沪深股通……，严重异常波动等多日榜），没有营业部席位；
    - none：没有明细（席位表没取到，或用的交易所原文）。"""
    events = defaultdict(list)
    for disclosure in total:
        code = str(disclosure.get("SECUCODE") or "")
        if not re.fullmatch(r"\d{6}\.(?:SH|SZ|BJ)", code):
            continue
        digits, board = code.split(".")
        if not is_a_share(board, digits):
            continue
        reason = str(disclosure.get("EXPLANATION") or "")
        span = _span(reason)
        events[code].append((disclosure, span, reason))

    sides: defaultdict[tuple[str, str], tuple[Counter[tuple], Counter[tuple]]] = defaultdict(lambda: (Counter(), Counter()))
    for side, records in enumerate((buys, sells)):
        for row in records:
            key = (str(row.get("SECUCODE")), str(row.get("TRADE_ID")))
            sides[key][side][_seat_identity(row)] += 1

    result = []
    for code, disclosures in events.items():
        disclosure, span, reason = max(disclosures, key=lambda entry: (
            entry[1] == 1, _num(entry[0].get("BILLBOARD_DEAL_AMT")) or 0, str(entry[0].get("TRADE_ID")),
        ))
        buy_seats, sell_seats = sides[(code, str(disclosure.get("TRADE_ID")))]
        seats: list[dict] = []
        by_investor = False
        for identity in buy_seats | sell_seats:
            seat_code, label, buy, sell, net = identity
            label = str(label or "")
            if label in INVESTOR_ROWS:
                by_investor = True
                continue
            # 对手侧缺值只有在东方财富提供的 NET 验证等式成立时才按 0 处理。
            buy, sell, net = _num(buy), _num(sell), _num(net)
            if net is not None and (buy is not None or sell is not None) and math.isclose((buy or 0) - (sell or 0), net, rel_tol=0, abs_tol=0.02):
                buy, sell = buy or 0, sell or 0
            kind, name = classify(seat_code, label)
            # 同一家、金额也一样的行在买榜出现 b 次、卖榜出现 s 次：两边都有的算 min(b, s) 家，多出来的只在多的那一边
            in_buy, in_sell = buy_seats[identity], sell_seats[identity]
            where = ["both"] * min(in_buy, in_sell) + ["buy" if in_buy > in_sell else "sell"] * abs(in_buy - in_sell)
            seats.extend({"name": name, "seat": label, "code": str(seat_code or ""), "kind": kind, "side": side,
                          "buy": buy, "sell": sell, "net": net} for side in where)
        shanghai = code.endswith(".SH")
        if shanghai:
            seats = _merge_shanghai(seats)
        complete = not by_investor and _reconciled(disclosure, seats)
        state = "by_investor" if by_investor else "ok" if complete else "incomplete" if seats else "none"
        groups = {group: _group([{key: value for key, value in seat.items() if key != "kind"} for seat in seats if seat["kind"] == group], complete)
                  for group in GROUPS}
        if shanghai:
            for group in groups.values():
                _hide_undisclosed(group["seats"])
        result.append({
            "symbol": code.split(".")[0], "board": code.split(".")[1],
            "name": str(disclosure.get("SECURITY_NAME_ABBR") or ""), "pct": _num(disclosure.get("CHANGE_RATE")),
            "span": span, "reason": reason, "amount": _num(disclosure.get("ACCUM_AMOUNT")),
            "total": _amounts(*(_num(disclosure.get("BILLBOARD_" + key + "_AMT")) for key in ("BUY", "SELL", "NET"))),
            **groups, "seat_complete": complete, "seat_state": state, "_raw": disclosure.get("_raw"),
        })
    return sorted(result, key=lambda row: -(row["total"]["net"] or 0))


def review_dragon(day: str | None = None) -> dict:
    day = date.fromisoformat(day).isoformat() if day is not None else review_day(None)
    now = datetime.now(TZ_SH)
    if day > now.date().isoformat() or (day == now.date().isoformat() and now.hour < 15):
        raise DataNotAvailable("该交易日龙虎榜收盘披露尚未取得")
    waiting = dragon_waiting(day, now)
    try:
        total = _report("total", day)
    except (RequestException, RuntimeError, ValueError) as error:
        note_source("em_datacenter", "dragon", "broken", str(error))
        return _from_exchanges(day, error, waiting)
    if not total:
        note_source("em_datacenter", "dragon", "not_available", "东财这一天还没有龙虎榜")
        return _from_exchanges(day, None, waiting)
    note_source("em_datacenter", "dragon", "ok")
    buys, sells, missing = _seat_tables(day)
    rows = combine_dragon(total, buys, sells)
    if not rows:
        raise DataNotAvailable("该日暂未取得可核验的 A 股龙虎榜")
    later = dragon_gaps(day, rows, now)
    # 缺的只有「还没公布」(席位表都取到了)、又还没到 18:30:到点就齐,不是源站坏了
    return {"date": day, "rows": rows, "gaps": ([missing] if missing else []) + later, **({"seats_missing": True} if missing else {}),
            **({"not_yet": True} if later and not missing and waiting else {})}


def exchange_rows(disclosures: list[dict]) -> list[dict]:
    """交易所原文（一只股票每个上榜原因一条）→ 和东财同样的行，每只选一个披露事件（单日榜优先、成交额大的优先、
    同样时取交易所先列的）。只有名单、原因和成交额；席位、买卖额、涨跌幅是缺的（None），不拿东财补。"""
    events: defaultdict[tuple[str, str], list[dict]] = defaultdict(list)
    for item in disclosures:
        if re.fullmatch(r"\d{6}", item["symbol"]) and is_a_share(item["board"], item["symbol"]):
            events[(item["board"], item["symbol"])].append(item)
    rows = []
    for (board, symbol), items in events.items():
        best = max(enumerate(items), key=lambda entry: (_span(entry[1]["reason"]) == 1, entry[1]["amount"] or 0, -entry[0]))[1]
        rows.append({
            "symbol": symbol, "board": board, "name": best["name"], "pct": None,
            "span": _span(best["reason"]), "reason": best["reason"], "amount": best["amount"],
            "total": _amounts(None, None, None), **_empty_groups(),
            "seat_complete": False, "seat_state": "none", "_raw": best["_raw"],
        })
    return sorted(rows, key=lambda row: -(row["amount"] or 0))


def _from_exchanges(day: str, em_error: Exception | None, waiting: bool = False) -> dict:
    """东财没取到：用交易所原文顶上。交易所也没有 → 和原来一样算「还没取得」；东财出错、交易所也没取到 → 报错。
    waiting：这一天还没到 18:30。东财只是还没有（没出错）、交易所也只差还没公布的那一边时，缺的都是还没公布（标 not_yet）。"""
    backup = exchange.dragon_tiger_backup(day)
    rows = exchange_rows(backup["rows"])
    if not rows:
        if em_error is None and not any("没取到" in gap for gap in backup["gaps"]):
            raise DataNotAvailable("该日龙虎榜尚未取得")
        raise RuntimeError("东财龙虎榜没取到，交易所公开信息也没取到") from em_error
    gaps = [f"{day} 东财龙虎榜没取到，用的深交所、上交所交易公开信息：只有上榜名单、原因和成交额，席位明细、买卖额和涨跌幅缺",
            *backup["gaps"], "交易所公开信息不含北交所"]
    # 给页面「用了候补」的那一句（信封 extra.fallback_notes，和涨停池等候补同一处写明）
    why = f"东财没取到：{str(em_error)[:150]}" if em_error is not None else "东财还没有这一天的"
    note = f"{day} 龙虎榜：{why}，用的深交所、上交所交易公开信息（只有上榜名单、原因和成交额，不含北交所）"
    pending = waiting and em_error is None and all(gap.endswith(exchange.NOT_PUBLISHED) for gap in backup["gaps"])
    return {"date": day, "rows": rows, "gaps": gaps, "via": "exchange", "fallback_note": note, **({"not_yet": True} if pending else {})}


def dragon_waiting(day: str, now: datetime) -> bool:
    """这一天的榜还没到出全的时刻（当天 18:30 之前）：这时缺的那部分多半是还没公布，过了就是真缺。"""
    return now < datetime.combine(date.fromisoformat(day), _SETTLE, tzinfo=TZ_SH)


def dragon_gaps(day: str, rows: list[dict], now: datetime) -> list[str]:
    """这张榜还缺什么：沪市或深市一只都没有 = 那个交易所还没公布（每个交易日两市都有上榜，只有半张榜就不能当全天的）；
    北交所上榜少，没有不算缺。席位明细和汇总对不上（seat_state = incomplete / none）：当天出全之前多半是明细还没补齐，算缺口；
    出全之后不再算缺口（不然这一天永远进不了复盘数据仓），那几行仍标着对不上、各类合计不算它们，页面写明有几只。
    按投资者类别披露的（by_investor）本来就没有营业部席位，什么时候都不算缺。"""
    boards = {row["board"] for row in rows}
    gaps = [f"{name}龙虎榜还没公布" for board, name in _EXCHANGES if board not in boards]
    if dragon_waiting(day, now) and any(not row["seat_complete"] and row.get("seat_state") != "by_investor" for row in rows):
        gaps.append("部分股票的买卖席位明细还没公布全")
    return gaps


def review_dragon_map(result: dict, ctx: dict) -> dict:
    day = result["date"]
    via = result.get("via")
    evidence = [
        ev(ctx, f"dragon_{group}_net", row[group]["net"], "元", day, as_of=day,
           record_key=f'{row["board"]}:{row["symbol"]}', note=row["reason"], raw_ref=row["_raw"] if group == "total" else None)
        for row in result["rows"] for group in ("total", "hot", "institution") if row[group]["net"] is not None
    ]
    # 个股成交额：东财取自 ACCUM_AMOUNT，候补取自交易所原文（两者逐只核对一致）；用了候补时证据记交易所
    evidence += [
        ev(ctx, "dragon_amount", row["amount"], "元", day, as_of=day, record_key=f'{row["board"]}:{row["symbol"]}', note=row["reason"],
           raw_ref=row["_raw"], source=({"SZ": "szse", "SH": "sse"}[row["board"]] if via else None))
        for row in result["rows"] if row.get("amount") is not None
    ]
    rows = [{key: value for key, value in row.items() if key != "_raw"} for row in result["rows"]]
    extra = {"date": day, "rows": rows, "gaps": result["gaps"], "seat_labels_version": LABELS_VERSION, "seat_catalog": catalog()}
    if result.get("not_yet") and result["gaps"]:
        extra["not_yet_published"] = True   # 缺的都是 18:30 前还没公布的:来源健康不算故障(到点就齐)
    if result.get("seats_missing"):
        extra["seats_missing"] = True   # 席位表没取全:这一天只有总榜,编排器过一会儿重取
    if via:
        extra["via"] = via
        extra["fallback_notes"] = [result["fallback_note"]]
    return out(evidence, extra=extra,
               missing=[{"field": "dragon_seats", "period": day, "reason": gap} for gap in result["gaps"]],
               status="partial" if result["gaps"] else None)
