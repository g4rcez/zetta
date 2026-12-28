import { z } from "zod";

import {
  PluginError,
  registerPlugin,
  type JsonSchema,
  type PluginContext,
  type PluginDef,
} from "../registry";
import { review, reviewInput } from "./review";
import { SOURCES, TAX_YEARS } from "./rules";

/**
 * Brazilian income tax of individuals, from documents the person attaches. It makes no network call and stores nothing: Receita Federal
 * has no API that gives a person their own declaration, and its terms of use forbid robots on its sites (plans/036-brazilian-income-tax.md).
 * The code calculates; the bot reads the document and explains.
 */
const allowed = (c: PluginContext) => c.config.documents === "allowed";
const years = () => Object.keys(TAX_YEARS).join(", ");

/** The permission is one person's decision about their own data, so a configuration shared by the workspace can never give it. */
function requirePersonal(c: PluginContext) {
  if (c.userId.startsWith("team:"))
    throw new PluginError(
      "PERSONAL_ONLY",
      "Tax documents are personal, so this plugin does not work with a shared configuration.",
      "Activate it for yourself in Studio > Plugins.",
    );
}

const todayInBrazil = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

const def: PluginDef = {
  id: "br-tax",
  name: "Imposto de Renda (Brasil)",
  description:
    "Checks a Brazilian income tax declaration you attach, and shows legal ways to pay less. Not an official service: it never signs in to gov.br and never sends a declaration.",
  icon: "receipt",
  category: "productivity",
  kind: "native",
  auth: "none",
  docsUrl: SOURCES.questions,
  fields: [
    {
      key: "documents",
      label: "Use of my tax documents",
      kind: "select",
      optional: true,
      options: [
        { value: "blocked", label: "Do not use my tax documents" },
        { value: "allowed", label: "Allow bots I choose to use them" },
      ],
      help: "A declaration has your CPF, income, assets, dependants and health expenses. What you attach goes to the model provider of the bot and stays in the conversation. Until you allow it, bots cannot check a declaration.",
    },
  ],
  guide: () => [
    "Activate the plugin and choose the bots.",
    "In the plugin's settings, allow the use of your tax documents. You can block it again at any time.",
    `Sign in to gov.br yourself (silver or gold account) and download the PDF of your declaration: ${SOURCES.copy}`,
    "Attach the PDF in your own chat with the bot. Never give a bot your gov.br password.",
  ],
  builtin: true,
  gate: {
    available: async (_botId, _userId, turn) => turn === "chat",
    refusal: {
      safe: "Tax documents are checked only in your own chat with the bot.",
      fix: "Open a chat with this bot and ask there.",
    },
    prompt: async () =>
      "Call rules first. If it says documents are blocked, ask the user to allow it in the plugin's settings BEFORE they attach or type tax data. Copy figures exactly and never guess one: ask. Give only amounts that review returned, with their source, and say what was not checked. If review says mismatch, give no advice. Never ask for a CPF or a gov.br password, never open e-CAC or any Receita Federal service with a browser or computer (its terms forbid robots): give the user the link. Never save tax figures to memory. Suggest an accountant before the user acts.",
  },
  tools: [
    {
      name: "rules",
      description:
        "Whether the user allowed the use of tax documents, and the official limits of a calendar year (amounts in cents), with sources.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: { year: { type: "integer", description: `Calendar year: ${years()}` } },
        required: ["year"],
        additionalProperties: false,
      },
      async handler(c, args) {
        requirePersonal(c);
        return {
          documents: allowed(c) ? "allowed" : "blocked",
          today: todayInBrazil(),
          year: args.year,
          rules: rulesOf(args.year),
          sources: SOURCES,
        };
      },
    },
    {
      name: "review",
      description:
        "Calculates the income tax in both models, checks it against the tax printed in the document, and returns errors, points to check and savings. For a year that has ended, printedTax and modelUsed are required.",
      effect: "read",
      inputSchema: z.toJSONSchema(reviewInput, { io: "input" }) as JsonSchema,
      async handler(c, args) {
        requirePersonal(c);
        if (!allowed(c))
          throw new PluginError(
            "NEEDS_CONSENT",
            "You have not allowed bots to use your tax documents.",
            'Open Studio > Plugins > Imposto de Renda (Brasil) and set "Use of my tax documents" to allow.',
          );
        const parsed = reviewInput.safeParse(args);
        if (!parsed.success)
          throw new PluginError(
            "INVALID_ARGS",
            // Names only: a refused value can be personal data.
            `Check these fields: ${[...new Set(parsed.error.issues.map((i) => i.path.join(".") || "unknown field"))].join(", ")}. Amounts are plain numbers in reais (1234.56).`,
          );
        const v = parsed.data;
        rulesOf(v.year);
        const today = todayInBrazil();
        if (
          (v.printedTax === undefined) !== (v.modelUsed === undefined) ||
          (today > `${v.year}-12-31` && v.printedTax === undefined)
        )
          throw new PluginError(
            "INVALID_ARGS",
            "printedTax and modelUsed go together, and a year that has ended needs both, to prove that the figures were read correctly.",
          );
        return review(v, today);
      },
    },
  ],
};

function rulesOf(year: unknown) {
  const rules = typeof year === "number" ? TAX_YEARS[year] : undefined;
  if (!rules)
    throw new PluginError(
      "UNKNOWN_YEAR",
      `There are no tax rules here for that year. Known calendar years: ${years()}.`,
      "Do not use the rules of another year.",
    );
  return rules;
}

export const brTaxPlugin = registerPlugin(def);
