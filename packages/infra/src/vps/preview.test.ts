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
import {
  describeUpdatePreview,
  formatLastUpdate,
  planUpdate,
  readLastUpdateText,
  type UpdatePreview,
} from "./preview";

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
        // A check reports the refusal; an update that was asked to install fails with it, with the preview's code.
        expect(verdict, message).toBe("refused");
        const asked = await commands
          .update(server(row.answer).context, { repo: url, ref })
          .catch((error: unknown) => error);
        expect(asked, message).toBeInstanceOf(UpdateRefused);
        expect(plan.code, message).toBe("NEVER_BACK");
        expect((asked as UpdateRefused).code, message).toBe("NEVER_BACK");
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

  test("the check output and the refusal say what describeUpdatePreview says, for each case", async () => {
    const { url, old, newest } = repository();
    const say = (preview: UpdatePreview, options = {}) =>
      describeUpdatePreview(preview, "zetta", options);
    // A newer commit is waiting.
    const waiting = server(release(old, OLD));
    const waitingPreview = planUpdate(commands.parseRunning(release(old, OLD)), {
      commit: newest,
      date: NEW,
    });
    await commands.update(waiting.context, { repo: url, ref: "main", check: true });
    // A custom repository is named as what it is, not as GitHub main.
    expect(waiting.said.join("\n")).toContain(
      say(waitingPreview, { target: `main of ${url}`, environment: "production" }),
    );
    // Already the newest: the repository is asked for its newest commit only, so the sentence has no date for it.
    const same = server(release(newest, NEW));
    await commands.update(same.context, { repo: url, ref: "main", check: true });
    expect(same.said.join("\n")).toContain(
      say(
        planUpdate(commands.parseRunning(release(newest, NEW)), {
          commit: newest,
          date: undefined,
        }),
        {
          target: `main of ${url}`,
        },
      ),
    );
    // Refused: the message of the error is the sentence, for a clone and for any other source.
    for (const source of ["clone", "github"] as const) {
      const answer = `${release(newest, NEW)}\n${source}`;
      const refused = server(answer);
      const error = await commands
        .update(refused.context, { repo: url, ref: old })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UpdateRefused);
      expect((error as UpdateRefused).code).toBe("NEVER_BACK");
      const preview = planUpdate(commands.parseRunning(answer), { commit: old, date: OLD });
      expect((error as UpdateRefused).message).toBe(
        say(preview, { target: `${old} of ${url}`, environment: "production" }),
      );
    }
  });
});

describe("describeUpdatePreview", () => {
  const preview = (
    action: UpdatePreview["action"],
    source: "github" | "clone" | "other" | "unknown" = "github",
  ): UpdatePreview => ({
    action,
    code: action === "install" ? null : action === "none" ? "UP_TO_DATE" : "NEVER_BACK",
    running: { commit: "def5678abcde", date: "2026-12-08T10:00:00Z", source },
    remote: { commit: "abc1234fedcba", date: action === "none" ? null : "2026-12-10T10:00:00Z" },
  });

  test("one sentence per case", () => {
    expect(describeUpdatePreview(preview("install"), "zetta infra")).toBe(
      "Update now installs commit abc1234 (2026-12-10) of GitHub main. This server runs def5678 (2026-12-08).",
    );
    expect(describeUpdatePreview(preview("none"), "zetta infra")).toBe(
      "Up to date: this server runs the newest commit of GitHub main (abc1234).",
    );
    expect(describeUpdatePreview(preview("refuse", "clone"), "zetta infra")).toBe(
      "This server runs a build of your own clone (def5678 (2026-12-08)), newer than GitHub main (abc1234 (2026-12-10)). An update would go back in time, so it is refused. Push your commits to GitHub main and update, or deploy your clone again: zetta infra deploy",
    );
    expect(describeUpdatePreview(preview("refuse", "other"), "zetta infra")).toBe(
      "This server runs newer code (def5678 (2026-12-08)) than GitHub main (abc1234 (2026-12-10)). An update would go back in time, so it is refused. To install older code on purpose: zetta infra deploy --ref <git ref>",
    );
  });

  test("a first install has no running commit to name, and another environment is named in the commands", () => {
    const first: UpdatePreview = { ...preview("install"), running: null };
    expect(describeUpdatePreview(first, "zetta infra")).toBe(
      "Update now installs commit abc1234 (2026-12-10) of GitHub main.",
    );
    expect(
      describeUpdatePreview(preview("refuse"), "zetta infra", { environment: "staging" }),
    ).toContain("zetta infra deploy --env staging --ref <git ref>");
    expect(
      describeUpdatePreview(preview("refuse"), "zetta infra", { environment: "production" }),
    ).toContain("zetta infra deploy --ref <git ref>");
  });
});

describe("the last update, as the terminal shows it", () => {
  const NOW = new Date("2026-12-10T12:00:00Z");
  const done = {
    outcome: "done",
    from: "aaaaaaaaaaaa",
    to: "bbbbbbbbbbbb",
    at: "2026-12-10T09:00:00.000Z",
    logFile: "/srv/zetta/updater/updater.log",
    reason: null,
    startedAt: "2026-12-10T08:58:40.000Z",
    finishedAt: "2026-12-10T09:00:00.000Z",
    steps: [
      { name: "build", state: "done", ms: 65_000 },
      { name: "migrate", state: "done", ms: 400 },
    ],
    logTail: [],
  };

  test("reads the current file, the five-field one, and nothing else", () => {
    expect(readLastUpdateText(JSON.stringify(done))).toMatchObject({
      outcome: "done",
      reason: null,
      steps: done.steps,
    });
    const old = readLastUpdateText(
      JSON.stringify({
        outcome: "failed",
        from: "a",
        to: "b",
        at: "2026-12-01T00:00:00Z",
        logFile: "/x",
      }),
    );
    expect(old).toMatchObject({
      outcome: "failed",
      startedAt: "2026-12-01T00:00:00Z",
      finishedAt: "2026-12-01T00:00:00Z",
      steps: [],
      reason: { code: "UNKNOWN" },
    });
    for (const text of ["", "not json", "null", "[]", "{}", '{"outcome":"weird","from":"a"}'])
      expect(readLastUpdateText(text)).toBeNull();
  });

  test("a done update: outcome, commits, when, how long, each step, the log", () => {
    expect(formatLastUpdate(readLastUpdateText(JSON.stringify(done)), NOW)).toEqual([
      "\n== Last update",
      "Outcome:  done",
      "Commits:  aaaaaaaaaaaa -> bbbbbbbbbbbb",
      "Finished: 2026-12-10T09:00:00.000Z (3h ago)",
      "Took:     1m 20s",
      "Steps:",
      "  build        done     1m 05s",
      "  migrate      done     0.4s",
      "Log:      /srv/zetta/updater/updater.log",
    ]);
  });

  test("an update that changed nothing and one that failed say why, with the code", () => {
    const unchanged = {
      ...done,
      outcome: "unchanged",
      reason: { code: "UP_TO_DATE", text: "Already on the newest version." },
      steps: [],
      startedAt: done.finishedAt,
    };
    expect(formatLastUpdate(readLastUpdateText(JSON.stringify(unchanged)), NOW)).toEqual([
      "\n== Last update",
      "Outcome:  unchanged",
      "Reason:   Already on the newest version. (UP_TO_DATE)",
      "Commits:  aaaaaaaaaaaa -> bbbbbbbbbbbb",
      "Finished: 2026-12-10T09:00:00.000Z (3h ago)",
      "Log:      /srv/zetta/updater/updater.log",
    ]);
    const failed = {
      ...done,
      outcome: "failed",
      reason: { code: "DISK", text: "The disk is nearly full." },
      steps: [{ name: "preflight", state: "failed", ms: 2000 }],
    };
    const lines = formatLastUpdate(readLastUpdateText(JSON.stringify(failed)), NOW);
    expect(lines).toContain("Reason:   The disk is nearly full. (DISK)");
    expect(lines).toContain("  preflight    failed   2s");
  });

  test("no file yet, and a file that cannot be read", () => {
    expect(formatLastUpdate(null, NOW)).toEqual([
      "\n== Last update",
      "No update has run through the updater yet.",
    ]);
    expect(formatLastUpdate(undefined, NOW)).toEqual([
      "\n== Last update",
      "The record of the last update could not be read.",
    ]);
  });
});
