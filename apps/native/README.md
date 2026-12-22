# Native apps

The iOS app (SwiftUI, `ios/`), the Android app (Jetpack Compose, `android/`) and the shared
Kotlin Multiplatform core they both link (`core/`). Gradle builds the core and the Android
app; the Xcode project builds the core through Gradle (it needs a JDK 21 in `JAVA_HOME` and
the Android SDK in `ANDROID_HOME`).

| What | Command (from `apps/native/`) |
|---|---|
| Core + Android unit tests | `./gradlew core:jvmTest android:testDebugUnitTest` |
| Android lint | `./gradlew android:lintDebug` |
| iOS unit tests | `xcodebuild test -project ios/Liaison.xcodeproj -scheme Liaison -destination 'platform=iOS Simulator,name=iPhone 17 Pro'` |
| iOS UI tests (simulator, never in CI) | the same with `-scheme LiaisonUITests` |
| Performance budgets | `bun scripts/native-perf.ts --ios` or `--android` (from the repo root, below) |
| Screen reader labels | `bun scripts/native-a11y-audit.ts <walk output dir>` (from the repo root, below) |

## Screen reader labels

Every control a person can activate says what it is to VoiceOver and TalkBack. The walk
harnesses (`ios/LiaisonUITests/WalkShotsUITests.swift`, the androidTest `WalkShotsTest`) save
the accessibility tree next to each screenshot (`<name>.ax.txt` on iOS, `<name>.xml` on
Android); `scripts/native-a11y-audit.ts` reads every dump under the folders it is given and
lists each button, link, field, switch, tab or row that has no label (iOS: no label, or an
SF Symbol name read letter by letter; Android: no text, content description or hint of its
own or of a child). Exit code 0 means every control is labelled, 1 that one is not.

## Performance budgets

The budgets the apps are held to:

| Budget | Limit |
|---|---|
| Cold start to an interactive Home, warm cache | ≤ 1.5 s |
| 10 s fling of a 500-message conversation | iOS hitch ratio < 5 ms/s; Android JankStats janky frames < 1% |
| Memory after a 20-screen walk | ≤ 300 MB |

`scripts/native-perf.ts` runs the measuring tests of one platform, reads their figures and
prints each budget with the measured number, pass or fail, and where it was measured (the
simulator or device, the host and its load before and after). It is not part of CI: run it
by hand, nightly, or on a device before a release. Exit code 0 means every budget passed,
1 that one failed, 2 that a figure could not be measured.

```sh
# iOS: the LiaisonPerf scheme on the "iPhone 17 Pro" simulator (or --udid / --device-name)
bun scripts/native-perf.ts --ios
# Android: on a running emulator or device, or start an emulator and stop it after
bun scripts/native-perf.ts --android --avd Pixel_9
# Judge figures measured earlier (the results folder a run printed)
bun scripts/native-perf.ts --check /path/to/results
```

Run one platform at a time: the script refuses to start a simulator while an Android
emulator runs, and the reverse. On a shared build machine, hold its build lock for the
whole run.

### What is measured

Both apps run on seeded data, so every run measures the same work: 12 Home items, 24
conversations, and a 500-message conversation where every 7th message mentions the user,
every 5th carries reactions and every 13th a picture.

**iOS** (`ios/LiaisonUITests/NativePerfUITests.swift`, scheme `LiaisonPerf`; the
`LiaisonUITests` scheme skips it). The app runs on its stand-in core (`-LiaisonStub`), built
Debug (the stand-in and the probes exist only there) but optimised like Release (Swift `-O`,
the core's release framework).

- Cold start: XCTest's `XCTApplicationLaunchMetric` (to the first responsive frame), and the
  app's own time from process start to the first frame after Home's rows arrived (the
  `perf-probe` element, `-LiaisonPerfProbe`), median of 5 cold launches. The stand-in core
  answers from memory at once, which stands for the warm cache.
- Fling: the conversation screen's display-link probe (`hitch-probe`): hitch milliseconds per
  second over 10 s of fast swipes, after 5 s at rest for the idle figure; then XCTest's
  scroll signposts (`XCTOSSignpostMetric.scrollingAndDecelerationMetric`). On a device the
  signposts report the platform's hitch time ratio and the script uses it; a simulator
  reports durations only, so the probe's figure is used there.
- Memory: the app's physical footprint (`phys_footprint`, what iOS's memory limit counts)
  after the 20-screen walk, and XCTest's `XCTMemoryMetric` over the walk.

**Android** (`android-benchmark/`, Macrobenchmark). It installs the app's `benchmark` build:
a release build signed with the debug key, profileable, whose own sources
(`android/src/benchmark/`) start the app signed in on a seeded stand-in server, with the
real offline cache, pictures served on the loopback, and JankStats on every window. That
build is never shipped.

- Cold start: `StartupTimingMetric`'s time to full display; the app calls
  `reportFullyDrawn()` two frames after Home's rows reached its model. Median of 6 cold
  launches; the first fills the offline cache. Compilation: profile-guided, after 3 warm-up
  runs (the app ships no baseline profile yet).
- Fling: 10 s of flings (toward older messages for 6 s, then back) on a cold-started
  conversation, 3 times. The figure is JankStats' janky frames over all frames;
  `FrameTimingMetric`'s frame overruns are shown beside it.
- Memory: `dumpsys meminfo` total PSS (and RSS) after the 20-screen walk.

### Reading the numbers

A simulator or an emulator shares the host's CPU and has no real display or GPU: it misses
frames on its own (an idle conversation on a busy host shows tens of milliseconds of hitch
per second) and its timings move with the host's load. Their figures are indicative and
useful to compare runs on the same machine; a budget is met only by a run on a device
(`bun scripts/native-perf.ts --android --serial <device>`; on iOS, run the `LiaisonPerf`
scheme on a connected iPhone from Xcode and read the `NATIVE_PERF` lines and the result
bundle's metrics: the script drives simulators only).

## Strings

The iOS and Android apps take their copy from the shared i18n dictionaries
(`packages/shared/src/i18n/locales/{en,fr}/<ns>.json`). `strings/keys.json` lists the keys the
apps use, sorted, plus the iOS Info.plist usage descriptions and the `androidOnly` keys the iOS
catalog leaves out.

The platform catalogs are generated at build time and never committed:

- Android: `generate<Variant>NativeStrings` writes `values/strings.xml` and
  `values-fr/strings.xml` under `android/build/generated/res/` and adds them to the variant's
  resources.
- iOS: the "Compile string catalogs" build phase (`ios/scripts/compile-strings.sh`) runs
  `./gradlew generateIosStrings` (into `build/generated/native-strings/ios/`) and compiles
  `Localizable.xcstrings` and `InfoPlist.xcstrings` into the app and the notification
  extension.

Both run the same generator, `build-logic/src/main/kotlin/sh/liaison/build/NativeStrings.kt`,
with only a JDK. To add a string: put it in the English JSON, run `bun run i18n:fr` for the
French, add its key to `strings/keys.json` in sorted order, and run `bun run native:i18n:check`,
which checks the sources (every key in English and French, same placeholders, plurals with a
count, Android names, `androidOnly`).

Merges: `strings/keys.json` merges line by line (`merge=union` in `.gitattributes`). A conflict
in the nested locale files resolves with `python3 scripts/native-merge-strings.py`, then
`bun run native:i18n:check`. A branch made before the catalogs left git may hit a modify/delete
conflict on them: keep the deletion (`git rm` the file).
