import sys
from datetime import datetime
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
    _clock(monkeypatch, '10:00')


def _clock(monkeypatch, hm, day='2026-12-31'):
    monkeypatch.setattr(t, '_now', lambda: datetime.fromisoformat(f'{day}T{hm}:00+08:00'))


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
        if url.endswith(t._MINUTE):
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


def test_minute_and_kline_fall_back_to_next_host_and_board_kline_keeps_all_bars(monkeypatch):
    seen = []

    def fake(url, params):
        seen.append(url)
        if url.startswith(t._IFZQ_HOSTS[0]):
            raise RuntimeError('501 被源站拦了')
        assert url == t._IFZQ_HOSTS[1] + t._KLINE and params['param'] == 'pt02GN0001,day,,,30,'   # 板块代码不带复权标记
        return {'data': {'pt02GN0001': {'day': [['2026-12-02', '10', '11', '12', '9', '100', {}, '2.0'], ['2026-12-03', '11', '12', '13', '10', '120', {}, '2.1']]}}}
    monkeypatch.setattr(t, '_json', fake)
    b = t.board_series(['pt02GN0001'], ['kline'], 30)['boards'][0]
    assert [x['date'] for x in b['kline']['bars']] == ['2026-12-02', '2026-12-03'] and b['kline']['bars'][-1]['close'] == 12.0
    assert seen == [t._IFZQ_HOSTS[0] + t._KLINE, t._IFZQ_HOSTS[1] + t._KLINE]

    monkeypatch.setattr(t, '_json', lambda url, params: (_ for _ in ()).throw(RuntimeError(url)))
    with pytest.raises(ValueError, match='ifzqgtimg'):   # 三个主机都不行：报最后一个的原因
        t.board_series(['pt02GN0001'], ['kline'])


def test_scan_quotes_carry_auction_volumes_only_during_call_auction(monkeypatch):
    def fake_map(result, ctx):
        return {'evidence': [{'id': f'ev-{c}-{f}', 'field': f, 'value': 1, 'unit': 'x', 'record_key': c} for c in result for f in ('price', 'quote_time', 'pe_ttm', 'float_market_cap', 'limit_down_price')], 'missing': []}
    import sources.mappers_cn as mc
    monkeypatch.setattr(mc, 'tencent_quotes_map', fake_map)
    result = {'sh600000': {'quote_time': '20261204092001', 'volume_lot': 0.0, 'bid1_vol': 120.0, 'bid2_vol': 0.0, 'ask2_vol': 35.0},
              'sz000001': {'quote_time': '20261204093001', 'bid1_vol': 9.0, 'bid2_vol': 1.0, 'ask2_vol': 2.0}}
    evs = ms.quotes_map(result, {})['evidence']
    assert 'pe_ttm' not in {e['field'] for e in evs} and {'float_market_cap', 'limit_down_price'} <= {e['field'] for e in evs}
    auction = {(e['record_key'], e['field']): e for e in evs if e['field'].startswith('auction_')}
    assert set(auction) == {('sh600000', 'auction_match_volume'), ('sh600000', 'auction_unmatched_buy'), ('sh600000', 'auction_unmatched_sell')}
    assert auction[('sh600000', 'auction_unmatched_sell')]['value'] == 35.0 and auction[('sh600000', 'auction_match_volume')]['unit'] == '手'
    assert [e['record_key'] for e in evs if e['field'] == 'turnover_volume'] == ['sh600000'], '没有成交量的票不带,不写成 0'
    assert len({e['id'] for e in evs}) == len(evs)


def test_series_accepts_stock_codes_and_keeps_amount(monkeypatch):
    monkeypatch.setattr(t, '_json', lambda url, params: {'data': {'sz000001': {'data': {'date': '20261203', 'data': ['0930 12.18 16552 20160336.00']}, 'qt': {'sz000001': ['51', 'x', 'c', '12.1', '12.11']}}}})
    b = t.board_series(['sz000001'], ['minute'])['boards'][0]
    assert b['minute']['points'] == [{'time': '09:30', 'price': 12.18, 'volume_cum': 16552.0, 'amount_cum': 20160336.0}] and b['minute']['prev_close'] == 12.11
    with pytest.raises(ValueError):
        t.board_series(['000001'], ['minute'])


def test_series_no_data_is_not_a_source_failure(monkeypatch):
    """代码不对、北交所没有分钟主力资金:源站回得好好的、只是没有 —— 原因以 DataNotAvailable 开头,上层不把腾讯记成坏了;接口回 code 不为 0 才是出错"""
    from sources._http import DataNotAvailable

    def fake(url, params):
        if url.endswith(t._MINUTE):
            return {'code': 0, 'data': {'bj920118': {'data': {'date': '20261216', 'data': ['0930 15.92 0', '1500 15.85 936']}, 'qt': {'bj920118': ['62', 'x', 'c', '15.85', '15.92']}}}}
        return {'code': 0, 'data': {'todayFundTrend': {'minList': []}}}
    monkeypatch.setattr(t, '_json', fake)
    b = t.board_series(['bj920118'], ['minute', 'fund'])['boards'][0]
    assert b['minute']['points'][-1] == {'time': '15:00', 'price': 15.85, 'volume_cum': 936.0}, '北交所腾讯分时不带成交额'
    assert b['errors'] == {'fund': 'DataNotAvailable: 北交所没有分钟主力净流入'}
    monkeypatch.setattr(t, '_json', lambda url, params: {'code': 0, 'data': {'sh123456': {'data': {'date': '', 'data': ['  0']}, 'qt': {}}}})
    with pytest.raises(DataNotAvailable, match='^分时是空的$'):
        t.board_series(['sh123456'], ['minute'])
    monkeypatch.setattr(t, '_json', lambda url, params: {'code': -1, 'msg': 'param error', 'data': {}})
    with pytest.raises(ValueError, match='code=-1'):
        t.board_series(['sh600519'], ['minute'])


def test_fund_not_out_before_the_open_is_not_yet_published(monkeypatch):
    """2026-12-31 09:26 的真实情形:分钟资金一个板块一个板块地补上,先有的先给。09:31 前缺的是还没发布、不算取不全;过了还空着就是真缺"""
    from sources._http import DataNotAvailable, NotYetPublished
    got = {'pt02GN0001'}

    def fake(url, params):
        rows = [{'time': '202612310925', 'MainNetInflow': '1200', 'SuperNetInflow': '700', 'BigNetInflow': '500'}] if params['code'] in got else []
        return {'code': 0, 'data': {'todayFundTrend': {'minList': rows}}}
    monkeypatch.setattr(t, '_json', fake)
    ask = lambda: t.board_series_map(t.board_series(['pt02GN0001', 'pt02GN0002'], ['fund']), {'source': 'tencent'})  # noqa: E731

    _clock(monkeypatch, '09:26')
    half = ask()
    assert (half['status'], half['extra']['not_yet_published'], half['missing'][0]['reason']) == ('partial', True, 'NotYetPublished: 09:30 开盘后才有今天的分钟主力净流入')
    _clock(monkeypatch, '09:31')
    late = ask()
    assert late['status'] == 'partial' and 'not_yet_published' not in late['extra'] and late['missing'][0]['reason'] == 'DataNotAvailable: 分钟主力净流入是空的'

    got.clear()   # 一个都还没有
    _clock(monkeypatch, '09:20')
    with pytest.raises(NotYetPublished, match='^09:30 开盘后才有今天的分钟主力净流入$'):
        ask()
    for hm, day in (('10:00', '2026-12-31'), ('09:20', '2027-01-02')):   # 盘中、周六:就是没有
        _clock(monkeypatch, hm, day)
        with pytest.raises(DataNotAvailable, match='^分钟主力净流入是空的$') as e:
            ask()
        assert not isinstance(e.value, NotYetPublished)


def test_series_waits_only_between_requests(monkeypatch):
    seq = []
    monkeypatch.setattr(t.time, 'sleep', lambda s: seq.append('sleep'))
    monkeypatch.setattr(t, '_minute', lambda c: seq.append(f'minute:{c}') or {'points': []})
    monkeypatch.setattr(t, '_fund', lambda c: seq.append(f'fund:{c}') or {'points': []})
    t.board_series(['sz000001'], ['minute', 'fund'])
    assert seq == ['minute:sz000001', 'sleep', 'fund:sz000001'], '最后一次请求之后不再等'
    seq.clear()
    t.board_series(['sz000001', 'sh600000'], ['minute'])
    assert seq == ['minute:sz000001', 'sleep', 'minute:sh600000']


def test_auction_open_takes_only_the_0925_match(monkeypatch):
    class R:
        def __init__(self, text): self.text = text
        def raise_for_status(self): pass
    bodies = {'sz000001': 'v_detail_data_sz000001=[0,"0/09:25:00/12.18/0.05/16552/20160336/B|1/09:30:00/12.17/-0.01/2155/2624117/S"];',
              'sh600000': 'v_detail_data_sh600000=[0,"0/09:30:03/10.00/0.00/5/5000/B"];', 'sz000002': 'v_detail_data_sz000002=[0,""];'}
    monkeypatch.setattr(t, 'http_get', lambda url, params=None, **kw: R(bodies[params['c']]))
    r = t.auction_open(['sz000001', 'sh600000', 'sz000002'])
    assert r['rows'] == [{'symbol': 'sz000001', 'time': '09:25:00', 'price': 12.18, 'volume_lot': 16552.0, 'amount_yuan': 20160336.0}]
    assert '不是 09:25' in r['errors']['sh600000'] and 'sz000002' in r['errors']
    m = t.auction_open_map(r, {'as_of': '2026-12-03'})
    assert m['status'] == 'partial' and m['evidence'][0]['value'] == 20160336.0 and len(m['missing']) == 2
    with pytest.raises(ValueError):
        t.auction_open(['sh600000'])
    with pytest.raises(ValueError):
        t.auction_open(['pt01801081'])
