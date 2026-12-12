// The browser half of sidebar.ts. Runs under Node (not Bun: Playwright's websocket to the browser never connects under Bun), drives
// Helium over the DevTools protocol, and prints one `RESULT {json}` line per check. Do not run it by hand: `bun scripts/e2e/sidebar.ts`.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { firstAccount } from "./onboarding-steps.ts";

type Page = import("playwright-core").Page;

const env = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};
const ORIGIN = env("SIDEBAR_E2E_ORIGIN");
const SHOTS = env("SIDEBAR_E2E_SHOTS");
const CDP = env("SIDEBAR_E2E_CDP");
const ACCOUNT_PASSWORD = env("SIDEBAR_E2E_ACCOUNT_PASSWORD");
const SETUP_KEY = env("SIDEBAR_E2E_SETUP_KEY");
mkdirSync(SHOTS, { recursive: true });

const { chromium } = (await import(
  env("SIDEBAR_E2E_PLAYWRIGHT")
)) as typeof import("playwright-core");

const out = (name: string, result: "pass" | "fail" | "skip", detail = "") =>
  console.log(`RESULT ${JSON.stringify({ name, result, detail })}`);
async function check(name: string, run: () => Promise<string | void>) {
  if (crashed) await freshTab();
  try {
    out(name, "pass", (await run()) || "");
  } catch (e) {
    out(name, "fail", e instanceof Error ? e.message : String(e));
    await shot(`FAIL-${name}`).catch(() => undefined);
  }
}
const assert = (ok: unknown, what: string) => {
  if (!ok) throw new Error(what);
};

const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0]!;
// The first tab, after a pause: a tab opened at once has its first navigation aborted.
await new Promise((r) => setTimeout(r, 3000));
let page: Page = context.pages()[0] ?? (await context.newPage());
page.setDefaultTimeout(30_000);

async function shot(name: string) {
  const file = join(SHOTS, `${name.replace(/[^\w.-]+/g, "-")}.png`);
  await page.screenshot({ path: file, fullPage: false });
  console.log(`SHOT ${file}`);
}

let crashed = false;
function wire(p: Page) {
  p.setDefaultTimeout(30_000);
  p.on("pageerror", (e) => console.log(`[page error] ${e.message.slice(0, 300)}`));
  p.on("console", (m) => {
    if (m.type() === "error") console.log(`[page console] ${m.text().slice(0, 300)}`);
  });
  p.on("dialog", (d) => void d.dismiss());
  p.on("crash", () => {
    crashed = true;
    console.log("[page crashed]");
  });
}
wire(page);
/** A new tab with the same session and window size: a long-lived tab has been killed on this machine under memory pressure. */
async function freshTab() {
  const size = page.viewportSize();
  const old = page;
  page = await context.newPage();
  wire(page);
  if (size) await page.setViewportSize(size);
  crashed = false;
  await old.close().catch(() => undefined);
  await new Promise((r) => setTimeout(r, 1000));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const api = (path: string, method: "GET" | "POST" | "PATCH", data?: unknown) =>
  page.context().request.fetch(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, "content-type": "application/json" },
    ...(data === undefined ? {} : { data }),
  });
/** Opens a page of the app at a window size and waits for the sidebar's own content (the bots list) to be there. */
async function open(width: number, height: number, path = "/tasks") {
  await page.setViewportSize({ width, height });
  await page.goto(`${ORIGIN}${path}`);
  if (width < 768) {
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page.locator("aside").first().waitFor();
  }
  await page.locator('aside [role="tab"]').first().waitFor();
  await page.locator("aside button[data-chat-row], aside a[data-chat-row]").first().waitFor();
  await sleep(700);
}
/** The account's theme is a preference (it wins over the device), so the colour mode is saved there and the next page load applies it. */
const scheme = async (colorScheme: "light" | "dark") => {
  await page.emulateMedia({ colorScheme });
  await api("/api/preferences", "PATCH", { theme: colorScheme });
};

// ---------------------------------------------------------------------------------------------------------------------- account and data
await check("first-run account is created through the real onboarding form", async () => {
  await page.goto(`${ORIGIN}/onboarding`);
  await firstAccount(page, {
    key: SETUP_KEY,
    name: "Sidebar Tester",
    email: "tester@example.invalid",
    password: ACCOUNT_PASSWORD,
  });
});

const BOTS = [
  "Researcher",
  "Writer with a very long name that has to be cut",
  "Ops",
  "Support",
  "Sales",
  "Analyst",
];
await check("bots, chats and rooms are seeded through the API", async () => {
  const ids: string[] = [];
  for (const name of BOTS) {
    const r = await api("/api/bots", "POST", { name, harness: "fixture" });
    assert(r.ok(), `bot ${name}: ${r.status()} ${await r.text()}`);
    ids.push(((await r.json()) as { bot: { id: string } }).bot.id);
  }
  let said = 0;
  for (const id of ids.slice(0, 4)) {
    const r = await api("/api/conversations", "POST", { botId: id });
    if (!r.ok()) continue;
    const conv = ((await r.json()) as { conversation: { id: string } }).conversation.id;
    const sent = await api(`/api/conversations/${conv}/stream`, "POST", {
      content: "Please send the **weekly** numbers when you can",
    });
    await sent.text();
    if (sent.ok()) said++;
  }
  for (const title of [
    "Launch plan",
    "A room whose title is far too long to fit in the sidebar",
    "Weekly sync",
  ]) {
    const r = await api("/api/discussions", "POST", {
      title,
      members: [{ bot: ids[0] }, { bot: ids[2] }],
    });
    assert(r.ok(), `room ${title}: ${r.status()} ${await r.text()}`);
  }
  // A new install starts in Simple navigation, which hides Build: the checks need all of it.
  const p = await api("/api/preferences", "PATCH", { navMode: "full", railWidth: 288 });
  assert(p.ok(), `preferences: ${p.status()} ${await p.text()}`);
  return `${ids.length} bots, ${said} chats with a message, 3 rooms`;
});

// ---------------------------------------------------------------------------------------------------------------------- structure
const PAGES: Record<string, RegExp> = {
  Tasks: /\/tasks/,
  Projects: /\/projects/,
  Routines: /\/routines/,
  Calendar: /\/agenda/,
  Bots: /\/bots/,
  Teams: /\/teams/,
  Organization: /\/organization/,
  People: /\/people/,
  Memory: /\/memory/,
  Skills: /\/skills/,
  Lessons: /\/lessons/,
  Artifacts: /\/artifacts/,
  Plugins: /\/studio\/plugins/,
  Apps: /\/apps/,
  Mail: /\/mail/,
  Studio: /\/studio/,
  Playground: /\/playground/,
  Computer: /\/studio\/computer/,
};

await check("the sidebar is bots, two tabs, All pages and the account", async () => {
  await scheme("light");
  await open(1360, 900);
  const s = await page.evaluate(() => {
    const aside = document.querySelector("aside")!;
    const rows = [...aside.querySelectorAll("button[data-chat-row]")];
    return {
      links: [...aside.querySelectorAll("a")].map((a) => a.getAttribute("href")),
      tabs: [...aside.querySelectorAll('[role="tab"]')].map(
        (t) => `${t.getAttribute("data-tab")}:${t.getAttribute("aria-selected")}`,
      ),
      rows: rows.length,
      heights: [...new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height)))],
      lines: rows.map((r) => r.textContent?.trim().replace(/\s+/g, " ").slice(0, 90)),
      clickable: [...aside.querySelectorAll("a, button")].filter((e) => {
        const style = getComputedStyle(e.closest("span.absolute") ?? e);
        return e.getBoundingClientRect().width > 0 && style.opacity !== "0";
      }).length,
    };
  });
  assert(JSON.stringify(s.tabs) === '["bots:true","rooms:false"]', `tabs: ${s.tabs.join(",")}`);
  assert(
    JSON.stringify(s.links.map((l) => new URL(l!, "http://x").pathname)) === '["/","/catch-up"]',
    `links: ${s.links.join(",")}`,
  );
  assert(s.rows >= BOTS.length, `bot rows: ${s.rows}`);
  assert(JSON.stringify(s.heights) === "[58]", `row heights: ${s.heights.join(",")}`);
  await shot("bots-1360-light");
  return `${s.clickable} clickable items; rows: ${s.lines.join(" | ")}`;
});

await check("the Rooms tab lists the rooms, and a room page opens on that tab", async () => {
  await open(1360, 900);
  await page.locator('aside [role="tab"][data-tab="rooms"]').click();
  const section = page.locator('aside section[aria-label="Rooms"]');
  await section.getByText("Launch plan").waitFor();
  await shot("rooms-1360-light");
  await section.getByText("Launch plan").click();
  await page.waitForURL(/\/rooms\?id=/);
  await page.reload();
  await page.locator('aside [role="tab"][data-tab="rooms"][aria-selected="true"]').waitFor();
});

await check("the search filters the open list and announces the count", async () => {
  await open(1360, 900);
  const input = page.getByRole("searchbox", { name: "Search bots" });
  const status = page.locator('aside p[role="status"]').first();
  await input.fill("sup");
  await sleep(500);
  assert((await status.innerText()) === "1 match", await status.innerText());
  await input.fill("zzz");
  await sleep(500);
  assert((await status.innerText()) === "No matches", "no-match text");
  await page.locator("aside").getByRole("button", { name: "Search everything" }).waitFor();
  await shot("search-no-match");
});

await check("every other page is two clicks away through All pages", async () => {
  for (const [label, url] of Object.entries(PAGES)) {
    await open(1360, 900, "/dashboard");
    await page.locator("aside").getByRole("button", { name: "All pages" }).click();
    await page
      .locator('nav[aria-label="All pages"]')
      .getByRole("link", { name: label, exact: true })
      .click();
    await page.waitForURL(url);
    await sleep(200);
    assert(
      (await page.locator('nav[aria-label="All pages"]').count()) === 0,
      `${label}: the panel stayed open`,
    );
  }
  await open(1360, 900);
  await page.locator("aside").getByRole("button", { name: "All pages" }).click();
  await page.locator('nav[aria-label="All pages"]').waitFor();
  await sleep(400);
  await shot("all-pages-light");
  return `${Object.keys(PAGES).length} pages`;
});

await check("the footer collapses the sidebar in one click and opens it again", async () => {
  await open(1360, 900);
  await page.locator("aside").getByRole("button", { name: "Collapse sidebar" }).click();
  await page.locator("aside").getByRole("button", { name: "Expand sidebar" }).waitFor();
  await sleep(700);
  const rail = await page.evaluate(() => ({
    width: Math.round(document.querySelector("aside")!.getBoundingClientRect().width),
    bots: document.querySelectorAll('aside ul[aria-label="Bots"] > li').length,
  }));
  assert(rail.width === 56 && rail.bots >= BOTS.length, JSON.stringify(rail));
  await shot("rail-light");
  await page.locator("aside").getByRole("button", { name: "Expand sidebar" }).click();
  await page.locator('aside [role="tab"]').first().waitFor();
  await sleep(700);
});

await check("pinning a bot moves it up and hides nobody", async () => {
  await open(1360, 900);
  const rows = page.locator("aside button[data-chat-row]");
  const before = await rows.count();
  await page.locator("aside").getByRole("button", { name: "Actions for Analyst" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Pin to top" }).click();
  await sleep(1200);
  assert((await rows.count()) === before, `rows: ${before} then ${await rows.count()}`);
  const second = await rows.nth(1).innerText();
  assert(second.startsWith("Analyst"), `second row: ${second}`);
  await shot("pinned");
});

/** The first line of every row in a list of the sidebar: the names, top to bottom. */
const titles = (selector: string) =>
  page
    .locator(selector)
    .evaluateAll((rows) => rows.map((r) => r.querySelector("span.truncate")!.textContent!.trim()));
/** Drags one row onto another with a real mouse, in steps, as a hand would. */
async function drag(selector: string, from: number, to: number, shotName?: string) {
  const rows = page.locator(selector);
  const a = (await rows.nth(from).boundingBox())!;
  const b = (await rows.nth(to).boundingBox())!;
  const x = a.x + 60;
  await page.mouse.move(x, a.y + a.height / 2);
  await page.mouse.down();
  const end = b.y + b.height / 2 + (to > from ? 6 : -6);
  for (let i = 1; i <= 24; i++) {
    await page.mouse.move(x, a.y + a.height / 2 + ((end - (a.y + a.height / 2)) * i) / 24);
    await sleep(20);
  }
  if (shotName) await shot(shotName);
  await page.mouse.up();
  await sleep(1500);
}
const moved = <T>(list: T[], from: number, to: number) => {
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
};
const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);

for (const [what, tab, selector, from, to] of [
  ["bot", "bots", 'aside ul[aria-label="Bots"] button[data-chat-row]', 0, 2],
  ["room", "rooms", 'aside ul[aria-label="Rooms"] a[data-chat-row]', 2, 0],
] as const)
  await check(
    `a ${what} is dragged with the mouse to a new place, which is kept, without opening it`,
    async () => {
      await open(1360, 900);
      await page.locator(`aside [role="tab"][data-tab="${tab}"]`).click();
      await page.locator(selector).first().waitFor();
      const before = await titles(selector);
      const url = page.url();
      await drag(selector, from, to, `dragging-${what}`);
      const after = await titles(selector);
      assert(same(after, moved(before, from, to)), `${before.join(",")} -> ${after.join(",")}`);
      assert(page.url() === url, `the drag opened ${page.url()}`);
      await open(1360, 900);
      await page.locator(`aside [role="tab"][data-tab="${tab}"]`).click();
      await page.locator(selector).first().waitFor();
      await sleep(500);
      const reloaded = await titles(selector);
      assert(same(reloaded, after), `after reload: ${reloaded.join(",")}`);
      // The same move by keyboard, twice, with the focus staying on the row.
      await page.locator(selector).first().focus();
      await page.keyboard.press("Alt+ArrowDown");
      await sleep(500);
      await page.keyboard.press("Alt+ArrowDown");
      await sleep(900);
      const keyed = await titles(selector);
      assert(same(keyed, moved(reloaded, 0, 2)), `keyboard: ${keyed.join(",")}`);
      return `${before.join(", ")} -> ${after.join(", ")}`;
    },
  );

await check("screenshots: 1360 dark, 1024 narrow default width, phone, right side", async () => {
  await scheme("dark");
  await open(1360, 900);
  await shot("bots-1360-dark");
  await scheme("light");
  await api("/api/preferences", "PATCH", { railWidth: 224 });
  await open(1024, 768);
  await shot("bots-1024-width224");
  await open(390, 844);
  await shot("bots-390-phone");
  await api("/api/preferences", "PATCH", { railWidth: 288, sidebarSide: "right" });
  await open(1360, 900);
  await shot("bots-right-side");
  await api("/api/preferences", "PATCH", { sidebarSide: "left" });
});

await check("on a phone the page takes taps again however the drawer was closed", async () => {
  const drawer = () => page.locator('[data-component="modal"]');
  const closers: Record<string, () => Promise<unknown>> = {
    "a tap outside": () => page.mouse.click(375, 500),
    Escape: async () => {
      await page.keyboard.press("Escape");
      // A tooltip the mouse click left open on the focused logo takes the first Escape, as layered popups do: the second closes the drawer.
      await sleep(300);
      const open = await page
        .locator('header button[aria-label="Open navigation"]')
        .getAttribute("aria-expanded");
      if (open === "true") await page.keyboard.press("Escape");
    },
    "a bot row": () => drawer().locator("button[data-chat-row], a[data-chat-row]").first().click(),
    "All pages, then a page": async () => {
      await drawer().getByRole("button", { name: "All pages" }).click();
      await page
        .getByRole("navigation", { name: "All pages" })
        .getByRole("link", { name: "Calendar" })
        .click();
    },
    "the account menu, then Preferences": async () => {
      await drawer()
        .getByRole("button", { name: /account menu/ })
        .click();
      await page.getByRole("menuitem", { name: /Preferences/ }).click();
    },
  };
  const seen: string[] = [];
  for (const [how, close] of Object.entries(closers)) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${ORIGIN}/tasks`);
    await page.getByRole("button", { name: "Open navigation" }).click();
    await drawer().waitFor();
    await sleep(500);
    await close();
    // The overlay is a full-screen layer: if it stays (even at opacity 0) nothing under it can be tapped.
    const overlay = page.locator('[data-component="overlay"]');
    const gone = await overlay.waitFor({ state: "detached", timeout: 5000 }).then(
      () => true,
      () => false,
    );
    if (!gone) {
      const stuck = await page.evaluate(() => {
        const o = document.querySelector('[data-component="overlay"]') as HTMLElement | null;
        const m = document.querySelector('[data-component="modal"]') as HTMLElement | null;
        const r = o?.getBoundingClientRect();
        const top = r && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return {
          overlayOpacity: o && getComputedStyle(o).opacity,
          overlayPointerEvents: o && getComputedStyle(o).pointerEvents,
          surfaceStillThere: !!m,
          surfaceTransform: m && getComputedStyle(m).transform,
          navExpanded: document
            .querySelector('header button[aria-label="Open navigation"]')
            ?.getAttribute("aria-expanded"),
          path: location.pathname,
          bodyStyle: document.body.getAttribute("style"),
          animatedInside: [...(o?.querySelectorAll("[style]") ?? [])]
            .filter((e) => /opacity|transform/.test(e.getAttribute("style") ?? ""))
            .map(
              (e) =>
                `${e.tagName.toLowerCase()}${e.getAttribute("data-component") ? `[${e.getAttribute("data-component")}]` : ""}.${(e.getAttribute("class") ?? "").split(" ").slice(0, 2).join(".")} {${e.getAttribute("style")}}`,
            )
            .slice(0, 12),
          floatingPortals: document.querySelectorAll("[data-floating-ui-portal]").length,
          pageAtCentre:
            top && `${top.tagName.toLowerCase()}[${top.getAttribute("data-component") ?? ""}]`,
        };
      });
      // The report keeps 200 characters of a failure: the whole picture goes to the log.
      console.log(`[stuck overlay] ${how}: ${JSON.stringify(stuck, null, 1)}`);
      throw new Error(`${how}: the drawer's overlay is still in the page after 5s`);
    }
    const left = await page.evaluate(() => {
      const hits = (el: Element | null) => {
        if (!el) return "missing";
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return top && el.contains(top)
          ? "reachable"
          : `covered by ${top?.tagName.toLowerCase()}[${top?.getAttribute("data-component") ?? ""}]`;
      };
      const body = document.body.style;
      return {
        locked: `${body.overflow}${body.position}`,
        opener: hits(document.querySelector('header button[aria-label="Open navigation"]')),
        content: hits(document.querySelector("main a, main button, main input")),
        outsideHidden: [...document.querySelectorAll("[inert], [aria-hidden='true']")].filter((e) =>
          e.matches("#app, #app > *, main, header"),
        ).length,
      };
    });
    assert(
      !left.locked &&
        left.opener === "reachable" &&
        left.content !== "missing" &&
        left.content === "reachable" &&
        !left.outsideHidden,
      `${how}: ${JSON.stringify(left)}`,
    );
    // A real click, which Playwright refuses when another element would receive it.
    await page.getByRole("button", { name: "Open navigation" }).click({ timeout: 3000 });
    await drawer().waitFor({ timeout: 3000 });
    seen.push(how);
  }
  return `${seen.length} ways of closing leave the page tappable`;
});

await check("a short window scrolls the list and keeps the footer in reach", async () => {
  await open(1360, 420);
  const m = await page.evaluate(() => {
    const nav = document.querySelector('aside nav[aria-label="Bots"]') as HTMLElement;
    const account = [...document.querySelectorAll("aside button")].find((b) =>
      b.textContent?.includes("account menu"),
    )!;
    return {
      scrolls: nav.scrollHeight > nav.clientHeight,
      accountBottom: Math.round(account.getBoundingClientRect().bottom),
      pageScroll: document.scrollingElement!.scrollHeight > innerHeight,
    };
  });
  assert(m.scrolls && m.accountBottom <= 420 && !m.pageScroll, JSON.stringify(m));
  return JSON.stringify(m);
});

await check("row and button targets are at least 24px", async () => {
  await open(1360, 900);
  const small = await page.evaluate(() =>
    [...document.querySelectorAll("aside a, aside button, aside input")]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && r.height > 0 && (r.width < 24 || r.height < 24))
      .map(
        ({ el, r }) =>
          `${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 20)} ${Math.round(r.width)}x${Math.round(r.height)}`,
      ),
  );
  assert(small.length === 0, `smaller than 24px: ${small.join(" | ")}`);
});

console.log("DONE");
process.exit(0);
