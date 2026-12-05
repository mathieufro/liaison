# Native parity: surfaces, vectors, the fixture app and the add-on parity gate

- `surfaces.json`: every surface of the web app and its status on iOS and Android (`native:parity:check`).
- `frame-path-vectors.json`: the frame client's path normalisation cases, shared by the web and both apps.
- `fixture-app/`: the conformance app (every view kind, host call, control message and settings block, plus a
  `hostile` view). Never in the catalogue; a test box gets it from the seed engine
  (`liaison seed --tier lively ... --app-package <file.liaisonapp>`, the package built with
  `bun scripts/freeze-app.ts parity-fixture --app-dir apps/native/parity/fixture-app --out-dir <dir>`).

## The add-on parity gate

Every `addon-tab:*` and `addon-detail:*` view of the bundled apps and the fixture's views opened in the
native container, on a test box that has every catalog app (`--all-catalog-apps`) and the fixture installed.

1. Plan: `bun scripts/native-parity-gate-plan.ts plan --server <origin> --session <file> --out parity-gate-plan.json`.
   A view the box cannot fill (app missing, no row for an id) carries `seedGap`: it is red, never skipped.
2. Harness, one per platform, debug/test builds only; it opens each view by its web link on the
   current server, waits for the first render or 10 s, records, and writes NDJSON:
   - Android: `ParityGateTest` (instrumented, `android/src/androidTest/.../parity/`), results in
     `/sdcard/Android/data/sh.liaison.mobile/files/parity/` (`adb pull`).
   - iOS: `ParityGateUITests` (XCUITest) launches the Debug app with the arguments below; the app's
     own run (`Liaison/Parity/ParityGateRun.swift`, reading the probe in-process) writes the results
     in the app container's `Documents/parity/` (`xcrun simctl get_app_container <udid> sh.liaison.mobile data`)
     and shows `done` in the `parity-gate-status` label the test waits for. The test reads the
     values from its environment (`TEST_RUNNER_PARITY_SERVER`, `_SESSION`, `_PLAN`, `_ONLY` given to
     `xcodebuild test-without-building`).
3. Judge: `bun scripts/native-parity-gate-plan.ts judge --plan <plan> --results <ndjson> --out verdict.json`.

### Arguments (Android instrumentation arguments `-e`, iOS launch arguments `-<name> <value>`)

| name | value |
|-|-|
| `parityServer` | the box's origin as the device reaches it (`http://localhost:<port>`: `adb reverse` on Android; the simulator shares the host's loopback) |
| `paritySession` | a refresh token minted on the box; written into the app's session store as a sign-in leaves it |
| `parityPlan` | the plan file the device reads (Android `/data/local/tmp/parity-gate-plan.json`; iOS a host path) |
| `parityOnly` | optional: one app's views |

Release builds never compile the code that reads them: on Android it lives only in the instrumented test
APK (guard `ParityHarnessGuardTest`); on iOS it sits under `#if DEBUG` (guard
`ParityHarnessGuardTests`: no mention of these names or the harness outside a DEBUG branch).

### NDJSON lines

- `{"type":"run","platform":"android|ios","device":"...","server":"...","startedAt":<ms>,"views":<n>}` first.
- Android only, next: one `{"type":"warmup", ...}` (same fields, `open: 0`, no screenshot): the plan's first view opened
  untimed (up to 60 s), so a just-booted emulator's web view engine start is not charged to the first views. The
  judge reads only `view` lines.
- One `{"type":"view", ...}` per open: `id`, `app`, `kind`, `path`, `open` (1 = first, 2.. = warm), `warm`,
  `dispatchAt` (ms, when the link was handed to the router), `initMs` (when the bundle went to the frame), and either `notRun: "<why>"`, `noFrame: true`,
  or the frame's figures from `AppHostProbe` / `AppHostMetrics`: `readyMs`, `firstRenderMs` (from dispatch to
  the first `height > 0` after `init`), `height`, `callsReceived`, `callsAnswered`, `unansweredHostCalls`,
  `pendingCalls` (the methods still unanswered after the view settled: every call answered and 1.5 s quiet, at most 8 s), `frameErrors`, `missingExport`, `loadFailure`, `dropped` (`{"out-of-schema":1,...}`), `calls`
  (`[{"method","ok","reason"?,"legacy"?}]`, from `AppHostMetrics.outcomes`), `screenshot` (file name next to
  the NDJSON), `screenshotUniform` (the web view's pixels are one colour: blank).
- After the first opens, each app's first tab is opened `warmRepeats` (3) more times (`warm: true`).
- `{"type":"end","endedAt":<ms>}` last; a run without it is red.
