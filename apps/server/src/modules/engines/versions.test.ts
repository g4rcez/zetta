import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";

import { ENGINE_VERSIONS } from "@zetta/core/engine-install";

const root = join(import.meta.dir, "../../../../..");

test("the versions Zetta downloads are the ones the images are built with", () => {
  for (const dockerfile of ["apps/server/Dockerfile", "docker/harness/Dockerfile"]) {
    const text = readFileSync(join(root, dockerfile), "utf8");
    const pinned = (name: string) => new RegExp(`^ARG ${name}=(\\S+)$`, "m").exec(text)?.[1];
    expect(pinned("CLAUDE_CODE_VERSION")).toBe(ENGINE_VERSIONS["claude-code"]);
    expect(pinned("CODEX_VERSION")).toBe(ENGINE_VERSIONS.codex);
    expect(pinned("PI_VERSION")).toBe(ENGINE_VERSIONS.pi);
  }
});
