import { expect, test } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { updateServer } from "./server";

test("an update on a machine that bootstrap did not prepare fails with the reason in words, and runs no step", async () => {
  const said: string[] = [];
  const steps: string[] = [];
  const result = await updateServer({
    say: (line) => said.push(line),
    environmentFile: join(tmpdir(), "zetta-no-such-environment.json"),
    onStep: (event) => steps.push(event.name),
  });
  expect(result.outcome).toBe("failed");
  expect(result.reason?.code).toBe("UNKNOWN");
  expect(result.reason?.text).toContain("not a server that bootstrap prepared");
  expect(said.join("\n")).toContain("error:");
  expect(steps).toEqual([]);
});
