import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import production from "../../environments/production";
import { UpdateRefused } from "../core/errors";
import type { Remote } from "../core/ssh";
import { findWorkspace, resolveVersions } from "../core/workspace";
import * as commands from "./commands";
import { parseEnvironment } from "./environment";
import { planUpdate, type UpdatePreview } from "./preview";

const SAME = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba9876543210fedcba98";
const running = (date: string | undefined, source: commands.Running["source"] = "github") =>
  ({
    id: `20260101T000000Z-${SAME.slice(0, 12)}`,
    commit: SAME.slice(0, 12),
    date,
    source,
    ref: undefined,
  }) satisfies commands.Running;

type Row = {
  name: string;
  running: commands.Running | undefined;
  remote: { commit: string; date: string | undefined };
  action: UpdatePreview["action"];
  code: UpdatePreview["code"];
};

const OLD = "2026-01-01T00:00:00Z";
const NEW = "2026-02-01T00:00:00Z";

const ROWS: Row[] = [
  {
    name: "nothing is deployed yet",
    running: undefined,
    remote: { commit: OTHER, date: NEW },
    action: "install",
    code: null,
  },
  {
    name: "the newest commit is the running one, known by its first characters",
    running: running(NEW),
    remote: { commit: SAME, date: NEW },
    action: "none",
    code: "UP_TO_DATE",
  },
  {
    name: "the same commit with no date for the remote",
    running: running(NEW),
    remote: { commit: SAME, date: undefined },
    action: "none",
    code: "UP_TO_DATE",
  },
  {
    name: "the remote commit is older",
    running: running(NEW),
    remote: { commit: OTHER, date: OLD },
    action: "refuse",
    code: "NEVER_BACK",
  },
  {
    name: "the remote commit is newer",
    running: running(OLD),
    remote: { commit: OTHER, date: NEW },
    action: "install",
    code: null,
  },
  {
    name: "the remote date is unknown",
    running: running(NEW),
    remote: { commit: OTHER, date: undefined },
    action: "install",
    code: null,
  },
  {
    name: "the running date is unknown",
    running: running(undefined),
    remote: { commit: OTHER, date: OLD },
    action: "install",
    code: null,
  },
  {
    name: "a date that is not a date counts as unknown",
    running: running(NEW),
    remote: { commit: OTHER, date: "yesterday-ish" },
    action: "install",
    code: null,
  },
  {
    name: "the running date is not a date either",
    running: running("not a date"),
    remote: { commit: OTHER, date: OLD },
    action: "install",
    code: null,
  },
];

describe("planUpdate", () => {
  test.each(ROWS)("$name", (row) => {
    const plan = planUpdate(row.running, row.remote);
    expect(plan.action).toBe(row.action);
    expect(plan.code).toBe(row.code);
    expect(plan.remote.commit).toBe(row.remote.commit);
  });

  test("it reports what it compared: the running release with its source, and only dates that are dates", () => {
    expect(planUpdate(running(NEW, "clone"), { commit: OTHER, date: "yesterday-ish" })).toEqual({
      action: "install",
      code: null,
      running: { commit: SAME.slice(0, 12), date: NEW, source: "clone" },
      remote: { commit: OTHER, date: null },
    });
    expect(planUpdate(undefined, { commit: OTHER, date: NEW })).toEqual({
      action: "install",
      code: null,
      running: null,
      remote: { commit: OTHER, date: NEW },
    });
    expect(
      planUpdate(running("not a date"), { commit: OTHER, date: OLD }).running?.date,
    ).toBeNull();
  });
});

describe("update() decides as planUpdate does", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  /** A repository whose main has an old commit and a newer one. */
  function repository() {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "zetta-preview-test-")));
    folders.push(folder);
    const git = (date: string, ...args: string[]) => {
      const done = Bun.spawnSync(
        ["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args],
        { cwd: folder, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } },
      );
      if (done.exitCode !== 0) throw new Error(done.stderr.toString());
      return done.stdout.toString().trim();
    };
    git("", "init", "--quiet", "--initial-branch=main");
    writeFileSync(join(folder, "file.txt"), "one\n");
    git("", "add", ".");
    git(OLD, "commit", "--quiet", "-m", "one");
    const old = git("", "rev-parse", "HEAD");
    writeFileSync(join(folder, "file.txt"), "two\n");
    git(NEW, "commit", "--quiet", "-am", "two");
    return { url: `file://${folder}`, old, newest: git("", "rev-parse", "HEAD") };
  }

  /** A server that answers with `answer` to the question of which release runs, and refuses nothing else. */
  function server(answer: string) {
    const said: string[] = [];
    const connect = (user: string): Remote => ({
      user,
      probe: async () => true,
      run: async () => 0,
      capture: async () => answer,
      interactive: async () => 0,
      upload: async () => {},
      download: async () => {},
      close: async () => {},
    });
    const context: commands.Context = {
      environment: parseEnvironment("production", production.define, {
        DEPLOY_HOST: "203.0.113.7",
        DEPLOY_DOMAIN: "zetta.example.invalid",
      }),
      versions: resolveVersions(findWorkspace()),
      connect,
      mode: "apply",
      say: (line) => void said.push(line),
      program: "zetta",
      workspace: findWorkspace(),
    };
    return { context, said };
  }

  const release = (commit: string, date: string | undefined) =>
    `20260101T000000Z-${commit.slice(0, 12)}\n${date ?? ""}`;

  test("the same decision for each way the running release and the newest commit can relate", async () => {
    const { url, old, newest } = repository();
    const cases: { name: string; answer: string; ref: string }[] = [
      { name: "nothing running", answer: "", ref: "main" },
      { name: "the same commit", answer: release(newest, NEW), ref: "main" },
      { name: "a newer server", answer: release(newest, NEW), ref: old },
      { name: "an older server", answer: release(old, OLD), ref: "main" },
      { name: "no date on the running release", answer: release(old, undefined), ref: "main" },
    ];
    for (const row of cases) {
      const { ref } = row;
      const { context } = server(row.answer);
      // What the preview says about the commit `update` is about to look at.
      const target = ref === old ? { commit: old, date: OLD } : { commit: newest, date: NEW };
      const plan = planUpdate(commands.parseRunning(row.answer), target);
      const verdict = await commands
        .update(context, { repo: url, ref, check: true })
        .catch((error: unknown) => error);
      const message = `${row.name}: ${plan.action}`;
      if (plan.action === "install") expect(verdict, message).toBe("waiting");
      else if (plan.action === "none") expect(verdict, message).toBe("unchanged");
      else {
        expect(verdict, message).toBeInstanceOf(UpdateRefused);
        // The preview's code and the refusal's are the same word.
        expect(plan.code, message).toBe("NEVER_BACK");
        expect((verdict as UpdateRefused).code, message).toBe("NEVER_BACK");
      }
    }
  });

  test("the rows cover all three decisions", async () => {
    const { url, old, newest } = repository();
    const decisions = new Set<string>();
    for (const [answer, ref] of [
      ["", "main"],
      [release(newest, NEW), "main"],
      [release(newest, NEW), old],
    ] as const) {
      const verdict = await commands
        .update(server(answer).context, { repo: url, ref, check: true })
        .catch((error: unknown) => error);
      decisions.add(typeof verdict === "string" ? verdict : "refused");
    }
    expect([...decisions].toSorted()).toEqual(["refused", "unchanged", "waiting"]);
  });
});
