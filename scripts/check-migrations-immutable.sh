#!/usr/bin/env bash
# Applied migrations are never edited. Rules: docs/decisions/migration-policy.md.
#   check-migrations-immutable.sh <base-ref>   fails when a change since the merge base with <base-ref> edits, deletes,
#                                              renames or extends a migration folder that already existed there
#   ALLOW_MIGRATION_EDIT=<folder>[,<folder>]   names the folder(s) a deliberate exception covers
# Exit codes: 0 only new migration folders (or none), 1 an existing migration changed, 2 usage or missing base ref.
set -euo pipefail

base="${1:-}"
if [ -z "$base" ]; then
  echo "usage: $0 <base-ref>   (for example: $0 origin/main)" >&2
  exit 2
fi
cd "$(git rev-parse --show-toplevel)"

if ! git rev-parse --verify --quiet "${base}^{commit}" >/dev/null; then
  echo "migrations-immutable: base ref '$base' does not exist here. Fetch it first (git fetch origin <branch>, or fetch-depth: 0 in CI)." >&2
  exit 2
fi
if ! merge_base=$(git merge-base "$base" HEAD 2>/dev/null); then
  echo "migrations-immutable: no common commit between '$base' and HEAD. The history is shallow or unrelated: fetch more history." >&2
  exit 2
fi

allowed=",${ALLOW_MIGRATION_EDIT:-},"
allowed="${allowed// /,}"

# "<root>/<folder>" of a path inside a migration folder, empty for anything else.
folder_of() {
  case "$1" in
  packages/db/src/migrations/*/*) printf '%s\n' "$1" | cut -d/ -f1-5 ;;
  packages/db/*-test-migrations/*/*) printf '%s\n' "$1" | cut -d/ -f1-4 ;;
  esac
}

is_allowed() {
  case "$allowed" in *",$(basename "$1"),"*) return 0 ;; esac
  return 1
}

existed_at_base() {
  [ -n "$(git ls-tree -r --name-only "$merge_base" -- "$1" | head -n 1)" ]
}

diff=$(git diff --name-status --find-renames "$merge_base" HEAD -- ':(glob)packages/db/src/migrations/**' ':(glob)packages/db/*-test-migrations/**')

violations=""
while IFS=$'\t' read -r status first second; do
  [ -z "$status" ] && continue
  case "$status" in
  A*)
    folder=$(folder_of "$first")
    [ -z "$folder" ] && continue
    is_allowed "$folder" && continue
    if existed_at_base "$folder"; then violations="$violations$first (added inside an existing migration)"$'\n'; fi
    ;;
  R*)
    old=$(folder_of "$first")
    new=$(folder_of "$second")
    if [ -n "$old" ] && is_allowed "$old"; then continue; fi
    if [ -n "$new" ] && is_allowed "$new"; then continue; fi
    violations="$violations$first -> $second (renamed)"$'\n'
    ;;
  *)
    folder=$(folder_of "$first")
    [ -z "$folder" ] && continue
    is_allowed "$folder" && continue
    violations="$violations$first (status $status)"$'\n'
    ;;
  esac
done <<<"$diff"

if [ -n "$violations" ]; then
  echo "migrations-immutable: a migration that already exists at '$base' was changed. A migration is never edited, renamed, deleted or extended; write a new migration instead:" >&2
  printf '%s' "$violations" | sed 's/^/  /' >&2
  echo "A deliberate exception names the folder: ALLOW_MIGRATION_EDIT=<folder> bash $0 $base" >&2
  echo "It must be explained in the commit message and in docs/decisions/migration-policy.md." >&2
  exit 1
fi
