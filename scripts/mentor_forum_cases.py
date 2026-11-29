"""Join reviewed, dated author statements to the preceding Shanghai index session."""
from collections import defaultdict
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
INDEX_FILE = ROOT / "data" / "mentor_shanghai_daily.json"
SOURCE_FILE = ROOT / "mentor_forum_case_sources.json"


class ForumLessons:
    def __init__(self):
        data = json.loads(INDEX_FILE.read_text(encoding="utf8"))
        if data["symbol"] != "sh000001":
            raise ValueError("Unexpected index")
        self.bars = data["bars"]
        sessions = [row[0] for row in self.bars]
        if sorted(set(sessions)) != sessions:
            raise ValueError("Invalid session sequence")
        self.offsets = {day: i for i, day in enumerate(sessions)}
        self.urls = data["yearUrls"]
        self.sources = defaultdict(list)
        for source in json.loads(SOURCE_FILE.read_text(encoding="utf8")):
            self.sources[source["mentorId"]].append(source)

    def build(self, mentor_id, quotes):
        by_url = {q["url"]: q for q in quotes if q.get("origin") != "secondary"}
        cases = []
        dates = set()
        for source in self.sources[mentor_id]:
            answer = by_url[source["answerUrl"]]
            excerpt = source["excerpt"]
            published = answer["date"]
            target = published[:10]
            # A later recollection or a holiday must never silently be shifted to a session.
            i = self.offsets.get(target)
            if i is None or i < 21 or target in dates or not excerpt or excerpt not in answer["text"]:
                raise ValueError(f"Unverifiable or duplicate {mentor_id} lesson: {target}, {answer['source']}")
            dates.add(target)
            previous, opening, close, high, low = self.bars[i-1]
            def change(n):
                return round((close / self.bars[i-1-n][2] - 1) * 100, 2)
            provenance = f"腾讯行情 · 上证指数 000001 · {previous} 日线 · {self.urls[previous[:4]]}"
            metrics = [dict(key=key, label=label, value=value, unit="点", definition="上证综合指数日线点位。", source=provenance)
                       for key, label, value in (("indexOpen","上证开盘",opening), ("indexHigh","上证最高",high),
                                                ("indexLow","上证最低",low), ("indexClose","上证收盘",close)) if value is not None]
            action = source["action"]
            if action not in ("open","no_open"):
                raise ValueError(f"Unsupported action: {action}")
            if action == "no_open" and published < target+" 15:00":
                raise ValueError(f"Full-session inactivity reported before the close: {published}")
            if action == "open" and published < target+" 09:25":
                raise ValueError(f"Buy reported before the opening auction: {published}")
            post = dict(title=answer["source"], url=answer["url"], archivePath=answer["archivePath"])
            item = dict(id=f"forum-{target}", date=previous, nextDate=target, evidenceType="author_post",
                        prompt="站在这一天收盘时，你判断他下一交易日会买入吗？请写下依据，以及会让你改变判断的条件。",
                        holdingCount=None, positionPct=None, market=dict(pct=change(1), d5=change(5), d20=change(20)),
                        scene=dict(asOf=previous+"T15:00:00+08:00", metrics=metrics,
                                   missing=[dict(label="个人账户持仓",reason="本案例未核验该日收盘时的完整账户持仓。")]),
                        reveal=dict(action=action, publishedAt=published, summary="本人当日发帖记录："+excerpt,
                                    sources=[f"{published} · {answer['source']}（本人自述）"], sourcePosts=[post]))
            if source.get("contextUrl"):
                q = by_url[source["contextUrl"]]
                if q["date"] > previous+" 15:00":
                    raise ValueError(f"Future context in {mentor_id} {target}")
                text = source.get("contextExcerpt") or q["text"]
                if text not in q["text"]:
                    raise ValueError("Context excerpt mismatch")
                item["context"] = {k:q[k] for k in ("date","url","archivePath","source")} | {"text":text}
            cases.append(item)
        return sorted(cases,key=lambda c:c["date"])

    def attach(self, pack):
        cases = self.build(pack["id"], pack["quotes"])
        base = pack["version"].split("-cases-")[0]
        signature = hashlib.sha256(json.dumps(cases, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
        pack.update(cases=cases, version=base+"-cases-"+signature[:12] if cases else base)
