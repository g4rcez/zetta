// Applies pending migrations to an external Postgres. The embedded database migrates itself when the server starts; a Postgres of your
// own does not, so a deploy runs this first (packages/infra). Some migrations move extensions between schemas, which only a superuser
// may do: run it as the database's owner while that role is a superuser, from one place at a time.
//   DATABASE_URL=… bun packages/db/scripts/migrate.ts [--pending]     (--pending only prints how many are waiting)
import { join } from "node:path";

import { migrateExternal } from "../src/embedded/migrate";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL: this script never touches the embedded database.");
  process.exit(2);
}

const only = process.argv.includes("--pending") ? "count" : undefined;
const pending = await migrateExternal({
  url,
  folder: join(import.meta.dir, "../src/migrations"),
  only,
});
if (only) console.log(pending.length);
else if (pending.length)
  console.log(`    ${pending.length} migrations applied, up to ${pending.at(-1)}`);
