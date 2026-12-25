import { startFakeServer } from "./fake-server";

/**
 * The checks of the phone app's shell, the same on both systems. `ios.ts` and `android.ts` build and start the app and give a way to
 * run a script in the page it shows; this file says what must be true.
 */
export type Check = { name: string; ok: boolean; detail?: string };
export type PageAnswer<T> = { url: string; value: T; error?: string; locked?: boolean };
export type SharedFile = { name: string; type: string; content: string };
export type Driver = {
  platform: "ios" | "android";
  /** The address of the bundled launcher. */
  launcher: string;
  /** Runs a script (the body of an async function) in the page the app shows now. */
  page<T = unknown>(script: string): Promise<PageAnswer<T>>;
  /** Kills the app and starts it again. */
  launch(): Promise<void>;
  /** Brings the app back to the front after a link opened the system browser. */
  foreground(): Promise<void>;
  shot(name: string): Promise<unknown>;
  /** Does what "Share" from another app does: hands the app a text, and a file where the system lets a script do that. */
  share(text: string, file: SharedFile): Promise<{ file: "sent" | "left out" }>;
  /** Stands in for the camera: the next "Scan a code" reads this text. Only where the app can be told so. */
  scan?(text: string): Promise<void>;
  /** The phone's face check, where a script can set one up and answer it. */
  face?: { enroll(): Promise<void>; answer(as: "match" | "no match"): Promise<void> };
};

/**
 * How a server's page calls the native side, as a function expression: the same two transports as `apps/web/src/lib/native.ts`.
 * iOS answers a posted message with a promise; Android posts the answer back with the id it was given.
 */
export const CALL = `(method, args = {}) => {
  if (window.webkit?.messageHandlers?.zetta) return window.webkit.messageHandlers.zetta.postMessage({ method, args });
  if (!window.zettaBridge) return Promise.reject(new Error("NO_BRIDGE"));
  return new Promise((resolve, reject) => {
    const id = String(Math.random());
    const done = (event) => {
      const answer = JSON.parse(event.data);
      if (answer.id !== id) return;
      window.zettaBridge.removeEventListener("message", done);
      answer.error ? reject(new Error(answer.error)) : resolve(answer.result);
    };
    window.zettaBridge.addEventListener("message", done);
    window.zettaBridge.postMessage(JSON.stringify({ id, method, args }));
    setTimeout(() => reject(new Error("NO_ANSWER")), 3000);
  });
}`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function runShellChecks(
  driver: Driver,
  tls: { cert: string; key: string },
): Promise<Check[]> {
  const { platform, launcher, page, launch, foreground, shot } = driver;
  const SHARED = "https://example.invalid/an-article";
  const FILE: SharedFile = { name: "note.txt", type: "text/plain", content: "shared words" };
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail?: unknown) => {
    checks.push({
      name,
      ok,
      ...(ok || detail === undefined ? {} : { detail: JSON.stringify(detail) }),
    });
    console.log(
      `${ok ? "ok  " : "FAIL"} ${name}${ok || detail === undefined ? "" : ` -> ${JSON.stringify(detail)}`}`,
    );
  };
  /** Waits until a script returns something truthy in the page. */
  async function until<T>(script: string, label: string, wait = 25_000): Promise<PageAnswer<T>> {
    const end = Date.now() + wait;
    let last: unknown;
    while (Date.now() < end) {
      const answer = await page<T>(script).catch((error) => ({
        url: "",
        value: undefined as T,
        error: String(error),
      }));
      if (answer.value) return answer;
      last = answer;
      await sleep(300);
    }
    throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}`);
  }

  const one = startFakeServer({ port: 34431, ...tls, name: "One" });
  const two = startFakeServer({ port: 34432, ...tls, name: "Two" });
  try {
    await launch();

    // 1. The launcher.
    const first = await until<string>(
      `return document.querySelector("#scan")?.textContent`,
      "the launcher",
    );
    check("the launcher is the app's own bundled page", first.url.startsWith(launcher), first.url);
    check(
      "an empty list says how to add a server",
      (await until<boolean>(`return !document.querySelector("#empty").hidden`, "the empty note"))
        .value === true,
    );
    await shot("launcher-empty");

    const add = (address: string) =>
      page(`const f = document.querySelector("#address"); f.value = ${JSON.stringify(address)};
            document.querySelector("#add").requestSubmit(); return true`);
    const note = () =>
      until<string>(
        `const n = document.querySelector("#note"); return n.dataset.kind === "error" || /added|adicionado/.test(n.textContent) ? n.textContent : ""`,
        "the note",
      );

    await add("http://localhost:34431");
    check("plain http is refused with a reason", /https/.test((await note()).value));
    await add("https://localhost:34999");
    check(
      "an address that does not answer is refused",
      /answer|respondeu/.test((await note()).value),
    );
    await add("localhost:34431");
    await until(`return document.querySelectorAll("#servers li").length === 1`, "the first server");
    await add("https://localhost:34432");
    await until(
      `return document.querySelectorAll("#servers li").length === 2`,
      "the second server",
    );
    check(
      "two servers on one host carry the shared sign-in warning",
      (await page<number>(`return document.querySelectorAll("#servers .warn").length`)).value === 2,
    );
    await shot("launcher-two-servers");

    // 2. A server's page.
    await page(
      `[...document.querySelectorAll("#servers button.open")].find((b) => b.textContent.includes("localhost:34431")).click(); return true`,
    );
    const opened = await until<string>(
      `return location.origin === ${JSON.stringify(one.origin)} && document.querySelector("#name")?.textContent`,
      "server One",
    );
    check("a listed server opens inside the app", opened.value === "One", opened);
    const info = await page<{ kind: string; platform: string }>(`return await (${CALL})("info")`);
    check(
      "the server's page reaches the native side",
      info.value?.kind === "mobile" && info.value?.platform === platform,
      info,
    );
    const capacitor = await page<string>(`
      try { const c = window.Capacitor; if (!c || !c.nativePromise) return "no bridge";
        return await Promise.race([c.nativePromise("Zetta", "loadServers", {}).then((v) => "LEAK " + JSON.stringify(v)), new Promise((r) => setTimeout(() => r("no answer"), 2500))]); }
      catch (e) { return "refused: " + e }`);
    check(
      "a server's page cannot read the server list",
      !String(capacitor.value).startsWith("LEAK"),
      capacitor.value,
    );
    const unknown = await page<string>(
      `try { await (${CALL})("loadServers"); return "answered" } catch (e) { return String(e.message || e) }`,
    );
    check(
      "the page channel has no list method",
      /UNKNOWN_METHOD/.test(unknown.value),
      unknown.value,
    );
    const frame = await until<string>(`return window.frameAnswer`, "the iframe's attempt");
    check(
      "an iframe is refused by the native side",
      String(frame.value).startsWith("refused"),
      frame.value,
    );
    await shot("server-one");

    // 3. Leaving the server.
    await page(`document.querySelector("#out").click(); return true`);
    await sleep(1500);
    const stay = await page<string>(`return location.href`);
    check(
      "a link to another site does not open inside the app",
      stay.value.startsWith(one.origin),
      stay.value,
    );
    await foreground();
    await sleep(800);
    await page(`document.querySelector("#bounce").click(); return true`);
    await sleep(1500);
    const bounced = await page<string>(`return location.href`);
    check(
      "a redirect to another site does not open inside the app",
      bounced.value.startsWith(one.origin),
      bounced.value,
    );
    await foreground();
    await sleep(800);
    await page(`location.href = ${JSON.stringify(`${two.origin}/`)}; return true`).catch(
      () => undefined,
    );
    const other = await until<string>(
      `return document.querySelector("#name")?.textContent`,
      "a page after the jump",
    );
    check("another listed server may be opened", other.url.startsWith(two.origin), other.url);
    // Going back is the phone's own gesture; the window returns to the server it came from.
    await sleep(500);
    await page(`history.back(); return true`).catch(() => undefined);
    check(
      "going back returns to the previous server",
      (
        await until<boolean>(
          `return location.origin === ${JSON.stringify(one.origin)}`,
          "back on One",
        ).catch(() => ({ value: false }))
      ).value === true,
    );

    // 4. A restart goes back into the last server, and the sign-in cookie survives the app being killed.
    await sleep(1000);
    await launch();
    check(
      "the app goes back into the last server after a restart",
      (
        await until<boolean>(
          `return location.origin === ${JSON.stringify(one.origin)}`,
          "server One after a restart",
        ).catch(() => ({ value: false }))
      ).value === true,
    );
    const who = await page<{ cookie: string }>(`return await (await fetch("/api/whoami")).json()`);
    check(
      "the sign-in cookie survives a restart and is not readable by the page",
      /zetta_e2e=/.test(who.value?.cookie ?? "") &&
        (await page<string>(`return document.cookie`)).value === "",
      who.value,
    );

    // 4b. Share to Zetta: the launcher asks where it goes, and only the server the person picks can take it.
    const sent = await driver.share(SHARED, FILE);
    const waiting = await until<string>(
      `return !document.querySelector("#share")?.hidden && document.querySelector("#share-text").textContent`,
      "the waiting share on the launcher",
    ).catch((error) => ({ url: "", value: String(error) }));
    check(
      "something shared from another app waits on the launcher",
      waiting.url.startsWith(launcher) && waiting.value.includes(SHARED),
      waiting,
    );
    await shot("launcher-share");
    await page(`location.href = ${JSON.stringify(`${two.origin}/`)}; return true`).catch(
      () => undefined,
    );
    await until(`return location.origin === ${JSON.stringify(two.origin)}`, "server Two, unpicked");
    const peek = await page<{ item: unknown }>(`return await (${CALL})("shareTake")`);
    check("a server the person did not pick gets nothing", peek.value?.item === null, peek);
    await page(`void (${CALL})("showServers"); return true`).catch(() => undefined);
    await until(`return !!document.querySelector("#scan")`, "the launcher, to pick a server");
    await page(
      `[...document.querySelectorAll("#servers button.open")].find((b) => b.textContent.includes("localhost:34431")).click(); return true`,
    );
    await until(
      `return location.origin === ${JSON.stringify(one.origin)} && location.pathname === "/share"`,
      "the share page of server One",
    );
    const taken = await page<{
      item: { id: string; text: string; files: { name: string; size: number }[] } | null;
    }>(`return await (${CALL})("shareTake")`);
    check(
      "the picked server opens on its share page and takes the text",
      taken.value?.item?.text === SHARED,
      taken,
    );
    if (sent.file === "sent") {
      const read = await page<string>(
        `const got = await (${CALL})("shareFile", { id: ${JSON.stringify(taken.value?.item?.id ?? "")}, index: 0 }); return atob(got.data)`,
      );
      check(
        "the shared file comes over whole, by its name",
        read.value === FILE.content && taken.value?.item?.files[0]?.name === FILE.name,
        { read, files: taken.value?.item?.files },
      );
    }
    await page(`return await (${CALL})("shareDone")`);
    const after = await page<{ item: unknown }>(`return await (${CALL})("shareTake")`);
    check("a share is handed over once", after.value?.item === null, after);

    // 4c. Scanning a sign-in code adds its server and opens the pairing page with the code.
    if (driver.scan) {
      await page(`void (${CALL})("showServers"); return true`).catch(() => undefined);
      await until(`return !!document.querySelector("#scan")`, "the launcher, to scan");
      await driver.scan(`${one.origin}/pair#one-time-code-from-the-qr`);
      await page(`document.querySelector("#scan").click(); return true`);
      const paired = await until<string>(
        `return location.origin === ${JSON.stringify(one.origin)} && location.pathname === "/pair" ? location.hash : ""`,
        "the pairing page",
      ).catch((error) => ({ url: "", value: String(error) }));
      check(
        "a scanned sign-in code opens its server's pairing page with the code",
        paired.value === "#one-time-code-from-the-qr",
        paired,
      );
      await driver.scan("7891000100103");
      const read = await page<{ text: string }>(
        `return await (${CALL})("scan", { kind: "product" })`,
      );
      check("a server's page reads a code", read.value?.text === "7891000100103", read);
      const other = await page<string>(
        `try { await (${CALL})("scan", { kind: "photo" }); return "answered" } catch (e) { return String(e.message || e) }`,
      );
      check("the camera reads codes only", /INVALID/.test(other.value), other.value);
    }

    // 5. Back to the launcher, and removing a server closes its door.
    await page(`void (${CALL})("showServers"); return true`).catch(() => undefined);
    await until(`return !!document.querySelector("#scan")`, "the launcher from a server");
    await sleep(1500);
    check(
      "a server's page can return to the launcher, which stays",
      (await page<boolean>(`return !!document.querySelector("#scan")`)).value === true,
    );
    check(
      "the server list survives a restart",
      (await page<number>(`return document.querySelectorAll("#servers li").length`)).value === 2,
    );
    await page(
      `const b = [...document.querySelectorAll("#servers li")].find((li) => li.querySelector(".host").textContent === "localhost:34432").querySelector(".remove"); b.click(); b.click(); return true`,
    );
    await until(`return document.querySelectorAll("#servers li").length === 1`, "one server left");
    await page(`location.href = ${JSON.stringify(`${two.origin}/`)}; return true`).catch(
      () => undefined,
    );
    await sleep(1500);
    const removed = await page<string>(`return location.href`);
    check(
      "a removed server no longer opens inside the app",
      removed.value.startsWith(launcher),
      removed.value,
    );
    await shot("launcher-after");

    // 6. The lock: turning it on asks for the face, the cover hides the app when it starts, and only the right face lifts it.
    if (driver.face) {
      const face = driver.face;
      await face.enroll();
      // The app goes back into the last server when it starts; the lock switch is on the launcher.
      await launch();
      await until(`return location.origin === ${JSON.stringify(one.origin)}`, "the last server");
      await page(`void (${CALL})("showServers"); return true`).catch(() => undefined);
      await until(
        `return document.querySelector("#lock-row")?.hidden === false`,
        "the lock switch",
      );
      await page(`document.querySelector("#lock").click(); return true`);
      await sleep(2500);
      await face.answer("match");
      await sleep(2500);
      check(
        "turning the lock on asks for the face and keeps the choice",
        (await page<boolean>(`return document.querySelector("#lock").checked`)).value === true,
      );
      await launch();
      const covered = await until<boolean>(`return true`, "the app under the lock");
      check("with the lock on, the app starts covered", covered.locked === true, covered);
      await shot("lock-cover");
      await sleep(1500);
      await face.answer("no match");
      await sleep(3000);
      check(
        "a face that is not the owner's leaves it covered",
        (await page(`return true`)).locked === true,
      );
      await shot("lock-refused");
      // After a refusal the cover waits for the person to tap Unlock; a script cannot tap it, so the app is opened again.
      await launch();
      await until<boolean>(`return true`, "the app under the lock, again");
      await sleep(1500);
      await face.answer("match");
      await sleep(3000);
      const lifted = await page(`return true`);
      check("the owner's face lifts the cover", lifted.locked === false, lifted);
    }
  } catch (error) {
    check("the run finished", false, String(error));
  } finally {
    one.stop();
    two.stop();
  }
  return checks;
}
