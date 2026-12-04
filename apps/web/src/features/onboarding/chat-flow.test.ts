import { expect, test } from "bun:test";

import { FRESH_INTERVIEW, type InterviewState } from "../bots/interview-flow";
import {
  askOptions,
  canReopen,
  checkAnswer,
  firstPromptOf,
  MASKED,
  matchChoice,
  neighbour,
  onboardingLines,
  promptsFor,
  questionsFor,
  stepOf,
  type Facts,
} from "./chat-flow";

const admin: Facts = { who: "admin", network: "local", roles: "none", harness: "fixture" };
const member: Facts = { ...admin, who: "member" };
const base = { interview: FRESH_INTERVIEW, hasDraft: false, answers: {} };
const said = (lines: ReturnType<typeof onboardingLines>) => lines.map((l) => l.content).join("\n");

test("each step asks its questions one at a time, and only the ones that apply", () => {
  expect(promptsFor(admin)).toEqual([
    "key",
    "network.mode",
    "account.name",
    "account.email",
    "account.password",
    "identity.name",
    "identity.description",
    "identity.picture",
    "engine.pick",
    "instructions",
    "plugins",
  ]);
  // Opening to the network asks for the address; an engine with its own program is checked and takes a model.
  const more = promptsFor({ ...admin, network: "network", roles: "some", harness: "claude-code" });
  expect(more).toContain("network.url");
  expect(more).toContain("identity.role");
  expect(more.slice(more.indexOf("engine.pick"), more.indexOf("instructions"))).toEqual([
    "engine.pick",
    "engine.setup",
    "engine.model",
  ]);
  expect(promptsFor({ ...admin, harness: "decision" })).toContain("engine.model");
  expect(promptsFor({ ...admin, harness: "decision" })).not.toContain("engine.setup");
});

test("the next question follows the answer just given", () => {
  expect(neighbour("network.mode", { ...admin, network: "network" }, 1)).toBe("network.url");
  expect(neighbour("network.mode", admin, 1)).toBe("account.name");
  expect(neighbour("engine.pick", { ...admin, harness: "claude-code" }, 1)).toBe("engine.setup");
  expect(neighbour("engine.pick", admin, 1)).toBe("instructions");
  expect(neighbour("key", admin, -1)).toBeUndefined();
  expect(neighbour("plugins", admin, 1)).toBeUndefined();
  expect(stepOf("account.email")).toBe("account");
  expect(stepOf("plugins")).toBe("plugins");
  expect(firstPromptOf("engine", admin)).toBe("engine.pick");
});

test("the conversation ends on the question being asked, with the answers to the ones before", () => {
  const lines = onboardingLines({
    ...base,
    facts: { ...admin, network: "network" },
    prompt: "account.email",
    answers: {
      network: { mode: "network", url: "https://zetta.example.invalid" },
      account: { name: "Rita", email: "" },
    },
  });
  expect(lines.map((l) => [l.id, l.speaker])).toEqual([
    ["greeting", "guide"],
    ["key:question", "guide"],
    ["key:answer", "person"],
    ["network.mode:question", "guide"],
    ["network.mode:answer", "person"],
    ["network.url:question", "guide"],
    ["network.url:answer", "person"],
    ["account.name:question", "guide"],
    ["account.name:answer", "person"],
    ["account.email:question", "guide"],
  ]);
  expect(said(lines)).toContain("Open to my network");
  expect(said(lines)).toContain("https://zetta.example.invalid");
  expect(said(lines)).toContain("**Create your account**");
});

test("an invited person is asked only about their own Chief", () => {
  expect(questionsFor("member").map((q) => q.id)).toEqual(["identity", "engine", "instructions"]);
  const lines = onboardingLines({ ...base, facts: member, prompt: "identity.name" });
  expect(lines.map((l) => l.id)).toEqual(["greeting", "identity.name:question"]);
  expect(said(lines)).not.toContain("setup key");
  expect(promptsFor(member)[0]).toBe("identity.name");
  expect(promptsFor(member).at(-1)).toBe("instructions");
});

test("the interview is part of the thread, and a step already left keeps what was said", () => {
  const interview: InterviewState = {
    ...FRESH_INTERVIEW,
    turns: [{ question: "What is it for?", answer: "Release notes" }],
    status: "thinking",
  };
  const asking = onboardingLines({ ...base, facts: member, prompt: "instructions", interview });
  expect(asking.slice(-3).map((l) => [l.speaker, l.content, l.streaming])).toEqual([
    ["chief", "What is it for?", undefined],
    ["person", "Release notes", undefined],
    ["chief", "", "on"],
  ]);
  const after = onboardingLines({ ...base, facts: admin, prompt: "plugins", interview });
  expect(after.some((l) => l.streaming)).toBe(false);
  expect(said(after)).toContain("Release notes");
  expect(after.at(-1)!.id).toBe("plugins:question");
});

test("the answers say which engine and Chief were chosen, and the restart the server asked for", () => {
  const text = said(
    onboardingLines({
      ...base,
      facts: { ...admin, harness: "claude-code" },
      prompt: "instructions",
      answers: {
        account: { name: "Rita", email: "rita@example.invalid" },
        chief: { name: "Zetta", description: "Helps", role: "", harness: "claude-code", model: "" },
        notice: "Restart the Zetta server to apply your network choice.",
      },
    }),
  );
  for (const part of ["Rita", "rita@example.invalid", "Helps", "Claude Code", "Default model"])
    expect(text).toContain(part);
  expect(text).toContain("Which model should Claude Code use?");
  expect(text).toContain("Restart the Zetta server");
});

test("a password is never a line: its answer is always the same mask", () => {
  const lines = onboardingLines({ ...base, facts: admin, prompt: "identity.name" });
  const of = (id: string) => lines.find((l) => l.id === id)?.content;
  expect(of("account.password:answer")).toBe(MASKED);
  expect(of("key:answer")).toBe("The setup key is accepted.");
});

test("what the person typed is shown as typed, not read as Markdown", () => {
  const text = said(
    onboardingLines({
      ...base,
      facts: member,
      prompt: "engine.pick",
      answers: {
        chief: { name: "**Boss**", description: "# loud", role: "", harness: "fixture", model: "" },
      },
    }),
  );
  expect(text).toContain("\\*\\*Boss\\*\\*");
  expect(text).toContain("\\# loud");
});

test("a wrong answer and the guide's reply stay in the conversation, under their question", () => {
  const lines = onboardingLines({
    ...base,
    facts: admin,
    prompt: "account.email",
    tries: {
      key: [{ said: "Where do I find it?", reply: "In the server's environment." }],
      "account.email": [
        { said: "rita", reply: "That is not an e-mail address. Try again." },
        { reply: "The server did not answer." },
      ],
    },
  });
  const ids = lines.map((l) => l.id);
  expect(ids.slice(ids.indexOf("key:question"), ids.indexOf("network.mode:question"))).toEqual([
    "key:question",
    "key:try:0:said",
    "key:try:0:reply",
    "key:answer",
  ]);
  expect(ids.slice(-4)).toEqual([
    "account.email:question",
    "account.email:try:0:said",
    "account.email:try:0:reply",
    "account.email:try:1:reply",
  ]);
});

test("the conversation closes with the last answer and a goodbye", () => {
  const lines = onboardingLines({
    ...base,
    facts: admin,
    prompt: "plugins",
    closing: "on",
    answers: { chief: { name: "Ada", description: "", role: "", harness: "fixture", model: "" } },
  });
  expect(lines.slice(-2).map((l) => [l.id, l.content])).toEqual([
    ["plugins:answer", "Start chatting"],
    ["closing", "All set. Opening your chat with Ada."],
  ]);
});

test("typed answers are checked, and the reply says what to fix", () => {
  expect(checkAnswer("account.email", " rita@example.invalid ")).toEqual({
    ok: "yes",
    value: "rita@example.invalid",
  });
  expect(checkAnswer("account.email", "rita").ok).toBe("no");
  expect(checkAnswer("account.name", "R").ok).toBe("no");
  expect(checkAnswer("account.password", "short").ok).toBe("no");
  // A password is kept as typed, spaces included.
  expect(checkAnswer("account.password", " eight chars ")).toEqual({
    ok: "yes",
    value: " eight chars ",
  });
  expect(checkAnswer("network.url", "http://zetta.example.invalid").ok).toBe("no");
  expect(checkAnswer("network.url", "https://zetta.example.invalid").ok).toBe("yes");
  expect(checkAnswer("identity.name", "   ").ok).toBe("no");
  expect(checkAnswer("identity.description", "").ok).toBe("yes");
});

test("a quick answer can be typed out instead of pressed", () => {
  const labels = ["Only this computer", "Open to my network"];
  expect(matchChoice("only this computer.", labels)).toBe(0);
  expect(matchChoice("Open", labels)).toBe(1);
  expect(matchChoice("network", labels)).toBe(1);
  // Part of both, or of neither: not understood.
  expect(matchChoice("o", labels)).toBe(-1);
  expect(matchChoice("everyone", labels)).toBe(-1);
  expect(matchChoice("  ", labels)).toBe(-1);
});

test("a finished step may be opened again, but not one behind the account once it exists", () => {
  const all = questionsFor("admin");
  expect(canReopen(all, "key", "account")).toBe(true);
  expect(canReopen(all, "account", "account")).toBe(false);
  expect(canReopen(all, "identity", "account")).toBe(false);
  expect(canReopen(all, "identity", "plugins")).toBe(true);
  for (const step of ["key", "network", "account"] as const)
    expect(canReopen(all, step, "plugins")).toBe(false);
  // A step an invited person never has.
  expect(canReopen(questionsFor("member"), "key", "engine")).toBe(false);
});

test("a question with quick answers is the chat's own question card, and the answer repeats the person's words", () => {
  const asked = onboardingLines({
    ...base,
    facts: admin,
    prompt: "network.mode",
    choices: { "network.mode": ["Only this computer", "Open to my network"] },
  });
  const block = asked.at(-1)!.content;
  expect(block).toContain("```zetta:ask");
  expect(JSON.parse(block.slice(block.indexOf("{"), block.lastIndexOf("}") + 1))).toEqual({
    questions: [
      { question: "Who can reach Zetta?", options: ["Only this computer", "Open to my network"] },
    ],
  });

  // Not understood: the card over it took those words as its answer, so the reply asks again with a new card.
  const again = onboardingLines({
    ...base,
    facts: admin,
    prompt: "network.mode",
    choices: { "network.mode": ["Only this computer", "Open to my network"] },
    tries: { "network.mode": [{ said: "everyone", reply: "I did not get that." }] },
  });
  expect(again.at(-1)!.content).toContain("I did not get that.");
  expect(again.at(-1)!.content).toContain("```zetta:ask");

  // Answered: what the person said is the line, word for word, so the card marks that option.
  const after = onboardingLines({
    ...base,
    facts: admin,
    prompt: "account.name",
    said: { "network.mode": "Only this computer" },
  });
  expect(after.find((l) => l.id === "network.mode:answer")!.content).toBe("Only this computer");
  // Read again after a refresh, the quick answers are not known: the question is plain text.
  expect(said(after)).not.toContain("zetta:ask");
});

test("the question card takes a few short answers, each one once", () => {
  expect(askOptions(["a", "a", " b  c ", "", "x".repeat(121), "d", "e", "f", "g", "h"])).toEqual([
    "a",
    "b c",
    "d",
    "e",
    "f",
    "g",
  ]);
});
