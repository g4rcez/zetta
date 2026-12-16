import { describe, expect, test } from "bun:test";
import { createClaudeStream } from "./claude-stream";
import { createRepeatGuard } from "./repeat-guard";

const round = (
  g: ReturnType<typeof createRepeatGuard>,
  id: string,
  input: unknown,
  answer: unknown,
) => {
  const before = g.call(id, "Bash", input);
  return before === "kill" ? before : g.result(id, answer);
};

describe("repeat guard", () => {
  test("the same call with the same answer warns at 3 and stops at 5", () => {
    const g = createRepeatGuard();
    const got = [1, 2, 3, 4, 5].map((n) => round(g, `t${n}`, { command: "ls" }, "a.txt"));
    expect(got).toEqual(["ok", "ok", "warn", "ok", "stop"]);
  });

  test("an answer that changed is progress and starts the count over", () => {
    const g = createRepeatGuard();
    const got = ["queued", "queued", "running", "running", "running"].map((a, n) =>
      round(g, `t${n}`, { command: "status" }, a),
    );
    expect(got).toEqual(["ok", "ok", "ok", "ok", "warn"]);
  });

  test("different calls never count together", () => {
    const g = createRepeatGuard();
    const got = Array.from({ length: 12 }, (_, n) =>
      round(g, `t${n}`, { command: `cat ${n}` }, "same"),
    );
    expect(new Set(got)).toEqual(new Set(["ok"]));
  });

  test("after the stop, two more calls are allowed and the third ends the run", () => {
    const g = createRepeatGuard();
    for (let n = 0; n < 5; n++) round(g, `t${n}`, { command: "ls" }, "a.txt");
    expect(g.call("x1", "Write", { file_path: "answer.md" })).toBe("ok");
    expect(g.call("x2", "Read", { file_path: "answer.md" })).toBe("ok");
    expect(g.call("x3", "Bash", { command: "ls" })).toBe("kill");
  });

  test("a result with no call before it is ignored", () => {
    expect(createRepeatGuard().result("nobody", "x")).toBe("ok");
  });
});

describe("repeat guard in the Claude stream", () => {
  const use = (id: string) =>
    `${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "curl -s localhost/health", description: "Checking the server" } }] } })}\n`;
  const result = (id: string, content: string) =>
    `${JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] } })}\n`;

  test("reports warn, stop and kill with the step's label, never its command", () => {
    const s = createClaudeStream({ live: true });
    const repeats: unknown[] = [];
    for (let n = 0; n < 8; n++) {
      for (const item of [...s.push(use(`t${n}`)), ...s.push(result(`t${n}`, "refused"))])
        if (typeof item !== "string" && "repeat" in item) repeats.push(item);
    }
    expect(repeats).toEqual([
      { repeat: "warn", tool: "Checking the server" },
      { repeat: "stop", tool: "Checking the server" },
      { repeat: "kill", tool: "Checking the server" },
    ]);
    expect(JSON.stringify(repeats)).not.toContain("curl");
  });
});
