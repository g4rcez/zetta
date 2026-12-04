// The browser half of onboarding-chat.ts. Runs under Node (not Bun: Playwright's websocket to the browser never connects under Bun),
// drives Helium over the DevTools protocol, prints one `RESULT {json}` line per check, and saves every frame the page draws so the
// launcher can build a video. Do not run it by hand: `bun scripts/e2e/onboarding-chat.ts`.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { answer, pick, say } from "./onboarding-steps.ts";

const env = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};
const ORIGIN = env("ONBOARDING_E2E_ORIGIN");
const SHOTS = env("ONBOARDING_E2E_SHOTS");
const FRAMES = env("ONBOARDING_E2E_FRAMES");
const SIZE = env("ONBOARDING_E2E_SIZE");
const CDP = env("ONBOARDING_E2E_CDP");
const PASSWORD = env("ONBOARDING_E2E_ACCOUNT_PASSWORD");
const SETUP_KEY = env("ONBOARDING_E2E_SETUP_KEY");
// A phone is drawn at twice its size, so the video of a narrow window stays sharp.
const VIEW =
  SIZE === "phone" ? { width: 390, height: 844, scale: 2 } : { width: 1280, height: 800, scale: 1 };
// How fast a person types here, in ms per key.
const KEY = 45;

const { chromium } = (await import(
  env("ONBOARDING_E2E_PLAYWRIGHT")
)) as typeof import("playwright-core");

const out = (name: string, result: "pass" | "fail" | "skip", detail = "") =>
  console.log(`RESULT ${JSON.stringify({ name, result, detail })}`);
const assert = (ok: unknown, what: string) => {
  if (!ok) throw new Error(what);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0]!;
// The first tab, after a pause: a tab opened at once has its first navigation aborted.
await sleep(3000);
const page = context.pages()[0] ?? (await context.newPage());
page.setDefaultTimeout(30_000);
page.on("pageerror", (e) => console.log(`[page error] ${e.message.slice(0, 300)}`));
page.on("console", (m) => {
  if (m.type() === "error") console.log(`[page console] ${m.text().slice(0, 300)}`);
});
await page.setViewportSize({ width: VIEW.width, height: VIEW.height });

// ---- the recording: each frame the page draws, with the time it was drawn
const cdp = await context.newCDPSession(page);
await cdp.send("Emulation.setDeviceMetricsOverride", {
  width: VIEW.width,
  height: VIEW.height,
  deviceScaleFactor: VIEW.scale,
  mobile: false,
});
const drawn: { file: string; at: number }[] = [];
cdp.on("Page.screencastFrame", (frame) => {
  const file = `${String(drawn.length + 1).padStart(6, "0")}.jpg`;
  writeFileSync(join(FRAMES, file), Buffer.from(frame.data, "base64"));
  drawn.push({ file, at: frame.metadata.timestamp ?? Date.now() / 1000 });
  void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
});
await cdp.send("Page.startScreencast", {
  format: "jpeg",
  quality: 90,
  maxWidth: VIEW.width * VIEW.scale,
  maxHeight: VIEW.height * VIEW.scale,
  everyNthFrame: 1,
});
async function stopRecording() {
  await cdp.send("Page.stopScreencast").catch(() => undefined);
  if (!drawn.length) return;
  // Each frame stays for as long as the page showed it; the last one for a moment, so the video does not end on a cut.
  const lines = drawn.flatMap((frame, i) => {
    const next = drawn[i + 1];
    const held = next ? Math.min(Math.max(next.at - frame.at, 0.02), 4) : 1.5;
    return [`file '${frame.file}'`, `duration ${held.toFixed(3)}`];
  });
  lines.push(`file '${drawn.at(-1)!.file}'`);
  writeFileSync(join(FRAMES, "frames.txt"), `${lines.join("\n")}\n`);
}

async function shot(name: string) {
  const file = join(SHOTS, `${SIZE}-${name.replace(/[^\w.-]+/g, "-")}.png`);
  await page.screenshot({ path: file, fullPage: false });
  console.log(`SHOT ${file}`);
}
async function check(name: string, run: () => Promise<string | void>) {
  try {
    out(name, "pass", (await run()) || "");
  } catch (e) {
    out(name, "fail", e instanceof Error ? e.message : String(e));
    await shot(`FAIL-${name}`).catch(() => undefined);
  }
}

const log = page.getByRole("log", { name: "Setup conversation" });
const said = (text: string | RegExp) => log.getByText(text).first().waitFor();
const bar = page.getByRole("progressbar", { name: "Setup progress" });
/** Where the header says the person is: the step of 7, and how many steps the bar counts as done. */
async function progress(step: number, done: number) {
  await page.getByText(`Step ${step} of 7`).waitFor();
  const now = await bar.getAttribute("aria-valuenow");
  assert(now === String(done), `the bar counts ${now} steps done at step ${step}, not ${done}`);
}
// Questions where the chat's text box was not on the page.
const boxless: string[] = [];
const composer = page.locator('form[aria-label="Send a message"]');
/** The chat's text box is under the conversation at this question, in view. */
async function box(question: string) {
  const field = composer.locator(".cm-content").first();
  const ok = await field
    .waitFor({ timeout: 8000 })
    .then(() => field.isVisible())
    .catch(() => false);
  const inView = ok && ((await field.boundingBox())?.y ?? 9999) < VIEW.height;
  if (!inView) boxless.push(question);
}
/** A moment to read, for whoever watches the video. */
const read = (ms = 900) => sleep(ms);

// -------------------------------------------------------------------------------------------------------------------------- the first run
await check("the chat opens on the first question, with nothing counted as done", async () => {
  await page.goto(`${ORIGIN}/onboarding`);
  await said("Prove this is your server");
  await progress(1, 0);
  await box("key");
  // One bar only: the page has no second header over the chat's own.
  assert(
    (await page.locator("body header.chat-gutter-header").count()) === 1,
    "not one chat header",
  );
  // The same pieces as a chat with a bot: its message list and its text box.
  assert((await page.locator(".cn-message-scroller").count()) === 1, "not the chat's message list");
  assert((await composer.count()) === 1, "not the chat's text box");
});

await check("help is asked and answered in the conversation", async () => {
  await say(page, "Where do I find it?", KEY);
  await said(/ZETTA_SETUP_KEY/);
  await read();
});

await check("the key goes in its card and the next step opens", async () => {
  await answer(page, "connection-key", SETUP_KEY);
  await said("The setup key is accepted.");
  await said("Who can reach Zetta?");
  await progress(2, 1);
  await box("network");
  await read();
});

await check("the question card answers, and a wrong answer gets a reply", async () => {
  await log.getByRole("region", { name: "Question" }).last().waitFor();
  await pick(page, "Only this computer");
  await said("You answered: Only this computer");
  await said("What is your name?");
  await box("name");
  await say(page, "Rita Root", KEY);
  await said("What is your e-mail address?");
  await box("e-mail");
  await say(page, "rita", KEY);
  await said("That is not an e-mail address.");
  await read();
  await say(page, "rita@example.invalid", KEY);
  await said("Choose a password");
  await box("password");
});

await check("the account is created from the chat, and the Chief is next", async () => {
  await log.getByRole("region", { name: "Your password" }).waitFor();
  await read(700);
  await answer(page, "password", PASSWORD);
  await said("Meet your Chief");
  await progress(4, 3);
  await box("Chief name");
  await read();
});

await check("no secret is anywhere in the page", async () => {
  const html = await page.content();
  assert(!html.includes(SETUP_KEY), "the setup key is in the page");
  assert(!html.includes(PASSWORD), "the password is in the page");
  const kept = await page.evaluate(() => JSON.stringify({ ...sessionStorage }));
  assert(!kept.includes(SETUP_KEY) && !kept.includes(PASSWORD), "a secret is kept in the tab");
});

await check("the Chief's name is typed, and a refresh continues at the next question", async () => {
  await say(page, "Ada", KEY);
  await said("What should Ada help you with?");
  await page.reload();
  await said("What should Ada help you with?");
  await said("Rita Root");
  await progress(4, 3);
  await box("Chief description");
});

await check("a free answer is written in the chat's text box", async () => {
  await say(page, "Plan my day and hand work to the right specialist.", 30);
  await said("Pick a picture for Ada.");
  await page.getByRole("region", { name: "Picture" }).waitFor();
  await box("picture");
  await read(1200);
  await pick(page, "Use this picture");
  await said("What runs your Chief?");
  await progress(5, 4);
  await box("engine");
  await read();
});

await check("the engine is picked, and the Chief starts its interview", async () => {
  // More engines than one card holds: the last answer asks for the rest.
  await read(700);
  await pick(page, "More options");
  await said("Here they are.");
  await read(700);
  await pick(page, /^Offline test/);
  await said("How should your Chief behave?");
  await said("What is this bot for?");
  await progress(6, 5);
  await box("interview");
});

await check("the interview is answered in the same text box until the draft is ready", async () => {
  const answers = [
    "Plan my day and hand work to the right specialist",
    "Read my tasks, sort them by urgency, then tell me the first three",
    "A short list with the next step for each item",
    "Share private details or guess when it is not sure",
    "The request is unclear or cannot be undone",
    "Keep it short",
  ];
  const ready = page.getByText("Draft ready");
  for (const text of answers) {
    if (await ready.isVisible()) break;
    const before = await log.textContent();
    await say(page, text, 18);
    // The next question, or the draft: the conversation grows either way.
    await page.waitForFunction((was) => {
      const list = document.querySelector('[role="log"][aria-label]');
      return (list?.textContent ?? "") !== was && !list?.querySelector('[aria-busy="true"]');
    }, before);
    await sleep(500);
  }
  await ready.waitFor();
  assert((await page.locator(".cm-editor:visible").count()) >= 1, "no text box");
  await read(1200);
});

await check("saving the Chief opens the last step, with six of seven done", async () => {
  await pick(page, "Save my Chief");
  await said("Connect your tools");
  await progress(7, 6);
  await box("plugins");
});

await check("the checklist shows what is done and what can be changed", async () => {
  await page.getByRole("button", { name: /^Setup/ }).click();
  const steps = page.locator("#onboarding-steps li");
  assert((await steps.count()) === 7, "the checklist does not have 7 steps");
  const changeable = await page.locator("#onboarding-steps li button").allTextContents();
  assert(
    changeable.length === 3 && changeable.every((t) => t.includes("Change")),
    `expected Chief, Engine and Personality to be changeable, got: ${changeable.join(" | ")}`,
  );
  await read(1400);
  await page.getByRole("button", { name: /^Setup/ }).click();
});

await check(
  "the plugins open as a card, and the setup ends with a goodbye in the chat",
  async () => {
    await pick(page, "Show the plugins");
    await page.getByRole("region", { name: "Plugins" }).first().waitFor();
    await read(1200);
    await pick(page, "Start chatting");
    await said("All set. Opening your chat with Ada.");
    const now = await bar.getAttribute("aria-valuenow");
    assert(now === "7", `the bar counts ${now} of 7 at the end`);
    await page.waitForURL(/\/chat/);
    await page.getByText("Ada").first().waitFor();
    await read(1500);
  },
);

await check("the chat's text box is under the conversation at every question", async () => {
  assert(boxless.length === 0, `no text box in view at: ${boxless.join(", ")}`);
});

await stopRecording();
console.log("DONE");
await browser.close().catch(() => undefined);
process.exit(0);
