/**
 * The yearly numbers of the Brazilian income tax of individuals (IRPF), one entry per calendar year, copied from the official pages in
 * `source`. All amounts are integer cents. A year without an entry is refused: another year's table is never used in its place.
 */
export type TaxYear = {
  /** Annual table: up to `upTo`, tax = base * rate / 1000 - minus. */
  brackets: { upTo: number; ratePerMille: number; minus: number }[];
  /** Reduction of Law 15,270/2025, by taxable income (not by base). Absent before 2026. */
  reduction?: { zeroUpTo: number; max: number; endsAt: number; from: number; perMillion: number };
  simplifiedMax: number;
  perDependant: number;
  educationPerPerson: number;
  /** The last day to send the declaration on time, or to change its model. Absent until it is published. */
  filingDeadline?: string;
  /** Law 15,270/2025: withholding on dividends and the minimum tax. Absent before 2026. */
  highIncome?: { dividendsMonth: number; yearTotal: number };
  source: string;
};

const PAGES = "https://www.gov.br/receitafederal/pt-br";
export const SOURCES = {
  pgbl: `${PAGES}/acesso-a-informacao/perguntas-frequentes/imposto-de-renda/dirpf/deducoes/despesa-de-previdencia-privada`,
  donation: `${PAGES}/centrais-de-conteudo/publicacoes/passo-a-passo/destinacao-de-imposto-de-renda.pdf`,
  held: `${PAGES}/acesso-a-informacao/perguntas-frequentes/imposto-de-renda/dirpf/malha/quais-os-principais-motivos-de`,
  questions: `${PAGES}/centrais-de-conteudo/publicacoes/perguntas-e-respostas/dirpf`,
  carneLeao: "https://www.gov.br/pt-br/servicos/apurar-carne-leao",
  dividends: `${PAGES}/centrais-de-conteudo/publicacoes/perguntas-e-respostas/dirf/manual_padrao_rfb_per_tributacao_cotin_v-19-12-2025.pdf`,
  copy: "https://www.gov.br/pt-br/servicos/obter-copia-de-declaracao-enviada-a-receita-federal",
} as const;

export const TAX_YEARS: Readonly<Record<number, TaxYear>> = {
  2025: {
    brackets: [
      { upTo: 2_846_720, ratePerMille: 0, minus: 0 },
      { upTo: 3_391_980, ratePerMille: 75, minus: 213_504 },
      { upTo: 4_501_260, ratePerMille: 150, minus: 467_903 },
      { upTo: 5_597_616, ratePerMille: 225, minus: 805_497 },
      { upTo: Infinity, ratePerMille: 275, minus: 1_085_378 },
    ],
    simplifiedMax: 1_675_434,
    perDependant: 227_508,
    educationPerPerson: 356_150,
    filingDeadline: "2026-05-29",
    source: `${PAGES}/assuntos/meu-imposto-de-renda/tabelas/2025`,
  },
  2026: {
    brackets: [
      { upTo: 2_914_560, ratePerMille: 0, minus: 0 },
      { upTo: 3_391_980, ratePerMille: 75, minus: 218_592 },
      { upTo: 4_501_260, ratePerMille: 150, minus: 472_991 },
      { upTo: 5_597_616, ratePerMille: 225, minus: 810_585 },
      { upTo: Infinity, ratePerMille: 275, minus: 1_090_466 },
    ],
    reduction: {
      zeroUpTo: 6_000_000,
      max: 269_415,
      endsAt: 8_820_000,
      from: 842_973,
      perMillion: 95_575,
    },
    simplifiedMax: 1_764_000,
    perDependant: 227_508,
    educationPerPerson: 356_150,
    highIncome: { dividendsMonth: 5_000_000, yearTotal: 60_000_000 },
    source: `${PAGES}/assuntos/meu-imposto-de-renda/tabelas/2026`,
  },
};
