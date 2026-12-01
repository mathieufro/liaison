// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE MEDIA ROOM (spec C4). One LiveKit Room per call, held by the calls
// store (never by a view, D27). Options: adaptive stream (video sized to the
// tile that shows it, at the screen's pixel density: the stage's big tile
// takes the high layer, a filmstrip thumbnail the low one) and dynacast
// (layers nobody watches are paused), the camera captured at 720p and
// simulcast in three layers (180p, 360p, 720p), audio with RED and DTX, the
// screen share captured at 1080p as text (sharp, never downscaled to keep
// the frame rate) and published as its own track. The store sees the room through `CallRoomHandle`: the mic
// track the transcript recorder follows (it changes on a device switch, a
// track restart or a republish after a reconnect), the connection (LiveKit
// recovering the signal or the media, S7) and the end of the room.

import {
  type LocalTrack,
  type LocalTrackPublication,
  Room,
  RoomEvent,
  ScreenSharePresets,
  Track,
  TrackEvent,
  VideoPresets,
} from "livekit-client"

/** The room's link to the media server: up, or LiveKit recovering it (S7). */
export type CallConnection = "connected" | "reconnecting"

export interface CallRoomHandle {
  /** The LiveKit room, for the call panel's tiles (T2.3). */
  readonly room: Room | null
  /** The published microphone's media track, null while none is published. */
  micTrack: () => MediaStreamTrack | null
  /** Called with the new mic media track (or null) each time it changes. */
  onMicTrack: (listener: (track: MediaStreamTrack | null) => void) => () => void
  /**
   * "reconnecting" when LiveKit lost the signal or the media and is recovering
   * them (SignalReconnecting comes first, at the signal's ping timeout; a full
   * Reconnecting follows when ICE failed), "connected" once Reconnected.
   */
  onConnection: (listener: (state: CallConnection) => void) => () => void
  /**
   * The room's metadata (the server's transcription state, contract v1 in
   * `room-metadata.ts`): called at once with the current metadata when there
   * is one, then on every RoomMetadataChanged.
   */
  onRoomMetadata: (listener: (metadata: string) => void) => () => void
  /** The room ended without us leaving it (server closed it, removed, network gone). */
  onDisconnected: (listener: (reason: string | null) => void) => () => void
  setMicrophoneEnabled: (enabled: boolean) => Promise<void>
  setCameraEnabled: (enabled: boolean) => Promise<void>
  setScreenShareEnabled: (enabled: boolean) => Promise<void>
  disconnect: () => Promise<void>
}

export type ConnectCallRoom = (grant: { url: string; token: string }) => Promise<CallRoomHandle>

/** How a screen is captured and published (exported for its test, design review B4). */
export function screenShareOptions() {
  return {
    capture: {
      resolution: ScreenSharePresets.h1080fps15.resolution,
      contentHint: "text" as const,
      selfBrowserSurface: "exclude" as const,
    },
    publish: { degradationPreference: "maintain-resolution" as const },
  }
}

/** The Room options every call uses (exported for its test). */
export function callRoomOptions() {
  return {
    // Each remote video asks for the layer its element needs at the screen's
    // real pixel density: the stage's big tile takes the high layer, the
    // filmstrip the low one (S33, S5: a layer to drop to under throttling).
    adaptiveStream: { pixelDensity: "screen" as const },
    dynacast: true,
    audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    // 720p capture: with the two layers below, three simulcast layers (S5).
    videoCaptureDefaults: { resolution: VideoPresets.h720.resolution },
    publishDefaults: {
      simulcast: true,
      videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
      red: true,
      dtx: true,
      screenShareEncoding: ScreenSharePresets.h1080fps15.encoding,
    },
  }
}

export const connectCallRoom: ConnectCallRoom = async ({ url, token }) => {
  const room = new Room(callRoomOptions())
  const micListeners = new Set<(track: MediaStreamTrack | null) => void>()
  const endListeners = new Set<(reason: string | null) => void>()
  const connectionListeners = new Set<(state: CallConnection) => void>()
  const metadataListeners = new Set<(metadata: string) => void>()
  const tellConnection = (state: CallConnection) => {
    for (const listener of connectionListeners) listener(state)
  }
  let leaving = false
  let watched: LocalTrack | null = null

  const micPublication = (): LocalTrackPublication | undefined =>
    room.localParticipant.getTrackPublication(Track.Source.Microphone)
  const micTrack = () => micPublication()?.track?.mediaStreamTrack ?? null
  const announce = () => {
    const track = micTrack()
    for (const listener of micListeners) listener(track)
  }
  // A device switch or a recovered capture restarts the SAME LocalAudioTrack
  // on a new media track: the recorder must follow it.
  const watch = (track: LocalTrack | undefined) => {
    if (watched === track) return
    watched?.off(TrackEvent.Restarted, announce)
    watched = track ?? null
    watched?.on(TrackEvent.Restarted, announce)
  }

  room
    .on(RoomEvent.LocalTrackPublished, (publication) => {
      if (publication.source !== Track.Source.Microphone) return
      watch(publication.track)
      announce()
    })
    .on(RoomEvent.LocalTrackUnpublished, (publication) => {
      if (publication.source !== Track.Source.Microphone) return
      watch(undefined)
      announce()
    })
    .on(RoomEvent.SignalReconnecting, () => tellConnection("reconnecting"))
    .on(RoomEvent.Reconnecting, () => tellConnection("reconnecting"))
    .on(RoomEvent.Reconnected, () => tellConnection("connected"))
    .on(RoomEvent.RoomMetadataChanged, (metadata) => {
      for (const listener of metadataListeners) listener(metadata)
    })
    .on(RoomEvent.Disconnected, (reason) => {
      watch(undefined)
      if (leaving) return
      for (const listener of endListeners) listener(reason === undefined ? null : String(reason))
    })

  await room.connect(url, token)
  await room.localParticipant.setMicrophoneEnabled(true)

  return {
    room,
    micTrack,
    onMicTrack: (listener) => {
      micListeners.add(listener)
      return () => micListeners.delete(listener)
    },
    onConnection: (listener) => {
      connectionListeners.add(listener)
      return () => connectionListeners.delete(listener)
    },
    onRoomMetadata: (listener) => {
      metadataListeners.add(listener)
      if (room.metadata) listener(room.metadata)
      return () => metadataListeners.delete(listener)
    },
    onDisconnected: (listener) => {
      endListeners.add(listener)
      return () => endListeners.delete(listener)
    },
    setMicrophoneEnabled: async (enabled) => {
      await room.localParticipant.setMicrophoneEnabled(enabled)
    },
    setCameraEnabled: async (enabled) => {
      await room.localParticipant.setCameraEnabled(enabled)
    },
    setScreenShareEnabled: async (enabled) => {
      const opts = screenShareOptions()
      await room.localParticipant.setScreenShareEnabled(enabled, opts.capture, opts.publish)
    },
    disconnect: async () => {
      leaving = true
      await room.disconnect()
    },
  }
}
