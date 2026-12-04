// How a script answers the setup chat at /onboarding. It is the same chat as with a bot: an answer is a message written in the text
// box under the conversation, a quick answer is an option of the question card in the guide's message, and what must stay hidden (the
// setup key, the password) is typed in a card. The guide writes for a moment before each question, so each step waits for it.
// Runs under Node with the browser scripts: erasable syntax only.
type Page = import("playwright-core").Page;

const conversation = (page: Page) => page.getByRole("log", { name: "Setup conversation" });

/** Writes a message in the chat's text box under the conversation and sends it. */
export async function say(page: Page, text: string, delay = 0) {
  const box = page.locator('form[aria-label="Send a message"] .cm-content');
  // The box waits while the guide writes its question.
  await page
    .locator('form[aria-label="Send a message"] .cm-content[contenteditable="true"]')
    .waitFor();
  await box.click();
  await page.keyboard.type(text, { delay });
  await page.keyboard.press("Enter");
}

/** Fills a card's fields and sends the card. */
async function card(page: Page, fields: Record<string, string>) {
  let last = "";
  for (const [name, value] of Object.entries(fields)) {
    const field = conversation(page).locator(`input[name="${name}"]`);
    await field.waitFor();
    await field.fill(value);
    last = name;
  }
  await conversation(page).locator(`input[name="${last}"]`).press("Enter");
}

/**
 * Answers the question that asks for `name`: the setup key and the password go in their card, everything else is a message.
 * `delay` types a message key by key, for a recording.
 */
export async function answer(page: Page, name: string, value: string, delay = 0) {
  if (name === "connection-key") return card(page, { "connection-key": value });
  if (name === "password") return card(page, { password: value, confirm: value });
  return say(page, value, delay);
}

/** Presses a quick answer of the newest question, or the button of its card. */
export async function pick(page: Page, label: string | RegExp) {
  await conversation(page)
    .getByRole("button", { name: label })
    .and(page.locator(":enabled"))
    .last()
    .click();
}

/**
 * The first run, from the setup key to the account. It ends when the guide asks what the Chief is called, which is the first
 * question after the account exists. The page must already be at /onboarding.
 */
export async function firstAccount(
  page: Page,
  who: { key: string; name: string; email: string; password: string },
  delay = 0,
) {
  await answer(page, "connection-key", who.key);
  await pick(page, "Only this computer");
  await conversation(page).getByText("What is your name?").waitFor();
  await say(page, who.name, delay);
  await conversation(page).getByText("What is your e-mail address?").waitFor();
  await say(page, who.email, delay);
  await answer(page, "password", who.password);
  await conversation(page).getByText("What should it be called?").last().waitFor();
}
