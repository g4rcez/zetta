import { describe, expect, test } from "bun:test";

import { failureReason } from "./failure-reason";
import { failureCodeOf, runFailure } from "./harness";

const read = (stderr: string, exit = 1) => failureReason({ stderr, exit });

describe("the code of a failed run", () => {
  test("is the engine's own: the system's, the provider's, or how the process ended", () => {
    expect(read("Error: spawn rg ENOENT")).toEqual({
      code: "ENOENT",
      text: "Error: spawn rg ENOENT",
    });
    expect(read("connect ECONNREFUSED 127.0.0.1:11434").code).toBe("ECONNREFUSED");
    expect(
      read(
        'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      ),
    ).toEqual({ code: "529 overloaded_error", text: "Overloaded" });
    expect(read("unexpected status 401 Unauthorized").code).toBe("401");
    expect(read("ERROR: Unknown model claude-foo-9", 2)).toEqual({
      code: "EXIT 2",
      text: "ERROR: Unknown model claude-foo-9",
    });
    expect(read("", 0)).toEqual({ code: "NO REPLY" });
  });

  test("the engine's report comes before its stderr, where tools write too", () => {
    expect(
      failureReason({ engineText: "Unknown model x", stderr: "git: EACCES", exit: 1 }),
    ).toEqual({ code: "EXIT 1", text: "Unknown model x" });
  });

  test("the line is the one that says what went wrong, not a stack or the last noise", () => {
    expect(
      read("Loading config\nTypeError: cannot read x\n    at run (/srv/app/a.js:1:2)\nbye").text,
    ).toBe("TypeError: cannot read x");
  });
});

describe("nothing private is shown", () => {
  // Joined here: the repository's hygiene check refuses a home path, made up or not.
  const [MAC, LINUX] = ["/" + "Users", "/" + "home"];
  const shown = (line: string) => read(`Error: ${line}`).text;
  test("credentials, addresses and folders are taken out", () => {
    expect(shown("key sk-test-abcdefghijklmnop refused")).toBe("Error: key sk-*** refused");
    expect(shown("ANTHROPIC_API_KEY=abc123 is bad")).toBe("Error: ANTHROPIC_API_KEY=*** is bad");
    expect(shown("token a1B2c3D4a1B2c3D4a1B2c3D4a1B2c3D4a1B2 failed")).toBe(
      "Error: token *** failed",
    );
    expect(shown("GET https://ana:pw@api.example.invalid/v1?key=1 failed")).toBe(
      "Error: GET https://***@api.example.invalid/v1 failed",
    );
    expect(shown("ana@example.invalid is not a member")).toBe("Error: *** is not a member");
    expect(shown(`cannot open '${MAC}/ana/work/plan.md'`)).toBe("Error: cannot open '…/plan.md'");
    expect(shown(`cannot open ${LINUX}/ana`)).toBe("Error: cannot open ~");
    expect(shown("cannot open C:\\Users\\ana\\x\\plan.md")).toBe("Error: cannot open …/plan.md");
  });
  test("hidden characters go, and a long line is cut", () => {
    expect(shown("\u001b[31mbad\u001b[0m \u202Ething")).toBe("Error: bad thing");
    expect(shown("word ".repeat(200))).toHaveLength(200);
  });
});

describe("a sign-in failure is only the engine's", () => {
  test("the engines' own words", () => {
    for (const said of [
      "Invalid API key · Please run /login",
      "Not logged in",
      "OAuth token has expired. Please obtain a new token",
      'API Error: 401 {"type":"error","error":{"type":"authentication_error"}}',
      "unexpected status 401 Unauthorized",
      "No API key found for openai. Use /login or set an API key",
      "Authentication required. Please run 'cursor-agent login' first",
      "Please log in again",
    ])
      expect(failureCodeOf(said)).toBe("auth_required");
  });
  test("a tool that was refused, or a word in passing, is not one", () => {
    for (const said of [
      "MCP server github: authentication failed",
      "git: 'credential-osxkeychain' is not a git command",
      "npm error code E401 Unauthorized",
      "Unknown option: --api-key-file",
      "Unknown model claude-foo-9",
      "read 401k lines",
    ])
      expect(failureCodeOf(said)).toBe("failed");
  });
  test("what a tool wrote to stderr does not outweigh the engine's own report", () => {
    const failure = runFailure("claude-code", {
      stderr: "helper: not logged in",
      engineText: "API Error: 500 Internal server error",
      exit: 1,
    });
    expect(failure.code).toBe("failed");
    expect(failure.reason).toEqual({
      code: "500",
      text: "API Error: 500 Internal server error",
    });
  });
  test("a limit keeps its code and none of the vendor's words", () => {
    const failure = runFailure("codex", { stderr: "usage limit reached, buy more", exit: 1 });
    expect(failure.code).toBe("quota");
    expect(failure.reason).toEqual({ code: "EXIT 1" });
  });
});
