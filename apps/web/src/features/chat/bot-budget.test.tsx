import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import { budgetTone, spentPercent, usd } from "./bot-budget";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
afterAll(() => {
  globalThis.Event = realEvent;
});

describe("the numbers", () => {
  test("dollars show cents, and four places under a cent", () => {
    expect(usd(12.5)).toBe("$12.50");
    expect(usd(0)).toBe("$0.00");
    expect(usd(0.0031)).toBe("$0.0031");
  });
  test("the bar never passes full, and an unset budget is empty", () => {
    expect(spentPercent(5, 10)).toBe(50);
    expect(spentPercent(25, 10)).toBe(100);
    expect(spentPercent(5, null)).toBe(0);
  });
  test("calm until the warning, then the warning, then spent", () => {
    expect(budgetTone(5, 10, 80)).toBe("primary");
    expect(budgetTone(8, 10, 80)).toBe("warn");
    expect(budgetTone(10, 10, 80)).toBe("danger");
  });
});

const BOT_ID = "0190aaaa-0000-7000-8000-0000000000e1";
const BOT = {
  id: "0190aaaa-0000-7000-8000-0000000000e1",
  name: "Dev",
  harness: "claude-code",
  canEdit: true,
  kind: "specialist",
} as never;
let view: Record<string, unknown> = {};
let status = 200;
const requests: { method: string; path: string; body: unknown }[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  requests.push({
    method,
    path: url.pathname,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  });
  if (status !== 200)
    return Response.json({ error: { code: "NOT_FOUND", message: "no" } }, { status });
  return Response.json({ budget: view });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
  status = 200;
});
const settle = (ms = 120) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;
const base = { botId: "b", period: "2026-12", warnAtPercent: 80, onLimit: "pause", counted: true };
const notes: string[] = [];

async function mount() {
  const { BotBudget } = await import("./bot-budget");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <BotBudget bot={BOT} notify={(m) => notes.push(m)} />
      </QueryClientProvider>,
    ),
  );
  await settle();
  mounted.push(() => act(async () => root.unmount()));
}
const type = async (name: string, value: string) => {
  const input = win.document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
  });
};

describe("a bot's budget", () => {
  test("shows how much of the month is spent against the limit", async () => {
    view = { ...base, monthlyLimitUsd: 20, spentUsd: 5 };
    await mount();
    expect(text()).toContain("$5.00 of $20.00 spent in 2026-12");
    expect(win.document.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(text()).not.toContain("Paused: the budget");
  });

  test("a spent budget says the bot is paused", async () => {
    view = { ...base, monthlyLimitUsd: 20, spentUsd: 20 };
    await mount();
    expect(text()).toContain("Paused: the budget for this month is spent.");
  });

  test("with warn only, a spent budget does not claim a pause", async () => {
    view = { ...base, monthlyLimitUsd: 20, spentUsd: 25, onLimit: "warn" };
    await mount();
    expect(text()).not.toContain("Paused: the budget");
  });

  test("no budget says so, and what has been spent is still shown", async () => {
    view = { ...base, monthlyLimitUsd: null, spentUsd: 1.5 };
    await mount();
    expect(text()).toContain("This bot has no budget.");
    expect(text()).toContain("$1.50 spent in 2026-12");
    expect(button("Remove the budget")).toBeUndefined();
  });

  test("an engine that reports no cost says the budget cannot count or stop it", async () => {
    view = { ...base, monthlyLimitUsd: 20, spentUsd: 0, counted: false };
    await mount();
    expect(text()).toContain("reports no cost");
    expect(text()).not.toContain("what is left of the month also limits each run");
  });

  test("a Claude Code bot is told the month also limits each run, and that a subscription's cost is notional", async () => {
    view = { ...base, monthlyLimitUsd: 20, spentUsd: 0 };
    await mount();
    expect(text()).toContain("what is left of the month also limits each run");
    expect(text()).toContain("On a subscription account the cost is what the same run would cost");
  });

  test("saving sends the limit, the warning and the choice as numbers and words", async () => {
    view = { ...base, monthlyLimitUsd: null, spentUsd: 0 };
    await mount();
    await type("monthlyLimitUsd", "12.5");
    await type("warnAtPercent", "70");
    await act(async () => {
      win.document.querySelector("form")!.requestSubmit();
    });
    await settle();
    const put = requests.find((r) => r.method === "PUT");
    expect(put?.path).toBe(`/api/bots/${BOT_ID}/budget`);
    expect(put?.body).toEqual({ monthlyLimitUsd: 12.5, warnAtPercent: 70, onLimit: "pause" });
    expect(notes).toContain("Budget saved.");
  });

  test("removing the budget asks the server to delete it", async () => {
    view = { ...base, monthlyLimitUsd: 20, spentUsd: 0 };
    await mount();
    await act(async () => void button("Remove the budget")!.click());
    await settle();
    expect(requests.find((r) => r.method === "DELETE")?.path).toBe(`/api/bots/${BOT_ID}/budget`);
  });

  test("someone who may not see it is told so", async () => {
    status = 404;
    await mount();
    expect(text()).toContain("Only the owner of the bot, or an administrator, can see its budget.");
  });
});
