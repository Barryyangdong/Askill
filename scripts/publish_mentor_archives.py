"""Publish verified forum snapshots to the workbench static reader."""
import argparse
from collections import defaultdict
from contextlib import closing
from html import escape
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
from urllib.parse import unquote, urlsplit
from tgb_archive_batches import archive_batches


REPO = Path(__file__).resolve().parents[1]
POLICY = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src \'self\'; base-uri \'none\'; form-action \'none\'">'
TOPIC_DATA = set("post.json replies.jsonl images.json coverage.json 人物对话.jsonl 分页来源.jsonl 分页核验.json 对话关联.json 对话复核.json 引用待核.json 相邻点名线索.json 公开对话标题.jsonl 桌面引用线索.json 截图核读样本.json 持仓截图核读样本.json".split())
RAW_LABELS = {"post.json":"主帖字段","replies.jsonl":"楼层原文","人物对话.jsonl":"对话记录","images.json":"图片清单","分页核验.json":"分页核验","引用待核.json":"待核引用"}


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def link(href, label):
    return '<a href="'+escape(href,quote=True)+'">'+escape(str(label))+'</a>'


def page(title, body):
    return ('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+POLICY+
        '<meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escape(title)+
        '</title><style>body{max-width:66rem;margin:2rem auto;padding:0 1rem;color:#18362f;font:16px/1.65 system-ui,sans-serif}a{color:#076454}li{margin:.45rem 0}small{color:#495d56}details{margin:1rem 0}summary{cursor:pointer}</style><h1>'+
        escape(title)+'</h1>'+body+'</html>')


class CheckHTML(HTMLParser):
    """Only static presentation markup from the offline catalog is publishable."""
    tags=set("html meta title style h1 h2 p b a article blockquote small details summary table tr th td br ol li".split())
    attrs={"html":{"lang"},"meta":{"charset","name","content","http-equiv"},"a":{"href"},"p":{"class"},"article":{"id"}}

    def __init__(self):
        super().__init__()
        self.links=[]
        self.ids=set()

    def handle_starttag(self, tag, attrs):
        if tag not in self.tags or any(k not in self.attrs.get(tag,set()) for k,v in attrs):
            raise ValueError(f"Unexpected markup {tag} {attrs}")
        a=dict(attrs)
        if "http-equiv" in a and a["http-equiv"]!="Content-Security-Policy":
            raise ValueError("Unexpected HTTP directive")
        if "href" in a:
            href=a["href"]
            u=urlsplit(href)
            if u.scheme not in ("","https","http") or (not u.scheme and (u.netloc or u.path.startswith("/") or "\\" in u.path)):
                raise ValueError(f"Unexpected link {href}")
            if not u.scheme:
                self.links.append((unquote(u.path),u.fragment))
        if "id" in a:
            self.ids.add(a["id"])


def install(source,target):
    target.parent.mkdir(parents=True,exist_ok=True)
    if target.exists() and os.path.samefile(source,target):
        return
    temp=target.with_name(target.name+".stage")
    temp.unlink(missing_ok=True)
    try:
        os.link(source,temp)
    except OSError:
        shutil.copy2(source,temp)
    os.replace(temp,target)


def publish(archives,destination):
    links,anchors={},{}
    def write_html(target,markup):
        parser=CheckHTML()
        parser.feed(markup)
        parser.close()
        links[target]=parser.links
        anchors[target]=parser.ids
        target.parent.mkdir(parents=True,exist_ok=True)
        if not target.exists() or target.read_text(encoding="utf8")!=markup:
            temp=target.with_suffix(".stage")
            temp.write_text(markup,encoding="utf8")
            os.replace(temp,target)

    people = {}
    batches = archive_batches(archives)
    for label, root in batches:
        base=destination/label
        stats=read(root/"核验汇总.json")["authors"]
        with closing(sqlite3.connect((root/"原帖检索.sqlite").as_uri()+"?mode=ro",uri=True)) as db:
            verified=defaultdict(list)
            for author,tid,rid,author2,body in db.execute("""
                SELECT p.author,e.tid,e.reply_id,e.other_author,e.other_body FROM dialogue_edges e
                JOIN posts p USING(tid) JOIN replies r ON r.tid=e.tid AND r.reply_id=e.reply_id
                WHERE r.is_op=1 AND e.status IN ('已核对引用','双向点名与语义已复核','点名与语义已复核')
                ORDER BY r.published, e.reply_id"""):
                verified[author].append((tid,rid,author2,body))
        for p in root.iterdir():
            if p.is_file() and p.suffix in (".sqlite",".json"):
                install(p,base/p.name)
            if p.is_file() and p.suffix==".html":
                s=p.read_text(encoding="utf8")
                for target_label, target_root in batches:
                    s=s.replace("../"+target_root.name+"/","../"+target_label+"/")
                s=s.replace('<a href="../../tools/tgb_archive.py">tgb_archive.py</a>','tgb_archive.py')
                write_html(base/p.name,s.replace('<meta charset="utf-8">','<meta charset="utf-8">'+POLICY,1))
        for p in (root/"OCR").glob("*.json"):
            if not re.fullmatch(r"[a-f0-9]{64}",p.stem):
                raise ValueError(p)
            install(p,base/"OCR"/p.name)
        for author,summary in stats.items():
            person=root/author
            uid=str(read(person/"账号信息.json")["user_id"])
            if not uid.isdigit():raise ValueError(uid)
            person_id="tgb-"+uid
            prefix="../"+label+"/"+author+"/"
            info=[]
            located={}
            for p in person.glob("*.json"):
                install(p,base/author/p.name)
            for p in (person/"作者目录").glob("*.json"):
                install(p,base/author/"作者目录"/p.name)
            for postfile in person.glob("*/post.json"):
                topic=postfile.parent
                record=read(postfile)
                if record["author"]!=author or record["tid"]!=topic.name:raise ValueError(postfile)
                sub=base/author/topic.name
                for asset in (topic/"images").glob("*"):
                    if not re.fullmatch(r"[0-9a-f]{64}\.(jpg|jpeg|png|gif|webp)",asset.name):raise ValueError(asset)
                    install(asset,sub/"images"/asset.name)
                for filename in TOPIC_DATA:
                    if (topic/filename).is_file():install(topic/filename,sub/filename)
                files=" · ".join(link(prefix+topic.name+"/"+f,txt) for f,txt in RAW_LABELS.items() if (topic/f).is_file())
                item=link(prefix+topic.name+"/阅读.html",record["title"])
                info.append((record["date"],f'<li>{escape(record["date"])}　{item}<br><small>{files}</small></li>'))
                for p in topic.glob("*.html"):
                    if not re.fullmatch(r"阅读|回复\d+",p.stem):raise ValueError(p)
                    s=p.read_text(encoding="utf8").replace('<meta charset="utf-8">','<meta charset="utf-8">'+POLICY,1)
                    s=s.replace("</h1>","</h1>"+link("../../../people/"+person_id+".html",author+"的主帖目录")+" · ",1)
                    write_html(sub/p.name,s)
                    for key in anchors[sub/p.name]:located[topic.name,key]=prefix+topic.name+"/"+p.name+"#"+key
            conversations=[]
            for tid,rid,other,words in verified[author]:
                href=located[tid,"r"+rid]
                conversations.append("<li>"+link(href,(other or "")+"　"+" ".join((words or "配图").split())[:100])+"</li>")
            body=(link("index.html","全部人物")+" · "+link("../"+label+"/核验汇总.json","核验汇总")+" · "+
                 link(prefix+"账号信息.json","账号来源")+f'<p>公开主帖 {len(info)} 篇，楼主回复 {summary["author_replies"]:,} 条。原帖阅读页内可以打开配图和 OCR。</p>')
            if conversations:
                body+=f"<details><summary>已核对的对话（{len(conversations)} 组）</summary><ol>"+"".join(conversations)+"</ol></details>"
            body+=f'<p>待核候选 {summary.get("candidate_edges",0)} 条，原楼层未定位 {summary.get("unresolved",0)} 条，未取回图源 {summary.get("image_failures",0)} 个。</p>'
            body+="<h2>主帖</h2><ol>"+"".join(item for _,item in sorted(info))+"</ol>"
            name, sections = people.setdefault(person_id, (author, []))
            sections.append(body)
    directory = []
    for person_id, (name, sections) in people.items():
        write_html(destination/"people"/(person_id+".html"),page(name+"的原帖档案","".join(sections)))
        directory.append("<li>"+link(person_id+".html",name)+"</li>")
    write_html(destination/"people"/"index.html",page("淘股吧人物原帖档案","<ol>"+"".join(directory)+"</ol>"))
    for p,refs in links.items():
        for name,anchor in refs:
            target=(p.parent/name).resolve() if name else p
            if not target.is_relative_to(destination) or not target.is_file() or (anchor and anchor not in anchors.get(target,set())):
                raise ValueError(f"Broken archive link in {p}: {name}#{anchor}")
    print(f"Published {len(directory)} authors and verified {sum(map(len,links.values()))} local links.",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archives",type=Path,help="包含淘股吧原帖或淘股吧原帖-batchN 的目录")
    parser.add_argument("--destination",type=Path,default=REPO/"desktop/public/mentor-archives")
    args=parser.parse_args()
    publish(args.archives.resolve(),args.destination.resolve())
