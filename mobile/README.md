# Satsuma Player for Android

The Android app of [Satsuma Player](../README.md), built on
[Tempus](https://github.com/eddyizm/tempus) by eddyizm (originally
[Tempo](https://github.com/CappielloAntonio/tempo) by CappielloAntonio). GPL-3.0, see
[LICENSE](LICENSE) and the root [NOTICE](../NOTICE).

## Build

Needs JDK 21 and the Android SDK.

| Flavor | App ID | What it is |
| --- | --- | --- |
| `finsuma` | `com.finsuma.android` | Full build with Android Auto and Chromecast |
| `degoogled` | `com.finsuma.android.degoogled` | No Google libraries |

```bash
./gradlew assembleFinsumaDebug        # debug APK (installs next to release, ".debug" ID)
./gradlew assembleFinsumaRelease assembleDegoogledRelease
./gradlew testFinsumaDebugUnitTest    # unit tests
```

Releases are built by the root `.github/workflows/release.yml`; pull requests that touch
`mobile/` get a debug APK from `.github/workflows/android-debug.yml`.

## Notes

- This folder is a `git subtree` of Tempus. The source package was renamed to
  `com.cameronstorer.finsuma`, so upstream pulls need their package renamed too.
- Changes to Tempus files are marked with a `Finsuma:` comment.
- `bin/` builds the FFmpeg decoder `.aar` in `libs/`.
- Store listing text and screenshots live in `fastlane/metadata/`.

Thanks to the Tempus and Tempo contributors.
