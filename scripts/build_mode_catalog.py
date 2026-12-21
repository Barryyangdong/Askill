"""生成模式页的打法目录 orchestrator/src/finance/tactic_catalog/modeCatalog.json（逐笔记录、行情冷热、上证、内置模式长历史）。

    .venv/bin/python scripts/build_mode_catalog.py --data-root /path/to/数据根
    .venv/bin/python scripts/build_mode_catalog.py --data-root /path/to/数据根 --eval docs/handoff/worklog/modes-redo-catalog.md

只读 <数据根>/tactics/ 下的面板（区间就是面板已算好的全部交易日，不写死日期），不联网、不经模型。
列式面板旧了会在数据根里当场重建（和回测一样）。--eval 额外生成内置战法与模式的逐年评估表（Markdown）。
每个打法的 picks 拆成 desktop/src/verticals/finance/tactics/catalog/modeCatalog.<key>.json（前端的静态资源，按需取），
主文件只留索引和统计，后端目录和前端目录各写一份（逐字节相同）。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

OUT = ROOT / "orchestrator/src/finance/tactic_catalog/modeCatalog.json"
# 前端的静态资源：主文件的同值副本 + 每个打法的逐笔文件（后端用不到逐笔，只放前端）
WEB_DIR = ROOT / "desktop/src/verticals/finance/tactics/catalog"
GOLDEN = ROOT / "desktop/test/fixtures/modeEstimateGolden.json"
SPLIT_BYTES = 3 * 1024 * 1024

# 对拍夹具用的合成逐笔记录：12 个交易日、两个打法（A 原规则每天取前 3 只，B 取前 2 只）。
# 每笔末尾是三个筛选桶 [盘子大小, 位置, 换手]（FILTERS 各组第几项，-1 = 缺数据）。每一笔的用处写在后面。
GOLDEN_REGIMES = [2, 2, 0, 1, -1, 2, 3, 4, 2, 2, 1, 0]
GOLDEN_TOPS = {"A": 3, "B": 2}
GOLDEN_PICKS = {
    "A": [
        [0, 1, 1, [[-0.1, -1.0, 2.0], [1.0, -3.0, 4.0], [2.0, 0.0, 5.0]], 2, 5.0, 0, [1, 1, 2]],     # 第 2 天按原规则收盘卖 +5
        [0, 2, 1, [[-0.1, -2.0, -1.0], [-4.0, -8.0, -6.0], [-6.5, -7.5, -7.0]], 2, -7.0, 1, [2, 2, 3]],  # 第 1 天低点 -8：设 5% 止损按 -5 卖
        [0, 3, -1, [], -1, None, 2, [1, 1, 1]],                                                      # 开盘涨停买不进（也占名次）
        [0, 4, 1, [[0.0, -1.0, 1.0], [1.0, 0.0, 2.0], [2.0, 1.0, 3.0]], 2, 3.0, 9, [1, 1, 2]],       # 第 4 名：只有筛掉前面的票才轮到
        [2, 1, 3, [[0.0, -1.0, 1.0], [-9.0, -10.0, -10.0, 1], [-12.0, -14.0, -11.0], [-11.0, -12.0, -10.0]], 3, -11.0, 3, [3, -1, 1]],
        # ↑ 冰点档；第 1 天全天跌停卖不掉，止损顺延到第 2 天开盘 -12；位置缺数据
        [4, 1, 5, [[0.0, -1.0, 1.0], [1.0, 0.0, 2.0]], 1, 2.0, 5, [1, 1, 1]],                        # 信号日算不出行情档：不买
        [5, 1, 6, [[0.0, -1.0, 3.0], [3.0, 1.0, 6.0], [6.0, 2.0, 8.0], [-9.0, -9.5, -6.0, 2], [-6.0, -8.0, -7.0]], -1, None, 4, [2, 1, 2]],
        # ↑ 到最后还没按原规则卖；第 3 天开盘在跌停、只能按收盘卖
        [7, 1, 8, [[0.0, -2.0, 1.0], [-6.0, -6.5, -3.0], [-3.0, -4.0, 9.0], [9.0, 8.0, 10.0]], 3, 10.0, 0, [1, 2, 3]],
        # ↑ 高潮档；第 1 天开盘就跌破 5% 止损线：按开盘 -6 卖
    ],
    "B": [
        [0, 1, 1, [[0.0, -1.0, 1.0], [1.0, 0.0, 3.0]], 1, 3.0, 0, [1, 1, 2]],                        # 和 A 的第一笔同一只票
        [0, 2, 1, [[0.0, -3.0, -2.0], [-2.0, -5.0, -4.0], [-4.0, -4.5, -3.0], [-3.0, -3.0, 1.0]], 3, 1.0, 6, [3, 1, 2]],
        # ↑ 第 1 天低点正好 -5：止损 5% 触发
        [0, 3, 1, [[0.0, -1.0, -1.0], [-1.0, -3.0, -2.0]], 1, -2.0, 10, [1, 2, 1]],                  # 第 3 名：筛掉前面的才轮到
        [6, 1, 7, [[0.0, -1.0, 2.0], [2.0, -1.0, 14.0], [15.0, 12.0, 13.0]], 1, 14.0, 7, [2, 2, 2]],  # 活跃档；同一天原规则止盈 +14
        [9, 1, 10, [[0.0, -1.0, 0.5], [0.5, -0.5, 1.5]], -1, None, 8, [-1, 1, 1]],                   # 面板到头还拿着；盘子缺数据
    ],
}
# (名字, 打法, 五档, 最多几只, 每只几成, 止损, 最多几天, 筛选)
GOLDEN_CASES = [
    ("每档都正常、5 只、每只 2 成、不设止损、最多 10 天", ["A", "B"], ["normal"] * 5, 5, 0.2, None, 10, None),
    ("只做 A", ["A"], ["normal"] * 5, 5, 0.2, None, 10, None),
    ("先选 B 再选 A（轮流取的先后变了）", ["B", "A"], ["normal"] * 5, 5, 0.2, None, 10, None),
    ("5% 止损：当天触发、开盘跳空、跌停顺延", ["A", "B"], ["normal"] * 5, 5, 0.2, 5, 10, None),
    ("10% 止损", ["A", "B"], ["normal"] * 5, 5, 0.2, 10, 10, None),
    ("最多拿 1 天", ["A", "B"], ["normal"] * 5, 5, 0.2, None, 1, None),
    ("最多同时 1 只（名额满）", ["A", "B"], ["normal"] * 5, 1, 0.2, None, 10, None),
    ("每只 6 成、最多 3 只（钱不够只买剩下的）", ["A", "B"], ["normal"] * 5, 3, 0.6, None, 10, None),
    ("中性档轻仓、冰点不做", ["A", "B"], ["off", "normal", "light", "normal", "normal"], 5, 0.2, None, 10, None),
    ("只做中性档", ["A", "B"], ["off", "off", "normal", "off", "off"], 5, 0.3, 7, 3, None),
    ("全部不做（全是休息日）", ["A", "B"], ["off"] * 5, 5, 0.2, None, 10, None),
    ("每只 10 成、1 只、5% 止损、最多 2 天", ["B", "A"], ["normal"] * 5, 1, 1.0, 5, 2, None),
    ("筛选 · 50 亿以下（第 4 名补位）", ["A", "B"], ["normal"] * 5, 5, 0.2, None, 10, {"cap": 1}),
    ("筛选 · 位置 30% 以上", ["A", "B"], ["normal"] * 5, 5, 0.2, None, 10, {"pos": 2}),
    ("筛选 · 换手 15% 以上、5% 止损", ["A"], ["normal"] * 5, 5, 0.2, 5, 10, {"turnover": 3}),
    ("筛选 · 200 亿以上且换手 5%–15%", ["B", "A"], ["normal"] * 5, 5, 0.2, None, 10, {"cap": 3, "turnover": 2}),
    ("筛选 · 位置 30% 以内（缺数据的不入选）、中性轻仓", ["A", "B"], ["normal", "normal", "light", "normal", "normal"], 2, 0.5, None, 3, {"cap": 0, "pos": 1}),
]


def dump(data: object) -> str:
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n"


def write(catalog: dict, out: Path, *, split: str, web_dir: Path = WEB_DIR) -> list[Path]:
    """split：auto = 超过 3MB 才拆；always / never。返回写出的文件。

    主文件写两份：`out`（后端读：打法对应的战法、筛选条件）和 `web_dir/modeCatalog.json`（前端读，两份逐字节相同）。
    拆出来的逐笔文件只写到 `web_dir`（前端按需取）。"""
    out.parent.mkdir(parents=True, exist_ok=True)
    web_dir.mkdir(parents=True, exist_ok=True)
    for folder in (out.parent, web_dir):
        for old in folder.glob(f"{out.stem}.*.json"):
            old.unlink()
    web_main = web_dir / out.name
    # 内置模式的逐笔成交不论拆不拆，一律单独成文件（战绩页点开才取）：modeCatalog.showcase.<id>.json
    written = []
    shows = []
    for show in catalog.get("showcase", []):
        trades = show.get("trades", [])
        part = web_dir / f"{out.stem}.showcase.{show['id']}.json"
        part.write_text(dump({"schema": catalog["schema"], "id": show["id"], "snapshot_id": catalog["panel"]["snapshot_id"],
                              "trades": trades}), encoding="utf-8")
        written.append(part)
        shows.append({**{k: v for k, v in show.items() if k != "trades"}, "trades_file": part.name, "trades_count": len(trades)})
    catalog = {**catalog, "showcase": shows}
    whole = dump(catalog)
    if split == "never" or (split == "auto" and len(whole.encode()) <= SPLIT_BYTES):
        out.write_text(whole, encoding="utf-8")
        web_main.write_text(whole, encoding="utf-8")
        return [out, web_main, *written]
    index = {**catalog, "archetypes": []}
    for arch in catalog["archetypes"]:
        part = web_dir / f"{out.stem}.{arch['key']}.json"
        part.write_text(dump({"schema": catalog["schema"], "key": arch["key"], "snapshot_id": catalog["panel"]["snapshot_id"],
                              "picks": arch["picks"]}), encoding="utf-8")
        written.append(part)
        index["archetypes"].append({**{k: v for k, v in arch.items() if k != "picks"}, "picks_file": part.name,
                                    "picks_count": len(arch["picks"])})
    text = dump(index)
    out.write_text(text, encoding="utf-8")
    web_main.write_text(text, encoding="utf-8")
    return [out, web_main, *written]


def files_markdown(data: dict, files: list[Path]) -> str:
    days = data["panel"]["days"]
    scale = 1210 / days
    lines = ["## 目录文件与前端按需取", "",
             f"本次面板 {days} 个交易日。逐笔记录每个打法每天存前 20 只（原规则只买前 top 只，多存的给「再挑一挑」过滤后补位），"
             "按打法拆成单独文件；主文件只有索引、行情冷热、上证、筛选定义、体检统计和内置模式。", "",
             f"| 文件 | 现在 | 按 1210 个交易日估计 |", "|---|---|---|"]
    for f in files:
        size = f.stat().st_size
        lines.append(f"| `{f.name}` | {size / 1024:.0f} KB | {size * scale / 1024 / 1024:.2f} MB |")
    lines += ["",
              "前端怎么取：",
              "文件都在 `desktop/src/verticals/finance/tactics/catalog/`，当静态资源用动态 import 或 `?url` 取，不走接口；后端只读 `orchestrator/src/finance/tactic_catalog/modeCatalog.json`（同一份主文件）。", "",
              "1. 进模式首页先取主文件 `modeCatalog.json`：打法卡、体检（`baseline`、`suggested`、`every_regime_loses`）、"
              "行情冷热（`regimes`、`regime_of_day`）、`filters`、内置模式（`showcase`）都在里面，不需要逐笔记录。",
              "2. 用户在三步向导第 1 步选中某个打法时，再按该打法的 `picks_file` 取 `modeCatalog.<key>.json`（只取选中的，"
              "最多 3 个），取到后用 `estimate(picks, tops, regime_of_day, choice)` 现算估算；同一个快照（`snapshot_id`）"
              "内可以缓存，主文件和分文件的 `snapshot_id` 对不上时整套重取。",
              "3. 取分文件期间估算区显示「正在算」，不显示 0。",
              "4. 内置模式的逐笔成交按 `showcase[].trades_file` 取 `modeCatalog.showcase.<id>.json`（`trades` 每行："
              "买入日、代码、名称、买价、卖出日、卖价、盈亏%、因为什么买、因为什么卖；还没卖的后三项里前三个是 null），"
              "`trades_count` 是笔数。", ""]
    return "\n".join(lines)


def golden() -> dict:
    from backtest.tactics import catalog

    cases = []
    for name, keys, regimes, max_hold, weight, stop, max_days, filters in GOLDEN_CASES:
        choice: dict = {"regimes": regimes, "max_hold": max_hold, "weight": weight, "stop": stop, "max_days": max_days}
        if filters is not None:
            choice["filters"] = filters
        cases.append({"name": name, "archetypes": keys, "choice": choice,
                      "expect": catalog.estimate([GOLDEN_PICKS[k] for k in keys], [GOLDEN_TOPS[k] for k in keys],
                                                 GOLDEN_REGIMES, choice)})
    return {"note": "三步向导「估算」的对拍夹具：由 scripts/build_mode_catalog.py --golden 按 backtest/tactics/catalog.py 的 estimate() 生成，"
                    "前端实现要逐字段对上。picks 的格式见 catalog.py 的模块说明。",
            "cost_pct": catalog.COST_PCT, "light": catalog.LIGHT, "filters": catalog.FILTERS,
            "regime_of_day": GOLDEN_REGIMES, "tops": GOLDEN_TOPS, "picks": GOLDEN_PICKS,
            "cases": cases}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data-root", type=Path, help="数据根（下面有 tactics/panel）；不给就用 VRA_DATA_ROOT 或仓库 .local")
    parser.add_argument("--out", type=Path, default=OUT)
    parser.add_argument("--split", choices=("auto", "always", "never"), default="always",
                        help="默认 always：每个打法的逐笔记录一律单独成文件，前端只按一种形状取（长面板上合在一起会超过 3MB）")
    parser.add_argument("--eval", type=Path, help="把评估表写到这个 Markdown 文件")
    parser.add_argument("--golden", action="store_true", help="只重写估算的对拍夹具（desktop/test/fixtures/modeEstimateGolden.json），不读面板")
    args = parser.parse_args()
    if args.golden:
        GOLDEN.parent.mkdir(parents=True, exist_ok=True)
        GOLDEN.write_text(json.dumps(golden(), ensure_ascii=False, allow_nan=False, indent=1) + "\n", encoding="utf-8")
        print(f"{GOLDEN.relative_to(ROOT)}")
        return
    if args.data_root:
        os.environ["VRA_DATA_ROOT"] = str(args.data_root.resolve())

    from backtest.tactics import catalog, evaluate

    data = catalog.build()
    files = write(data, args.out, split=args.split)
    for f in files:
        print(f"{f.relative_to(ROOT) if f.is_relative_to(ROOT) else f}  {f.stat().st_size / 1024:.0f} KB")
    print(f"{data['panel']['first']} 至 {data['panel']['last']}，{data['panel']['days']} 个交易日")
    for arch in data["archetypes"]:
        b = arch["baseline"]["all"]
        print(f"{arch['label']}（{arch['tactic']}）入选 {len(arch['picks'])}、成交 {b['trades']}、累计 {b['total_pct']}%、"
              f"回撤 {b['max_dd_pct']}%、建议 {arch['suggested']['regimes']}")
    for show in data["showcase"]:
        s = show["stats"]
        print(f"{show['name']} 累计 {s['total_pct']}%、回撤 {s['max_dd_pct']}%、出手 {s['days']} 天；{'；'.join(show['notes'])}")
    if args.eval:
        table = evaluate.markdown(evaluate.run()) + "\n" + evaluate.filter_markdown(data) + "\n" + files_markdown(data, files)
        args.eval.parent.mkdir(parents=True, exist_ok=True)
        args.eval.write_text(table, encoding="utf-8")
        print(f"评估表 → {args.eval}")


if __name__ == "__main__":
    main()
