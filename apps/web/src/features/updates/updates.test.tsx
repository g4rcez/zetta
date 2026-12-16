import { afterAll, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  UPDATE_REASON_CODES,
  upgradeLegacyResult,
  type LauncherResult,
  type UpdatePreview,
  type UpdateProgress,
} from "@zetta/core/update-check";
import { waitFor } from "@zetta/core/wait-for";
import { updates as updatesEn } from "@/i18n/locales/en/updates";
import { updates as updatesPt } from "@/i18n/locales/pt-BR/updates";
import { setupDom } from "../skills/dom-env";
import { clearFollow } from "./update-follow";
import { resetLoadedCommit } from "./new-version-notice";
import type { VersionStatus } from "./updates-api";

// Registered before `setupDom`, so it runs before the window goes away: a page left mounted would keep polling and following.
afterAll(async () => {
  await act(async () => mounted?.unmount());
});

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

/** The page mounted by the last `mount`, so the next one can take it down (a live page keeps polling and following). */
let mounted: Root | undefined;
let lastClient: QueryClient | undefined;

async function mount(ui: ReactNode) {
  await act(async () => mounted?.unmount());
  requests.length = 0;
  patches.length = 0;
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  lastClient = client;
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const root = createRoot(host as unknown as Element);
  mounted = root;
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();
  return host;
}
const reset = (over: Partial<VersionStatus> = {}, isAdmin = true) => {
  clearFollow();
  resetLoadedCommit();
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
        urgency: "today",
        feedback: null,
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

// ---- What Update now will do, the steps of a running update, the restart, the last result, the new version -------------------

const sha = (c: string) => c.repeat(40);
const preview = (over: Partial<UpdatePreview> = {}): UpdatePreview => ({
  action: "install",
  code: null,
  running: { commit: sha("d"), date: "2026-11-10T12:00:00.000Z", source: "github" },
  remote: { commit: sha("a"), date: "2026-11-12T09:00:00.000Z" },
  ...over,
});
const withPreview = (p: UpdatePreview | null, kind: "compose" | "vps" = "vps") =>
  reset({ launcher: { ...READY, kind, preview: p } });
const commands = (host: Element) =>
  [...host.querySelectorAll("code[aria-label]")].map((c) => c.textContent);

/** Runs a change of the fake server and waits for the page to show `part`, with no fixed wait. */
const refetch = () =>
  act(
    async () =>
      void (await lastClient!.invalidateQueries({ queryKey: ["installation", "version"] })),
  );
/** Polls the page, letting React apply what is waiting at each look: state set by a timer is queued until the `act` it runs in ends. */
const waitForText = (part: string) =>
  waitFor(
    async () => {
      await act(async () => {});
      return text().includes(part);
    },
    { message: `the page shows "${part}"` },
  );
let reloads = 0;
Object.defineProperty(win.location, "reload", {
  configurable: true,
  value: () => void (reloads += 1),
});

test("Update now says which commit it installs and which one this server runs, and keeps the button", async () => {
  withPreview(preview());
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain(
    "Update now installs commit aaaaaaa (2026-11-12) from GitHub main. This server runs ddddddd (2026-11-10).",
  );
  expect(labels(host)).toContain("Update now");
});

test("Update now with no running commit known still names what it installs", async () => {
  withPreview(preview({ running: null }));
  const { UpdatePage } = await import("./update-page");
  await mount(<UpdatePage />);
  expect(text()).toContain("Update now installs commit aaaaaaa (2026-11-12) from GitHub main.");
  expect(text()).not.toContain("This server runs");
});

test("an install that already runs the newest commit says so and has no button", async () => {
  withPreview(
    preview({
      action: "none",
      code: "UP_TO_DATE",
      running: { commit: sha("a"), date: null, source: "github" },
    }),
  );
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain(
    "Already up to date: this server runs the newest commit of GitHub main (aaaaaaa (2026-11-12)).",
  );
  expect(labels(host)).not.toContain("Update now");
});

test("a server that runs your own clone, newer than GitHub main, says why Update now is refused and shows both ways out", async () => {
  withPreview(
    preview({
      action: "refuse",
      code: "NEVER_BACK",
      running: { commit: sha("d"), date: "2026-11-14T12:00:00.000Z", source: "clone" },
    }),
  );
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain(
    "This server runs a build of your own clone (ddddddd (2026-11-14)), newer than GitHub main (aaaaaaa (2026-11-12)).",
  );
  expect(text()).toContain("would go back in time, so it is refused");
  expect(commands(host)).toEqual(["zetta update", "zetta infra deploy"]);
  expect(labels(host)).not.toContain("Update now");
});

test("a refused update of a release that is not from a clone gives the older-ref command and no clone sentence", async () => {
  withPreview(
    preview({
      action: "refuse",
      code: "NEVER_BACK",
      running: { commit: sha("d"), date: "2026-11-14T12:00:00.000Z", source: "unknown" },
    }),
  );
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain("This server runs newer code (ddddddd (2026-11-14)) than GitHub main");
  expect(text()).not.toContain("your own clone");
  expect(commands(host)).toEqual(["zetta infra deploy --ref <git ref>"]);
  expect(labels(host)).not.toContain("Update now");
});

test("with no comparison yet a VPS says so and keeps today's button; another install says nothing extra", async () => {
  withPreview(null, "vps");
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain("Zetta has not compared with GitHub yet. Check for updates reads it.");
  expect(labels(host)).toContain("Update now");
  withPreview(null, "compose");
  const compose = await mount(<UpdatePage />);
  expect(text()).not.toContain("has not compared with GitHub");
  expect(labels(compose)).toContain("Update now");
});

const PROGRESS: UpdateProgress = {
  startedAt: "2026-11-20T10:00:00.000Z",
  current: "build",
  steps: [
    { name: "preflight", state: "done", ms: 1500 },
    { name: "upload", state: "done", ms: 65_000 },
    { name: "mystery", state: "skipped", ms: 0 },
  ],
};

test("while an update runs the page lists the steps with how long each took and marks the current one", async () => {
  reset({ launcher: { ...READY, state: "updating", progress: PROGRESS } });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  const items = [...host.querySelectorAll('ol[aria-label="Steps of the update"] li')].map(
    (li) => li.textContent,
  );
  expect(items).toEqual([
    "Checking the serverDone2s",
    "Sending the code to the serverDone1m 5s",
    "mysterySkipped0s",
    "Building ZettaIn progress",
  ]);
  expect(host.querySelector('li[aria-current="step"]')?.textContent).toContain("Building Zetta");
  expect(text()).toContain("Zetta restarts");
});

test("the time the update has run ticks on its own", async () => {
  const start = new Date(PROGRESS.startedAt).getTime();
  const { setSystemTime } = await import("bun:test");
  setSystemTime(new Date(start + 5_000));
  try {
    reset({ launcher: { ...READY, state: "updating", progress: PROGRESS } });
    const { UpdatePage } = await import("./update-page");
    await mount(<UpdatePage />);
    expect(text()).toContain("Running for 5s.");
    setSystemTime(new Date(start + 65_000));
    await waitForText("Running for 1m 5s.");
  } finally {
    setSystemTime();
  }
});

const DONE_AT = "2026-11-20T10:05:00.000Z";
const result = (over: Partial<LauncherResult> = {}): LauncherResult => ({
  outcome: "done",
  from: "aaaaaaaaaaaa",
  to: "bbbbbbbbbbbb",
  at: DONE_AT,
  logFile: "/srv/zetta/.zetta/update.log",
  reason: null,
  startedAt: "2026-11-20T10:00:00.000Z",
  finishedAt: DONE_AT,
  steps: [
    { name: "build", state: "done", ms: 12_000 },
    { name: "migrate", state: "failed", ms: 3000 },
  ],
  logTail: ["building...", "migration 0042 failed"],
  ...over,
});
/** Presses Update now and Update, and leaves the page following the update. */
async function startUpdate(host: Element) {
  await press(host, "Update now");
  await press(host, "Update");
}

test("after Update now the restarted server's silence reads as restarting, never as a missing program", async () => {
  reset({ launcher: READY });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  await startUpdate(host);
  expect(text()).toContain("Updating. Zetta restarts");
  version = { ...version, launcher: { ...READY, state: "absent", head: null, remoteHead: null } };
  await refetch();
  await waitForText("Zetta is restarting. This page reconnects by itself.");
  expect(text()).not.toContain("is not running on this server");
  expect(host.querySelector('code[aria-label="Update command"]')).toBeNull();
});

test("when the update ends with a new build the page reloads into it, once", async () => {
  reset({ launcher: READY });
  reloads = 0;
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  await startUpdate(host);
  version = {
    ...version,
    build: { commit: "99999999abcd", date: "2026-11-20T10:04:00.000Z" },
    launcher: { ...READY, lastResult: result() },
  };
  await refetch();
  await waitFor(() => reloads === 1, { message: "the page reloaded" });
  await refetch();
  await refetch();
  expect(reloads).toBe(1);
});

test("a failed or an unchanged update does not reload the page, it shows how it ended", async () => {
  const { UpdatePage } = await import("./update-page");
  for (const outcome of ["failed", "unchanged"] as const) {
    reset({ launcher: READY });
    reloads = 0;
    const host = await mount(<UpdatePage />);
    await startUpdate(host);
    version = {
      ...version,
      // Even if the server runs another build by then (a restart), only a "done" result reloads the page.
      build: { commit: "99999999abcd", date: "2026-11-20T10:04:00.000Z" },
      launcher: {
        ...READY,
        lastResult: result({
          outcome,
          reason:
            outcome === "failed"
              ? { code: "BUILD", text: "The build ended with an error." }
              : { code: "UP_TO_DATE", text: "Already on the newest version." },
        }),
      },
    };
    await refetch();
    await waitForText(outcome === "failed" ? "The build failed" : "Already up to date");
    expect(reloads).toBe(0);
    expect(labels(host)).not.toContain("Update");
  }
});

test("a done result of the same build does not reload, it asks for a reload by hand", async () => {
  reset({ launcher: READY });
  reloads = 0;
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  await startUpdate(host);
  version = { ...version, launcher: { ...READY, lastResult: result() } };
  await refetch();
  await waitForText("Reload the page to use the new version.");
  expect(reloads).toBe(0);
  expect(labels(host)).toContain("Reload");
});

test("the last result of a done update shows the times, the steps, the end of the log and where the whole log is", async () => {
  reset({ launcher: { ...READY, lastResult: result() } });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain("Updated from aaaaaaaaaaaa to bbbbbbbbbbbb");
  expect(text()).toContain("Took 5m");
  const rows = [...host.querySelectorAll('table[aria-label="Steps"] tbody tr')].map(
    (tr) => tr.textContent,
  );
  expect(rows).toEqual(["Building ZettaDone12s", "Migrating the databaseFailed3s"]);
  const log = host.querySelector('pre[aria-label="The end of the update log"]')!;
  expect(log.textContent).toBe("building...\nmigration 0042 failed");
  expect(log.className).toContain("max-h-64");
  expect(log.className).toContain("overflow-auto");
  expect(text()).toContain("Show the end of the log");
  expect(text()).toContain(
    "The whole log is /srv/zetta/.zetta/update.log on the computer that runs Zetta.",
  );
  const time = host.querySelector("time[title]")!;
  expect(time.getAttribute("datetime")).toBeTruthy();
});

test("an unchanged update says it was already up to date and why", async () => {
  reset({
    launcher: {
      ...READY,
      lastResult: result({
        outcome: "unchanged",
        reason: { code: "UP_TO_DATE", text: "Already on the newest version." },
        steps: [],
        logTail: [],
      }),
    },
  });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain("Already up to date");
  expect(host.querySelector("table")).toBeNull();
});

test("every reason code has a title in both languages, and a failed update shows the title of its code", async () => {
  expect(Object.keys(updatesEn.result.reason).sort()).toEqual([...UPDATE_REASON_CODES].sort());
  expect(Object.keys(updatesPt.result.reason).sort()).toEqual([...UPDATE_REASON_CODES].sort());
  const { UpdatePage } = await import("./update-page");
  for (const code of UPDATE_REASON_CODES) {
    reset({
      launcher: {
        ...READY,
        lastResult: result({ outcome: "failed", reason: { code, text: `Detail of ${code}.` } }),
      },
    });
    await mount(<UpdatePage />);
    expect(text()).toContain(updatesEn.result.reason[code]);
    expect(text()).toContain(`Detail of ${code}.`);
    expect(text()).toContain("The old version keeps running");
  }
});

test("a result of the old shape, with no steps and no log, shows no empty sections", async () => {
  reset({
    launcher: {
      ...READY,
      lastResult: upgradeLegacyResult({
        outcome: "done",
        from: "aaaaaaaaaaaa",
        to: "bbbbbbbbbbbb",
        at: DONE_AT,
        logFile: "update.log",
      }),
    },
  });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  expect(text()).toContain("Updated from aaaaaaaaaaaa to bbbbbbbbbbbb");
  expect(host.querySelector("table")).toBeNull();
  expect(host.querySelector("pre")).toBeNull();
  expect(text()).not.toContain("Show the end of the log");
  expect(text()).not.toContain("Took");
});

// ---- The notice in every tab -------------------------------------------------------------------------------------------------

const BUILD_A = { commit: "aaaaaaa1111", date: "2026-11-10T12:00:00.000Z" };
const BUILD_B = { commit: "bbbbbbb2222", date: "2026-11-20T12:00:00.000Z" };

test("a tab that loaded one build shows a Reload bar when the server answers with another", async () => {
  reset({ build: BUILD_A });
  reloads = 0;
  const { NewVersionNotice } = await import("./new-version-notice");
  const host = await mount(<NewVersionNotice />);
  expect(text()).not.toContain("A new version of Zetta is running");
  version = { ...version, build: BUILD_B };
  await refetch();
  await waitForText("A new version of Zetta is running. Reload to use it.");
  // It does not reload by itself.
  expect(reloads).toBe(0);
  await press(host, "Reload");
  expect(reloads).toBe(1);
});

test("the same build, a build with no stamp, and a first answer without a stamp show nothing", async () => {
  const { NewVersionNotice } = await import("./new-version-notice");
  reset({ build: BUILD_A });
  await mount(<NewVersionNotice />);
  await refetch();
  expect(text()).not.toContain("A new version of Zetta is running");

  reset({ build: null });
  await mount(<NewVersionNotice />);
  await refetch();
  expect(text()).not.toContain("A new version of Zetta is running");

  // The first answer carried no stamp: a stamp that shows up later is not a change of version.
  version = { ...version, build: BUILD_B };
  await refetch();
  expect(text()).not.toContain("A new version of Zetta is running");
});

test("a member who is not the administrator sees the bar too", async () => {
  reset({ build: BUILD_A }, false);
  const { NewVersionNotice } = await import("./new-version-notice");
  await mount(<NewVersionNotice />);
  version = { ...version, build: BUILD_B };
  await refetch();
  await waitForText("A new version of Zetta is running");
});

test("an exact preview wins over the changelog verdict: refuse and none hide it, no preview keeps it, off still shows", async () => {
  const { UpdatePage } = await import("./update-page");
  const behind = "A newer version is available";
  for (const p of [
    preview({ action: "refuse", code: "NEVER_BACK" }),
    preview({ action: "none", code: "UP_TO_DATE" }),
  ]) {
    withPreview(p);
    await mount(<UpdatePage />);
    expect(text()).not.toContain(behind);
  }
  reset({ launcher: { ...READY, preview: null } });
  await mount(<UpdatePage />);
  expect(text()).toContain(behind);
  reset({
    state: "unknown",
    latest: null,
    changes: [],
    check: "off",
    launcher: { ...READY, preview: preview({ action: "none", code: "UP_TO_DATE" }) },
  });
  await mount(<UpdatePage />);
  expect(text()).toContain("The update check is off");
});

test("an unchanged UP_TO_DATE result says it once, another reason keeps its sentence", async () => {
  const { UpdatePage } = await import("./update-page");
  reset({
    launcher: {
      ...READY,
      lastResult: result({
        outcome: "unchanged",
        reason: { code: "UP_TO_DATE", text: "Already up to date" },
        steps: [],
        logTail: [],
      }),
    },
  });
  await mount(<UpdatePage />);
  expect(text().split("Already up to date").length - 1).toBe(1);
  reset({
    launcher: {
      ...READY,
      lastResult: result({
        outcome: "unchanged",
        reason: { code: "BUSY", text: "Another update was running." },
        steps: [],
        logTail: [],
      }),
    },
  });
  await mount(<UpdatePage />);
  expect(text()).toContain("Another update was running.");
});

test("a step name wraps instead of truncating", async () => {
  reset({ launcher: { ...READY, state: "updating", progress: PROGRESS } });
  const { UpdatePage } = await import("./update-page");
  const host = await mount(<UpdatePage />);
  const rows = [
    ...host.querySelectorAll('ol[aria-label="Steps of the update"] li > span:first-child'),
  ];
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.className).not.toContain("truncate");
    expect(row.className).toContain("break-words");
    expect(row.className).toContain("min-w-0");
  }
});
