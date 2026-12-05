import { isLanguage, LANGUAGE_NAMES, LANGUAGES } from "@zetta/core/language";

import { Select } from "@/components/ui";
import { useChooseLanguage } from "@/features/preferences/use-choose-language";
import { useTranslation } from "@/i18n";

const BROWSER = "browser";

/** The language of the signed-out screens: the browser's, or one the person picks. This browser keeps the choice. */
export function LanguageSelect() {
  const { t } = useTranslation(["shell"]);
  const [chosen, choose] = useChooseLanguage();
  return (
    <div className="mx-auto w-full max-w-60 px-4 pb-4">
      <Select
        title={t("account.language")}
        hiddenLabel
        required={false}
        value={chosen ?? BROWSER}
        options={[
          { value: BROWSER, label: t("account.browserLanguage") },
          // Each name is written in its own language, so a person finds theirs from any interface.
          ...LANGUAGES.map((language) => ({ value: language, label: LANGUAGE_NAMES[language] })),
        ]}
        onChange={(event) => choose(isLanguage(event.target.value) ? event.target.value : null)}
      />
    </div>
  );
}
