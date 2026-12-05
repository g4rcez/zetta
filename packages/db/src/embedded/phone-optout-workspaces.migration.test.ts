// The `phone_optout_per_workspace` migration on a database that already has a do-not-call list: every entry stays, in the operator's
// workspace, and the list stands behind the wall.
import { afterAll, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";

import { migrationNames } from "./migrate";
import { checkoutArchive, checkoutMigrations } from "./paths";
import { startEmbeddedDatabase } from "./resolve";

const MIGRATION = "phone_optout_per_workspace";
const real = existsSync(checkoutArchive()) ? test : test.skip;

const home = mkdtempSync(process.platform === "win32" ? join(tmpdir(), "zpg-") : "/tmp/zpg-");
const stops: (() => void)[] = [];
afterAll(() => {
  for (const stop of stops.reverse()) stop();
  rmSync(home, { recursive: true, force: true });
});

const A = "0198a000-0000-7000-8000-00000000000a";
const B = "0198a000-0000-7000-8000-00000000000b";

real("keeps every entry, gives them to the first workspace and walls the list", async () => {
  const all = migrationNames(checkoutMigrations());
  const target = all.find((name) => name.endsWith(`_${MIGRATION}`))!;
  const copy = (folder: string, names: string[]) => {
    for (const name of names) {
      mkdirSync(join(folder, name), { recursive: true });
      cpSync(join(checkoutMigrations(), name), join(folder, name), { recursive: true });
    }
  };
  const older = join(home, "older");
  const through = join(home, "through");
  copy(
    older,
    all.filter((n) => n < target),
  );
  copy(
    through,
    all.filter((n) => n <= target),
  );
  const start = async (migrations: string) => {
    const db = await startEmbeddedDatabase(
      home,
      { archive: checkoutArchive(), migrations },
      "process",
    );
    stops.push(db.stop);
    const client = new Client({ connectionString: db.url, options: "-c search_path=zetta" });
    await client.connect();
    stops.push(() => void client.end());
    return client;
  };

  const before = await start(older);
  await before.query("delete from workspace");
  await before.query(
    "insert into workspace (id, slug, name, created_at) values ($1,'a','A','2020-01-01'), ($2,'b','B','2021-01-01')",
    [A, B],
  );
  await before.query(
    "insert into phone_optout (e164, reason) values ('+5511900000000', 'operator'), ('+5511900000001', 'caller_request')",
  );

  // Starting again restarts the server: let go of the first connection before it does.
  await before.end();
  const after = await start(through);
  const rows = await after.query(
    "select e164, reason, workspace_id from phone_optout order by e164",
  );
  expect(rows.rows).toEqual([
    { e164: "+5511900000000", reason: "operator", workspace_id: A },
    { e164: "+5511900000001", reason: "caller_request", workspace_id: A },
  ]);
  await after.query("set role zetta_app");
  const seen = async (workspace: string) => {
    await after.query("select set_config('app.workspace_id', $1, false)", [workspace]);
    return (await after.query("select count(*)::int as n from phone_optout")).rows[0]!.n;
  };
  expect([await seen(A), await seen(B), await seen("*"), await seen("")]).toEqual([2, 0, 2, 0]);
  // Another workspace may block the same number.
  await after.query("select set_config('app.workspace_id', $1, false)", [B]);
  await after.query("insert into phone_optout (e164) values ('+5511900000000')");
  expect(await seen("*")).toBe(3);
});
