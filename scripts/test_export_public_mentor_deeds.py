import json
import runpy
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mentor_data_common import Names  # noqa: E402

exporter = runpy.run_path(str(Path(__file__).with_name("export_public_mentor_deeds.py")))
SHA = "a" * 64


def write(path: Path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf8")


def read(path: Path):
    return [json.loads(line) for line in path.read_text(encoding="utf8").splitlines()]


class ExportPublicDeedsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.source, self.destination = root / "src", root / "out"
        deal = {"date": "2017-03-01", "time": "09:31:02", "code": "603960", "name_that_day": "克来机电",
                "name_on_image": "克来机电", "side": "buy", "price": 30.1, "qty": 1000, "amount": 30100,
                "fee": 5, "source": "deal-image", "image_sha": SHA, "verify": "A", "business": "stock",
                "checks": {"ocr_conf_min": 0.9, "notes": [], "price_in_range": {"ok": True}}}
        untimed = {**deal, "time": None, "verify": "B"}
        write(self.source / "tuixue" / "trades.jsonl", [
            deal, {**deal, "image_sha": "b" * 64},  # the same trade seen in a second image
            untimed, {**untimed, "image_sha": "c" * 64},  # two untimed trades from two images stay apart
            {**untimed, "image_sha": "c" * 64},  # …but a repeat inside the same image does not
            {"date": "bad"},
        ])
        write(self.source / "tuixue" / "positions.jsonl", [
            {"date": "2017-03-02", "code": "603960", "name_that_day": "克来机电", "qty": 1000, "cost": 30.1,
             "market_value": 31000, "image_sha": SHA, "checks": {"template": "x"}}])
        posts = [{"published_at": f"2017-03-01T1{i}:00", "topic_title": "实盘", "text": "说" * (10 + i),
                  "source_url": f"https://www.tgb.cn/a/x/{i}", "body_status": "full"} for i in range(5)]
        posts += [
            {"published_at": "2017-03-01T09:00", "topic_title": "实盘", "text": "长" * 400, "source_url": None, "body_status": "full"},
            {"published_at": "2017-03-05T10:00", "topic_title": "闲聊", "text": "这天没有成交", "source_url": "https://www.tgb.cn/a/y", "body_status": "full"},
            {"published_at": "2017-03-02T10:00", "topic_title": "实盘", "text": "[quote]别人[/quote]" + "持" * 300 + "［图片］",
             "source_url": "https://www.tgb.cn/a/z", "body_status": "full"},
        ]
        write(self.source / "tuixue" / "posts.jsonl", posts)
        write(self.source / "tuixue" / "images.jsonl", [{"sha": SHA, "file": "/Users/someone/pics/one.png"}])
        self.summary = exporter["export"](self.source, self.destination, ["tuixue", "tgb-0"])
        self.out = self.destination / "tuixue"

    def tearDown(self):
        self.tmp.cleanup()

    def test_trades_and_positions_keep_only_page_fields(self):
        trades = read(self.out / "trades.jsonl")
        self.assertEqual(len(trades), 3)
        self.assertEqual(trades[0], {"date": "2017-03-01", "time": "09:31:02", "code": "603960", "name_that_day": "克来机电",
                                     "side": "buy", "price": 30.1, "qty": 1000, "amount": 30100, "business": "stock",
                                     "source": "deal-image", "verify": "A"})
        self.assertEqual(read(self.out / "positions.jsonl"),
                         [{"date": "2017-03-02", "code": "603960", "name_that_day": "克来机电", "qty": 1000}])
        self.assertEqual(self.summary, {"tuixue": {"trades": 3, "positions": 1, "posts": 4}})

    def test_posts_are_short_linked_excerpts_on_trade_days_only(self):
        posts = read(self.out / "posts.jsonl")
        self.assertEqual([p["published_at"][:10] for p in posts], ["2017-03-01"] * 3 + ["2017-03-02"])
        self.assertTrue(all(p["source_url"].startswith("https://") for p in posts))
        self.assertTrue(all(len(p["text"]) <= 161 for p in posts))
        self.assertTrue(posts[-1]["text"].startswith("持") and posts[-1]["text"].endswith("…"))
        self.assertNotIn("别人", posts[-1]["text"])

    def test_nothing_points_at_local_files(self):
        self.assertFalse((self.out / "images.jsonl").exists())
        for name in ("trades.jsonl", "positions.jsonl", "posts.jsonl"):
            body = (self.out / name).read_text(encoding="utf8")
            self.assertNotIn("/Users/", body)
            self.assertNotIn(SHA, body)

    def test_published_tables_match_the_exporter(self):
        """The committed tables carry only the fields the exporter writes."""
        repo = Path(__file__).resolve().parents[1] / "knowledge" / "mentors" / "deeds"
        allowed = {"trades.jsonl": {"date", "time", "code", "name_that_day", "name_on_image", "side", "price", "qty", "amount",
                                    "business", "source", "verify", "checks"},
                   "positions.jsonl": {"date", "code", "name_that_day", "name_on_image", "qty"},
                   "posts.jsonl": {"published_at", "topic_title", "text", "source_url", "body_status"}}
        files = list(repo.glob("*/*.jsonl"))
        self.assertTrue(files)
        for path in files:
            for row in read(path):
                self.assertLessEqual(set(row), allowed[path.name], path)
                if path.name == "posts.jsonl":
                    self.assertTrue(row["source_url"].startswith("https://"))
                    self.assertLessEqual(len(row["text"]), 161)

    def test_published_names_are_the_ones_used_that_day(self):
        """name_that_day follows the name table: a corrected date there has to reach these rows too."""
        names = Names(all_names_path=Path("/nonexistent"))
        repo = Path(__file__).resolve().parents[1] / "knowledge" / "mentors" / "deeds"
        for path in [*repo.glob("*/trades.jsonl"), *repo.glob("*/positions.jsonl")]:
            for row in read(path):
                known = names.name_on(row["code"], row["date"]) if row.get("code") else None
                if known:
                    self.assertEqual(row.get("name_that_day"), known, (path.parent.name, path.name, row))


if __name__ == "__main__":
    unittest.main()
