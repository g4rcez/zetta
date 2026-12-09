import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const script = join(import.meta.dir, "check-migrations-immutable.sh");
const migrations = "packages/db/src/migrations";
const folderA = "20260101000000_a";
const created: string[] = [];

// Keep the throwaway repositories independent of the developer's git configuration.
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  ALLOW_MIGRATION_EDIT: "",
};

const run = (cwd: string, args: string[], env: Record<string, string | undefined> = gitEnv) => {
  const result = Bun.spawnSync(args, { cwd, env, stdout: "pipe", stderr: "pipe" });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
};

const git = (cwd: string, ...args: string[]) => {
  const result = run(cwd, ["git", ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.err}`);
  return result.out.trim();
};

const put = (repo: string, file: string, content: string) => {
  const path = join(repo, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

/** A repository whose first commit holds one migration folder; returns the repository and that commit's SHA. */
const makeRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), "zetta-migrations-immutable-"));
  created.push(repo);
  git(repo, "init", "--quiet");
  git(repo, "config", "user.email", "x@example.invalid");
  git(repo, "config", "user.name", "test");
  git(repo, "config", "commit.gpgsign", "false");
  put(
    repo,
    `${migrations}/${folderA}/migration.sql`,
    'CREATE TABLE "zetta"."a" ("id" uuid PRIMARY KEY);\n',
  );
  put(repo, `${migrations}/${folderA}/snapshot.json`, '{"version":"1"}\n');
  put(repo, "packages/db/frozen-test-migrations/20260101000001_f/migration.sql", "select 1;\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "base");
  return { repo, base: git(repo, "rev-parse", "HEAD") };
};

const commit = (repo: string) => {
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "change");
};

const check = (repo: string, base: string, env: Record<string, string | undefined> = gitEnv) =>
  run(repo, ["bash", script, base], env);

afterAll(() => {
  for (const repo of created) rmSync(repo, { recursive: true, force: true });
});

describe("check-migrations-immutable.sh", () => {
  test("a new migration folder passes", () => {
    const { repo, base } = makeRepo();
    put(repo, `${migrations}/20260102000000_b/migration.sql`, "select 1;\n");
    put(repo, `${migrations}/20260102000000_b/snapshot.json`, "{}\n");
    commit(repo);
    expect(check(repo, base).code).toBe(0);
  });

  test("no change at all passes", () => {
    const { repo, base } = makeRepo();
    expect(check(repo, base).code).toBe(0);
  });

  test("a modified migration.sql fails and names the path", () => {
    const { repo, base } = makeRepo();
    put(repo, `${migrations}/${folderA}/migration.sql`, "select 2;\n");
    commit(repo);
    const result = check(repo, base);
    expect(result.code).toBe(1);
    expect(result.err).toContain(`${migrations}/${folderA}/migration.sql`);
    expect(result.err).toContain("ALLOW_MIGRATION_EDIT");
  });

  test("a deleted snapshot.json fails", () => {
    const { repo, base } = makeRepo();
    unlinkSync(join(repo, migrations, folderA, "snapshot.json"));
    commit(repo);
    const result = check(repo, base);
    expect(result.code).toBe(1);
    expect(result.err).toContain(`${migrations}/${folderA}/snapshot.json`);
  });

  test("a renamed folder fails", () => {
    const { repo, base } = makeRepo();
    renameSync(join(repo, migrations, folderA), join(repo, migrations, "20260101000000_renamed"));
    commit(repo);
    const result = check(repo, base);
    expect(result.code).toBe(1);
    expect(result.err).toContain("renamed");
  });

  test("a file added inside an existing folder fails", () => {
    const { repo, base } = makeRepo();
    put(repo, `${migrations}/${folderA}/extra.sql`, "select 3;\n");
    commit(repo);
    const result = check(repo, base);
    expect(result.code).toBe(1);
    expect(result.err).toContain(`${migrations}/${folderA}/extra.sql`);
  });

  test("ALLOW_MIGRATION_EDIT naming the folder lets the edit through", () => {
    const { repo, base } = makeRepo();
    put(repo, `${migrations}/${folderA}/migration.sql`, "select 2;\n");
    commit(repo);
    expect(check(repo, base, { ...gitEnv, ALLOW_MIGRATION_EDIT: folderA }).code).toBe(0);
    expect(
      check(repo, base, { ...gitEnv, ALLOW_MIGRATION_EDIT: "20260101000000_other" }).code,
    ).toBe(1);
  });

  test("an unknown base ref exits 2", () => {
    const { repo } = makeRepo();
    const result = check(repo, "0".repeat(40));
    expect(result.code).toBe(2);
    expect(result.err).toContain("does not exist");
  });

  test("a missing argument exits 2", () => {
    const { repo } = makeRepo();
    expect(run(repo, ["bash", script]).code).toBe(2);
  });

  test("an edit inside a test-migrations folder fails", () => {
    const { repo, base } = makeRepo();
    put(repo, "packages/db/frozen-test-migrations/20260101000001_f/migration.sql", "select 9;\n");
    commit(repo);
    const result = check(repo, base);
    expect(result.code).toBe(1);
    expect(result.err).toContain("frozen-test-migrations/20260101000001_f/migration.sql");
  });

  test("a change outside the migration folders passes", () => {
    const { repo, base } = makeRepo();
    put(repo, "packages/db/src/schema/index.ts", "export {};\n");
    commit(repo);
    expect(check(repo, base).code).toBe(0);
  });
});
