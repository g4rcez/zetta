import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { MODULE_EDGES_ALLOW } from "./module-edges.allow";

// Runs oxlint on Node: it reads `oxlint.config.ts` and this TypeScript plugin there (Node 22.18+ strips the types natively).
// Drives the real lint rule (`zetta/components-top-level`, see zetta-plugin.ts) so there is one implementation: the rule decides, this
// file checks it on small fixtures and on the whole codebase. CI runs `bun test` but not oxlint, so this is what keeps the rule enforced there.
const ROOT = join(import.meta.dir, "../..");
const RULE = "zetta(components-top-level)";
const TEXT_RULE = "zetta(no-literal-ui-text)";

type Diagnostic = { code: string; message: string; filename: string };

const lint = async (args: string[], rule = RULE) => {
  const run = Bun.spawn(["bunx", "oxlint", "--format", "json", ...args], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = await new Response(run.stdout).text();
  await run.exited;
  return (JSON.parse(out) as { diagnostics: Diagnostic[] }).diagnostics.filter(
    (d) => d.code === rule,
  );
};

/** Lints one fixture file with only this rule, from a config that loads the plugin by absolute path. */
const lintFixture = async (source: string, name = "fixture.tsx", rule = RULE) => {
  const dir = mkdtempSync(join(tmpdir(), "zetta-lint-"));
  const config = join(dir, "oxlint.config.ts");
  writeFileSync(
    config,
    `export default ${JSON.stringify({
      jsPlugins: [join(ROOT, "tools/oxlint/zetta-plugin.ts")],
      rules: { [`zetta/${rule.slice(6, -1)}`]: "error" },
    })};`,
  );
  const file = join(dir, name);
  writeFileSync(file, source);
  const found = await lint(["--config", config, file], rule);
  return found.map((d) => d.message.match(/`([^`]+)`/)![1]!.trim());
};

test("flags a helper that returns JSX inside a component", async () => {
  expect(
    await lintFixture(`
      export function Parent() {
        const row = (label: string) => <div>{label}</div>;
        function Inner() { return <span />; }
        const Named = () => <b />;
        const rows = (items: string[]) => items.map((x) => <li key={x} />);
        return <>{row("a")}<Inner /><Named />{rows([])}</>;
      }`),
  ).toEqual(["row", "Inner", "Named", "rows"]);
});

test("flags a JSX-returning function that is not PascalCase, even at the top level", async () => {
  expect(
    await lintFixture(`
      const icon = (I: () => null) => <I />;
      export function useThing() { return <i />; }
      export const memoized = memo(() => <u />);
      export const Fine = () => <i>{icon}{useThing}</i>;`),
  ).toEqual(["icon", "useThing", "memoized"]);
});

test("flags an object-literal entry that returns markup, and allows a one-line hand-off", async () => {
  expect(
    await lintFixture(`
      function Foo() { return null; }
      export const table = {
        Stack: ({ children }: { children: unknown }) => <div>{children as never}</div>,
        draw: (fill: string) => <path fill={fill} />,
        Ok: () => <Foo />,
        okWithProps: (p: object) => <Foo {...p} />,
      };`),
  ).toEqual(["Stack", "draw"]);
});

test("allows top-level components, wrapped components, anonymous callbacks and handlers", async () => {
  expect(
    await lintFixture(`
      export function A() { return <i />; }
      export const B = () => <i />;
      export default function C() { return <i />; }
      const D = memo(function D() { return <i />; });
      const E = forwardRef((p, ref) => <i ref={ref} />);
      export function List({ items }: { items: string[] }) {
        const total = items.length;
        const onPick = (x: string) => void notify(<b>{x}</b>);
        return <ul>{items.map((x) => <li key={x} onClick={() => onPick(x)} />)}<Slot render={() => <u />} />{total}</ul>;
      }`),
  ).toEqual([]);
});

test("skips test files", async () => {
  expect(
    await lintFixture(
      `export function P() { const row = () => <div />; return row(); }`,
      "fixture.test.tsx",
    ),
  ).toEqual([]);
});

test("the codebase has no component inside a component", async () => {
  const found = await lint(["apps", "packages"]);
  expect(found.map((d) => `${relative(ROOT, d.filename)}: ${d.message}`)).toEqual([]);
});

const lintText = (source: string, name = "fixture.tsx") => lintFixture(source, name, TEXT_RULE);

test("flags written text in children, attributes, toasts and label tables", async () => {
  expect(
    await lintText(`
      const CHOICES = [{ id: "hold", label: "Press and hold" }];
      export function A({ busy, n, name }: { busy: boolean; n: number; name?: string }) {
        const save = () => toast.error("Could not save.");
        return (
          <section aria-label="Your sessions" title={\`Menu of \${name}\`}>
            <h1>Preferences</h1>
            {busy ? "Saving now" : "Save it"}
            <span>{name ?? "Unknown"}</span>
          </section>
        );
      }`),
  ).toEqual([
    "Press and hold",
    "Could not save.",
    "Your sessions",
    "Menu of",
    "Preferences",
    "Saving now",
    "Save it",
    "Unknown",
  ]);
});

test("allows translated text, names, code, symbols, keys and the written exemption", async () => {
  expect(
    await lintText(`
      export const TABLE = { label: "preferences:textSize.small", title: "zetta", hint: "hold" };
      export function A({ t, n }: { t: (k: string) => string; n: number }) {
        return (
          <div className="flex gap-2" title={t("key")} data-state="open">
            {t("hello")} · {n}px
            <code>bun run dev</code>
            <span>API</span>
            {/* Not translated: a product name. */}
            <b>Tokyo Night</b>
          </div>
        );
      }`),
  ).toEqual([]);
  expect(await lintText(`export const A = () => <p>Hello</p>;`, "fixture.test.tsx")).toEqual([]);
});

test("the web app has no written text", async () => {
  const found = await lint(["apps", "packages"], TEXT_RULE);
  expect(found.map((d) => `${relative(ROOT, d.filename)}: ${d.message}`)).toEqual([]);
});

const EDGE_RULE = "zetta(module-edges)";
const MODULES = "apps/server/src/modules";

/** Lints one fixture written under `apps/server/src/modules/<file>` of a temp folder, with the allowlist given as the rule option. */
const lintEdge = async (file: string, source: string, allow: string[] = []) => {
  const dir = mkdtempSync(join(tmpdir(), "zetta-lint-"));
  const config = join(dir, "oxlint.config.ts");
  writeFileSync(
    config,
    `export default ${JSON.stringify({
      jsPlugins: [join(ROOT, "tools/oxlint/zetta-plugin.ts")],
      rules: { "zetta/module-edges": ["error", { allow }] },
    })};`,
  );
  const path = join(dir, MODULES, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
  const found = await lint(["--config", config, path], EDGE_RULE);
  return found.map((d) => d.message.match(/`([^`]+)`/)![1]!);
};

test("module-edges flags an import between two of the modules that is not in the list", async () => {
  expect(
    await lintEdge("discussions/fixture.ts", `import { x } from "../chat/service";\nexport { x };`),
  ).toEqual(["../chat/service"]);
  expect(await lintEdge("chat/chief/fixture.ts", `export * from "../../memory/service";`)).toEqual([
    "../../memory/service",
  ]);
  expect(
    await lintEdge("discussions/fixture.ts", `export { y } from "../memory/service";`),
  ).toEqual(["../memory/service"]);
});

test("module-edges allows an import whose file and specifier are in the list", async () => {
  expect(
    await lintEdge(
      "discussions/fixture.ts",
      `import { x } from "../chat/service";\nexport { x };`,
      ["discussions/fixture.ts|../chat/service"],
    ),
  ).toEqual([]);
  // The list names the file too: the same import from another file is still an edge.
  expect(
    await lintEdge(
      "discussions/fixture.ts",
      `import { x } from "../chat/service";\nexport { x };`,
      ["discussions/other.ts|../chat/service"],
    ),
  ).toEqual(["../chat/service"]);
});

test("module-edges allows siblings, nested siblings, other modules and packages", async () => {
  expect(
    await lintEdge(
      "discussions/fixture.ts",
      `import a from "./x";\nimport b from "../tasks/store";\nimport c from "@zetta/core/uuid";\nexport { a, b, c };`,
    ),
  ).toEqual([]);
  // From chat/chief/, `../discussions/x` is chat/discussions/x: a folder inside chat, not the discussions module.
  expect(
    await lintEdge("chat/chief/fixture.ts", `import a from "../discussions/x";\nexport { a };`),
  ).toEqual([]);
  expect(
    await lintEdge("tasks/fixture.ts", `import a from "../chat/service";\nexport { a };`),
  ).toEqual([]);
});

test("module-edges flags a dynamic import", async () => {
  expect(
    await lintEdge("chat/fixture.ts", `export const load = () => import("../memory/service");`),
  ).toEqual(["../memory/service"]);
  expect(
    await lintEdge("chat/fixture.ts", `export const load = () => import("../memory/service");`, [
      "chat/fixture.ts|../memory/service",
    ]),
  ).toEqual([]);
});

test("module-edges skips test files", async () => {
  expect(
    await lintEdge(
      "discussions/fixture.test.ts",
      `import { x } from "../chat/service";\nexport { x };`,
    ),
  ).toEqual([]);
});

test("the three modules import each other only through the frozen list", async () => {
  const found = await lint([MODULES], EDGE_RULE);
  expect(found.map((d) => `${relative(ROOT, d.filename)}: ${d.message}`)).toEqual([]);
});

test("every entry of the frozen list still matches a real import", () => {
  const stale = MODULE_EDGES_ALLOW.filter((entry) => {
    const [file, specifier] = entry.split("|") as [string, string];
    const path = join(ROOT, MODULES, file);
    if (!existsSync(path)) return true;
    const source = readFileSync(path, "utf8");
    return !source.includes(`"${specifier}"`) && !source.includes(`'${specifier}'`);
  });
  // A stale entry is an import someone removed: delete its line so the list can only shrink.
  expect(
    stale.map((entry) => `${entry}: remove it from tools/oxlint/module-edges.allow.ts`),
  ).toEqual([]);
});
