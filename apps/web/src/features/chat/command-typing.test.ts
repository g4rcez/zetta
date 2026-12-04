import { expect, test } from "bun:test";

// Typing `/` in the chat's text box: the commands, the hint, and Enter, in a fake DOM and its own process.
test("/ offers the commands, shows what each takes, and Enter runs a finished one", async () => {
  const run = Bun.spawn(
    ["bun", "--no-env-file", "run", `${import.meta.dir}/command-typing.script.tsx`],
    { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ]);
  await run.exited;
  const line = stdout.split("\n").find((l) => l.startsWith("RESULT "));
  expect(line, stderr.slice(0, 600)).toBeDefined();
  const out = JSON.parse(line!.slice(7));
  expect(out.offered).toEqual(["Add a task of yours", "List open tasks"]);
  expect(out.fallback).toBe(true);
  expect(out.picked).toBe("/task ");
  expect(out.creating).toEqual([
    "Create a bot",
    "Open a room with bots. Nobody starts until you post",
  ]);
  expect(out.hint).toContain("/remind <when> <what>");
  // `/tasks` runs on the server; `/stop` goes as the web's own, although a skill is also called "stop".
  expect(out.skillListed).toBeGreaterThan(1);
  expect(out.sent).toEqual([{ text: "/tasks", command: "tasks" }, { text: "/stop" }]);
  expect(out.midSentence).toEqual([]);
  expect(out.roomHint).toContain("/task @Bot <title>");
  // A goal needs one bot's chat.
  expect(out.roomOffers).toEqual([]);
}, 30_000);
