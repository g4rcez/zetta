import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();

const ROUTINE = "00000000-0000-7000-8000-000000000001";
const WEBHOOK = "00000000-0000-7000-8000-0000000000a1";
const GMAIL = "00000000-0000-7000-8000-0000000000a2";
const calls: { path: string; method: string; body: unknown }[] = [];
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const path = new URL(String(input)).pathname;
  const method = init?.method ?? "GET";
  calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (path === `/api/routines/${ROUTINE}/triggers` && method === "GET")
    return Response.json({
      nextCursor: null,
      items: [
        {
          id: WEBHOOK,
          kind: "webhook",
          filter: {},
          status: "active",
          statusReason: null,
          condition: "only customer complaints",
        },
        {
          id: GMAIL,
          kind: "gmail",
          filter: { query: "from:billing" },
          status: "failing",
          statusReason: "Google is not connected. Connect it in Studio.",
          condition: "",
        },
      ],
    });
  if (path === `/api/routines/${ROUTINE}/triggers` && method === "POST")
    return Response.json(
      { trigger: { id: WEBHOOK, kind: "webhook" }, secret: "zrt_example-secret" },
      { status: 201 },
    );
  if (path === `/api/routines/${ROUTINE}/triggers/test` && method === "POST") {
    const body = JSON.parse(String(init?.body)) as { triggerId?: string };
    return Response.json(
      body.triggerId === WEBHOOK
        ? {
            state: "tested",
            results: [
              {
                eventId: "00000000-0000-7000-8000-0000000000e1",
                receivedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
                excerpt: '{"text":"My order arrived broken"}',
                check: "match",
                outcome: "start",
                reason: "The customer says the order is broken.",
              },
              {
                eventId: "00000000-0000-7000-8000-0000000000e2",
                receivedAt: new Date(Date.now() - 9 * 60_000).toISOString(),
                excerpt: '{"text":"Weekly newsletter"}',
                check: "no_match",
                outcome: "skip",
                reason: "It is a newsletter.",
              },
              {
                eventId: "00000000-0000-7000-8000-0000000000e3",
                receivedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
                excerpt: '{"text":"???"}',
                check: "failed",
                outcome: "start",
                reason: "The condition could not be checked.",
              },
            ],
          }
        : { state: "no_events", results: [] },
    );
  }
  if (path === `/api/routines/${ROUTINE}/triggers/${WEBHOOK}/events` && method === "GET")
    return Response.json({
      nextCursor: null,
      items: [
        {
          id: "00000000-0000-7000-8000-0000000000e2",
          excerpt: '{"text":"Weekly newsletter"}',
          state: "skipped_condition",
          verdict: "no_match",
          reason: "It is a newsletter.",
          receivedAt: new Date(Date.now() - 9 * 60_000).toISOString(),
        },
        {
          id: "00000000-0000-7000-8000-0000000000e4",
          excerpt: '{"text":"Too many"}',
          state: "skipped_limit",
          verdict: "none",
          reason: "Skipped: the limit is 30 runs an hour.",
          receivedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
        },
        {
          id: "00000000-0000-7000-8000-0000000000e1",
          excerpt: '{"text":"My order arrived broken"}',
          state: "started",
          verdict: "unchecked",
          reason: "The condition could not be checked.",
          receivedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
        },
      ],
    });
  if (path === `/api/routines/${ROUTINE}/triggers/${WEBHOOK}` && method === "PUT")
    return Response.json({ trigger: { id: WEBHOOK } });
  return Response.json(
    { error: { code: "TEST", message: `unexpected ${method} ${path}` } },
    { status: 500 },
  );
}) as typeof fetch;

const mount = async (paused: boolean) => {
  const { RoutineTriggers } = await import("./routine-triggers");
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RoutineTriggers routineId={ROUTINE} paused={paused} />
      </QueryClientProvider>,
    ),
  );
  await act(async () => void (await new Promise((ok) => setTimeout(ok, 30))));
  return { host, unmount: () => act(async () => root.unmount()) };
};
const buttons = (host: unknown) =>
  [...(host as HTMLElement).querySelectorAll("button")] as unknown as HTMLButtonElement[];

test("each trigger shows what starts the routine, its state and why it stopped", async () => {
  const { host, unmount } = await mount(false);
  expect(host.textContent).toContain("Webhook");
  expect(host.textContent).toContain("/api/routines/hook/00000000-0000-7000-8000-0000000000a1");
  expect(host.textContent).toContain('A new mail that matches "from:billing"');
  expect(host.textContent).toContain("Stopped");
  expect(host.textContent).toContain("Google is not connected. Connect it in Studio.");
  await unmount();
});

test("a paused routine says its triggers do nothing yet", async () => {
  const { host, unmount } = await mount(true);
  expect(host.textContent).toContain("so its triggers do nothing until you activate it");
  await unmount();
});

test("adding a webhook shows its secret once, with a curl example", async () => {
  const { host, unmount } = await mount(false);
  const addWebhook = buttons(host).find((b) => b.textContent === "Add: Webhook")!;
  await act(async () => addWebhook.click());
  const form = host.querySelector("form") as unknown as HTMLFormElement;
  await act(
    async () =>
      void form.dispatchEvent(
        new win.Event("submit", { bubbles: true, cancelable: true }) as never,
      ),
  );
  await act(async () => void (await new Promise((ok) => setTimeout(ok, 30))));
  expect(
    calls.some((c) => c.method === "POST" && JSON.stringify(c.body) === '{"kind":"webhook"}'),
  ).toBe(true);
  expect(host.textContent).toContain("Copy the secret now. It is not shown again.");
  expect(host.textContent).toContain("Authorization: Bearer zrt_example-secret");
  await unmount();
});

test("a run says what started it", async () => {
  const { runOrigin } = await import("./routine-triggers");
  expect(runOrigin({ trigger: "manual" })).toBe("started by you");
  expect(runOrigin({ trigger: "schedule" })).toBe("scheduled");
  expect(runOrigin({ trigger: "recovery" })).toBe("retried after a failure");
  expect(runOrigin({ trigger: "webhook", event: { order: 1 } })).toBe("started by a webhook");
  expect(runOrigin({ trigger: "event", event: { source: "gmail", subject: "Invoice 42" } })).toBe(
    "new mail: Invoice 42",
  );
  expect(
    runOrigin({
      trigger: "event",
      event: {
        source: "home_assistant",
        name: "Kitchen light",
        entityId: "light.kitchen",
        to: "on",
      },
    }),
  ).toBe("Kitchen light changed to on");
});

test("a very long subject from outside is cut short", async () => {
  const { runOrigin } = await import("./routine-triggers");
  const text = runOrigin({
    trigger: "event",
    event: { source: "gmail", subject: "x".repeat(500) },
  });
  expect(text).toBe(`new mail: ${"x".repeat(80)}…`);
});

const settle = () => act(async () => void (await new Promise((ok) => setTimeout(ok, 30))));
const press = async (host: unknown, label: string, nth = 0) => {
  const hit = buttons(host).filter((b) => b.textContent === label)[nth]!;
  expect(hit).toBeDefined();
  await act(async () => hit.click());
  await settle();
};

test("a trigger shows its condition, and the test says for each recent event whether it would start the routine", async () => {
  const { host, unmount } = await mount(false);
  expect(host.textContent).toContain("Only when: only customer complaints");
  // The trigger without a condition offers to add one.
  expect(buttons(host).some((b) => b.textContent === "Add a condition")).toBe(true);
  await press(host, "Edit condition");
  // The condition is edited in the chat's text box, never in a plain textarea.
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.querySelector(".cm-content")?.textContent).toContain("only customer complaints");
  calls.length = 0;
  await press(host, "Test on recent events");
  expect(calls).toEqual([
    {
      path: `/api/routines/${ROUTINE}/triggers/test`,
      method: "POST",
      body: { triggerId: WEBHOOK, condition: "only customer complaints" },
    },
  ]);
  const results = host.querySelector('[aria-label="Test results"]')!;
  const lines = [...results.querySelectorAll("li")].map((li) => li.textContent ?? "");
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain("Would start");
  expect(lines[0]).toContain("The customer says the order is broken.");
  expect(lines[0]).toContain("My order arrived broken");
  expect(lines[1]).toContain("Would skip");
  expect(lines[1]).toContain("It is a newsletter.");
  expect(lines[2]).toContain("Could not be checked, so it would start");
  expect(results.textContent).toContain("Nothing was started or changed.");
  await unmount();
});

test("a test with no event yet says how to send one", async () => {
  const { host, unmount } = await mount(false);
  await press(host, "Add: Webhook");
  // Nothing to test until a condition is written.
  const test = buttons(host).find((b) => b.textContent === "Test on recent events")!;
  expect(test.disabled).toBe(true);
  await unmount();
  const { ConditionField } = await import("./trigger-condition");
  const box = win.document.createElement("div");
  win.document.body.append(box);
  const root = createRoot(box as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ConditionField
          routineId={ROUTINE}
          kind="gmail"
          target={{ trigger: { kind: "gmail", query: "from:billing" } }}
          value="only invoices"
          onChange={() => {}}
        />
      </QueryClientProvider>,
    ),
  );
  calls.length = 0;
  await press(box, "Test on recent events");
  expect(calls[0]!.body).toEqual({
    trigger: { kind: "gmail", query: "from:billing" },
    condition: "only invoices",
  });
  expect(box.textContent).toContain(
    "No mail has matched this search yet. Send yourself one that matches, wait a minute, then test again.",
  );
  await act(async () => root.unmount());
});

test("the recent events of a trigger say which started the routine and which were skipped, and why", async () => {
  const { host, unmount } = await mount(false);
  await press(host, "Recent events");
  const list = host.querySelector('[aria-label="Recent events"]')!;
  const lines = [...list.querySelectorAll("li")].map((li) => li.textContent ?? "");
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain("Skipped: did not match");
  expect(lines[0]).toContain("Checked: no match");
  expect(lines[0]).toContain("It is a newsletter.");
  expect(lines[1]).toContain("Skipped: run limit");
  expect(lines[2]).toContain("Started the routine");
  expect(lines[2]).toContain("Could not be checked");
  await unmount();
});

test("a run started by several events says how many", async () => {
  const { runOrigin } = await import("./routine-triggers");
  expect(runOrigin({ trigger: "webhook", event: { events: [{ n: 1 }, { n: 2 }] } })).toBe(
    "started by a webhook (2 calls)",
  );
  expect(runOrigin({ trigger: "event", event: { events: [{}, {}, {}] } })).toBe(
    "started by 3 events",
  );
});
