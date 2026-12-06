## General guidelines

- Never use the em dash "—". Use plain dash "-" instead.
- On an explicit commit request: `git add` the changes, run `pnpm lint:staged` (in `desktop/`), then commit. It lints only staged TS/TSX/CSS/SCSS via eslint+stylelint and auto-fixes; typecheck runs in CI (`test.yml`), not locally. Do not stage or run it outside a commit request.

## Agent skills

### Issue tracker

Issues live as markdown under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `CONTEXT.md` + `docs/adr/`. See `docs/agents/domain.md`.

### Architecture

Process boundaries (main / preload / renderer / remote / web, `window.api`, import rules): read `docs/agents/architecture.md` when crossing processes or builds.

### API

Server library data layer (controller, query keys, normalize): read `docs/agents/api.md` when adding or changing fetches, mutations, or backend mapping. Upstream OpenAPI links inside that doc — fetch only as a last resort when in-repo types/controllers are insufficient.

### Mantine

Wrapped UI lives under `/@/shared/components` and `/@/shared/hooks`. Read `docs/agents/mantine.md` only when debugging those wrappers or adding a new wrapped component/hook.

### Frontend

Renderer UI (imports, composition, CSS Modules, theme, i18n/icons/toasts/modals, Zustand): read `docs/agents/frontend.md` when writing or changing frontend UI, styles, or client state.

### Logging

App logging (renderer `logger` / main `log`): read `docs/agents/logging.md` when adding or changing diagnosable code paths — failures, fallbacks, engine/connection lifecycle.

### Commits

Conventional Commits + allowed scopes: read `docs/agents/commits.md` when writing a commit message. Enforced by commitlint in CI.

## Working mode

Ponytail (lazy senior / YAGNI ladder) on coding tasks. See the `ponytail` skill.

## Satsuma Player

Layout: `desktop/` (Electron app, its package.json and configs; run pnpm there), `mobile/` (Android),
`server/` (Python), `docs/`. Paths in `docs/agents/` are relative to `desktop/`.

This repo is Satsuma Player (called Finsuma up to 1.2), built on Feishin. Upstream guidance above still
applies to the desktop app. User-facing text says "Satsuma Player" (the server is "Satsuma server");
"Finsuma" stays as the internal code name (packages, storage keys, `/finsuma` server path, `Finsuma:`
marker comments). Don't rename those: installed apps and servers depend on them.
Releases are tagged `satsuma-vX.Y.Z` (`.github/workflows/release.yml`).

- `server/`: Satsuma server (Python, `server/yt-download/server.py`). YouTube/SoundCloud downloads
  via yt-dlp, plus playlist ratings/pins (`/prefs`) because Navidrome cannot store them.
  The hub (`server/yt-download/hub.py`) keeps devices, shared settings and play history per user. The
  renderer talks to it through `desktop/src/renderer/features/youtube/api/youtube-api.ts`.
- `mobile/`: Android app, a `git subtree` of Tempus (Kotlin/Java). Follow `mobile/AGENTS.md`
  there. The source package is `com.cameronstorer.finsuma` and the app IDs are `com.finsuma.android` (+ `.degoogled`), renamed from the upstream Tempus names, so upstream subtree pulls need their package renamed.
- Finsuma-only desktop code (all under `desktop/`): `src/renderer/features/youtube/`, `src/renderer/features/hub/` (device sync,
  continue from another device, shared settings, home rows from the server's play history), playlist cover and prefs code in
  `src/renderer/features/playlists/` (`utils/gradient-cover.ts`, `utils/playlist-cover-jobs.ts`,
  `utils/playlist-prefs.ts`). Changes to upstream files are marked with a `Finsuma:` comment.
- Personal settings (service address) go in `desktop/.env.local`, never in code.
