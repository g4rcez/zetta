# Migration policy

Status: accepted, 2026-12-09.

Zetta is installed on other people's servers and updated from the app, and its schema is defined by forward-only Drizzle migrations: `packages/db/src/migrations/<timestamp>_<name>/migration.sql` plus `snapshot.json`, 179 folders at the time of writing. They are applied in order at boot (embedded Postgres) or with `drizzle-kit migrate` (own Postgres). This record states the rules, what happens when one is broken, and how CI enforces them.

## Rules

- A migration that has been committed to `main` is never edited, renamed, deleted or extended with another file. A fix is a new migration.
- Every schema change ships its migration in the same commit, generated, applied to a database and tested.
- A migration does not drop or rewrite data. A change that could lose data is redesigned so that it keeps the data.
- No new permanent database triggers or functions. A helper that exists only inside one migration is fine. Ongoing logic lives in application code.
- IDs are UUID v7: columns default to `uuidv7()`.
- Application objects (tables, functions, extensions) live in the `zetta` schema, not `public`.

## What an edit does

The installed migrator is `drizzle-orm` `1.0.0-rc.4`. It identifies an applied migration by its folder name: `getMigrationsToRun` (`migrator.utils.js`) keeps the local migrations whose `name` is not already in the `name` column of `drizzle.__drizzle_migrations`. `readMigrationFiles` (`migrator.js`) computes a SHA-256 of the SQL and `migrate` (`pg-core/async/session.js`) stores it in the `hash` column, but nothing compares it later. Zetta's own `appliedMigrations` and `pendingMigrations` in `packages/db/src/embedded/migrate.ts` also go by name.

The consequence: when the SQL of an already-applied migration changes, the migrator does not re-run it and does not fail. A fresh install runs the edited text, and an install that applied the earlier text keeps the schema that text built. The two installs then differ and nothing reports it.

## The one known edit

`20261117014225_feedback_wave2` has two commits, both dated 2026-11-16: `607c1ce6` (first version) and `df0ff6d3` (fix, which also changed `snapshot.json`). The fix changed the shape of the `zetta.connection` table in that migration:

- Removed: `ALTER TABLE "zetta"."connection" ADD COLUMN "config" jsonb DEFAULT '{}' NOT NULL` and the check `connection_config_check` (`jsonb_typeof("config") = 'object' and octet_length("config"::text) <= 2048`).
- Added: `config_base_url text DEFAULT '' NOT NULL` and `config_model text DEFAULT '' NOT NULL`, with `connection_config_check` now limiting the lengths (512 and 100).

The message of `df0ff6d3` says: "The wave 2 migration was not applied anywhere yet, so it is regenerated in place." This repository holds no record of whether any install applied the first version.

**Checked on 2026-12-09.** On the maintainer's development database, a read-only `information_schema` query (`select column_name from information_schema.columns where table_schema = 'zetta' and table_name = 'connection' and column_name in ('config', 'config_base_url', 'config_model')`) returned `config_base_url` and `config_model` and no `config` column, and 179 migrations are recorded: that install has the fixed shape. Any install that applied commit `607c1ce6` before `df0ff6d3` would instead have `connection.config` (jsonb) and lack `config_base_url` and `config_model`; any other install must be checked with the same query, and if the old shape exists a new migration must reconcile it (never edit the file again).

## Test-migration folders

The folders `packages/db/*-test-migrations` (`connection`, `dispatch`, `identity`, `identity-activation`, `run` and `run-provenance`, each with its own `drizzle.*.config.ts`) are frozen proofs: their hashes pin the exact bytes, and `oxfmt.config.ts` and `lefthook.yml` leave them out of formatting. Never regenerate into them.

## Enforcement

`scripts/check-migrations-immutable.sh <base-ref>` compares the tree at the merge base with `HEAD` and exits 1 when an entry under `packages/db/src/migrations` or `packages/db/*-test-migrations` is modified, deleted, renamed, or added inside a folder that already existed at the base. A new folder passes. A base ref that does not exist exits 2, so a missing history never passes silently. The CI job `checks` runs it with the pull request base, or the push `before` commit, and `fetch-depth: 0`. `scripts/check-migrations-immutable.test.ts` covers it against throwaway repositories.

A deliberate exception names the folder in the environment: `ALLOW_MIGRATION_EDIT=<folder>[,<folder>]`. The edit must be explained in its commit message and in this record, and the workflow sets the variable in the same change so that review sees it. CI does not set it otherwise.

Limits of the check:

- It sees only changes since the base. It does not detect an edit committed before it existed; the case above is the one known.
- It reads git, not the databases of installs. It cannot know which migrations an install applied.
- A formatter run over `packages/db/src/migrations` rewrites `snapshot.json` files and the check reports them. Commit `a2b22051` did this once: 31 `snapshot.json` files were reflowed with the same JSON content. The migrator reads `migration.sql` only.

## Rollback

Migrations are forward-only. The embedded database copies its data folder to `<home>/backups/postgres-<time>-before-<migration>` before applying pending migrations, so that an operator can go back ([embedded-postgres.md](embedded-postgres.md), [../operations/recovery.md](../operations/recovery.md)). The Docker and own-Postgres path makes no such copy, and [../operations/upgrade.md](../operations/upgrade.md) says there is no automatic rollback after a failed update: backups there are the operator's job.

## Tracked: the Drizzle release candidate

`drizzle-orm` (root `package.json` catalog) and `drizzle-kit` (`packages/db/package.json`) are pinned to `1.0.0-rc.4`. Checked 2026-12-09 with `bun pm view drizzle-orm dist-tags` and `bun pm view drizzle-kit dist-tags`: `rc` is `1.0.0-rc.6` for both, `beta` is `1.0.0-beta.22`, `latest` is `0.45.4` (`drizzle-orm`) and `0.31.11` (`drizzle-kit`).

Upgrade checklist:

1. Read the release notes for changes to the migration folder layout, the `__drizzle_migrations` table or the hashing.
2. Run `bun test` in `packages/db`, including `src/embedded` (needs `bun run db:runtime`).
3. Apply all migrations to an empty scratch database, and to a copy of a database at the previous head.
4. Run `drizzle-kit generate` and require "no schema changes".
5. Compare the `__drizzle_migrations` rows (`name`, `hash`, `created_at`) before and after the upgrade.
