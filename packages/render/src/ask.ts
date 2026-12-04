/**
 * The ```zetta:ask block: a bot's question to the person. The web chat draws it as a card, text channels get `askToText`, and the
 * answer is always an ordinary message of the person.
 */
export type AskMode = "single" | "multiple";
export type AskQuestion = {
  question: string;
  header?: string | undefined;
  /** Empty: the person answers in their own words only. */
  options: string[];
  mode: AskMode;
};
export type AskSpec = { questions: AskQuestion[] };

export const ASK_LIMITS = { questions: 4, options: 6, question: 300, header: 12, option: 120 };

const text = (v: unknown, max: number) => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return s && s.length <= max ? s : undefined;
};

function parseQuestion(v: unknown): AskQuestion | undefined {
  if (!v || typeof v !== "object") return undefined;
  const q = v as Record<string, unknown>;
  const question = text(q.question, ASK_LIMITS.question);
  const raw = q.options ?? [];
  const mode = q.mode ?? "single";
  if (!question || (mode !== "single" && mode !== "multiple")) return undefined;
  if (!Array.isArray(raw) || raw.length > ASK_LIMITS.options) return undefined;
  const options = raw.map((o) => text(o, ASK_LIMITS.option));
  if (options.includes(undefined) || new Set(options).size !== options.length) return undefined;
  const header = typeof q.header === "string" ? q.header.trim().slice(0, ASK_LIMITS.header) : "";
  return { question, options: options as string[], mode, ...(header && { header }) };
}

/** Reads the body of a ```zetta:ask block. Anything unexpected is undefined. */
export function parseAsk(body: string): AskSpec | undefined {
  try {
    const list = (JSON.parse(body) as { questions?: unknown } | null)?.questions;
    if (!Array.isArray(list) || !list.length || list.length > ASK_LIMITS.questions)
      return undefined;
    const questions = list.map(parseQuestion);
    return questions.includes(undefined) ? undefined : { questions: questions as AskQuestion[] };
  } catch {
    return undefined;
  }
}

const ASK_BLOCK = /```zetta:ask\s*\n([\s\S]*?)```/g;

const questionText = ({ question, options }: AskQuestion) =>
  [question, ...options.map((o, i) => `${i + 1}. ${o}`)].join("\n");

/** Each ask block as plain numbered text, for channels that cannot draw a card. A block that does not parse is dropped. */
export function askToText(content: string): string {
  if (!content.includes("zetta:ask")) return content;
  return content.replace(ASK_BLOCK, (_, body: string) => {
    const spec = parseAsk(body);
    if (!spec) return "";
    const hint = spec.questions.some((q) => q.options.length)
      ? "(Reply with your choice or in your own words.)"
      : "";
    return [...spec.questions.map(questionText), hint].filter(Boolean).join("\n\n");
  });
}

const label = (q: AskQuestion) => q.header ?? q.question;

/**
 * The message the card sends. `answers` holds what was picked or typed per question. One question sends the answer alone; several
 * name each one, in paragraphs so the lines stay apart in a Markdown message.
 */
export function answerText(spec: AskSpec, answers: readonly (readonly string[])[]): string {
  const values = spec.questions.map((_, i) => (answers[i] ?? []).join(", "));
  if (spec.questions.length === 1) return values[0]!;
  return spec.questions.map((q, i) => `${label(q)}: ${values[i]}`).join("\n\n");
}

/** The options of question `index` that `answer` (a later message) names, to mark them on an answered card. */
export function pickedOptions(spec: AskSpec, index: number, answer: string): Set<string> {
  const q = spec.questions[index]!;
  let value: string | undefined = answer.trim();
  if (spec.questions.length > 1) {
    const prefix = `${label(q)}: `;
    value = answer
      .split("\n")
      .find((line) => line.startsWith(prefix))
      ?.slice(prefix.length)
      .trim();
  }
  // Whole entries between ", " separators, so an option that itself holds a comma still matches.
  const entries = `, ${value ?? ""}, `;
  return new Set(q.options.filter((o) => entries.includes(`, ${o}, `)));
}
