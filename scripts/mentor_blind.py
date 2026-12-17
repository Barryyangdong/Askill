#!/usr/bin/env python3
"""盲认评测：把人物模拟稿里的名字抹掉，让裁判模型只凭口气和看盘思路从 8 位候选里认人。

用途：改了档案、提示词或换了模型以后，看写出来的话还像不像他本人。瞎猜是 1/8。
候选只给档案里的画像、说话特点和打法名，不给仿写样例和语录，免得靠抄原句认出来。

    python3 scripts/mentor_blind.py --data .local --judge "codebuddy -p --output-format text --tools ''"

--data 是数据根（读其中 mentor-public/ 的共用看盘和看票）；--judge 是任何从标准输入读题、往标准输出写答案的命令。
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import json
import random
import re
import shlex
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CHOICES = 8
# 自称和圈内简称：档案名之外也会漏出身份的叫法
ALIASES = ["神灯", "望月", "养家", "炒家", "刺客", "柚子", "七倍", "科比", "小群", "新一", "鳄鱼"]


def rows_of(path: Path) -> list[dict]:
    data = json.loads(path.read_text("utf-8"))
    return data if isinstance(data, list) else data.get("entries") or [data]


def collect(root: Path) -> list[tuple[str, str, str]]:
    out = []
    for path in sorted(root.glob("mentor-public/journal/*/*.json")):
        reading = rows_of(path)[-1]["reading"]
        out.append(("看盘", path.parent.name, f"{reading['line']}\n{reading['journal']}"))
    for path in sorted(root.glob("mentor-public/stock/*/*.json")):
        take = rows_of(path)[-1]["take"]
        out.append(("看票", path.stem, f"{take['line']}\n{take['talk']}"))
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", default=".local")
    ap.add_argument("--judge", required=True)
    ap.add_argument("--jobs", type=int, default=3)
    args = ap.parse_args()

    people = {d["id"]: d for d in (json.loads(p.read_text("utf-8")) for p in (ROOT / "knowledge/mentors/personas").glob("*.json"))}
    names = re.compile("|".join(map(re.escape, sorted({d["name"] for d in people.values()} | set(ALIASES), key=len, reverse=True))))

    def mask(text: str) -> str:
        return names.sub("某某", text)

    def card(d: dict) -> str:
        return "\n".join([
            f"画像：{mask(d['portrait'])[:260]}", f"说话特点：{mask('；'.join(d['voice']['traits']))[:260]}",
            f"常用打法：{mask('、'.join(m['title'] for m in d['modes']))}"])

    def ask(item: tuple[str, str, str]) -> tuple[str, str, list[str]]:
        kind, who, text = item
        # 每道题的候选和次序按内容定死，重跑同一批稿子题目不变
        pick = random.Random(who + text[:20])
        ids = pick.sample(sorted(i for i in people if i != who), CHOICES - 1) + [who]
        pick.shuffle(ids)
        listing = "\n\n".join(f"{chr(65 + i)}.\n{card(people[x])}" for i, x in enumerate(ids))
        prompt = ("下面是一段模拟某位短线交易者写的话，名字已抹掉。从候选里选出最像是谁写的，只看口气、用词、标点习惯和看盘思路。\n\n"
                  f"【话】\n{mask(text)}\n\n【候选】\n{listing}\n\n只输出一行：第一选择的字母,第二选择的字母")
        done = subprocess.run(shlex.split(args.judge), input=prompt, capture_output=True, text=True, timeout=600)
        lines = done.stdout.strip().splitlines()
        letters = re.findall(r"[A-H]", lines[-1])[:2] if lines else []
        return kind, who, [ids[ord(x) - 65] for x in letters]

    items = [i for i in collect(Path(args.data)) if i[1] in people]
    if not items:
        print("没有可评的稿子：数据根下还没有共用的看盘或看票", file=sys.stderr)
        return 1
    with cf.ThreadPoolExecutor(args.jobs) as pool:
        results = list(pool.map(ask, items))
    silent = sum(not r[2] for r in results)
    for kind in ("看盘", "看票"):
        got = [r for r in results if r[0] == kind and r[2]]
        if got:
            first, two = sum(r[2][0] == r[1] for r in got), sum(r[1] in r[2] for r in got)
            print(f"{kind}：第一选中 {first}/{len(got)}，前两选中 {two}/{len(got)}（瞎猜 1/{CHOICES}）")
    if silent:
        print(f"裁判没答上来 {silent} 题，不计入上面的分母")
    for kind, who, guess in results:
        if guess and guess[0] != who:
            print(f"认错 {kind} {people[who]['name']} → {'、'.join(people[x]['name'] for x in guess)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
