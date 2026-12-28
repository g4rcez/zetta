import { describe, expect, test } from "bun:test";

import "."; // importing registers the plugin
import { activate, actor, world } from "../test-world";
import { review, reviewInput } from "./review";

/** Invented figures only. Expected amounts were worked out by hand from the official tables. */
const run = (input: Record<string, unknown>, today = "2026-12-23") =>
  review(reviewInput.parse(input), today);
const reviewed = (input: Record<string, unknown>, today?: string) => {
  const r = run(input, today);
  if (r.status === "mismatch") throw new Error("unexpected mismatch");
  return r;
};
const rulesFound = (input: Record<string, unknown>, today?: string) =>
  reviewed(input, today).findings.map((f) => f.rule);

describe("the tax of a year", () => {
  test("the 2026 reduction brings the tax to zero at R$ 60,000 and is gone at R$ 88,200", () => {
    expect(reviewed({ year: 2026, taxableIncome: 60_000 }).calculation.simplified).toEqual({
      deductions: 12_000,
      tax: 0,
      taxAfterDonations: 0,
    });
    // 88,200 - 17,640 = 70,560; 27.5% is 19,404.00, less 10,904.66 = 8,499.34; the reduction rounds to 1 cent.
    expect(reviewed({ year: 2026, taxableIncome: 88_200 }).calculation.simplified.tax).toBe(
      8_499.33,
    );
    expect(reviewed({ year: 2026, taxableIncome: 88_200.01 }).calculation.simplified.tax).toBe(
      8_499.34,
    );
  });

  test("the reduction looks at the income, not at the base after deductions", () => {
    // Base 50,000: 11,250.00 - 8,105.85 = 3,144.15. The income is above 88,200, so nothing is taken off.
    const r = reviewed({ year: 2026, taxableIncome: 100_000, medical: 50_000 });
    expect(r.calculation.itemized.tax).toBe(3_144.15);
  });

  test("2025 uses its own table and has no reduction", () => {
    // 60,000 - 12,000 = 48,000; 22.5% is 10,800.00, less 8,054.97.
    const r = reviewed({ year: 2025, taxableIncome: 60_000 });
    expect(r.calculation.simplified.tax).toBe(2_745.03);
  });

  test("the simplified discount stops at the limit of the year", () => {
    const deductions = (taxableIncome: number) =>
      reviewed({ year: 2026, taxableIncome }).calculation.simplified.deductions;
    expect(deductions(88_199)).toBe(17_639.8);
    expect(deductions(88_200)).toBe(17_640);
    expect(deductions(500_000)).toBe(17_640);
  });

  test("education is limited per person, and PGBL to 12% of the income", () => {
    const r = reviewed({
      year: 2026,
      taxableIncome: 100_000,
      education: [10_000, 1_000],
      pgbl: 50_000,
      dependants: 2,
    });
    // 3,561.50 + 1,000.00 + 12,000.00 + 2 x 2,275.08
    expect(r.calculation.itemized.deductions).toBe(21_111.66);
  });

  test("donations count only in the itemized model, up to 6% of its tax", () => {
    const r = reviewed({ year: 2026, taxableIncome: 120_000, medical: 29_400, donations: 5_000 });
    expect(r.calculation.itemized).toEqual({
      deductions: 29_400,
      tax: 14_010.34,
      taxAfterDonations: 13_169.72,
    });
    expect(r.calculation.simplified.taxAfterDonations).toBe(17_244.34);
  });

  test("the refund is what was paid less the tax of the model used", () => {
    expect(reviewed({ year: 2026, taxableIncome: 120_000, taxPaid: 18_000 }).refund).toBe(755.66);
    expect(reviewed({ year: 2026, taxableIncome: 120_000, taxPaid: 17_000 }).refund).toBe(-244.34);
  });
});

describe("savings while the year is open", () => {
  const person = { year: 2026, taxableIncome: 120_000, medical: 15_000, pgblEligible: "yes" };

  test("the PGBL saving counts the simplified discount that is given up", () => {
    const pgbl = reviewed(person).findings.find((f) => f.rule === "pgbl");
    expect(pgbl).toMatchObject({ amount: 3_234, deadline: "2026-12-31", severity: "opportunity" });
    expect(pgbl!.text).toContain("R$ 14,400.00");
    expect(pgbl!.text).toContain("postpones tax");
  });

  test("no PGBL suggestion when it cannot be deducted, or when it saves nothing", () => {
    expect(rulesFound({ ...person, pgblEligible: "no" })).not.toContain("pgbl");
    expect(rulesFound({ ...person, medical: 0 })).not.toContain("pgbl");
    expect(rulesFound({ ...person, pgbl: 14_400 })).not.toContain("pgbl");
  });

  test("a donation is offered only to who itemizes", () => {
    const itemizes = reviewed({ ...person, medical: 29_400, donations: 100 });
    expect(itemizes.findings.find((f) => f.rule === "donation")).toMatchObject({ amount: 740.62 });
    expect(rulesFound(person)).not.toContain("donation");
  });

  test("31 December is the last day", () => {
    expect(rulesFound(person, "2026-12-31")).toContain("pgbl");
    expect(rulesFound(person, "2027-01-01")).not.toContain("pgbl");
  });
});

describe("a declaration", () => {
  const declared = {
    year: 2025,
    taxableIncome: 60_000,
    modelUsed: "simplified",
    printedTax: 2_745.03,
  };

  test("figures that do not give the printed tax bring no advice", () => {
    const r = run({ ...declared, printedTax: 2_754.03, medicalWithoutReceipt: 500 });
    expect(r).toMatchObject({ status: "mismatch", calculated: 2_745.03, printed: 2_754.03 });
    expect(r).not.toHaveProperty("findings");
    expect(reviewed(declared)).toMatchObject({ status: "verified", findings: [] });
  });

  test("the wrong model is an error until the deadline, and a lesson after it", () => {
    const wrong = { ...declared, medical: 20_000 };
    // Itemized base 40,000: 6,000.00 - 4,679.03 = 1,320.97.
    expect(reviewed(wrong, "2026-05-29").findings).toMatchObject([
      { rule: "model", severity: "error", amount: 1_424.06 },
    ]);
    const late = reviewed(wrong, "2026-05-30").findings;
    expect(late).toMatchObject([{ rule: "model", severity: "check" }]);
    expect(late[0]!.text).toContain("cannot be changed");
  });

  test("a payer that is missing or different is an error; one that agrees is not", () => {
    const r = reviewed({
      ...declared,
      payers: [
        { name: "Empresa Exemplo", statement: 50_000, declared: 50_000 },
        { name: "Banco Exemplo", statement: 1_200 },
        { name: "Escola Exemplo", statement: 9_000, declared: 8_000 },
      ],
    });
    expect(r.findings).toMatchObject([
      { rule: "payer", severity: "error", amount: 1_200 },
      { rule: "payer", severity: "error", amount: 1_000 },
    ]);
  });

  test.each([
    ["dependant-income", { dependantsWithoutIncome: 1 }, { dependantsWithoutIncome: 0 }],
    ["medical-receipt", { medicalWithoutReceipt: 300 }, { medicalWithoutReceipt: 0 }],
    [
      "carne-leao",
      { incomeFromPeopleOrAbroad: 9_000 },
      { incomeFromPeopleOrAbroad: 9_000, carneLeaoPaid: 100 },
    ],
    [
      "net-worth",
      { netWorthStart: 100_000, netWorthEnd: 170_000 },
      { netWorthStart: 100_000, netWorthEnd: 170_000, exemptIncome: 10_000 },
    ],
  ])("%s", (rule, raises, quiet) => {
    expect(rulesFound({ ...declared, ...raises })).toEqual([rule]);
    expect(rulesFound({ ...declared, ...quiet })).toEqual([]);
  });

  test("net worth can start below zero, when debts are larger than assets", () => {
    const r = reviewed({ ...declared, netWorthStart: -50_000, netWorthEnd: 20_000 });
    expect(r.findings).toMatchObject([{ rule: "net-worth", amount: 10_000 }]);
  });

  test("high income: dividends and the minimum tax are 2026 rules, above their limits", () => {
    const high = { taxableIncome: 100_000, exemptIncome: 500_001, highestMonthlyDividends: 50_001 };
    expect(rulesFound({ year: 2026, ...high })).toEqual(
      expect.arrayContaining(["dividends", "minimum-tax"]),
    );
    const at = { taxableIncome: 100_000, exemptIncome: 500_000, highestMonthlyDividends: 50_000 };
    expect(rulesFound({ year: 2026, ...at })).not.toContain("dividends");
    expect(rulesFound({ year: 2026, ...at })).not.toContain("minimum-tax");
    expect(rulesFound({ year: 2025, ...high })).toEqual([]);
  });
});

describe("the plugin", () => {
  const me = actor("u-tax");
  const args = { year: 2025, taxableIncome: 60_000, modelUsed: "simplified", printedTax: 2745.03 };
  type Turn = "chat" | "room" | "inbound" | "server" | "loop" | "none";
  async function ready(documents?: "allowed" | "blocked") {
    const { plugins } = world();
    await activate(plugins, "u-tax", "br-tax", "bot-a");
    if (documents) await plugins.configure(me, "br-tax", { documents });
    return (tool: string, input: Record<string, unknown>, turn: Turn = "chat") =>
      plugins.callTool(me, "bot-a", "br-tax", tool, input, undefined, turn);
  }

  test("documents are blocked until the person allows them, and can be blocked again", async () => {
    const fresh = await ready();
    expect(JSON.parse(await fresh("rules", { year: 2026 })).documents).toBe("blocked");
    await expect(fresh("review", args)).rejects.toMatchObject({ code: "NEEDS_CONSENT" });
    const allowed = await ready("allowed");
    expect(JSON.parse(await allowed("rules", { year: 2026 })).documents).toBe("allowed");
    expect(JSON.parse(await allowed("review", args))).toMatchObject({ status: "verified" });
    const blocked = await ready("blocked");
    await expect(blocked("review", args)).rejects.toMatchObject({ code: "NEEDS_CONSENT" });
  });

  test.each(["room", "inbound", "server", "loop", "none"] as const)(
    "it is refused outside the person's own chat: %s",
    async (turn) => {
      const call = await ready("allowed");
      await expect(call("review", args, turn)).rejects.toMatchObject({ code: "NOT_BOUND" });
    },
  );

  test("a configuration shared by the workspace cannot give the permission", async () => {
    const { plugins } = world();
    const admin = actor("u-admin", true);
    await plugins.install(admin, "br-tax", { documents: "allowed" }, ["bot-a"], "team");
    await expect(
      plugins.callTool(admin, "bot-a", "br-tax", "review", args, undefined, "chat"),
    ).rejects.toMatchObject({ code: "PERSONAL_ONLY" });
  });

  test("a year without rules is refused", async () => {
    const call = await ready("allowed");
    await expect(call("review", { ...args, year: 2024 })).rejects.toMatchObject({
      code: "UNKNOWN_YEAR",
    });
    await expect(call("rules", { year: 2027 })).rejects.toMatchObject({ code: "UNKNOWN_YEAR" });
  });

  test("a CPF or a text amount is refused, and its value is not repeated", async () => {
    const call = await ready("allowed");
    const cpf = await call("review", { ...args, cpf: "000.000.000-00" }).catch((e) => e);
    expect(cpf).toMatchObject({ code: "INVALID_ARGS" });
    expect(cpf.safe).not.toContain("000.000");
    const text = await call("review", { ...args, medical: "1.234,56" }).catch((e) => e);
    expect(text).toMatchObject({ code: "INVALID_ARGS" });
    expect(text.safe).toContain("medical");
  });

  test("a closed year needs the printed tax and the model", async () => {
    const call = await ready("allowed");
    await expect(call("review", { year: 2025, taxableIncome: 60_000 })).rejects.toMatchObject({
      code: "INVALID_ARGS",
    });
    await expect(call("review", { ...args, modelUsed: undefined })).rejects.toMatchObject({
      code: "INVALID_ARGS",
    });
  });
});
