"""把 OCR 文字块按版面拼回表格：按包围框纵坐标分行、按表头横坐标分列，不从一串数字里猜。

纯函数，不读写文件，便于单测。输入是 mentor_ocr.swift 的输出（lines: [{text, conf, box:[x,y,w,h]}]，
box 归一化、左上原点）。

两类版面：
- 叠行模板（同花顺 App 持仓 / 历史委托 / 历史成交）：一条记录占两行，表头「A/B」表示上行 A、下行 B。
- 单行表（券商 PC / 其他 App）：一行一条，表头词映射到字段。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

CJK = re.compile(r"[一-鿿]")

# OCR 常见错字，只用于表头和状态/方向列（数字列不做字形替换）
HEADER_FIX = [
    ("特仓", "持仓"), ("持合", "持仓"), ("持食", "持仓"), ("持仓何用", "持仓/可用"), ("持仓向用", "持仓/可用"), ("持仓阿用", "持仓/可用"),
    ("持仓/用", "持仓/可用"), ("持仓用", "持仓/可用"), ("成本風现价", "成本/现价"), ("成本風价", "成本/现价"), ("成本现现价", "成本/现价"),
    ("成本現价", "成本/现价"), ("成本现价", "成本/现价"), ("盈号", "盈亏"), ("市信", "市值"), ("森止", "截止"), ("娄托", "委托"), ("委扦", "委托"), ("委托/的价", "委托/均价"), ("委托/匀价", "委托/均价"), ("｜", ""),
    ("数里", "数量"), ("撒单", "撤单"), ("徹单", "撤单"), ("代妈", "代码"), ("代吗", "代码"), ("代鸡", "代码"), ("築作", "操作"), ("採作", "操作"),
    ("证劵", "证券"), ("証券", "证券"), ("帐戸", "帐户"), ("數量", "数量"), ("價", "价"), ("約", "约"), ("額", "额"), ("資金", "资金"), ("餘額", "余额"),
    ("成交均介", "成交均价"), ("数重", "数量"), ("成本介", "成本价"), ("市介", "市价"),
]
SIDE_FIX = {"买人": "买入", "买λ": "买入", "头人": "买入", "头入": "买入", "爽出": "卖出", "業出": "卖出", "卖岀": "卖出", "寞出": "卖出", "卖山": "卖出", "奕出": "卖出", "卖氏": "卖出", "卖凷": "卖出"}
STATUS_WORDS = {
    "全部成交": "filled", "已成": "filled", "已成交": "filled", "成交": "filled",
    "部分成交": "partial", "部成": "partial", "部分撤单": "partial_cancelled", "部撤": "partial_cancelled", "部分已撤": "partial_cancelled",
    "全部撤单": "cancelled", "已撤": "cancelled", "撤单": "cancelled", "内部撤单": "cancelled", "场内撤单": "cancelled", "场外撤单": "cancelled",
    "已报": "pending", "未成交": "pending", "待报": "pending", "正报": "pending", "已报待撤": "pending", "废单": "rejected", "无效": "rejected",
}


def fix_header(text: str) -> str:
    t = re.sub(r"[\s▶◆，、,。]", "", text)
    for a, b in HEADER_FIX:
        t = t.replace(a, b)
    return t


def fix_side(text: str) -> str | None:
    t = re.sub(r"\s", "", text)
    t = SIDE_FIX.get(t, t)
    for a, b in SIDE_FIX.items():  # 「证券买人」「证券卖岀」
        if len(a) == 2 and t.endswith(a) and len(t) > 2:
            t = t[:-2] + b
    for word, side in (("融资买入", "buy"), ("担保品买入", "buy"), ("买入", "buy"), ("证券买入", "buy"), ("卖券还款", "sell"), ("担保品卖出", "sell"),
                       ("卖出", "sell"), ("证券卖出", "sell")):
        if word in t:
            return side
    # 方向列只会是「买入 / 卖出」一类：OCR 把第一个字认错时（葵出、乘出、菜入），按第二个字判
    if len(t) == 2 and t[1] == "出":
        return "sell"
    if len(t) == 2 and t[1] in "入人":
        return "buy"
    if t in ("买", "B"):
        return "buy"
    if t in ("卖", "S"):
        return "sell"
    return None


def status_of(text: str) -> str | None:
    t = re.sub(r"\s", "", text)
    for word in sorted(STATUS_WORDS, key=len, reverse=True):
        if word in t:
            return STATUS_WORDS[word]
    return None


def parse_number(text: str | None, comma_decimal: bool = False) -> float | None:
    """数字列的文字 → 数。全角、OCR 把小数点认成逗号（同花顺 App 一律三位小数、无千分位）都在这里处理。

    comma_decimal=True：版面已知不用千分位，「5,990」就是 5.990。否则逗号按千分位去掉。
    """
    if text is None:
        return None
    t = text.strip().replace("，", ",").replace("．", ".").replace("。", ".").replace("O", "0").replace("o", "0").replace(" ", "")
    t = t.replace("−", "-").replace("—", "-").replace("–", "-").rstrip("%")
    t = re.sub(r"^[+＋]", "", t)
    t = re.sub(r"[)）|｜」\]]+$", "", t)  # 券商 PC 表格线、括号被 OCR 粘在数字尾部
    if comma_decimal and "." not in t and re.fullmatch(r"-?\d+,\d{1,3}", t):
        t = t.replace(",", ".")
    else:
        t = t.replace(",", "")
    if not re.fullmatch(r"-?\d+(\.\d+)?", t):
        return None
    return float(t)


DATE_TIME = re.compile(r"(?P<d>(?:19|20)\d{2}[-/.]?\d{2}[-/.]?\d{2})?\s*(?P<t>\d{1,2}[:：.]\d{2}[:：.]\d{2})?")


def parse_datetime(text: str) -> tuple[str | None, str | None]:
    """日期时间格子 → (YYYY-MM-DD, HH:MM:SS)。时间必须是三段（时:分:秒），两段的小数价格（如 14.35）不会被当成时间。"""
    t = re.sub(r"\s+", " ", (text or "").replace("：", ":")).strip()
    t = re.sub(r"(?<![\d-])(\d{1,2})-(\d{2}):(\d{2})(?![\d:])", r"\1:\2:\3", t)  # OCR 把时分间的冒号认成短横
    day = clock = None
    m = re.search(r"((?:19|20)\d{2})[-/.]?(\d{2})[-/.]?(\d{2})", t)
    if m:
        y, mo, d = m.groups()
        if 1 <= int(mo) <= 12 and 1 <= int(d) <= 31:
            day = f"{y}-{mo}-{d}"
        t = t[: m.start()] + " " + t[m.end():]
    m = re.search(r"(?<![\d.])(\d{1,2})[:.](\d{2})[:.](\d{2})(?![\d.])", t)
    if m:
        h, mi, s = (int(x) for x in m.groups())
        if h < 24 and mi < 60 and s < 60:
            clock = f"{h:02d}:{mi:02d}:{s:02d}"
    return day, clock


@dataclass
class Token:
    text: str
    x: float
    y: float
    w: float
    h: float
    conf: float = 1.0

    @property
    def cx(self) -> float:
        return self.x + self.w / 2

    @property
    def cy(self) -> float:
        return self.y + self.h / 2


@dataclass
class Line:
    tokens: list[Token] = field(default_factory=list)

    @property
    def cy(self) -> float:
        return sum(t.cy for t in self.tokens) / len(self.tokens)

    @property
    def text(self) -> str:
        return " ".join(t.text for t in sorted(self.tokens, key=lambda t: t.x))

    @property
    def box(self) -> list[float]:
        x0 = min(t.x for t in self.tokens)
        y0 = min(t.y for t in self.tokens)
        x1 = max(t.x + t.w for t in self.tokens)
        y1 = max(t.y + t.h for t in self.tokens)
        return [x0, y0, x1 - x0, y1 - y0]


def tokens_of(ocr: dict) -> list[Token]:
    return [Token(ln["text"], *ln["box"], ln.get("conf", 1.0)) for ln in ocr.get("lines", [])]


def split_merged(tok: Token) -> list[Token]:
    """OCR 有时把相邻两列数字认成一块（「7.380 200」）：按空白拆开，按字符位置分摊横坐标。"""
    parts = tok.text.split()
    if len(parts) < 2 or not all(re.fullmatch(r"[-+\d.,%]+", p) for p in parts):
        return [tok]
    total = len(tok.text)
    out, pos = [], 0
    for p in parts:
        start = tok.text.index(p, pos)
        pos = start + len(p)
        out.append(Token(p, tok.x + tok.w * start / total, tok.y, tok.w * len(p) / total, tok.h, tok.conf))
    return out


def group_lines(tokens: list[Token]) -> list[Line]:
    """按纵向中心聚成视觉行；容差取文字高度中位数的 0.55 倍。"""
    if not tokens:
        return []
    hs = sorted(t.h for t in tokens)
    tol = hs[len(hs) // 2] * 0.55
    lines: list[Line] = []
    for t in sorted(tokens, key=lambda t: t.cy):
        if lines and abs(lines[-1].cy - t.cy) <= tol:
            lines[-1].tokens.append(t)
        else:
            lines.append(Line([t]))
    for ln in lines:
        ln.tokens.sort(key=lambda t: t.x)
    return lines


@dataclass
class Column:
    label: str
    cx: float
    x0: float
    x1: float


def column_of(tok: Token, cols: list[Column]) -> int:
    """横坐标对到列：取列中心之间的中点作分界。"""
    centers = [c.cx for c in cols]
    for i in range(len(centers) - 1):
        if tok.cx < (centers[i] + centers[i + 1]) / 2:
            return i
    return len(centers) - 1


def cells(line: Line, cols: list[Column]) -> list[list[Token]]:
    out: list[list[Token]] = [[] for _ in cols]
    for t in line.tokens:
        for part in split_merged(t):
            out[column_of(part, cols)].append(part)
    return out


# ---------- 叠行模板 ----------

@dataclass
class Template:
    name: str
    kind: str  # holdings / order / deal
    header: tuple[str, ...]  # 表头各列（修正后）必须依次包含的词
    upper: tuple[str | None, ...]  # 上行各列字段
    lower: tuple[str | None, ...]  # 下行各列字段
    comma_decimal: bool = True
    page_words: tuple[str, ...] = ()  # 页面标题需含其一（区分历史成交 / 历史委托）


TEMPLATES = [
    Template("ths_hold_float", "holdings", ("市值", "浮动盈亏", "当日盈亏", "持仓"),
             ("name", "float_pnl", "day_pnl", "qty"), ("market_value", "float_pnl_pct", "day_pnl_pct", "available")),
    Template("ths_hold_cost", "holdings", ("市值", "盈亏", "持仓", "成本"),
             ("name", "pnl", "qty", "cost"), ("market_value", "pnl_pct", "available", "price")),
    Template("ths_hold_float3", "holdings", ("浮动盈亏", "当日盈亏", "持仓"),
             ("float_pnl", "day_pnl", "qty"), ("float_pnl_pct", "day_pnl_pct", "available")),
    Template("ths_order", "order", ("委托时间", "委托/均价", "委托/成交", "状态"),
             ("name", "order_price", "order_qty", "side"), ("datetime", "avg_price", "filled_qty", "status"), page_words=("历史委托", "当日委托", "委托")),
    Template("ths_deal_today", "deal", ("成交时间", "成交价", "成交量", "成交额"),
             ("name", "price", "qty", "side"), ("datetime", None, None, "amount"), page_words=("当日成交", "历史成交", "成交查询")),
    Template("ths_deal", "deal", ("成交时间", "委托/均价", "委托/成交", "状态"),
             ("name", "price", "qty", "side"), ("datetime", None, None, "amount"), page_words=("历史成交", "当日成交")),
]


def match_header(line: Line, tpl: Template) -> list[Column] | None:
    """一行是否是该模板的表头；是则返回各列（按模板列数）。表头词被 OCR 粘连时按字符比例拆位置。"""
    pieces: list[tuple[str, float, float]] = []  # (文字, 起, 止)
    for t in line.tokens:
        txt = fix_header(t.text)
        if not txt:
            continue
        # 粘连的表头（「委托/均价委托/成交状态」）：按模板词在文字里的位置切
        found = []
        pos = 0
        for word in tpl.header:
            i = txt.find(word, pos)
            if i >= 0:
                found.append((i, word))
                pos = i + len(word)
        if len(found) >= 2:
            n = len(txt)
            bounds = [i for i, _ in found] + [n]
            for k, (i, word) in enumerate(found):
                pieces.append((txt[i:bounds[k + 1]], t.x + t.w * i / n, t.x + t.w * bounds[k + 1] / n))
        else:
            pieces.append((txt, t.x, t.x + t.w))
    cols: list[Column] = []
    pos = 0
    for word in tpl.header:
        hit = None
        for j in range(pos, len(pieces)):
            if word in pieces[j][0]:
                hit = j
                break
        if hit is None:
            return None
        txt, x0, x1 = pieces[hit]
        cols.append(Column(txt, (x0 + x1) / 2, x0, x1))
        pos = hit + 1
    return cols


def find_template(lines: list[Line], page_text: str) -> tuple[Template, int, list[Column]] | None:
    for i, ln in enumerate(lines):
        for tpl in TEMPLATES:
            if tpl.page_words and not any(w in page_text for w in tpl.page_words):
                continue
            cols = match_header(ln, tpl)
            if cols:
                return tpl, i, cols
    return None


def cell_text(toks: list[Token]) -> str:
    return " ".join(t.text for t in sorted(toks, key=lambda t: t.x)).strip()


def is_name(text: str) -> bool:
    """像证券简称：至少两个汉字（单个汉字多是买 / 卖标记），或回购代码样式。"""
    t = re.sub(r"\s", "", text)
    return bool(len(CJK.findall(t)) >= 2 or re.fullmatch(r"[A-Z]{1,3}-?\d{3}|GC\d{3}|R-\d{3}", t)) and not re.search(r"\d{5,}", t)


def parse_stacked(ocr: dict) -> dict | None:
    """叠行模板解析。返回 {template, kind, header_line, records:[{fields..., _upper_box, _lower_box, _raw}]}；不是已知模板返回 None。"""
    # 左边缘的单字角标（「买」「卖」）会被认成单独一行，拆散一条记录的上下两行，先去掉
    toks = [t for t in tokens_of(ocr) if not (len(t.text.strip()) == 1 and CJK.match(t.text.strip()) and t.x < 0.06)]
    lines = group_lines(toks)
    page_text = "".join(fix_header(ln.text) for ln in lines)
    found = find_template(lines, page_text)
    if not found:
        return None
    tpl, hi, cols = found
    first_is_name = tpl.upper[0] == "name"
    records = []
    i = hi + 1
    body = lines[hi + 1:]
    # 底部导航栏（首页 / 行情 / 交易）之后不是表格
    stop = next((k for k, ln in enumerate(body) if re.search(r"首页|当日盈亏排行|资产分析|没有更多", ln.text)), len(body))
    body = body[:stop]
    k = 0
    while k < len(body):
        up = cells(body[k], cols)
        head = cell_text(up[0])
        if first_is_name and not is_name(head):
            k += 1
            continue
        low_line = body[k + 1] if k + 1 < len(body) else None
        low = cells(low_line, cols) if low_line else [[] for _ in cols]
        # 下行必须不是下一条的上行
        if first_is_name and low_line is not None and is_name(cell_text(low[0])) and not re.search(r"\d", cell_text(low[0])):
            low_line, low = None, [[] for _ in cols]
        rec: dict = {"_raw_upper": [cell_text(c) for c in up], "_raw_lower": [cell_text(c) for c in low],
                     "_box": _union([body[k].box] + ([low_line.box] if low_line else [])),
                     "_conf": min([t.conf for t in body[k].tokens] + ([t.conf for t in low_line.tokens] if low_line else []))}
        for fname, c in zip(tpl.upper, up):
            if fname:
                rec[fname] = cell_text(c)
        for fname, c in zip(tpl.lower, low):
            if fname:
                rec[fname] = cell_text(c)
        records.append(rec)
        k += 2 if low_line is not None else 1
    return {"template": tpl.name, "kind": tpl.kind, "comma_decimal": tpl.comma_decimal, "header_box": lines[hi].box,
            "columns": [c.label for c in cols], "records": records, "page_text": page_text}


def _union(boxes: list[list[float]]) -> list[float]:
    x0 = min(b[0] for b in boxes)
    y0 = min(b[1] for b in boxes)
    x1 = max(b[0] + b[2] for b in boxes)
    y1 = max(b[1] + b[3] for b in boxes)
    return [round(x0, 4), round(y0, 4), round(x1 - x0, 4), round(y1 - y0, 4)]


# ---------- 单行表（通用表头映射） ----------

FIELD_WORDS: list[tuple[str, tuple[str, ...]]] = [
    ("date", ("成交日期", "交割日期", "发生日期", "委托日期", "日期")),
    ("time", ("成交时间", "委托时间", "时间")),
    ("code", ("证券代码", "股票代码", "代码")),
    ("name", ("证券名称", "股票名称", "证券简称", "名称")),
    ("side", ("买卖标志", "买卖方向", "操作", "买卖", "方向", "业务名称", "摘要", "委托类别")),
    ("price", ("成交均价", "成交价格", "成交价", "均价")),
    ("qty", ("成交数量", "成交股数", "成交量")),
    ("amount", ("成交金额", "发生金额", "清算金额", "金额")),
    ("fee", ("手续费", "佣金", "费用")),
    ("stamp", ("印花税",)),
    ("order_price", ("委托价格", "委托价")),
    ("order_qty", ("委托数量", "委托量")),
    ("status", ("委托状态", "状态", "备注")),
    ("hold_qty", ("证券数量", "股票余额", "证券余额", "持仓数量", "实际数量", "当前持仓", "持股数", "库存数量", "股份余额", "参考持股", "持仓", "在途股份", "在途数量")),
    ("available", ("可用数量", "可卖数量", "可用股份", "可用")),
    ("cost", ("参考成本价", "成本价", "买入成本", "摊薄成本", "成本")),
    ("cur_price", ("当前价", "最新价", "现价", "市价", "参考市价")),
    ("market_value", ("最新市值", "参考市值", "证券市值", "市值")),
    ("pnl", ("浮动盈亏", "参考盈亏", "盈亏")),
]


def _char_weight(ch: str) -> float:
    return 2.0 if CJK.match(ch) or ord(ch) > 0xFF00 else 1.0


SEP = re.compile(r"[|｜「」]+|\s+")


def explode(tok: Token) -> list[Token]:
    """券商 PC 表格里一整行（或整个表头）常被 OCR 认成一块：按竖线 / 空白拆开，按字符宽度（汉字算两个）分摊横坐标。"""
    raw = tok.text.strip()
    glued = re.fullmatch(r"([*A-Z]*[一-鿿][*A-Z一-鿿]+)(-?[\d,]+(?:\.\d+)?)", raw)  # 「重庆啤酒20000」
    coded = re.fullmatch(r"(\d{6})([*A-Z]*[一-鿿][*A-Z0-9一-鿿]*)", raw)  # 「000758中色股份」
    if not SEP.search(raw) and not glued and not coded:
        return [tok]
    text = f"{glued.group(1)} {glued.group(2)}" if glued else f"{coded.group(1)} {coded.group(2)}" if coded else tok.text
    weights = [_char_weight(c) for c in text]
    total = sum(weights) or 1.0
    out = []
    for m in re.finditer(r"[^|｜「」\s]+", text):
        start, end = m.start(), m.end()
        x0 = tok.x + tok.w * sum(weights[:start]) / total
        x1 = tok.x + tok.w * sum(weights[:end]) / total
        out.append(Token(m.group(), x0, tok.y, x1 - x0, tok.h, tok.conf))
    return out or [tok]


def exploded_lines(ocr: dict) -> list[Line]:
    toks = [part for t in tokens_of(ocr) for part in explode(t)]
    return group_lines(toks)


# 表头里常见、但不进字段的列：也要占一列，否则它下面的数字会被归到相邻列
EXTRA_WORDS = ("交易市场", "股东帐户", "股东账户", "股东代码", "合同号", "合同编号", "委托编号", "成交编号", "盈亏比例", "盈亏比", "撤单数量", "撤单标志",
               "资金帐号", "币种", "冻结数量", "异常冻结", "买入均价", "保本价", "盈亏成本价", "当前成本", "累计浮动盈亏", "余券数量", "市场", "账号", "帐号")


def _field_of(word: str) -> str | None:
    for fname, words in FIELD_WORDS:
        if word in words:
            return fname
    return None


_ALL_WORDS = sorted({w for _, ws in FIELD_WORDS for w in ws} | set(EXTRA_WORDS), key=len, reverse=True)


def segment_header(txt: str) -> list[tuple[str, int, int]]:
    """粘连的表头（「成交日期成交时间交易市场股东帐户」）按已知列名切开：[(词, 起, 止)]，从左到右取最长匹配。"""
    out, i = [], 0
    while i < len(txt):
        hit = next((w for w in _ALL_WORDS if txt.startswith(w, i)), None)
        if hit:
            out.append((hit, i, i + len(hit)))
            i += len(hit)
        else:
            i += 1
    return out


def header_fields(line: Line) -> list[tuple[str, Column]]:
    """表头一行 → [(字段, 列)]。认不出字段的表头词记为 _extra 列，只占位。"""
    out = []
    used: set[str] = set()
    for t in line.tokens:
        txt = fix_header(t.text)
        if not txt or re.search(r"\d{2,}", txt):
            continue
        segs = segment_header(txt)
        if len(segs) >= 2:
            weights = [_char_weight(c) for c in txt]
            total = sum(weights) or 1.0
            parts = [(w, t.x + t.w * sum(weights[:a]) / total, t.x + t.w * sum(weights[:b]) / total) for w, a, b in segs]
        else:
            parts = [(txt, t.x, t.x + t.w)]
        for label, x0, x1 in parts:
            fname = None
            segs_here = segment_header(label)
            is_extra = bool(segs_here) and segs_here[0][0] in EXTRA_WORDS  # 「盈亏比例」不是「盈亏」，「交易市场」不是「市值」
            for f, words in FIELD_WORDS:
                if not is_extra and f not in used and any(w in label for w in words):
                    fname = f
                    break
            if fname is None and not is_extra and any(w in label for w in dict(FIELD_WORDS)["hold_qty"]):
                fname = f"qty_alt{len(out)}"  # 第二个数量列（库存数量 / 在途股份）：余额列为 0 时用它
            if fname is None and len(CJK.findall(label)) >= 2:
                fname = f"_extra{len(out)}"
            if fname is None:
                continue
            out.append((fname, Column(label, (x0 + x1) / 2, x0, x1)))
            used.add(fname)
    return out


def parse_single(ocr: dict, min_fields: int = 4) -> dict | None:
    """一行一条的表：找命中字段最多的一行作表头，下面每行按列对齐。"""
    lines = exploded_lines(ocr)
    best = None
    for i, ln in enumerate(lines):
        hf = header_fields(ln)
        real = sum(1 for f, _ in hf if not f.startswith("_extra"))
        if real >= min_fields and (best is None or real > best[2]):
            best = (i, hf, real)
    if not best:
        return None
    hi, hf, _real = best
    cols = [c for _, c in hf]
    names = [f for f, _ in hf]
    records = []
    for ln in lines[hi + 1:]:
        cs = cells(ln, cols)
        filled = sum(1 for c in cs if c)
        if filled < max(3, len(cols) // 2):
            continue
        rec = {f: cell_text(c) for f, c in zip(names, cs) if not f.startswith("_extra")}
        rec["_box"] = _union([ln.box])
        rec["_conf"] = min(t.conf for t in ln.tokens)
        records.append(rec)
    labels = {f: c.label for f, c in hf if not f.startswith("_extra")}
    names = [f for f in names if not f.startswith("_extra")]
    return {"template": "single:" + "|".join(names), "kind": _kind_of(names), "comma_decimal": False, "columns": names, "labels": labels,
            "header_box": lines[hi].box, "records": records, "page_text": "".join(fix_header(x.text) for x in lines)}


def _kind_of(names: list[str]) -> str:
    s = set(names)
    if s & {"hold_qty", "available", "cost", "cur_price", "market_value"} and not s & {"side", "qty", "date", "time", "price"}:
        return "holdings"
    if s & {"order_price", "order_qty", "status"} and not s & {"amount"}:
        return "order"
    return "deal"


# ---------- 同花顺「清仓分析 / 交易记录」页 ----------

ACTIONS = {"建仓": "buy", "加仓": "buy", "买入": "buy", "减仓": "sell", "卖出": "sell", "清仓": "sell"}


def parse_closed_trades(ocr: dict) -> dict | None:
    """清仓分析页的「交易记录」：每条以动作词+日期开头，下面两行是 价格/数量/金额/费用（标签与值可能粘连或分开）。"""
    lines = group_lines(tokens_of(ocr))
    texts = [ln.text for ln in lines]
    start = next((i for i, t in enumerate(texts) if "交易记录" in t), None)
    if start is None or not any(w in "".join(texts) for w in ("清仓", "建仓")):
        return None
    head = "".join(texts[:start])
    security = None
    # 证券名在「现价」上方最近的一块纯汉字（顶部状态栏图标常被认成「三の四」一类，不是纯汉字）
    toks = [t for ln in lines[:start] for t in ln.tokens]
    price_tok = next((t for t in toks if "现价" in t.text), None)
    limit = price_tok.cy if price_tok else 1.0
    cands = [t for t in toks if t.cy < limit and re.fullmatch(r"[*A-Z一-鿿]{2,8}", re.sub(r"\s", "", t.text))
             and not re.search(r"同花顺|现价|盈亏|持股|建仓|清仓|费用|日期|更多|三", t.text)]
    if cands:
        security = re.sub(r"\s", "", max(cands, key=lambda t: t.cy).text)
    records = []
    cur: dict | None = None
    for ln in lines[start + 1:]:
        t = ln.text
        m = re.match(r"^\s*(建仓|加仓|买入|减仓|卖出|清仓)\s*((?:19|20)\d{2}-\d{2}-\d{2})?", t)
        if m:
            cur = {"action": m.group(1), "side": ACTIONS[m.group(1)], "date": m.group(2), "_lines": [t], "_boxes": [ln.box], "_conf": min(x.conf for x in ln.tokens)}
            records.append(cur)
            continue
        if cur is None or "提示" in t:
            continue
        cur["_lines"].append(t)
        cur["_boxes"].append(ln.box)
        cur["_conf"] = min([cur["_conf"]] + [x.conf for x in ln.tokens])
    out = []
    for r in records:
        body = " ".join(r["_lines"][1:])
        def grab(label: str) -> str | None:
            mm = re.search(label + r"\s*(-?[\d.,]+)", body)
            return mm.group(1) if mm else None
        if not r["date"]:
            mm = re.search(r"((?:19|20)\d{2}-\d{2}-\d{2})", body)
            r["date"] = mm.group(1) if mm else None
        out.append({"name": security, "action": r["action"], "side": r["side"], "date": r["date"], "price": grab("价格"), "qty": grab("数量"),
                    "amount": grab("金额"), "fee": grab("费用"), "_raw": r["_lines"], "_box": _union(r["_boxes"]), "_conf": r["_conf"]})
    return {"template": "ths_closed_trades", "kind": "deal", "comma_decimal": False, "records": out, "page_text": head}


# ---------- 券商 PC 版「当日委托 / 成交」：表头被裁掉的行 ----------

CODE6 = re.compile(r"^\d{6}$")
CLOCK = re.compile(r"^\d{1,2}[:：.-]\d{2}[:：]\d{2}$")


def parse_pc_rows(ocr: dict) -> dict | None:
    """表头被裁掉的券商 PC 表格：每行 代码 名称 方向 委托价 委托量 成交量 成交金额 成交均价 状态 时间（列序为通达信系客户端默认）。

    靠内容认列：最左是 6 位代码，紧跟简称；末尾是状态词和三段时间；中间的数字按「委托价、委托量、成交量、成交金额、成交均价」顺序，
    只认这五个数齐全、且成交量 × 成交均价 = 成交金额（成交量为 0 的撤单行除外）的行。至少两行这样才算该版式。
    时间列没有表头，不知道是委托时间还是成交时间，记为未知。
    """
    lines = group_lines([part for t in tokens_of(ocr) for part in explode(t)])
    records = []
    for ln in lines:
        toks = sorted(ln.tokens, key=lambda t: t.x)
        texts = [re.sub(r"\s", "", t.text) for t in toks]
        if len(toks) < 8 or not CODE6.match(texts[0]):
            continue
        name = texts[1] if len(texts) > 1 and len(CJK.findall(texts[1])) >= 2 else None
        clock_i = next((i for i in range(len(texts) - 1, 1, -1) if CLOCK.match(texts[i])), None)
        status_i = next((i for i in range(len(texts) - 1, 1, -1) if status_of(texts[i])), None)
        if name is None or status_i is None:
            continue
        side_txt = texts[2]
        nums = [parse_number(x) for x in texts[3:status_i]]
        if len(nums) != 5 or any(n is None for n in nums):
            # 「.00」这类缺整数位的零金额
            nums = [0.0 if x in (".00", ".0", "0.00") else parse_number(x) for x in texts[3:status_i]]
            if len(nums) != 5 or any(n is None for n in nums):
                continue
        order_price, order_qty, filled, amount, avg = nums
        if filled and not (avg and abs(filled * avg - amount) <= max(1.0, 0.005 * amount)):
            continue
        records.append({"code": texts[0], "name": name, "side": side_txt, "order_price": texts[3], "order_qty": texts[4],
                        "filled_qty": texts[5], "amount": texts[6], "avg_price": texts[7], "status": texts[status_i],
                        "time": texts[clock_i] if clock_i is not None else None,
                        "_box": _union([ln.box]), "_conf": min(t.conf for t in toks)})
    if len(records) < 2:
        return None
    return {"template": "pc_rows_noheader", "kind": "order", "comma_decimal": False, "columns": list(records[0].keys()), "records": records,
            "page_text": "".join(fix_header(x.text) for x in lines)}


# ---------- 没有表头的成交行：按内容认列 ----------

DATE8 = re.compile(r"^(?:19|20)\d{2}[01]\d[0-3]\d$")


def _amount_ok(p: float, q: float, a: float) -> bool:
    return abs(p * q - a) <= max(1.0, 0.0006 * q, 0.0001 * a)


def parse_rows_by_content(ocr: dict) -> dict | None:
    """表头被裁掉、版式也不是 parse_pc_rows 那种的成交截图（「20100625 600115 东方航空 证券买入 7.763 100000 776251.00」）。

    每行按内容认：8 位日期、6 位代码、简称、方向词、可选的状态词和三段时间；剩下的数字里找出「价 × 量 = 金额」成立的一组，
    认不出这组的行不收。至少两行成立才算这种版式。金额是靠算式认出来的，所以金额核对天然通过，定级还要过行情与名称核对。
    """
    lines = group_lines([part for t in tokens_of(ocr) for part in explode(t)])
    records = []
    for ln in lines:
        toks = sorted(ln.tokens, key=lambda t: t.x)
        texts = [re.sub(r"\s", "", t.text) for t in toks]
        date = next((x for x in texts if DATE8.match(x)), None)
        code = next((x for x in texts if CODE6.match(x) and x != date), None)
        side_txt = next((x for x in texts if re.search(r"[买卖]|[入出]$", x) and fix_side(x)), None)
        status = next((x for x in texts if status_of(x) and not fix_side(x)), None)
        clock = next((x for x in texts if CLOCK.match(x)), None)
        name = next((x for x in texts if len(CJK.findall(x)) >= 2 and x not in (side_txt, status)), None)
        if not (name or code) or not side_txt:
            continue
        nums = []
        for x in texts:
            if x in (date, code, clock):
                continue
            v = parse_number(x)
            if v:  # 卖出行的数量常带负号（「-1600」），按绝对值配算式，原文保留负号交给方向判断
                nums.append((x, abs(v)))
        hit = None
        for ia, (ta, a) in enumerate(nums):
            for ip, (tp, p) in enumerate(nums):
                for iq, (tq, q) in enumerate(nums):
                    if len({ia, ip, iq}) < 3 or q != int(q) or p >= a or q >= a + 1:
                        continue
                    if "." in tp and _amount_ok(p, q, a) and (hit is None or a > hit[2][1]):
                        hit = ((tp, p), (tq, q), (ta, a))
        if not hit:
            continue
        records.append({"date": date, "time": clock, "code": code, "name": name, "side": side_txt, "price": hit[0][0], "qty": hit[1][0],
                        "amount": hit[2][0], "status": status, "_box": _union([ln.box]), "_conf": min(t.conf for t in toks)})
    if len(records) < 2:
        return None
    return {"template": "rows_by_content", "kind": "deal", "comma_decimal": False, "columns": ["date", "time", "code", "name", "side", "price", "qty", "amount", "status"],
            "records": records, "page_text": "".join(fix_header(x.text) for x in lines)}
