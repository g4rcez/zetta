// The Drive and documents edited together in a real browser (needs `docs/demo/computer/stack.sh up`).
//  1. The Drive page: a folder, an upload, a rename, the trash and restore, in a real Chromium against the real server.
//  2. A document in two tabs of one person: what is typed in one shows in the other through the real socket and the real CodeMirror
//     binding, two people typing at once both keep their text, where the other tab is shows, a reload keeps the text, and the file
//     holds the text a few seconds after the last edit.
//   bun scripts/e2e/drive-browser.ts        (SHOTS=<folder> keeps screenshots)
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  API_PORT,
  ORIGIN,
  STATE,
  browserOptions,
  loadChromium,
} from "../../docs/demo/computer/lib.ts";
import { createReport } from "./report";

const report = createReport(
  "drive-browser",
  "Drive and documents edited together: a real browser against the real server",
);
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

/** Runs in the page: sends the document socket straight to the API (see the note at the end of the file). */
const patchSocket = (apiPort: number) => {
  const Real = window.WebSocket;
  const Patched = function (this: unknown, url: string | URL, protocols?: string | string[]) {
    const text = String(url);
    const direct = text.includes("/api/drive/")
      ? text.replace(/^wss:\/\/[^/]+/, `ws://localhost:${apiPort}`)
      : text;
    return new Real(direct, protocols);
  } as unknown as typeof WebSocket;
  Patched.prototype = Real.prototype;
  Object.assign(Patched, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  window.WebSocket = Patched;
};

if (!existsSync(STATE))
  report.skip(
    "Drive in Chromium",
    "the demo stack is not up (run docs/demo/computer/stack.sh up first)",
  );
else {
  const browser = await (await loadChromium()).launch();
  try {
    const context = await browser.newContext({ ...browserOptions, storageState: STATE });
    // The demo's HTTPS dev server cannot carry a WebSocket in headless Chromium (its own hot-reload socket fails the same way), so the
    // page's document socket goes to the API directly: same host, so the session cookie goes with it, and the page's own origin is sent.
    await context.addInitScript(patchSocket, API_PORT);
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const shot = async (p: typeof page, name: string) => {
      if (SHOTS) await p.screenshot({ path: join(SHOTS, `${name}.png`) });
    };
    const stamp = Date.now().toString(36);
    // CodeMirror's own shortcuts: start and end of the document, and undo, differ on a Mac.
    const mac = process.platform === "darwin";
    const KEY = {
      start: mac ? "Meta+ArrowUp" : "Control+Home",
      end: mac ? "Meta+ArrowDown" : "Control+End",
      undo: "ControlOrMeta+z",
    };

    // 1. The Drive page.
    await page.goto(`${ORIGIN}/drive`);
    await report.check("the Drive page opens with its title and the upload button", async () => {
      await page.getByRole("heading", { name: "Drive" }).first().waitFor();
      await page.locator("button", { hasText: "Upload files" }).waitFor();
      await shot(page, "drive-empty");
    });
    const folder = `E2E folder ${stamp}`;
    await report.check("a folder is made from the page and listed", async () => {
      await page.getByRole("button", { name: "New folder" }).click();
      await page.getByLabel("Folder name").fill(folder);
      await page.getByRole("button", { name: "Make folder" }).click();
      await page.getByRole("link", { name: folder }).waitFor();
    });
    await report.check(
      "opening the folder puts it in the address, and an upload lands in it",
      async () => {
        await page.getByRole("link", { name: folder }).click();
        await page.waitForURL(/folder=/);
        await page.setInputFiles('input[type="file"]', {
          name: "notes.md",
          mimeType: "text/markdown",
          buffer: Buffer.from("# Notes\nfrom the browser\n"),
        });
        await page.getByRole("link", { name: "notes.md" }).waitFor();
        // The file opens through the safe content route.
        const href = await page.getByRole("link", { name: "notes.md" }).getAttribute("href");
        const res = await page.evaluate(async (u) => (await fetch(u!)).text(), href);
        if (!res.includes("from the browser")) throw new Error(`content: ${res}`);
        await shot(page, "drive-folder");
      },
    );
    await report.check("rename, delete, the trash and restore", async () => {
      await page.getByRole("button", { name: "Rename notes.md" }).click();
      await page.getByLabel("New name").fill(`renamed-${stamp}.md`);
      await page.getByRole("button", { name: "Rename", exact: true }).click();
      await page.getByRole("link", { name: `renamed-${stamp}.md` }).waitFor();
      await page.getByRole("button", { name: `Delete renamed-${stamp}.md` }).click();
      await page.getByText("Nothing here yet.").waitFor();
      await page.getByRole("button", { name: "Trash" }).click();
      await page.getByText(`renamed-${stamp}.md`).first().waitFor();
      await shot(page, "drive-trash");
      await page.getByRole("button", { name: `Restore renamed-${stamp}.md` }).click();
      await page.getByText(`renamed-${stamp}.md`).first().waitFor({ state: "detached" });
    });

    // 2. A document in two tabs.
    let docId = "";
    await report.check("New document opens the document page with a live editor", async () => {
      await page.goto(`${ORIGIN}/drive`);
      await page.getByRole("button", { name: "New document" }).click();
      await page.getByLabel("Document name").fill(`E2E doc ${stamp}`);
      await page.getByRole("button", { name: "Create document" }).click();
      await page.waitForURL(/\/drive\/doc\//);
      docId = page.url().split("/").pop()!;
      await page.locator(".cm-content[contenteditable='true']").waitFor();
      await page.getByText("Edited together").waitFor();
      await shot(page, "doc-empty");
    });
    const other = await context.newPage();
    other.setDefaultTimeout(20_000);
    const editor = (p: typeof page) => p.locator(".cm-content[contenteditable='true']");
    /** The text of the document, without the labels the other tab's cursor adds to the page. */
    const textOf = (p: typeof page) =>
      p.evaluate(() =>
        [...document.querySelectorAll(".cm-line")]
          .map((line) => {
            const copy = line.cloneNode(true) as HTMLElement;
            for (const caret of copy.querySelectorAll(".cm-ySelectionCaret")) caret.remove();
            return copy.textContent ?? "";
          })
          .join("\n")
          .replace(/\s+/g, " ")
          .trim(),
      );
    const until = async (p: typeof page, want: (t: string) => boolean, what: string) => {
      for (let i = 0; i < 100; i++) {
        if (want(await textOf(p))) return;
        await Bun.sleep(100);
      }
      throw new Error(`${what}; it shows: ${await textOf(p)}`);
    };
    if (docId) {
      await other.goto(`${ORIGIN}/drive/doc/${docId}`);
      await editor(other).waitFor();
      await report.check("what is typed in one tab shows in the other", async () => {
        await editor(page).click();
        await page.keyboard.type("Hello from the first tab.");
        await until(
          other,
          (t) => t.includes("Hello from the first tab."),
          "the second tab did not get it",
        );
        await shot(other, "doc-second-tab");
      });
      await report.check("both tabs type at once and both keep what they wrote", async () => {
        await editor(page).click();
        await page.keyboard.press(KEY.start);
        await editor(other).click();
        await other.keyboard.press(KEY.end);
        await Promise.all([page.keyboard.type("[A]"), other.keyboard.type(" [B]")]);
        const done = (t: string) => t.includes("[A]") && t.includes("[B]");
        await until(page, done, "the first tab lost one");
        await until(other, done, "the second tab lost one");
        if ((await textOf(page)) !== (await textOf(other)))
          throw new Error(`they differ: ${await textOf(page)} / ${await textOf(other)}`);
        return await textOf(page);
      });
      await report.check("the other tab shows who is here", async () => {
        await page.getByText("Here now:").waitFor();
        await shot(page, "doc-presence");
      });
      await report.check("undo takes back only what this tab typed", async () => {
        const before = await textOf(page);
        // Edits within half a second share one undo step: wait, so this is a step of its own.
        await Bun.sleep(900);
        await editor(page).click();
        await page.keyboard.press(KEY.start);
        await page.keyboard.type("UNDO-ME ");
        await until(other, (t) => t.includes("UNDO-ME"), "the second tab did not get it");
        await page.keyboard.press(KEY.undo);
        await until(other, (t) => !t.includes("UNDO-ME"), "undo did not take it back");
        for (const tab of [page, other]) {
          const now = await textOf(tab);
          if (now !== before)
            throw new Error(`undo changed more than it typed: ${now} (was ${before})`);
        }
        return "the other tab's [B] and the first tab's earlier text are still there";
      });
      await report.check(
        "a reload keeps the text, and the file holds it after a few seconds",
        async () => {
          const typed = await textOf(page);
          await page.reload();
          await editor(page).waitFor();
          await until(page, (t) => t === typed, "the text after a reload differs");
          let content = "";
          for (let i = 0; i < 60; i++) {
            content = await page.evaluate(
              async (id) => (await fetch(`/api/drive/${id}/content`)).text(),
              docId,
            );
            if (content.includes("[A]") && content.includes("[B]")) break;
            await Bun.sleep(500);
          }
          if (!(content.includes("[A]") && content.includes("[B]")))
            throw new Error(`file: ${content}`);
          return "the file reads the same text";
        },
      );
      await report.check("History lists the kept texts", async () => {
        await page.getByRole("button", { name: "History" }).click();
        await page.getByText(/Version 1/).waitFor();
        await shot(page, "doc-history");
      });
    }

    // 3. A second person, in a browser context of their own, signed up through the real form with an invitation from the first.
    const api = (p: typeof page, method: string, path: string, body?: unknown) =>
      p.evaluate(
        async ([method, path, body]) => {
          const res = await fetch(path as string, {
            method: method as string,
            credentials: "include",
            headers: body ? { "content-type": "application/json" } : undefined,
            body: body ? JSON.stringify(body) : undefined,
          });
          return { status: res.status, json: await res.json().catch(() => null) };
        },
        [method, path, body ?? null] as const,
      );
    let guest: typeof page | undefined;
    let guestId = "";
    let sharedDoc = "";
    await report.check("a second person joins with an invitation and opens the Drive", async () => {
      await page.goto(`${ORIGIN}/studio/invites`);
      await page.getByRole("heading", { name: "Invite a member" }).waitFor();
      await page.fill("#invited-email", `bo-${stamp}@example.invalid`);
      // A Chief for the invited person, so they open the app and not the setup chat.
      await page.getByRole("combobox", { name: "Their Chief" }).click();
      await page.getByRole("option").first().click();
      await page.getByRole("button", { name: "Create invitation" }).click();
      await page.locator("#issued-token").waitFor();
      const token = await page.locator("#issued-token").inputValue();
      const bo = await browser.newContext({ ...browserOptions });
      await bo.addInitScript(patchSocket, API_PORT);
      guest = await bo.newPage();
      guest.setDefaultTimeout(20_000);
      await guest.goto(`${ORIGIN}/login`);
      await guest.getByRole("button", { name: "Create an account" }).click();
      await guest.fill("#signup-name", "Bo Guest");
      await guest.fill("#signup-email", `bo-${stamp}@example.invalid`);
      await guest.fill("#signup-password", "Correct-Horse-9-Battery");
      await guest.fill("#signup-invitation", token);
      await guest.getByRole("button", { name: "Create account with invitation" }).click();
      for (let i = 0; i < 40; i++) {
        const now = (await api(guest, "GET", "/api/identity/status").catch(() => null))?.json as {
          state?: string;
          userId?: string;
        } | null;
        if (now?.state === "active") {
          guestId = now.userId ?? "";
          break;
        }
        await Bun.sleep(500);
      }
      if (!guestId) throw new Error("the second person did not become an active member");
      await guest.goto(`${ORIGIN}/drive`);
      await guest.locator("button", { hasText: "Upload files" }).waitFor();
      await shot(guest, "guest-drive");
    });
    if (guest) {
      const body = "Shared text for the guest.";
      await report.check("a private document is not there for the second person", async () => {
        const made = await api(page, "POST", "/api/drive/docs", {
          name: `E2E shared ${stamp}`,
          content: body,
        });
        if (made.status !== 201) throw new Error(`create: ${made.status}`);
        sharedDoc = made.json.node.id;
        const seen = await api(guest!, "GET", `/api/drive/${sharedDoc}/doc`);
        if (seen.status !== 404) throw new Error(`the guest got ${seen.status}`);
        await guest!.goto(`${ORIGIN}/drive/doc/${sharedDoc}`);
        await guest!.getByText("This document is not available to you.").waitFor();
      });
      await report.check(
        "shared with the workspace, the second person reads it live and cannot type",
        async () => {
          const shared = await api(page, "POST", `/api/drive/${sharedDoc}/share`, {
            visibility: "workspace",
          });
          if (shared.status !== 200) throw new Error(`share: ${shared.status}`);
          await guest!.goto(`${ORIGIN}/drive/doc/${sharedDoc}`);
          await guest!.getByText("Read only").waitFor();
          await guest!.locator(".cm-content").waitFor();
          if ((await guest!.locator(".cm-content[contenteditable='true']").count()) !== 0)
            throw new Error("the reader's editor is editable");
          // A person typing is not taken in: the text stays as it was.
          await guest!.locator(".cm-content").click({ force: true });
          await guest!.keyboard.type("VANDAL");
          await Bun.sleep(600);
          if ((await textOf(guest!)).includes("VANDAL"))
            throw new Error("the reader's typing showed");
          // What the owner types reaches the reader as it is typed.
          await page.goto(`${ORIGIN}/drive/doc/${sharedDoc}`);
          await editor(page).waitFor();
          await editor(page).click();
          await page.keyboard.press(KEY.end);
          await page.keyboard.type(" Owner adds this.");
          await until(
            guest!,
            (t) => t.includes("Owner adds this."),
            "the reader did not get the owner's edit",
          );
          const stored = await api(page, "GET", `/api/drive/${sharedDoc}/content`).catch(
            () => null,
          );
          void stored;
          await shot(guest!, "guest-read-only");
        },
      );
      await report.check(
        "made an editor, the second person's page reconnects and can type",
        async () => {
          const shared = await api(page, "POST", `/api/drive/${sharedDoc}/share`, {
            visibility: "people",
            userIds: [guestId],
            editorIds: [guestId],
          });
          if (shared.status !== 200) throw new Error(`share: ${shared.status}`);
          // The right changed: the server closes the reader's socket and the page reopens with the right it has now.
          await guest!.locator(".cm-content[contenteditable='true']").waitFor({ timeout: 45_000 });
          await guest!.locator(".cm-content").click();
          await guest!.keyboard.press(KEY.end);
          await guest!.keyboard.type(" Guest adds this.");
          await until(
            page,
            (t) => t.includes("Guest adds this."),
            "the owner did not get the guest's edit",
          );
          await shot(page, "owner-sees-guest");
        },
      );
      await report.check(
        "access taken back closes the second person out of the open document",
        async () => {
          const back = await api(page, "POST", `/api/drive/${sharedDoc}/share`, {
            visibility: "private",
          });
          if (back.status !== 200) throw new Error(`share: ${back.status}`);
          await guest!
            .getByText("You can no longer open this document.")
            .first()
            .waitFor({ timeout: 45_000 });
          const seen = await api(guest!, "GET", `/api/drive/${sharedDoc}/content`);
          if (seen.status !== 404) throw new Error(`the guest still reads it: ${seen.status}`);
        },
      );
    }
  } finally {
    await browser.close();
  }
}
report.note(
  "A second person was a real sign-up in a browser context of their own. The document socket went to the API directly, not through the demo's HTTPS dev server (which cannot carry a WebSocket in headless Chromium). Not covered: a real bot writing to an open document (it needs a real engine turn).",
);
process.exit(report.finish("the isolated demo stack and a Chromium"));
