import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterAll, afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
// The router restores the scroll position, which this window does not have.
(globalThis as { scrollTo?: () => void }).scrollTo = () => {};
// Bun's own FormData cannot read a DOM form; the form of the general settings is read on submit.
const BunFormData = globalThis.FormData;
globalThis.FormData = win.FormData as never;
afterAll(() => {
  globalThis.FormData = BunFormData;
  delete (globalThis as { scrollTo?: () => void }).scrollTo;
});

let navMode: "simple" | "full" = "simple";
let effort: string | null = null;
const saved: Record<string, unknown>[] = [];
/** How many times the account section asked what applies to the bot. */
let choiceReads = 0;
/** The engines this server says it has. */
const INSTALLED = ["claude-code", "codex", "pi"];
const patches: Record<string, unknown>[] = [];
// Before anything that loads the auth client: it keeps the `fetch` it finds at load time.
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  if (init?.method === "PATCH" && url.pathname.startsWith("/api/bots/")) {
    const body = JSON.parse(String(init.body));
    patches.push(body.patch);
    return Response.json({ bot: { ...BOT, ...body.patch, version: 2 } });
  }
  if (url.pathname === `/api/engine-accounts/bots/${BOT.id}`) choiceReads++;
  if (url.pathname === "/api/workspace/people")
    return Response.json({
      nextCursor: null,
      items: [{ userId: "u1", name: "Ana Souza", isYou: false }],
    });
  if (url.pathname === "/api/harnesses")
    return Response.json({
      nextCursor: null,
      items: ["claude-code", "codex", "pi", "omp", "cursor"].map((harness) => ({
        harness,
        installed: INSTALLED.includes(harness),
      })),
    });
  if (url.pathname.endsWith("/claude")) {
    const config = {
      preset: "auto",
      allow: [],
      deny: [],
      appendPrompt: "",
      effort,
      maxBudgetCents: null,
    };
    if (init?.method === "PUT") saved.push(JSON.parse(String(init.body)));
    return Response.json({ config, assets: [] });
  }
  return Response.json({ preferences: { navMode } });
}) as unknown as typeof fetch;

const BOT = {
  id: "00000000-0000-7000-8000-0000000000a1",
  kind: "specialist",
  name: "Tess",
  role: "",
  description: "Answers billing questions.\nSecond line.",
  harness: "claude-code",
  model: null,
  fallbackHarness: null,
  fallbackModel: null,
  version: 1,
  canEdit: true,
  visibility: "team",
  onboarded: true,
};

const { GeneralForm } = await import("./bot-settings");
const { EngineStep, IdentityStep } = await import("../bots/bot-onboarding");
const { PreferencesProvider } = await import("../preferences/preferences");

const roots: { unmount: () => void }[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  win.document.body.replaceChildren();
  win.localStorage.clear();
  patches.length = 0;
  saved.length = 0;
  effort = null;
});
const settle = (ms = 40) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

async function mount(mode: "simple" | "full", node: React.ReactNode) {
  navMode = mode;
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  roots.push(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The settings link to other pages, so they are mounted inside a router.
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <PreferencesProvider>{node}</PreferencesProvider>
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  await act(async () => root.render(<RouterProvider router={router as never} />));
  await settle();
  return host as unknown as Element;
}

const general = () => (
  <GeneralForm
    bot={BOT as never}
    bots={[BOT as never]}
    spaces={[]}
    onBotChange={() => {}}
    notify={() => {}}
  />
);
const draft = {
  name: "Tess",
  role: "",
  description: "Answers billing questions.",
  harness: "claude-code",
  model: "",
  personality: "",
  instructions: "",
  outputStyle: "default" as const,
  outputStyleId: null,
  visibility: "team" as const,
  shareWith: [] as string[],
};
const engine = () => <EngineStep draft={draft} set={() => {}} />;

/** The closest fold around the control that carries this label. */
function foldOf(host: Element, label: string) {
  const hit = [...host.querySelectorAll("label, legend, span, p, h3")].find(
    (n) => n.textContent?.trim() === label,
  );
  if (!hit) throw new Error(`no "${label}" in: ${host.textContent?.slice(0, 400)}`);
  return hit.closest("details") as unknown as HTMLDetailsElement | null;
}

test("bot settings, simple view: engine, model and fallback sit in a closed Advanced fold", async () => {
  const host = await mount("simple", general());
  for (const label of ["Harness", "Model", "Fallback harness"]) {
    const fold = foldOf(host, label);
    expect(fold).not.toBeNull();
    expect(fold!.open).toBe(false);
    expect(fold!.querySelector("summary")!.textContent).toContain("Advanced");
  }
  // The everyday fields stay out of the fold.
  expect(foldOf(host, "Name")).toBeNull();
  expect(foldOf(host, "Role")).toBeNull();
  expect(foldOf(host, "Description")).toBeNull();
});

test("bot settings, full view: the same controls are open", async () => {
  const host = await mount("full", general());
  for (const label of ["Harness", "Model", "Fallback harness"])
    expect(foldOf(host, label)!.open).toBe(true);
});

test("a folded engine is still saved with the form, and the role goes with it", async () => {
  const host = await mount("simple", general());
  const role = host.querySelector('[name="role"]') as HTMLInputElement;
  expect(role.maxLength).toBe(60);
  // With no role written, the field shows the line the pickers would show: the first line of the description.
  expect(role.placeholder).toBe("Answers billing questions.");
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(
      role,
      "  Support lead ",
    );
    role.dispatchEvent(new win.Event("input", { bubbles: true }) as never);
  });
  await act(async () => {
    host
      .querySelector("form")!
      .dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as never);
  });
  await settle();
  expect(patches).toHaveLength(1);
  expect(patches[0]).toMatchObject({ role: "Support lead", harness: "claude-code" });
});

test("new bot wizard, simple view: the recommended engines and the model show, the other engines are folded", async () => {
  const host = await mount("simple", engine());
  const text = host.textContent ?? "";
  expect(text).toContain("Claude Code");
  expect(text).toContain("Recommended");
  const recommended = host.querySelector('input[name="harness"][value="claude-code"]')!;
  expect(recommended.closest("details")).toBeNull();
  const others = foldOf(host, "More engines");
  expect(others!.open).toBe(false);
  // The model of the chosen engine is part of the step, not of the fold.
  expect(foldOf(host, "Model")).toBeNull();
});

test("new bot wizard, full view: they are open", async () => {
  const host = await mount("full", engine());
  expect(foldOf(host, "More engines")!.open).toBe(true);
});

test("the identity step has a Role field with its hint", async () => {
  const host = await mount(
    "simple",
    <IdentityStep draft={draft} set={() => {}} avatar={null} setAvatar={() => {}} />,
  );
  const role = host.querySelector("input[maxlength='60']") as HTMLInputElement;
  expect(role).not.toBeNull();
  expect(role.placeholder).toBe("Answers billing questions.");
  expect(host.textContent).toContain("What this bot does for the team, e.g. Support lead");
});

const radios = (host: Element, name: string) =>
  [...host.querySelectorAll(`input[name="${name}"]`)] as unknown as HTMLInputElement[];
const submit = async (host: Element) => {
  await act(async () => {
    host
      .querySelector("form")!
      .dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as never);
  });
  await settle();
};

test("only the installed engines are offered, each with its own mark", async () => {
  const host = await mount("full", general());
  expect(radios(host, "harness").map((r) => r.value)).toEqual([
    "claude-code",
    "codex",
    "pi",
    "decision",
    "fixture",
  ]);
  for (const radio of radios(host, "harness").slice(0, 3))
    expect(radio.closest("label")!.querySelector(`[data-engine="${radio.value}"]`)).not.toBeNull();
  // The fallback never offers the engine itself, nor one that runs no AI.
  expect(radios(host, "fallbackHarness").map((r) => r.value)).toEqual(["", "codex", "pi"]);
});

test("the engine a bot already has stays listed, marked, when the server no longer has it", async () => {
  const host = await mount(
    "full",
    <GeneralForm
      bot={{ ...BOT, harness: "omp" } as never}
      bots={[]}
      spaces={[]}
      onBotChange={() => {}}
      notify={() => {}}
    />,
  );
  const omp = radios(host, "harness").find((r) => r.value === "omp")!;
  expect(omp.checked).toBe(true);
  expect(omp.closest("label")!.textContent).toContain("Not installed");
});

const thinking = (host: Element) =>
  host.querySelector('select[name="thinking"]') as unknown as HTMLSelectElement | null;
const levels = (host: Element) =>
  [...thinking(host)!.options].map((o) => o.value).filter((v) => v && v !== "default");

test("the thinking level offers the engine's own words and is saved only when changed", async () => {
  effort = "high";
  const host = await mount("full", general());
  expect(levels(host)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(thinking(host)!.value).toBe("high");
  await submit(host);
  expect(patches).toHaveLength(1);
  expect(saved).toHaveLength(0);

  await act(async () =>
    radios(host, "harness")
      .find((r) => r.value === "pi")!
      .click(),
  );
  await settle();
  expect(levels(host)[0]).toBe("off");
  await act(async () => {
    thinking(host)!.value = "off";
    thinking(host)!.dispatchEvent(new win.Event("change", { bubbles: true }) as never);
  });
  await submit(host);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ effort: "off", preset: "auto" });
});

test("an engine with no thinking setting shows none", async () => {
  const host = await mount(
    "full",
    <GeneralForm
      bot={{ ...BOT, harness: "fixture" } as never}
      bots={[]}
      spaces={[]}
      onBotChange={() => {}}
      notify={() => {}}
    />,
  );
  expect(thinking(host)).toBeNull();
});

test("a bot with no level set reads as the engine's default, never as an empty box", async () => {
  const host = await mount("full", general());
  expect(thinking(host)!.value).toBe("default");
  expect(thinking(host)!.selectedOptions[0]!.textContent).toBe("Engine default");
});

test("saving the engine makes the account section read again, so it offers the new engine's accounts", async () => {
  const host = await mount("full", general());
  const before = choiceReads;
  expect(before).toBeGreaterThan(0);
  await submit(host);
  expect(choiceReads).toBeGreaterThan(before);
});

test("the identity step offers only me, specific people and everyone; specific people shows who to pick", async () => {
  const picks: Record<string, unknown>[] = [];
  const host = await mount(
    "simple",
    <IdentityStep
      draft={{ ...draft, visibility: "people" as never }}
      set={(patch) => void picks.push(patch)}
      avatar={null}
      setAvatar={() => {}}
    />,
  );
  const values = [...host.querySelectorAll("input[type=radio][name=visibility]")].map(
    (r) => (r as HTMLInputElement).value,
  );
  expect(values).toEqual(["private", "people", "team"]);
  expect(host.textContent).toContain("Ana Souza");
  const box = [...host.querySelectorAll("label")]
    .find((l) => l.textContent?.includes("Ana Souza"))
    ?.querySelector("input[type=checkbox]") as HTMLElement;
  await act(async () => void box.click());
  expect(picks).toContainEqual({ shareWith: ["u1"] });
});
