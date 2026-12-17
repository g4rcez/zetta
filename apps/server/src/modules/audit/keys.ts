import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { generateSigningKey, signText, type AuditPublicKey } from "@zetta/core/audit-seal";
import type { Database } from "@zetta/db";
import { asc, eq } from "@zetta/db/query";
import { auditSigningKey } from "@zetta/db/schema/features";

const INFO = "zetta.audit-signing-key.v1";

/**
 * The key the installation signs audit seals with. The private half is stored sealed (AES-256-GCM) under a key derived from the
 * installation secret, and is read only inside `sign`: it is never returned, logged or sent.
 */
export function createAuditKeys(db: Database, installationKey: Buffer) {
  const sealKey = Buffer.from(hkdfSync("sha256", installationKey, Buffer.alloc(0), INFO, 32));

  const seal = (text: string) => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", sealKey, nonce, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(INFO));
    const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64");
  };
  const open = (sealed: string) => {
    const raw = Buffer.from(sealed, "base64");
    const decipher = createDecipheriv("aes-256-gcm", sealKey, raw.subarray(0, 12), {
      authTagLength: 16,
    });
    decipher.setAAD(Buffer.from(INFO));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  };

  async function activeRow() {
    const [row] = await db
      .select()
      .from(auditSigningKey)
      .where(eq(auditSigningKey.status, "active"))
      .limit(1);
    return row;
  }

  /** The active key's id, made on first use. Two processes that race both end up with the one row that won. */
  async function ensure() {
    const found = await activeRow();
    if (found) return found;
    const pair = generateSigningKey();
    await db
      .insert(auditSigningKey)
      .values({ publicKey: pair.publicKey, sealedPrivateKey: seal(pair.privateKey) })
      .onConflictDoNothing();
    const won = await activeRow();
    if (!won) throw new Error("audit signing key unavailable");
    return won;
  }

  return {
    /** Signs `message` with the active key. Returns the key's id with the signature. */
    async sign(message: string): Promise<{ keyId: string; signature: string }> {
      const row = await ensure();
      return { keyId: row.id, signature: signText(open(row.sealedPrivateKey), message) };
    },
    /** The id of the key that signs now. */
    async activeId() {
      return (await ensure()).id;
    },
    /** Every public key, old ones included, so a seal signed before a rotation still verifies. */
    async publicKeys(): Promise<AuditPublicKey[]> {
      await ensure();
      const rows = await db
        .select({ id: auditSigningKey.id, publicKey: auditSigningKey.publicKey })
        .from(auditSigningKey)
        .orderBy(asc(auditSigningKey.createdAt));
      return rows;
    },
  };
}
export type AuditKeys = ReturnType<typeof createAuditKeys>;
