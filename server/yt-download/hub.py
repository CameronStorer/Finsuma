"""Finsuma hub: what the desktop and Android apps share through the Finsuma server.

Navidrome knows the library; the hub knows the listener. Per user (the Navidrome login):
  - devices: what each app is playing right now, its queue and position (cross-device playback)
  - settings: a JSON object both apps read and write (Auto DJ, home sections, ...)
  - plays: a log of every play, which feeds the personal home rows and the monthly recap

Endpoints (wired up in server.py, all need the usual sign-in):
  PUT  /devices/<id>            {"name", "platform", "playing", "position", "index", "song", "queue"}
  GET  /devices                 -> {"devices": [...], "now": ts} newest first, "online" if seen in the
                                   last minute, "started" when it last went from paused to playing
                                   (live sync: the device that started last keeps playing)
  GET  /resume?device=<id>      -> {"resume": device | null, "now": ts}: another device's session
                                   worth continuing
  GET  /settings                -> {"settings": {...}, "updated": ts}
  PUT  /settings                {...} shallow-merged; a null value removes the key
  POST /plays                   {"deviceId", "song", "playedAt"?} or {"plays": [...]}
  GET  /home                    -> {"onRepeat", "jumpBackIn", "rediscover", "topArtists"}
  GET  /recap?month=YYYY-MM     -> monthly totals and top songs, artists and albums
  GET  /mixes?tz=<minutes>      -> today's mixes: Daily Mix 1-3, Fresh finds, a time-of-day mix.
                                   Built on the fly and kept in memory for the day only, so they
                                   never pile up: tomorrow brings new ones.

A "song" is what the apps already have on hand: {"id", "title", "artist", "artistId", "album",
"albumId", "coverArt", "duration"} (duration in seconds). The hub stores it as given, so it can
answer without asking Navidrome.
"""

import json
import os
import random
import sqlite3
import threading
import time
from collections import Counter
from datetime import datetime, timezone

ONLINE_SECONDS = 60
RESUME_MAX_AGE = 12 * 3600
MAX_QUEUE = 1000
MAX_SETTINGS_BYTES = 64 * 1024
SONG_FIELDS = ("id", "title", "artist", "artistId", "album", "albumId", "coverArt", "duration")
MIX_SIZE = 30
TIME_OF_DAY = ((5, 12, "morning"), (12, 17, "afternoon"), (17, 22, "evening"), (22, 29, "late night"))


def time_of_day(hour):
    for start, end, name in TIME_OF_DAY:
        if start <= hour < end or start <= hour + 24 < end:
            return name
    return "late night"


def clean_song(song):
    """Keep the known song fields, as short strings (duration as a number)."""
    if not isinstance(song, dict) or not song.get("id"):
        return None
    out = {}
    for key in SONG_FIELDS:
        value = song.get(key)
        if value is None:
            continue
        if key == "duration":
            try:
                out[key] = max(0, int(float(value)))
            except (TypeError, ValueError):
                pass
        else:
            out[key] = str(value)[:300]
    return out


class Hub:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        parent = os.path.dirname(path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        self.mix_cache = {}  # (user, day, tz) -> mixes; only today's are kept
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(
            """
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS devices (
                user TEXT, id TEXT, name TEXT, platform TEXT, playing INTEGER,
                position REAL, idx INTEGER, song TEXT, queue TEXT, updated REAL,
                played REAL, started REAL, PRIMARY KEY (user, id));
            CREATE TABLE IF NOT EXISTS settings (user TEXT PRIMARY KEY, data TEXT, updated REAL);
            CREATE TABLE IF NOT EXISTS plays (
                user TEXT, song_id TEXT, song TEXT, artist TEXT, album_id TEXT,
                duration INTEGER, played_at REAL, device TEXT);
            CREATE INDEX IF NOT EXISTS plays_user_time ON plays (user, played_at);
            CREATE UNIQUE INDEX IF NOT EXISTS plays_dedupe ON plays (user, song_id, played_at);
            """
        )
        columns = {r["name"] for r in self.db.execute("PRAGMA table_info(devices)")}
        if "started" not in columns:  # hubs made before live sync
            self.db.execute("ALTER TABLE devices ADD COLUMN started REAL")

    # ------------------------------------------------------------ devices

    def put_device(self, user, device_id, data):
        song = clean_song(data.get("song"))
        queue = [str(i)[:64] for i in (data.get("queue") or []) if i][:MAX_QUEUE]
        try:
            position = max(0.0, float(data.get("position") or 0))
            index = int(data.get("index") or 0)
        except (TypeError, ValueError):
            position, index = 0.0, 0
        now = time.time()
        playing = bool(data.get("playing") and song)
        with self.lock, self.db:
            old = self.db.execute("SELECT playing, played, started FROM devices WHERE user=? AND id=?",
                                  (user, device_id)).fetchone()
            # "played" is the last time this device was actually playing: an app that opens
            # with a paused, restored queue must not look newer than the phone you just used.
            played = now if playing else (old["played"] if old else None)
            # "started" is when it last began playing: with live sync, the newest one wins.
            was_playing = bool(old and old["playing"])
            started = now if playing and not was_playing else (old["started"] if old else None)
            row = (
                user, device_id, str(data.get("name") or "Device")[:80],
                str(data.get("platform") or "")[:20], 1 if playing else 0,
                position, index, json.dumps(song) if song else None, json.dumps(queue), now, played,
                started,
            )
            self.db.execute(
                "INSERT OR REPLACE INTO devices (user, id, name, platform, playing, position, idx, "
                "song, queue, updated, played, started) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", row)
        return self._device(dict(zip(
            ("user", "id", "name", "platform", "playing", "position", "idx", "song", "queue",
             "updated", "played", "started"), row)))

    @staticmethod
    def _device(row):
        now = time.time()
        return {
            "id": row["id"],
            "name": row["name"],
            "platform": row["platform"],
            "playing": bool(row["playing"]),
            "position": row["position"],
            "index": row["idx"],
            "song": json.loads(row["song"]) if row["song"] else None,
            "queue": json.loads(row["queue"] or "[]"),
            "updated": row["updated"],
            "played": row["played"],
            "started": row["started"],
            "online": now - row["updated"] < ONLINE_SECONDS,
        }

    def devices(self, user):
        with self.lock:
            rows = self.db.execute(
                "SELECT * FROM devices WHERE user=? ORDER BY updated DESC", (user,)).fetchall()
        return [self._device(r) for r in rows]

    def resume(self, user, device_id):
        """The session another device played most recently, if this device has not played since.

        Only offered when it has a song, was playing in the last 12 hours, and this device is
        not playing right now.
        """
        devices = self.devices(user)
        mine = next((d for d in devices if d["id"] == device_id), None)
        if mine and mine["playing"] and mine["online"]:
            return None
        others = [d for d in devices if d["id"] != device_id and d["song"] and d["played"]]
        if not others:
            return None
        other = max(others, key=lambda d: d["played"])
        if time.time() - other["played"] > RESUME_MAX_AGE:
            return None
        if mine and mine["played"] and mine["played"] >= other["played"]:
            return None
        return other

    # ------------------------------------------------------------ settings

    def settings(self, user):
        with self.lock:
            row = self.db.execute("SELECT data, updated FROM settings WHERE user=?", (user,)).fetchone()
        if not row:
            return {"settings": {}, "updated": None}
        return {"settings": json.loads(row["data"]), "updated": row["updated"]}

    def put_settings(self, user, changes):
        with self.lock, self.db:
            row = self.db.execute("SELECT data FROM settings WHERE user=?", (user,)).fetchone()
            data = json.loads(row["data"]) if row else {}
            for key, value in changes.items():
                if value is None:
                    data.pop(key, None)
                else:
                    data[str(key)[:100]] = value
            encoded = json.dumps(data)
            if len(encoded) > MAX_SETTINGS_BYTES:
                raise ValueError("settings are too large")
            now = time.time()
            self.db.execute("INSERT OR REPLACE INTO settings VALUES (?,?,?)", (user, encoded, now))
        return {"settings": data, "updated": now}

    # ------------------------------------------------------------ plays

    def add_plays(self, user, plays):
        rows = []
        now = time.time()
        for play in plays[:500]:
            if not isinstance(play, dict):
                continue
            song = clean_song(play.get("song"))
            if not song:
                continue
            try:
                played_at = float(play.get("playedAt") or now)
            except (TypeError, ValueError):
                played_at = now
            if played_at > 1e11:  # milliseconds
                played_at /= 1000
            played_at = min(played_at, now)
            rows.append((
                user, song["id"], json.dumps(song), song.get("artist") or "",
                song.get("albumId") or "", song.get("duration") or 0, round(played_at),
                str(play.get("deviceId") or "")[:64],
            ))
        with self.lock, self.db:
            self.db.executemany("INSERT OR IGNORE INTO plays VALUES (?,?,?,?,?,?,?,?)", rows)
        return len(rows)

    def _plays(self, user, since=0, until=None):
        until = until or time.time() + 1
        with self.lock:
            return self.db.execute(
                "SELECT song_id, song, artist, album_id, duration, played_at FROM plays "
                "WHERE user=? AND played_at>=? AND played_at<? ORDER BY played_at DESC",
                (user, since, until)).fetchall()

    def home(self, user, limit=20):
        """Personal home rows, all from the play log."""
        now = time.time()
        rows = self._plays(user)
        songs = {}
        for r in rows:
            songs.setdefault(r["song_id"], json.loads(r["song"]))

        recent = [r for r in rows if r["played_at"] >= now - 30 * 86400]
        recent_counts = Counter(r["song_id"] for r in recent)
        on_repeat = [songs[s] | {"plays": n} for s, n in recent_counts.most_common(limit) if n >= 2]

        # Albums played lately, most recent first, one entry each.
        albums, seen = [], set()
        for r in rows:
            if r["album_id"] and r["album_id"] not in seen:
                seen.add(r["album_id"])
                song = songs[r["song_id"]]
                albums.append({"id": r["album_id"], "name": song.get("album") or "",
                               "artist": song.get("artist") or "", "coverArt": song.get("coverArt"),
                               "lastPlayed": r["played_at"]})
            if len(albums) >= limit:
                break

        # Songs you played a lot, but not in the last 60 days.
        last_played = {}
        for r in rows:
            last_played.setdefault(r["song_id"], r["played_at"])
        all_counts = Counter(r["song_id"] for r in rows)
        rediscover = [songs[s] | {"plays": n} for s, n in all_counts.most_common()
                      if n >= 3 and last_played[s] < now - 60 * 86400][:limit]

        artist_counts = Counter(r["artist"] for r in recent if r["artist"])
        top_artists = [{"name": a, "plays": n} for a, n in artist_counts.most_common(10)]
        return {"onRepeat": on_repeat, "jumpBackIn": albums, "rediscover": rediscover,
                "topArtists": top_artists}

    def recap(self, user, month):
        """Totals for one calendar month (UTC), like a small monthly Wrapped."""
        start = datetime.strptime(month, "%Y-%m").replace(tzinfo=timezone.utc)
        end = start.replace(year=start.year + 1, month=1) if start.month == 12 else start.replace(month=start.month + 1)
        rows = self._plays(user, start.timestamp(), end.timestamp())
        songs, albums = {}, {}
        for r in rows:
            song = songs.setdefault(r["song_id"], json.loads(r["song"]))
            if r["album_id"]:
                albums.setdefault(r["album_id"], {"id": r["album_id"], "name": song.get("album") or "",
                                                  "artist": song.get("artist") or "",
                                                  "coverArt": song.get("coverArt")})
        song_counts = Counter(r["song_id"] for r in rows)
        artist_counts = Counter(r["artist"] for r in rows if r["artist"])
        album_counts = Counter(r["album_id"] for r in rows if r["album_id"])
        day_counts = Counter(datetime.fromtimestamp(r["played_at"], timezone.utc).strftime("%Y-%m-%d") for r in rows)
        return {
            "month": month,
            "plays": len(rows),
            "minutes": round(sum(r["duration"] or 0 for r in rows) / 60),
            "songs": len(song_counts),
            "artists": len(artist_counts),
            "topSongs": [songs[s] | {"plays": n} for s, n in song_counts.most_common(10)],
            "topArtists": [{"name": a, "plays": n} for a, n in artist_counts.most_common(10)],
            "topAlbums": [albums[a] | {"plays": n} for a, n in album_counts.most_common(5)],
            "topDay": (day_counts.most_common(1) or [[None, 0]])[0][0],
        }

    # ------------------------------------------------------------ daily mixes

    def mixes(self, user, similar, tz_minutes=0, now=None):
        """Today's mixes. similar(song_id, count) -> [song] asks the library for similar songs.

        Nothing is stored: the mixes are rebuilt each day (seeded by the date, so they stay
        the same all day) and yesterday's are dropped from memory.
        """
        now = now or time.time()
        local = datetime.fromtimestamp(now + tz_minutes * 60, timezone.utc)
        day = local.strftime("%Y-%m-%d")
        key = (user, day, tz_minutes)
        with self.lock:
            if key in self.mix_cache:
                return self.mix_cache[key]
        result = {"date": day, "mixes": self._build_mixes(user, similar, tz_minutes, now, local, day)}
        with self.lock:
            self.mix_cache = {k: v for k, v in self.mix_cache.items() if k[1] == day}
            self.mix_cache[key] = result
        return result

    def _build_mixes(self, user, similar, tz_minutes, now, local, day):
        rows = self._plays(user, now - 90 * 86400, now + 1)
        if not rows:
            return []
        songs = {}
        for r in rows:
            songs.setdefault(r["song_id"], json.loads(r["song"]))
        counts = Counter(r["song_id"] for r in rows)
        played = set(counts)

        def finish(mix_id, title, description, picked):
            unique = list({s["id"]: s for s in picked if s and s.get("id")}.values())
            random.Random(f"{user}|{day}|{mix_id}").shuffle(unique)
            unique = unique[:MIX_SIZE]
            if len(unique) < 8:
                return None
            return {"id": f"{mix_id}-{day}", "title": title, "description": description,
                    "coverArt": unique[0].get("coverArt"), "songs": unique}

        def similar_to(song_ids, count, exclude=()):
            found = []
            for song_id in song_ids:
                try:
                    found += [s for s in (similar(song_id, count) or []) if s.get("id") not in exclude]
                except Exception:
                    pass
            return [clean_song(s) for s in found]

        mixes = []
        # Daily Mix 1-3: one per artist you play most, your favourites plus similar songs.
        artist_counts = Counter(r["artist"] for r in rows if r["artist"])
        top_artists = [a for a, n in artist_counts.most_common(3) if n >= 5]
        for n, artist in enumerate(top_artists, 1):
            favourites = [songs[s] for s, _ in counts.most_common() if songs[s].get("artist") == artist][:10]
            extra = similar_to([s["id"] for s in favourites[:3]], 15)
            others = sorted({s.get("artist") for s in extra if s and s.get("artist") != artist} - {None})
            description = ", ".join([artist] + others[:2]) + (" and more" if len(others) > 2 else "")
            mix = finish(f"daily-{n}", f"Daily Mix {n}", description, favourites + extra)
            if mix:
                mixes.append(mix)

        # Fresh finds: songs like your favourites that you have never played.
        top_songs = [s for s, _ in counts.most_common(10)]
        mix = finish("fresh", "Fresh finds", "New to you, like what you play most",
                     similar_to(top_songs, 10, exclude=played))
        if mix:
            mixes.append(mix)

        # Your <time of day> mix: what you usually play around this hour.
        def bucket(ts):
            return time_of_day(datetime.fromtimestamp(ts + tz_minutes * 60, timezone.utc).hour)
        name = time_of_day(local.hour)
        at_this_time = Counter(r["song_id"] for r in rows if bucket(r["played_at"]) == name)
        mix = finish("time", f"Your {name} mix", f"What you usually play in the {name}"
                     if name != "late night" else "What you usually play late at night",
                     [songs[s] for s, _ in at_this_time.most_common(MIX_SIZE)])
        if mix:
            mixes.append(mix)
        return mixes

