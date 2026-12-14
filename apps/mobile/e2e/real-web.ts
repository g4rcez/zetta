import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repo, shots, sleep, startIosApp, tls } from "./ios-driver";
import { CALL, type Check } from "./shell-checks";

/**
 * The real Zetta inside the phone app, on an iOS simulator: `bun e2e/real-web.ts` (from apps/mobile).
 * It starts a server of its own (the database that ships with Zetta, a fresh folder, other ports) and the web app over https, makes
 * the first account, then adds that server in the app, signs in through the real sign-in page and looks at what the person sees.
 * Nothing of a Zetta you run for yourself is read or touched.
 */
const API_PORT = 34477;
const WEB_PORT = 34456;
const origin = `https://localhost:${WEB_PORT}`;
const who = {
  name: "Phone Tester",
  email: "phone@example.invalid",
  password: "correct-horse-battery-41",
};
const SETUP_KEY = "e2e-setup-key-000000000000000000000000";

const dir = mkdtempSync(join(tmpdir(), "zetta-mobile-real-"));
const children: ChildProcess[] = [];
const random = (bytes: number) =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64");
const base = {
  HOME: process.env.HOME ?? "",
  USER: process.env.USER ?? "e2e",
  PATH: process.env.PATH ?? "",
};

function start(name: string, args: string[], cwd: string, env: Record<string, string>) {
  const log = Bun.file(join(dir, `${name}.log`)).writer();
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  child.stdout?.on("data", (data) => void log.write(data));
  child.stderr?.on("data", (data) => void log.write(data));
  children.push(child);
}
const stopAll = () => {
  for (const child of children)
    try {
      if (child.pid) process.kill(-child.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
};
/** Asked with curl: the web dev server speaks HTTP/2 over TLS, which this runtime's own `fetch` does not. */
async function waitFor(url: string, what: string, seconds: number) {
  for (let i = 0; i < seconds; i++) {
    const asked = Bun.spawnSync(["curl", "-sk", "-o", "/dev/null", "-m", "5", url]);
    if (asked.exitCode === 0) return;
    await sleep(1000);
  }
  throw new Error(`${what} did not answer on ${url} (logs in ${dir})`);
}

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

let app: Awaited<ReturnType<typeof startIosApp>> | undefined;
try {
  const server = join(dir, "server");
  const state = join(dir, "state");
  for (const folder of [server, state, join(dir, "home")]) mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(server, ".env.schema"),
    readFileSync(join(repo, "apps/server/.env.schema"), "utf8")
      .split("\n")
      .filter((line) => !line.includes("generateTsTypes"))
      .join("\n"),
  );
  start("server", ["--no-env-file", "run", join(repo, "apps/server/src/index.ts")], server, {
    ...base,
    NODE_ENV: "development",
    PORT: String(API_PORT),
    BETTER_AUTH_SECRET: random(36),
    ZETTA_SERVER_URL: origin,
    ZETTA_HOME: join(dir, "home"),
    ZETTA_CONNECTION_KEY: random(32),
    ZETTA_SETUP_KEY: SETUP_KEY,
    ZETTA_DB_POOL_MAX: "10",
    ZETTA_EMBEDDING: "off",
    ZETTA_LAYA_PRELOAD: "0",
    ZETTA_FILES_ROOT: join(state, "files"),
    ZETTA_VM_TOKEN_ROOT: join(state, "vm"),
    ZETTA_BROWSER_ROOT: join(state, "browser"),
    ZETTA_ARTIFACTS_ROOT: join(state, "artifacts"),
    ZETTA_ATTACHMENTS_ROOT: join(state, "attachments"),
    ZETTA_CODE_ROOT: join(state, "code"),
    ZETTA_CLAUDE_PLUGIN_ROOT: join(state, "plugins"),
  });
  start(
    "web",
    [
      "run",
      "vp",
      "dev",
      "--config",
      join(repo, "docs/demo/computer/vite.demo.config.ts"),
      "--port",
      String(WEB_PORT),
      "--strictPort",
    ],
    join(repo, "apps/web"),
    {
      ...base,
      NODE_ENV: "development",
      ZETTA_SERVER_URL: origin,
      ZETTA_TLS_CERT: tls.cert,
      ZETTA_TLS_KEY: tls.key,
      ZETTA_DEMO_WEB_PORT: String(WEB_PORT),
      ZETTA_DEMO_API_URL: `http://127.0.0.1:${API_PORT}`,
      ZETTA_DEMO_VITE_CACHE: join(dir, "vite-cache"),
    },
  );
  console.log("starting a Zetta server and web app...");
  await waitFor(`http://127.0.0.1:${API_PORT}/`, "the API server", 180);
  // The web dev server listens on 127.0.0.1; `localhost` may be tried as ::1 first by this process.
  const direct = `https://127.0.0.1:${WEB_PORT}`;
  await waitFor(`${direct}/`, "the web app", 120);

  // Straight to the API, saying which page asks (the web dev server only forwards /api to it).
  const signUp = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ ...who, setupKey: SETUP_KEY }),
  });
  if (!signUp.ok)
    throw new Error(`The first account was refused: ${signUp.status} ${await signUp.text()}`);

  app = await startIosApp();
  const { page, shot } = app;
  async function until<T>(script: string, label: string, wait = 60_000) {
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
      await sleep(400);
    }
    throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}`);
  }

  await app.launch();
  await until(
    `return !!document.querySelector("#scan") && !document.querySelector("#empty").hidden`,
    "the launcher",
  );
  await page(
    `const f = document.querySelector("#address"); f.value = ${JSON.stringify(`localhost:${WEB_PORT}`)}; document.querySelector("#add").requestSubmit(); return true`,
  );
  await until(
    `return document.querySelectorAll("#servers li").length === 1 || (document.querySelector("#note").dataset.kind === "error" && (() => { throw new Error(document.querySelector("#note").textContent); })())`,
    "the server on the list",
  ).catch(async (error) => {
    const note = await page<string>(`return document.querySelector("#note").textContent`);
    throw new Error(`${error} | the launcher said: ${note.value}`);
  });
  check("a real Zetta server is recognised and added", true);
  await page(`document.querySelector("#servers button.open").click(); return true`);

  // Signed out, the server's first page is its public home; the sign-in page is one tap from it.
  await until(
    `return location.origin === ${JSON.stringify(origin)} && document.body.innerText.length > 20`,
    "the server's first page",
  );
  await shot("real-home");
  await page(`location.assign("/login"); return true`).catch(() => undefined);
  // The real sign-in page, typed into like a person would (React reads the native value setter).
  const login = await until<string>(
    `return location.origin === ${JSON.stringify(origin)} && document.querySelector('input[type="password"]') ? location.pathname : ""`,
    "the sign-in page",
  );
  check(
    "the server's own sign-in page opens inside the app",
    /login|onboarding/.test(login.value),
    login,
  );
  await shot("real-login");
  await page(`
    const set = (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
    set(document.querySelector('input[type="email"], input[name="email"]'), ${JSON.stringify(who.email)});
    set(document.querySelector('input[type="password"]'), ${JSON.stringify(who.password)});
    document.querySelector('input[type="password"]').closest("form").requestSubmit();
    return true`);
  const inside = await until<string>(
    `return !document.querySelector('input[type="password"]') && !/login/.test(location.pathname) ? location.pathname : ""`,
    "the app after sign-in",
  );
  check("signing in works with the page's own cookie", true, inside);
  await sleep(4000);
  await shot("real-signed-in");

  const kind = await page<{ kind: string }>(`return await (${CALL})("info")`);
  check("the real page reaches the native side", kind.value?.kind === "mobile", kind);
  const sessions = await page<{ items?: { client: string; current?: boolean }[] }>(
    `return await (await fetch("/api/profile/sessions", { credentials: "include" })).json()`,
  );
  const clients = JSON.stringify(sessions.value);
  check(
    "the server lists this sign-in as the phone app",
    /mobile_app/.test(clients),
    clients.slice(0, 400),
  );
  const overflow = await page<{ wide: number; view: number }>(
    `return { wide: document.documentElement.scrollWidth, view: window.innerWidth }`,
  );
  check(
    "the page fits the phone's width",
    overflow.value.wide <= overflow.value.view + 1,
    overflow.value,
  );
  const inset = await page<{ height: number; screen: number }>(
    `return { height: window.innerHeight, screen: screen.height }`,
  );
  check(
    "the page is laid out inside the safe area",
    inset.value.height < inset.value.screen - 40,
    inset.value,
  );

  await app.launch();
  const again = await until<string>(
    `return location.origin === ${JSON.stringify(origin)} && document.readyState === "complete" ? location.pathname : ""`,
    "the server after a restart",
  );
  await sleep(3000);
  const still = await page<boolean>(
    `return !document.querySelector('input[type="password"]') && !/login/.test(location.pathname)`,
  );
  check(
    "the person is still signed in after the app is closed and opened",
    still.value === true,
    again,
  );
  await shot("real-after-restart");

  // Share to Zetta, into the real web app: with one server the app goes straight to its share page.
  const SHARED = "https://example.invalid/an-article-to-read";
  await app.share(SHARED, { name: "note.txt", type: "text/plain", content: "shared words" });
  const sharePage = await until<string>(
    `return location.origin === ${JSON.stringify(origin)} && location.pathname === "/share" && document.body.innerText.includes(${JSON.stringify(SHARED)}) ? document.body.innerText : ""`,
    "the share page with what was shared",
  ).catch((error) => ({ url: "", value: String(error) }));
  check(
    "the real share page shows the shared text and file",
    sharePage.value.includes(SHARED) && sharePage.value.includes("note.txt"),
    sharePage.value.slice(0, 400),
  );
  await shot("real-share");
  const targets = await page<number>(
    `return document.querySelectorAll('section[aria-labelledby="share-bots"] button, section[aria-labelledby="share-rooms"] button').length`,
  );
  if (targets.value > 0) {
    await page(
      `document.querySelector('section[aria-labelledby="share-bots"] button, section[aria-labelledby="share-rooms"] button').click(); return true`,
    );
    const box = await until<string>(
      `const box = document.querySelector(".cm-content"); return box && box.textContent.includes(${JSON.stringify(SHARED)}) ? location.pathname + " | " + document.body.innerText : ""`,
      "the message box with the shared text",
    ).catch((error) => ({ url: "", value: String(error) }));
    check(
      "picking a bot opens its chat with the shared text in the message box",
      box.value.includes(SHARED),
      box.value.slice(0, 300),
    );
    const attached = await until<string>(
      `return document.body.innerText.includes("note.txt") ? "note.txt" : ""`,
      "the shared file on the message box",
      30_000,
    ).catch((error) => ({ url: "", value: String(error) }));
    check("the shared file is attached to the message", attached.value === "note.txt", attached);
    await shot("real-share-in-chat");
  } else check("the share page offers a bot or room to pick", false, sharePage.value.slice(0, 400));

  // QR sign-in with a real code: a signed-in browser makes it, the phone (signed out) scans it and is signed in.
  const made = await page<{ code?: string }>(
    `return await (await fetch("/api/auth/pair-phone/start", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}" })).json()`,
  );
  await page(
    `await fetch("/api/auth/sign-out", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}" }); return true`,
  );
  const out = await page<number>(
    `return (await fetch("/api/profile/sessions", { credentials: "include" })).status`,
  );
  await page(`void (${CALL})("showServers"); return true`).catch(() => undefined);
  await until(`return !!document.querySelector("#scan")`, "the launcher, to scan");
  await app.scan?.(`${origin}/pair#${made.value?.code ?? ""}`);
  await page(`document.querySelector("#scan").click(); return true`);
  const paired = await until<string>(
    `return location.origin === ${JSON.stringify(origin)} && !/^\\/(pair|login)/.test(location.pathname) ? location.pathname : ""`,
    "the app after the scanned code",
  ).catch((error) => ({ url: "", value: String(error) }));
  const now = await page<{ status: number; body: string }>(
    `const r = await fetch("/api/profile/sessions", { credentials: "include" }); return { status: r.status, body: (await r.text()).slice(0, 600) }`,
  );
  check(
    "a scanned code signs a signed-out phone in",
    out.value === 401 && now.value?.status === 200 && /mobile_app/.test(now.value.body),
    { code: Boolean(made.value?.code), out: out.value, paired: paired.value, now: now.value },
  );
  await shot("real-paired");
} catch (error) {
  check("the run finished", false, String(error));
  await app?.shot("real-failure");
  const seen = await app
    ?.page<string>(
      `return location.href + " | " + document.title + " | " + document.body.innerText.slice(0, 600)`,
    )
    .catch(() => undefined);
  console.error("the page showed:", seen?.value);
} finally {
  writeFileSync(join(shots, "ios-real-web-checks.json"), `${JSON.stringify(checks, null, 2)}\n`);
  await app?.stop();
  stopAll();
  await sleep(1500);
  if (checks.every((entry) => entry.ok)) rmSync(dir, { recursive: true, force: true });
  else console.error(`logs kept in ${dir}`);
}

const failed = checks.filter((entry) => !entry.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length || !checks.length ? 1 : 0);
