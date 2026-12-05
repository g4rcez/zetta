import { Checkbox } from "@/components/ui";
import { BotIdentity } from "@/components/bot-identity";
import type { Bot } from "@/features/chat/chat-client";
import { useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";

/** Which of the person's bots bring a skill to their harness. Each bot is drawn with its identity, never as plain text. */
export function BotPicker({
  bots,
  selected,
  onChange,
}: {
  bots: Bot[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const { t } = useTranslation(["shell"]);
  if (!bots.length) return <p className="text-sm text-muted-foreground">{t("botPicker.empty")}</p>;
  return (
    <ul aria-label={t("botPicker.label")} className="grid gap-1 sm:grid-cols-2">
      {bots.map((b) => (
        <li key={b.id}>
          <Checkbox
            aria-label={b.name}
            checked={selected.includes(b.id)}
            onChange={(e) =>
              onChange(
                e.target.checked ? [...selected, b.id] : selected.filter((id) => id !== b.id),
              )
            }
          >
            <BotIdentity bot={b} size={24} sub={shownBotRole(b)} />
          </Checkbox>
        </li>
      ))}
    </ul>
  );
}
