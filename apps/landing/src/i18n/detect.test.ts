import { describe, expect, test } from "bun:test";
import { CHOICE_KEY, remember, sendToPortuguese } from "./detect";

function page(languages: string[], saved: string | null = null) {
  const went: string[] = [];
  const stored = new Map<string, string>(saved ? [[CHOICE_KEY, saved]] : []);
  let click: ((event: { target: unknown }) => void) | undefined;
  return {
    went,
    stored,
    click: (target: unknown) => click!({ target }),
    window: {
      localStorage: {
        getItem: (k: string) => stored.get(k) ?? null,
        setItem: (k: string, v: string) => void stored.set(k, v),
      },
      navigator: { languages },
      location: { search: "?a=1", hash: "#faq", replace: (url: string) => void went.push(url) },
      document: {
        addEventListener: (_: "click", listener: (event: { target: unknown }) => void) => {
          click = listener;
        },
      },
    },
  };
}

describe("the English home", () => {
  test("sends a Portuguese browser to the Portuguese page, keeping the query and hash", () => {
    const p = page(["pt-PT", "en"]);
    sendToPortuguese(p.window, CHOICE_KEY);
    expect(p.went).toEqual(["/pt-br/?a=1#faq"]);
  });
  test("stays for an English browser, another language, or a visitor who picked", () => {
    for (const p of [page(["en-US", "pt-BR"]), page(["fr-FR"]), page(["pt-BR"], "en")]) {
      sendToPortuguese(p.window, CHOICE_KEY);
      expect(p.went).toEqual([]);
    }
  });
  test("stays when storage is blocked", () => {
    const p = page(["pt-BR"]);
    p.window.localStorage.getItem = () => {
      throw new Error("blocked");
    };
    sendToPortuguese(p.window, CHOICE_KEY);
    expect(p.went).toEqual([]);
  });
});

test("a click on a language link is remembered, other clicks are not", () => {
  const p = page(["pt-BR"]);
  remember(p.window, CHOICE_KEY);
  p.click({ closest: () => null });
  expect(p.stored.size).toBe(0);
  p.click({ closest: () => ({ hreflang: "en" }) });
  expect(p.stored.get(CHOICE_KEY)).toBe("en");
});

test("both functions work as the inlined source text", () => {
  const run = (fn: (page: never, key: string) => void, p: ReturnType<typeof page>) =>
    new Function("w", "k", `(${fn.toString()})(w, k)`)(p.window, CHOICE_KEY);
  const p = page(["pt-BR"]);
  run(sendToPortuguese, p);
  run(remember, p);
  expect(p.went).toHaveLength(1);
});
