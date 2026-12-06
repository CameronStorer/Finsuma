# Satsuma server

> Satsuma Player was called Finsuma up to 1.2. The server keeps its old names (the `/finsuma`
> path, `finsuma-*` containers, `.finsuma-*` data files, `FINSUMA_*` settings), so existing setups
> keep working without changes.

Runs next to your music server. Satsuma Player's YouTube and SoundCloud tabs send it the page you are
on, and it saves the song (or the whole playlist) as a tagged MP3 with square cover art into
your music folder. Satsuma Player then asks Navidrome to rescan.

## Setup

```sh
cd server
cp .env.example .env                       # set YT_TOKEN, MUSIC_DIR, PUID/PGID
docker compose up -d                       # download service only
docker compose --profile navidrome up -d   # also run Navidrome
```

Satsuma Player apps sign in with your Navidrome login (the server checks it with Navidrome at
`NAVIDROME_URL`), so normally there is nothing to enter. `YT_TOKEN` still works as an
alternative, e.g. for scripts.
Satsuma Player looks for the service on port 3200 of the machine your Navidrome server is on, then
on the address saved in the YouTube page settings.

## One URL for everything (no IP or port in the apps)

Satsuma Player apps first try `<your Navidrome URL>/finsuma`, so if that path reaches this service,
nobody has to type an address. Two ways to set it up:

- **Cloudflare Tunnel:** in the tunnel's Public Hostnames, add a rule for your Navidrome hostname
  with path `finsuma` (or `^/finsuma`) pointing at `http://<server-ip>:3200`, and put it above the
  rule that sends the hostname to Navidrome.
- **Built-in proxy:** `docker compose --profile proxy up -d` runs Caddy on port 4534 (change with
  `PROXY_PORT`). It sends `/finsuma/...` here and everything else to Navidrome
  (`NAVIDROME_UPSTREAM`, default the `navidrome` service). Point your domain at it.

The service accepts requests with or without the `/finsuma` prefix. When it is reachable from the
internet, the Navidrome login (or the token) is what protects it; keep the token long and random.

## What it does

- `POST /download` `{url, mode: "single" | "playlist", artist?, title?, album?}` queues a download
- `GET /preview?url=` returns the cleaned-up artist, title and cover for the popup
- `GET /jobs` lists recent downloads; `GET /health` needs no token
- Singles go to `YouTube/<artist>/<title>.mp3`, playlists to `YouTube/<playlist>/NN <title>.mp3`
- yt-dlp updates itself when the container starts (set `YT_AUTO_UPDATE=0` to turn that off)

## The hub: shared between your devices

The service also keeps a small SQLite file (`.finsuma-hub.sqlite` next to the playlist prefs,
or `FINSUMA_HUB_DB`) so the desktop and Android apps can share what Navidrome cannot:

- **Devices:** each app reports what it is playing, its queue and position. When you open the
  other app it offers "Continue from Desktop at 2:31?" (`PUT /devices/<id>`, `GET /devices`,
  `GET /resume?device=<id>`).
- **Settings:** a JSON object both apps read and write; today the Auto DJ settings
  (`GET`/`PUT /settings`).
- **Play history:** every counted play (`POST /plays`), which feeds the "On repeat" and
  "Rediscover" home rows (`GET /home`) and the monthly recap (`GET /recap?month=YYYY-MM`).
- **Daily mixes:** `GET /mixes?tz=<minutes>` builds Daily Mix 1-3 (your top artists plus
  similar songs from Navidrome), Fresh finds (similar songs you have never played) and a
  time-of-day mix. They are made on the fly and kept in memory for that day only, so they never
  pile up.

Data is kept per Navidrome user. Tests: `python3 -m unittest server/yt-download/test_hub.py`.

It only accepts YouTube and SoundCloud links, and every request except `/health` needs a
Navidrome login or the token.
Without the URL setup above, keep port 3200 on your home network.

## Without Docker

Needs Python 3.11+, ffmpeg, [yt-dlp](https://github.com/yt-dlp/yt-dlp) and
[deno](https://deno.com) on the PATH:

```sh
YT_TOKEN=... YT_MUSIC_ROOT=/path/to/Music/YouTube YT_DLP=yt-dlp python3 yt-download/server.py
```
