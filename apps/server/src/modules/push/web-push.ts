// Web Push with no library: the message encryption of RFC 8291 (aes128gcm, RFC 8188) and the VAPID signature of RFC 8292, on node:crypto.
// Pure: no database, no network. The sender (sender.ts) builds one request per subscription with `pushRequest` and sends it itself.
import {
  createECDH,
  createCipheriv,
  createHmac,
  createPrivateKey,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";

export const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
export const fromB64url = (text: string) => Buffer.from(text.replace(/=+$/, ""), "base64url");

const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();
const RECORD_SIZE = 4096;

/** A VAPID key pair: the public key as the uncompressed P-256 point (65 bytes) and the private scalar `d` (32 bytes), both base64url. */
export type VapidKeys = { publicKey: string; privateKey: string };

export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const d = Buffer.alloc(32);
  const raw = ecdh.getPrivateKey();
  raw.copy(d, 32 - raw.length);
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(d) };
}

/** The public key of a private scalar, to check a stored pair. */
export function publicKeyOf(privateKey: string): string {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(fromB64url(privateKey));
  return b64url(ecdh.getPublicKey());
}

/**
 * Encrypts one message for one subscription (RFC 8291, one aes128gcm record). `salt` and `asPrivate` exist for the RFC test vector only;
 * every real message takes a new random salt and a new ephemeral key.
 */
export function encryptPayload(
  plaintext: Uint8Array,
  subscription: { p256dh: string; auth: string },
  fixed: { salt?: Uint8Array; asPrivate?: Uint8Array } = {},
): Buffer {
  const uaPublic = fromB64url(subscription.p256dh);
  const authSecret = fromB64url(subscription.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error("PUSH_KEY_INVALID");
  if (authSecret.length < 16) throw new Error("PUSH_AUTH_INVALID");
  if (plaintext.length > RECORD_SIZE - 17 - 86) throw new Error("PUSH_PAYLOAD_TOO_LONG");

  const ecdh = createECDH("prime256v1");
  if (fixed.asPrivate) ecdh.setPrivateKey(fixed.asPrivate);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));
  const salt = fixed.salt ? Buffer.from(fixed.salt) : randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // One record, so it is the last one: the 0x02 delimiter, no padding.
  const body = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

function vapidKeyObject(keys: VapidKeys): KeyObject {
  const pub = fromB64url(keys.publicKey);
  return createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: keys.privateKey,
      x: b64url(pub.subarray(1, 33)),
      y: b64url(pub.subarray(33, 65)),
    },
    format: "jwk",
  });
}

/**
 * The `Authorization` header of RFC 8292: a JWT (ES256) for the push service's origin, valid 12 hours, and the public key. `subject` is a
 * `https:` address or omitted (no e-mail is ever put here).
 */
export function vapidAuthorization(
  endpoint: string,
  keys: VapidKeys,
  o: { subject?: string | undefined; now?: number } = {},
): string {
  const now = Math.floor((o.now ?? Date.now()) / 1000);
  const claims: Record<string, string | number> = {
    aud: new URL(endpoint).origin,
    exp: now + 12 * 3600,
  };
  if (o.subject) claims.sub = o.subject;
  const part = (v: object) => b64url(Buffer.from(JSON.stringify(v)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  const signature = sign("sha256", Buffer.from(unsigned), {
    key: vapidKeyObject(keys),
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${unsigned}.${b64url(signature)}, k=${keys.publicKey}`;
}

/** Everything one push needs: where, the headers and the encrypted body. `ttl` in seconds: how long the push service may hold it. */
export function pushRequest(
  subscription: { endpoint: string; p256dh: string; auth: string },
  payload: string,
  keys: VapidKeys,
  o: {
    subject?: string | undefined;
    ttl?: number;
    urgency?: "high" | "normal";
    topic?: string;
  } = {},
): { url: string; init: { method: "POST"; headers: Record<string, string>; body: Buffer } } {
  const body = encryptPayload(Buffer.from(payload, "utf8"), subscription);
  const headers: Record<string, string> = {
    Authorization: vapidAuthorization(subscription.endpoint, keys, { subject: o.subject }),
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    TTL: String(o.ttl ?? 24 * 3600),
    Urgency: o.urgency ?? "high",
  };
  // A newer push with the same topic replaces one the service still holds (RFC 8030 5.4): at most 32 base64url characters.
  if (o.topic) headers.Topic = o.topic.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  return { url: subscription.endpoint, init: { method: "POST", headers, body } };
}
