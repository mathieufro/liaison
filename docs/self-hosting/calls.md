---
title: Calls on your server
description: "Run a LiveKit media server beside Liaison so people can call from conversations: environment variables, DNS names, ports and bandwidth."
---

Calls in conversations ([Call from a conversation](../apps/chat-calls.md)) go through a [LiveKit](https://livekit.io) media server that you run beside Liaison. Liaison creates the rooms, hands each person a short-lived token, and receives the media server's events. Without a media server, Liaison works as before and shows no **Call** button.

## Connect Liaison to the media server

Set these on the Liaison app (all four, then restart it):

| Variable | What it is |
|---|---|
| `LIVEKIT_URL` | Where Liaison reaches the media server's API, for example `http://host.docker.internal:7880` beside the compose stack |
| `LIVEKIT_PUBLIC_URL` | The signalling address browsers and phones connect to, for example `wss://rtc.example.com`. Defaults to `LIVEKIT_URL` |
| `LIVEKIT_API_KEY` | The media server's API key |
| `LIVEKIT_API_SECRET` | The media server's API secret |

Calls stay off until `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` are all set. Liaison then checks the media server every 20 seconds; while a check fails, calls are off and **Settings › Calls** says why ([Settings](../admin/settings.md#set-up-calls)).

Point the media server's webhook at `https://<your-liaison-host>/webhooks/livekit`, signed with the same key pair. Liaison checks each delivery's signature and ignores repeats.

## Open the network

| What | Port | Why |
|---|---|---|
| DNS `rtc.<domain>` | TCP 443 (HTTPS) | Signalling (`LIVEKIT_PUBLIC_URL`) |
| DNS `turn.<domain>` | | TURN relay name |
| Media | UDP 50000-60000 | Audio and video |
| Media over TCP | TCP 7881 | When UDP is blocked |
| TURN/UDP | UDP 3478 | Relay |
| TURN/TLS | TCP 443 | For networks that allow nothing else |

TURN/TLS shares port 443 with your web server. Put a layer-4 (SNI) edge in front of both, so connections for `turn.<domain>` reach the media server and everything else reaches the web server.

## Plan bandwidth

The cost of calls is outgoing bandwidth, not CPU. Measured on a 4 vCPU server:

- a 10-person call with every camera on sends about 50 Mbit/s;
- a 10-person call on audio only sends about 5 Mbit/s;
- the media server stayed under 15 % CPU.

A call holds up to 25 people.

## Turn on transcripts

Transcripts need a transcription model ([Models](../agents/models.md)) and the Knowledge app. Each person's browser or app uploads their own microphone in short pieces; Liaison transcribes them, deletes the audio, and writes the transcript after the call. Admins switch **Transcribe new calls by default** on or off in **Settings › Calls**.
