#!/usr/bin/env bash
# bun run zetta (everything runs through Vite+ `vp`): run backend + frontend, open to the local network. With an empty DATABASE_URL the server
# starts the Postgres that ships inside Zetta and migrates it; with DATABASE_URL set, this script starts the compose postgres and migrates it.
# The web dev server is the only HTTPS entry point (https://<address>:3000, certificate from mkcert, see scripts/dev-certs.sh). It forwards /api to
# the API on http://127.0.0.1:6000 (apps/web/vite.config.ts), so the browser makes no cross-origin call and the API never listens on the network.
# The server and the web app answer on every address of this machine (localhost, Wi-Fi, Tailscale): the browser calls the address it opened and
# Better Auth and CORS trust each interface address. <address> is only the primary one (OAuth callbacks, MCP): the host of ZETTA_SERVER_URL
# (apps/web/.env), else this machine's private IPv4 address; ZETTA_ADDRESS=<ip-or-host> overrides both.
set -euo pipefail
cd "$(dirname "$0")/.."

# Process variables win over apps/server/.env, like in varlock.
DATABASE_URL=${DATABASE_URL:-$(sed -n 's/^DATABASE_URL=//p' apps/server/.env 2>/dev/null | tail -1 | tr -d "\"'")}

if [ -z "$DATABASE_URL" ]; then
  if ! ls packages/db/.pg-runtime/pg-runtime-*.tar.zst >/dev/null 2>&1; then
    echo "▶ Building the Postgres runtime (once, about a minute)"
    bun run db:runtime
  fi
else
  CONTAINER=""
  for runtime in docker podman; do
    if command -v "$runtime" >/dev/null 2>&1 && "$runtime" info >/dev/null 2>&1; then CONTAINER=$runtime; break; fi
  done
  [ -n "$CONTAINER" ] || { echo "a running docker or podman is required to run postgres" >&2; exit 1; }

  echo "▶ Starting postgres"
  $CONTAINER compose up -d postgres

  echo "▶ Waiting for postgres"
  for _ in $(seq 1 60); do
    $CONTAINER exec zetta-postgres pg_isready -U postgres >/dev/null 2>&1 && break
    sleep 1
  done
  $CONTAINER exec zetta-postgres pg_isready -U postgres >/dev/null || { echo "postgres did not become ready" >&2; exit 1; }

  echo "▶ Applying migrations"
  (cd packages/db && vp exec varlock run -- vp exec drizzle-kit migrate)
fi

# One address everywhere: ZETTA_ADDRESS, else the host of ZETTA_SERVER_URL (process variable or apps/web/.env), else this machine's private IPv4.
WEB_URL=${ZETTA_SERVER_URL:-$(sed -n 's/^ZETTA_SERVER_URL=//p' apps/web/.env 2>/dev/null | tail -1 | tr -d "\"'" || true)}
URL_HOST=$(printf '%s' "$WEB_URL" | sed -nE 's#^https?://([^/:]+).*#\1#p')
ADDRESS=${ZETTA_ADDRESS:-${URL_HOST:-$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}')}}
[ -n "$ADDRESS" ] || { echo "no network address found: set ZETTA_ADDRESS=<ip-or-host>" >&2; exit 1; }

# The certificate must name every address this machine answers on (Wi-Fi, Ethernet, Tailscale), or the browser rejects the one it is missing. The
# server trusts the same set of origins (apps/server/src/local-origins.ts). dev-certs.sh needs mkcert and keeps the same local CA.
NAMES=$(printf '%s\n' "$ADDRESS" $(node -e 'for (const l of Object.values(require("os").networkInterfaces())) for (const e of l ?? []) if (e.family === "IPv4") console.log(e.address)') | sort -u)
CERT_TEXT=$(openssl x509 -in .certs/localhost.pem -noout -text 2>/dev/null || true)
MISSING=""
for name in $NAMES; do
  printf '%s' "$CERT_TEXT" | grep -qE "(IP Address|DNS):$name($|,)" || MISSING=1
done
if [ -n "$MISSING" ]; then
  echo "▶ Creating a certificate for: $(echo $NAMES)"
  bash scripts/dev-certs.sh $NAMES >/dev/null
fi

# Process variables win over .env files (varlock and Vite), so nothing is written to .env.
export PORT=6000 ZETTA_SERVER_URL=https://$ADDRESS:3000
echo "▶ Web https://$ADDRESS:3000 (proxies /api to the API on http://127.0.0.1:6000)"
echo "  Other devices trust .certs/rootCA.pem once (install it as a root certificate)."

echo "▶ Starting server and web (see vite output)"
pids=()
cleanup() { trap - INT TERM EXIT; kill "${pids[@]}" 2>/dev/null || true; wait 2>/dev/null || true; }
trap cleanup INT TERM EXIT

# ZETTA_HOST is read by both: the API stays on loopback, only the web dev server listens on the network.
ZETTA_HOST=127.0.0.1 vp run --filter server dev:server & pids+=($!)
ZETTA_HOST=0.0.0.0 ZETTA_TLS_CERT=../../.certs/localhost.pem ZETTA_TLS_KEY=../../.certs/localhost-key.pem vp run --filter web dev & pids+=($!)

# Portable stand-in for `wait -n` (macOS ships bash 3.2): exit when either process ends; the EXIT trap stops the other.
while :; do
  for pid in "${pids[@]}"; do kill -0 "$pid" 2>/dev/null || exit 0; done
  sleep 1
done
