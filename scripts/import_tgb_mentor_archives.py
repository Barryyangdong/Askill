"""Build mentor packs and attributable image/dialogue evidence from verified local forum archives."""
import argparse
from collections import Counter, defaultdict
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import sqlite3
from urllib.parse import quote

from mentor_forum_cases import ForumLessons
from tgb_archive_batches import archive_batches


PROJECT = Path(__file__).resolve().parents[1]
CHECKED = {"已核对引用", "点名与语义已复核", "双向点名与语义已复核"}
READINGS = PROJECT / "scripts/data/tgb_mentor_readings.json"


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    tmp.replace(path)


def stamp(value):
    return datetime.strptime(value, "%y-%m-%d %H:%M").strftime("%Y-%m-%d %H:%M")


def attributed_material(text, post, rid):
    if re.search(r"\[quote\]|原[帖贴]由.{1,40}在20\d\d|原创\s*[:：].{1,40}\s+20\d\d", text, re.I):
        return "正文含署名引文"
    if not rid:
        listing = json.loads(post["source_json"])
        if listing.get("firstFlag") == "N" or re.search(r"(?:转载|转帖|转发)[：:\s]|^[（(【\[]转[）)】\]]",post["title"]):
            return "非首发或标注转载的材料"
    if re.search(r"(?:^|\n)\s*(?:每经记者|[\u4e00-\u9fff]{0,8}报记者|新华社.{0,18}电|新华网.{0,18}电|来源\s*[:：]|作者\s*[:：]|基本信息：日期股票名称股票代码)|^[\s\S]{0,60}(?:涨幅偏离值[:：]|转载的，摘抄自|证券分析师发表)",text[:650]):
        return "带新闻署名、报告来源或行情公告的材料"
    if not rid and post["tid"] in {"1ykuYhW0yxS"}:
        return "作者转录的机构评论"
    return None


def signed_answer_tail(body, edges):
    # Only split a single signed citation that contains its verified original verbatim.
    if len(edges) != 1 or len(re.findall(r"原创\s*[:：]|原[帖贴]由",body)) != 1:
        return ""
    original = (edges[0]["other_body"] or "").strip()
    if not original or body.count(original) != 1:
        return ""
    prefix, _, tail = body.partition(original)
    if not re.search(r"原创\s*[:：]|原[帖贴]由",prefix) or not re.match(r"^[^\S\n]*\n",tail):
        return ""
    return re.sub(r"^(?:\s*[-=—]{3,}\s*)+", "", tail.strip()).strip()


def read_archive(root, batch, people):
    db = sqlite3.connect((root/"原帖检索.sqlite").resolve().as_uri()+"?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    posts = {p["tid"]:p for p in db.execute("SELECT * FROM posts ORDER BY tid")}
    replies = {(r["tid"], r["reply_id"]):r for r in db.execute("SELECT * FROM replies ORDER BY tid,CAST(reply_id AS INTEGER)")}
    anchors = {}
    for tid, post in posts.items():
        person = people[post["user_id"]]
        person["name"] = post["author"]
        person["postCount"] += 1
        person["topics"][tid] = post
        directory = root/post["author"]/tid
        prefix = "/mentor-archives/"+batch+"/"+quote(post["author"])+"/"+tid+"/"
        anchors[tid,None] = prefix+quote("阅读.html")
        for page in directory.glob("*.html"):
            for rid in re.findall(rb'<article id="r(\d+)"',page.read_bytes()):
                rid = rid.decode()
                anchors[tid,rid] = prefix+quote(page.name)+"#r"+rid
    supplemental = defaultdict(list)
    for event in db.execute("SELECT * FROM dialogue_edges ORDER BY tid,reply_id,other_reply_id"):
        if event["status"] in CHECKED:
            supplemental[event["tid"],event["reply_id"]].append(event)
    pictures = defaultdict(list)
    for image in db.execute("SELECT * FROM images WHERE kind='配图' ORDER BY tid,reply_id,sequence"):
        pictures[image["tid"],image["reply_id"]].append(image)

    def add(tid, rid, row):
        post = posts[tid]
        is_own_topic = row["user_id"] == post["user_id"]
        date = stamp(row["published"])
        tag = f"《{post['title']}》"+(f" · 回复 {rid}" if rid else " · 主帖")
        url = row["source_url"] if rid else post["url"]
        if rid:
            url += "#gtgioMsg"+rid
        common = dict(date=date,source=tag,url=url,archivePath=anchors[tid,rid],tid=tid,replyId=rid)
        person = people.get(row["user_id"])
        context_owner = people[post["user_id"]]
        if person:
            if rid: person["ownReply" if is_own_topic else "crossReply"] += 1
            # Body is the source as published. Leave quoted passages inside it intact.
            text = row["body"].strip() if row["body"] else ""
            attribution = attributed_material(text,post,rid) if text else None
            if attribution:
                person["sidecar"].append(dict(common,origin="secondary",kind="record",
                    source=f"{tag} · {attribution}",text=f"由{row['author']}发布；{attribution}。\n{text}"))
                if attribution=="正文含署名引文":
                    answer=signed_answer_tail(text,supplemental[tid,rid])
                    if answer:
                        person["quotes"].append(dict(common,text=answer,source=tag+" · 核对引文后的楼主答复"))
            elif text:
                person["quotes"].append(dict(common,text=text))
            else:
                person["sidecar"].append(dict(common,origin="secondary",kind="record",
                    text=f"归档说明：{row['author']}在此发布的记录没有可提取的正文。正文配图 {len(pictures[tid,rid])} 项。"))
        for e in supplemental[tid,rid]:
            if not person:
                continue
            q = e["other_body"] or ""
            answer = signed_answer_tail(row["body"] or "",supplemental[tid,rid]) or row["body"] or ""
            pid = e["other_reply_id"]
            dialog = dict(common,questionAuthor=e["other_author"],answerAuthor=row["author"],question=q,
                answer=answer,questionReplyId=pid,answerReplyId=rid,basis=e["evidence"],status=e["status"])
            if (tid,pid) in anchors:
                dialog["questionArchivePath"] = anchors[tid,pid]
            person["dialogues"].append(dialog)
            person["sidecar"].append(dict(dialog,origin="secondary",kind="dialogue",
                text=f"对方原话（{e['other_author']}，楼层 ID {pid}）\n{q}\n{row['author']}的回复（楼层 ID {rid}）\n{answer}"))
        for image in pictures[tid,rid]:
            sha = image["sha256"]
            file = root/"OCR"/(sha+".json") if sha else None
            lines = []
            if file and file.is_file():
                lines = [x["text"] for x in json.loads(file.read_text(encoding="utf8")).get("lines",[])]
            note = "图中文字（OCR）：\n"+"\n".join(lines) if lines else "图片已保存，OCR 未读出文字。" if image["local_path"] else "图源未取回。"
            im_path = "/mentor-archives/"+batch+"/"+quote(image["local_path"]) if image["local_path"] else None
            item = dict(common,kind="image",origin="secondary",text=f"{row['author']}发布的配图。{note}",
                source=f"{tag} · {row['author']}配图 {image['sequence']+1}",imageUrl=image["url"],sha256=sha,imagePath=im_path)
            context_owner["sidecar"].append(item)
            if person and person is not context_owner:
                person["sidecar"].append(item)
    for tid, post in posts.items():
        add(tid,None,post)
    for (tid,rid), reply in replies.items():
        add(tid,rid,reply)
    db.close()


def editor_material(ident, reading, quotes, topics):
    by_url = {q["url"]: q for q in quotes}
    exercises = list(reading.get("sourceExercises", []))
    if not exercises and quotes:
        # Start with the first substantial primary post, then fall back to a reply.
        source = min(quotes, key=lambda q: (len(q["text"]) < 30, bool(q["replyId"]), q["date"], q["url"]))
        exercises.append({"prompt": "在这篇原帖中，作者怎样描述自己的判断及依据？", "quoteUrl": source["url"]})
    methods = []
    for method in reading.get("methods", []):
        source = by_url.get(method["quoteUrl"])
        if source is None:
            raise ValueError(f"{ident} 方法卡缺少可核验的本人原话：{method['quoteUrl']}")
        key = source["replyId"] or source["tid"]
        methods.append({**method, "id": f"reading-{key.lower()}", "quoteDate": source["date"]})
    if any(not ex.get("prompt") or ex.get("quoteUrl") not in by_url for ex in exercises):
        raise ValueError(f"{ident} 原帖练习缺少问题或本人原文")
    featured = topics.get(reading.get("featuredTopic"))
    if featured is None and topics:
        featured = min(topics.values(), key=lambda p: (p["published"], p["tid"]))
    return methods, exercises, featured


def build(archive_root, output_root):
    batches = archive_batches(archive_root)
    readings = json.loads(READINGS.read_text(encoding="utf8"))
    people = {}
    for _, root in batches:
        for file in sorted(root.glob("*/账号信息.json")):
            account = json.loads(file.read_text(encoding="utf8"))
            uid = str(account["user_id"])
            if not re.fullmatch(r"[0-9]+", uid):
                raise ValueError(f"无效的淘股吧账号 ID：{file}")
            if uid not in people:
                people[uid] = dict(quotes=[], sidecar=[], dialogues=[], topics={}, postCount=0, ownReply=0, crossReply=0)
            people[uid].update(name=account["author"], account=account)
    for batch, root in batches:
        read_archive(root, batch, people)
    lessons = ForumLessons()
    for uid, person in sorted(people.items()):
        ident = "tgb-"+uid
        author = person["name"]
        reading = readings.get(ident, {})
        quotes = sorted(person["quotes"], key=lambda q: (q["date"], q["url"]), reverse=True)
        methods, exercises, featured = editor_material(ident, reading, quotes, person["topics"])
        summary = reading.get("summary") or f"收录{author}的公开主帖 {person['postCount']} 篇、帖内本人回复 {person['ownReply']} 条，可按原帖时间核对。"
        evidence = person["sidecar"]
        kinds = Counter(e["kind"] for e in evidence)
        metrics = [("公开主帖",person["postCount"]),("帖内楼主回复",person["ownReply"]),("核对的对话",kinds["dialogue"]),("关联配图条目",kinds["image"])]
        digest = hashlib.sha256()
        for collection in (quotes,evidence):
            for row in collection:
                digest.update(json.dumps(row,ensure_ascii=False,sort_keys=True).encode())
        resources = dict(home=f"/mentor-archives/people/{ident}.html", dialogues=f"/mentor-dialogues/{ident}.json")
        digest.update(json.dumps([summary, methods, exercises, resources], ensure_ascii=False, sort_keys=True).encode())
        account = person["account"]
        reference = (dict(source=featured["title"], url=featured["url"], asOf=stamp(featured["published"])[:10])
                     if featured else dict(source=author+"的账号资料", url=account["source"], asOf=account["verified_at"][:10]))
        pack = dict(id=ident,name=author,version="tgb-"+digest.hexdigest()[:12],summary=summary,
            archiveEvidence=True,validationSummary="逐帖核验作者账号与原始楼层 ID。对话和配图保留各自来源。",
            archiveResources=resources,sourceExercises=exercises,
            referenceProfile=dict(**reference,
                scope=summary,metrics=[],rules=[],invalidation="请以对应原帖的日期、楼层和配图核对当时的说法。"),
            behavior=dict(title="公开记录的收录范围",scope="本人开的公开主帖与可定位的相关交流",
                source="淘股吧公开分页与楼层 ID",interpretation=summary,
                metrics=[dict(label=k,value=str(v),comparison="本次归档") for k,v in metrics]),
            quotes=quotes,methods=methods,cases=[])
        mentors=output_root/"knowledge"/"mentors"
        lessons.attach(pack)
        write(mentors/"evidence"/(ident+".json"),evidence)
        write(output_root/"desktop"/"public"/"mentor-dialogues"/(ident+".json"),person["dialogues"])
        write(mentors/(ident+".json"), pack)
        print(author,ident,*[v for _,v in metrics],len(quotes),flush=True)


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive-root", type=Path, default=PROJECT.parent/"outputs")
    parser.add_argument("--output-root", type=Path, default=PROJECT, help="目标工作台目录")
    args = parser.parse_args()
    build(args.archive_root, args.output_root)
