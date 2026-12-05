import { ActionHint } from "@/components/action-hint";
import { Autocomplete } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { isKnownLocale, localeLabel, localeOptions } from "./laya-locales";

/**
 * Language chips and a search box to add more (country + language, with flag). `fixed` chips are always on and cannot be removed.
 * The order of `value` is kept: the first one added stays first.
 */
export function LanguagePicker({
  value,
  onChange,
  locales,
  fixed = [],
  disabled,
}: {
  value: readonly string[];
  onChange: (tags: string[]) => void;
  locales: readonly string[];
  fixed?: readonly string[];
  disabled?: boolean | undefined;
}) {
  const { t } = useTranslation(["studio"]);
  const added = [...fixed, ...value.filter((tag) => !fixed.includes(tag))];
  return (
    <div className="space-y-3">
      <ul aria-label={t("languagePicker.list")} className="flex flex-wrap gap-2">
        {added.map((tag) => (
          <li
            key={tag}
            className={`inline-flex items-center gap-1 rounded-full border bg-muted/40 py-1 text-xs ${fixed.includes(tag) ? "px-2.5" : "pr-1 pl-2.5"}`}
          >
            {localeLabel(tag)}
            {!fixed.includes(tag) && (
              <ActionHint label={t("languagePicker.remove", { language: localeLabel(tag) })}>
                <button
                  type="button"
                  aria-label={t("languagePicker.remove", { language: localeLabel(tag) })}
                  disabled={disabled}
                  className="rounded-full px-1.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
                  onClick={() => onChange(value.filter((other) => other !== tag))}
                >
                  ×
                </button>
              </ActionHint>
            )}
          </li>
        ))}
      </ul>
      <Autocomplete
        // A new key after each add clears the search box.
        key={added.length}
        title={t("languagePicker.add")}
        placeholder={t("languagePicker.placeholder")}
        emptyMessage={t("languagePicker.empty")}
        options={localeOptions(added, locales)}
        value=""
        disabled={disabled}
        onChange={(e) => {
          const tag = e.target.value;
          if (isKnownLocale(tag, locales) && !added.includes(tag)) onChange([...value, tag]);
        }}
      />
    </div>
  );
}
