import { DEFAULT_LANGUAGE, isLanguage, type Language } from "@zetta/core/language";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";

import { browserLanguages } from "./device";
import { en } from "./locales/en";

/**
 * The web app's text. Import `useTranslation`, `Trans` and `t` from here, never from `react-i18next` or `i18next`: this module is what
 * starts the instance, so a component works the same in the app and in a test that mounts it alone.
 *
 * - In a component: `const { t } = useTranslation(["chat", "common"])`, so it renders again when the language changes. Always an
 *   array, even for one namespace: the types then also take the full `"ns:key"` form that module-level tables store.
 * - In a plain function that runs while rendering: `t("chat:key")`.
 * - In a module-level table: store the key and translate where it is shown. A `t()` at import time keeps the first language.
 */
export { Trans, useTranslation } from "react-i18next";

export const i18n = i18next.createInstance();

// English is bundled and ready as soon as this module is imported: no render ever waits for it.
void i18n.use(initReactI18next).init({
  lng: DEFAULT_LANGUAGE,
  fallbackLng: DEFAULT_LANGUAGE,
  defaultNS: "common",
  ns: Object.keys(en),
  resources: { en },
  initAsync: false,
  returnNull: false,
  // React escapes what it renders.
  interpolation: { escapeValue: false },
});

export const t = i18n.t.bind(i18n) as typeof i18n.t;

// Every other language is its own chunk, fetched when it is first shown.
const load: Record<Exclude<Language, "en">, () => Promise<Record<string, object>>> = {
  "pt-BR": () => import("./locales/pt-BR").then((m) => m.ptBR),
};

export const currentLanguage = (): Language =>
  isLanguage(i18n.language) ? i18n.language : DEFAULT_LANGUAGE;

let wanted: Language = DEFAULT_LANGUAGE;

/** Shows the app in `language`. The last call wins, even if an earlier one is still loading. */
export async function setLanguage(language: Language) {
  wanted = language;
  if (language !== "en" && !i18n.hasResourceBundle(language, "common"))
    for (const [namespace, text] of Object.entries(await load[language]()))
      i18n.addResourceBundle(language, namespace, text, true, true);
  if (wanted !== language) return;
  if (i18n.language !== language) await i18n.changeLanguage(language);
  if (typeof document !== "undefined") document.documentElement.lang = language;
}

/**
 * The tag for every `Intl` call. The browser's regional variant of the language shown (`en-GB`, `pt-PT`) when it has one, so dates and
 * numbers keep the person's regional habits; else the language itself.
 */
export function intlLocale(): string {
  const language = currentLanguage();
  const base = language.split("-")[0];
  return browserLanguages().find((tag) => tag.split("-")[0]!.toLowerCase() === base) ?? language;
}
