import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();

type Call = { method: string; path: string; body: unknown };
const calls: Call[] = [];
let schedule = { mode: "on", days: [1, 2, 3, 4, 5], at: "08:00", everyHours: 4 };
let scheduleFails = false;
let raising = { lines: ["Useful: invoices over 1000"], state: "paused" as "on" | "paused" };
const api = (path: string, method: string, body: unknown): unknown => {
  if (path === "/api/brief/schedule") {
    if (scheduleFails) throw new Error("schedule is down");
    if (method === "PUT") schedule = body as typeof schedule;
    return { schedule, timezone: "America/Sao_Paulo" };
  }
  if (path === "/api/attention/c1/feedback")
    return { ok: true, mark: (body as { mark: string }).mark, paused: false };
  if (path === "/api/bots/b1/raising/resume") {
    raising = { ...raising, state: "on" };
    return { ok: true };
  }
  if (path === "/api/bots/b1/raising") return { ...raising, limits: { lines: 12, lineChars: 160 } };
  throw new Error(`unexpected ${method} ${path}`);
};
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, path: url.pathname, body });
  try {
    return Response.json(api(url.pathname, method, body));
  } catch (e) {
    return Response.json({ message: (e as Error).message }, { status: 500 });
  }
}) as typeof fetch;

const settle = (ms = 40) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const press = async (label: string) => {
  const b = [...win.document.querySelectorAll("button")].find(
    (x) => x.textContent?.trim() === label,
  );
  if (!b) throw new Error(`no button "${label}" in: ${text()}`);
  await act(
    async () => void b.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle();
};
async function mount(node: ReactNode) {
  calls.length = 0;
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    createRoot(host as unknown as Element).render(
      <QueryClientProvider client={client}>{node}</QueryClientProvider>,
    );
  });
  await settle(80);
}

test("the brief settings show the person's schedule, its times and timezone, and save a change", async () => {
  const { BriefSection } = await import("./brief-section");
  await mount(<BriefSection />);
  expect(text()).toContain("Brief from your Chief");
  expect(text()).toContain("Briefs at 08:00, 12:00, 16:00 (America/Sao_Paulo)");
  const monday = win.document.querySelector('input[name="brief-day-1"]') as unknown as {
    checked: boolean;
  };
  const sunday = win.document.querySelector('input[name="brief-day-0"]') as unknown as {
    checked: boolean;
  };
  expect(monday.checked).toBe(true);
  expect(sunday.checked).toBe(false);
  await press("Save brief times");
  expect(calls.find((c) => c.method === "PUT")).toMatchObject({
    path: "/api/brief/schedule",
    body: { mode: "on", days: [1, 2, 3, 4, 5], at: "08:00", everyHours: 4 },
  });
});

test("a schedule that failed to load cannot be saved over the real one", async () => {
  const { BriefSection } = await import("./brief-section");
  scheduleFails = true;
  try {
    await mount(<BriefSection />);
    expect(text()).toContain("Something went wrong");
    const save = [...win.document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Save brief times",
    ) as unknown as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await press("Save brief times");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    expect(text()).not.toContain("(UTC)");
  } finally {
    scheduleFails = false;
  }
});

test("a card a bot raised can be marked Useful or Not useful", async () => {
  const { FeedbackMarks } = await import("./feedback-marks");
  await mount(<FeedbackMarks cardId="c1" initial={null} />);
  expect(text()).toContain("Worth raising?");
  await press("Not useful");
  expect(calls.at(-1)).toMatchObject({
    method: "POST",
    path: "/api/attention/c1/feedback",
    body: { mark: "not_useful" },
  });
  const pressed = [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent === "Not useful",
  );
  expect(pressed?.getAttribute("aria-pressed")).toBe("true");
});

test("the bot's page lists what is worth raising and turns a paused bot back on", async () => {
  const { RaisingSection } = await import("./raising-section");
  const bot = { id: "b1", name: "Scout" } as never;
  await mount(<RaisingSection bot={bot} bots={[]} />);
  expect(text()).toContain("Scout stopped raising everyday items");
  expect(text()).toContain("1 of 12 lines");
  await press("Turn back on");
  expect(calls.some((c) => c.path === "/api/bots/b1/raising/resume")).toBe(true);
  expect(text()).toContain("Raises everyday items");
});

test("a Catch up card shows when it cannot wait and carries the marks when a bot raised it", async () => {
  const { DecisionCard } = await import("../catch-up/catch-up-card");
  const card = {
    key: "card:c1",
    source: "card",
    id: "c1",
    kind: "bot_ask",
    subjectId: null,
    botId: "b1",
    title: "Pick a logo color",
    detail: "",
    nextAction: "",
    resultLink: null,
    occurrences: 1,
    createdAt: new Date().toISOString(),
    context: {},
    urgency: "now",
    feedback: "useful",
    actions: {
      act: "open_chat",
      actLabel: "Open chat",
      deny: "dismiss",
      denyLabel: "Dismiss",
      input: "none",
    },
  } as never;
  const noop = () => {};
  await mount(
    <DecisionCard
      card={card}
      bot={undefined}
      bots={[]}
      busy={false}
      error={undefined}
      isAdmin={false}
      onAct={noop}
      onDeny={noop}
      onChanged={noop}
      onRecheck={noop}
      onSkip={undefined}
    />,
  );
  expect(text()).toContain("Cannot wait");
  expect(text()).toContain("Worth raising?");
  const useful = [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent === "Useful",
  );
  expect(useful?.getAttribute("aria-pressed")).toBe("true");
});
