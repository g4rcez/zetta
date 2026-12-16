import { Radiobox } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { DEFAULT_APPROVAL_MODE, usePreferences, type ApprovalMode } from "./preferences";
import { OwnAccountAnswers } from "./own-account-answers";
import { Section } from "./section";

const CHOICES = [
  { mode: "hold", label: "approvals.hold", help: "approvals.holdHelp" },
  { mode: "click", label: "approvals.click", help: "approvals.clickHelp" },
] as const satisfies { mode: ApprovalMode; label: string; help: string }[];

/**
 * How a card that widens what a bot may do is approved (a permission, a new bot, a command that needs your word). Cards that only ask for a
 * click stay a click either way. Saved on the account, so it follows the person to any device.
 */
export function ApprovalsSection() {
  const { t } = useTranslation(["preferences"]);
  const { preferences, set } = usePreferences();
  // An older answer from the server may not carry the field yet.
  const mode = preferences.approvalMode ?? DEFAULT_APPROVAL_MODE;
  return (
    <Section id="approvals" title={t("approvals.title")} description={t("approvals.description")}>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t("approvals.confirmBy")}</legend>
        <div className="space-y-3">
          {CHOICES.map((c) => (
            <div key={c.mode}>
              <Radiobox
                name="approval-mode"
                checked={mode === c.mode}
                onChange={() => set({ approvalMode: c.mode })}
              >
                {c.mode === DEFAULT_APPROVAL_MODE
                  ? t("approvals.default", { label: t(c.label) })
                  : t(c.label)}
              </Radiobox>
              <p className="ml-7 text-xs text-muted-foreground">{t(c.help)}</p>
            </div>
          ))}
        </div>
      </fieldset>
      <OwnAccountAnswers />
    </Section>
  );
}
