# Satsuma Player for desktop

The Electron app of [Satsuma Player](../README.md), built on
[Feishin](https://github.com/jeffvli/feishin) by jeffvli. GPL-3.0, see the root
[LICENSE](../LICENSE) and [NOTICE](../NOTICE).

Run everything from this folder (Node 22+, pnpm 11):

```bash
pnpm install
pnpm run dev           # start the app
pnpm run lint          # typecheck, eslint, stylelint
pnpm run package:dev   # quick unpacked build
```

`src/main` is the Electron main process, `src/preload` the bridge, `src/renderer` the UI,
`src/remote` the remote-control page, and `src/shared` code used by all of them. Personal settings
(your server address) go in `.env.local` here, which git ignores. Releases are built by
`.github/workflows/release.yml`; see [docs/finsuma/releasing.md](../docs/finsuma/releasing.md).
