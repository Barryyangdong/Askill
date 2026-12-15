import json
from backtest.detail import simulation_rows


def test_recorded_fills_closed_pairs_and_residuals(tmp_path):
    root = tmp_path / "artifacts"
    root.mkdir()
    fill = dict(timestamp="2026-02-04", symbol="A", action="reduce", execution_price=20,
                signed_quantity=-100, fee=2.25, reason="signal", notional=2000)
    (root / "fills.jsonl").write_text(json.dumps(fill) + "\n")
    (root / "positions.csv").write_text("timestamp,A\n2026-02-04,0.2\n")
    (root / "trades.csv").write_text("timestamp,code,side,price,qty,commission,pnl,reason\n"
                                      "2026-02-03,A,buy,18,100,0,0,signal\n"
                                      "2026-02-04,A,sell,20,100,5.5,200,signal\n")
    out = simulation_rows(tmp_path, {"unsettled_positions": {"A": "blocked"}})
    assert out["fills"][0]["qty"] == -100
    assert out["closed"][0]["fee"] == 5.5 and out["closed"][0]["gross"] == 200
    assert out["positions"][0]["weight"] == 0.2
