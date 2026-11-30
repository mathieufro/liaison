// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE ROOM AS THE CALL PANEL SEES IT (CH-CALL-PANEL). One tile per
// participant identity (`<userId>:<deviceId>`, so one person on two devices is
// two tiles, S28): name, speaking, mic on, connection quality, the camera and
// screen tracks to attach. LiveKit's Room is an event emitter, not reactive
// data: every event that can change a tile bumps one version signal and the
// tiles are re-read from the room. Whether the room is reconnecting is the
// calls store's (its phase, S7), so the panel and the mini bar agree. Remote audio is played by the shell's
// CallAudio (it must keep playing away from the thread, D27), not here.

import { RoomEvent, Track } from "livekit-client"
import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from "solid-js"

export type TileQuality = "excellent" | "good" | "poor" | "lost" | "unknown"

/** The part of a LiveKit track the panel attaches. */
export interface AttachableTrack {
  attach: (element: HTMLMediaElement) => HTMLMediaElement
  detach: (element: HTMLMediaElement) => HTMLMediaElement
}

interface PublicationLike {
  track?: unknown
  isMuted?: boolean
}

export interface ParticipantLike {
  identity: string
  name?: string
  isSpeaking: boolean
  connectionQuality: string
  isMicrophoneEnabled: boolean
  getTrackPublication: (source: Track.Source) => PublicationLike | undefined
}

export interface RoomLike {
  localParticipant: ParticipantLike
  remoteParticipants: Map<string, ParticipantLike>
  state?: string
  on: (event: string, listener: (...args: unknown[]) => void) => unknown
  off: (event: string, listener: (...args: unknown[]) => void) => unknown
}

export interface CallTile {
  identity: string
  userId: string
  name: string
  isLocal: boolean
  speaking: boolean
  micEnabled: boolean
  quality: TileQuality
  camera: AttachableTrack | null
  screen: AttachableTrack | null
}

const WATCHED: string[] = [
  RoomEvent.ParticipantConnected,
  RoomEvent.ParticipantDisconnected,
  RoomEvent.TrackSubscribed,
  RoomEvent.TrackUnsubscribed,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
  RoomEvent.LocalTrackPublished,
  RoomEvent.LocalTrackUnpublished,
  RoomEvent.ActiveSpeakersChanged,
  RoomEvent.ConnectionQualityChanged,
  RoomEvent.ParticipantNameChanged,
  RoomEvent.Reconnecting,
  RoomEvent.Reconnected,
  RoomEvent.ConnectionStateChanged,
]

const QUALITIES = new Set(["excellent", "good", "poor", "lost"])

function videoOf(p: ParticipantLike, source: Track.Source): AttachableTrack | null {
  const pub = p.getTrackPublication(source)
  const track = pub?.track as Partial<AttachableTrack> | undefined
  if (!track || pub?.isMuted || typeof track.attach !== "function") return null
  return track as AttachableTrack
}

/** The user id in a member identity (`<userId>:<deviceId>`). */
export function userIdOfIdentity(identity: string): string {
  const at = identity.indexOf(":")
  return at > 0 ? identity.slice(0, at) : identity
}

function tileOf(p: ParticipantLike, isLocal: boolean): CallTile {
  return {
    identity: p.identity,
    userId: userIdOfIdentity(p.identity),
    name: p.name ?? "",
    isLocal,
    speaking: p.isSpeaking,
    micEnabled: p.isMicrophoneEnabled,
    quality: (QUALITIES.has(p.connectionQuality) ? p.connectionQuality : "unknown") as TileQuality,
    camera: videoOf(p, Track.Source.Camera),
    screen: videoOf(p, Track.Source.ScreenShare),
  }
}

export interface RoomView {
  tiles: Accessor<CallTile[]>
}

/** The tiles of a room (call inside a component or root). */
export function createRoomView(room: Accessor<RoomLike | null>): RoomView {
  const [version, setVersion] = createSignal(0)

  createEffect(() => {
    const r = room()
    if (!r) return
    const bump = () => setVersion((v) => v + 1)
    for (const event of WATCHED) r.on(event, bump)
    onCleanup(() => {
      for (const event of WATCHED) r.off(event, bump)
    })
  })

  const tiles = createMemo(() => {
    version()
    const r = room()
    if (!r) return []
    return [
      tileOf(r.localParticipant, true),
      ...[...r.remoteParticipants.values()].map((p) => tileOf(p, false)),
    ]
  })

  return { tiles }
}
