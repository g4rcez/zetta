import { describe, expect, test } from "bun:test";

import { toolPath } from "./tool-path";

const env = { SHELL: "/bin/zsh", HOME: "/srv/test-person", PATH: "/usr/bin:/bin" };

describe("the PATH the local server is given", () => {
  test("starts with the login shell's, then the app's own, then the usual folders, each once", async () => {
    const path = await toolPath(
      env,
      async () => "a message from a startup file\n__ZETTA_PATH__/custom/bin:/usr/bin",
      "darwin",
    );
    const folders = path.split(":");
    expect(folders.slice(0, 3)).toEqual(["/custom/bin", "/usr/bin", "/bin"]);
    expect(folders).toContain("/srv/test-person/.local/bin");
    expect(folders).toContain("/opt/homebrew/bin");
    expect(new Set(folders).size).toBe(folders.length);
  });

  test("still has the usual folders when the shell does not answer", async () => {
    const path = await toolPath(env, async () => undefined, "linux");
    expect(path.split(":").slice(0, 2)).toEqual(["/usr/bin", "/bin"]);
    expect(path).toContain("/usr/local/bin");
  });

  test("keeps no relative folder, which would look in whatever folder a bot works in", async () => {
    const path = await toolPath(env, async () => "__ZETTA_PATH__.:bin:/ok", "darwin");
    expect(path.split(":")[0]).toBe("/ok");
    expect(path.split(":")).not.toContain(".");
  });

  test("leaves Windows as it is", async () => {
    expect(await toolPath({ PATH: "C:\\Windows" }, async () => "ignored", "win32")).toBe(
      "C:\\Windows",
    );
  });

  test("really asks a shell", async () => {
    const path = await toolPath({ SHELL: "/bin/sh", PATH: "/usr/bin:/bin" });
    expect(path).toContain("/usr/bin");
  });
});
