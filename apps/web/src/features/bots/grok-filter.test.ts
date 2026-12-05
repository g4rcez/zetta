import { expect, test } from "bun:test";
import { describeSchedule } from "./grok-filter";

test("the days of a daily routine in words", () => {
  const daily = (weekdays: number[] | null) => ({
    kind: "daily" as const,
    dailyAt: "08:44",
    weekdays,
  });
  expect(describeSchedule(daily(null), "America/Sao_Paulo")).toBe(
    "every day at 08:44 (America/Sao_Paulo)",
  );
  expect(describeSchedule(daily([1, 2, 3, 4, 5]), "UTC")).toBe("weekdays at 08:44 (UTC)");
  expect(describeSchedule(daily([1]), "UTC")).toBe("Mondays at 08:44 (UTC)");
  expect(describeSchedule(daily([0, 6]), "UTC")).toBe("weekends at 08:44 (UTC)");
  expect(describeSchedule(daily([5, 1, 3]), "UTC")).toBe("Mon, Wed, Fri at 08:44 (UTC)");
});

test("an interval and a schedule Zetta cannot run in words", () => {
  expect(describeSchedule({ kind: "interval", everyMinutes: 15 }, "UTC")).toBe("every 15 minutes");
  expect(describeSchedule({ kind: "unsupported", expression: "0 9 1 * *" }, "UTC")).toBe(
    "no schedule Zetta can run yet (0 9 1 * *)",
  );
  expect(describeSchedule({ kind: "unsupported", expression: null }, "UTC")).toBe(
    "no schedule we could read",
  );
});
