# LiaisonCalls (iOS call engine)

The iPhone's call engine for Liaison calls: PushKit VoIP rings, the CallKit provider,
the LiveKit Swift SDK room, the CallKit audio-session sequence, transcript chunks from
the local audio track renderer, the ring poll and `finalSeq` on leave. It has no UI and
does no networking of its own: the host app gives it a `CallsAPI` and draws the call
screen from `CallsEngine.calls` (and `room(callId:)` for video).

## Embed it

1. Add the package (`apps/native/ios/Packages/LiaisonCalls`) to the app target, product `LiaisonCalls`.
2. Make one `CallsEngine(api:deviceId:)` at launch and call `start()` from
   `application(_:didFinishLaunchingWithOptions:)`: a VoIP push that relaunches a killed app
   reaches only a PushKit registry made before the first scene.
3. Implement `CallsAPI` with the app's own client (or use `URLSessionCallsAPI` with a
   `CallsSessionProvider`). Every call must work with the phone locked: keep the session's
   refresh credential readable after first unlock (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`).
4. Push tokens, alert first, then VoIP paired with it (D34; the native app, b4a9, does the same).
   The server refuses a VoIP token without `pairedTokenId` (422), so the order is fixed:
   1. `registerForRemoteNotifications()`, then post the APNs alert token to each signed-in
      server: `POST /api/push/tokens {platform:"ios", token, kind:"alert", environment,
      app:"native"}` (`URLSessionCallsAPI.registerAlert`). Keep the answer's `id`: the alert row.
   2. `CallsEngineDelegate.callsEngine(_:didUpdateVoIPToken:environment:)`: post the VoIP token
      once that id is known, `POST /api/push/tokens {platform:"ios", token, kind:"voip",
      environment, pairedTokenId: <the alert row id>, app:"native"}` (`registerVoIP`, which
      refuses to send without a valid pair id: `voip_unpaired`). A token that arrives before
      the alert row waits for it.
   3. On sign-out delete both (`DELETE /api/push/tokens`); dropping the alert row drops its
      paired VoIP row on the server too.
5. Forward the socket's `call_ring` frames (`reportRing`), `call_ring_cancel` and call events
   (`ringChanged`), and transcription switched off or taken over by another of the person's
   devices (`stopTranscription(callId:reason:)`, `.transcriptionOff` / `.otherDevice`). The
   engine also stops on its own when the room metadata says transcription is off
   (`{"v":1,"transcription":false,…}`, which reaches a locked phone whose socket sleeps) and
   when the server refuses a chunk with a stop.
6. The call screen: `CallSnapshot` carries `transcription`, `reconnecting` and `participants`
   (one `CallParticipant` per identity, this device first, then join order). Camera tiles
   come from `createVideoView(callId:identity:)` (nil without an unmuted camera; ask again when
   `cameraEnabled` flips) and go back with `releaseVideoView(_:)`. Set `appCallScreen` to show
   the app's own call screen: the engine calls it when a call goes live with the app in front
   and the phone unlocked, and when the person comes back to the app during a call; a locked
   phone stays on the CallKit screen.
7. Ask for the microphone before the first call (`CallsEngine.requestMicrophone()`): a call
   answered on the lock screen cannot show the prompt.
8. App target: `UIBackgroundModes` `audio` and `voip`, the `aps-environment` entitlement,
   `NSMicrophoneUsageDescription` and `NSCameraUsageDescription` worded for calls.

## Test

- `swift test --package-path apps/native/ios/Packages/LiaisonCalls`: Core (payload, ring
  machine, chunk writer, seqs) and the reference API over a stub `URLProtocol`, on the Mac.
- `Example/`: a minimal host app (email + password sign-in, alert then paired VoIP registration, an outgoing
  call by thread id, controls, the engine's log on screen) for a device test. DEBUG builds
  take `LIAISON_CALLS_DEBUG_NO_CALLKIT=1` (the Simulator has no CallKit),
  `LIAISON_CALLS_DEBUG_SESSION=<server>|<token>` and `LIAISON_CALLS_DEBUG_RING=<payload json>`.
- Logs: subsystem `sh.liaison.mobile`, category `calls`, one line per state change.
