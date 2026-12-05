// The words of each way to sign in, in the language shown. The server sends the text of `@zetta/core/engine-accounts`; the ids say
// which message it is, and a way the web does not know yet keeps the server's text.
import type { AccountEngine, SignInMethod } from "@zetta/core/engine-accounts";

import { t } from "@/i18n";
import type { engineAccounts } from "@/i18n/locales/en/engine-accounts";

type Words = {
  label: `engineAccounts:signIn.label.${keyof typeof engineAccounts.signIn.label}`;
  help: `engineAccounts:signIn.help.${keyof typeof engineAccounts.signIn.help}`;
};

const CLAUDE = "engineAccounts:signIn.label.claude";
const CHATGPT = "engineAccounts:signIn.label.chatgpt";
const KEY = "engineAccounts:signIn.label.pasteKey";
const MODEL_KEY: Words = { label: KEY, help: "engineAccounts:signIn.help.modelKey" };
const piPlan = (label: Words["label"]): Words => ({
  label,
  help: "engineAccounts:signIn.help.pi",
});

const WORDS: Record<AccountEngine, Partial<Record<string, Words>>> = {
  "claude-code": {
    subscription: { label: CLAUDE, help: "engineAccounts:signIn.help.claude" },
    token: {
      label: "engineAccounts:signIn.label.pasteToken",
      help: "engineAccounts:signIn.help.claudeToken",
    },
    api_key: { label: KEY, help: "engineAccounts:signIn.help.anthropicKey" },
  },
  codex: {
    subscription: { label: CHATGPT, help: "engineAccounts:signIn.help.codex" },
    api_key: { label: KEY, help: "engineAccounts:signIn.help.openaiKey" },
  },
  omp: {
    "subscription-anthropic": { label: CLAUDE, help: "engineAccounts:signIn.help.omp" },
    "subscription-openai": { label: CHATGPT, help: "engineAccounts:signIn.help.omp" },
    api_key: MODEL_KEY,
  },
  pi: {
    "subscription-chatgpt": piPlan(CHATGPT),
    "subscription-copilot": piPlan("engineAccounts:signIn.label.copilot"),
    "subscription-xai": piPlan("engineAccounts:signIn.label.xai"),
    "subscription-kimi": piPlan("engineAccounts:signIn.label.kimi"),
    "subscription-meta": {
      label: "engineAccounts:signIn.label.meta",
      help: "engineAccounts:signIn.help.piMeta",
    },
    api_key: { label: KEY, help: "engineAccounts:signIn.help.piKey" },
  },
  opencode: { api_key: MODEL_KEY },
  hermes: { api_key: MODEL_KEY },
  deepseek: { api_key: { label: KEY, help: "engineAccounts:signIn.help.deepseekKey" } },
  cursor: { api_key: { label: KEY, help: "engineAccounts:signIn.help.cursorKey" } },
};

/** The name and the explanation of one way to sign in. Call it while rendering. */
export function signInText(engine: AccountEngine, method: SignInMethod) {
  const words = WORDS[engine][method.id];
  return words
    ? { label: t(words.label), help: t(words.help) }
    : { label: method.label, help: method.help };
}
