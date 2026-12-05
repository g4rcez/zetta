import { ComponentsProvider } from "@g4rcez/components";
import type { Language } from "@zetta/core/language";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { currentLanguage, intlLocale, useTranslation } from "./index";
import { libraryEn } from "./library/en";

type Library = Parameters<typeof ComponentsProvider>[0];

// The pt-BR strings of the design system, fetched only when that language is shown.
const libraries: Record<Language, () => Promise<Library["map"]>> = {
  en: async () => libraryEn,
  "pt-BR": () => import("./library/pt-BR").then((m) => m.libraryPtBR),
};

/** Gives the design system its text and locale, and refreshes the tab title when the language changes. Mount it once, at the root. */
export function LanguageProvider({ children }: { children: ReactNode }) {
  useTranslation();
  const language = currentLanguage();
  const [map, setMap] = useState<Library["map"]>(libraryEn);
  const router = useRouter({ warn: false });
  const shown = useRef(language);

  useEffect(() => {
    let live = true;
    void libraries[language]().then((text) => live && setMap(() => text));
    return () => {
      live = false;
    };
  }, [language]);

  useEffect(() => {
    if (shown.current === language) return;
    shown.current = language;
    // Route titles are built by each route's `head`, which runs again when the router reloads its matches.
    void router?.invalidate();
  }, [language, router]);

  return (
    <ComponentsProvider locale={intlLocale() as Library["locale"]} map={map}>
      {children}
    </ComponentsProvider>
  );
}
