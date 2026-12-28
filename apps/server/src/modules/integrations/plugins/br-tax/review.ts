import { z } from "zod";

import { SOURCES, TAX_YEARS, type TaxYear } from "./rules";

const reais = (description: string) =>
  z.number().min(0).optional().describe(`${description}, in reais`);

/** Strict, so a CPF, a password or any other field the calculation does not need is refused instead of passed around. */
export const reviewInput = z.strictObject({
  year: z
    .number()
    .int()
    .min(2000)
    .max(2100)
    .describe("Calendar year of the income (the 2026 declaration is 2025)"),
  taxableIncome: z
    .number()
    .min(0)

    .describe("Total taxable income of the year, dependants included, in reais"),
  socialSecurity: reais("Official social security (INSS or RPPS) paid"),
  pgbl: reais("PGBL or other deductible private pension paid. Never VGBL"),
  pgblEligible: z
    .enum(["yes", "no", "unknown"])
    .default("unknown")
    .describe("Pays official social security, or is retired from it"),
  dependants: z.number().int().min(0).max(50).default(0).describe("Number of dependants"),
  education: z
    .array(z.number().min(0))
    .max(50)
    .default([])
    .describe("Education paid, one total per person, in reais"),
  medical: reais("Deductible medical expenses paid"),
  alimony: reais("Court-ordered alimony paid"),
  cashBook: reais("Cash book (livro-caixa) expenses of a self-employed person"),
  donations: reais("Donations to children's or older people's funds made in the year"),
  taxPaid: reais("Tax already withheld or paid (IRRF, carnê-leão, complementary)"),
  modelUsed: z
    .enum(["simplified", "itemized"])
    .optional()
    .describe("Model of the declaration in the document"),
  printedTax: reais("The tax the document shows, before the deduction for donations"),
  payers: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(80),
        statement: reais("Taxable income in the payer's statement"),
        declared: reais("Taxable income in the declaration"),
      }),
    )
    .max(20)
    .default([])
    .describe("Each payer, with what its statement says and what the declaration says"),
  dependantsWithoutIncome: z
    .number()
    .int()
    .min(0)
    .max(50)
    .default(0)
    .describe("Dependants listed with no income at all"),
  medicalWithoutReceipt: reais("Medical expenses for which the person has no receipt"),
  incomeFromPeopleOrAbroad: reais("Income received from individuals or from abroad"),
  carneLeaoPaid: reais("Carnê-leão paid in the year"),
  exemptIncome: reais("Exempt income and income taxed at source"),
  highestMonthlyDividends: reais("Highest dividends received from one company in one month"),
  netWorthStart: z
    .number()
    .optional()
    .describe(
      "Assets minus debts on 31 December of the year before, in reais; negative when debts are larger",
    ),
  netWorthEnd: z
    .number()
    .optional()
    .describe(
      "Assets minus debts on 31 December of the year, in reais; negative when debts are larger",
    ),
});
export type ReviewInput = z.output<typeof reviewInput>;

export type Finding = {
  rule: string;
  severity: "error" | "check" | "opportunity";
  text: string;
  amount?: number;
  deadline?: string;
  source: string;
};
export type Model = "simplified" | "itemized";

const cents = (value = 0) => Math.round(value * 100);
const toReais = (value: number) => value / 100;
const money = (value: number) =>
  `R$ ${toReais(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const share = (value: number, percent: number) => Math.floor((value * percent) / 100);

/** The tax of the annual table on `base`, less the reduction, which looks at the whole taxable income and never goes below zero. */
function taxOn(rules: TaxYear, income: number, base: number) {
  const bracket = rules.brackets.find((b) => base <= b.upTo)!;
  const tax = Math.max(0, Math.round((base * bracket.ratePerMille) / 1000) - bracket.minus);
  const r = rules.reduction;
  if (!r || income > r.endsAt) return tax;
  const reduction =
    income <= r.zeroUpTo ? r.max : r.from - Math.round((income * r.perMillion) / 1_000_000);
  return Math.max(0, tax - Math.max(0, reduction));
}

type Models = Record<Model, { deductions: number; tax: number; afterDonations: number }>;

function models(rules: TaxYear, v: ReviewInput, pgbl = cents(v.pgbl)): Models {
  const income = cents(v.taxableIncome);
  const simplified = Math.min(Math.round(income / 5), rules.simplifiedMax);
  const itemized =
    cents(v.socialSecurity) +
    Math.min(pgbl, share(income, 12)) +
    v.dependants * rules.perDependant +
    v.education.reduce((sum, e) => sum + Math.min(cents(e), rules.educationPerPerson), 0) +
    cents(v.medical) +
    cents(v.alimony) +
    cents(v.cashBook);
  const simplifiedTax = taxOn(rules, income, income - simplified);
  const itemizedTax = taxOn(rules, income, Math.max(0, income - itemized));
  return {
    simplified: { deductions: simplified, tax: simplifiedTax, afterDonations: simplifiedTax },
    itemized: {
      deductions: itemized,
      tax: itemizedTax,
      // Donations count only in the itemized model, up to 6% of the tax.
      afterDonations: itemizedTax - Math.min(cents(v.donations), share(itemizedTax, 6)),
    },
  };
}

const bestOf = (m: Models): Model =>
  m.itemized.afterDonations < m.simplified.afterDonations ? "itemized" : "simplified";

/** Ways to pay less that exist only while the calendar year is open. */
function opportunities(rules: TaxYear, v: ReviewInput, now: Models): Finding[] {
  const out: Finding[] = [];
  const deadline = `${v.year}-12-31`;
  const best = bestOf(now);
  const room = share(cents(v.taxableIncome), 12) - cents(v.pgbl);
  if (room > 0 && v.pgblEligible !== "no") {
    const then = models(rules, v, cents(v.pgbl) + room);
    const saving = now[best].afterDonations - then[bestOf(then)].afterDonations;
    if (saving > 0)
      out.push({
        rule: "pgbl",
        severity: "opportunity",
        amount: toReais(saving),
        deadline,
        source: SOURCES.pgbl,
        text: `Paying ${money(room)} more into a PGBL lowers this year's tax by ${money(saving)}, in the ${bestOf(then)} model. It postpones tax: the whole withdrawal is taxed later, and plan fees count. ${v.pgblEligible === "yes" ? "" : "It needs official social security contributions (or retirement from it): confirm first. "}VGBL does not count.`,
      });
  }
  const donation = share(now.itemized.tax, 6) - cents(v.donations);
  if (best === "itemized" && donation > 0)
    out.push({
      rule: "donation",
      severity: "opportunity",
      amount: toReais(donation),
      deadline,
      source: SOURCES.donation,
      text: `Up to ${money(donation)} of the tax can go to children's or older people's funds instead of the Treasury. It directs tax and does not save money. The person needs the fund's receipt.`,
    });
  return out;
}

/** What usually holds a declaration, or makes it wrong. */
function checks(rules: TaxYear, v: ReviewInput): Finding[] {
  const out: Finding[] = [];
  for (const p of v.payers) {
    if (p.statement === undefined || cents(p.statement) === cents(p.declared)) continue;
    const missing = p.declared === undefined;
    out.push({
      rule: "payer",
      severity: "error",
      amount: toReais(Math.abs(cents(p.statement) - cents(p.declared))),
      source: SOURCES.held,
      text: missing
        ? `${p.name} reported ${money(cents(p.statement))}, and the declaration does not have this payer.`
        : `${p.name} reported ${money(cents(p.statement))}, and the declaration says ${money(cents(p.declared))}.`,
    });
  }
  if (v.dependantsWithoutIncome)
    out.push({
      rule: "dependant-income",
      severity: "check",
      source: SOURCES.held,
      text: `${v.dependantsWithoutIncome} dependant(s) have no income listed. Ask whether they received any (an internship, a pension): all of it must be declared.`,
    });
  if (v.medicalWithoutReceipt)
    out.push({
      rule: "medical-receipt",
      severity: "check",
      amount: v.medicalWithoutReceipt,
      source: SOURCES.held,
      text: "These medical expenses have no receipt. Glasses, medicine and vaccines are not deductible unless they are in a hospital bill.",
    });
  if (v.incomeFromPeopleOrAbroad && !v.carneLeaoPaid)
    out.push({
      rule: "carne-leao",
      severity: "check",
      source: SOURCES.carneLeao,
      text: "There is income from individuals or from abroad and no carnê-leão paid. It is due month by month when the month's income passes the exempt amount.",
    });
  if (v.netWorthStart !== undefined && v.netWorthEnd !== undefined) {
    const growth = cents(v.netWorthEnd) - cents(v.netWorthStart);
    const unexplained = growth - cents(v.taxableIncome) - cents(v.exemptIncome);
    if (unexplained > 0)
      out.push({
        rule: "net-worth",
        severity: "check",
        amount: toReais(unexplained),
        source: SOURCES.questions,
        text: `Net worth grew ${money(growth)}, more than all the income given. Look for missing income, a donation, an inheritance or a debt.`,
      });
  }
  const high = rules.highIncome;
  if (high && cents(v.highestMonthlyDividends) > high.dividendsMonth)
    out.push({
      rule: "dividends",
      severity: "check",
      amount: toReais(Math.round(cents(v.highestMonthlyDividends) / 10)),
      source: SOURCES.dividends,
      text: `Dividends above ${money(high.dividendsMonth)} in a month from one company have 10% withheld on the whole amount. Profits approved by 31 December 2025 can be outside this rule.`,
    });
  if (high && cents(v.taxableIncome) + cents(v.exemptIncome) > high.yearTotal)
    out.push({
      rule: "minimum-tax",
      severity: "check",
      source: SOURCES.dividends,
      text: `Total income passes ${money(high.yearTotal)}, so the minimum tax on high incomes may apply. It is NOT in this calculation: an accountant must calculate it.`,
    });
  return out;
}

const NOT_CHECKED = [
  "capital gains",
  "stock market",
  "rural activity",
  "assets and tax credits abroad",
  "income accumulated from earlier years",
  "minimum tax on high incomes",
];

/** `today` is a date (YYYY-MM-DD) in Brazil. The caller has already checked that the year has rules. */
export function review(v: ReviewInput, today: string) {
  const rules = TAX_YEARS[v.year]!;
  const m = models(rules, v);
  const best = bestOf(m);
  const shown = (name: Model) => ({
    deductions: toReais(m[name].deductions),
    tax: toReais(m[name].tax),
    taxAfterDonations: toReais(m[name].afterDonations),
  });
  const calculation = {
    year: v.year,
    simplified: shown("simplified"),
    itemized: shown("itemized"),
    best,
    source: rules.source,
  };
  // The bot copied these figures out of a document and may have misread one, so nothing is suggested until the tax adds up. One cent is rounding.
  if (v.printedTax !== undefined && v.modelUsed) {
    const calculated = m[v.modelUsed].tax;
    if (Math.abs(calculated - cents(v.printedTax)) > 1)
      return {
        status: "mismatch" as const,
        calculated: toReais(calculated),
        printed: v.printedTax,
        next: "The figures do not add up to the tax in the document. Read the document again and correct the input. If it still differs, tell the user, and give no advice from these figures.",
      };
  }
  const used = v.modelUsed ?? best;
  const findings = checks(rules, v);
  const extra = m[used].afterDonations - m[best].afterDonations;
  if (extra > 0) {
    const late = rules.filingDeadline !== undefined && today > rules.filingDeadline;
    findings.unshift({
      rule: "model",
      severity: late ? "check" : "error",
      amount: toReais(extra),
      deadline: rules.filingDeadline,
      source: SOURCES.questions,
      text: late
        ? `The ${best} model would cost ${money(extra)} less, but the model cannot be changed after the deadline. Use this for the next declaration.`
        : `The ${best} model costs ${money(extra)} less than the ${used} one.`,
    });
  }
  if (today <= `${v.year}-12-31`) findings.push(...opportunities(rules, v, m));
  return {
    status: v.printedTax === undefined ? ("estimate" as const) : ("verified" as const),
    calculation,
    ...(v.taxPaid === undefined
      ? {}
      : {
          // Positive: money back. Negative: tax still to pay.
          refund: toReais(cents(v.taxPaid) - m[used].afterDonations),
        }),
    findings,
    notChecked: NOT_CHECKED,
    filingDeadline: rules.filingDeadline ?? "not published yet",
  };
}
