// Test helpers for Web Push: a browser's side of a subscription (its key pair and the decryption of RFC 8291) and a fake push service on
// Bun.serve. Endpoints use a name under `.invalid`; `fetchVia` sends them to the local fake instead.
import { createDecipheriv, createECDH, createHmac, randomBytes } from "node:crypto";
import { b64url, fromB64url } from "./web-push";

/** A browser's subscription: what it sends to the server, and the private key only the browser has. */
export function fakeBrowser(id = randomBytes(6).toString("hex")) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    subscription: {
      endpoint: `https://push.example.invalid/sub/${id}`,
      p256dh: b64url(ecdh.getPublicKey()),
      auth: b64url(auth),
    },
    uaPrivate: b64url(ecdh.getPrivateKey()),
    auth: b64url(auth),
  };
}

/** The receiving side of RFC 8291, written apart from the sender. Throws when the message does not open. */
export function decryptPush(body: Uint8Array, uaPrivate: string, auth: string): string {
  const buf = Buffer.from(body);
  const salt = buf.subarray(0, 16);
  const idlen = buf[20]!;
  const asPublic = buf.subarray(21, 21 + idlen);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(fromB64url(uaPrivate));
  const uaPublic = ecdh.getPublicKey();
  const h = (k: Uint8Array, d: Uint8Array) => createHmac("sha256", k).update(d).digest();
  const prkKey = h(fromB64url(auth), ecdh.computeSecret(asPublic));
  const ikm = h(
    prkKey,
    Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]),
  );
  const prk = h(salt, ikm);
  const cek = h(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = h(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const sealed = buf.subarray(21 + idlen);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
  if (plain[plain.length - 1] !== 2) throw new Error("not the last record");
  return plain.subarray(0, plain.length - 1).toString("utf8");
}

export type FakePushHit = { path: string; headers: Headers; body: Uint8Array };

/**
 * A push service: records every request, answers `status(path)` (201 by default) after `delayMs(path)` (0 by default). `stop()` closes it.
 */
export function fakePushService(
  o: { status?: (path: string) => number; delayMs?: (path: string) => number } = {},
) {
  const hits: FakePushHit[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const body = new Uint8Array(await req.arrayBuffer());
      hits.push({ path, headers: req.headers, body });
      const wait = o.delayMs?.(path) ?? 0;
      if (wait) await Bun.sleep(wait);
      return new Response(null, { status: o.status?.(path) ?? 201 });
    },
  });
  return {
    hits,
    /** A `fetch` for the sender that sends every push to this fake, keeping the path. */
    fetchVia: (url: string, init: RequestInit) =>
      fetch(`http://127.0.0.1:${server.port}${new URL(url).pathname}`, init),
    stop: () => server.stop(true),
  };
}

/** A public address for every name: the fake never resolves anything for real. */
export const publicResolve = async () => ["8.8.8.8"];
