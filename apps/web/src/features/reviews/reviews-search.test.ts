import { describe, expect, test } from "bun:test";
import { parseReviewsSearch, reviewsQuery, withReviewsSearch } from "./reviews-search";

const BOT = "0190aaaa-0000-7000-8000-000000000001";

describe("reviews search", () => {
  test("keeps what it understands and drops the rest", () => {
    expect(parseReviewsSearch({ status: "approved", q: "  reel ", bot: BOT })).toEqual({
      status: "approved",
      q: "reel",
      bot: BOT,
    });
    expect(parseReviewsSearch({ status: "everything", q: "  ", bot: "nope" })).toEqual({});
    expect(parseReviewsSearch({ status: 4, q: 4 })).toEqual({});
  });
  test("a long search is cut", () => {
    expect(parseReviewsSearch({ q: "x".repeat(500) }).q).toHaveLength(200);
  });
  test("a field set to undefined leaves the address", () => {
    expect(withReviewsSearch({ status: "approved", q: "a" }, { status: undefined })).toEqual({
      q: "a",
    });
    expect(withReviewsSearch({}, { q: "reel" })).toEqual({ q: "reel" });
  });
  test("the list is asked with the server's names", () => {
    expect(reviewsQuery({ status: "in_review", q: "a", bot: BOT })).toEqual({
      status: "in_review",
      q: "a",
      botId: BOT,
    });
    expect(reviewsQuery({})).toEqual({});
  });
});
