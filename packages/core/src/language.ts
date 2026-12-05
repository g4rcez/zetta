/** The languages the front ends are written in. A tag here is a BCP 47 tag that `Intl` understands. */
export const LANGUAGES = ["en", "pt-BR"] as const;
export type Language = (typeof LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = "en";

/** Each language's name in that language, so a person finds their own in any interface. */
export const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  "pt-BR": "Português (Brasil)",
};

export const isLanguage = (value: unknown): value is Language =>
  (LANGUAGES as readonly unknown[]).includes(value);

// Primary subtag of a browser tag to the language it reads as. Every Portuguese reads the Brazilian text.
const BY_SUBTAG: Record<string, Language> = { en: "en", pt: "pt-BR" };

/**
 * The language to show: the person's own choice, else the first of the device's languages that we have (`navigator.languages`, best
 * first), else English.
 */
export function resolveLanguage(
  choice: Language | null | undefined,
  device: readonly string[],
): Language {
  if (isLanguage(choice)) return choice;
  for (const tag of device) {
    const found = BY_SUBTAG[tag.split(/[-_]/)[0]!.toLowerCase()];
    if (found) return found;
  }
  return DEFAULT_LANGUAGE;
}
