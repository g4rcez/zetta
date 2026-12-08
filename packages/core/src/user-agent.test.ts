import { expect, test } from "bun:test";
import { describeUserAgent, type UserAgentInfo } from "./user-agent";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const IPAD =
  "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const ANDROID_PHONE =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36";
const ANDROID_TABLET =
  "Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36";
const MAC_FIREFOX =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:130.0) Gecko/20100101 Firefox/130.0";
const WIN_EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0";

test.each<[string, UserAgentInfo]>([
  [IPHONE, { browser: "Safari", os: "iOS", form: "phone" }],
  [IPAD, { browser: "Safari", os: "iOS", form: "tablet" }],
  [ANDROID_PHONE, { browser: "Chrome", os: "Android", form: "phone" }],
  [ANDROID_TABLET, { browser: "Chrome", os: "Android", form: "tablet" }],
  [MAC_FIREFOX, { browser: "Firefox", os: "macOS", form: "computer" }],
  [WIN_EDGE, { browser: "Edge", os: "Windows", form: "computer" }],
])("%s", (ua, info) => {
  expect(describeUserAgent(ua)).toEqual(info);
});

test("an iPhone is not a Mac and an Android phone is not a Linux computer", () => {
  expect(describeUserAgent(IPHONE).os).toBe("iOS");
  expect(describeUserAgent(ANDROID_PHONE).os).toBe("Android");
});

test("a missing or unrecognised agent is unknown, and a bare system still has a form", () => {
  expect(describeUserAgent(null)).toEqual({ browser: undefined, os: undefined, form: "unknown" });
  expect(describeUserAgent(undefined).form).toBe("unknown");
  expect(describeUserAgent("curl/8.7.1")).toEqual({
    browser: undefined,
    os: undefined,
    form: "unknown",
  });
  expect(describeUserAgent("MyApp/1.0 (Linux)")).toEqual({
    browser: undefined,
    os: "Linux",
    form: "computer",
  });
});
