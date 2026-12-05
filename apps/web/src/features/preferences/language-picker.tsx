import { LANGUAGE_NAMES, LANGUAGES, resolveLanguage } from "@zetta/core/language";

import { Radiobox } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { browserLanguages } from "@/i18n/device";
import { useChooseLanguage } from "./use-choose-language";

/** The language of the interface: the browser's (nothing saved) or one the person picks. Saved on the account. */
export function LanguagePicker() {
  const { t } = useTranslation(["preferences"]);
  const [chosen, choose] = useChooseLanguage();
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{t("language.title")}</legend>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <Radiobox name="language" checked={chosen === null} onChange={() => choose(null)}>
          {t("language.browser", {
            name: LANGUAGE_NAMES[resolveLanguage(null, browserLanguages())],
          })}
        </Radiobox>
        {LANGUAGES.map((language) => (
          <Radiobox
            key={language}
            name="language"
            checked={chosen === language}
            onChange={() => choose(language)}
          >
            {/* Each name is written in its own language, so a person can find theirs from any interface. */}
            <span lang={language}>{LANGUAGE_NAMES[language]}</span>
          </Radiobox>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t("language.note")}</p>
    </fieldset>
  );
}
