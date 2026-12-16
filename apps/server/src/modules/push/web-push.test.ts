import { createPublicKey, verify } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  b64url,
  encryptPayload,
  fromB64url,
  generateVapidKeys,
  publicKeyOf,
  pushRequest,
  vapidAuthorization,
} from "./web-push";
import { decryptPush as decrypt } from "./testing";

// RFC 8291, Appendix A.
const RFC = {
  plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

describe("Web Push encryption (RFC 8291)", () => {
  test("matches the test vector of the RFC byte for byte", () => {
    const body = encryptPayload(
      fromB64url(RFC.plaintext),
      { p256dh: RFC.uaPublic, auth: RFC.auth },
      { salt: fromB64url(RFC.salt), asPrivate: fromB64url(RFC.asPrivate) },
    );
    expect(b64url(body)).toBe(RFC.body);
  });

  test("a real message uses a new salt and key each time, and the receiver opens it", () => {
    const sub = { p256dh: RFC.uaPublic, auth: RFC.auth };
    const one = encryptPayload(Buffer.from("hello"), sub);
    const two = encryptPayload(Buffer.from("hello"), sub);
    expect(b64url(one)).not.toBe(b64url(two));
    expect(decrypt(one, RFC.uaPrivate, RFC.auth)).toBe("hello");
  });

  test("refuses a key that is not a P-256 point and a payload over one record", () => {
    expect(() => encryptPayload(Buffer.from("x"), { p256dh: "AAAA", auth: RFC.auth })).toThrow();
    expect(() =>
      encryptPayload(Buffer.alloc(5000), { p256dh: RFC.uaPublic, auth: RFC.auth }),
    ).toThrow("PUSH_PAYLOAD_TOO_LONG");
  });
});

describe("VAPID (RFC 8292)", () => {
  test("a generated pair is 87 + 43 base64url characters and the public key follows from the private one", () => {
    const keys = generateVapidKeys();
    expect(keys.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(keys.privateKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(publicKeyOf(keys.privateKey)).toBe(keys.publicKey);
  });

  test("the JWT is ES256 for the push service's origin, verifies with the public key and carries no e-mail", () => {
    const keys = generateVapidKeys();
    const header = vapidAuthorization("https://push.example.net/push/abc", keys, {
      subject: "https://zetta.example.invalid",
      now: 1_700_000_000_000,
    });
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    expect(k).toBe(keys.publicKey);
    const [h, c, s] = jwt!.split(".") as [string, string, string];
    expect(JSON.parse(fromB64url(h).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(fromB64url(c).toString())).toEqual({
      aud: "https://push.example.net",
      exp: 1_700_000_000 + 12 * 3600,
      sub: "https://zetta.example.invalid",
    });
    const pub = fromB64url(keys.publicKey);
    const key = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: b64url(pub.subarray(1, 33)),
        y: b64url(pub.subarray(33)),
      },
      format: "jwk",
    });
    expect(
      verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, fromB64url(s)),
    ).toBe(true);
  });

  test("a request has the headers a push service expects", () => {
    const keys = generateVapidKeys();
    const r = pushRequest(
      { endpoint: "https://push.example.net/x", p256dh: RFC.uaPublic, auth: RFC.auth },
      '{"title":"t"}',
      keys,
      { topic: "card:0193-abc" },
    );
    expect(r.init.headers).toMatchObject({
      "Content-Encoding": "aes128gcm",
      Urgency: "high",
      Topic: "card0193-abc",
    });
    expect(decrypt(r.init.body, RFC.uaPrivate, RFC.auth)).toBe('{"title":"t"}');
  });
});
