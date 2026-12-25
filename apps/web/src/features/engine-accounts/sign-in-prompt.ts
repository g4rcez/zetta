/**
 * Asking for a sign-in when the person opens a bot whose engine is disconnected. The first press asks (`HarnessSignInDialog`) and the chat
 * opens when the dialog closes; after that the bot opens as always, until it disconnects again or the app is loaded again.
 */
import { lastBotStatus } from "../bots/status";

type Prompt = { botId: string; /** Opens what the person pressed. */ open: () => void };

let prompt: Prompt | null = null;
const asked = new Set<string>();
const listeners = new Set<() => void>();
const show = (next: Prompt | null) => {
  prompt = next;
  listeners.forEach((listener) => listener());
};

export const signInPrompt = () => prompt;
export function onSignInPrompt(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function askToSignIn(botId: string, open: () => void = () => {}) {
  asked.add(botId);
  show({ botId, open });
}

/** Opens a bot: through the sign-in dialog the first time it is found disconnected, else at once. */
export function openBot(botId: string, open: () => void) {
  if (!lastBotStatus(botId)?.signIn) asked.delete(botId);
  else if (!asked.has(botId)) return askToSignIn(botId, open);
  open();
}

/** The dialog is done, signed in or not: go where the person was going. */
export function closeSignInPrompt() {
  const open = prompt?.open;
  show(null);
  open?.();
}
