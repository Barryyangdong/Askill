"""人物资料加工（发言 / 持仓 / 成交三张表）的公用部分：路径、号段、证券简称、JSONL 读写。

人物相关的东西只从参数来：人物 id（如 tgb-1116585）决定原料目录和产出目录，UID 取 id 的数字部分，
昵称从原包「账号信息.json」读。原料是下载来的数据，只当数据读，不执行其中任何脚本。
"""
from __future__ import annotations

import datetime as dt
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Iterator

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / ".local"
DATA = LOCAL / "mentor-data"
OCR_CACHE = DATA / "ocr-cache"
KLINE_CACHE = DATA / "kline-cache"
NAME_TABLE = ROOT / "knowledge" / "market" / "stock-name-history.json"
ALL_NAMES = LOCAL / "market-names" / "all-names.json"

# A 股号段逐段写全（不看首位）。北交所含老三板转板的 43/83/87/88 段和 920 新段。
SH_STOCK = ("600", "601", "603", "605", "688", "689")
SZ_STOCK = ("000", "001", "002", "003", "300", "301")
BJ_STOCK = ("430", "830", "831", "832", "833", "834", "835", "836", "837", "838", "839", "870", "871", "872", "873", "920")
SH_FUND = ("500", "501", "502", "505", "506", "508", "510", "511", "512", "513", "515", "516", "517", "518", "560", "561", "562", "563", "588")
SZ_FUND = ("150", "159", "160", "161", "162", "163", "164", "165", "166", "167", "168", "169")
SH_BOND = ("100", "110", "111", "113", "118", "120", "122", "123", "124", "127", "128", "132", "136", "137", "143", "155", "163", "175", "185", "188")
SZ_BOND = ("101", "102", "108", "109", "111", "112", "114", "115", "117", "118", "119", "121", "123", "125", "126", "127", "128", "133", "148", "149")
SH_REPO = ("204",)
SZ_REPO = ("131",)


def exchange_of(code: str) -> str | None:
    """A 股股票代码 → sh / sz / bj；不是 A 股股票返回 None。"""
    if not re.fullmatch(r"\d{6}", code or ""):
        return None
    head = code[:3]
    if head in SH_STOCK:
        return "sh"
    if head in SZ_STOCK:
        return "sz"
    if head in BJ_STOCK:
        return "bj"
    return None


def security_kind(code: str | None, name: str | None = None) -> str:
    """粗分证券种类：stock / repo / fund / bond / unknown。名称兜底认逆回购（R-001、GC001）。"""
    label = (name or "").upper()
    if re.fullmatch(r"(R|GC|RC)-?\d{3}", label.replace(" ", "")):
        return "repo"
    if not code:
        return "unknown"
    if exchange_of(code):
        return "stock"
    head = code[:3]
    if head in SH_REPO or head in SZ_REPO:
        return "repo"
    if head in SH_FUND or head in SZ_FUND:
        return "fund"
    if head in SH_BOND or head in SZ_BOND:
        return "bond"
    return "unknown"


@dataclass
class Mentor:
    id: str
    uid: str
    name: str | None
    raw: Path  # 原料根（.local/mentor-raw/<id>/codex/collection）
    out: Path

    @property
    def person_ids(self) -> set[str]:
        """各轮索引里「person / mentor_id」可能写的值：仓库 id 或 tgb-<UID>。"""
        return {self.id, f"tgb-{self.uid}"}

    @property
    def package_dirs(self) -> list[Path]:
        """原包里这个人物的帖子目录（含 post.json 的子目录）。"""
        base = self.raw / "original-package" / "原始资料"
        found = []
        for account in base.glob("*/*/账号信息.json"):
            try:
                info = json.loads(account.read_text("utf-8"))
            except (OSError, ValueError):
                continue
            if str(info.get("user_id")) == self.uid:
                found += sorted(p.parent for p in account.parent.glob("*/post.json"))
        return found


# 仓库里不按「tgb-<UID>」命名的人物：id → (淘股吧 UID, 昵称)。原包里没有「账号信息.json」，UID 取自官方索引对账表。
ALIASES = {"ghzw": ("308803", "股海贼王"), "tuixue": ("1035186", "退学炒股")}


def mentor(mentor_id: str, raw: str | None = None, out: str | None = None) -> Mentor:
    if mentor_id in ALIASES:
        uid, alias_name = ALIASES[mentor_id]
    elif re.fullmatch(r"[a-z]+-\d+", mentor_id):
        uid, alias_name = mentor_id.split("-", 1)[1], None
    else:
        raise SystemExit(f"人物 id 应形如 tgb-1116585（或 {'/'.join(ALIASES)}）：{mentor_id}")
    raw_dir = Path(raw) if raw else LOCAL / "mentor-raw" / mentor_id / "codex" / "collection"
    if not raw_dir.is_dir():
        raise SystemExit(f"找不到原料目录 {raw_dir}")
    name = alias_name
    for account in (raw_dir / "original-package" / "原始资料").glob("*/*/账号信息.json"):
        info = json.loads(account.read_text("utf-8"))
        if str(info.get("user_id")) == uid:
            name = info.get("author")
            break
    out_dir = Path(out) if out else DATA / mentor_id
    out_dir.mkdir(parents=True, exist_ok=True)
    return Mentor(mentor_id, uid, name, raw_dir, out_dir)


def read_json(path: Path):
    return json.loads(Path(path).read_text("utf-8"))


def read_jsonl(path: Path) -> Iterator[dict]:
    if not Path(path).exists():
        return
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                yield json.loads(line)


def write_jsonl(path: Path, rows: Iterable[dict]) -> int:
    n = 0
    tmp = Path(str(path) + ".tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False, sort_keys=False) + "\n")
            n += 1
    tmp.replace(path)
    return n


def write_json(path: Path, obj) -> None:
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1), "utf-8")
    tmp.replace(path)


def half(text: str) -> str:
    """全角字母数字转半角，标点不动。"""
    out = []
    for ch in text or "":
        o = ord(ch)
        out.append(chr(o - 0xFEE0) if 0xFF10 <= o <= 0xFF19 or 0xFF21 <= o <= 0xFF3A or 0xFF41 <= o <= 0xFF5A else ch)
    return "".join(out)


def bare(name: str) -> str:
    """比较简称时去掉空白、ST 帽子和股改 G / S 前缀。"""
    return re.sub(r"^(\*?S?\*?ST|S|G|N|C|XD|XR|DR)(?=[一-鿿])", "", re.sub(r"\s+", "", half(name or "")))


def parse_post_time(value: str | None) -> str | None:
    """淘股吧时间「16-05-11 15:27」或「2016-05-11 15:27」→ ISO「2016-05-11T15:27」。"""
    if not value:
        return None
    m = re.match(r"^(\d{2}|\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?", value.strip())
    if not m:
        return None
    y = int(m.group(1))
    y = y + 2000 if y < 100 else y
    day = f"{y:04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    if m.group(4) is None:
        return day
    return f"{day}T{int(m.group(4)):02d}:{m.group(5)}" + (f":{m.group(6)}" if m.group(6) else "")


class Names:
    """证券简称：带日期的历次简称表（少量代码）+ 东财曾用名全表（无日期，覆盖全 A 股）。"""

    def __init__(self, table_path: Path = NAME_TABLE, all_names_path: Path = ALL_NAMES):
        table = read_json(table_path) if Path(table_path).exists() else {"codes": {}}
        self.dated: dict[str, dict] = table.get("codes", {})
        self.loose: dict[str, set[str]] = {}
        if Path(all_names_path).exists():
            for name, codes in read_json(all_names_path).items():
                for key in {half(name), bare(name)}:
                    self.loose.setdefault(key, set()).update(codes)
        for code, entry in self.dated.items():
            for span in entry.get("names", []):
                for key in {half(span["name"]), bare(span["name"])}:
                    self.loose.setdefault(key, set()).add(code)
        self.names_of: dict[str, set[str]] = {}
        for key, codes in self.loose.items():
            for code in codes:
                self.names_of.setdefault(code, set()).add(key)

    def name_on(self, code: str, day: str) -> str | None:
        """代码在某天的简称；只有带日期的表能给，给不出返回 None。

        区间缺端点时用相邻区间补：缺止日取下一段的起日，缺起日取上一段的止日；补不出来就不下结论。
        日期标 approx（取自更名公告日）且离边界 15 天以内的，也不下结论。
        """
        entry = self.dated.get(code)
        if not entry:
            return None
        spans = entry.get("names", [])
        hits = []
        for i, span in enumerate(spans):
            start, end = span.get("from"), span.get("to")
            # 只用紧邻的一段补端点：隔着一段日期不明的名字往前 / 往后找，会把中间那段的时间算到自己头上
            if start is None:
                start = spans[i - 1].get("to") if i else entry.get("listed")
            if end is None:
                end = spans[i + 1].get("from") if i < len(spans) - 1 else None
                if end is None and i < len(spans) - 1:
                    continue  # 后面还有名字但不知道何时改的
            if start is None:
                continue
            if start <= day and (end is None or day < end or (day == end and span.get("to") == end and i == len(spans) - 1)):
                if span.get("approx"):
                    near = min(abs((dt.date.fromisoformat(day) - dt.date.fromisoformat(x)).days) for x in (start, end) if x)
                    if near <= 15:
                        return None
                hits.append(span["name"])
        return hits[0] if len(set(hits)) == 1 else None

    def codes_for(self, name: str) -> set[str]:
        return set(self.loose.get(half(name), set()) | self.loose.get(bare(name), set()))

    def matches(self, code: str, name: str, day: str | None) -> str:
        """代码与简称是否对得上：'dated'（当日简称一致）/ 'undated'（是该代码用过的名字，但当日简称未知）/
        'conflict'（当日简称明确不同，或不是该代码用过的名字）/ 'unknown'（两张表都没有该代码）。"""
        if day:
            that_day = self.name_on(code, day)
            if that_day is not None:
                return "dated" if bare(that_day) == bare(name) else "conflict"
        known = self.names_of.get(code)
        if not known:
            return "unknown"
        return "undated" if {half(name), bare(name)} & known else "conflict"


_RECORDS: dict[str, list[tuple[str, object]]] = {}
SKIP_TOP = {"image-provenance.json", "image-review-index.json", "SOURCE_PATH_MAP.json", "FILE_MANIFEST.json"}


def raw_json_files(raw: Path, max_bytes: int = 60_000_000) -> list[tuple[str, object]]:
    """原料根下原包以外的全部 JSON（相对路径, 内容），进程内缓存。原料只当数据读。"""
    key = str(raw)
    if key not in _RECORDS:
        out = []
        for p in sorted(Path(raw).rglob("*.json")):
            rel = str(p.relative_to(raw))
            if rel.startswith("original-package") or rel in SKIP_TOP or p.stat().st_size > max_bytes:
                continue
            try:
                out.append((rel, read_json(p)))
            except (ValueError, OSError):
                continue
        _RECORDS[key] = out
    return _RECORDS[key]


def iter_dicts(obj, depth: int = 0):
    """JSON 里所有 dict（含嵌套列表里的），深度有限。"""
    if depth > 6:
        return
    if isinstance(obj, dict):
        yield obj
        for v in obj.values():
            if isinstance(v, (list, dict)):
                yield from iter_dicts(v, depth + 1)
    elif isinstance(obj, list):
        for v in obj:
            yield from iter_dicts(v, depth + 1)


def is_weekday(day: str) -> bool:
    return dt.date.fromisoformat(day).weekday() < 5
