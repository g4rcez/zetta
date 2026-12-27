import { strict as assert } from "node:assert";
import type { LockOrderProof } from "./identity-lock-order.integration";

type State = Readonly<{
  admin: string;
  members: string;
  audits: number;
  connections: number;
  credentials: number;
  receipts: number;
  nonces: number;
  encryptions: number;
  user_keys: number;
  sessions_a: readonly string[];
  sessions_b: readonly string[];
  sessions_c: readonly string[];
}>;
export async function readLockOrderState(owner: LockOrderProof["owner"]): Promise<State> {
  const [row] = (
    await owner.query<State>(`select
    (select admin_user_id from installation_identity where id=1) as admin,
    (select jsonb_agg(to_jsonb(m) order by user_id)::text from membership m) as members,
    (select count(*)::int from identity_audit) as audits,
    (select count(*)::int from connection) as connections,
    (select count(*)::int from connection_credential) as credentials,
    (select count(*)::int from connection_mutation_receipt) as receipts,
    (select count(*)::int from connection_nonce) as nonces,
    (select encryption_count from connection_key_check where id=1) as encryptions,
    (select count(*)::int from connection_user_key) as user_keys,
    array(select id from session where user_id='lock-a' order by id) as sessions_a,
    array(select id from session where user_id='lock-b' order by id) as sessions_b,
    array(select id from session where user_id='lock-c' order by id) as sessions_c`)
  ).rows;
  assert.ok(row);
  return row;
}

export function assertLockOrderEffects(
  before: State,
  after: State,
  effects: Readonly<{ created: boolean; admin: string | null }>,
) {
  const increment = Number(effects.created);
  for (const key of ["connections", "credentials", "receipts"] as const)
    assert.equal(after[key], before[key] + increment);
  // The first connection of a person also makes their key: one more nonce, and the only thing the server's own key encrypts.
  const keys = after.user_keys - before.user_keys;
  assert.ok(keys === 0 || keys === increment);
  assert.equal(after.nonces, before.nonces + increment + keys);
  assert.equal(after.encryptions, before.encryptions + keys);
  assert.equal(after.admin, effects.admin ?? before.admin);
  assert.equal(after.audits, before.audits + Number(effects.admin !== null));
  assert.equal(after.members, before.members);
  assert.deepEqual(after.sessions_a, effects.admin === null ? before.sessions_a : []);
  assert.deepEqual(after.sessions_b, effects.admin === null ? before.sessions_b : []);
  assert.deepEqual(after.sessions_c, before.sessions_c);
}
