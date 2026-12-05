"""python3 -m unittest server/yt-download/test_hub.py"""

import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from hub import Hub  # noqa: E402

DAY = 86400


def song(i, album="a1", artist="Artist"):
    return {"id": f"s{i}", "title": f"Song {i}", "artist": artist, "album": "Album",
            "albumId": album, "coverArt": f"al-{album}", "duration": 200}


class HubTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.hub = Hub(os.path.join(self.dir.name, "hub.sqlite"))

    def tearDown(self):
        self.hub.db.close()
        self.dir.cleanup()

    def test_resume_offers_newer_session_from_other_device(self):
        self.hub.put_device("cam", "phone", {"name": "Phone", "song": song(1), "playing": True})
        time.sleep(0.01)
        self.hub.put_device("cam", "desk", {"name": "Desktop", "song": song(2), "position": 151,
                                            "queue": ["s2", "s3"], "playing": True})
        time.sleep(0.01)
        self.hub.put_device("cam", "desk", {"name": "Desktop", "song": song(2), "position": 160,
                                            "queue": ["s2", "s3"], "playing": False})
        # The phone opens with its old queue restored but paused: still offered the desktop.
        self.hub.put_device("cam", "phone", {"name": "Phone", "song": song(1), "playing": False})
        resume = self.hub.resume("cam", "phone")
        self.assertEqual(resume["id"], "desk")
        self.assertEqual(resume["position"], 160)
        self.assertEqual(resume["queue"], ["s2", "s3"])
        # The desktop played last, so nothing to continue there.
        self.assertIsNone(self.hub.resume("cam", "desk"))
        # Other users never see it.
        self.assertIsNone(self.hub.resume("someone", "phone"))
        # Once the phone plays, the offer is gone.
        self.hub.put_device("cam", "phone", {"song": song(1), "playing": True})
        self.assertIsNone(self.hub.resume("cam", "phone"))

    def test_resume_on_a_new_device(self):
        self.hub.put_device("cam", "desk", {"song": song(2), "playing": True})
        self.assertEqual(self.hub.resume("cam", "brand-new")["id"], "desk")
        # A device that never played anything has nothing to offer.
        self.hub.put_device("cam", "idle", {"song": song(3)})
        self.assertEqual(self.hub.resume("cam", "brand-new")["id"], "desk")

    def test_started_marks_when_playback_began(self):
        first = self.hub.put_device("cam", "phone", {"song": song(1), "playing": True})
        time.sleep(0.01)
        # Heartbeats while playing keep the start time, so an older session stays older.
        again = self.hub.put_device("cam", "phone", {"song": song(2), "playing": True})
        self.assertEqual(again["started"], first["started"])
        time.sleep(0.01)
        desk = self.hub.put_device("cam", "desk", {"song": song(3), "playing": True})
        self.assertGreater(desk["started"], first["started"])
        # Pausing keeps it; playing again is a new start.
        self.hub.put_device("cam", "phone", {"song": song(2), "playing": False})
        time.sleep(0.01)
        self.assertGreater(
            self.hub.put_device("cam", "phone", {"song": song(2), "playing": True})["started"],
            desk["started"])

    def test_settings_merge_and_remove(self):
        self.hub.put_settings("cam", {"autoDj": {"enabled": True}, "theme": "dark"})
        self.hub.put_settings("cam", {"theme": None})
        self.assertEqual(self.hub.settings("cam")["settings"], {"autoDj": {"enabled": True}})

    def test_home_rows(self):
        now = time.time()
        plays = [{"song": song(1), "playedAt": now - (i + 1) * 3600} for i in range(3)]
        plays += [{"song": song(2, album="a2"), "playedAt": now - 100 * DAY - i} for i in range(4)]
        plays.append({"song": song(3, album="a3"), "playedAt": now - 5})
        self.assertEqual(self.hub.add_plays("cam", plays), 8)
        # Same play sent twice (retry) is stored once.
        self.assertEqual(self.hub.add_plays("cam", plays[:1]), 1)
        home = self.hub.home("cam")
        self.assertEqual([s["id"] for s in home["onRepeat"]], ["s1"])
        self.assertEqual(home["onRepeat"][0]["plays"], 3)
        self.assertEqual([a["id"] for a in home["jumpBackIn"]], ["a3", "a1", "a2"])
        self.assertEqual([s["id"] for s in home["rediscover"]], ["s2"])

    def test_recap(self):
        t = time.mktime((2026, 11, 10, 12, 0, 0, 0, 0, -1))
        self.hub.add_plays("cam", [{"song": song(1), "playedAt": t + i} for i in range(3)])
        self.hub.add_plays("cam", [{"song": song(2, artist="B"), "playedAt": t + 10}])
        recap = self.hub.recap("cam", "2026-11")
        self.assertEqual(recap["plays"], 4)
        self.assertEqual(recap["minutes"], 13)
        self.assertEqual(recap["topSongs"][0]["id"], "s1")
        self.assertEqual(recap["topArtists"][0], {"name": "Artist", "plays": 3})
        self.assertEqual(self.hub.recap("cam", "2026-12")["plays"], 0)

    def test_daily_mixes_refresh_each_day(self):
        now = time.mktime((2026, 12, 5, 9, 0, 0, 0, 0, -1))
        plays = []
        for i in range(12):  # 12 songs by Artist, each played 3 times in the morning
            for d in range(3):
                plays.append({"song": song(i), "playedAt": now - d * 86400 - i * 60})
        self.hub.add_plays("cam", plays)

        def similar(song_id, count):
            return [{"id": f"x{song_id}{j}", "title": "T", "artist": "Other"} for j in range(count)]

        today = self.hub.mixes("cam", similar, now=now)
        titles = [m["title"] for m in today["mixes"]]
        self.assertEqual(titles, ["Daily Mix 1", "Fresh finds", "Your morning mix"])
        daily = today["mixes"][0]
        self.assertEqual(daily["description"], "Artist, Other")
        self.assertLessEqual(len(daily["songs"]), 30)
        fresh_ids = {s["id"] for s in today["mixes"][1]["songs"]}
        self.assertFalse(fresh_ids & {f"s{i}" for i in range(12)})  # never played before
        # Same mixes all day (cached), new ones tomorrow, and yesterday's are dropped.
        self.assertIs(self.hub.mixes("cam", similar, now=now + 3600), today)
        tomorrow = self.hub.mixes("cam", similar, now=now + 86400)
        self.assertEqual(tomorrow["date"], "2026-12-06")
        self.assertEqual(len(self.hub.mix_cache), 1)
        # Without similar songs (no Navidrome sign-in) the history-only mixes still work.
        self.assertIn("Daily Mix 1", [m["title"] for m in self.hub.mixes("cam", lambda *_: [], now=now + 2 * 86400)["mixes"]])

    def test_bad_input_is_ignored(self):
        self.assertEqual(self.hub.add_plays("cam", [{"song": {}}, "junk", {"song": song(1)}]), 1)
        device = self.hub.put_device("cam", "x", {"position": "nope", "song": None})
        self.assertIsNone(device["song"])


if __name__ == "__main__":
    unittest.main()
