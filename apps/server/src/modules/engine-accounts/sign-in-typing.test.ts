// What a sign-in types into a CLI that draws its own screen, seen from the CLI's side.
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startCommand } from "./sign-in";

// A stand-in for such a CLI: it reads keys one chunk at a time and says what each chunk held.
const CLI = `
process.stdin.setRawMode(true);
process.stdin.on("data", (chunk) => {
  const text = chunk.toString();
  process.stdout.write("CHUNK " + JSON.stringify(text) + "\\n");
  if (text.endsWith("\\r")) process.exit(0);
});
process.stdout.write("READY\\n");
`;

describe.skipIf(process.platform === "win32")("typing a code into a sign-in", () => {
  test("the code arrives first and its Return by itself, so the CLI does not take them as one paste", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zetta-typing-"));
    const script = join(dir, "cli.mjs");
    await writeFile(script, CLI);
    let screen = "";
    const code = `${"A".repeat(60)}#${"b".repeat(43)}`;
    const child = startCommand([process.execPath, script], {
      env: { PATH: process.env.PATH ?? "" },
      terminal: true,
      onText: (text) => void (screen += text),
    });
    try {
      for (let i = 0; i < 100 && !screen.includes("READY"); i++) await Bun.sleep(50);
      child.write(code);
      await child.exited;
      const chunks = [...screen.matchAll(/CHUNK (".*?")\r?\n/g)].map(
        (m) => JSON.parse(m[1]!) as string,
      );
      expect(chunks).toEqual([code, "\r"]);
    } finally {
      child.kill();
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
