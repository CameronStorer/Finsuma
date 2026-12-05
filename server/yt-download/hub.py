"""Finsuma hub: what the desktop and Android apps share through the Finsuma server.

Navidrome knows the library; the hub knows the listener. Per user (the Navidrome login):
  - devices: what each app is playing right now, its queue and position (cross-device playback)
  - settings: a JSON object both apps read and write (Auto DJ, home sections, ...)
  - plays: a log of every play, which feeds the personal home rows and the monthly recap

Endpoints (wired up in server.py, all need the usual sign-in):
  PUT  /devices/<id>            {"name", "platform", "playing", "position", "index", "song", "queue"}
  GET  /devices                 -> {"devices": [...]} newest first, "online" if seen in the last minute
  GET  /resume?device=<id>      -> {"resume": device | null}: another device's session worth continuing
  GET  /settings                -> {"settings": {...}, "updated": ts}
  PUT  /settings                {...} shallow-merged; a null value removes the key
  POST /plays                   {"deviceId", "song", "playedAt"?} or {"plays": [...]}
  GET  /home                    -> {"onRepeat", "jumpBackIn", "rediscover", "topArtists"}
  GET  /recap?month=YYYY-MM     -> monthly totals and top songs, artists and albums

A "song" is what the apps already have on hand: {"id", "title", "artist", "artistId", "album",
"albumId", "coverArt", "duration"} (duration in seconds). The hub stores it as given, so it can
answer without asking Navidrome.
"""

import json
import os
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
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(
            """
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS devices (
                user TEXT, id TEXT, name TEXT, platform TEXT, playing INTEGER,
                position REAL, idx INTEGER, song TEXT, queue TEXT, updated REAL,
                played REAL, PRIMARY KEY (user, id));
            CREATE TABLE IF NOT EXISTS settings (user TEXT PRIMARY KEY, data TEXT, updated REAL);
            CREATE TABLE IF NOT EXISTS plays (
                user TEXT, song_id TEXT, song TEXT, artist TEXT, album_id TEXT,
                duration INTEGER, played_at REAL, device TEXT);
            CREATE INDEX IF NOT EXISTS plays_user_time ON plays (user, played_at);
            CREATE UNIQUE INDEX IF NOT EXISTS plays_dedupe ON plays (user, song_id, played_at);
            """
        )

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
            old = self.db.execute("SELECT played FROM devices WHERE user=? AND id=?",
                                  (user, device_id)).fetchone()
            # "played" is the last time this device was actually playing: an app that opens
            # with a paused, restored queue must not look newer than the phone you just used.
            played = now if playing else (old["played"] if old else None)
            row = (
                user, device_id, str(data.get("name") or "Device")[:80],
                str(data.get("platform") or "")[:20], 1 if playing else 0,
                position, index, json.dumps(song) if song else None, json.dumps(queue), now, played,
            )
            self.db.execute("INSERT OR REPLACE INTO devices VALUES (?,?,?,?,?,?,?,?,?,?,?)", row)
        return self._device(dict(zip(
            ("user", "id", "name", "platform", "playing", "position", "idx", "song", "queue",
             "updated", "played"), row)))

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
