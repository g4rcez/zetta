import { isLanguage, resolveLanguage, type Language } from "@zetta/core/language";

import { saveLocal } from "@/lib/local-storage";

// What this browser chose before anyone signed in. An account that never chose keeps it.
const KEY = "zetta:language";

export const deviceChoice = (): Language | null => {
  try {
    const saved = localStorage.getItem(KEY);
    return isLanguage(saved) ? saved : null;
  } catch {
    return null;
  }
};

export function setDeviceChoice(language: Language | null) {
  if (language) return saveLocal(KEY, language);
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Storage unavailable: there is nothing saved to remove.
  }
}

/** The browser's languages, best first. */
export const browserLanguages = (): readonly string[] =>
  typeof navigator === "undefined" ? [] : (navigator.languages ?? []);

/** The language to show: the account's choice, else this browser's saved choice, else the browser's own language. */
export const languageFor = (account: Language | null | undefined): Language =>
  resolveLanguage(account ?? deviceChoice(), browserLanguages());
