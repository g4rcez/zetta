// The installation's VAPID pair: generated once, at the first time anyone asks for the public key, and never again by itself (a new pair
// breaks every existing subscription). The private scalar is a sealed connection of provider `push`; it never leaves the server, never
// goes to a bot and is never in an environment variable.
import { isVapidPublicKey } from "@zetta/core/push";
import type { PushKeyRecord } from "../installation/push-keys";
import type { InstallationKeyState } from "../connections/installation-key";
import { fromB64url, generateVapidKeys, publicKeyOf, type VapidKeys } from "./web-push";

export type PushKeyDeps = {
  reader: {
    publicKey(): Promise<string | null>;
    keyState(): Promise<InstallationKeyState>;
    privateKey(): Promise<Buffer | undefined>;
  };
  /** Seals the private key as a connection of the server's administrator; returns its id, or null when there is nobody to own it. */
  seal(privateKey: string): Promise<string | null>;
  /** Revokes a sealed key that lost the race to another process. */
  revoke(connectionId: string): Promise<void>;
  claim(
    keys: PushKeyRecord,
  ): Promise<{ claimed: true } | { claimed: false; current: PushKeyRecord | null }>;
};

export function createPushKeys(deps: PushKeyDeps) {
  let generating: Promise<string | null> | null = null;

  async function generate(): Promise<string | null> {
    const pair = generateVapidKeys();
    const connectionId = await deps.seal(pair.privateKey);
    if (!connectionId) return null;
    const won = await deps.claim({ publicKey: pair.publicKey, connectionId });
    if (won.claimed) return pair.publicKey;
    await deps.revoke(connectionId).catch(() => {});
    return won.current?.publicKey ?? null;
  }

  return {
    /** The public key for a browser to subscribe with, made on first use. Null when it cannot be made or read. */
    async publicKey(): Promise<string | null> {
      const stored = await deps.reader.publicKey();
      if (stored) return stored;
      generating ??= generate().finally(() => {
        generating = null;
      });
      return generating;
    },
    /** `none`: not made yet. `set`: in use. `unavailable`: made, but its owner left, so nothing can be sent until an administrator renews it. */
    state: () => deps.reader.keyState(),
    /** The pair the sender signs with, or null. Read each time, so a key whose owner left stops pushes at once. */
    async pair(): Promise<VapidKeys | null> {
      const publicKey = await deps.reader.publicKey();
      if (!publicKey || !isVapidPublicKey(publicKey)) return null;
      const secret = await deps.reader.privateKey();
      if (!secret) return null;
      const privateKey = secret.toString("utf8").trim();
      secret.fill(0);
      try {
        if (fromB64url(privateKey).length !== 32 || publicKeyOf(privateKey) !== publicKey)
          return null;
      } catch {
        return null;
      }
      return { publicKey, privateKey };
    },
  };
}
export type PushKeys = ReturnType<typeof createPushKeys>;
