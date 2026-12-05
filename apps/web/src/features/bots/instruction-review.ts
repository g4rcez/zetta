import { t } from "@/i18n";

/** One quality check on a bot's personality + instructions. `fix` tells the author what to add when the check fails. */
export type InstructionCheck = { id: string; label: string; ok: boolean; why: string; fix: string };

/** Answers to the onboarding's guided questions; `composeInstructions` turns them into an instructions draft. */
export type Brief = { job: string; steps: string; output: string; never: string; ask: string };
export const EMPTY_BRIEF: Brief = { job: "", steps: "", output: "", never: "", ask: "" };

const VAGUE =
  /\b(be helpful|do your best|as needed|be nice|be smart|good job|whatever works|and so on|etc\.?)(?=\W|$)/i;

/**
 * Heuristic review of what a bot is told to do. It never blocks creation: it only shows what is already good and what would make the
 * bot more predictable. Kept deterministic (no model call) so it runs on every keystroke. It reads English wording, so the example
 * phrases in the fixes stay in English in every language. Call it while rendering: its texts are in the language shown.
 */
export function reviewInstructions(personality: string, instructions: string): InstructionCheck[] {
  const all = `${personality}\n${instructions}`;
  const len = instructions.trim().length;
  const vague = all.match(VAGUE)?.[0];
  return [
    {
      id: "role",
      label: t("bots:checks.role.label"),
      ok:
        /\byou are\b|\byour (job|role)\b|\bact as\b/i.test(all) || personality.trim().length >= 40,
      why: t("bots:checks.role.why"),
      fix: t("bots:checks.role.fix"),
    },
    {
      id: "length",
      label: t(len > 6000 ? "bots:checks.length.focused" : "bots:checks.length.specific"),
      ok: len >= 120 && len <= 6000,
      why: t("bots:checks.length.why"),
      fix: t(len > 6000 ? "bots:checks.length.trim" : "bots:checks.length.describe"),
    },
    {
      id: "steps",
      label: t("bots:checks.steps.label"),
      ok:
        /^\s*(\d+[.)]|[-*•])\s/m.test(instructions) ||
        /\b(first|then|next|start by|before|after|finally|step)\b/i.test(instructions),
      why: t("bots:checks.steps.why"),
      fix: t("bots:checks.steps.fix"),
    },
    {
      id: "output",
      label: t("bots:checks.output.label"),
      ok: /\b(format|table|list|bullet|summary|summari[sz]e|markdown|code block|fenced|reply with|respond with|return|end with|one line|paragraph)/i.test(
        instructions,
      ),
      why: t("bots:checks.output.why"),
      fix: t("bots:checks.output.fix"),
    },
    {
      id: "boundaries",
      label: t("bots:checks.boundaries.label"),
      ok: /\b(never|don't|do not|avoid|must not|only|without)\b/i.test(all),
      why: t("bots:checks.boundaries.why"),
      fix: t("bots:checks.boundaries.fix"),
    },
    {
      id: "ask",
      label: t("bots:checks.ask.label"),
      ok: /\b(ask|clarify|confirm|unsure|unclear|under-specified|missing|not sure)\b/i.test(all),
      why: t("bots:checks.ask.why"),
      fix: t("bots:checks.ask.fix"),
    },
    {
      id: "vague",
      label: t("bots:checks.vague.label"),
      ok: !vague,
      why: t("bots:checks.vague.why"),
      fix: vague ? t("bots:checks.vague.fix", { phrase: vague.trim() }) : "",
    },
  ];
}

/** Score in [0, 100] for the progress meter. */
export const reviewScore = (checks: InstructionCheck[]) =>
  checks.length ? Math.round((checks.filter((c) => c.ok).length / checks.length) * 100) : 0;

/** The concrete actions the bot will take, as read back from the instructions: one per list item or sentence. */
export function extractActions(instructions: string): string[] {
  return instructions
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z])/)
    .map((s) => s.replace(/^\s*(\d+[.)]|[-*•])\s*/, "").trim())
    .filter((s) => s.length >= 8)
    .slice(0, 12);
}

// Not translated: the headings below are part of the bot's instructions, which the model reads and the review above looks for.
/** Builds an instructions draft from the guided questions; empty answers are skipped. */
export function composeInstructions(b: Brief): string {
  const lines = [
    b.job.trim() && `Your job: ${b.job.trim().replace(/\.?$/, ".")}`,
    b.steps.trim() &&
      `How to work:\n${b.steps
        .trim()
        .split(/\n+/)
        .map((s, i) => `${i + 1}. ${s.replace(/^\s*(\d+[.)]|[-*•])\s*/, "").trim()}`)
        .join("\n")}`,
    b.output.trim() && `How to answer: ${b.output.trim().replace(/\.?$/, ".")}`,
    b.never.trim() && `Never: ${b.never.trim().replace(/\.?$/, ".")}`,
    b.ask.trim() && `Ask before acting when: ${b.ask.trim().replace(/\.?$/, ".")}`,
  ].filter(Boolean);
  return lines.join("\n\n");
}
