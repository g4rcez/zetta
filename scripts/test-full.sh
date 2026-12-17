#!/usr/bin/env bash
# Runs the server's whole test suite with nothing skipped for want of a database or a container: a Postgres in a container
# (ZETTA_TEST_DB=containers, started by Testcontainers) and every opt-in suite switched on (GreenMail mail server, bot and playground
# containers, desktop VM containers, OpenBao and Vaultwarden, real Chrome). `bun run verify` stays fast and container-free; this is the
# slow one. Arguments go to `bun test`, so `bun run test:full src/modules/mail` runs one folder.
#
# Needs a container engine: Docker, or Podman (on a Mac, `podman machine start`). The images zetta-harness, zetta-browser and zetta-desktop
# must exist (the script prints the build command for a missing one). The `bw` CLI is needed for the Vaultwarden part of the vault suite.
# ZETTA_FULL_SKIP_CHROME=1 leaves the real-Chrome suites out: they open Chrome windows on this computer.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

# A stray variable in the caller's shell must not point these suites at a database that holds data.
unset ZETTA_TEST_DB ZETTA_CHAT_TEST_DATABASE_URL ZETTA_TEST_DATABASE_URL ZETTA_INSTANCE_TEST_DATABASE_URL ZETTA_SIGNALS_TEST_URL

die() { printf 'test-full: %s\n' "$1" >&2; exit 1; }

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

# The engine. `docker` the program, else Podman. A shell alias or function is no use: Bun spawns programs.
if docker=$(command -v docker 2>/dev/null) && "$docker" version >/dev/null 2>&1; then
  engine=$docker
  kind=docker
else
  podman=$(command -v podman 2>/dev/null || true)
  [ -n "$podman" ] || [ ! -x /opt/podman/bin/podman ] || podman=/opt/podman/bin/podman
  [ -n "$podman" ] || die "no container engine: install Docker or Podman"
  "$podman" version >/dev/null 2>&1 || die "$podman does not answer: on a Mac run 'podman machine start'"
  engine=$podman
  kind=podman
  # The suites call `docker`: a link to Podman under that name, first on PATH.
  mkdir "$scratch/bin"
  ln -s "$podman" "$scratch/bin/docker"
  export PATH="$scratch/bin:$PATH"
  # Testcontainers talks to the engine's socket; Podman has no Ryuk (the cleanup helper) socket to give it.
  socket=$("$podman" machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}' 2>/dev/null || "$podman" info --format '{{.Host.RemoteSocket.Path}}' 2>/dev/null || true)
  [ -n "$socket" ] || die "cannot find Podman's socket"
  export DOCKER_HOST="unix://$socket"
  export TESTCONTAINERS_RYUK_DISABLED=true
  # The Podman machine of a Mac shares /private/tmp (and /Users), not the per-user temp folder: bind mounts of test files need it.
  if [ "$(uname)" = Darwin ]; then
    mkdir -p /private/tmp/zetta-test-full
    export TMPDIR=/private/tmp/zetta-test-full
  fi
fi
echo "-- engine: $kind ($engine)"

missing=0
for image in zetta-harness zetta-browser zetta-desktop; do
  if ! "$engine" image inspect "$image:latest" >/dev/null 2>&1; then
    echo "-- missing image $image:latest: $engine build -t $image:latest docker/${image#zetta-}"
    missing=1
  fi
done
[ "$missing" -eq 0 ] || die "build the images above first"
command -v bw >/dev/null 2>&1 || echo "-- no 'bw' CLI on PATH: the Vaultwarden part of the vault suite will skip"

root=${TMPDIR:-/tmp}
mkdir -p "$root/zetta-vm-tokens"
export ZETTA_VM_TOKEN_ROOT="$root/zetta-vm-tokens"
export ZETTA_TEST_DB=containers
export ZETTA_TEST_GREENMAIL=1
export ZETTA_DOCKER_TEST=1
export ZETTA_VM_TEST=1
export ZETTA_VAULT_TEST=1
export ZETTA_DOCKER_BIN=$engine
if [ "${ZETTA_FULL_SKIP_CHROME:-}" = 1 ]; then unset ZETTA_COMPUTER_TEST; else export ZETTA_COMPUTER_TEST=1; fi

log=${ZETTA_FULL_LOG:-${TMPDIR:-/tmp}/zetta-test-full.log}
cd apps/server
rc=0
timeout "${ZETTA_FULL_TIMEOUT:-3000}" bun test --timeout 180000 "$@" >"$log" 2>&1 </dev/null || rc=$?

# The failing tests' details are in the middle of a long log: print them, then the counts.
if [ "$rc" -ne 0 ]; then
  /usr/bin/grep -aE '^\(fail\)|^error: ' "$log" | head -80 || true
  echo "-- full log: $log"
fi
/usr/bin/grep -aE '^ *[0-9]+ (pass|skip|fail)$|^Ran ' "$log" | tr '\n' ' ' | sed 's|^|apps/server summary: |' || true
echo
exit "$rc"
