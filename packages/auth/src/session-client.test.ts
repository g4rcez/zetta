import { expect, test } from "bun:test";
import { PAIR_PHONE_REDEEM_PATH, sessionClientFor } from "./session-client";

const DESKTOP = ["views://mainview"];

test("a redeemed pairing code is a paired phone, whatever the origin says", () => {
  expect(
    sessionClientFor(
      { path: PAIR_PHONE_REDEEM_PATH, origin: "https://app.example.invalid" },
      DESKTOP,
    ),
  ).toBe("paired_phone");
  expect(sessionClientFor({ path: PAIR_PHONE_REDEEM_PATH }, DESKTOP)).toBe("paired_phone");
});

test("the desktop app's own origin is the desktop app", () => {
  expect(sessionClientFor({ path: "/sign-in/email", origin: "views://mainview" }, DESKTOP)).toBe(
    "desktop_app",
  );
});

test("any other origin, or none, is a browser", () => {
  expect(
    sessionClientFor({ path: "/sign-in/email", origin: "https://app.example.invalid" }, DESKTOP),
  ).toBe("browser");
  expect(sessionClientFor({ path: "/sign-in/email" }, DESKTOP)).toBe("browser");
  expect(sessionClientFor({}, DESKTOP)).toBe("browser");
});

test("a server with no desktop origins never reports the app", () => {
  expect(sessionClientFor({ origin: "views://mainview" }, [])).toBe("browser");
});

test("the pairing path is the one the plugin serves", async () => {
  const { pairPhone } = await import("./pair-phone");
  const paths = Object.values(pairPhone().endpoints).map((e) => e.path);
  expect(paths).toContain(PAIR_PHONE_REDEEM_PATH);
});
