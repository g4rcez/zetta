// Onboarding as a conversation, apart from how it is drawn: which steps there are, which prompts each step asks, what has been said so
// far, and which finished step may be opened again. The lines are built from the state, so a refresh or a step back shows the same
// conversation. No model is connected while this runs, so every line of the guide is fixed text. A secret is never part of a line.
import { ACCOUNT_ENGINE_LABELS, isAccountEngine } from "@zetta/core/engine-accounts";

import { interviewLines, type InterviewState } from "../bots/interview-flow";
import { PRE_ACCOUNT_STEPS, type OnboardingStep } from "./steps";

export type Question = {
  id: OnboardingStep;
  /** The step's short name, in the checklist. */
  title: string;
  question: string;
  lede: string;
};

export const QUESTIONS: readonly Question[] = [
  {
    id: "key",
    title: "Server key",
    question: "Prove this is your server",
    lede: "Paste the setup key the server was started with. Only the person who runs the server has it.",
  },
  {
    id: "network",
    title: "Network",
    question: "Who can reach Zetta?",
    lede: "Start private. You can open Zetta to your network now, or later in the server settings.",
  },
  {
    id: "account",
    title: "Your account",
    question: "Create your account",
    lede: "You become the administrator of this installation.",
  },
  {
    id: "identity",
    title: "Chief",
    question: "Meet your Chief",
    lede: "Your Chief is your personal chief of staff.",
  },
  {
    id: "engine",
    title: "Engine",
    question: "What runs your Chief?",
    lede: "The engine reads the instructions, calls tools and writes the answers.",
  },
  {
    id: "instructions",
    title: "Personality",
    question: "How should your Chief behave?",
    lede: "Personality is who it is. Instructions are what it does and how. Answer a few questions and I'll draft them.",
  },
  {
    id: "plugins",
    title: "Plugins",
    question: "Connect your tools (optional)",
    lede: "Plugins let your Chief search, read files, use calendars and more. Add them now, or later in Studio.",
  },
];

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

const OTHER_ENGINES: Record<string, string> = {
  fixture: "Offline test",
  decision: "Decision model",
};
export const engineName = (harness: string) =>
  isAccountEngine(harness) ? ACCOUNT_ENGINE_LABELS[harness] : (OTHER_ENGINES[harness] ?? harness);

/** What the person typed, shown as they typed it: a line is drawn as Markdown. */
const plain = (value: string) => value.replace(/[\\`*_[\]<>#]/g, "\\$&");

/** Shown in place of a secret the person sent. Always the same length. */
export const MASKED = "••••••••";

/** Where the setup key is found, in the key's card and as the guide's answer to a question about it. */
export const KEY_HELP_TEXT =
  "It is the value of ZETTA_SETUP_KEY in the server's environment (or ZETTA_CONNECTION_KEY when no setup key is set). Don't have one? Run bun run setup on the server to create it, set it, and restart the server.";
export const KEY_HELP = `Paste it in the card above, so it stays hidden. ${KEY_HELP_TEXT}`;

const ASK_MAX = { options: 6, option: 120 };
/** The quick answers of a question, as the question card takes them: a few, short, each one once. */
export const askOptions = (labels: readonly string[]) =>
  [...new Set(labels.map((label) => label.replace(/\s+/g, " ").trim()).filter(Boolean))]
    .filter((label) => label.length <= ASK_MAX.option)
    .slice(0, ASK_MAX.options);

/** A question with quick answers, as the same block a bot writes to ask the person (```zetta:ask): the chat draws it as a card. */
export const askBlock = (question: string, options: readonly string[]) =>
  `\`\`\`zetta:ask\n${JSON.stringify({ questions: [{ question, options: askOptions(options) }] })}\n\`\`\``;

const titleOf = (step: OnboardingStep) => QUESTIONS.find((q) => q.id === step)!;
const opening = (step: OnboardingStep, rest: string) => {
  const q = titleOf(step);
  return `**${q.question}**\n\n${q.lede}${rest ? ` ${rest}` : ""}`;
};

/** What the guide says before the question card of a prompt, and the question on the card. */
function choiceOf(prompt: PromptId, answers: Answers): { text: string; question: string } {
  const chief = plain(answers.chief?.name.trim() || "your Chief");
  const engine = answers.chief ? engineName(answers.chief.harness) : "the engine";
  switch (prompt) {
    case "network.mode":
      return { text: titleOf("network").lede, question: titleOf("network").question };
    case "identity.name":
      return { text: opening("identity", ""), question: "What should it be called?" };
    case "identity.description":
      return {
        text: "One sentence is enough.",
        question: `What should ${chief} help you with?`,
      };
    case "identity.role":
      return { text: "", question: `Which role does ${chief} hold in your company?` };
    case "engine.pick":
      return { text: titleOf("engine").lede, question: titleOf("engine").question };
    case "engine.model":
      return { text: "", question: `Which model should ${engine} use?` };
    case "plugins":
      return { text: opening("plugins", ""), question: "What now?" };
    default:
      return { text: "", question: "" };
  }
}

/**
 * What the guide says to ask a prompt. The first prompt of a step opens the step. A prompt with quick answers (`options`) ends with
 * the question card.
 */
export function askOf(prompt: PromptId, answers: Answers, options?: readonly string[]): string {
  const chief = plain(answers.chief?.name.trim() || "your Chief");
  const engine = answers.chief ? engineName(answers.chief.harness) : "The engine";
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
      return "Which https address will people use? For example `https://zetta.example.com`. The server needs a restart to open up.";
    case "account.name":
      return opening("account", "What is your name?");
    case "account.email":
      return "What is your e-mail address? You sign in with it.";
    case "account.password":
      return "Choose a password of at least 8 characters. It goes in the card below, so it stays hidden.";
    case "identity.picture":
      return `Pick a picture for ${chief}.`;
    case "engine.setup":
      return `${engine} runs on this server with its own sign-in. Check that it is installed and signed in.`;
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
      return "The setup key is accepted.";
    case "network.mode":
      if (!network) return "Chosen.";
      return network.mode === "network" ? "Open to my network" : "Only this computer";
    case "network.url":
      return network?.url || "Done.";
    case "account.name":
      return account?.name ? plain(account.name) : "My account is ready.";
    case "account.email":
      return account?.email || "Done.";
    case "account.password":
      return MASKED;
    case "identity.name":
      return chief?.name ? plain(chief.name) : "Done.";
    case "identity.description":
      return chief?.description ? plain(chief.description) : "Skip";
    case "identity.role":
      return chief?.role ? plain(chief.role) : "Skip";
    case "identity.picture":
      return "This picture.";
    case "engine.pick":
      return chief ? engineName(chief.harness) : "Done.";
    case "engine.setup":
      return "It is ready.";
    case "engine.model":
      return chief?.model || "Default model";
    case "instructions":
      return who === "member" ? "Save and start chatting" : "Save my Chief";
    case "plugins":
      return "Start chatting";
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
      if (!/^https:\/\/[^\s/]+/.test(value))
        return no(
          "That is not an https address. Enter the address people will use, for example `https://zetta.example.com`.",
        );
      break;
    case "account.name":
      if (value.length < 2) return no("A name needs at least 2 characters. What is your name?");
      break;
    case "account.email":
      if (!EMAIL.test(value)) return no("That is not an e-mail address. Try again.");
      break;
    case "account.password":
      if (value.length < 8) return no("A password needs at least 8 characters. Choose another.");
      break;
    case "identity.name":
      if (!value) return no("Your Chief needs a name.");
      if (value.length > 80) return no("That name is too long. Keep it under 80 characters.");
      break;
    case "identity.description":
      if (value.length > 2048) return no("That is too long. One or two sentences are enough.");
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

const GREETING = {
  admin: "Hi, I'm Zetta. I'll set up this server with you, one question at a time.",
  member: "Hi, I'm Zetta. Let's set up your own Chief.",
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
  const lines: ChatLine[] = [{ id: "greeting", speaker: "guide", content: GREETING[who] }];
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
      content: `All set. Opening your chat with ${plain(answers.chief?.name.trim() || "your Chief")}.`,
    });
  return lines;
}
