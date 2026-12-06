# Satsuma Player backlog

Small items noted while building the main plan. Newest first.

## Everywhere

- [ ] **Low-latency pass (apps and server).** Measure, then trim: cache library lists, avoid
  re-fetching on every screen, smaller image sizes in lists, faster startup, and cheaper server
  calls (e.g. the Satsuma server reads `/prefs` from disk on each request).
- [ ] **SoundCloud bot detection** ("You have been blocked" on SoundCloud's sign-in, from its
  DataDome protection) in the in-app browsers. Browsing and downloading work without signing in.

## Desktop

- [ ] **Playlist download manager.** Pick playlists to save locally (for offline use), with
  progress and a list of what is saved.
- [ ] **Sidebar playlists: sort, filter and pinning.** Add sort options (name, rating, recently
  updated, song count) and a quick filter box to the sidebar playlist list, plus pin/unpin from its
  right-click menu. The sidebar already loads playlists through the shared API wrapper, so pinned
  playlists should already appear first there; this item is about controls in the sidebar itself.
  (`desktop/src/renderer/features/sidebar/components/sidebar-playlist-list.tsx`)
- [x] **Favoriting a playlist** works: stored in Satsuma Player playlist prefs, like ratings and pins.

## Android

- [ ] **Playlist cover choices on Android** (gradient + initials, top artist, top song, pick a
  song, default), like desktop: port the gradient generator to Android and upload through the
  same Navidrome playlist image API.
- [ ] **Faster cold start.** The app does a lot on the main thread before the first screen.
- [ ] **Download manager (opt-in only).** Satsuma Player stays cloud-first: nothing downloads to the
  phone automatically. Let the user pick playlists/albums to keep offline, download them in the
  background with progress, and manage/remove them in one place.
- [x] **Tracks page reloaded the whole library on every visit** (the count climbed as pages arrived). The library now stays in memory: reopening is instant, with a quiet refresh after 10 minutes or on pull to refresh.
- [ ] **Local database cache** for the library (Tempus already uses Room): keep the Tracks list
  and home rows on the device so they open instantly and refresh in the background.
- [ ] **Sign in to YouTube/SoundCloud from Settings**, so the in-app browsers are ready. Google
  blocks sign-in inside in-app browsers, so this mainly helps SoundCloud.
- [ ] **Settings parity with desktop, where reasonable.** Bring over the desktop settings that
  make sense on a phone (playback/Auto DJ options, home sections, playlist behaviour, theme) and
  leave out desktop-only ones (window, MPV, global shortcuts, Discord).
- [ ] Download screen: show cover/artist/title preview and allow editing, like desktop.
- [ ] Show Satsuma Player playlist ratings, pins and favorites (from the Satsuma server's `/prefs`).

### Main plan

- [x] Home layout like desktop (Discovery, shuffled Playlists, Genres, Random albums, Recently
  added, New releases, Recently played, Most played); pull to refresh
- [x] Navigation: Home, Playlists, Tracks, Download (YouTube/SoundCloud in-app, saves to the
  Satsuma server); Radio/Podcasts from a toolbar button; compact icon-only bar
- [x] Desktop dark colour scheme and blue accent
- [x] Feishin-style song menu, previous button on the mini player, ratings shown, grid views
- [x] Auto DJ like desktop: similar songs, then genre, artist and random; toggle on the player, options in Settings
