"""Bounded public market inventory; quote freshness comes from Tencent timestamps."""
import re
import math
from datetime import datetime
from sources.sina import _sina_hq_multi
from sources.sina import _sina_list, _SINA_JSON, _SINA_HDR
from sources._http import http_get
from sources.mappers import ev, out, extracted
from sources.tencent import tencent_quotes


def quotes_batch(codes):
    if not isinstance(codes, list) or not 1 <= len(codes) <= 200 or any(not isinstance(c, str) or not re.fullmatch(r'(?:sh|sz|bj)\d{6}', c) for c in codes):
        raise ValueError('Expected 1..200 prefixed stock codes')
    return tencent_quotes(codes)


AUCTION_FIELDS = (('bid1_vol', 'auction_match_volume'), ('bid2_vol', 'auction_unmatched_buy'), ('ask2_vol', 'auction_unmatched_sell'))


def quotes_map(result, ctx):
    """全市场扫描只留它用得上的字段。行情时间落在 09:15–09:29 的票另带集合竞价的三个量(手):
    虚拟匹配量(买一量)、没匹配上的买量(买二量)、没匹配上的卖量(卖二量)—— 腾讯五档在竞价时段的摆法,其余时段不带。"""
    from sources.mappers_cn import tencent_quotes_map
    mapped = tencent_quotes_map(result, ctx)
    keep = {'price', 'last_close', 'open', 'high', 'low', 'change_pct', 'turnover_amount', 'limit_up_price', 'limit_down_price', 'float_market_cap', 'quote_time'}
    mapped['evidence'] = [e for e in mapped.get('evidence', []) if e['field'] in keep]
    mapped['missing'] = [e for e in mapped.get('missing', []) if e['field'] in keep]
    by_key = {}
    for e in mapped['evidence']:
        if e['field'] == 'quote_time':
            by_key[e.get('record_key')] = e
    for code, q in result.items():
        stamp = str((q or {}).get('quote_time') or '')
        anchor = by_key.get(str(code))
        if not anchor:
            continue
        vol = (q or {}).get('volume_lot')
        if isinstance(vol, (int, float)) and math.isfinite(vol) and vol >= 0:   # 成交量(手):上层用成交额 ÷ 成交量算分时均价
            mapped['evidence'].append({**anchor, 'id': f"{anchor['id']}:turnover_volume", 'field': 'turnover_volume', 'value': vol, 'unit': '手'})
        if not re.fullmatch(r'\d{14}', stamp) or not '091500' <= stamp[8:] < '093000':
            continue
        for src, field in AUCTION_FIELDS:
            v = q.get(src)
            if isinstance(v, (int, float)) and math.isfinite(v) and v >= 0:
                mapped['evidence'].append({**anchor, 'id': f"{anchor['id']}:{field}", 'field': field, 'value': v, 'unit': '手'})
    return mapped


#: 名单节点 → (认的代码号段, 总数下限, 总数上限)。hs_a = 沪深京 A 股;另两个是场内基金(ETF、LOF),只给本机标的名单用
_NODES = {
    'hs_a': (r'(?:sh60\d{4}|sh68\d{4}|sz00\d{4}|sz30\d{4}|bj\d{6})', 1000, 10000),
    'etf_hq_fund': (r'(?:sh5\d{5}|sz1[568]\d{4})', 300, 6000),
    'lof_hq_fund': (r'(?:sh5\d{5}|sz1[568]\d{4})', 50, 3000),
}


def universe_page(page=1, node='hs_a'):
    page = int(page)
    if not 1 <= page <= 100:
        raise ValueError('page must be 1..100')
    if node not in _NODES:
        raise ValueError('node must be one of ' + ' / '.join(_NODES))
    pattern, low, high = _NODES[node]
    total = None
    if page == 1:
        text = http_get(_SINA_JSON + 'Market_Center.getHQNodeStockCount', params={'node': node}, headers=_SINA_HDR, timeout=10, ext='json').text
        total = int(text.strip().strip('"'))
        if not low <= total <= high:
            raise ValueError('Unexpected market inventory count')
    rows = _sina_list('Market_Center.getHQNodeData', {'page': page, 'num': 100, 'sort': 'symbol', 'asc': 1, 'node': node, 'symbol': '', '_s_r_a': 'page'})
    stocks = []
    for row in rows:
        symbol = str(row.get('symbol', ''))
        if re.fullmatch(pattern, symbol):
            item: dict[str, str | float] = {'symbol': symbol, 'name': str(row.get('name', ''))}
            if node != 'hs_a':
                # 场内基金不进全市场扫描、没有逐轮报价,顺手带上名单接口里的当日成交额(元),只用来给联想排先后
                try:
                    amount = float(row.get('amount') or 0)
                except (TypeError, ValueError):
                    amount = 0.0
                item['amount'] = amount if math.isfinite(amount) and amount > 0 else 0.0
            stocks.append(item)
    return {'page': page, 'total': total, 'stocks': stocks, 'source_rows': len(rows)}


def universe_map(result, ctx):
    ref = extracted(ctx, result)
    return out([ev({**ctx, 'symbol': 'MARKET', 'market': 'CN'}, 'inventory_page_count', len(result['stocks']), '只', ctx.get('as_of') or '', raw_ref=ref)], extra={'result': result})


def quote_backup(codes):
    if not isinstance(codes, list) or not 1 <= len(codes) <= 100 or any(not isinstance(c, str) or not re.fullmatch(r'(?:sh|sz|bj)\d{6}', c) for c in codes):
        raise ValueError('Expected 1..100 prefixed stock codes')
    raw = _sina_hq_multi(codes)
    return {'rows': {code: raw.get(code, []) for code in codes}, 'raw': raw.get('_raw')}


def quote_backup_map(result, ctx):
    evidence = []
    for code, values in result['rows'].items():
        if len(values) < 32:
            continue
        try:
            stamp = datetime.strptime(values[30] + ' ' + values[31], '%Y-%m-%d %H:%M:%S')
        except ValueError:
            continue
        period = stamp.date().isoformat()
        rctx = {**ctx, 'market': 'CN'}
        for field, index, unit in [('price', 3, '元'), ('last_close', 2, '元'), ('open', 1, '元'), ('high', 4, '元'), ('low', 5, '元'), ('turnover_amount', 9, '万元')]:
            try:
                value = float(values[index])
            except (ValueError, TypeError):
                continue
            if not math.isfinite(value):
                continue
            if field == 'turnover_amount':
                value /= 10000
            evidence.append(ev(rctx, field, value, unit, period, record_key=code, raw_ref=result['raw']))
        evidence.append(ev(rctx, 'quote_time', stamp.strftime('%Y%m%d%H%M%S'), 'text', period, record_key=code, raw_ref=result['raw']))
    return out(evidence, status='partial' if evidence else 'failed', degraded='新浪备源；涨跌停价缺失，不参与封板判断')
