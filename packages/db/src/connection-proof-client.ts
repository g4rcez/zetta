// Test-only adapter; the executable validates the disposable target before import.
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { openIdentityProof } from "./identity-proof-client";
import { addLaterSchema } from "./proof-later-schema";
import {
  connection,
  connectionCredential,
  connectionKeyCheck,
  connectionMutationReceipt,
  connectionNonce,
  connectionUserKey,
} from "./schema/connections";
import { auditEvent } from "./schema/features";

const folder = fileURLToPath(new URL("../connection-test-migrations/", import.meta.url));
const migrationName = "20261022171713_connection_initial";
const hashes = {
  "migration.sql": "133fa78bf246ab9af83a6cc5809bffba64e7cd72f16cc6b2bd43de264afc4e30",
  "snapshot.json": "aed2ec39ed4b34c8df82d737ddf665a65336f75841973ad33cb7f14888a5447b",
} as const;

function check(value: unknown): asserts value {
  if (!value) throw new Error("Connection database proof unavailable.");
}

const userKeys = fileURLToPath(
  new URL("./migrations/20261031054058_user_keys/migration.sql", import.meta.url),
);
const userKeysHash = "76de40971635581b17f2fe5d90bacae759de45d5680c7aaeb0251d2a4b35c71b";

/**
 * What the connection store needs and the frozen migration does not have: the key of each person, by its own migration because the store
 * relies on its constraints, and later columns and the audit trail. For the proofs that run the store; those of the frozen schema do not
 * call it. There are no workspaces here: the wall between them has a proof of its own (modules/workspaces/wall.integration.test.ts).
 */
export async function addLaterConnectionSchema(owner: Parameters<typeof addLaterSchema>[0]) {
  const source = await readFile(userKeys, "utf8");
  check(createHash("sha256").update(source).digest("hex") === userKeysHash);
  await owner.query(source.replaceAll("--> statement-breakpoint", ""));
  await addLaterSchema(owner, [
    connection,
    connectionCredential,
    connectionMutationReceipt,
    connectionNonce,
    connectionKeyCheck,
    connectionUserKey,
    auditEvent,
  ]);
}

/** Fixed reviewed feature migration over the verified fresh identity baseline. */
export async function openConnectionProof(connectionString: string) {
  check(JSON.stringify((await readdir(folder)).sort()) === JSON.stringify([migrationName]));
  check(
    JSON.stringify((await readdir(`${folder}/${migrationName}`)).sort()) ===
      JSON.stringify(Object.keys(hashes).sort()),
  );
  for (const [name, hash] of Object.entries(hashes)) {
    check(
      createHash("sha256")
        .update(await readFile(`${folder}/${migrationName}/${name}`))
        .digest("hex") === hash,
    );
  }
  const proof = await openIdentityProof(connectionString);
  try {
    await migrate(drizzle({ client: proof.owner, logger: false }), { migrationsFolder: folder });
    const tables = await proof.owner.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'zetta' order by tablename",
    );
    check(
      JSON.stringify(tables.rows.map((row) => row.tablename)) ===
        JSON.stringify([
          "account",
          "connection",
          "connection_credential",
          "connection_key_check",
          "connection_mutation_receipt",
          "connection_nonce",
          "identity_audit",
          "installation_identity",
          "invitation",
          "membership",
          "session",
          "user",
          "verification",
        ]),
    );
    proof.healthy();
    // No eight-table cleanup method: only the launcher removes the owned tmpfs service.
    return {
      owner: proof.owner,
      first: proof.first,
      second: proof.second,
      firstDb: proof.firstDb,
      secondDb: proof.secondDb,
      close: proof.close,
      healthy: proof.healthy,
    };
  } catch {
    // no-excuse-ok: catch -- never expose migration SQL/parameters or driver errors.
    await proof.close();
    throw new Error("Connection database proof unavailable.");
  }
}
