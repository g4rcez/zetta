import { describe, expect, test } from "bun:test";
import { exportBounds, governanceRange, parseGovernanceSearch } from "./governance-search";

describe("governance search", () => {
  test("keeps real days and drops the rest", () => {
    expect(parseGovernanceSearch({ from: "2026-11-01", to: "2026-11-30" })).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(parseGovernanceSearch({ from: "2026-02-31", to: "tomorrow" })).toEqual({});
    expect(parseGovernanceSearch({ from: 5 })).toEqual({});
  });

  test("with nothing given the range is the 30 days up to today", () => {
    expect(governanceRange({}, "2026-12-15")).toEqual({ from: "2026-11-16", to: "2026-12-15" });
    expect(governanceRange({ from: "2026-01-01" }, "2026-12-15")).toEqual({
      from: "2026-01-01",
      to: "2026-12-15",
    });
  });

  test("the export covers whole days and says when the range cannot be exported", () => {
    const b = exportBounds({ from: "2026-12-01", to: "2026-12-02" });
    expect(b.from).toBe("2026-12-01T00:00:00.000Z");
    expect(b.to).toBe("2026-12-03T00:00:00.000Z");
    expect(b.problem).toBeNull();
    expect(exportBounds({ from: "2026-12-05", to: "2026-12-01" }).problem).toBe("order");
    expect(exportBounds({ from: "2025-01-01", to: "2026-12-01" }).problem).toBe("long");
  });
});
