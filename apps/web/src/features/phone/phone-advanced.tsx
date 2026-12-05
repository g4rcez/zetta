import { AdvancedSection } from "@/components/advanced-section";
import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import type { PhoneField } from "./phone-settings-model";
import type { PhoneSettingsState } from "./use-phone-settings";

type PhoneAdvancedProps = { settings: PhoneSettingsState };

/** The four limits, folded away: most people never change them. */
export function PhoneAdvanced({ settings }: PhoneAdvancedProps) {
  const { t } = useTranslation(["phone", "common"]);
  const { view, notes, busy } = settings;
  const note = notes.limits;
  const errorOf = (field: PhoneField) =>
    note?.kind === "error" && note.field === field ? note.text : undefined;
  return (
    <AdvancedSection title={t("advanced.title")} defaultOpen={false}>
      <form
        aria-label={t("advanced.form")}
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void settings.saveLimits();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            title={t("advanced.maxNumbers")}
            name="phoneMaxNumbers"
            inputMode="numeric"
            value={view.maxNumbers}
            error={errorOf("maxNumbers")}
            onChange={(e) => settings.edit({ maxNumbers: e.target.value })}
          />
          <Input
            title={t("advanced.maxCallMinutes")}
            name="phoneMaxCallMinutes"
            inputMode="numeric"
            value={view.maxCallMinutes}
            error={errorOf("maxCallMinutes")}
            onChange={(e) => settings.edit({ maxCallMinutes: e.target.value })}
          />
          <Input
            title={t("advanced.dailyMinutes")}
            name="phoneDailyMinutesPerBot"
            inputMode="numeric"
            value={view.dailyMinutes}
            error={errorOf("dailyMinutes")}
            onChange={(e) => settings.edit({ dailyMinutes: e.target.value })}
          />
          <Input
            title={t("advanced.dailyCalls")}
            name="phoneDailyCallsPerBot"
            inputMode="numeric"
            value={view.dailyCalls}
            error={errorOf("dailyCalls")}
            onChange={(e) => settings.edit({ dailyCalls: e.target.value })}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            size="sm"
            disabled={busy !== "idle" || settings.limitsDirty === "clean"}
          >
            {busy === "save:limits" ? t("common:saving") : t("advanced.save")}
          </Button>
          {note && note.field === "form" && (
            <p
              role={note.kind === "error" ? "alert" : "status"}
              className={`text-sm ${note.kind === "error" ? "text-destructive" : "text-muted-foreground"}`}
            >
              {note.text}
            </p>
          )}
        </div>
      </form>
    </AdvancedSection>
  );
}
