// The `workspace_services` migration, on a database that holds settings and keys the old way: one installation row, and each key a
// connection of some workspace. Every setting must end up where it works, nothing may be lost, and it must hold for a login the wall
// applies to (a database owner that is not a superuser), which otherwise sees no connection and would drop every key.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";

import { migrationNames } from "./migrate";
import { checkoutArchive, checkoutMigrations } from "./paths";
import { startEmbeddedDatabase } from "./resolve";

const MIGRATION = "workspace_services";
const real = existsSync(checkoutArchive()) ? test : test.skip;

const home = mkdtempSync(process.platform === "win32" ? join(tmpdir(), "zpg-") : "/tmp/zpg-");
const stops: (() => void)[] = [];
afterAll(() => {
  for (const stop of stops.reverse()) stop();
  rmSync(home, { recursive: true, force: true });
});

const A = "0198a000-0000-7000-8000-00000000000a";
const B = "0198a000-0000-7000-8000-00000000000b";
const key = (n: number) => `0198a000-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`;

const all = migrationNames(checkoutMigrations());
const target = all.find((name) => name.endsWith(`_${MIGRATION}`))!;
const statements = () =>
  readFileSync(join(checkoutMigrations(), target, "migration.sql"), "utf8").split(
    "--> statement-breakpoint",
  );

/** A database migrated up to just before the target, in its own folder. */
async function older(name: string) {
  const dir = join(home, name);
  const folder = join(dir, "migrations");
  for (const n of all.filter((x) => x < target)) {
    mkdirSync(join(folder, n), { recursive: true });
    cpSync(join(checkoutMigrations(), n), join(folder, n), { recursive: true });
  }
  const db = await startEmbeddedDatabase(
    dir,
    { archive: checkoutArchive(), migrations: folder },
    "process",
  );
  stops.push(db.stop);
  const client = new Client({ connectionString: db.url, options: "-c search_path=zetta" });
  await client.connect();
  stops.push(() => void client.end());
  return client;
}

/** Inserts a row, filling whatever else the table insists on. References are not checked (replica role). */
async function insert(client: Client, table: string, values: Record<string, unknown>) {
  const { rows: columns } = await client.query(
    `select column_name as name, udt_name as type, is_nullable = 'NO' and column_default is null as needed
       from information_schema.columns where table_schema = 'zetta' and table_name = $1 and is_generated = 'NEVER'`,
    [table],
  );
  const row: Record<string, unknown> = {};
  for (const c of columns) {
    if (c.name in values) row[c.name] = values[c.name];
    else if (!c.needed) continue;
    else if (c.type === "uuid") row[c.name] = A;
    else if (c.type === "text") row[c.name] = "x";
    else if (c.type.startsWith("int")) row[c.name] = 1;
    else if (c.type === "timestamptz") row[c.name] = new Date();
    else if (c.type === "bytea") row[c.name] = Buffer.alloc(32);
  }
  const names = Object.keys(row);
  await client.query(
    `insert into ${table} (${names.join(",")}) values (${names.map((_, i) => `$${i + 1}`).join(",")})`,
    names.map((n) => row[n]),
  );
}

/** Two workspaces. The first (A) holds the mail, phone and WhatsApp keys; the second (B) holds the speech key. */
async function seed(client: Client) {
  await client.query("set session_replication_role = replica");
  await client.query("delete from workspace");
  await client.query(
    `insert into workspace (id, slug, name, created_at) values ($1,'a','A','2020-01-01'), ($2,'b','B','2021-01-01')`,
    [A, B],
  );
  for (const [n, workspace] of [
    [1, B],
    [2, A],
    [3, A],
    [4, A],
  ] as const)
    await insert(client, "connection", {
      id: key(n),
      workspace_id: workspace,
      kind: "api-key",
      provider: "x",
      label: "Key",
      state: "active",
      revision: 1,
      current_credential_version: 1,
      owner_user_id: "root",
    });
  await insert(client, "installation_settings", {
    id: 1,
    network_mode: "local",
    transcribe_provider: "off",
    transcribe_language: "pt-BR",
    speech_provider: "openai",
    speech_voice: "alloy",
    speech_connection_id: key(1),
    mail_provider: "resend",
    mail_domain: "mail.example.invalid",
    mail_connection_id: key(2),
    mail_cursor: "received-41",
    phone_provider: "telnyx",
    phone_connection_id: key(3),
    phone_public_key: "public-key",
    phone_application_id: "app-1",
    phone_request_mode: "owner_request",
    phone_countries: "BR",
    phone_max_numbers: 3,
    waha_connection_id: key(4),
  });
  await insert(client, "setting", {
    scope_kind: "installation",
    scope_id: null,
    key: "wahaUrl",
    value: JSON.stringify("https://waha.example.invalid"),
  });
  await client.query("set session_replication_role = origin");
}

const rows = async (client: Client) => {
  const out: Record<string, unknown>[] = [];
  for (const workspace of [A, B]) {
    await client.query("select set_config('app.workspace_id', $1, false)", [workspace]);
    const { rows: found } = await client.query(
      "select * from workspace_services where workspace_id = $1",
      [workspace],
    );
    out.push(found[0]!);
  }
  return out;
};

async function expectMoved(client: Client) {
  const [a, b] = await rows(client);
  expect(a).toMatchObject({
    transcribe_provider: "off",
    transcribe_language: "pt-BR",
    // B holds the speech key, so A keeps a choice that needs none.
    speech_provider: "browser",
    speech_voice: "",
    speech_connection_id: null,
    mail_provider: "resend",
    mail_domain: "mail.example.invalid",
    mail_connection_id: key(2),
    mail_cursor: "received-41",
    phone_provider: "telnyx",
    phone_connection_id: key(3),
    phone_public_key: "public-key",
    phone_application_id: "app-1",
    phone_request_mode: "owner_request",
    phone_countries: "BR",
    phone_max_numbers: 3,
    waha_url: "https://waha.example.invalid",
    waha_connection_id: key(4),
  });
  expect(b).toMatchObject({
    transcribe_provider: "off",
    transcribe_language: "pt-BR",
    speech_provider: "openai",
    speech_voice: "alloy",
    speech_connection_id: key(1),
    mail_provider: "off",
    mail_domain: "",
    mail_connection_id: null,
    mail_cursor: null,
    phone_provider: "off",
    phone_connection_id: null,
    phone_application_id: "",
    // The limits are every workspace's to change from here.
    phone_request_mode: "owner_request",
    phone_countries: "BR",
    phone_max_numbers: 3,
    waha_url: "",
    waha_connection_id: null,
  });
  // The old row is untouched.
  const old = await client.query(
    "select mail_connection_id, speech_provider from installation_settings",
  );
  expect(old.rows).toEqual([{ mail_connection_id: key(2), speech_provider: "openai" }]);
}

async function apply(client: Client, o: { backfillAs?: string } = {}) {
  await client.query("begin");
  try {
    for (const text of statements()) {
      const backfill = text.includes("DO $$");
      if (backfill && o.backfillAs) await client.query(`set local role ${o.backfillAs}`);
      await client.query(text);
      if (backfill && o.backfillAs) await client.query("reset role");
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

describe("workspace_services migration", () => {
  real("puts every setting where its key is and copies the free choices everywhere", async () => {
    const client = await older("superuser");
    await seed(client);
    await apply(client);
    await expectMoved(client);
    // The wall is up: work in B sees B's row only.
    await client.query("set role zetta_app");
    await client.query("select set_config('app.workspace_id', $1, false)", [B]);
    const seen = await client.query("select workspace_id from workspace_services");
    expect(seen.rows).toEqual([{ workspace_id: B }]);
    // Work that guards across workspaces reads them all, and writes none.
    await client.query("select set_config('app.workspace_id', '*', false)");
    expect(
      (await client.query("select count(*)::int as n from workspace_services")).rows[0]!.n,
    ).toBe(2);
    expect((await client.query("update workspace_services set waha_url = ''")).rowCount).toBe(0);
  });

  real("does the same when the login that migrates is held by the wall", async () => {
    const client = await older("walled");
    await seed(client);
    await apply(client, { backfillAs: "zetta_app" });
    await expectMoved(client);
  });

  real("stops, changing nothing, when a key is in no workspace", async () => {
    const client = await older("dangling");
    await seed(client);
    await client.query("update installation_settings set mail_connection_id = $1", [key(99)]);
    await expect(apply(client)).rejects.toThrow(/mail_connection_id/);
    const table = await client.query("select to_regclass('zetta.workspace_services') as t");
    expect(table.rows[0]!.t).toBeNull();
  });

  real("writes nothing on a database where nothing was saved", async () => {
    const client = await older("fresh");
    await apply(client);
    const count = await client.query("select count(*)::int as n from workspace_services");
    expect(count.rows[0]!.n).toBe(0);
  });
});
