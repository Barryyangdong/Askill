"""Export editorial method summaries and links into a separate public source tree."""
from __future__ import annotations

import argparse
from datetime import date
import json
from pathlib import Path
import re
from urllib.parse import urlsplit


def write_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def article(url: str) -> str:
    parts = urlsplit(url)
    if (parts.scheme != "https" or parts.netloc not in {"m.tgb.cn", "www.tgb.cn"}
            or not re.fullmatch(r"/a/[A-Za-z0-9-]+", parts.path) or parts.query not in {"", "type=hot", "type=new"}
            or not re.fullmatch(r"[A-Za-z0-9-]*", parts.fragment)):
        raise ValueError(f"Unsupported public article URL: {parts.netloc}")
    return url


def public_cases(pack: dict) -> list[dict]:
    """Keep dated self-reports and market facts without reproducing the posts."""
    result = []
    for case in pack["cases"]:
        if case.get("evidenceType") != "author_post":
            continue
        reveal = case["reveal"]
        posts = reveal.get("sourcePosts", [])
        if not posts or not reveal.get("publishedAt") or reveal["action"] not in {"open", "no_open"}:
            continue
        links = [article(post["url"]) for post in posts]
        action = "提到有新开操作" if reveal["action"] == "open" else "明确提到未新开"
        public = {key: case[key] for key in ("id", "date", "nextDate", "evidenceType", "market")}
        public.update(prompt="先根据当日收盘行情记录自己的判断和改判条件，再核对此人的公开自述。",
                      holdingCount=None, positionPct=None,
                      reveal=dict(action=reveal["action"], publishedAt=reveal["publishedAt"],
                                  summary=f"作者公开自述{action}。这条记录只核对有无新开，依据可在原站查看。",
                                  sources=["作者公开自述 · 短线王整理"],
                                  sourcePosts=[dict(title="查看公开自述", url=link) for link in links]))
        if case.get("scene"):
            scene = case["scene"]
            public["scene"] = dict(asOf=scene["asOf"], metrics=[
                {key: metric[key] for key in ("key", "label", "value", "unit", "definition", "source")}
                for metric in scene["metrics"]
            ], missing=scene["missing"])
        result.append(public)
    return result


def public_checks(rule: dict) -> list[dict]:
    formed = max(item["date"][:10] for item in rule["sources"])
    checks = []
    for check in rule.get("checks", []):
        before, after = check["input"], check["outcome"]
        if before["date"][:10] <= formed or before["date"] >= after["date"] or before["url"] == after["url"]:
            continue
        branch = rule["branches"][check["branch"]]
        checks.append(dict(date=before["date"], question=check["question"], expected=branch["expected"],
                           observed=check["observed"],
                           result="unknown" if check["actual"] == "unknown" else
                           "supported" if check["actual"] == branch["outcome"] else "counter",
                           sources=[dict(date=item["date"], url=article(item["url"]), title=title, text=title, role=role)
                                    for item, title, role in ((before, "公开预案", "principle"),
                                                              (after, "公开复盘", "action"))]))
    return checks


def export(repo: Path, output: Path, catalog_url: str) -> None:
    source = (repo / "knowledge/mentors").resolve()
    public = (output / "knowledge/mentors").resolve()
    if public == source or public.is_relative_to(source) or source.is_relative_to(public):
        raise ValueError("Export into a separate tree to preserve local profiles")
    conditions = json.loads(Path(__file__).with_name("public_mentor_conditions.json").read_text(encoding="utf-8"))
    catalog = ["# 人物方法与公开来源", "",
               "这里列出短线王归纳的方法、观察条件和参考资料。原帖链接指向作者发布内容的平台。", ""]
    for book_path in sorted((source / "playbooks").glob("*.json")):
        ident = book_path.stem
        pack = json.loads((source / book_path.name).read_text(encoding="utf-8"))
        book = json.loads(book_path.read_text(encoding="utf-8"))
        if not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", ident) or ident != book["mentorId"] or ident != pack["id"]:
            raise ValueError("Invalid profile identity")
        url = f"{catalog_url}#{ident}"
        catalog += [f"## {ident}", "", f"**{pack['name']}**", ""]
        rules = []
        readings = []
        dates = []
        for rule in book["rules"]:
            sources = [(date.fromisoformat(s["date"][:10]).isoformat(), article(s["url"])) for s in rule["sources"]]
            if not sources:
                raise ValueError(f"Missing source links for {ident}")
            dates.extend(stamp for stamp, _ in sources)
            trigger, reversal = conditions["primary"][rule["id"]]
            rules.append(dict(title=rule["title"], condition=trigger, observation=rule["logic"],
                              limits=rule["limits"], reversal=reversal, sourceLinks=[dict(date=d,url=s) for d,s in sources]))
            checks = public_checks(rule)
            readings.append(dict(id=rule["id"], title=rule["title"], observation=rule["logic"], checks=checks,
                                 purpose=rule["purpose"], url=url, limits=rule["limits"], window=rule["window"],
                                 reading=dict(question=rule["question"], dimensions=rule["reading"]["dimensions"],
                                              basis="secondary")))
            links = "、".join(f"[{stamp} 的公开记录]({link})" for stamp, link in sources)
            catalog += [f"### {rule['title']}", "", trigger, "", rule["logic"], "", reversal, "",
                        rule["limits"], "", links, ""]
        for method in pack["methods"]:
            trigger, observation, reversal = conditions["supplements"][method["id"]]
            link = article(method["quoteUrl"])
            stamp = date.fromisoformat(method["quoteDate"][:10]).isoformat()
            dates.append(stamp)
            rules.append(dict(title=method["title"], condition=trigger, observation=observation, reversal=reversal,
                              sourceLinks=[dict(date=stamp,url=link)]))
            catalog += [f"### {method['title']}", "", trigger, "", observation, "", reversal, "",
                        f"[{stamp} 的公开记录]({link})", ""]
        if ident == "ghzw":
            # This MIT-licensed editorial dossier has its own stable source and attribution in NOTICE.
            ref = pack["referenceProfile"]
            url = ref["url"]
            if not url.startswith("https://github.com/wbh604/UZI-Skill/blob/"):
                raise ValueError("Expected the published UZI-Skill dossier")
            dates.append(date.fromisoformat(ref["asOf"]).isoformat())
            rules = [{key: item[key] for key in ("title", "condition", "observation", "weight")}
                     for item in ref["rules"]]
            for rule in rules:
                rule["reversal"] = ref["invalidation"]
                rule["sourceLinks"] = [dict(date=ref["asOf"],url=url)]
            for entry in book["referenceReadings"]:
                readings.append({key: entry[key] for key in
                                 ("id", "title", "purpose", "url", "observation", "limits", "reading")})
            catalog += [f"[Float Future 的人物资料整理]({url})", ""]
        if not readings or not dates:
            raise ValueError(f"Missing editorial methods for {ident}")
        reference = dict(source="Float Future 人物资料整理" if ident == "ghzw" else "短线王方法整理及原文链接",
                         asOf=max(dates), url=url, scope="根据公开资料归纳的观察方法。",
                         metrics=[], rules=rules, invalidation=rules[0]["reversal"])
        cases = public_cases(pack)
        profile = dict(id=ident, name=pack["name"], version="public-methods-2",
                       summary=readings[0]["observation"], quotes=[], methods=[], cases=cases, referenceProfile=reference)
        if cases:
            catalog += ["### 可回放的历史记录", "",
                        "案例记录的是作者公开自述的行动。请按各案例的行情覆盖范围比较。", ""]
            for case in sorted(cases, key=lambda item: item["date"]):
                link = case["reveal"]["sourcePosts"][0]["url"]
                catalog.append(f"- {case['date']} 收盘，{case['nextDate']} 的操作记录。[原站公开自述]({link})")
            catalog.append("")
        if "displayOrder" in pack:
            profile["displayOrder"] = pack["displayOrder"]
        write_json(public / book_path.name, profile)
        write_json(public / "playbooks" / book_path.name, dict(mentorId=ident, edition=profile["version"],
                   rules=[], episodes=[], referenceReadings=readings))
    catalog_path = output / "docs/mentor-method-sources.md"
    catalog_path.parent.mkdir(parents=True, exist_ok=True)
    catalog_path.write_text("\n".join(catalog), encoding="utf-8", newline="\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--catalog-url", required=True, help="Published URL of docs/mentor-method-sources.md")
    args = parser.parse_args()
    export(args.repo, args.output, args.catalog_url)
