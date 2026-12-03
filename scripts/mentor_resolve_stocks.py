"""把人格档案 cases 里的股票写法，和「案例日期当天的证券简称」对上。

蒸馏时模型常按代码补了今天的名字，或把简称补错。这里只用逻辑核对，不问模型：
  · 代码是否存在、案例当天是否已上市未退市；
  · 名称是否等于该代码在案例当天的简称（查 knowledge/market/stock-name-history.json）；
  · 只有名称时，反查当天叫这个名字的代码，唯一才采纳；
  · 档案写法和 refs 指向的原帖原文是否是同一只（原帖在 .local/mentor-raw/<人物id>/train*.txt）。
每个提到的股票给一个结论：一致 / 已更正 / 存疑。确定的更正写回 case.stock，统一成「当年简称（代码）」；
存疑的不改，汇总到 .local/mentor-raw/stock-resolve-report.md。可以重复运行：新档案出来后先跑
scripts/build_stock_name_history.py 补表，再跑本脚本。写回时重新读取档案，只改 cases 里的 stock。

用法：python scripts/mentor_resolve_stocks.py [--dry-run] [--mentor tgb-103830]
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / ".local" / "mentor-raw"
PERSONAS = ROOT / "knowledge" / "mentors" / "personas"
TABLE = ROOT / "knowledge" / "market" / "stock-name-history.json"
LOG = RAW / "stock-resolve-log.json"
REPORT = RAW / "stock-resolve-report.md"
CODE = re.compile(r"(?<!\d)\d{6}(?!\d)")
APPROX_DAYS = 15  # 更名日期只有公告日时，前后这么多天内不下结论
SAME, FIXED, DOUBT = "一致", "已更正", "存疑"


def half(text: str) -> str:
    out = []
    for ch in text or "":
        code = ord(ch)
        out.append(chr(code - 0xFEE0) if 0xFF10 <= code <= 0xFF19 or 0xFF21 <= code <= 0xFF3A or 0xFF41 <= code <= 0xFF5A else ch)  # 只转全角字母数字，标点不动
    return "".join(out)


def bare(name: str) -> str:
    """比较名称时不看 ST 帽子和空白：帖子里通常不写 *ST。"""
    return re.sub(r"^(\*?S?\*?ST|S|G)(?=[一-鿿])", "", re.sub(r"\s+", "", half(name)))


def days_between(a: str, b: str) -> int:
    return abs((dt.date.fromisoformat(a) - dt.date.fromisoformat(b)).days)


class Names:
    """名称历史表的查询。"""

    def __init__(self, table: dict):
        self.codes: dict[str, dict] = table.get("codes", table)
        self.by_name: dict[str, set[str]] = {}
        for code, entry in self.codes.items():
            for span in entry["names"]:
                for key in {half(span["name"]), bare(span["name"])}:
                    self.by_name.setdefault(key, set()).add(code)

    def listed(self, code: str, date: str) -> str | None:
        """当天能不能交易。返回 None 表示可以，否则是原因。"""
        entry = self.codes.get(code)
        if not entry:
            return "名称历史表里没有这个代码"
        if entry.get("listed") and date < entry["listed"]:
            return f"{entry['listed']} 才上市"
        if entry.get("delisted") and date >= entry["delisted"]:
            return f"{entry['delisted']} 已退市"
        return None

    def name_on(self, code: str, date: str) -> tuple[str | None, str]:
        """案例当天的简称。第二项说明把握：exact / only / near（离更名日太近）/ unknown。"""
        spans = self.codes[code]["names"]
        if len({bare(s["name"]) for s in spans}) == 1:
            dated = [s for s in spans if (s["from"] or "0") <= date and (s["to"] is None or date < s["to"])]
            return (dated[0]["name"] if len(dated) == 1 and all(s["from"] for s in spans) else spans[-1]["name"]), "only"
        hits = []
        for i, s in enumerate(spans):
            start, end = s["from"], s["to"]
            last = i == len(spans) - 1
            if start is None or (end is None and not last):
                continue
            if start <= date and (end is None or date < end):
                hits.append(s)
        if len(hits) != 1:
            return None, "unknown"
        s = hits[0]
        if re.match(r"^[NC](?=[\u4e00-\u9fff])", s["name"]) and spans.index(s) + 1 < len(spans):
            return spans[spans.index(s) + 1]["name"], "exact"  # 上市头几天的 N / C 前缀不算更名
        if s.get("approx") and any(edge and days_between(edge, date) <= APPROX_DAYS for edge in (s["from"], s["to"])):
            return s["name"], "near"
        return s["name"], "exact"

    def all_names(self, code: str) -> list[str]:
        return [s["name"] for s in self.codes[code]["names"]]

    def codes_named(self, name: str, date: str) -> tuple[list[str], list[str]]:
        """（当天确实叫这个名字的代码，其他时候叫过这个名字的代码）。"""
        on_day, other = [], []
        for code in sorted(self.by_name.get(half(name), set()) | self.by_name.get(bare(name), set())):
            if self.listed(code, date):
                other.append(code)
                continue
            current, how = self.name_on(code, date)
            if current and bare(current) == bare(name) and how in ("exact", "only"):
                on_day.append(code)
            else:
                other.append(code)
        return on_day, other


def find_mentions(text: str, names: Names) -> list[dict]:
    """从 case.stock 里找出提到的股票：六位代码、已知简称，以及紧挨着的「名称 + 代码」。"""
    text_h = half(text)
    found: list[dict] = []
    taken = [False] * len(text_h)
    for m in CODE.finditer(text_h):
        found.append({"start": m.start(), "end": m.end(), "code": m.group(), "name": None})
        for i in range(m.start(), m.end()):
            taken[i] = True
    for name in sorted((n for n in names.by_name if len(n) >= 2), key=len, reverse=True):
        at = text_h.find(name)
        while at != -1:
            if not any(taken[at:at + len(name)]):
                if len(name) >= 3 or not re.search(r"[一-鿿]", text_h[max(0, at - 1):at] + text_h[at + len(name):at + len(name) + 1]):
                    found.append({"start": at, "end": at + len(name), "code": None, "name": name})
                    for i in range(at, at + len(name)):
                        taken[i] = True
            at = text_h.find(name, at + 1)
    found.sort(key=lambda f: f["start"])
    merged: list[dict] = []
    for f in found:
        prev = merged[-1] if merged else None
        gap = text_h[prev["end"]:f["start"]] if prev else None
        if prev and re.fullmatch(r"[\s（(]*", gap) and bool(prev["code"]) != bool(f["code"]) and not (prev["code"] and prev["name"]):
            end = f["end"]
            if "（" in gap or "(" in gap:
                tail = re.match(r"\s*[）)]", text_h[end:])
                end += tail.end() if tail else 0
            prev.update(end=end, code=prev["code"] or f["code"], name=prev["name"] or f["name"])
        else:
            merged.append(dict(f))
    return merged


def post_evidence(posts: dict[int, str], refs: list[int]) -> str:
    return half("\n".join(posts.get(r, "") for r in refs))


def nearby_posts(posts: dict[int, str], date: str, days: int = 20) -> str:
    """案例日期前后的全部帖子：refs 里没写名字时，看他那段时间怎么叫这只股票。"""
    out = []
    for text in posts.values():
        m = re.match(r"\[\d+\] (\d{4}-\d\d-\d\d)", text)
        if m and days_between(m.group(1), date) <= days:
            out.append(text)
    return half("\n".join(out))


def in_posts(evidence: str, code: str | None = None, name: str | None = None) -> bool:
    if code and (code in evidence or re.search(rf"(?<!\d){code[2:]}(?!\d)", evidence)):
        return True  # 老帖常只写后四位
    return bool(name) and bare(name) in evidence


def resolve_mention(m: dict, date: str, names: Names, evidence: str, wide: str = "") -> dict:
    code, name = m["code"], m["name"]
    form = lambda n, c: f"{n}（{c}）"
    out = {"status": DOUBT, "to": None, "why": ""}

    def settle(code: str, given: str | None) -> dict:
        problem = names.listed(code, date)
        if problem:
            return out | {"why": f"{code} 在 {date} 不可交易：{problem}"}
        current, how = names.name_on(code, date)
        history = names.all_names(code)
        if current and how in ("exact", "only"):
            if given is None:
                return {"status": FIXED, "to": form(current, code), "why": f"按代码补上 {date} 当天的简称「{current}」"}
            if bare(given) == bare(current):
                return {"status": SAME, "to": form(given, code), "why": "名称与代码当天的简称一致"}
            if any(bare(given) == bare(h) for h in history):
                return {"status": FIXED, "to": form(current, code), "why": f"「{given}」是 {code} 其他时期的简称，{date} 当天叫「{current}」"}
            return None  # 名称不属于这个代码
        # 日期定不了：看原帖当时怎么叫
        for where, text in (("原帖", evidence), ("同期帖子", wide)):
            seen, masked = [], text
            for h in sorted(dict.fromkeys(history), key=lambda h: len(bare(h)), reverse=True):  # 长名优先，免得「G吴中」被「江苏吴中」误触发
                key = h if re.match(r"^(G|S)(?=[\u4e00-\u9fff])", h) or len(bare(h)) < 3 else bare(h)  # 「ST有色」不能只凭「有色」两个字认
                if key in masked:
                    seen.append(h)
                    masked = masked.replace(key, " ")
            if len({bare(h) for h in seen}) != 1:
                continue
            pick = seen[-1]
            if given and bare(given) == bare(pick):
                return {"status": SAME, "to": form(given, code), "why": f"更名日期不确定，但{where}当时就用这个名字"}
            if given is None or any(bare(given) == bare(h) for h in history):
                return {"status": FIXED, "to": form(pick, code), "why": f"更名日期不确定，按{where}当时的叫法「{pick}」"}
        if given and not any(bare(given) == bare(h) for h in history):
            return None
        hint = f"；可能是「{current}」（离更名公告日不到 {APPROX_DAYS} 天）" if current else ""
        return out | {"why": f"{code} 历次简称 {'→'.join(history)}，{date} 当天叫哪个定不了{hint}"}

    if code and not re.match(r"^(00|30|60|68)", code):
        return {"status": SAME, "to": None, "why": "不是股票代码（基金、转债等），不核对"}
    if code and code not in names.codes:
        return out | {"why": f"名称历史表里没有代码 {code}（可能不是 A 股股票代码，或需要重跑 build_stock_name_history.py）"}
    if code:
        result = settle(code, name)
        if result is not None:
            return result
        # 名称和代码不是同一只：看原帖支持哪一个
        on_day, _ = names.codes_named(name, date)
        post_code, post_name = in_posts(evidence, code=code), in_posts(evidence, name=name)
        if post_code and not post_name:
            fixed = settle(code, None)
            if fixed and fixed["status"] == FIXED:
                return fixed | {"why": f"档案写的「{name}」不是 {code} 的简称；原帖出现的是代码，" + fixed["why"]}
        if post_name and not post_code and len(on_day) == 1:
            return {"status": FIXED, "to": form(name, on_day[0]), "why": f"档案写的代码 {code} 不叫「{name}」；原帖写的是名称，{date} 当天叫这个名字的只有 {on_day[0]}"}
        return out | {"why": f"名称「{name}」和代码 {code}（历次简称 {'→'.join(names.all_names(code))}）不是同一只，原帖也分不出该信哪个"}
    on_day, other = names.codes_named(name, date)
    if len(on_day) == 1:
        current, _ = names.name_on(on_day[0], date)
        return {"status": FIXED, "to": form(current if bare(current) == bare(name) and len(current) >= len(name) and not current.startswith(("ST", "*ST", "S")) else name, on_day[0]),
                "why": f"{date} 当天叫「{name}」的只有 {on_day[0]}，补上代码"}
    if len(on_day) > 1:
        backed = [c for c in on_day if in_posts(evidence, code=c)]
        if len(backed) == 1:
            return {"status": FIXED, "to": form(name, backed[0]), "why": f"当天叫「{name}」的有 {'、'.join(on_day)}，原帖出现的是 {backed[0]}"}
        return out | {"why": f"{date} 当天叫「{name}」的代码不止一个：{'、'.join(on_day)}"}
    if len(other) == 1:
        result = settle(other[0], name)
        if result and result["status"] != DOUBT:
            return result | ({"status": FIXED, "why": f"补上代码 {other[0]}（{result['why']}）"} if result["status"] == SAME else {})
        return out | {"why": (result or {}).get("why") or f"「{name}」对应 {other[0]}，但 {date} 当天的简称定不了"}
    if other:
        return out | {"why": f"「{name}」在不同时期是 {'、'.join(other)} 的简称，{date} 当天都对不上"}
    return out | {"why": f"名称历史表里没有叫「{name}」的股票"}


def resolve_case(stock: str, date: str, names: Names, evidence: str, wide: str = "") -> dict:
    mentions = find_mentions(stock, names)
    text = half(stock)
    if not mentions:
        nick = re.sub(r"[（(].*?[）)]", "", text).strip()
        note = "没有写具体个股" if re.search(r"板块|未操作|未点名|未写|未列|空仓|指数|大盘|个股|股票|龙头|概念|持仓|账户|多只|\d\s*只|一篮子|转债|首日|[股板]$", text) else f"「{nick}」不是已知的证券简称，可能是外号或简写"
        return {"status": SAME if note == "没有写具体个股" else DOUBT, "stock": stock, "notes": [note], "mentions": 0}
    pieces, cursor, notes, worst = [], 0, [], SAME
    for m in mentions:
        result = resolve_mention(m, date, names, evidence, wide)
        original = text[m["start"]:m["end"]]
        replacement = result["to"] if result["status"] in (SAME, FIXED) and result["to"] else original
        status = result["status"]
        if status == SAME and replacement != original:
            notes.append(f"{original} → {replacement}（只统一写法）")
        elif status == FIXED:
            notes.append(f"{original} → {replacement}：{result['why']}")
        elif status == DOUBT:
            notes.append(f"{original}：{result['why']}")
        if status == DOUBT or (status == FIXED and worst == SAME):
            worst = status if worst != DOUBT else worst
        pieces += [text[cursor:m["start"]], replacement]
        cursor = m["end"]
    pieces.append(text[cursor:])
    return {"status": worst, "stock": "".join(pieces), "notes": notes, "mentions": len(mentions)}


def load_posts(mentor: str) -> dict[int, str]:
    folder = RAW / mentor
    files = sorted(folder.glob("train-*.txt")) or [folder / "train.txt"] if folder.is_dir() else sorted(RAW.glob("train-*.txt"))
    posts: dict[int, str] = {}
    for path in files:
        if not path.exists():
            continue
        for block in re.split(r"(?m)^(?=\[\d+\] \d{4}-\d\d-\d\d)", path.read_text(errors="replace")):
            m = re.match(r"\[(\d+)\]", block)
            if m:
                posts[int(m.group(1))] = block
    return posts


def run(mentor: str | None, dry: bool) -> list[dict]:
    names = Names(json.loads(TABLE.read_text()))
    rows: list[dict] = []
    for path in sorted(PERSONAS.glob("*.json")):
        if mentor and path.stem != mentor:
            continue
        persona = json.loads(path.read_text())
        posts = load_posts(persona["id"])
        changes: dict[tuple, str] = {}
        for mi, mode in enumerate(persona.get("modes", [])):
            for ci, case in enumerate(mode.get("cases", [])):
                result = resolve_case(case["stock"], case["date"], names, post_evidence(posts, case.get("refs", [])), nearby_posts(posts, case["date"]))
                rows.append({"mentor": persona["id"], "name": persona["name"], "date": case["date"], "before": case["stock"], "after": result["stock"],
                             "status": result["status"], "notes": result["notes"]})
                if result["stock"] != case["stock"] and 2 <= len(result["stock"]) <= 1200:
                    changes[(mi, ci, case["date"], case["stock"])] = result["stock"]
        if changes and not dry:
            fresh = json.loads(path.read_text())  # 写前重新读：别的进程可能刚改过其他字段
            for (mi, ci, date, before), after in changes.items():
                try:
                    case = fresh["modes"][mi]["cases"][ci]
                except (IndexError, KeyError):
                    continue
                if case.get("date") == date and case.get("stock") == before:
                    case["stock"] = after
            path.write_text(json.dumps(fresh, ensure_ascii=False, indent=1))
    return rows


def write_report(rows: list[dict], dry: bool) -> None:
    log = json.loads(LOG.read_text()) if LOG.exists() else []
    if not dry:
        known = {(r["mentor"], r["date"], r["before"], r["after"]) for r in log}
        log += [{k: r[k] for k in ("mentor", "name", "date", "before", "after", "status", "notes")} for r in rows
                if r["before"] != r["after"] and (r["mentor"], r["date"], r["before"], r["after"]) not in known]
        LOG.write_text(json.dumps(log, ensure_ascii=False, indent=1))
    lines = ["# 档案案例的股票名称核对", "", "由 scripts/mentor_resolve_stocks.py 生成。「已更正」是历次运行累计写回档案的改动；「存疑」是本次运行仍定不了、没有改的。", "",
             "| 人物 | 案例数 | 一致 | 已更正（累计） | 存疑 |", "|---|---|---|---|---|"]
    for mentor in dict.fromkeys(r["mentor"] for r in rows):
        mine = [r for r in rows if r["mentor"] == mentor]
        fixed = sum(1 for r in log if r["mentor"] == mentor and r["status"] != DOUBT and any("：" in n and "只统一写法" not in n for n in r["notes"]))
        lines.append(f"| {mine[0]['name']}（{mentor}） | {len(mine)} | {sum(r['status'] == SAME for r in mine)} | {fixed} | {sum(r['status'] == DOUBT for r in mine)} |")
    lines += ["", "## 存疑（未改）", ""]
    for r in rows:
        if r["status"] == DOUBT:
            lines.append(f"- {r['name']} {r['date']}「{r['before']}」：" + "；".join(n for n in r["notes"] if "→" not in n.split("：")[0]))
    lines += ["", "## 已更正（累计）", ""]
    for r in log:
        lines.append(f"- {r['name']} {r['date']}「{r['before']}」→「{r['after']}」｜" + "；".join(r["notes"]))
    REPORT.write_text("\n".join(lines) + "\n")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mentor")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    rows = run(args.mentor, args.dry_run)
    write_report(rows, args.dry_run)
    for mentor in dict.fromkeys(r["mentor"] for r in rows):
        mine = [r for r in rows if r["mentor"] == mentor]
        print(f"{mine[0]['name']}：{len(mine)} 个案例，一致 {sum(r['status'] == SAME for r in mine)}，更正 {sum(r['status'] == FIXED for r in mine)}，存疑 {sum(r['status'] == DOUBT for r in mine)}")
    if args.dry_run:
        for r in rows:
            if r["status"] != SAME or r["before"] != r["after"]:
                print(f"  [{r['status']}] {r['name']} {r['date']} {r['before']} => {r['after']} ｜ {'；'.join(r['notes'])}")


if __name__ == "__main__":
    main()
