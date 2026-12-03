"""人物资料加工的抽查与说明：随机抽 A/B 级成交做原图与日线对照，汇总被拒原因，写 report.md。

  python -I scripts/mentor_data_report.py --mentor <id> --stage sample   # 抽 5 条，裁单行图到 sample-crops/，写 sample-check.json
  （人工看裁图，把每条的 image_check 填成 match / mismatch 并写 note）
  python -I scripts/mentor_data_report.py --mentor <id> --stage report   # 写 report.md

先跑完 posts / images / trades。纯程序，不调模型；抽查的看图结论来自人工填写的 sample-check.json。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import random
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fetch_daily_bars_tencent import bars_for  # noqa: E402
from mentor_data_common import DATA, mentor, read_json, read_jsonl, write_json  # noqa: E402

OCR_BIN = DATA / "bin" / "mentor_ocr"


def sample(m, n: int = 5) -> list[dict]:
    rows = [r for r in read_jsonl(m.out / "trades.jsonl") if r["source"] == "deal-image" and r["verify"] in ("A", "B")]
    rnd = random.Random(f"{m.id}-sample-v1")
    picks = rnd.sample(rows, min(n, len(rows)))
    images = {i["sha"]: i for i in read_jsonl(m.out / "images.jsonl")}
    old = {}
    if (m.out / "sample-check.json").exists():
        old = {x["row"]: x for x in read_json(m.out / "sample-check.json")}
    out = []
    crop_dir = m.out / "sample-crops"
    crop_dir.mkdir(exist_ok=True)
    for r in picks:
        row = r["checks"]["row"]
        sha, _, idx = row.partition("#")
        img = images.get(sha) or {}
        f = img.get("file")
        path = Path(f) if f and Path(f).is_absolute() else m.raw / (f or "")
        crop = crop_dir / f"{sha[:16]}-{idx}.png"
        box = _box_of(m, row)
        if box and OCR_BIN.exists() and not crop.exists():
            x, y, w, h = box
            pad = h * 0.8 + 0.01
            subprocess.run([str(OCR_BIN), "crop", str(path), str(crop), "0", str(max(0, y - pad)), "1", str(min(1 - max(0, y - pad), h + 2 * pad)), "2"],
                           capture_output=True)
        bar, why = bars_for(r["code"], r["date"]) if r.get("code") and r.get("date") else (None, "缺代码或日期")
        prev = old.get(row, {})
        out.append({"row": row, "verify": r["verify"], "date": r["date"], "code": r["code"], "name_on_image": r["name_on_image"], "side": r["side"],
                    "price": r["price"], "qty": r["qty"], "amount": r["amount"], "template": r["checks"]["template"],
                    "bar_ohlc": bar, "bar_note": why or None, "price_in_bar": bool(bar and bar[2] - 0.01 <= r["price"] <= bar[1] + 0.01),
                    "image": str(path), "crop": str(crop) if crop.exists() else None,
                    "image_check": prev.get("image_check"), "note": prev.get("note")})
    write_json(m.out / "sample-check.json", out)
    return out


def _box_of(m, row: str):
    for c in read_jsonl(m.out / "c-review-queue.jsonl"):
        if c["key"] == row:
            return None
    # 交割行没有存框：重新解析该图取同序号行的框
    from mentor_data_trades import parse_trade_image
    sha, _, idx = row.partition("#")
    tpl, recs = parse_trade_image({"sha": sha})
    try:
        return recs[int(idx)].get("_box")
    except (IndexError, ValueError, TypeError):
        return None


def c_reasons(trades: list[dict]) -> Counter:
    c = Counter()
    for r in trades:
        if r["source"] != "deal-image" or r["verify"] != "C":
            continue
        ck = r["checks"]
        why = []
        if any(n.startswith("缺字段") for n in ck.get("notes", [])):
            why.append(next(n for n in ck["notes"] if n.startswith("缺字段")))
        for k, label in (("name_code", "名称/代码对不上"), ("trading_day", "非交易日"), ("price_in_range", "价格不在当日高低价内"), ("amount_match", "价×量≠金额")):
            if (ck.get(k) or {}).get("ok") is False:
                why.append(label)
        if (ck.get("price_in_range") or {}).get("ok") is None and not any("price" in w for w in why):
            why.append("取不到当日行情：" + str((ck.get("price_in_range") or {}).get("reason") or ""))
        if (ck.get("amount_match") or {}).get("ok") is None and (ck.get("amount_match") or {}).get("reason") == "金额未识别":
            why.append("有金额列但没读出")
        c["；".join(why) or "其他（缺两项旁证）"] += 1
    return c


def fmt_counter(c: dict | Counter, top: int = 8) -> str:
    items = sorted(c.items(), key=lambda kv: -kv[1])[:top]
    return "；".join(f"{k} {v}" for k, v in items) if items else "无"


def report(m, extra_notes: list[str]) -> str:
    st = read_json(m.out / "report-stats.json")
    cov = read_json(m.out / "coverage.json")
    ps = read_json(m.out / "posts-stats.json")
    trades = list(read_jsonl(m.out / "trades.jsonl"))
    positions = list(read_jsonl(m.out / "positions.jsonl"))
    images = list(read_jsonl(m.out / "images.jsonl"))
    samples = read_json(m.out / "sample-check.json") if (m.out / "sample-check.json").exists() else []
    real = [t for t in trades if t["source"] == "deal-image"]
    inf = [t for t in trades if t["source"] != "deal-image"]
    rg = Counter(t["verify"] for t in real)
    ig = Counter(t["verify"] for t in inf)
    pos_src = Counter(f"{p['source']}/{p['confidence']}" for p in positions)
    xc = st["cross_check"]["stats"]
    agree = xc.get("matched", 0) + xc.get("matched_side_qty_differs", 0)
    judged = agree + xc.get("conflict", 0)
    order_ev = Counter()
    for t in real:
        if t["checks"].get("date_evidence"):
            order_ev["独立日期证据（A）"] += 1
        elif "日期按发帖日推定" in t["checks"].get("notes", []):
            order_ev["日期按发帖日推定（B）"] += 1
    dated = Counter((t["checks"].get("name_code") or {}).get("relation") for t in real if t["verify"] in ("A", "B"))
    by_origin = Counter(i.get("origin") for i in images)
    cls = Counter(i.get("class") for i in images if i.get("ocr"))
    dates = sorted({t["date"] for t in real if t.get("date")})
    lines = [
        f"# {m.name or m.id}（{m.id}，UID {m.uid}）资料加工说明",
        "",
        f"生成：{dt.date.today().isoformat()}。全部离线完成（日线只取自腾讯行情，串行、间隔 ≥1 秒；没有访问淘股吧，没有连接 baostock）。"
        "口径、定级规则与涅盘重升试点相同，见 tgb-1116585/report.md；本页只写这位人物的结果。本目录只在本机，不进仓库，也不进任何 AI 数据包。",
        "",
        "## 三张表",
        "| 表 | 行数 | 说明 |",
        "|---|---|---|",
        f"| posts.jsonl 发言 | {ps.get('full', 0) + ps.get('index_summary_only', 0)} | 完整正文 {ps.get('full')} 条（{fmt_counter({k: v for k, v in (ps.get('by_source') or {}).items() if k != 'index-summary-only'})}），只有索引摘要 {ps.get('index_summary_only')} 条。官方回帖索引 {ps.get('index_total')} 条，其中 {ps.get('index_ids_with_full_text')} 条有完整正文 |",
        f"| positions.jsonl 持仓快照 | {len(positions)} | {fmt_counter(pos_src)}。另有 {st['positions_rejected']} 行没过核对，在 positions_rejected.jsonl |",
        f"| trades.jsonl 成交 | {len(trades)} | 交割 / 委托图片 {len(real)} 行（A {rg.get('A', 0)}、B {rg.get('B', 0)}、C {rg.get('C', 0)}）；持仓差分推算 {len(inf)} 行（B {ig.get('B', 0)}、C {ig.get('C', 0)}），价格一律 null |",
        "",
        f"orders_excluded.jsonl 记录没进成交表的行：{fmt_counter(st.get('excluded') or {})}。",
        "",
        "## 图片",
        f"- 去重后 {len(images)} 张（{fmt_counter(by_origin)}；supplement 是 Codex 各轮补采里按 UID 能确认归属本人的）。OCR {sum(1 for i in images if i.get('ocr'))} 张。",
        f"- 程序分类：{fmt_counter(cls, 10)}。与 Codex 分类不一致的 {sum(1 for _ in read_jsonl(m.out / 'image-disagreements.jsonl'))} 张，明细在 image-disagreements.jsonl。",
        "",
        "## 核对",
        f"- 交割行日期跨度：{dates[0] if dates else '—'} 至 {dates[-1] if dates else '—'}，共 {len(dates)} 个交易日有图片成交。",
        f"- A/B 级成交的名称核对：{fmt_counter(dated)}（dated = 当天就叫这个名字；undated = 只知道该代码用过这个名字；code_only = 图上只有代码）。",
    ]
    if order_ev:
        lines.append(f"- 委托页（图内无日期）定级：{fmt_counter(order_ev)}。")
    lines.append(f"- 持仓推算与真实交割对照（同代码同日）：方向一致 {agree} 笔（其中数量不同 {xc.get('matched_side_qty_differs', 0)}），方向矛盾 {xc.get('conflict', 0)} 笔"
                 + (f"，一致率 {agree}/{judged}" if judged else "，没有可对照的日子（推算或交割有一边为空）")
                 + f"；只有推算的 {xc.get('only_inferred', 0)} 笔，只有真实交割的 {xc.get('only_real_total', 0)} 笔。")
    unnamed = sum(1 for t in inf if str((t.get("checks") or {}).get("account") or "").startswith("未识别账户"))
    if unnamed:
        lines.append(f"- 推算成交里 {unnamed} 行来自认不出券商账户的截图：按同一条线相邻交易日相减，可能混入不同账户，一律最高 C。")
    if samples:
        ok = sum(1 for s in samples if s.get("image_check") == "match")
        lines.append(f"- 随机抽 {len(samples)} 条 A/B 级成交对照原图与当日日线：原图读数一致 {ok}/{len(samples)}，成交价落在当日高低价内 {sum(1 for s in samples if s['price_in_bar'])}/{len(samples)}。")
        for s in samples:
            lines.append(f"  - {s['date']} {s['code']} {s['name_on_image']} {s['side']} {s['price']}×{s['qty']}（{s['verify']}，{s['template']}）：日线 {s['bar_ohlc']}；看图 {s.get('image_check') or '未看'}{('，' + s['note']) if s.get('note') else ''}")
    else:
        lines.append("- 没有 A/B 级交割行可抽查。")
    lines += [
        "",
        "## 被拒与降级原因",
        f"- C 级交割行：{fmt_counter(c_reasons(trades))}。",
        f"- 持仓被拒：{fmt_counter(st.get('positions_rejected_reasons') or {})}。",
        "",
        "## 缺口（只列不补，见 coverage.json 的 gaps）",
        f"- 只有索引摘要的回复 {len(cov['gaps']['posts_index_summary_only'])} 条；C 级交割行 {len(cov['gaps']['trades_c_level'])} 行；本人回复过的比赛帖 {len(cov['gaps']['contest_threads_replied'])} 个。",
    ]
    if cov["gaps"].get("official_holdings_missing"):
        lines.append(f"- 官方比赛持仓页缺失：{', '.join('seq' + g['seq'] for g in cov['gaps']['official_holdings_missing'])}。")
    lines += [f"- {n}" for n in extra_notes]
    return "\n".join(lines) + "\n"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mentor", required=True)
    ap.add_argument("--raw")
    ap.add_argument("--stage", choices=["sample", "report"], required=True)
    ap.add_argument("--note", action="append", default=[], help="写进 report 的补充说明，可给多次")
    a = ap.parse_args()
    m = mentor(a.mentor, a.raw)
    if a.stage == "sample":
        for s in sample(m):
            print(json.dumps({k: s[k] for k in ("row", "verify", "date", "code", "name_on_image", "side", "price", "qty", "amount", "bar_ohlc", "crop")}, ensure_ascii=False))
    else:
        notes = a.note
        nf = m.out / "report-notes.json"
        if nf.exists():
            notes = read_json(nf) + notes
        (m.out / "report.md").write_text(report(m, notes), "utf-8")
        print("写入", m.out / "report.md")


if __name__ == "__main__":
    main()
