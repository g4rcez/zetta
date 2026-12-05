import { DEFAULT_LANGUAGE, type Language } from "@zetta/core/language";
import i18next from "i18next";
import { en } from "./en";
import { ptBR } from "./pt-BR";

/**
 * The desktop app's own text (launcher, tray, menus). Both languages are bundled: they are small, and nothing here can wait for a fetch.
 * The launcher page and the main process each load this module, so each sets its language.
 */
export const i18n = i18next.createInstance();

void i18n.init({
  lng: DEFAULT_LANGUAGE,
  fallbackLng: DEFAULT_LANGUAGE,
  resources: { en: { translation: en }, "pt-BR": { translation: ptBR } },
  initAsync: false,
  returnNull: false,
  // Everything here goes into `textContent`, native menus or a page built with fixed text: nothing is parsed as markup.
  interpolation: { escapeValue: false },
});

export const t = i18n.t.bind(i18n) as typeof i18n.t;

export const setLanguage = (language: Language) => void i18n.changeLanguage(language);
