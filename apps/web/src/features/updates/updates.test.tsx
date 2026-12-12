import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { upgradeLegacyResult } from "@zetta/core/update-check";
import { setupDom } from "../skills/dom-env";
import type { VersionStatus } from "./updates-api";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const BEHIND: VersionStatus = {
  build: { commit: "54121d6abcde", date: "2026-11-10T12:00:00.000Z" },
  state: "behind",
  latest: { date: "2026-11-12" },
  changes: [
    {
      day: "2026-11-12",
      type: "feat",
      scope: "chat",
      subject: "polls that people vote on",
      sha: "bffe149",
    },
    {
      day: "2026-11-12",
      type: "fix",
      scope: "web",
      subject: "reply reference above the author",
      sha: "0bbea9a",
    },
    { day: "2026-11-11", type: "perf", scope: "", subject: "faster room list", sha: "a34eee8" },
  ],
  checkedAt: "2026-11-16T00:00:00.000Z",
  check: "on",
};
let version: VersionStatus = BEHIND;
let admin = true;
let installation = { updateCheck: "on" };
let updateRefusal: string | undefined;
const requests: string[] = [];
const patches: unknown[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
  if (url.pathname === "/api/identity/status")
    return Response.json({ state: "active", userId: "u1", isAdmin: admin });
  if (url.pathname === "/api/installation/version/check" && init?.method === "POST") {
    version = { ...version, checkedAt: new Date().toISOString() };
    return Response.json(version);
  }
  if (url.pathname === "/api/installation/version/update" && init?.method === "POST") {
    if (updateRefusal)
      return Response.json({ error: { code: updateRefusal, message: "refused" } }, { status: 409 });
    version = { ...version, launcher: { ...version.launcher!, state: "updating" } };
    return Response.json(version);
  }
  if (url.pathname === "/api/installation/version") return Response.json(version);
  if (url.pathname === "/api/installation" && init?.method === "PATCH") {
    patches.push(JSON.parse(String(init.body)));
    installation = { ...installation, ...JSON.parse(String(init.body)) };
    return Response.json(installation);
  }
  if (url.pathname === "/api/installation") return Response.json(installation);
  return Response.json(
    { error: { code: "TEST", message: `unexpected ${url.pathname}` } },
    { status: 500 },
  );
}) as typeof fetch;

const settle = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";

async function mount(ui: ReactNode) {
  requests.length = 0;
  patches.length = 0;
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  await act(async () =>
    createRoot(host as unknown as Element).render(<RouterProvider router={router} />),
  );
  await settle();
  return host;
}
const reset = (over: Partial<VersionStatus> = {}, isAdmin = true) => {
  updateRefusal = undefined;
  version = { ...BEHIND, ...over };
  admin = isAdmin;
  installation = { updateCheck: "on" };
};

test("the version line names the commit and the day of the build", async () => {
  reset();
  const { VersionLine } = await import("./version-line");
  await mount(<VersionLine />);
  expect(text()).toBe("Version 54121d6 · 2026-11-10");
});

test("a build without a stamp reads as an unknown version, and the line is silent when the server cannot answer", async () => {
  reset({ build: null, state: "unknown", latest: null, changes: [] });
  const { VersionLine } = await import("./version-line");
  await mount(<VersionLine />);
  expect(text()).toBe("Version unknown");
});

test("the administrator sees a quiet Update available link while the check says behind", async () => {
  reset();
  const { UpdateMark } = await import("./update-mark");
  const host = await mount(<UpdateMark collapsed={false} />);
  const link = host.querySelector("a")!;
  expect(link.getAttribute("href")).toBe("/update");
  expect(link.textContent).toBe("Update available");
});

test("collapsed, the mark keeps its name for assistive technology", async () => {
  reset();
  const { UpdateMark } = await import("./update-mark");
  const host = await mount(<UpdateMark collapsed />);
  expect(host.querySelector("a")?.getAttribute("aria-label")).toBe("Update available");
});

test("nothing shows when the build is current or the state is unknown", async () => {
  const { UpdateMark } = await import("./update-mark");
  reset({ state: "current", changes: [] });
  expect((await mount(<UpdateMark collapsed={false} />)).querySelector("a")).toBeNull();
  reset({ state: "unknown", latest: null, changes: [] });
  expect((await mount(<UpdateMark collapsed={false} />)).querySelector("a")).toBeNull();
});

test("a member sees nothing and the page never asks the version endpoint on their behalf", async () => {
  reset({}, false);
  const { UpdateMark } = await import("./update-mark");
  const host = await mount(<UpdateMark collapsed={false} />);
  expect(host.querySelector("a")).toBeNull();
  expect(requests).not.toContain("GET /api/installation/version");
});

test("the Update page lists the changes since the build by day, and the one command with a copy button", async () => {
  reset();
  const copied: string[] = [];
  Object.defineProperty(win.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (t: string) => void copied.push(t) },
  });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  const t = text();
  expect(t).toContain("Version 54121d6 · 2026-11-10");
  expect(t).toContain("A newer version is available");
  expect(t).toContain("2026-11-12");
  expect(t).toContain("polls that people vote on");
  expect(t).toContain("Fixed (web): reply reference above the author");
  expect(t).toContain("Faster: faster room list");
  expect(host.querySelectorAll('section[aria-label^="2026-"]')).toHaveLength(2);
  const command = host.querySelector('code[aria-label="Update command"]')!;
  expect(command.textContent).toBe("curl -fsSL https://zettabot.app/install | bash");
  const copy = [...host.querySelectorAll("button")].find((b) => b.textContent === "Copy")!;
  await act(
    async () => void copy.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle();
  expect(copied).toEqual(["curl -fsSL https://zettabot.app/install | bash"]);
});

test("a current build says so and still shows the command", async () => {
  reset({ state: "current", changes: [] });
  const { UpdatePage } = await import("./update-page");
  await mount(<UpdatePage />);
  expect(text()).toContain("You are up to date.");
  expect(text()).not.toContain("What changed since your version");
});

test("an unknown state says why: the check is off, or the build has no stamp", async () => {
  const { UpdatePage } = await import("./update-page");
  reset({ state: "unknown", latest: null, changes: [], check: "off" });
  await mount(<UpdatePage />);
  expect(text()).toContain("The update check is off");
  reset({ build: null, state: "unknown", latest: null, changes: [] });
  await mount(<UpdatePage />);
  expect(text()).toContain("carries no version stamp");
});

test("a member who opens the page is told it is for the administrator", async () => {
  reset({}, false);
  const { UpdatePage } = await import("./update-page");
  await mount(<UpdatePage />);
  expect(text()).toContain("Only the administrator can update this installation.");
  expect(text()).not.toContain("curl");
});

test("the Check for updates setting saves at once, for the administrator only", async () => {
  reset();
  const { UpdateCheckSetting } = await import("../studio/update-check-setting");
  const host = await mount(<UpdateCheckSetting onError={() => {}} />);
  const box = host.querySelector('input[type="checkbox"]') as unknown as HTMLInputElement;
  expect(box.checked).toBe(true);
  expect(box.disabled).toBe(false);
  await act(
    async () => void box.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle();
  expect(patches).toEqual([{ updateCheck: "off" }]);
  expect(text()).toContain("Check for updates");
  expect(text()).toContain("carries nothing about this installation");

  reset({}, false);
  const asMember = await mount(<UpdateCheckSetting onError={() => {}} />);
  expect(
    (asMember.querySelector('input[type="checkbox"]') as unknown as HTMLInputElement).disabled,
  ).toBe(true);
});

test("the setting says when the operator turned the check off for the whole server", async () => {
  reset({ state: "unknown", latest: null, changes: [], check: "off" });
  const { UpdateCheckSetting } = await import("../studio/update-check-setting");
  await mount(<UpdateCheckSetting onError={() => {}} />);
  expect(text()).toContain("turned the check off for the whole server");
});

test("the Catch up card of an update says See the update and leads to the Update page, with no second link", async () => {
  const { DecisionCard } = await import("../catch-up/catch-up-card");
  const { ACTIONS } = await import("@zetta/core/attention-kinds");
  const host = await mount(
    <DecisionCard
      card={{
        key: "card:1",
        source: "card",
        id: "1",
        kind: "update_available",
        subjectId: null,
        botId: null,
        title: "A new version of Zetta is available",
        detail: "Changes were published up to 2026-11-12.",
        nextAction: "Open the update page.",
        resultLink: "/update",
        occurrences: 1,
        createdAt: "2026-11-16T00:00:00.000Z",
        context: {},
        actions: ACTIONS.update_available,
      }}
      bot={undefined}
      bots={[]}
      busy={false}
      error={undefined}
      isAdmin
      onAct={() => {}}
      onDeny={() => {}}
      onChanged={() => {}}
      onRecheck={() => {}}
      onSkip={undefined}
    />,
  );
  const labels = [...host.querySelectorAll("button")].map((b) => b.textContent);
  expect(labels.some((l) => l?.startsWith("See the update"))).toBe(true);
  expect(labels.some((l) => l?.startsWith("Dismiss"))).toBe(true);
  expect(host.querySelector("a")).toBeNull();
});

const HEAD = "a".repeat(40);
const READY = {
  state: "ready",
  kind: "compose",
  head: HEAD,
  remoteHead: "b".repeat(40),
  lastResult: null,
  preview: null,
  progress: null,
} as const;
const press = async (host: Element, label: string) => {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
  await act(
    async () => void button.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle();
};
const labels = (host: Element) => [...host.querySelectorAll("button")].map((b) => b.textContent);

test("a server that does not run under the zetta program says so, and shows the installer command", async () => {
  reset({ launcher: { ...READY, state: "absent", head: null, remoteHead: null } });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain(
    "The zetta program is not running on this server, so it cannot update itself",
  );
  expect(text()).toContain("starts it under the zetta program");
  expect(text()).toContain("zetta start");
  expect(text()).toContain("starts again by itself after a reboot");
  expect(host.querySelector('code[aria-label="Update command"]')!.textContent).toBe(
    "curl -fsSL https://zettabot.app/install | bash",
  );
  expect(labels(host)).not.toContain("Update now");
});

test("a Docker install whose program is off is told to start it, not that it is not installed", async () => {
  reset({ launcher: { ...READY, state: "absent", kind: "compose", head: null, remoteHead: null } });
  const { UpdatePage } = await import("./update-page");
  await mount(<UpdatePage />);
  expect(text()).toContain("The zetta program is not running on this server");
  expect(text()).toContain("zetta start");
});

test("a VPS whose updater is off is told how to start it, and may update from its own computer meanwhile", async () => {
  reset({ launcher: { ...READY, state: "absent", kind: "vps", head: null, remoteHead: null } });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain("The updater on this server is not running");
  expect(text()).toContain("sudo systemctl start zetta-updater");
  expect(text()).toContain("zetta infra bootstrap");
  expect(host.querySelector('code[aria-label="Update command"]')!.textContent).toBe("zetta update");
  expect(text()).not.toContain("curl");
});

test("a VPS whose updater runs gets the same Update now button as any install", async () => {
  reset({ launcher: { ...READY, kind: "vps" } });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(labels(host)).toContain("Update now");
  expect(host.querySelector('code[aria-label="Update command"]')).toBeNull();
});

test("under the program, Update now asks first, then hands the update over and shows it running", async () => {
  reset({ launcher: READY });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).not.toContain("is not running on this server");
  expect(host.querySelector('code[aria-label="Update command"]')).toBeNull();
  await press(host, "Update now");
  // Nothing is sent by the first click: it only asks.
  expect(requests).not.toContain("POST /api/installation/version/update");
  expect(text()).toContain("away for about a minute");
  await press(host, "Update");
  expect(requests).toContain("POST /api/installation/version/update");
  expect(text()).toContain("Updating. Zetta restarts");
  expect(labels(host)).not.toContain("Update now");
});

test("backing out of the question sends nothing", async () => {
  reset({ launcher: READY });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  await press(host, "Update now");
  await press(host, "Cancel");
  expect(requests).not.toContain("POST /api/installation/version/update");
  expect(labels(host)).toContain("Update now");
});

test("a build that is current has nothing to update", async () => {
  reset({ state: "current", changes: [], launcher: READY });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(labels(host)).not.toContain("Update now");
  expect(text()).toContain("You are up to date.");
});

test("while the program updates the server, there is no button to press again", async () => {
  reset({ launcher: { ...READY, state: "updating" } });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain("Updating. Zetta restarts");
  expect(labels(host)).not.toContain("Update now");
});

test("a refused update (one already runs, or the program left) asks the server again instead of trusting the page", async () => {
  reset({ launcher: READY });
  updateRefusal = "LAUNCHER_BUSY";
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  await press(host, "Update now");
  const before = requests.filter((r) => r === "GET /api/installation/version").length;
  await press(host, "Update");
  expect(requests.filter((r) => r === "GET /api/installation/version").length).toBeGreaterThan(
    before,
  );
});

test("Check for updates reads the server again and shows when it last checked", async () => {
  reset({ launcher: READY, checkedAt: null });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain("Not checked yet.");
  await press(host, "Check for updates");
  expect(requests).toContain("POST /api/installation/version/check");
  expect(text()).toContain("Last checked now.");
});

test("with the check off there is nothing to check, and the button is not drawn", async () => {
  reset({ state: "unknown", latest: null, changes: [], check: "off", launcher: READY });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(labels(host)).not.toContain("Check for updates");
});

test("a failed update says where the log is and that the old version keeps running", async () => {
  reset({
    launcher: {
      ...READY,
      lastResult: upgradeLegacyResult({
        outcome: "failed",
        from: "aaaaaaaaaaaa",
        to: "bbbbbbbbbbbb",
        at: new Date().toISOString(),
        logFile: "/srv/zetta/.zetta/update.log",
      }),
    },
  });
  const { UpdatePage } = await import("./update-page");
  await mount(<UpdatePage />);
  expect(text()).toContain("did not finish (aaaaaaaaaaaa to bbbbbbbbbbbb");
  expect(text()).toContain("The old version keeps running");
  expect(text()).toContain("/srv/zetta/.zetta/update.log");
  // It can be tried again.
  expect(labels(win.document.body)).toContain("Update now");
});

test("an update that finished before this page was opened is shown plainly, with no reload to ask for", async () => {
  reset({
    launcher: {
      ...READY,
      lastResult: upgradeLegacyResult({
        outcome: "done",
        from: "aaaaaaaaaaaa",
        to: "bbbbbbbbbbbb",
        at: new Date().toISOString(),
        logFile: "update.log",
      }),
    },
  });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain("Updated from aaaaaaaaaaaa to bbbbbbbbbbbb");
  expect(text()).not.toContain("Reload the page");
  expect(labels(host)).not.toContain("Reload");
});

test("a member never sees the launcher block or the buttons", async () => {
  reset({ launcher: READY }, false);
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(labels(host)).not.toContain("Update now");
  expect(labels(host)).not.toContain("Check for updates");
  expect(requests).not.toContain("GET /api/installation/version");
});
