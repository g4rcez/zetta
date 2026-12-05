import { describe, expect, test } from "bun:test";

import { parsePhoneSearch } from "./phone-filters";

describe("parsePhoneSearch", () => {
  test("an empty address is the default view", () => {
    expect(parsePhoneSearch({})).toEqual({});
  });
  test("keeps a known status, provider and text", () => {
    expect(parsePhoneSearch({ status: "held", provider: "twilio", q: "  ana " })).toEqual({
      status: "held",
      provider: "twilio",
      q: "ana",
    });
  });
  test("drops what it does not understand", () => {
    expect(
      parsePhoneSearch({ status: "released", provider: "vonage", q: "   ", extra: "x" }),
    ).toEqual({});
    expect(parsePhoneSearch({ status: ["active"], provider: 3, q: 7 })).toEqual({});
  });
  test("cuts a very long text", () => {
    expect(parsePhoneSearch({ q: "a".repeat(500) }).q).toHaveLength(100);
  });
});
