#!/usr/bin/env bash
# Zetta installer: curl -fsSL https://zettabot.app/install | bash
# Clones the repository, checks the computer, writes the .env files and starts the containers. The same steps as "Run it on your server" on the
# landing page. Run it again to update: it pulls the code, keeps your .env files and your data.
#
#   ZETTA_DIR   the install folder (default: $HOME/zetta)
#   --url URL   the public address people will use, for example https://zetta.example.com (default: http://localhost:3001). Changing it on an
#               existing install updates it everywhere, then rebuilds.
#   --port N    the port the web app listens on (default 3001), when 3001 is taken.
#   --agents L  the agent CLIs to put in the server image: any of claude-code, codex and pi ("claude-code pi"), or none (the default; each is 170 to
#               430 MB, and the server does not use the copy you have on this computer). It is remembered for the next update.
#   Pass options through the pipe:  curl -fsSL https://zettabot.app/install | bash -s -- --url https://zetta.example.com
#
# It also builds the `zetta` program (inside a container of Bun, so this computer needs nothing new) into $ZETTA_DIR/.zetta/bin and links it
# from ~/.local/bin. That program starts the containers and keeps the updater running as a service of this computer (it comes back after a
# reboot), which is what lets the Update button in the app update this server. A Zetta that the program does not run is not an install, so
# if the program cannot be built the installer stops before it starts anything.
#
# All code is inside main(), called on the last line, so a download that stops half way runs nothing. It also works with the macOS bash (3.2).
set -euo pipefail

REPO_URL="${ZETTA_REPO_URL:-https://github.com/g4rcez/zetta.git}"
# Room the install folder needs, in MB. The container images need about 6 GB more, in the container engine's own storage.
MIN_FREE_MB="${ZETTA_INSTALL_MIN_FREE_MB:-3072}"
# The container that compiles the `zetta` program. The same Bun the server image is built from (apps/server/Dockerfile), pinned to the Bun
# version CI tests; scripts/dependency-alignment.test.ts keeps it equal to packageManager.
BUN_IMAGE="${ZETTA_BUN_IMAGE:-oven/bun:1.3.14}"

say() {
  echo "▶ $*"
}

# fail "what went wrong" ["what to do about it"]
fail() {
  echo "error: $1" >&2
  [ -z "${2:-}" ] || echo "       $2" >&2
  exit 1
}

# Same runtime detection as scripts/zetta.sh.
find_runtime() {
  local runtime
  for runtime in docker podman; do
    if command -v "$runtime" >/dev/null 2>&1 && "$runtime" info >/dev/null 2>&1; then
      echo "$runtime"
      return 0
    fi
  done
  return 1
}

secret() {
  openssl rand -base64 32
}

# "https://zetta.example.com/" -> "https://zetta.example.com": an address with a scheme and a host (and a port), nothing after it.
normalize_url() {
  local url="${1%/}"
  case "$url" in
  http://* | https://*) ;;
  *) return 1 ;;
  esac
  local rest="${url#*://}"
  case "$rest" in
  "" | */* | *\ * | *\?* | *\#*) return 1 ;;
  esac
  echo "$url"
}

# "claude-code,codex" -> "claude-code codex": the agent CLIs the server image may hold. "none" and an empty list mean none.
normalize_agents() {
  local word out=""
  for word in $(echo "$1" | tr ',' ' '); do
    case "$word" in
    claude-code | codex | pi)
      case " $out " in
      *" $word "*) ;;
      *) out="${out:+$out }$word" ;;
      esac
      ;;
    none) ;;
    *) return 1 ;;
    esac
  done
  echo "$out"
}

# True when something already listens on this port of this computer.
port_busy() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

# env_value FILE KEY: the value of KEY in an env file, or nothing.
env_value() {
  [ -f "$1" ] || return 0
  sed -n "s/^$2=//p" "$1" | tail -n 1 | tr -d "\"'"
}

# set_env FILE KEY VALUE: replaces the line of KEY, or adds it. Private file, like the ones the installer writes.
set_env() {
  local file="$1" key="$2" value="$3" temp
  temp=$(mktemp)
  if [ -f "$file" ] && grep -q "^$key=" "$file"; then
    awk -v key="$key" -v value="$value" 'BEGIN { FS = OFS = "=" } $1 == key { print key "=" value; next } { print }' "$file" >"$temp"
  else
    { [ ! -f "$file" ] || cat "$file"; echo "$key=$value"; } >"$temp"
  fi
  chmod 600 "$temp"
  mv "$temp" "$file"
}

parse_args() {
  PUBLIC_URL=""
  WEB_PORT=""
  AGENTS=""
  AGENTS_GIVEN=0
  if [ -n "${ZETTA_AGENTS+x}" ]; then
    AGENTS=$(normalize_agents "$ZETTA_AGENTS") || fail "ZETTA_AGENTS=\"$ZETTA_AGENTS\" is not a list Zetta can use" "Use any of claude-code, codex and pi (\"claude-code pi\"), or none."
    AGENTS_GIVEN=1
  fi
  while [ $# -gt 0 ]; do
    case "$1" in
    --url)
      [ $# -ge 2 ] || fail "--url needs an address" "For example: --url https://zetta.example.com"
      PUBLIC_URL=$(normalize_url "$2") ||
        fail "\"$2\" is not an address Zetta can use" "Write it with http:// or https://, the host and no path: https://zetta.example.com"
      shift 2
      ;;
    --port)
      [ $# -ge 2 ] || fail "--port needs a number"
      case "$2" in
      '' | *[!0-9]*) fail "\"$2\" is not a port number" ;;
      esac
      WEB_PORT="$2"
      shift 2
      ;;
    --agents)
      [ $# -ge 2 ] || fail "--agents needs a list" "For example: --agents claude-code, or --agents \"claude-code codex\", or --agents none"
      AGENTS=$(normalize_agents "$2") || fail "\"$2\" is not a list Zetta can use" "Use any of claude-code, codex and pi (\"claude-code pi\"), or none."
      AGENTS_GIVEN=1
      shift 2
      ;;
    -h | --help)
      # Piped from curl, $0 is "bash": there is no file to read the help from.
      if [ -f "$0" ]; then awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; else echo "Options: --url ADDRESS, --port NUMBER, --agents LIST. See https://zettabot.app/install"; fi
      exit 0
      ;;
    *) fail "unknown option: $1" "Options: --url ADDRESS, --port NUMBER, --agents LIST" ;;
    esac
  done
}

check_computer() {
  case "$(uname -s)" in
  Darwin | Linux) ;;
  *) fail "this installer supports macOS, Linux and WSL." "On Windows, run it inside WSL." ;;
  esac
  command -v git >/dev/null 2>&1 || fail "git is not installed" "Install git, then run this again."
  command -v openssl >/dev/null 2>&1 || fail "openssl is not installed" "Install openssl, then run this again."
}

# check_runtime: sets CONTAINER to docker or podman.
check_runtime() {
  if ! CONTAINER=$(find_runtime); then
    if command -v docker >/dev/null 2>&1 || command -v podman >/dev/null 2>&1; then
      fail "docker or podman is installed but not running" "Start it (open Docker Desktop, or run: podman machine start), then run this again."
    fi
    fail "docker or podman is not installed" "Install Docker Desktop (https://www.docker.com/products/docker-desktop) or Podman, then run this again."
  fi
  "$CONTAINER" compose version >/dev/null 2>&1 ||
    fail "$CONTAINER compose is not available" "Update Docker Desktop, or install the compose plugin for $CONTAINER."
}

# check_disk DIR: DIR is the install folder, which may not exist yet: look at the closest folder that does.
check_disk() {
  local path="$1" free
  while [ ! -d "$path" ] && [ "$path" != "/" ]; do path=$(dirname "$path"); done
  free=$(df -Pk "$path" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }')
  case "$free" in '' | *[!0-9]*) return 0 ;; esac
  if [ "$free" -lt "$MIN_FREE_MB" ]; then
    fail "only $free MB are free in $path (Zetta needs about $MIN_FREE_MB MB there)" "Free some space or set ZETTA_DIR to a folder on a bigger disk. The container images need about 6 GB more."
  fi
}

# check_ports PORT...: only on a first install or when the stack is not running: a running Zetta holds its own ports.
check_ports() {
  local port
  for port in "$@"; do
    if port_busy "$port"; then
      fail "port $port is already in use on this computer" "Stop what uses it, or choose another: run this again with --port <number> (the web app) or set ZETTA_API_PORT in $DIR/.env."
    fi
  done
}

stack_running() {
  [ -d "$DIR" ] && [ -n "$(cd "$DIR" && "$CONTAINER" compose ps -q 2>/dev/null || true)" ]
}

# The first container layout kept the server's files inside the container, so an update erased them. The new layout keeps them on the
# zetta_data volume. On the update that introduces it, copy them out of the running container (it is replaced next) and back in afterwards.
RESCUED=""
rescue_old_files() {
  local id rescue="$DIR/.zetta-old-files" pair
  id=$(cd "$DIR" && "$CONTAINER" compose ps -q server 2>/dev/null | head -n 1 || true)
  [ -n "$id" ] || return 0
  if "$CONTAINER" volume inspect zetta_zetta_data >/dev/null 2>&1; then return 0; fi
  say "Saving the files of the running server (they are moved to the new data volume after the update)"
  mkdir -p "$rescue"
  for pair in /root/.zetta:home/.zetta /root/.claude:home/.claude /root/.codex:home/.codex /root/.cache/zetta:home/.cache/zetta /app/apps/server/.zetta-files:files; do
    mkdir -p "$(dirname "$rescue/${pair#*:}")"
    "$CONTAINER" cp "$id:${pair%%:*}" "$rescue/${pair#*:}" >/dev/null 2>&1 || true
  done
  if [ -n "$(find "$rescue" -type f 2>/dev/null | head -n 1)" ]; then RESCUED="$rescue"; else rm -rf "$rescue"; fi
}

restore_old_files() {
  [ -n "$RESCUED" ] || return 0
  local name target
  say "Moving the saved files into the new data volume"
  for name in home/.zetta home/.claude home/.codex home/.cache/zetta files; do
    [ -d "$RESCUED/$name" ] || continue
    case "$name" in files) target=/data/files ;; *) target="/data/${name}" ;; esac
    (cd "$DIR" && "$CONTAINER" compose exec -T server mkdir -p "$target" && "$CONTAINER" compose cp "$RESCUED/$name/." "server:$target") ||
      echo "warning: could not move $name. The saved copy is still in $RESCUED" >&2
  done
  echo "  The saved copy stays in $RESCUED. Delete it when you have checked that everything is there."
}

# report_agents: says which agent CLIs this computer already has and what the server image will hold. The container is its own Linux system, so
# a copy on this computer (a Mac or Windows binary, a login in the Keychain) is not something the server can use: it says so instead of
# installing a second copy in silence.
report_agents() {
  local found=0 name label bin version
  say "Looking for the AI agents Zetta can use"
  for name in claude:"Claude Code" codex:"Codex" pi:"Pi"; do
    label="${name#*:}"
    name="${name%%:*}"
    if bin=$(command -v "$name" 2>/dev/null) && [ -n "$bin" ]; then
      version=$("$bin" --version </dev/null 2>/dev/null | head -n 1 || true)
      echo "  ✓ $label is installed on this computer${version:+ ($version)}"
      found=1
    else
      echo "  · $label is not installed on this computer"
    fi
  done
  if [ "$found" = 1 ]; then
    echo "  The server runs in its own container, so it does not use those copies or their sign-in."
  fi
  if [ -z "$AGENTS" ]; then
    echo "  The server image holds no agent CLI, to save space (about 300 MB for Claude Code, 430 MB for Codex, 170 MB for Pi)."
    echo "  To include one now, run this again with --agents claude-code (or codex, or pi)."
  else
    echo "  Including in the server image: $AGENTS"
  fi
}

# wait_ready: true once the web app answers on its public port and forwards /api/meta to the server.
wait_ready() {
  local probe="http://127.0.0.1:$1/api/meta" attempt=0
  command -v curl >/dev/null 2>&1 || {
    say "curl is not installed, so the installer cannot check that Zetta answers"
    return 0
  }
  while [ "$attempt" -lt "${ZETTA_INSTALL_WAIT_ATTEMPTS:-90}" ]; do
    if curl -fsS -m 3 "$probe" >/dev/null 2>&1; then return 0; fi
    attempt=$((attempt + 1))
    sleep "${ZETTA_INSTALL_POLL_SECONDS:-2}"
  done
  return 1
}

# ensure_launcher_token FILE: the secret the `zetta` updater reports to the server with (docker-compose.yml hands it to the server). Kept when it
# is there. It must exist before the containers are built, so the server has it.
ensure_launcher_token() {
  local current
  current=$(env_value "$1" ZETTA_LAUNCHER_TOKEN)
  [ "${#current}" -ge 32 ] || set_env "$1" ZETTA_LAUNCHER_TOKEN "$(openssl rand -hex 32)"
}

# cli_target: the Bun compile target of THIS computer (the program runs here, not in the container), for example bun-darwin-arm64.
cli_target() {
  local os arch libc="" out
  case "$(uname -s)" in
  Darwin) os=darwin ;;
  *) os=linux ;;
  esac
  case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) return 1 ;;
  esac
  if [ "$os" = linux ]; then
    out=$(ldd --version 2>&1 || true)
    case "$out" in *musl*) libc="-musl" ;; esac
  fi
  echo "bun-$os-$arch$libc"
}

# install_cli: compiles the `zetta` program into $DIR/.zetta/bin inside a container of Bun and links it from ~/.local/bin. Returns 1 (after saying
# why) when it cannot; the caller stops, because the program is what starts and updates Zetta.
install_cli() {
  local target commit bin="$DIR/.zetta/bin" had_modules=0 user_args built=0
  target=$(cli_target) || {
    echo "error: there is no zetta program for $(uname -m), and Zetta is started and updated by that program." >&2
    return 1
  }
  commit=$(git -C "$DIR" rev-parse HEAD 2>/dev/null) || return 1
  mkdir -p "$bin"
  [ ! -d "$DIR/node_modules" ] || had_modules=1
  if [ "$CONTAINER" = podman ]; then
    user_args="--userns=keep-id"
  else
    user_args="--user $(id -u):$(id -g)"
  fi
  say "Building the zetta program (the first time downloads Bun and the packages it needs)"
  # shellcheck disable=SC2086
  if "$CONTAINER" run --rm $user_args --security-opt label=disable \
    -e HOME=/tmp -e BUN_INSTALL_CACHE_DIR=/tmp/bun-cache \
    -v "$DIR:/work" -w /work "$BUN_IMAGE" \
    sh -c "bun install --frozen-lockfile --ignore-scripts --filter @zetta/cli && bun apps/cli/scripts/compile.ts --target $target --outfile /work/.zetta/bin/zetta.new --commit $commit" \
    >"$DIR/.zetta/build.log" 2>&1; then
    built=1
  fi
  # The packages were only needed to compile. A folder that had them before keeps them.
  [ "$had_modules" = 1 ] || rm -rf "$DIR/node_modules" "$DIR"/apps/*/node_modules "$DIR"/packages/*/node_modules 2>/dev/null || true
  rm -f "$bin/zetta.new.map"
  if [ "$built" = 0 ] || [ ! -f "$bin/zetta.new" ]; then
    echo "error: could not build the zetta program, which starts and updates Zetta. The log is $DIR/.zetta/build.log" >&2
    rm -f "$bin/zetta.new"
    return 1
  fi
  chmod 755 "$bin/zetta.new"
  # It must run on this computer before it replaces the one that is there.
  if ! "$bin/zetta.new" version >/dev/null 2>&1; then
    echo "error: the zetta program was built but does not run on this computer." >&2
    rm -f "$bin/zetta.new"
    return 1
  fi
  mv -f "$bin/zetta.new" "$bin/zetta"
  local link="$HOME/.local/bin/zetta"
  mkdir -p "$HOME/.local/bin"
  if [ ! -e "$link" ] || [ -L "$link" ]; then
    ln -sf "$bin/zetta" "$link"
  else
    echo "warning: $link exists and is not ours; left alone. Use $bin/zetta" >&2
  fi
}

main() {
  parse_args "$@"
  check_computer
  check_runtime

  DIR="${ZETTA_DIR:-$HOME/zetta}"
  check_disk "$DIR"

  local fresh=0
  if [ ! -e "$DIR" ]; then
    fresh=1
  elif ! git -C "$DIR" remote get-url origin 2>/dev/null | grep -q "g4rcez/zetta"; then
    fail "$DIR exists and is not a Zetta clone" "Set ZETTA_DIR to another folder."
  fi

  # The web port: --port, else the one this install already uses, else 3001.
  local root_env="$DIR/.env" server_env="$DIR/apps/server/.env" web_env="$DIR/apps/web/.env"
  # A variable in the environment wins over the .env file, as it does for docker compose.
  local port="${WEB_PORT:-${ZETTA_WEB_PORT:-$(env_value "$root_env" ZETTA_WEB_PORT)}}"
  port="${port:-3001}"
  local api_port="${ZETTA_API_PORT:-$(env_value "$root_env" ZETTA_API_PORT)}"
  api_port="${api_port:-3000}"

  # The agent CLIs for the image: --agents or ZETTA_AGENTS, else what this install already chose, else none.
  if [ "$AGENTS_GIVEN" = 0 ]; then
    AGENTS=$(normalize_agents "$(env_value "$root_env" ZETTA_AGENTS)" 2>/dev/null || true)
  fi

  # Ports only matter when nothing of ours holds them.
  if [ "$fresh" = 1 ] || ! stack_running; then
    check_ports "$port" "$api_port"
  fi

  if [ "$fresh" = 1 ]; then
    say "Cloning Zetta into $DIR"
    git clone "$REPO_URL" "$DIR"
  else
    say "Updating Zetta in $DIR"
    git -C "$DIR" pull --ff-only || fail "git could not update $DIR; its message is above" \
      "If it is on a branch that is not on GitHub, run: cd \"$DIR\" && git switch main && git branch -u origin/main"
  fi

  # The public address: --url, else what this install already uses, else this computer on the chosen port.
  local url="$PUBLIC_URL"
  [ -n "$url" ] || url=$(env_value "$server_env" ZETTA_SERVER_URL)
  [ -n "$url" ] || url="http://localhost:$port"

  # Never overwrite a secret that is already there: the secrets in the .env files protect data that is already stored.
  local setup_key=""
  mkdir -p "$DIR/apps/server" "$DIR/apps/web"
  if [ ! -f "$server_env" ]; then
    say "Writing apps/server/.env"
    setup_key=$(secret)
    (
      umask 077
      cat >"$server_env" <<EOF
BETTER_AUTH_SECRET=$(secret)
ZETTA_SERVER_URL=$url
ZETTA_CONNECTION_KEY=$(secret)
ZETTA_SETUP_KEY=$setup_key
EOF
    )
  elif [ -n "$PUBLIC_URL" ]; then
    set_env "$server_env" ZETTA_SERVER_URL "$url"
  fi
  if [ ! -f "$web_env" ]; then
    say "Writing apps/web/.env"
    (umask 077 && echo "ZETTA_SERVER_URL=$url" >"$web_env")
  elif [ -n "$PUBLIC_URL" ]; then
    set_env "$web_env" ZETTA_SERVER_URL "$url"
  fi
  # The .env next to docker-compose.yml: what compose itself reads (the web build's address and the ports). A new install also gets its own
  # database password; an older one keeps the default, because Postgres only reads the password when it first creates the database.
  if [ ! -f "$root_env" ]; then
    say "Writing .env"
    (
      umask 077
      {
        echo "ZETTA_SERVER_URL=$url"
        echo "ZETTA_WEB_PORT=$port"
        echo "ZETTA_AGENTS=$AGENTS"
        [ "$fresh" = 0 ] || echo "POSTGRES_PASSWORD=$(openssl rand -hex 16)"
      } >"$root_env"
    )
  else
    [ -z "$PUBLIC_URL" ] || set_env "$root_env" ZETTA_SERVER_URL "$url"
    [ -z "$WEB_PORT" ] || set_env "$root_env" ZETTA_WEB_PORT "$port"
    [ "$AGENTS_GIVEN" = 0 ] || set_env "$root_env" ZETTA_AGENTS "$AGENTS"
  fi

  ensure_launcher_token "$root_env"
  # This folder is an installation (not a clone somebody develops in): `zetta update` and `zetta status` look for it.
  mkdir -p "$DIR/.zetta"
  : >"$DIR/.zetta/installed"

  case "$url" in
  http://localhost* | http://127.0.0.1* | https://*) ;;
  *) echo "warning: $url is not https. Sign-in from other computers and the plugins that use OAuth (Google, MCP clients) need https." >&2 ;;
  esac

  report_agents

  # The program comes first: it is what starts the containers and the updater, so a computer that cannot build it is not changed at all.
  # Nothing of a running Zetta is touched until it is built.
  install_cli || exit 1

  [ "$fresh" = 1 ] || rescue_old_files

  say "Building and starting the containers (the first build takes several minutes)"
  # The commit and its date go into the server image as build arguments (docker-compose.yml), so Studio can say which version runs and
  # the daily update check can compare it with the published changelog. A git failure leaves them empty: the version is then unknown.
  # An update that the program itself started (ZETTA_INSTALL_FROM_CLI) leaves its running updater alone: that one starts the new program.
  local commit date keep=""
  commit=$(git -C "$DIR" rev-parse --short HEAD 2>/dev/null || true)
  date=$(git -C "$DIR" log -1 --format=%cI 2>/dev/null || true)
  [ -z "${ZETTA_INSTALL_FROM_CLI:-}" ] || keep="--keep-updater"
  # shellcheck disable=SC2086
  if ! ZETTA_DIR="$DIR" ZETTA_BUILD_COMMIT="$commit" ZETTA_BUILD_DATE="$date" ZETTA_AGENTS="$AGENTS" "$DIR/.zetta/bin/zetta" start --build $keep; then
    echo "error: the zetta program could not start Zetta. What it printed above says why." >&2
    echo "       Look at what the migration step and the server say:  cd \"$DIR\" && $CONTAINER compose logs --tail 60 migrate server" >&2
    exit 1
  fi

  say "Waiting for Zetta to answer"
  if ! wait_ready "$port"; then
    echo "error: the containers started, but Zetta did not answer on port $port within the time allowed." >&2
    echo "       Look at what the migration step and the server say:  cd \"$DIR\" && $CONTAINER compose logs --tail 60 migrate server" >&2
    exit 1
  fi
  restore_old_files

  cat <<EOF

Zetta is running.
  1. Open $url
EOF
  if [ -n "$setup_key" ]; then
    cat <<EOF
  2. Paste this setup key when it asks (it is also in $server_env as ZETTA_SETUP_KEY):

       $setup_key
EOF
  else
    cat <<EOF
  Your data and your .env files were kept. The setup key, if you still need it:
       grep ZETTA_SETUP_KEY "$server_env"
EOF
  fi
  cat <<EOF

Later: zetta update, zetta stop, zetta start (or the Update button in the app).
EOF
  case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) echo "  $HOME/.local/bin is not in your PATH; until it is, run $DIR/.zetta/bin/zetta" ;;
  esac
}

# ZETTA_INSTALL_SOURCE_ONLY=1 loads the functions without running anything (the tests do that).
[ -n "${ZETTA_INSTALL_SOURCE_ONLY:-}" ] || main "$@"
