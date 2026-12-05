import { expect, test } from "bun:test";

// The `/` list of a bot with more than one page of skills, in a fake DOM and its own process.
test("/ asks the server to search the skills of a bot that has more than one page", async () => {
  const run = Bun.spawn(
    ["bun", "--no-env-file", "run", `${import.meta.dir}/composer-pickers.script.tsx`],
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
  expect(out.first).toEqual(["first page", "memory first page"]);
  expect(out.searched).toEqual(["zebra", "memory zebra"]);
  expect(out.asked).toEqual(["", "zebra"]);
  // The memory has more than one page too: the server searches it.
  expect(out.memoryAsked).toEqual(["", "zebra"]);
}, 30_000);
