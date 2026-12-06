---
title: Calls on your server
description: "Run the LiveKit media server that ships with the compose stack so people can call from conversations: one setup script, two DNS names, the firewall ports and bandwidth."
---

Calls in conversations ([Call from a conversation](../apps/chat-calls.md)) go through a [LiveKit](https://livekit.io) media server on your server. The compose stack ships it as the `livekit` service, off until you set it up. Liaison creates the rooms, hands each person a short-lived token, and receives the media server's events. Without a media server, Liaison works as before and shows no **Call** button. It also schedules none of the calls' minute jobs, and a start without a media server removes the ones an earlier start with calls left behind.

Calls need Liaison on a domain with https ([TLS + DNS](../runbooks/production-bootstrap.md#tls--dns)): browsers only use the microphone and camera on a secure page. Setting up calls takes 10 to 20 minutes, plus the time your DNS changes take to apply.

## Turn calls on

1. On the server, from the clone, run the setup script with your domain:

   ```sh
   deploy/calls-setup.sh --domain example.com
   ```

   It generates the media server's key pair into `deploy/.env` (a rerun keeps it; `--rotate-keys` makes a new one), writes the other `LIVEKIT_*` values, and adds `calls` to `COMPOSE_PROFILES` so `docker compose up -d` starts the `livekit` service. It never prints the secret. It then prints the DNS records, the firewall rules and the Caddy lines below, filled in for your server.

   Behind NAT (an elastic or floating address that is not on the server itself), add `--public-ip <that address>`. On a rolling deploy, add `--webhook-url https://<your Liaison host>/webhooks/livekit`.

2. Add two DNS records to the server's public address, both **DNS only** (not proxied: media and TURN cannot pass through an HTTP proxy):

   | Name | Type | Used for |
   |---|---|---|
   | `rtc.<domain>` | A | Signalling, the `wss://` address browsers and phones connect to |
   | `turn.<domain>` | A | The TURN relay over TLS |

3. Open the firewall (your cloud provider's and the host's) from anywhere:

   | Port | Why |
   |---|---|
   | UDP 50000-60000 | Audio and video |
   | TCP 7881 | Media over TCP, when UDP is blocked |
   | UDP 3478 | TURN relay over UDP |
   | TCP 443 | Already open for https; TURN over TLS shares it |

   Never open 7880 (signalling and the media server's API, reached through your https edge) or 5349 (the plain TURN listener behind the TLS edge). A host firewall that filters incoming traffic, such as ufw, must also let the Docker networks reach 7880: the app container calls the media server on the server's own address (the script prints the rule).

4. Add the signalling site to your Caddyfile and reload Caddy:

   ```caddy
   rtc.example.com {
   	reverse_proxy 127.0.0.1:7880 {
   		flush_interval -1
   		transport http {
   			read_timeout 0
   			write_timeout 0
   		}
   	}
   }
   ```

5. Start it: `docker compose -f deploy/docker-compose.yml up -d`. This starts `livekit` and restarts the app with the new values.

Check: `curl -fsS https://rtc.example.com/` answers `OK`, and **Settings › Calls** says calls are on ([Settings](../admin/settings.md#set-up-calls)). Liaison checks the media server every 20 seconds; while a check fails, calls are off and **Settings › Calls** says why.

The same steps are in `liaison guide server` (surface **Calls in conversations**), which the setup skill follows.

## TURN over TLS

Some networks allow nothing but TLS on port 443. To let people on those networks call, the media server's TURN relay shares port 443 with your web server: a layer-4 edge in front of both reads the name each connection asks for, sends `turn.<domain>` to the media server and everything else to your https sites. LiveKit always tells clients to use `turns:turn.<domain>:443`, so this edge is the only way to offer TURN over TLS.

With Caddy, that needs a Caddy built with the [layer4 module](https://github.com/mholt/caddy-l4) (`xcaddy build --with github.com/mholt/caddy-l4`). The setup script prints the global options to add: Caddy takes TCP 443 through layer4, ends TLS for `turn.<domain>` with its own certificate and passes it to the media server on 127.0.0.1:5349, and passes every other connection (with the client's address, through the PROXY protocol) to your https sites, which move to port 8443.

Without a layer-4 edge, skip it: media over TCP 7881 and TURN over UDP 3478 cover most networks, and only a network that allows nothing but TLS on 443 cannot join a call.

## What the compose stack runs

The `livekit` service (profile `calls`) is LiveKit pinned by version and digest, on the host network (media needs its own UDP ports), with no capability, a read-only filesystem, an unprivileged user, and limits you can change in `deploy/.env`: `LIVEKIT_MEM_LIMIT` (default 1g) and `LIVEKIT_CPUS` (default 2.0). Its configuration is written from `deploy/.env`: the key pair, `LIVEKIT_NODE_IP` (the address it gives clients for media), `LIVEKIT_TURN_DOMAIN` and `LIVEKIT_WEBHOOK_URL` (where it posts its events, the app on this server by default). It runs one node, with no Redis.

The app reaches it at `livekit-host`, a name mapped to `LIVEKIT_HOST_IP` (an address of the server itself). The app reads four values:

| Variable | What it is |
|---|---|
| `LIVEKIT_URL` | Where Liaison reaches the media server's API: `http://livekit-host:7880` beside the compose stack |
| `LIVEKIT_PUBLIC_URL` | The signalling address browsers and phones connect to, `wss://rtc.<domain>`. Defaults to `LIVEKIT_URL` |
| `LIVEKIT_API_KEY` | The media server's API key |
| `LIVEKIT_API_SECRET` | The media server's API secret |

Calls stay off until `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` are all set, and while `LIVEKIT_PUBLIC_URL` is not a `wss://` address. The media server posts its events to `/webhooks/livekit`, signed with the same key pair; Liaison checks each delivery's signature and ignores repeats.

A media server of your own elsewhere works too: set the four values to it and leave the `calls` profile off.

## Plan bandwidth

The cost of calls is outgoing bandwidth, not CPU. Measured on 2 and 4 vCPU servers:

- a 10-person call with every camera on sends about 50 Mbit/s (about 22 GB an hour);
- a 10-person call on audio only sends about 5 Mbit/s;
- the media server stayed under 15 % CPU.

A call holds up to 25 people. A restart of the media server ends the calls in progress; people join again from the conversation.

## Turn on transcripts

Transcripts need a transcription model ([Models](../agents/models.md)) and the Knowledge app. Each person's browser or app uploads their own microphone in short pieces; Liaison transcribes them, deletes the audio, and writes the transcript after the call. Admins switch **Transcribe new calls by default** on or off in **Settings › Calls**.

The transcript and summary documents, and their links on the call card, appear about half a minute after the call ends. A piece of audio whose transcription has not come back within 15 seconds is sent once more (to the backup transcription model when the organization uses the default one, else to the same model), so one slow answer neither holds the summary nor loses words. Set `CALLS_CHUNK_BACKUP_AFTER_MS` to change the wait, or to `0` to turn this off. Each request to the transcription provider is cut off after 20 seconds (`CALLS_CHUNK_TIMEOUT_MS`).

Call audio is transcribed on its own job lane, so a burst of uploads or other file work never holds a call's transcript back. Each job host runs 8 transcriptions at once by default, enough for about 40 people speaking at the same time; set `CALLS_TRANSCRIBE_CONCURRENCY` to change it (it waits on the provider and holds no database connection). When transcription falls behind, the transcript waits for the remaining audio (up to 8 minutes after the call) rather than marking it "[inaudible]"; "[inaudible]" means a piece whose transcription failed for good.
