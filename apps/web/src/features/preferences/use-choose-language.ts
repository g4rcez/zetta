import { isLanguage, type Language } from "@zetta/core/language";

import { setLanguage } from "@/i18n";
import { deviceChoice, languageFor, setDeviceChoice } from "@/i18n/device";
import { usePreferences } from "./preferences";

/**
 * The language a person picked, and how to change it. `null` is "the browser's language". The choice goes to the account and to this
 * browser (which keeps it on the signed-out screens), and shows at once: the provider only follows a change of the saved value, and what
 * this browser had chosen can differ while nothing is saved.
 */
export function useChooseLanguage() {
  const { preferences, set } = usePreferences();
  const chosen = isLanguage(preferences.language) ? preferences.language : deviceChoice();
  const choose = (language: Language | null) => {
    setDeviceChoice(language);
    set({ language });
    void setLanguage(languageFor(language));
  };
  return [chosen, choose] as const;
}
