import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from sources import market_scan as m
import pytest


def test_inventory_filters_non_stocks_and_preserves_prefix(monkeypatch):
    monkeypatch.setattr(m, '_sina_list', lambda *a, **k: [
        {'symbol': 'sh600000', 'name': 'A'}, {'symbol': 'sz000001', 'name': 'B'},
        {'symbol': 'bj920001', 'name': 'C'}, {'symbol': 'sh510300', 'name': 'ETF'},
        {'symbol': 'sh900001', 'name': 'B股'}])
    result = m.universe_page(2)
    assert [r['symbol'] for r in result['stocks']] == ['sh600000', 'sz000001', 'bj920001']
    assert result['source_rows'] == 5
    assert result['total'] is None
    with pytest.raises(ValueError):
        m.universe_page(101)


def test_inventory_fund_nodes_keep_fund_codes_and_amount(monkeypatch):
    seen = {}
    def fake_list(method, params):
        seen.update(params)
        return [{'symbol': 'sh510300', 'name': '沪深300ETF', 'amount': 123456.0}, {'symbol': 'sz159915', 'name': '创业板ETF', 'amount': 'x'},
                {'symbol': 'sh600000', 'name': '股票'}, {'symbol': 'sz161725', 'name': '白酒LOF', 'amount': None}]
    monkeypatch.setattr(m, '_sina_list', fake_list)
    result = m.universe_page(3, 'etf_hq_fund')
    assert seen['node'] == 'etf_hq_fund'
    assert result['stocks'] == [{'symbol': 'sh510300', 'name': '沪深300ETF', 'amount': 123456.0},
                                {'symbol': 'sz159915', 'name': '创业板ETF', 'amount': 0.0},
                                {'symbol': 'sz161725', 'name': '白酒LOF', 'amount': 0.0}]
    with pytest.raises(ValueError):
        m.universe_page(1, 'hk')


def test_backup_requires_source_date_and_keeps_missing_limits(monkeypatch):
    monkeypatch.setattr(m, 'ev', lambda ctx, field, value, unit, period, **kw: {'field': field, 'value': value, 'unit': unit, 'period': period, **kw})
    values = ['0'] * 32
    values[1:6] = ['10', '9', '10.2', '10.5', '9.8']
    values[9] = '1000000'
    values[30:32] = ['2026-11-16', '10:00:00']
    result = m.quote_backup_map({'rows': {'sh600000': values}, 'raw': 'raw/test.txt'}, {})
    evs = {e['field']: e for e in result['evidence']}
    assert evs['quote_time']['value'] == '20261116100000'
    assert evs['turnover_amount']['value'] == 100
    assert 'limit_up_price' not in evs
    assert result['status'] == 'partial'
    values[30] = ''
    assert m.quote_backup_map({'rows': {'sh600000': values}, 'raw': None}, {})['status'] == 'failed'


def test_backup_rejects_arbitrary_destinations():
    with pytest.raises(ValueError):
        m.quote_backup(['https://example.com'])
