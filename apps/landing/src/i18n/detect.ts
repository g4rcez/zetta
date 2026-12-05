/** Where the visitor's own pick of language is kept. A pick always wins over the browser. */
export const CHOICE_KEY = "zetta:landing-lang";

type Page = {
  localStorage: Pick<Storage, "getItem" | "setItem">;
  navigator: { languages: readonly string[] };
  location: { search: string; hash: string; replace(url: string): void };
  document: {
    addEventListener(type: "click", listener: (event: { target: unknown }) => void): void;
  };
};

/**
 * Inlined into every landing page, so both functions stay self-contained (no imports, nothing from this module's scope).
 * `remember` keeps the language of a switch link the visitor clicks.
 */
export function remember(page: Page, key: string) {
  page.document.addEventListener("click", (event) => {
    const target = event.target as { closest?(selector: string): { hreflang: string } | null };
    const link = target.closest?.("a[hreflang]");
    if (!link) return;
    try {
      page.localStorage.setItem(key, link.hreflang);
    } catch {
      // Storage unavailable: the pick lasts for this visit.
    }
  });
}

/** Runs on the English home only. With no storage it stays put, or a visitor could not get back to English. */
export function sendToPortuguese(page: Page, key: string) {
  try {
    if (page.localStorage.getItem(key)) return;
    const first = page.navigator.languages.find((tag) => /^(en|pt)\b/i.test(tag));
    if (first && /^pt/i.test(first))
      page.location.replace("/pt-br/" + page.location.search + page.location.hash);
  } catch {
    // Storage unavailable: show the page that was asked for.
  }
}
