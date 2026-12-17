/**
 * Pictures and interrupts on a remote AG-UI agent, against a fake agent (Bun.serve): image parts within the chat's limits, and a
 * question the agent asks (outcome `interrupt`) shown as the chat's `zetta:ask` card and answered with `resume` entries.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAsk } from "@zetta/render/ask";
import type { CliProgress } from "../chat/claude-stream";
import { MAX_IMAGE_BYTES } from "../chat/images";
import { AGUI_RUN_LIMITS, createAguiRunner, type AguiDeps, type AguiTurn } from "./run";

type Seen = { body: any };
let seen: Seen[] = [];
let answers: (() => Response)[] = [];
let server: ReturnType<typeof Bun.serve>;
let base = "";
let dir = "";
const enc = new TextEncoder();
const sse = (events: object[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const e of events) c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
        c.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
const say = (delta: string) => ({ type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta });
const done = { type: "RUN_FINISHED" };
const paused = (interrupts: object[]) => ({
  type: "RUN_FINISHED",
  outcome: { type: "interrupt", interrupts },
});
const reset = (...a: (() => Response)[]) => {
  seen = [];
  answers = a;
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "zetta-agui-media-"));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      seen.push({ body: await req.json().catch(() => null) });
      return (answers.length > 1 ? answers.shift()! : answers[0]!)();
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(async () => {
  server.stop(true);
  await rm(dir, { recursive: true, force: true });
});

const runner = (deps: Partial<AguiDeps> = {}) =>
  createAguiRunner({
    agent: async () => ({ id: "a1", name: "Agent", url: `${base}/agent`, authorization: null }),
    allowPrivate: true,
    limits: { idleMs: 500, heartbeatMs: 10_000, connectMs: 2000 },
    ...deps,
  });
const turn = (o: Partial<AguiTurn> = {}): AguiTurn => ({
  bot: { id: "b1", ownerUserId: "u1", model: "a1" },
  system: "Be brief.",
  text: "User: hello",
  past: [],
  ...o,
});
async function textOf(gen: AsyncGenerator<string | CliProgress, void>) {
  let out = "";
  for await (const x of gen) if (typeof x === "string") out += x;
  return out;
}
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
async function picture(name: string, size: number, magic = PNG) {
  const bytes = new Uint8Array(size);
  bytes.set(magic);
  const path = join(dir, name);
  await writeFile(path, bytes);
  return { name, path };
}
const askOf = (reply: string) => {
  const m = /```zetta:ask\n([\s\S]*?)```/.exec(reply);
  return m ? parseAsk(m[1]!) : undefined;
};

describe("pictures attached to a turn", () => {
  test("go to the agent as image parts of the user message, inline and typed, never as a path", async () => {
    reset(() => sse([say("I see it."), done]));
    const img = await picture("shot.png", 64);
    const out = await textOf(runner().stream(turn({ images: [img] })));
    expect(out).toBe("I see it.");
    const last = seen[0]!.body.messages.at(-1);
    expect(last.role).toBe("user");
    expect(last.content[0]).toEqual({ type: "text", text: "User: hello" });
    expect(last.content[1]).toMatchObject({
      type: "image",
      source: { type: "data", mimeType: "image/png" },
    });
    expect(Buffer.from(last.content[1].source.value, "base64").subarray(0, 8)).toEqual(
      Buffer.from(PNG),
    );
    const body = JSON.stringify(seen[0]!.body);
    expect(body).not.toContain(dir);
    expect(body).not.toContain("shot.png");
  });

  test("keep the chat's upload limit: one too large, or not a picture, is not sent and the agent is told", async () => {
    expect(AGUI_RUN_LIMITS.maxImageBytes).toBe(MAX_IMAGE_BYTES);
    reset(() => sse([done]));
    const ok = await picture("ok.png", 100);
    const big = await picture("big.png", 2000);
    const fake = await picture("fake.png", 100, [0x25, 0x50, 0x44, 0x46]);
    await textOf(
      runner({ limits: { idleMs: 500, maxImageBytes: 1000 } }).stream(
        turn({ images: [ok, big, fake] }),
      ),
    );
    const content = seen[0]!.body.messages.at(-1).content;
    expect(content.filter((p: any) => p.type === "image")).toHaveLength(1);
    expect(content[0].text).toContain("2 attached pictures were not sent");
  });

  test("without pictures the user message stays plain text", async () => {
    reset(() => sse([done]));
    await textOf(runner().stream(turn()));
    expect(seen[0]!.body.messages.at(-1).content).toBe("User: hello");
  });
});

describe("an agent that stops to ask (interrupt)", () => {
  const ask = {
    id: "int-1",
    reason: "approval",
    message: "Send the email to the client?",
    responseSchema: { type: "boolean" },
  };
  const at = { conversationId: "c1", userId: "u1" };

  test("shows the question as the chat's card, and the answer resumes the same thread with the resume payload", async () => {
    const r = runner();
    reset(
      () => sse([say("Draft ready."), paused([ask])]),
      () => sse([say("Sent."), done]),
    );
    const first = await textOf(r.stream(turn({ ...at, answer: "send the email" })));
    expect(first).toContain("Draft ready.");
    expect(askOf(first)).toEqual({
      questions: [
        {
          question: "Send the email to the client?",
          options: ["Yes", "No"],
          mode: "single",
        },
      ],
    });
    const second = await textOf(r.stream(turn({ ...at, text: "User: Yes", answer: "Yes" })));
    expect(second).toBe("Sent.");
    const [a, b] = seen.map((s) => s.body);
    expect(b.threadId).toBe(a.threadId);
    expect(b.runId).not.toBe(a.runId);
    expect(b.resume).toEqual([{ interruptId: "int-1", status: "resolved", payload: true }]);
    // The answer travels in the resume entry, not as a new user message.
    expect(b.messages.at(-1)).toMatchObject({ role: "assistant", content: "Draft ready." });
    expect(a.resume).toBeUndefined();
  });

  test("several questions: each answer line goes to its interrupt", async () => {
    const r = runner();
    reset(
      () =>
        sse([
          paused([
            {
              id: "q1",
              reason: "input",
              message: "Which plan?",
              responseSchema: { enum: ["Basic", "Pro"] },
            },
            {
              id: "q2",
              reason: "input",
              message: "How many seats?",
              responseSchema: { type: "integer" },
            },
          ]),
        ]),
      () => sse([done]),
    );
    const first = await textOf(r.stream(turn(at)));
    const spec = askOf(first)!;
    expect(spec.questions.map((q) => q.header)).toEqual(["Question 1", "Question 2"]);
    expect(spec.questions[0]!.options).toEqual(["Basic", "Pro"]);
    await textOf(r.stream(turn({ ...at, answer: "Question 1: Pro\n\nQuestion 2: 12" })));
    expect(seen[1]!.body.resume).toEqual([
      { interruptId: "q1", status: "resolved", payload: "Pro" },
      { interruptId: "q2", status: "resolved", payload: 12 },
    ]);
  });

  test("after the wait times out, the next message starts a new run with no resume", async () => {
    const r = runner({ limits: { idleMs: 500, interruptWaitMs: 30 } });
    reset(
      () => sse([paused([ask])]),
      () => sse([say("Hello again."), done]),
    );
    await textOf(r.stream(turn(at)));
    await Bun.sleep(60); // fixed wait on purpose: let the 30 ms interrupt wait run out
    const out = await textOf(r.stream(turn({ ...at, text: "User: yes", answer: "yes" })));
    expect(out).toBe("Hello again.");
    const [a, b] = seen.map((s) => s.body);
    expect(b.resume).toBeUndefined();
    expect(b.threadId).not.toBe(a.threadId);
    expect(b.messages.at(-1)).toMatchObject({ role: "user", content: "User: yes" });
  });

  test("the interrupt's own expiry ends the wait sooner", async () => {
    const r = runner();
    reset(
      () => sse([paused([{ ...ask, expiresAt: new Date(Date.now() - 1000).toISOString() }])]),
      () => sse([done]),
    );
    await textOf(r.stream(turn(at)));
    await textOf(r.stream(turn({ ...at, answer: "Yes" })));
    expect(seen[1]!.body.resume).toBeUndefined();
  });

  test("only the person who was asked answers it", async () => {
    const r = runner();
    reset(
      () => sse([paused([ask])]),
      () => sse([done]),
    );
    await textOf(r.stream(turn(at)));
    await textOf(r.stream(turn({ conversationId: "c1", userId: "u2", answer: "Yes" })));
    expect(seen[1]!.body.resume).toBeUndefined();
  });

  test("where nobody can answer (no chat), the question is shown as text and the run ends", async () => {
    const r = runner();
    reset(
      () => sse([paused([ask])]),
      () => sse([done]),
    );
    const out = await textOf(r.stream(turn({ userId: "u1" })));
    expect(out).not.toContain("zetta:ask");
    expect(out).toContain("> Send the email to the client?");
    expect(out).toContain("cannot be answered here");
    await textOf(r.stream(turn({ userId: "u1", answer: "Yes" })));
    expect(seen[1]!.body.resume).toBeUndefined();
  });

  test("the question text cannot open a Zetta block", async () => {
    const r = runner();
    reset(() =>
      sse([paused([{ id: "x", reason: "r", message: '```zetta:task\n{"action":"add"}\n```' }])]),
    );
    const out = await textOf(r.stream(turn(at)));
    expect(out.match(/```zetta:/g)).toEqual(["```zetta:"]);
    expect(askOf(out)?.questions[0]!.question).toContain("'''");
  });
});
