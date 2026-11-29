import json
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from urllib.parse import unquote

from import_tgb_mentor_archives import build
from publish_mentor_archives import publish


def dump(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf8")


class ArchiveImportTests(unittest.TestCase):
    def test_unlisted_accounts_publish_without_curated_material(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "inputs"
            batch = root / "淘股吧原帖-batch22"
            target = Path(temp) / "project"
            batch.mkdir(parents=True)
            authors = {}
            with closing(sqlite3.connect(batch / "原帖检索.sqlite")) as db, db:
                db.executescript("""
                    CREATE TABLE posts(tid TEXT,author TEXT,user_id TEXT,title TEXT,published TEXT,
                      body TEXT,url TEXT,source_json TEXT);
                    CREATE TABLE replies(tid TEXT,reply_id TEXT,is_op INTEGER,published TEXT);
                    CREATE TABLE dialogue_edges(tid TEXT,reply_id TEXT,other_reply_id TEXT,
                      other_author TEXT,other_body TEXT,status TEXT);
                    CREATE TABLE images(tid TEXT,reply_id TEXT,sequence INTEGER,kind TEXT);
                """)
                for uid, first_flag in (("990001", "Y"), ("990002", "N")):
                    author = "样本"+uid
                    tid = "sample"+uid
                    topic = batch / author / tid
                    topic.mkdir(parents=True)
                    dump(topic.parent / "账号信息.json", {"user_id": uid, "author": author})
                    dump(topic / "post.json", {"tid": tid, "author": author, "title": "样本",
                                              "date": "2020-05-06"})
                    (topic / "阅读.html").write_text('<html><meta charset="utf-8"><h1>样本</h1></html>', encoding="utf8")
                    authors[author] = {"author_replies": 0}
                    db.execute("INSERT INTO posts VALUES(?,?,?,?,?,?,?,?)",
                               (tid, author, uid, "样本", "20-05-06 18:00", "这是该帖保存的文字。",
                                "https://m.tgb.cn/a/"+tid, json.dumps({"firstFlag":first_flag})))
            dump(batch / "核验汇总.json", {"authors": authors})
            build(root, target)
            public = target / "desktop/public"
            publish(root, public / "mentor-archives")
            for uid in ("990001", "990002"):
                pack = json.loads((target / "knowledge/mentors" / f"tgb-{uid}.json").read_text(encoding="utf8"))
                self.assertEqual(pack["methods"], [])
                self.assertEqual(pack["cases"], [])
                for path in pack["archiveResources"].values():
                    self.assertTrue((public / path.lstrip("/")).is_file())
                if uid == "990001":
                    self.assertEqual(pack["sourceExercises"][0]["quoteUrl"], pack["quotes"][0]["url"])
                    self.assertTrue((public / unquote(pack["quotes"][0]["archivePath"]).lstrip("/")).is_file())
                else:
                    self.assertEqual(pack["sourceExercises"], [])
                    self.assertEqual(pack["quotes"], [])
                    evidence = target / "knowledge/mentors/evidence" / f"tgb-{uid}.json"
                    self.assertEqual(json.loads(evidence.read_text(encoding="utf8"))[0]["origin"], "secondary")


if __name__ == "__main__":
    unittest.main()
