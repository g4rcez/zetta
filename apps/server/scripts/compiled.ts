// What the single-file server does before the server itself loads. Nothing here may import the server: its settings are not ready yet.
import { migrateExternal } from "@zetta/db/embedded/migrate";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { internal } from "varlock";

/**
 * A checkout reads `.env.schema` through the varlock program of its node_modules. The binary has neither on disk, so it checks the
 * environment against the schema it carries, in this process, and hands the result to `varlock/auto-load` the way `varlock run` does.
 */
export async function loadSettings(schema: string) {
  // The loader reads files. The folder holds the schema alone, so no `.env` of the folder the server was started in is picked up.
  const folder = mkdtempSync(join(tmpdir(), "zetta-settings-"));
  try {
    const entry = join(folder, ".env.schema");
    writeFileSync(entry, schema, { mode: 0o600 });
    const graph = await internal.loadEnvGraph({
      basePath: folder,
      entryFilePaths: [entry],
      checkGitIgnored: false,
    });
    await graph.resolveEnvValues();
    try {
      // It prints what is missing or wrong. A server with bad settings must not start.
      internal.checkForConfigErrors(graph);
    } catch {
      process.exit(1);
    }
    process.env.__VARLOCK_ENV = JSON.stringify(graph.getSerializedGraph());
    process.env._VARLOCK_USE_INJECTED_ENV = "1";
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * `zetta-server migrate [--pending]`: applies the migrations the binary carries to the Postgres of DATABASE_URL, or prints how many
 * are waiting. The embedded database migrates itself at boot; a Postgres of your own is migrated by this, before the new server starts.
 */
export async function migrateCommand(migrations: string, args: string[]) {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    console.error("Set DATABASE_URL: this command never touches the embedded database.");
    return 2;
  }
  const folder = mkdtempSync(join(tmpdir(), "zetta-migrations-"));
  try {
    for (const { name, sql } of (await Bun.file(migrations).json()) as {
      name: string;
      sql: string;
    }[]) {
      mkdirSync(join(folder, name));
      writeFileSync(join(folder, name, "migration.sql"), sql);
    }
    const only = args.includes("--pending") ? "count" : undefined;
    const pending = await migrateExternal({ url, folder, only });
    if (only) console.log(pending.length);
    else if (pending.length)
      console.log(`    ${pending.length} migrations applied, up to ${pending.at(-1)}`);
    return 0;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
