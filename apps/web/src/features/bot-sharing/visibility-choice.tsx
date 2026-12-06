import { useTranslation } from "@/i18n";
import { Choice } from "../shared/ui";
import type { SharingVisibility } from "./bot-sharing-api";

/** The order a person reads them in: narrowest first. */
const CHOICES = ["private", "people", "team"] as const satisfies readonly SharingVisibility[];

/** Who may use a bot: only you, some people you pick, or the whole workspace. The people are picked by `PeoplePicker`, below it. */
export function VisibilityChoice({
  value,
  onChange,
  name = "visibility",
}: {
  value: SharingVisibility;
  onChange: (value: SharingVisibility) => void;
  name?: string;
}) {
  const { t } = useTranslation(["botSharing"]);
  return (
    <div role="radiogroup" aria-label={t("choice.label")} className="grid gap-3 sm:grid-cols-3">
      {CHOICES.map((choice) => (
        <Choice
          key={choice}
          name={name}
          value={choice}
          checked={value === choice}
          onSelect={() => onChange(choice)}
          title={t(`choice.${choice}`)}
        >
          {t(`choice.${choice}Hint`)}
        </Choice>
      ))}
    </div>
  );
}
