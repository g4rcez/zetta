import { afterAll, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();

const patches: unknown[] = [];
globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
  if (init?.method === "PATCH") patches.push(JSON.parse(String(init.body)));
  return new Response(JSON.stringify({ preferences: { language: "pt-BR" } }), {
    headers: { "content-type": "application/json" },
  });
}) as typeof fetch;

const { PreferencesProvider } = await import("./preferences");
const { LanguagePicker } = await import("./language-picker");
const { ApprovalsSection } = await import("./approvals-section");
const { formatDateTime } = await import("./time-format");
const { relativeTime } = await import("../shared/relative-time");
const { setLanguage } = await import("@/i18n");

afterAll(() => setLanguage("en"));

const wait = (ms = 20) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

test("the account's language is shown, dates included, and another can be picked", async () => {
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <PreferencesProvider>
          <LanguagePicker />
          <ApprovalsSection />
        </PreferencesProvider>
      </QueryClientProvider>,
    ),
  );
  for (let i = 0; i < 50 && !host.textContent?.includes("Idioma"); i++) await wait();

  expect(host.textContent).toContain("Idioma do navegador (English)");
  expect(host.textContent).toContain("Pressionando e segurando (padrão)");
  expect(win.document.documentElement.lang).toBe("pt-BR");
  expect(relativeTime(new Date(0).toISOString(), 0)).toBe("agora");
  expect(formatDateTime("2026-03-09T15:00:00Z", "24h", { month: "long" })).toBe("março");

  const english = [...host.querySelectorAll("label")].find((l) => l.textContent === "English")!;
  await act(async () => english.querySelector("input")!.click());
  for (let i = 0; i < 50 && !host.textContent?.includes("Language"); i++) await wait();
  expect(host.textContent).toContain("Browser language (English)");
  expect(win.document.documentElement.lang).toBe("en");
  await wait(500);
  expect(patches).toContainEqual({ language: "en" });
  await act(async () => root.unmount());
});

test("a file size is written in the person's language", async () => {
  const { formatBytes } = await import("../server-monitor/format");
  await setLanguage("en");
  expect([formatBytes(812), formatBytes(1536)]).toEqual(["812 bytes", "1.5 kB"]);
  await setLanguage("pt-BR");
  expect([formatBytes(812), formatBytes(1536)]).toEqual(["812 bytes", "1,5 kB"]);
});
