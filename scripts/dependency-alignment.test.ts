import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

// A dependency that must keep different specs in different workspaces, with the reason.
const ALLOWED_DIVERGENCE: Record<string, string> = {};

type Manifest = Record<string, any>;
type Occurrence = { workspace: string; spec: string };

const readJson = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8")) as Manifest;

const rootManifest = readJson("package.json");

// The root package.json declares workspaces as `<folder>/*` globs; every direct child with a package.json is one.
const workspaceManifests = (): Record<string, Manifest> => {
  const found: Record<string, Manifest> = {};
  for (const glob of rootManifest.workspaces.packages as string[]) {
    const folder = glob.replace(/\/\*$/, "");
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const manifest = `${folder}/${entry.name}/package.json`;
      if (entry.isDirectory() && existsSync(join(root, manifest))) {
        found[`${folder}/${entry.name}`] = readJson(manifest);
      }
    }
  }
  return found;
};

const occurrences = (): Record<string, Occurrence[]> => {
  const byName: Record<string, Occurrence[]> = {};
  for (const [workspace, manifest] of Object.entries(workspaceManifests())) {
    for (const field of ["dependencies", "devDependencies"]) {
      for (const [name, spec] of Object.entries<string>(manifest[field] ?? {})) {
        (byName[name] ??= []).push({ workspace, spec });
      }
    }
  }
  return byName;
};

const bunVersion = (): string => {
  const match = /^bun@(\d+\.\d+\.\d+)$/.exec(rootManifest.packageManager);
  if (!match)
    throw new Error(`root packageManager is not "bun@x.y.z": ${rootManifest.packageManager}`);
  return match[1]!;
};

const indentOf = (line: string) => line.length - line.trimStart().length;

// Every `oven-sh/setup-bun` step with the `bun-version` value it sets (undefined when it sets none).
const setupBunSteps = () => {
  const steps: { file: string; line: number; version: string | undefined }[] = [];
  const dir = join(root, ".github/workflows");
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    const lines = readFileSync(join(dir, file), "utf8").split("\n");
    lines.forEach((text, index) => {
      if (!/uses:\s*oven-sh\/setup-bun@/.test(text)) return;
      // The step's other keys sit at the indent of `uses:` (the text after `- `), or deeper.
      const stepIndent = text.indexOf("uses:");
      let version: string | undefined;
      for (let next = index + 1; next < lines.length; next++) {
        const candidate = lines[next]!;
        if (candidate.trim() === "") continue;
        if (indentOf(candidate) < stepIndent) break;
        const found = /^\s*bun-version:\s*["']?([^"'\s#]+)["']?/.exec(candidate);
        if (found) version = found[1];
      }
      steps.push({ file, line: index + 1, version });
    });
  }
  return steps;
};

describe("dependency alignment", () => {
  test("a dependency used in several workspaces has one spec, or is on the catalog", () => {
    const problems: string[] = [];
    for (const [name, found] of Object.entries(occurrences())) {
      if (found.length < 2 || name in ALLOWED_DIVERGENCE) continue;
      const specs = new Set(found.map((item) => item.spec));
      if (specs.size === 1) continue;
      const detail = found.map((item) => `${item.workspace}: ${item.spec}`).join(", ");
      problems.push(
        `${name} has different specs (${detail}); add it to the root catalog and use \`catalog:\``,
      );
    }
    expect(problems).toEqual([]);
  });

  test("every ALLOWED_DIVERGENCE entry names a real divergence and a reason", () => {
    const all = occurrences();
    for (const [name, reason] of Object.entries(ALLOWED_DIVERGENCE)) {
      expect(reason.trim().length).toBeGreaterThan(0);
      expect(new Set((all[name] ?? []).map((item) => item.spec)).size).toBeGreaterThan(1);
    }
  });

  test("the @better-auth packages in packages/auth match the better-auth catalog version", () => {
    const catalog: Record<string, string> = rootManifest.workspaces.catalog;
    const auth = readJson("packages/auth/package.json").dependencies as Record<string, string>;
    const names = Object.keys(auth).filter((name) => name.startsWith("@better-auth/"));
    expect(names.length).toBeGreaterThan(0);
    const wanted = catalog["better-auth"];
    expect(wanted).toBeDefined();
    const resolve = (name: string) => (auth[name] === "catalog:" ? catalog[name] : auth[name]);
    const wrong = names
      .filter((name) => resolve(name) !== wanted)
      .map((name) => `${name}: ${resolve(name)}`);
    expect(wrong).toEqual([]);
  });

  test("every setup-bun step in the workflows pins the Bun version from packageManager", () => {
    const steps = setupBunSteps();
    expect(steps.length).toBeGreaterThan(0);
    const wanted = bunVersion();
    const wrong = steps
      .filter((step) => step.version !== wanted)
      .map(
        (step) =>
          `${step.file}:${step.line} has bun-version ${step.version ?? "(none)"}, want ${wanted}`,
      );
    expect(wrong).toEqual([]);
  });

  test("the images and install.sh use the Bun version from packageManager", () => {
    const wanted = bunVersion();
    const problems: string[] = [];
    for (const file of ["apps/server/Dockerfile", "apps/web/Dockerfile", "Dockerfile.test"]) {
      const lines = readFileSync(join(root, file), "utf8").split("\n");
      const arg = lines.map((text) => /^ARG BUN_VERSION=(\S+)\s*$/.exec(text)).find(Boolean);
      if (!arg) problems.push(`${file} has no "ARG BUN_VERSION=${wanted}" line`);
      else if (arg[1] !== wanted)
        problems.push(`${file} has ARG BUN_VERSION=${arg[1]}, want ${wanted}`);
      lines.forEach((text, index) => {
        if (
          text.startsWith("FROM oven/bun:") &&
          !/^FROM oven\/bun:\$\{BUN_VERSION\}(\s|$)/.test(text)
        )
          problems.push(`${file}:${index + 1} must use oven/bun:\${BUN_VERSION}, found: ${text}`);
      });
    }
    const image = /^BUN_IMAGE=.*$/m.exec(readFileSync(join(root, "install.sh"), "utf8"))?.[0];
    if (!image?.includes(`oven/bun:${wanted}`))
      problems.push(
        `install.sh BUN_IMAGE must use oven/bun:${wanted}, found: ${image ?? "(none)"}`,
      );
    expect(problems).toEqual([]);
  });

  test("drizzle-kit is the same release as drizzle-orm", () => {
    const catalog: Record<string, string> = rootManifest.workspaces.catalog;
    const db = readJson("packages/db/package.json");
    const kit = db.devDependencies?.["drizzle-kit"] ?? db.dependencies?.["drizzle-kit"];
    expect(catalog["drizzle-orm"]).toBeDefined();
    expect(kit).toBe(catalog["drizzle-orm"]);
  });

  test("vite and vite-plus are one release", () => {
    const catalog: Record<string, string> = rootManifest.workspaces.catalog;
    const versionOf = (spec: string | undefined) => spec?.slice(spec.lastIndexOf("@") + 1);
    const found = {
      catalog: versionOf(catalog.vite),
      overrides: versionOf(rootManifest.overrides?.vite),
      "vite-plus": rootManifest.devDependencies?.["vite-plus"] as string | undefined,
    };
    expect(found.catalog).toBeDefined();
    expect(found.overrides).toBe(found.catalog);
    expect(found["vite-plus"]).toBe(found.catalog);
  });
});
