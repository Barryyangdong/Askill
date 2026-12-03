import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from sources import market_scan as ms  # noqa: E402
from sources import tx_boards as t  # noqa: E402


def _board(i, kind='BK-GN'):
    return {'code': f'pt02GN{i:04d}', 'name': f'题材{i}', 'zdf': '1.50', 'speed': '0.1', 'turnover': '1000', 'ltsz': '10.5', 'zsz': '12',
            'zljlr': '-200.5', 'zllr': '300', 'zllc': '500.5', 'zgb': '3/7', 'stock_type': kind,
            'lzg': {'code': 'sz000001', 'name': '甲', 'zdf': '9.98'}}


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch):
    monkeypatch.setattr(t.time, 'sleep', lambda *_: None)
    monkeypatch.setattr(t, 'extracted', lambda ctx, obj, ext='json': 'raw/extracted_x.json')
    monkeypatch.setattr(t, 'ev', lambda ctx, field, value, unit, period, **kw: {'field': field, 'value': value, 'unit': unit, 'period': period, **kw})


def test_rank_pages_until_total_and_parses_units(monkeypatch):
    calls = []

    def fake(url, params):
        calls.append((params['board_type'], params['offset']))
        n = {'hy': 2, 'hy2': 3, 'gn': 250}[params['board_type']]
        rows = [_board(i) for i in range(params['offset'], min(n, params['offset'] + 200))]
        return {'code': 0, 'data': {'total': n, 'rank_list': rows}}
    monkeypatch.setattr(t, '_json', fake)
    monkeypatch.setattr(t, '_source_time', lambda code: '20261203150006')
    r = t.board_rank('gn')
    assert calls == [('gn', 0), ('gn', 200)] and r['got'] == {'gn': 250} and r['totals'] == {'gn': 250}
    b = r['boards'][0]
    assert b['kind'] == 'concept' and b['main_net_wan'] == -200.5 and b['up'] == 3 and b['members'] == 7 and b['leader']['symbol'] == 'sz000001'
    m = t.board_rank_map(r, {'as_of': '2026-12-03'})
    assert 'status' not in m and m['evidence'][0]['period'] == '2026-12-03' and m['extra']['result'] is r
    with pytest.raises(ValueError):
        t.board_rank('dy')


def test_rank_short_page_is_partial_and_missing_time_is_reported(monkeypatch):
    monkeypatch.setattr(t, '_json', lambda url, params: {'code': 0, 'data': {'total': 500, 'rank_list': [_board(i) for i in range(3)] if params['offset'] == 0 else []}})
    monkeypatch.setattr(t, '_source_time', lambda code: '')
    m = t.board_rank_map(t.board_rank('gn'), {'as_of': '2026-12-03'})
    assert m['status'] == 'partial' and {x['field'] for x in m['missing']} == {'board_count', 'source_time'}
    monkeypatch.setattr(t, '_json', lambda url, params: {'code': 0, 'data': {'total': 0, 'rank_list': []}})
    with pytest.raises(ValueError):
        t.board_rank('hy')
    monkeypatch.setattr(t, '_json', lambda url, params: {'code': -1, 'msg': 'busy'})
    with pytest.raises(ValueError):
        t.board_rank('hy')


def test_members_keep_only_a_shares_and_isolate_one_failed_board(monkeypatch):
    def fake(url, params):
        if params['board_code'] == 'pt02GN0002':
            raise RuntimeError('boom')
        return {'code': 0, 'data': {'total': 3, 'rank_list': [
            {'code': 'sh600000', 'name': 'A', 'zxj': '10', 'zdf': '1', 'ltsz': '5', 'zsz': '6', 'turnover': '7'},
            {'code': 'sh600000', 'name': 'A重复'}, {'code': 'hk00700', 'name': '港股'}, {'code': 'bj920001', 'name': 'C', 'zxj': ''}]}}
    monkeypatch.setattr(t, '_json', fake)
    r = t.board_members(['pt02GN0001', 'pt02GN0002'])
    assert [m['symbol'] for m in r['boards'][0]['members']] == ['sh600000', 'bj920001'] and r['boards'][0]['members'][1]['price'] is None
    assert 'boom' in r['boards'][1]['error']
    m = t.board_members_map(r, {'as_of': '2026-12-03'})
    assert m['status'] == 'partial' and len(m['evidence']) == 1 and len(m['missing']) == 2   # 少一只 + 一个板块失败
    for bad in ([], ['https://x'], ['pt02GN0001'] * 41, 'pt02GN0001'):
        with pytest.raises(ValueError):
            t.board_members(bad)
    with pytest.raises(ValueError):
        t.board_members(['pt02GN0002'])


def test_series_parses_minute_fund_kline_and_keeps_part_errors(monkeypatch):
    def fake(url, params):
        if url == t._MINUTE:
            return {'data': {'pt02GN0001': {'data': {'date': '20261203', 'data': ['0930 100.5 10', '0931 101 25', 'bad']}, 'qt': {'pt02GN0001': ['2', 'x', 'c', '101', '100']}}}}
        if url == t._FUND:
            return {'code': 0, 'data': {'todayFundTrend': {'minList': [
                {'time': '202612020930', 'MainNetInflow': '1'}, {'time': '202612030930', 'MainNetInflow': '-5', 'SuperNetInflow': '2', 'BigNetInflow': '-7'}]}}}
        raise RuntimeError('kline down')
    monkeypatch.setattr(t, '_json', fake)
    r = t.board_series(['pt02GN0001'])
    b = r['boards'][0]
    assert b['minute'] == {'date': '2026-12-03', 'prev_close': 100.0, 'points': [{'time': '09:30', 'price': 100.5, 'volume_cum': 10.0}, {'time': '09:31', 'price': 101.0, 'volume_cum': 25.0}]}
    assert b['fund'] == {'date': '2026-12-03', 'points': [{'time': '09:30', 'main_net_yuan': -5.0, 'super_net_yuan': 2.0, 'big_net_yuan': -7.0}]}
    assert 'kline' in b['errors'] and 'kline' not in b
    m = t.board_series_map(r, {})
    assert m['status'] == 'partial' and {e['field'] for e in m['evidence']} == {'minute_points', 'fund_points'}
    with pytest.raises(ValueError):
        t.board_series(['pt02GN0001'], ['ticks'])
    with pytest.raises(ValueError):
        t.board_series(['pt02GN0001'], ['kline'])   # 要的全没取到


def test_scan_quotes_carry_auction_volumes_only_during_call_auction(monkeypatch):
    def fake_map(result, ctx):
        return {'evidence': [{'id': f'ev-{c}-{f}', 'field': f, 'value': 1, 'unit': 'x', 'record_key': c} for c in result for f in ('price', 'quote_time', 'pe_ttm', 'float_market_cap', 'limit_down_price')], 'missing': []}
    import sources.mappers_cn as mc
    monkeypatch.setattr(mc, 'tencent_quotes_map', fake_map)
    result = {'sh600000': {'quote_time': '20261204092001', 'bid1_vol': 120.0, 'bid2_vol': 0.0, 'ask2_vol': 35.0},
              'sz000001': {'quote_time': '20261204093001', 'bid1_vol': 9.0, 'bid2_vol': 1.0, 'ask2_vol': 2.0}}
    evs = ms.quotes_map(result, {})['evidence']
    assert 'pe_ttm' not in {e['field'] for e in evs} and {'float_market_cap', 'limit_down_price'} <= {e['field'] for e in evs}
    auction = {(e['record_key'], e['field']): e for e in evs if e['field'].startswith('auction_')}
    assert set(auction) == {('sh600000', 'auction_match_volume'), ('sh600000', 'auction_unmatched_buy'), ('sh600000', 'auction_unmatched_sell')}
    assert auction[('sh600000', 'auction_unmatched_sell')]['value'] == 35.0 and auction[('sh600000', 'auction_match_volume')]['unit'] == '手'
    assert len({e['id'] for e in evs}) == len(evs)
