import { BotAvatar } from "@/components/bot-avatar";
import { BotPickerPages } from "@/components/bot-picker-pages";
import { useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";
import { useBotPicker } from "../chat/use-bots";
import type { PluginMeta } from "./plugins-api";
import { ToggleCard } from "./toggle-card";

/**
 * Which bots may use a plugin being installed: a page at a time, the server searching. `chosen` is sent whole, and the ticked bots stay
 * on screen whatever page they are on.
 */
export function BotChoice({
  meta,
  legend,
  chosen,
  onChange,
}: {
  meta: PluginMeta;
  legend: string;
  chosen: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  const { t } = useTranslation(["plugins"]);
  const picker = useBotPicker(undefined, [...chosen]);
  if (!picker.bots.length && !picker.q) return null;
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-xs font-medium">{legend}</legend>
      {picker.bots.map((b) => (
        <ToggleCard
          key={b.id}
          leading={<BotAvatar bot={b} size={40} />}
          title={b.name}
          description={shownBotRole(b)}
          label={t("general.canUse", { bot: b.name, plugin: meta.name })}
          checked={chosen.has(b.id)}
          onChange={(on) => {
            const next = new Set(chosen);
            if (on) next.add(b.id);
            else next.delete(b.id);
            onChange(next);
          }}
        />
      ))}
      <BotPickerPages picker={picker} />
    </fieldset>
  );
}
