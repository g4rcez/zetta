import { afterAll, afterEach, expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { createSettle } from "@/test-support/settle";
import { setupDom } from "../skills/dom-env";

const win = setupDom();
// Bun's own FormData cannot read a DOM form: the forms here read their fields on submit.
const bunFormData = globalThis.FormData;
globalThis.FormData = (win as unknown as { FormData: typeof FormData }).FormData;
afterAll(() => {
  globalThis.FormData = bunFormData;
});
Object.assign(globalThis, { scrollTo: () => {} });

const AGENT = {
  id: "01a27704-0000-7000-8000-000000000001",
  name: "Research agent",
  url: "https://agents.example.invalid/run",
  framework: "Python graph",
  createdAt: 1,
};
let agents = [AGENT];
const sent: { method: string; path: string; body: any }[] = [];
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const { pathname } = new URL(String(input));
  const method = init?.method ?? "GET";
  if (method !== "GET") {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ method, path: pathname, body });
    if (method === "PATCH") {
      agents = agents.map((a) =>
        pathname.endsWith(a.id) ? { ...a, ...body, header: undefined } : a,
      );
      return Response.json({ agent: agents[0] });
    }
  }
  if (pathname === "/api/agui-agents") return Response.json({ items: agents, nextCursor: null });
  if (pathname === "/api/harnesses") return Response.json({ items: [], nextCursor: null });
  return Response.json({ error: { code: "TEST", message: pathname } }, { status: 500 });
}) as typeof fetch;

const { track, settle } = createSettle(act, () => win.document.body.innerHTML);
globalThis.fetch = track(globalThis.fetch);
const text = () => win.document.body.textContent ?? "";
let root: ReturnType<typeof createRoot> | undefined;
async function mount(node: () => Promise<React.ReactNode>) {
  const { queryClient } = await import("@/lib/query-client");
  queryClient.clear();
  const host = win.document.createElement("div") as unknown as Element;
  (win.document.body as unknown as Element).append(host);
  root = createRoot(host);
  const inner = await node();
  await act(async () =>
    root!.render(<QueryClientProvider client={queryClient}>{inner}</QueryClientProvider>),
  );
  await settle();
}
afterEach(async () => {
  await act(async () => root?.unmount());
  win.document.body.replaceChildren();
  agents = [AGENT];
  sent.length = 0;
});

const click = (el: Element | null | undefined) =>
  act(
    async () =>
      void (el as HTMLElement).dispatchEvent(
        new win.MouseEvent("click", { bubbles: true }) as never,
      ),
  );
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent === label);
async function submit(form: Element) {
  await act(async () => {
    form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as never);
  });
  await settle();
}

test("an agent is edited in place: fields start filled, the header field starts empty and an empty one keeps it", async () => {
  const { AguiAgents } = await import("./agui-agents");
  await mount(async () => <AguiAgents />);
  await click(button("Edit"));
  const form = win.document.querySelector('form[aria-label="Edit Research agent"]')!;
  expect(form).not.toBeNull();
  const field = (n: string) => form.querySelector(`input[name="${n}"]`) as HTMLInputElement;
  expect(field("name").value).toBe("Research agent");
  expect(field("url").value).toBe(AGENT.url);
  expect(field("framework").value).toBe("Python graph");
  expect(field("header").value).toBe("");
  expect(field("header").type).toBe("password");
  field("name").value = "Renamed agent";
  await submit(form);
  expect(sent).toEqual([
    {
      method: "PATCH",
      path: `/api/agui-agents/${AGENT.id}`,
      body: { name: "Renamed agent", url: AGENT.url, framework: "Python graph", header: "keep" },
    },
  ]);
  expect(text()).toContain("Agent saved.");
  expect(text()).toContain("Renamed agent · Python graph");
});

test("ticking Remove the header sends remove and turns the header field off", async () => {
  const { AguiAgents } = await import("./agui-agents");
  await mount(async () => <AguiAgents />);
  await click(button("Edit"));
  const form = win.document.querySelector("form[aria-label^='Edit']")!;
  const box = form.querySelector('input[name="removeHeader"]') as HTMLInputElement;
  await click(box);
  expect((form.querySelector('input[name="header"]') as HTMLInputElement).disabled).toBe(true);
  await submit(form);
  expect(sent[0]!.body.header).toBe("remove");
});

test("the wizard's review step names the agent, never its id", async () => {
  const { ReviewStep } = await import("../bots/bot-onboarding");
  const draft = {
    name: "AgentBot",
    role: "",
    description: "",
    harness: "ag-ui",
    model: AGENT.id,
    personality: "",
    instructions: "",
    outputStyle: "default" as const,
    outputStyleId: null,
    visibility: "private" as const,
    shareWith: [],
  };
  await mount(async () => <ReviewStep draft={draft} checks={[]} onEdit={() => {}} />);
  expect(text()).toContain("AG-UI agent · Research agent · Python graph");
  expect(text()).not.toContain(AGENT.id);
});

test("the registration section lists the person's agents and offers the form, with no header shown", async () => {
  const { AguiAgents } = await import("./agui-agents");
  await mount(async () => <AguiAgents />);
  expect(text()).toContain("AG-UI agents");
  expect(text()).toContain("Research agent · Python graph");
  expect(text()).toContain("https://agents.example.invalid/run");
  const header = win.document.querySelector('input[name="header"]') as HTMLInputElement | null;
  expect(header?.type).toBe("password");
  expect(win.document.querySelector('input[name="url"]')).not.toBeNull();
});

test("the engine picker offers AG-UI agents once one is registered, and the agent select lists them", async () => {
  const { useEngineChoices } = await import("./engine-choices");
  const { EnginePicker } = await import("./engine-picker");
  const { AguiAgentSelect } = await import("./agui-agents");
  function Picker() {
    const choices = useEngineChoices([]);
    return (
      <>
        <EnginePicker
          title="Engine"
          name="harness"
          value="ag-ui"
          choices={choices}
          onPick={() => {}}
        />
        <AguiAgentSelect name="model" value={AGENT.id} onChange={() => {}} />
      </>
    );
  }
  await mount(async () => <Picker />);
  const radio = win.document.querySelector('input[value="ag-ui"]');
  expect(radio).not.toBeNull();
  expect(text()).toContain("AG-UI agent");
  const options = [...win.document.querySelectorAll("option")].map((o) => o.textContent);
  expect(options).toContain("Research agent · Python graph");
});

test("without agents the picker does not offer the engine", async () => {
  agents = [];
  const { engineChoices } = await import("./engine-choices");
  expect(engineChoices([], "ready", []).some((c) => c.value === "ag-ui")).toBe(false);
  expect(engineChoices([], "ready", ["ag-ui"]).some((c) => c.value === "ag-ui")).toBe(true);
  expect(engineChoices([], "ready", [], undefined, true).some((c) => c.value === "ag-ui")).toBe(
    true,
  );
});
