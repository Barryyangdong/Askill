import json
import unittest
from pathlib import Path

from mentor_forum_cases import ForumLessons


class ForumLessonTests(unittest.TestCase):
    def test_published_cases_match_reviewed_sources_and_previous_session(self):
        lessons = ForumLessons()
        folder = Path(__file__).resolve().parents[1] / "knowledge" / "mentors"
        for file in folder.glob("tgb-*.json"):
            pack = json.loads(file.read_text(encoding="utf8"))
            with self.subTest(author=pack["name"]):
                self.assertEqual(pack["cases"], lessons.build(pack["id"], pack["quotes"]))
                for case in pack["cases"]:
                    index = lessons.offsets[case["date"]]
                    self.assertEqual(lessons.bars[index+1][0], case["nextDate"])
                    self.assertEqual(case["reveal"]["publishedAt"][:10], case["nextDate"])
                    for key, n in (("pct",1), ("d5",5), ("d20",20)):
                        close = lessons.bars[index][2]
                        past = lessons.bars[index-n][2]
                        self.assertAlmostEqual(case["market"][key], (close / past - 1)*100, delta=.00501)
                    if "context" in case:
                        self.assertLessEqual(case["context"]["date"], case["date"]+" 15:00")

    def test_index_close_returns_agree_with_existing_independent_archive(self):
        lessons = ForumLessons()
        file = Path(__file__).resolve().parents[1] / "knowledge" / "mentors" / "tuixue.json"
        for case in json.loads(file.read_text(encoding="utf8"))["cases"]:
            i = lessons.offsets[case["date"]]
            for key, n in (("pct",1), ("d5",5), ("d20",20)):
                result = 100 * (lessons.bars[i][2] / lessons.bars[i-n][2] - 1)
                self.assertAlmostEqual(case["market"][key], result, delta=.00501)


if __name__ == "__main__":
    unittest.main()
