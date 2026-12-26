// Whether a provider still takes a token or a key. Asked after a run was refused: the words of a sign-in error also turn up in other
// failures, so the provider itself decides. The secret is read for this one call and goes nowhere else.
import type { KeyProvider } from "@zetta/core/engine-accounts";
import { readLimits, type LimitTarget } from "./limits";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 8000;

/** For each provider, a read that costs nothing and needs a key that works. Cursor documents none. */
const ASK: Partial<
  Record<KeyProvider, (key: string) => { url: string; headers: Record<string, string> }>
> = {
  anthropic: (key) => ({
    url: "https://api.anthropic.com/v1/models",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
  }),
  openai: (key) => ({
    url: "https://api.openai.com/v1/models",
    headers: { authorization: `Bearer ${key}` },
  }),
  google: (key) => ({
    url: "https://generativelanguage.googleapis.com/v1beta/models",
    headers: { "x-goog-api-key": key },
  }),
  openrouter: (key) => ({
    url: "https://openrouter.ai/api/v1/key",
    headers: { authorization: `Bearer ${key}` },
  }),
  deepseek: (key) => ({
    url: "https://api.deepseek.com/models",
    headers: { authorization: `Bearer ${key}` },
  }),
};

/**
 * True: the provider takes it. False: it does not. Undefined: nobody could say (no network, a provider in trouble, a key with fewer
 * rights), and the account is left as it is.
 */
export async function secretHolds(
  target: LimitTarget,
  fetcher: Fetch = (input, init) => fetch(input, init),
): Promise<boolean | undefined> {
  if (target.kind === "token") {
    const { state } = await readLimits(target, fetcher);
    return state === "ok" ? true : state === "signed_out" ? false : undefined;
  }
  const ask = target.kind === "api_key" ? ASK[target.provider as KeyProvider] : undefined;
  if (!ask) return undefined;
  const key = await target.secret().catch(() => undefined);
  if (!key) return undefined;
  const { url, headers } = ask(key);
  const res = await fetcher(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(
    () => undefined,
  );
  if (!res) return undefined;
  if (res.ok) return true;
  if (res.status === 401) return false;
  // Google answers a wrong key with 400, the status of any other bad request, and names the reason.
  const wrongKey =
    target.provider === "google" && /API_KEY_INVALID/.test(await res.text().catch(() => ""));
  return wrongKey ? false : undefined;
}
