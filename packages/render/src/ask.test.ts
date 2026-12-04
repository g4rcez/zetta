import { describe, expect, test } from "bun:test";

import { answerText, askToText, parseAsk, pickedOptions } from "./ask";
import { uiToText } from "./chat-text";

const body = (questions: unknown) => JSON.stringify({ questions });
const fence = (questions: unknown) => `\`\`\`zetta:ask\n${body(questions)}\n\`\`\``;
const day = { question: "Which day?", header: "Day", options: ["Tuesday", "Thursday"] };
const scope = { question: "Which parts?", options: ["API, v2", "Web"], mode: "multiple" };

describe("parseAsk", () => {
  test("reads questions, with single mode and no options by default", () => {
    expect(parseAsk(body([day, { question: "Anything else?" }]))).toEqual({
      questions: [
        { ...day, mode: "single" },
        { question: "Anything else?", options: [], mode: "single" },
      ],
    });
  });
  test("cuts a long header", () => {
    const spec = parseAsk(body([{ question: "Q?", header: "A very long header" }]));
    expect(spec?.questions[0]?.header).toBe("A very long ");
  });
  test("rejects what it cannot draw", () => {
    const bad = [
      "not json",
      "null",
      body([]),
      body([day, day, day, day, day]),
      body([{ options: ["a"] }]),
      body([{ question: "Q?", mode: "many" }]),
      body([{ question: "Q?", options: "a" }]),
      body([{ question: "Q?", options: ["a", "a"] }]),
      body([{ question: "Q?", options: ["a", ""] }]),
      body([{ question: "Q?", options: ["1", "2", "3", "4", "5", "6", "7"] }]),
      body([{ question: "x".repeat(301) }]),
    ];
    for (const raw of bad) expect(parseAsk(raw)).toBeUndefined();
  });
});

describe("askToText", () => {
  test("numbers the options and keeps the text around the block", () => {
    expect(askToText(`Before.\n\n${fence([day])}\n\nAfter.`)).toBe(
      "Before.\n\nWhich day?\n1. Tuesday\n2. Thursday\n\n(Reply with your choice or in your own words.)\n\nAfter.",
    );
  });
  test("an open question has no hint, and a bad block is dropped", () => {
    expect(askToText(fence([{ question: "Why?" }]))).toBe("Why?");
    expect(askToText("Hi.\n```zetta:ask\nnope\n```")).toBe("Hi.\n");
  });
  test("is part of the text every text channel gets", () => {
    expect(uiToText(fence([day]))).toContain("1. Tuesday");
    expect(uiToText(fence([day]))).not.toContain("zetta:ask");
  });
});

describe("the answer", () => {
  const one = parseAsk(body([day]))!;
  const two = parseAsk(body([day, scope]))!;
  test("one question sends the answer alone, several name each question", () => {
    expect(answerText(one, [["Thursday"]])).toBe("Thursday");
    expect(answerText(two, [["Thursday"], ["API, v2", "Web"]])).toBe(
      "Day: Thursday\n\nWhich parts?: API, v2, Web",
    );
  });
  test("marks the options a later message names", () => {
    expect([...pickedOptions(one, 0, "Thursday")]).toEqual(["Thursday"]);
    expect([...pickedOptions(one, 0, "Not sure yet")]).toEqual([]);
    const reply = answerText(two, [["Tuesday"], ["API, v2"]]);
    expect([...pickedOptions(two, 0, reply)]).toEqual(["Tuesday"]);
    expect([...pickedOptions(two, 1, reply)]).toEqual(["API, v2"]);
  });
});
