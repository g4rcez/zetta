import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import { fromCondition, toCondition } from "./rules-form";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
afterAll(() => {
  globalThis.Event = realEvent;
});
const { queryClient } = await import("@/lib/query-client");
queryClient.setDefaultOptions({ queries: { retry: false } });

const RULE = "0192f3a0-0000-7000-8000-0000000000aa";
let rules: Record<string, unknown>[] = [];
const writes: { method: string; path: string; body: any }[] = [];
let whatIfAnswer: Record<string, unknown> = { outcome: "continue", trace: [] };
let reachProblem: string | null = null;

globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  if (method === "GET") {
    if (url.pathname === "/api/workspace-rules/reach")
      return Response.json({ problem: reachProblem });
    if (url.pathname === "/api/workspace-rules")
      return Response.json({ items: rules, nextCursor: null });
    if (url.pathname === "/api/workspace/people")
      return Response.json({
        items: [{ userId: "u-1", name: "Ana", isYou: true }],
        nextCursor: null,
      });
    if (url.pathname === "/api/bots") return Response.json({ items: [], nextCursor: null });
    return Response.json({ items: [], nextCursor: null });
  }
  writes.push({ method, path: url.pathname, body });
  if (url.pathname === "/api/workspace-rules/what-if") return Response.json(whatIfAnswer);
  if (url.pathname === "/api/workspace-rules" && method === "POST") {
    const row = { id: RULE, createdAt: "", updatedAt: "", ...body };
    rules = [...rules, row];
    return Response.json(row);
  }
  return Response.json({ id: RULE });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  rules = [];
  writes.length = 0;
  reachProblem = null;
  whatIfAnswer = { outcome: "continue", trace: [] };
});
const settle = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

async function mount(admin = true) {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { WorkspaceRulesPage } = await import("./rules-page");
  queryClient.clear();
  function Harness() {
    return (
      <QueryClientProvider client={queryClient}>
        <WorkspaceRulesPage admin={admin} />
      </QueryClientProvider>
    );
  }
  const router = createRouter({
    routeTree: createRootRoute({ component: Harness }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();
  mounted.push(() => act(async () => root.unmount()));
}

const text = () => win.document.body.textContent ?? "";
const button = (label: RegExp) =>
  [...win.document.querySelectorAll("button")].find((b) =>
    label.test(b.textContent?.trim() ?? ""),
  ) as HTMLButtonElement | undefined;
const press = async (b: Element | undefined | null) => {
  if (!b) throw new Error(`nothing to press in: ${text()}`);
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      b.dispatchEvent(new win.MouseEvent(type, { bubbles: true, button: 0 }) as never);
  });
  await settle();
};
const field = (name: string) =>
  win.document.querySelector(`[name="${name}"]`) as unknown as HTMLInputElement | null;
async function type(name: string, value: string) {
  const el = field(name)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new win.Event("input", { bubbles: true }) as never);
  });
}
async function choose(name: string, value: string) {
  const el = field(name) as unknown as HTMLSelectElement;
  if (!el) throw new Error(`no field ${name}`);
  await act(async () => {
    el.value = value;
    el.dispatchEvent(new win.Event("change", { bubbles: true }) as never);
  });
}
const submit = async (label: string) => {
  const form = win.document.querySelector(`form[aria-label="${label}"]`)!;
  await act(
    async () =>
      void form.dispatchEvent(
        new win.Event("submit", { bubbles: true, cancelable: true }) as never,
      ),
  );
  await settle();
};

describe("the rule form", () => {
  test("rows become a condition and a flat condition comes back as rows", () => {
    const c = toCondition({
      join: "all",
      rows: [
        {
          key: "a",
          fact: "started_by",
          polarity: "is",
          op: "in",
          value: "",
          values: ["routine", "trigger"],
        },
        {
          key: "b",
          fact: "recipient_domain",
          polarity: "is_not",
          op: "ends_with",
          value: " example.invalid ",
          values: [],
        },
      ],
    });
    expect(c).toEqual({
      all: [
        { fact: "started_by", op: "in", value: ["routine", "trigger"] },
        { not: { fact: "recipient_domain", op: "ends_with", value: "example.invalid" } },
      ],
    });
    expect(fromCondition(c!)?.rows.map((r) => [r.fact, r.polarity, r.op])).toEqual([
      ["started_by", "is", "in"],
      ["recipient_domain", "is_not", "ends_with"],
    ]);
    // A row with no value is not a condition yet; nested groups do not fit the form.
    expect(
      toCondition({
        join: "all",
        rows: [{ key: "c", fact: "web_host", polarity: "is", op: "equals", value: "", values: [] }],
      }),
    ).toBeUndefined();
    expect(
      fromCondition({ all: [{ any: [{ fact: "tool", op: "equals", value: "plugin" }] }] }),
    ).toBeUndefined();
  });
});

describe("Studio > Rules", () => {
  test("someone who is not an administrator sees no rules", async () => {
    await mount(false);
    expect(text()).toContain("Only an administrator");
    expect(button(/Add rule/)).toBeUndefined();
  });

  test("lists the rules with a readable condition and flags one that no longer reads", async () => {
    rules = [
      {
        id: RULE,
        effect: "forbid",
        description: "Routines never send",
        state: "enabled",
        condition: {
          all: [
            { fact: "started_by", op: "equals", value: "routine" },
            { fact: "action_kind", op: "equals", value: "send" },
          ],
        },
      },
      {
        id: "0192f3a0-0000-7000-8000-0000000000bb",
        effect: "ask",
        description: "Broken",
        state: "enabled",
        condition: null,
      },
    ];
    await mount();
    expect(text()).toContain("Routines never send");
    expect(text()).toContain("all of: Started by equals A routine; Kind of action equals Send");
    expect(text()).toContain("can no longer be read");
  });

  test("a rule is built in the form and saved, without typing JSON", async () => {
    await mount();
    await press(button(/Add rule/));
    await choose("effect", "forbid");
    await type("description", "No e-mail outside the company");
    await choose("row0.fact", "recipient_domain");
    await choose("row0.polarity", "is_not");
    await choose("row0.op", "ends_with");
    await type("row0.value", "company.example");
    await press(button(/Add condition/));
    await choose("row1.fact", "action_kind");
    await choose("row1.value", "send");
    await submit("New rule");
    const saved = writes.find((w) => w.path === "/api/workspace-rules");
    expect(saved?.body).toEqual({
      effect: "forbid",
      description: "No e-mail outside the company",
      state: "enabled",
      condition: {
        all: [
          { not: { fact: "recipient_domain", op: "ends_with", value: "company.example" } },
          { fact: "action_kind", op: "equals", value: "send" },
        ],
      },
    });
    await settle();
    expect(text()).toContain("No e-mail outside the company");
  });

  test("What if sends the described action and shows the outcome and each rule's answer", async () => {
    whatIfAnswer = {
      outcome: "ask",
      rule: { id: RULE, description: "Ask before sends" },
      trace: [{ id: RULE, description: "Ask before sends", effect: "ask", answer: "matches" }],
    };
    await mount();
    await choose("whatif0.value", "plugin");
    await choose("whatif1.value", "send");
    await press(button(/Add fact/));
    await type("whatif2.value", "a.example, b.example");
    await choose("whatif2.known", "known");
    await submit("What if");
    const asked = writes.find((w) => w.path === "/api/workspace-rules/what-if");
    expect(asked?.body).toEqual({
      facts: { tool: "plugin", action_kind: "send", web_host: ["a.example", "b.example"] },
      unknown: [],
    });
    expect(text()).toContain("Asks first");
    expect(text()).toContain("“Ask before sends” asks a person first.");
    expect(text()).toContain("Ask first · Ask before sends: matches");
  });

  test("What if checks the rule being edited, before it is saved", async () => {
    await mount();
    await press(button(/Add rule/));
    await type("description", "Draft rule");
    await submit("What if");
    const asked = writes.find((w) => w.path === "/api/workspace-rules/what-if");
    expect(asked?.body.draft).toEqual({
      effect: "ask",
      description: "Draft rule",
      state: "enabled",
      condition: { fact: "action_kind", op: "equals", value: "delete" },
    });
    expect(writes.some((w) => w.path === "/api/workspace-rules")).toBe(false);
  });
});

describe("a server whose bot runs cannot ask about a rule", () => {
  test("the page says so, and says nothing otherwise", async () => {
    await mount();
    expect(text()).not.toContain("every tool it calls is refused");
    reachProblem = "isolated_network";
    await mount();
    expect(text()).toContain("cannot reach this server");
    expect(text()).toContain("every tool it calls is refused");
  });
});
