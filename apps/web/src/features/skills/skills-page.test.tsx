import { expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "./dom-env";

const win = setupDom();

const BOT = "00000000-0000-7000-8000-000000000001";
const SKILL = "00000000-0000-7000-8000-0000000000a1";
const PENDING = "00000000-0000-7000-8000-0000000000a2";
const SHA = "1234567890abcdef1234567890abcdef12345678";
const posts: { path: string; body: unknown }[] = [];
const api = (path: string, method: string, body: unknown) => {
  if (method === "POST") posts.push({ path, body });
  if (path === "/api/skills/summary?scope=mine") return { total: 2, owned: 2, github: 1 };
  if (path === "/api/skills/summary?scope=all") return { total: 1, owned: 0, github: 0 };
  if (path === "/api/skills?scope=mine")
    return {
      nextCursor: null,
      items: [
        {
          id: SKILL,
          ownerUserId: "me",
          ownerName: "Me",
          name: "release-notes",
          description: "Write release notes",
          source: "manual",
          sourceRepo: null,
          sourcePath: null,
          sourceRef: null,
          version: 1,
          filesStatus: "complete",
          fileCount: 2,
          createdAt: "2026-11-02T00:00:00Z",
          updatedAt: "2026-11-02T00:00:00Z",
          botIds: [BOT],
        },
        {
          id: PENDING,
          ownerUserId: "me",
          ownerName: "Me",
          name: "from-hub",
          description: "Installed before folders were kept",
          source: "github",
          sourceRepo: "acme/skills",
          sourcePath: "skills/from-hub/SKILL.md",
          sourceRef: SHA,
          version: 1,
          filesStatus: "pending",
          createdAt: "2026-11-02T00:00:00Z",
          updatedAt: "2026-11-02T00:00:00Z",
          botIds: [],
        },
      ],
    };
  if (path === `/api/skills/${SKILL}`)
    return {
      skill: {
        id: SKILL,
        name: "release-notes",
        description: "Write release notes",
        body: "Steps",
        version: 1,
        files: [
          { path: "scripts/build.py", size: 37, mode: "executable" },
          { path: "assets/logo.png", size: 2048, mode: "file" },
        ],
      },
    };
  if (path === "/api/skills?scope=all")
    return {
      nextCursor: null,
      items: [
        {
          id: SKILL,
          ownerUserId: "someone-else",
          ownerName: "Ana",
          name: "their-skill",
          description: "Another person's skill",
          source: "manual",
          sourceRepo: null,
          sourcePath: null,
          sourceRef: null,
          version: 1,
          filesStatus: "complete",
          createdAt: "2026-11-02T00:00:00Z",
          updatedAt: "2026-11-02T00:00:00Z",
          botIds: [],
        },
      ],
    };
  if (path === "/api/skills/market/suggestions")
    return {
      items: [{ repo: "acme/skills", blurb: "Acme's skills.", trust: "trusted" }],
      nextCursor: null,
    };
  if (path === "/api/skills/market/repo?source=acme%2Fskills")
    return {
      repo: "acme/skills",
      ref: SHA,
      truncated: false,
      trust: "trusted",
      skills: [
        {
          name: "pdf",
          path: "skills/pdf/SKILL.md",
          description: "Make PDFs",
          warnings: [],
          files: { count: 3, bytes: 61440 },
          installedId: null,
        },
        {
          name: "interview-me",
          path: "skills/interview-me/SKILL.md",
          description: "Interview the user",
          warnings: [],
          files: { count: 0, bytes: 0 },
          installedId: null,
        },
        {
          name: "old",
          path: "skills/old/SKILL.md",
          description: "Already here",
          warnings: [],
          files: { count: 1, bytes: 100 },
          installedId: SKILL,
        },
        {
          name: "unsafe",
          path: "skills/unsafe/SKILL.md",
          description: "Bad",
          warnings: ["shell_injection"],
          files: { count: 0, bytes: 0 },
          installedId: null,
        },
        {
          name: "huge",
          path: "skills/huge/SKILL.md",
          description: "Ships a big video",
          warnings: ["files_too_large"],
          files: { count: 0, bytes: 0 },
          installedId: null,
        },
      ],
    };
  if (path === "/api/skills/market/install")
    return (body as { paths: string[] }).paths.includes("skills/old/SKILL.md")
      ? {
          installed: [],
          attached: [{ id: SKILL, name: "old", botIds: [BOT] }],
          failed: [],
          attachError: null,
        }
      : {
          installed: [{ id: SKILL, name: "pdf", botIds: [BOT] }],
          attached: [],
          failed: [],
          attachError: null,
        };
  throw new Error(`unexpected ${method} ${path}`);
};
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  const path = `${url.pathname}${url.search}`;
  const answered = answerBots(
    url,
    [{ id: BOT, name: "Da Vinci", kind: "specialist", canEdit: true }],
    { method: init?.method },
  );
  if (answered) return answered;
  try {
    return Response.json(
      api(path, init?.method ?? "GET", init?.body ? JSON.parse(String(init.body)) : undefined),
    );
  } catch (e) {
    return Response.json(
      { error: { code: "TEST", message: (e as Error).message } },
      { status: 500 },
    );
  }
}) as typeof fetch;

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const buttons = () => [...win.document.querySelectorAll("button")];
const press = async (label: string, nth = 0) => {
  const b = buttons().filter((x) => x.textContent?.trim() === label)[nth];
  if (!b) throw new Error(`no button "${label}" #${nth} in: ${win.document.body.textContent}`);
  await act(async () => void b.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));
  await settle();
};
const click = async (el: HTMLInputElement) => {
  await act(
    async () => void el.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle();
};
const text = () => win.document.body.textContent ?? "";
/** The page reads its bots by id once the skills name them, so a name shows a moment after the rest: wait for it. */
const until = async (there: () => boolean) => {
  for (let i = 0; i < 100 && !there(); i++) await settle();
};

/** Each time the header's New skill button was pressed. */
const opened: number[] = [];
type Search = import("./skills-search").SkillsSearch;
/** The page in a stand-in for the router: the address is the state, and every change to it is recorded. */
const mount = async (initial: Search, isAdmin = false) => {
  const { SkillsPage } = await import("./skills-page");
  const { withSearch } = await import("./skills-search");
  const { useState } = await import("react");
  const changes: { search: Search; replace: boolean }[] = [];
  function Address() {
    const [search, setAddress] = useState<Search>(initial);
    return (
      <SkillsPage
        userId="me"
        onNew={() => void opened.push(1)}
        isAdmin={isAdmin}
        search={search}
        setSearch={(patch, options) => {
          const next = withSearch(search, patch);
          changes.push({ search: next, replace: options?.replace ?? false });
          setAddress(next);
        }}
      />
    );
  }
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Address />
      </QueryClientProvider>,
    ),
  );
  await settle();
  return { changes, unmount: () => act(async () => root.unmount()) };
};

test("the page lists my skills with the bots that use them, and the marketplace installs only the skills that were chosen", async () => {
  const { changes, unmount } = await mount({});

  expect(text()).toContain("release-notes");
  expect(text()).toContain("Write release notes");
  await until(() => text().includes("Da Vinci"));
  expect(text()).toContain("Da Vinci");
  expect(text()).not.toContain("Show every person's skills");

  // Choosing the tab and a repository goes into the address.
  await press("Marketplace");
  expect(changes.at(-1)).toEqual({ search: { tab: "market" }, replace: false });
  expect(text()).toContain("acme/skills");
  expect(text()).toContain("Trusted");
  await press("acme/skillsTrustedAcme's skills.");
  expect(changes.at(-1)).toEqual({ search: { tab: "market", q: "acme/skills" }, replace: false });
  expect(text()).toContain("5 skills");

  // Only the unsafe skill cannot be chosen: an installed one can, to bring it to more bots. The rest are chosen one by one or all at once.
  const box = (name: string) =>
    win.document.querySelector(`input[aria-label="${name}"]`) as unknown as HTMLInputElement;
  expect(box("unsafe").disabled).toBe(true);
  expect(text()).toContain("It runs shell commands when it loads");
  // A skill with files says how many and how big; one over the limit says why it cannot be chosen.
  expect(text()).toContain("3 files · 60 kB");
  expect(text()).toContain("1 file · 100 bytes");
  expect(box("huge").disabled).toBe(true);
  expect(text()).toContain(
    "Its other files are too large: over 1 MB for one file, 200 files or 4 MB in all.",
  );
  expect(box("old").disabled).toBe(false);
  expect(buttons().find((b) => b.textContent?.trim() === "Install")?.disabled).toBe(true);

  await click(box("pdf"));
  await settle();
  expect(buttons().some((b) => b.textContent?.trim() === "Install 1 skill")).toBe(true);
  await press("Select all");
  expect(buttons().some((b) => b.textContent?.trim() === "Install 3 skills")).toBe(true);
  await press("Clear");
  await click(box("interview-me"));
  await settle();

  await press("Install 1 skill");
  expect(posts.at(-1)).toEqual({
    path: "/api/skills/market/install",
    body: { source: "acme/skills", sha: SHA, paths: ["skills/interview-me/SKILL.md"], botIds: [] },
  });
  expect(text()).toContain("Installed 1 skill.");

  // A skill that is already installed can be chosen to bring it to a bot: a bot has to be picked first, and nothing is installed again.
  await click(box("old"));
  expect(
    buttons().find((b) => b.textContent?.trim() === "Add 1 skill to these bots")?.disabled,
  ).toBe(true);
  await click(box("Da Vinci"));
  await press("Add 1 skill to these bots");
  expect(posts.at(-1)).toEqual({
    path: "/api/skills/market/install",
    body: { source: "acme/skills", sha: SHA, paths: ["skills/old/SKILL.md"], botIds: [BOT] },
  });
  expect(text()).toContain("Brought 1 skill that you already had to the chosen bots.");
  expect(text()).not.toContain("Installed 1 skill. Brought");
  await unmount();
});

test("a page opened from its address shows the same view: the tab, the results and the filter come from the URL", async () => {
  const { unmount } = await mount({ tab: "market", q: "acme/skills", filter: "pdf" });
  // No click: the results are read from `q`, and only the skills matching `filter` are listed.
  expect(text()).toContain("5 skills");
  expect(text()).toContain("Make PDFs");
  expect(text()).toContain("pdf");
  expect(text()).not.toContain("interview-me");
  await unmount();
});

test("an admin opened with scope=all sees everyone's skills", async () => {
  const { unmount } = await mount({ scope: "all" }, true);
  expect(text()).toContain("Everyone's skills");
  expect(text()).toContain("their-skill");
  expect(text()).toContain("Ana");
  await unmount();
});

test("a skill with files lists them on request, with sizes and the executable mode; one still waiting for its files says so", async () => {
  const { unmount } = await mount({});
  expect(text()).toContain("Its other files are not downloaded from GitHub yet.");
  expect(text()).not.toContain("scripts/build.py");
  await press("2 files next to SKILL.md");
  expect(text()).toContain("scripts/build.py");
  expect(text()).toContain("37 bytes");
  expect(text()).toContain("executable");
  expect(text()).toContain("assets/logo.png");
  expect(text()).toContain("2 kB");
  await unmount();
});

test("the bot filter comes from the address and lists each bot with what it is for", async () => {
  // The library builds `new Event("change")` from the global, and happy-dom only takes its own Event class.
  const realEvent = globalThis.Event;
  globalThis.Event = win.Event as unknown as typeof Event;
  const { unmount } = await mount({ bot: BOT });
  const box = win.document.querySelector(
    '[role="search"] [role="combobox"]',
  ) as unknown as HTMLInputElement;
  // Nothing was clicked: the filter shows the bot that the address names.
  await until(() => box.value === "Da Vinci");
  expect(box.value).toBe("Da Vinci");
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      box.dispatchEvent(new win.MouseEvent(type, { bubbles: true, button: 0 }) as unknown as Event);
  });
  await settle();
  const shown = [...win.document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  expect(shown).toEqual(["Da VinciSpecialist"]);
  globalThis.Event = realEvent;
  await unmount();
});

test("the header has a New skill button, and the page no longer opens with the form: the list comes first", async () => {
  opened.length = 0;
  const { unmount } = await mount({});
  await until(() => text().includes("release-notes"));
  const button = [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "New skill",
  );
  expect(button).toBeDefined();
  // The form's own fields and its Save button live on the new page now.
  expect(text()).not.toContain("Save skill");
  await act(
    async () => void button!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  expect(opened).toEqual([1]);
  await unmount();
});
