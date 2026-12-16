#!/usr/bin/env bash
# One command that says the code base is sound: lint, typecheck every package that can be checked here, and run the unit suites of the
# web, cli, landing, server, desktop, mobile and the packages. The server's database, Docker and VM suites skip (the run prints how many);
# CI's `test` job runs them, and `ZETTA_TEST_DB=embedded bun test` in apps/server runs them here. packages/db/src/embedded needs the
# Postgres runtime archive and runs in CI's macOS job. CI runs the same steps (the `checks` job in .github/workflows/ci.yml).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

step() { printf '\n== %s\n' "$1"; }

# One process for each web test file. In a shared process the files leak into each other (DOM globals, mocked modules, pending timers),
# and which ones fail depends on the order the system lists them in. One at a time, because many tests wait a fixed few milliseconds and
# a loaded CI runner needs longer. For the same reason a failed file is run up to twice more; every failure is printed, and a real one
# fails all three runs. A file that failed and then passed is listed under FLAKY at the end (the exit code stays green).
web_tests() (
  cd apps/web
  failed=0
  flaky=()
  while IFS= read -r -d '' file; do
    attempt=1
    passed=1
    until out=$(bun test --timeout 30000 "./$file" 2>&1 </dev/null); do
      printf '%s\n!! failed (attempt %s of 3): %s\n' "$out" "$attempt" "$file"
      if [ "$attempt" -ge 3 ]; then
        failed=1
        passed=0
        break
      fi
      attempt=$((attempt + 1))
    done
    if [ "$passed" -eq 1 ] && [ "$attempt" -gt 1 ]; then flaky+=("$file"); fi
  done < <(find src \( -name '*.test.ts' -o -name '*.test.tsx' \) -print0 | sort -z)
  if [ "${#flaky[@]}" -gt 0 ]; then
    printf '\n!! FLAKY: %s web test file(s) failed and then passed on retry:\n' "${#flaky[@]}"
    printf '   %s\n' "${flaky[@]}"
    # In GitHub Actions each one also becomes a visible warning on the run.
    if [ -n "${GITHUB_ACTIONS:-}" ]; then for f in "${flaky[@]}"; do echo "::warning file=apps/web/$f::passed only on retry"; done; fi
  fi
  exit "$failed"
)

# Run `bun test <args>` in <dir>. A failure prints the whole output (the failing test's details are in the middle), a pass prints the
# tail. Then one line of pass/skip/fail counts. The exit code is bun's, so `set -e` still stops the script on a red suite.
# The database variables are unset so a stray one in the caller's shell cannot point these suites at a real database.
suite() ( # usage: suite <dir> <bun test args...>
  dir=$1
  shift
  cd "$dir"
  unset ZETTA_TEST_DB ZETTA_CHAT_TEST_DATABASE_URL ZETTA_TEST_DATABASE_URL ZETTA_INSTANCE_TEST_DATABASE_URL ZETTA_SIGNALS_TEST_URL
  out=$(bun test "$@" 2>&1 </dev/null) && rc=0 || rc=$?
  if [ "$rc" -ne 0 ]; then printf '%s\n' "$out"; else printf '%s\n' "$out" | tail -n 25; fi
  # `|| true`: a run with no pass/skip/fail lines must not kill the script under `set -e -o pipefail` before `exit "$rc"`.
  printf '%s\n' "$out" | /usr/bin/grep -E '^ *[0-9]+ (pass|skip|fail)$' | tr '\n' ' ' | sed "s|^|   $dir summary: |" || true
  echo
  skipped=$(printf '%s\n' "$out" | /usr/bin/grep -E '^ *[0-9]+ skip$' | tr -dc '0-9' || true)
  if [ "$dir" = "apps/server" ] && [ "${skipped:-0}" -gt 0 ]; then
    echo "-- NOTE: $skipped tests skipped (database, Docker or VM suites). CI's \"test\" job runs them; run ZETTA_TEST_DB=embedded bun test in apps/server to run them here."
  fi
  exit "$rc"
)

# packages/db: the test files in src and src/schema. src/embedded starts real Postgres servers and needs `bun run db:runtime`; CI's macOS job runs it.
db_tests() {
  # shellcheck disable=SC2046
  suite packages/db --timeout 30000 ./src/schema $(cd packages/db && find src -maxdepth 1 -name '*.test.ts' | sort | sed 's|^|./|')
}

step "lint"
bunx oxlint

step "format"
# Only checks, never writes. oxfmt.config.ts says what is left out.
if out=$(bunx oxfmt --list-different 2>&1); then
  [ -z "$out" ] || { printf 'Not formatted (run: bunx oxfmt --write <file>):\n%s\n' "$out"; exit 1; }
else
  printf '%s\n' "$out"; exit 1
fi

step "typecheck"
# The server's types need more than Node's default heap (about 4 GB): without this tsc dies out of memory.
export NODE_OPTIONS="--max-old-space-size=12288 ${NODE_OPTIONS:-}"
# The web typecheck needs the generated route tree (gitignored); a fresh checkout has none, and without it tsc reports about 70 route errors.
if [ ! -f apps/web/src/routeTree.gen.ts ]; then
  echo "-- generating apps/web/src/routeTree.gen.ts"
  (cd apps/web && ZETTA_SERVER_URL="${ZETTA_SERVER_URL:-http://localhost:3000}" bunx vp build >/dev/null)
fi
# apps/desktop (needs `electrobun prepare`) and apps/landing (astro) are not typechecked here; scripts/verify-coverage.test.ts lists why.
for dir in apps/server apps/web apps/cli apps/mobile packages/db packages/auth packages/core packages/render packages/laya packages/infra packages/harness packages/ui; do
  echo "-- $dir"
  (cd "$dir" && bunx tsc --noEmit)
done

step "unit tests"
for dir in apps/web apps/cli apps/landing apps/server apps/desktop apps/mobile packages/auth packages/core packages/db packages/render packages/laya packages/ui packages/infra; do
  echo "-- $dir"
  case "$dir" in
    apps/web) web_tests ;;
    apps/server) suite "$dir" --timeout 30000 ;;
    apps/desktop) (cd "$dir" && bun test --timeout 30000 src) ;;
    apps/mobile) (cd "$dir" && bun test --timeout 30000 src) ;;
    packages/db) db_tests ;;
    *) (cd "$dir" && bun test --timeout 30000) ;;
  esac
done
echo "-- tools, scripts"
bun test --timeout 30000 tools scripts
