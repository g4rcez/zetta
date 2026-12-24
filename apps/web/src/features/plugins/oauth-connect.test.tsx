import { waitFor } from "@zetta/core/wait-for";
import { afterAll, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
const calls: { path: string; method: string; scope: string | null }[] = [];
const realFetch = globalThis.fetch;
let finished = false;
afterAll(() => void (finished = true));
const fake = (async (input: URL | Request | string, init?: RequestInit) => {
  if (finished) return (globalThis.fetch === fake ? realFetch : globalThis.fetch)(input, init);
  const url = new URL(input instanceof Request ? input.url : String(input));
  calls.push({
    path: url.pathname,
    method: init?.method ?? "GET",
    scope: url.searchParams.get("scope"),
  });
  if (url.pathname.endsWith("/connect"))
    return Response.json({ authorizeUrl: "https://www.canva.com/api/oauth/authorize?x=1" });
  return Response.json({});
}) as typeof fetch;
globalThis.fetch = fake;

const { OAuthConnect, CUSTOM_OAUTH } = await import("./oauth-connect");
const { PluginScopeProvider } = await import("./plugins-api");

async function mount(props: Record<string, unknown>, scope: "mine" | "team" = "mine") {
  win.document.body.replaceChildren();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as never);
  await act(async () =>
    root.render(
      <PluginScopeProvider value={scope}>
        <OAuthConnect
          pluginId="canva"
          name="Canva"
          onChanged={() => {}}
          onError={() => {}}
          {...props}
        />
      </PluginScopeProvider>,
    ),
  );
  return { host: host as unknown as HTMLElement, root };
}

test("a plugin with its own panel is left alone; Canva uses this one", () => {
  expect(CUSTOM_OAUTH.has("google")).toBe(true);
  expect(CUSTOM_OAUTH.has("canva")).toBe(false);
});

test("not connected: Connect asks the server for the consent page and goes there", async () => {
  const went: string[] = [];
  win.location.assign = ((u: string) => void went.push(u)) as never;
  const { host, root } = await mount({});
  expect(host.textContent).toContain("Not connected");
  await act(async () => {
    [...host.querySelectorAll("button")].find((b) => b.textContent === "Connect Canva")!.click();
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(calls.some((c) => c.path.endsWith("/plugins/canva/connect") && c.method === "POST")).toBe(
    true,
  );
  expect(went).toEqual(["https://www.canva.com/api/oauth/authorize?x=1"]);
  await act(async () => root.unmount());
});

test("connected: it names the account and offers Disconnect", async () => {
  const { host, root } = await mount({
    probe: { status: { state: "connected", info: { account: "Demo" } } },
  });
  expect(host.textContent).toContain("Connected as Demo.");
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Disconnect"]);
  await act(async () => root.unmount());
});

test("a server the person signs in to: no keys are asked for, and the panel says what a bot may do unasked", async () => {
  const { host, root } = await mount({ pluginId: "neon", name: "Neon", setup: "sign-in" });
  expect(host.textContent).toContain("Neon opens, you sign in there");
  expect(host.textContent).not.toContain("client ID");
  expect(host.textContent).toContain("without an approval card");
  await act(async () => root.unmount());
});

test("on the team's page, Connect and Disconnect act on the team's configuration", async () => {
  win.location.assign = (() => {}) as never;
  const press = async (props: Record<string, unknown>) => {
    calls.length = 0;
    const { host, root } = await mount(props, "team");
    await act(async () => {
      host.querySelector("button")!.click();
      await waitFor(() => calls.length > 0);
    });
    await act(async () => root.unmount());
    return calls[0];
  };
  expect(await press({})).toMatchObject({ path: "/api/plugins/canva/connect", scope: "team" });
  expect(await press({ probe: { status: { state: "connected" } } })).toMatchObject({
    path: "/api/plugins/canva/disconnect",
    scope: "team",
  });
});

test("a sign-in that came back with an error is said, on that plugin only", async () => {
  win.happyDOM.setURL(
    "https://zetta.example.invalid/plugins/neon?plugin=neon&status=error&reason=ACCESS_DENIED",
  );
  try {
    const neon = await mount({ pluginId: "neon", name: "Neon", setup: "sign-in" });
    expect(neon.host.textContent).toContain("The Neon sign-in did not finish.");
    await act(async () => neon.root.unmount());
    const other = await mount({});
    expect(other.host.textContent).not.toContain("did not finish");
    await act(async () => other.root.unmount());
  } finally {
    win.happyDOM.setURL("about:blank");
  }
});

test("connected with a pasted key: the sign-in is offered beside it, and nothing offers to drop the key", async () => {
  const probe = { status: { state: "connected", info: { via: "key" } } };
  const { host, root } = await mount({
    pluginId: "posthog",
    name: "PostHog",
    setup: "sign-in",
    probe,
  });
  expect(host.textContent).toContain("Connected with a saved key.");
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "Connect PostHog",
  ]);
  await act(async () => root.unmount());
});
