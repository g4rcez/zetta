#!/usr/bin/env bash
# One command that says the code base is sound: lint, typecheck and every unit suite that needs no database or Docker.
# CI runs the same steps (the `checks` job in .github/workflows/ci.yml). Database-backed server suites are run by the `test` job.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

step() { printf '\n== %s\n' "$1"; }

# One process for each web test file. In a shared process the files leak into each other (DOM globals, mocked modules, pending timers),
# and which ones fail depends on the order the system lists them in. Prints only the files that fail.
web_tests() {
  (cd apps/web && find src \( -name '*.test.ts' -o -name '*.test.tsx' \) -print0 |
    xargs -0 -n 1 -P 4 bash -c 'out=$(bun test "./$0" 2>&1) || { printf "%s\n!! failed: %s\n" "$out" "$0"; exit 1; }')
}

step "lint"
bunx oxlint

step "typecheck"
# The server's types need more than Node's default heap (about 4 GB): without this tsc dies out of memory.
export NODE_OPTIONS="--max-old-space-size=8192 ${NODE_OPTIONS:-}"
# The web typecheck needs the generated route tree (gitignored); a fresh checkout has none, and without it tsc reports about 70 route errors.
if [ ! -f apps/web/src/routeTree.gen.ts ]; then
  echo "-- generating apps/web/src/routeTree.gen.ts"
  (cd apps/web && ZETTA_SERVER_URL="${ZETTA_SERVER_URL:-http://localhost:3000}" bunx vp build >/dev/null)
fi
for dir in apps/server apps/web apps/cli packages/db packages/auth packages/core packages/render packages/laya packages/infra; do
  echo "-- $dir"
  (cd "$dir" && bunx tsc --noEmit)
done

step "unit tests"
for dir in apps/web apps/cli apps/landing packages/auth packages/core packages/render packages/laya packages/ui packages/infra; do
  echo "-- $dir"
  if [ "$dir" = "apps/web" ]; then
    web_tests
  else
    (cd "$dir" && bun test)
  fi
done
echo "-- tools, scripts"
bun test tools scripts
