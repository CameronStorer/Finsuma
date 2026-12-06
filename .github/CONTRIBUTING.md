# Contributing to Satsuma Player

Thanks for your interest. Bug reports and ideas are welcome as
[issues](https://github.com/CameronStorer/satsuma-player/issues). For a bigger change, open an
issue first so we can agree on it before you build it.

## Where things live

| Part | Folder | Notes |
| --- | --- | --- |
| Desktop app (Electron, built on Feishin) | `desktop/` | `cd desktop && pnpm install && pnpm run dev` |
| Android app (built on Tempus) | `mobile/` | see [mobile/README.md](../mobile/README.md) |
| Satsuma server (Python) | `server/` | see [server/README.md](../server/README.md) |
| Docs, roadmap, release notes | `docs/` | releasing: [docs/finsuma/releasing.md](../docs/finsuma/releasing.md) |

Desktop commands (run in `desktop/`): `pnpm run dev` (app), `pnpm run lint` (typecheck, eslint, stylelint),
`pnpm run package:dev` (quick unpacked build). Node 22+ and pnpm 11.

## Pull requests

- Commits follow [Conventional Commits](../docs/agents/commits.md); CI checks them.
- Describe the change in your own words, with screenshots for UI changes.
- When you change a file that came from Feishin or Tempus, mark the change with a `Finsuma:` comment.
- "Finsuma" is the internal code name (packages, app IDs, storage keys, the `/finsuma` server path).
  Don't rename those: installed apps and servers depend on them.
- Only add English strings (`desktop/src/i18n/locales/en.json`). Other languages come from upstream.
