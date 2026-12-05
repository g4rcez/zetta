// Onboarding as a conversation, apart from how it is drawn: which steps there are, which prompts each step asks, what has been said so
// far, and which finished step may be opened again. The lines are built from the state, so a refresh or a step back shows the same
// conversation. No model is connected while this runs, so every line of the guide is fixed text. A secret is never part of a line.
import { ACCOUNT_ENGINE_LABELS, isAccountEngine } from "@zetta/core/engine-accounts";

import { t } from "@/i18n";
import { interviewLines, type InterviewState } from "../bots/interview-flow";
import { ONBOARDING_STEPS, PRE_ACCOUNT_STEPS, type OnboardingStep } from "./steps";

/** A step of the checklist. Its title, question and lede are `onboarding:step.<id>.*`, read when they are shown. */
export type Question = { id: OnboardingStep };

export const QUESTIONS: readonly Question[] = ONBOARDING_STEPS.map((id) => ({ id }));

/** A person who joined an existing installation sets up only their own Chief and engine: the server-wide steps belong to the admin. */
const MEMBER_STEPS: readonly OnboardingStep[] = ["identity", "engine", "instructions"];

export const questionsFor = (who: "admin" | "member") =>
  who === "member" ? QUESTIONS.filter((q) => MEMBER_STEPS.includes(q.id)) : QUESTIONS;

export const isMemberStep = (step: OnboardingStep) => MEMBER_STEPS.includes(step);

/**
 * Whether a step may be opened again: only one before the current step, and never one before the account once the account exists (the
 * setup key is spent and the account is there).
 */
export function canReopen(
  questions: readonly Question[],
  step: OnboardingStep,
  current: OnboardingStep,
): boolean {
  const index = (id: OnboardingStep) => questions.findIndex((q) => q.id === id);
  if (index(step) < 0 || index(step) >= index(current)) return false;
  return PRE_ACCOUNT_STEPS.includes(current) || !PRE_ACCOUNT_STEPS.includes(step);
}

/** One thing the guide asks. A step asks one or more of them, in this order. */
export const PROMPT_IDS = [
  "key",
  "network.mode",
  "network.url",
  "account.name",
  "account.email",
  "account.password",
  "identity.name",
  "identity.description",
  "identity.role",
  "identity.picture",
  "engine.pick",
  "engine.setup",
  "engine.model",
  "instructions",
  "plugins",
] as const;
export type PromptId = (typeof PROMPT_IDS)[number];
export const isPromptId = (value: unknown): value is PromptId =>
  typeof value === "string" && (PROMPT_IDS as readonly string[]).includes(value);

/**
 * How a prompt is answered. `text`: a message in the chat's text box. `choice`: the question card in the guide's message, or the
 * same words typed. `secret`: a card with a masked field; what is typed never becomes a line. `card`: a card under the question
 * (a picture, a sign-in), with its own button. `interview`: the Chief asks, in the same text box.
 */
export type PromptField = "text" | "choice" | "secret" | "card" | "interview";

const FIELDS: Record<PromptId, PromptField> = {
  key: "secret",
  "network.mode": "choice",
  "network.url": "text",
  "account.name": "text",
  "account.email": "text",
  "account.password": "secret",
  "identity.name": "choice",
  "identity.description": "choice",
  "identity.role": "choice",
  "identity.picture": "card",
  "engine.pick": "choice",
  "engine.setup": "card",
  "engine.model": "choice",
  instructions: "interview",
  plugins: "choice",
};

export const fieldOf = (prompt: PromptId) => FIELDS[prompt];
export const stepOf = (prompt: PromptId) =>
  (prompt.includes(".") ? prompt.slice(0, prompt.indexOf(".")) : prompt) as OnboardingStep;

/** What decides which prompts are asked. */
export type Facts = {
  who: "admin" | "member";
  network: "local" | "network";
  /** The company chart has role titles to pick from. */
  roles: "some" | "none";
  harness: string;
};

function applies(prompt: PromptId, facts: Facts): boolean {
  if (facts.who === "member" && !MEMBER_STEPS.includes(stepOf(prompt))) return false;
  if (prompt === "network.url") return facts.network === "network";
  if (prompt === "identity.role") return facts.roles === "some";
  // An engine with its own program and sign-in is checked before it is used; the built-in ones need nothing.
  if (prompt === "engine.setup") return isAccountEngine(facts.harness);
  if (prompt === "engine.model") return facts.harness !== "fixture";
  return true;
}

/** The prompts this person is asked, in order. */
export const promptsFor = (facts: Facts): PromptId[] =>
  PROMPT_IDS.filter((prompt) => applies(prompt, facts));

export const firstPromptOf = (step: OnboardingStep, facts: Facts): PromptId =>
  promptsFor(facts).find((prompt) => stepOf(prompt) === step) ?? promptsFor(facts)[0]!;

/** The prompt after (`1`) or before (`-1`) this one, when there is one. */
export function neighbour(prompt: PromptId, facts: Facts, by: 1 | -1): PromptId | undefined {
  const all = promptsFor(facts);
  const at = all.indexOf(prompt);
  return at < 0 ? undefined : all[at + by];
}

/** What the person has answered, as far as this page knows it. After a refresh the earlier answers may be missing. */
export type Answers = {
  network?: { mode: "local" | "network"; url: string } | undefined;
  account?: { name: string; email: string } | undefined;
  chief?:
    | { name: string; description: string; role: string; harness: string; model: string }
    | undefined;
  /** Something the server asked for after a step, such as a restart. */
  notice?: string | undefined;
};

export const engineName = (harness: string) =>
  isAccountEngine(harness)
    ? ACCOUNT_ENGINE_LABELS[harness]
    : harness === "fixture" || harness === "decision"
      ? t(`onboarding:engine.${harness}`)
      : harness;

/** What the person typed, shown as they typed it: a line is drawn as Markdown. */
const plain = (value: string) => value.replace(/[\\`*_[\]<>#]/g, "\\$&");

/** Shown in place of a secret the person sent. Always the same length. */
export const MASKED = "••••••••";

/** Where the setup key is found, in the key's card and as the guide's answer to a question about it. */
export const keyHelpText = () => t("onboarding:key.help");
export const keyHelp = () => t("onboarding:key.paste", { help: keyHelpText() });

const ASK_MAX = { options: 6, option: 120 };
/** The quick answers of a question, as the question card takes them: a few, short, each one once. */
export const askOptions = (labels: readonly string[]) =>
  [...new Set(labels.map((label) => label.replace(/\s+/g, " ").trim()).filter(Boolean))]
    .filter((label) => label.length <= ASK_MAX.option)
    .slice(0, ASK_MAX.options);

/** A question with quick answers, as the same block a bot writes to ask the person (```zetta:ask): the chat draws it as a card. */
export const askBlock = (question: string, options: readonly string[]) =>
  `\`\`\`zetta:ask\n${JSON.stringify({ questions: [{ question, options: askOptions(options) }] })}\n\`\`\``;

const questionOf = (step: OnboardingStep) => t(`onboarding:step.${step}.question`);
const ledeOf = (step: OnboardingStep) => t(`onboarding:step.${step}.lede`);
const opening = (step: OnboardingStep, rest: string) =>
  `**${questionOf(step)}**\n\n${ledeOf(step)}${rest ? ` ${rest}` : ""}`;
const chiefName = (answers: Answers) =>
  plain(answers.chief?.name.trim() || t("onboarding:ask.yourChief"));

/** What the guide says before the question card of a prompt, and the question on the card. */
function choiceOf(prompt: PromptId, answers: Answers): { text: string; question: string } {
  const chief = chiefName(answers);
  const engine = answers.chief ? engineName(answers.chief.harness) : t("onboarding:ask.theEngine");
  switch (prompt) {
    case "network.mode":
      return { text: ledeOf("network"), question: questionOf("network") };
    case "identity.name":
      return { text: opening("identity", ""), question: t("onboarding:ask.chiefName") };
    case "identity.description":
      return {
        text: t("onboarding:ask.oneSentence"),
        question: t("onboarding:ask.chiefPurpose", { chief }),
      };
    case "identity.role":
      return { text: "", question: t("onboarding:ask.chiefRole", { chief }) };
    case "engine.pick":
      return { text: ledeOf("engine"), question: questionOf("engine") };
    case "engine.model":
      return { text: "", question: t("onboarding:ask.engineModel", { engine }) };
    case "plugins":
      return { text: opening("plugins", ""), question: t("onboarding:ask.whatNow") };
    default:
      return { text: "", question: "" };
  }
}

/**
 * What the guide says to ask a prompt. The first prompt of a step opens the step. A prompt with quick answers (`options`) ends with
 * the question card.
 */
export function askOf(prompt: PromptId, answers: Answers, options?: readonly string[]): string {
  const chief = chiefName(answers);
  const engine = answers.chief
    ? engineName(answers.chief.harness)
    : t("onboarding:ask.theEngineFirst");
  if (fieldOf(prompt) === "choice") {
    const { text, question } = choiceOf(prompt, answers);
    // Without its quick answers (they are not known yet, or this is history read again) the question is plain text.
    return options?.length
      ? [text, askBlock(question, options)].filter(Boolean).join("\n\n")
      : [text, question].filter(Boolean).join("\n\n");
  }
  switch (prompt) {
    case "key":
      return opening("key", "");
    case "network.url":
      return t("onboarding:ask.networkUrl");
    case "account.name":
      return opening("account", t("onboarding:ask.accountName"));
    case "account.email":
      return t("onboarding:ask.accountEmail");
    case "account.password":
      return t("onboarding:ask.accountPassword");
    case "identity.picture":
      return t("onboarding:ask.picture", { chief });
    case "engine.setup":
      return t("onboarding:ask.engineSetup", { engine });
    case "instructions":
      return opening("instructions", "");
    default:
      return "";
  }
}

/** The person's answer to a finished prompt, as they would have said it. */
export function answerOf(prompt: PromptId, answers: Answers, who: "admin" | "member"): string {
  const { network, account, chief } = answers;
  switch (prompt) {
    case "key":
      return t("onboarding:answer.keyAccepted");
    case "network.mode":
      if (!network) return t("onboarding:answer.chosen");
      return t(
        network.mode === "network" ? "onboarding:choice.network" : "onboarding:choice.localOnly",
      );
    case "network.url":
      return network?.url || t("onboarding:answer.done");
    case "account.name":
      return account?.name ? plain(account.name) : t("onboarding:answer.accountReady");
    case "account.email":
      return account?.email || t("onboarding:answer.done");
    case "account.password":
      return MASKED;
    case "identity.name":
      return chief?.name ? plain(chief.name) : t("onboarding:answer.done");
    case "identity.description":
      return chief?.description ? plain(chief.description) : t("onboarding:choice.skip");
    case "identity.role":
      return chief?.role ? plain(chief.role) : t("onboarding:choice.skip");
    case "identity.picture":
      return t("onboarding:answer.thisPicture");
    case "engine.pick":
      return chief ? engineName(chief.harness) : t("onboarding:answer.done");
    case "engine.setup":
      return t("onboarding:answer.ready");
    case "engine.model":
      return chief?.model || t("onboarding:choice.defaultModel");
    case "instructions":
      return t(who === "member" ? "onboarding:choice.saveAndStart" : "onboarding:choice.saveChief");
    case "plugins":
      return t("onboarding:choice.startChatting");
  }
}

/** Which of the quick answers a typed text means: the one it equals, or the only one it starts or is part of. `-1` for none. */
export function matchChoice(text: string, labels: readonly string[]): number {
  const norm = (value: string) =>
    value
      .toLowerCase()
      .replace(/[".!?…]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const said = norm(text);
  if (!said) return -1;
  const all = labels.map(norm);
  const exact = all.indexOf(said);
  if (exact >= 0) return exact;
  for (const test of [
    (label: string) => label.startsWith(said),
    (label: string) => label.includes(said),
  ]) {
    const found = all.flatMap((label, i) => (test(label) ? [i] : []));
    if (found.length === 1) return found[0]!;
  }
  return -1;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A typed answer, checked: the value to keep, or what the guide says back. */
export function checkAnswer(
  prompt: PromptId,
  text: string,
): { ok: "yes"; value: string } | { ok: "no"; reply: string } {
  const value = prompt === "account.password" ? text : text.trim();
  const no = (reply: string) => ({ ok: "no" as const, reply });
  switch (prompt) {
    case "network.url":
      if (!/^https:\/\/[^\s/]+/.test(value)) return no(t("onboarding:reply.notHttps"));
      break;
    case "account.name":
      if (value.length < 2) return no(t("onboarding:reply.shortName"));
      break;
    case "account.email":
      if (!EMAIL.test(value)) return no(t("onboarding:reply.notEmail"));
      break;
    case "account.password":
      if (value.length < 8) return no(t("onboarding:reply.shortPassword"));
      break;
    case "identity.name":
      if (!value) return no(t("onboarding:reply.chiefNeedsName"));
      if (value.length > 80) return no(t("onboarding:reply.chiefNameLong"));
      break;
    case "identity.description":
      if (value.length > 2048) return no(t("onboarding:reply.descriptionLong"));
      break;
    default:
  }
  return { ok: "yes", value };
}

/** Something said about a prompt before its answer: a wrong answer and the guide's reply, a question for help, or a failure. */
export type Try = {
  /** What the person said; absent when only the guide speaks (a failure on the server). */
  said?: string | undefined;
  reply: string;
};

export type ChatLine = {
  /** Stable for the same line, so its time does not change when the page draws again. */
  id: string;
  /** `guide` asks the questions; `chief` interviews during the personality step; `person` is the one setting up. */
  speaker: "guide" | "chief" | "person";
  content: string;
  /** The Chief is still writing. */
  streaming?: "on";
};

/** The conversation up to `prompt`, which is the last thing the guide asked. With `closing`, the last prompt is answered too. */
export function onboardingLines(input: {
  facts: Facts;
  prompt: PromptId;
  answers: Answers;
  interview: InterviewState;
  /** The Chief already has instructions written. */
  hasDraft: boolean;
  tries?: Partial<Record<PromptId, readonly Try[]>> | undefined;
  /** The quick answers of the questions that have them, as they are now. */
  choices?: Partial<Record<PromptId, readonly string[]>> | undefined;
  /** What the person said to answer each question, word for word. Absent after a refresh: the answer is then told from the state. */
  said?: Partial<Record<PromptId, string>> | undefined;
  closing?: "on" | undefined;
}): ChatLine[] {
  const { facts, prompt, answers, interview, hasDraft, tries, choices, said, closing } = input;
  const { who } = facts;
  const prompts = promptsFor(facts);
  const current = Math.max(prompts.indexOf(prompt), 0);
  const lines: ChatLine[] = [
    { id: "greeting", speaker: "guide", content: t(`onboarding:greeting.${who}`) },
  ];
  prompts.slice(0, current + 1).forEach((p, i) => {
    const answered = i < current || closing === "on";
    lines.push({
      id: `${p}:question`,
      speaker: "guide",
      content: askOf(p, answers, choices?.[p]),
    });
    if (p === "instructions")
      interviewLines(interview, hasDraft).forEach((line, n) =>
        // A step already left shows what was said, not a reply that is still being written.
        answered && line.streaming
          ? undefined
          : lines.push({
              id: `interview:${n}`,
              speaker: line.role === "user" ? "person" : "chief",
              content: line.content,
              ...(line.streaming ? { streaming: "on" as const } : {}),
            }),
      );
    const attempts = tries?.[p] ?? [];
    attempts.forEach((t, n) => {
      if (t.said) lines.push({ id: `${p}:try:${n}:said`, speaker: "person", content: t.said });
      // The card over it took the wrong answer as its own, so the question still open is asked again with a new card.
      const again =
        n === attempts.length - 1 &&
        attempts.some((attempt) => attempt.said) &&
        fieldOf(p) === "choice" &&
        choices?.[p]?.length
          ? `\n\n${askBlock(choiceOf(p, answers).question, choices[p])}`
          : "";
      lines.push({ id: `${p}:try:${n}:reply`, speaker: "guide", content: `${t.reply}${again}` });
    });
    if (!answered) return;
    lines.push({
      id: `${p}:answer`,
      speaker: "person",
      content: said?.[p] ?? answerOf(p, answers, who),
    });
    if (p === "account.password" && answers.notice)
      lines.push({ id: "account:notice", speaker: "guide", content: answers.notice });
  });
  if (closing === "on")
    lines.push({
      id: "closing",
      speaker: "guide",
      content: t("onboarding:closing", { chief: chiefName(answers) }),
    });
  return lines;
}
