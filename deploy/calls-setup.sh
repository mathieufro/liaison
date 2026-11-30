#!/usr/bin/env bash
# SPDX-License-Identifier: FSL-1.1-ALv2
#
# Turn calls on for a self-hosted Liaison (docs/self-hosting/calls.md). Run on
# the server, from the clone, after deploy/.env exists:
#
#   deploy/calls-setup.sh --domain example.com
#
# It will:
#   - generate the media server's key pair into deploy/.env (once: a rerun keeps
#     it, --rotate-keys makes a new one), never printing the secret;
#   - write the other LIVEKIT_* values and add `calls` to COMPOSE_PROFILES, so
#     `docker compose up -d` starts the `livekit` service beside the app;
#   - print the DNS records, the firewall rules and the Caddyfile lines to add,
#     and the command that starts it.
#
# Flags:
#   --domain <domain>     rtc.<domain> carries signalling, turn.<domain> TURN/TLS.
#   --rtc-host <name>     Another signalling name than rtc.<domain>.
#   --turn-host <name>    Another TURN name than turn.<domain>.
#   --public-ip <ipv4>    The address clients send media to (LiveKit's node_ip).
#                         Default: this host's own IPv4. Set it behind NAT (an
#                         elastic or floating address that is not on the host).
#   --host-ip <ipv4>      An IPv4 of this host the app container reaches the
#                         media server on. Default: the address of the default
#                         route's interface.
#   --webhook-url <url>   Where the media server posts its events. Default: the
#                         app on this host's loopback, http://127.0.0.1:<APP_PORT>.
#                         A rolling deploy (several api ports) sets
#                         https://<your Liaison host>/webhooks/livekit.
#   --env-file <path>     The env file to edit (default: deploy/.env).
#   --rotate-keys         Make a new key pair (calls in progress drop).
#   -h, --help            Show this help.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
ENV_FILE="${SCRIPT_DIR}/.env"
DOMAIN=""
RTC_HOST=""
TURN_HOST=""
PUBLIC_IP=""
HOST_IP=""
WEBHOOK_URL=""
ROTATE=0

log() { printf '%s\n' "$*"; }
err() { printf 'error: %s\n' "$*" >&2; }
die() {
  err "$*"
  exit 1
}

print_help() { sed -n '2,33p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

need_value() { [ $# -ge 2 ] && [ -n "$2" ] || die "$1 requires a value"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) need_value "$@"; DOMAIN="$2"; shift 2 ;;
    --rtc-host) need_value "$@"; RTC_HOST="$2"; shift 2 ;;
    --turn-host) need_value "$@"; TURN_HOST="$2"; shift 2 ;;
    --public-ip) need_value "$@"; PUBLIC_IP="$2"; shift 2 ;;
    --host-ip) need_value "$@"; HOST_IP="$2"; shift 2 ;;
    --webhook-url) need_value "$@"; WEBHOOK_URL="$2"; shift 2 ;;
    --env-file) need_value "$@"; ENV_FILE="$2"; shift 2 ;;
    --rotate-keys) ROTATE=1; shift ;;
    -h | --help) print_help; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

HOSTNAME_RE='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
IPV4_RE='^((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])$'

lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

[ -n "${DOMAIN}" ] || [ -n "${RTC_HOST}" ] || die "--domain is required (calls need a domain with https: see docs/self-hosting/calls.md)"
DOMAIN="$(lower "${DOMAIN}")"
RTC_HOST="$(lower "${RTC_HOST:-rtc.${DOMAIN}}")"
TURN_HOST="$(lower "${TURN_HOST:-turn.${DOMAIN}}")"
for name in "${RTC_HOST}" "${TURN_HOST}"; do
  printf '%s' "${name}" | grep -Eq "${HOSTNAME_RE}" || die "not a host name: ${name}"
done
[ "${RTC_HOST}" != "${TURN_HOST}" ] || die "the signalling and TURN names must differ (TURN/TLS is routed by its name)"

[ -f "${ENV_FILE}" ] || die "${ENV_FILE} not found: install Liaison first (deploy/quickstart.sh or docs/runbooks/production-bootstrap.md)"
command -v openssl >/dev/null 2>&1 || die "openssl is not installed or not on PATH (needed to generate the keys)"

# The value of KEY in the env file (last one wins, like compose), without the
# single or double quotes around it.
get_var() {
  sed -n "s/^$1=//p" "${ENV_FILE}" | tail -n 1 | sed -e "s/^'\(.*\)'\$/\1/" -e 's/^"\(.*\)"$/\1/'
}

# KEY=value in place (the same portable awk as deploy/quickstart.sh).
set_var() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  if grep -q "^${key}=" "${ENV_FILE}"; then
    awk -v k="${key}" -v v="${value}" 'BEGIN{FS=OFS="="} $1==k{$0=k"="v} {print}' "${ENV_FILE}" >"${tmp}"
  else
    cp "${ENV_FILE}" "${tmp}"
    printf '%s=%s\n' "${key}" "${value}" >>"${tmp}"
  fi
  # mktemp made it 0600: the file holds secrets.
  mv "${tmp}" "${ENV_FILE}"
}

# This host's IPv4 on the default route (Linux), empty when it cannot tell.
default_route_ip() {
  command -v ip >/dev/null 2>&1 || return 0
  ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1
}

is_private() {
  case "$1" in
    10.* | 192.168.* | 127.*) return 0 ;;
    172.*)
      local second
      second="$(printf '%s' "$1" | cut -d. -f2)"
      [ "${second}" -ge 16 ] && [ "${second}" -le 31 ]
      return
      ;;
    100.*)
      local second
      second="$(printf '%s' "$1" | cut -d. -f2)"
      [ "${second}" -ge 64 ] && [ "${second}" -le 127 ]
      return
      ;;
    *) return 1 ;;
  esac
}

HOST_IP="${HOST_IP:-$(default_route_ip)}"
[ -n "${HOST_IP}" ] || die "could not find this host's IPv4: pass --host-ip <ipv4> (an address on this host)"
printf '%s' "${HOST_IP}" | grep -Eq "${IPV4_RE}" || die "--host-ip ${HOST_IP}: expected an IPv4 address"
PUBLIC_IP="${PUBLIC_IP:-${HOST_IP}}"
printf '%s' "${PUBLIC_IP}" | grep -Eq "${IPV4_RE}" || die "--public-ip ${PUBLIC_IP}: expected an IPv4 address"

APP_PORT_VALUE="$(get_var APP_PORT)"
WEBHOOK_URL="${WEBHOOK_URL:-http://127.0.0.1:${APP_PORT_VALUE:-3000}/webhooks/livekit}"
printf '%s' "${WEBHOOK_URL}" | grep -Eq '^https?://[A-Za-z0-9.:-]+(:[0-9]+)?/webhooks/livekit$' ||
  die "--webhook-url ${WEBHOOK_URL}: expected http(s)://<host>[:port]/webhooks/livekit"

# ---------------------------------------------------------------------------
# deploy/.env
# ---------------------------------------------------------------------------

KEY="$(get_var LIVEKIT_API_KEY)"
SECRET="$(get_var LIVEKIT_API_SECRET)"
if [ "${ROTATE}" = 1 ] || [ -z "${KEY}" ] || [ -z "${SECRET}" ]; then
  # Hex only: safe in YAML, in a URL and in the env file.
  KEY="API$(openssl rand -hex 8)"
  SECRET="$(openssl rand -hex 32)"
  KEYS_NOTE="generated a new key pair"
else
  KEYS_NOTE="kept the existing key pair"
fi
set_var LIVEKIT_API_KEY "${KEY}"
set_var LIVEKIT_API_SECRET "${SECRET}"
unset SECRET
set_var LIVEKIT_URL "http://livekit-host:7880"
set_var LIVEKIT_PUBLIC_URL "wss://${RTC_HOST}"
set_var LIVEKIT_NODE_IP "${PUBLIC_IP}"
set_var LIVEKIT_HOST_IP "${HOST_IP}"
set_var LIVEKIT_TURN_DOMAIN "${TURN_HOST}"
set_var LIVEKIT_WEBHOOK_URL "${WEBHOOK_URL}"

PROFILES="$(get_var COMPOSE_PROFILES)"
case ",${PROFILES}," in
  *,calls,*) ;;
  *) set_var COMPOSE_PROFILES "${PROFILES:+${PROFILES},}calls" ;;
esac

# ---------------------------------------------------------------------------
# What the operator does next
# ---------------------------------------------------------------------------

log "Calls: ${KEYS_NOTE} and wrote LIVEKIT_* and COMPOSE_PROFILES=$(get_var COMPOSE_PROFILES) to ${ENV_FILE}."
log "The secret stays in that file; this script never prints it."
case "$(get_var BASE_URL)" in
  https://*) ;;
  *) log "Note: BASE_URL is not an https address. Calls need Liaison on a domain with https (docs/runbooks/production-bootstrap.md, TLS + DNS)." ;;
esac
if is_private "${PUBLIC_IP}"; then
  log "Note: ${PUBLIC_IP} is a private address. If clients reach this server through another address (NAT, an elastic or floating IP), rerun with --public-ip <that address>."
fi
cat <<EOF

1. DNS (at your DNS provider; DNS only, never proxied: media and TURN cannot go through an HTTP proxy)
   ${RTC_HOST}   A   ${PUBLIC_IP}
   ${TURN_HOST}  A   ${PUBLIC_IP}

2. Firewall (your cloud provider's firewall and the host's, from anywhere)
   UDP 50000-60000   media
   TCP 7881          media over TCP, when UDP is blocked
   UDP 3478          TURN/UDP relay
   TCP 443           already open for https; TURN/TLS shares it (step 3)
   Never open 7880 or 5349: the https edge and the app reach them on this host.
   With ufw:
     sudo ufw allow 50000:60000/udp
     sudo ufw allow 7881/tcp
     sudo ufw allow 3478/udp
   A host firewall that filters input must also let the Docker networks reach
   7880 (the app container calls the media server on ${HOST_IP}):
     sudo ufw allow from 172.16.0.0/12 to ${HOST_IP} port 7880 proto tcp

3. Caddy (/etc/caddy/Caddyfile), then: sudo systemctl reload caddy
   Signalling, beside your Liaison site:

${RTC_HOST} {
	reverse_proxy 127.0.0.1:7880 {
		flush_interval -1
		transport http {
			read_timeout 0
			write_timeout 0
		}
	}
}

   TURN over TLS on 443 (optional) needs Caddy built with the layer4 module
   (xcaddy build --with github.com/mholt/caddy-l4): it sends connections for
   ${TURN_HOST} to the media server and everything else to your https sites,
   which move to port 8443 behind it. Add to the global options block:

{
	https_port 8443
	servers :8443 {
		listener_wrappers {
			proxy_protocol {
				allow 127.0.0.1/32
			}
			tls
		}
	}
	layer4 {
		:443 {
			@turn tls sni ${TURN_HOST}
			route @turn {
				tls
				proxy 127.0.0.1:5349
			}
			route {
				proxy {
					proxy_protocol v2
					upstream 127.0.0.1:8443
				}
			}
		}
	}
}

${TURN_HOST} {
	# Makes Caddy obtain and renew the certificate the layer4 route uses.
	respond 404
}

   Without the layer4 module, skip this part: media over TCP 7881 and TURN/UDP
   3478 cover most networks; only a network that allows nothing but TLS on 443
   cannot join a call.

4. Start it:
   docker compose -f deploy/docker-compose.yml up -d
   (starts the livekit service and restarts the app with the new values)

Check: curl -fsS https://${RTC_HOST}/ answers OK, and Settings > Calls in Liaison says calls are on.
EOF
